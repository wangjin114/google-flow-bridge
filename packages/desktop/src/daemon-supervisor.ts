import { spawn, type ChildProcess } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { samePath, type DesktopPaths } from './paths';

const MAX_LOG_BYTES = 2 * 1024 * 1024;

export type DaemonOwner = 'none' | 'external' | 'managed';

export interface DaemonProfileSummary {
  id: string;
  label: string;
  state: 'stopped' | 'launching' | 'needs_login' | 'needs_verification' | 'ready' | 'error';
  running: boolean;
  loggedIn: boolean;
  cdpPort: number;
}

export interface DaemonHealth {
  ok: boolean;
  version: string;
  uptimeSec: number;
  port: number;
  dataDir: string;
  authRequired: boolean;
  defaultProfileId: string;
  activeTasks: number;
  profilesSummary: DaemonProfileSummary[];
}

export interface DaemonSseEvent {
  id: string;
  type: string;
  timestamp: string;
  data: Record<string, unknown>;
}

export interface EventLoopCallbacks {
  onEvent: (event: DaemonSseEvent) => void;
  onHealthUpdate: (health: DaemonHealth | null) => void;
  onRecovered: () => void;
}

export class DaemonSupervisor {
  private owner: DaemonOwner = 'none';
  private child: ChildProcess | null = null;
  private lastHealth: DaemonHealth | null = null;
  private lastError: string | null = null;
  private recentLogs: string[] = [];
  private sseAbort: AbortController | null = null;
  private sseRunning = false;
  private stopping = false;

  constructor(private readonly paths: DesktopPaths) {}

  getOwner(): DaemonOwner {
    return this.owner;
  }

  getLastHealth(): DaemonHealth | null {
    return this.lastHealth;
  }

  getLastError(): string | null {
    return this.lastError;
  }

  getRecentLogs(): string[] {
    return [...this.recentLogs];
  }

  readLogTail(limit = 120): string[] {
    if (this.recentLogs.length > 0) {
      return this.recentLogs.slice(-limit);
    }
    try {
      if (!existsSync(this.paths.logFile)) return [];
      const content = readFileSync(this.paths.logFile, 'utf8');
      return content
        .split(/\r?\n/)
        .map((line) => line.trimEnd())
        .filter(Boolean)
        .slice(-limit);
    } catch {
      return [];
    }
  }

  private recordLog(line: string): void {
    const clean = line.trim();
    if (!clean) return;
    const stamped = `[${new Date().toISOString()}] ${clean}`;
    this.recentLogs.push(stamped);
    if (this.recentLogs.length > 120) {
      this.recentLogs.splice(0, this.recentLogs.length - 120);
    }
    try {
      mkdirSync(this.paths.dataDir, { recursive: true, mode: 0o700 });
      if (existsSync(this.paths.logFile) && statSync(this.paths.logFile).size > MAX_LOG_BYTES) {
        const rotated = `${this.paths.logFile}.1`;
        rmSync(rotated, { force: true });
        renameSync(this.paths.logFile, rotated);
      }
      appendFileSync(this.paths.logFile, stamped + '\n');
    } catch {
      // Non-fatal logging failure
    }
  }

  readToken(): string {
    const raw = readFileSync(this.paths.tokenFile, 'utf8').trim();
    if (!/^[0-9a-f]{64}$/.test(raw)) {
      throw new Error('Daemon token file is invalid or missing');
    }
    return raw;
  }

  async checkHealth(): Promise<DaemonHealth | null> {
    const response = await fetch(`${this.paths.daemonUrl}/api/v1/health`, {
      signal: AbortSignal.timeout(1500),
      redirect: 'error',
    }).catch(() => null);
    if (!response || !response.ok) return null;
    const parsed = (await response.json().catch(() => null)) as DaemonHealth | null;
    if (!parsed || !parsed.ok) return null;
    if (parsed.port !== this.paths.port || !samePath(parsed.dataDir, this.paths.dataDir)) {
      throw new Error(
        `Port ${this.paths.port} is already used by another service or data directory (${parsed.dataDir}).`
      );
    }
    this.lastHealth = parsed;
    this.lastError = null;
    return parsed;
  }

  async ensureReady(): Promise<DaemonHealth> {
    const existing = await this.checkHealth();
    if (existing) {
      if (this.owner === 'none') {
        this.owner = 'external';
      }
      return existing;
    }

    if (!existsSync(this.paths.daemonEntry)) {
      const msg = `Bundled daemon entry not found: ${this.paths.daemonEntry}`;
      this.lastError = msg;
      throw new Error(msg);
    }

    this.recordLog(`Starting bundled Flow daemon (${this.paths.daemonEntry}) on 127.0.0.1:${this.paths.port}`);
    const child = spawn(process.execPath, [this.paths.daemonEntry], {
      detached: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        FLOW_PORT: String(this.paths.port),
        FLOW_DATA_DIR: this.paths.dataDir,
        FLOW_CDP_PORT: String(this.paths.cdpPort),
        FLOW_WEB_DIST_DIR: this.paths.webDistDir,
        FLOW_LOGO_ENGINE_DIR: this.paths.logoEngineDir,
      },
    });
    this.child = child;
    this.owner = 'managed';

    let exited = false;
    let exitInfo = '';
    child.stdout?.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) this.recordLog(line);
    });
    child.stderr?.on('data', (chunk: Buffer) => {
      for (const line of chunk.toString('utf8').split(/\r?\n/)) this.recordLog(line);
    });
    child.once('exit', (code, signal) => {
      exited = true;
      exitInfo = `code=${code ?? 'null'} signal=${signal ?? 'null'}`;
      this.recordLog(`Managed daemon exited (${exitInfo})`);
      if (this.child === child) {
        this.child = null;
        if (!this.stopping) {
          this.owner = 'none';
        }
      }
    });
    child.once('error', (err) => {
      exited = true;
      exitInfo = err.message;
      this.recordLog(`Managed daemon spawn error: ${err.message}`);
    });

    for (let i = 0; i < 100; i++) {
      await delay(150);
      const health = await this.checkHealth().catch((err) => {
        this.lastError = err instanceof Error ? err.message : String(err);
        throw err;
      });
      if (health) {
        // If our child exited because another client won the startup race, attach as external.
        if (exited) {
          this.owner = 'external';
        }
        return health;
      }
      if (exited) break;
    }

    const tail = this.recentLogs.slice(-8).join('\n');
    const errMsg = `Flow daemon did not become ready (${exitInfo || 'timeout'}).${tail ? `\n${tail}` : ''}`;
    this.lastError = errMsg;
    this.owner = 'none';
    throw new Error(errMsg);
  }

  async apiRequest<T = unknown>(route: string, method = 'GET', body?: unknown): Promise<T> {
    const token = this.readToken();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
    };
    if (body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }
    const response = await fetch(`${this.paths.daemonUrl}/api/v1${route}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: AbortSignal.timeout(30000),
      redirect: 'error',
    });
    if (!response.ok) {
      const payload = (await response.json().catch(() => ({}))) as { error?: string };
      throw new Error(payload.error || `HTTP ${response.status}`);
    }
    return (await response.json()) as T;
  }

  async stopDaemon(forceExternal = false): Promise<void> {
    if (this.owner === 'external' && !forceExternal) return;
    const wasManagedChild = this.child;
    this.stopping = true;
    try {
      const alive = await this.checkHealth().catch(() => null);
      if (alive) {
        await this.apiRequest('/daemon/stop', 'POST').catch(() => {});
      }
      for (let i = 0; i < 40; i++) {
        await delay(125);
        const stillUp = await this.checkHealth().catch(() => null);
        if (!stillUp) break;
      }
      if (wasManagedChild && wasManagedChild.exitCode === null && !wasManagedChild.killed) {
        wasManagedChild.kill();
      }
    } finally {
      this.child = null;
      this.owner = 'none';
      this.lastHealth = null;
      this.stopping = false;
    }
  }

  async restart(allowExternalStop: boolean): Promise<DaemonHealth> {
    if (this.owner === 'external' && !allowExternalStop) {
      throw new Error('Daemon is owned by another process (such as MCP or CLI). Confirm to restart it.');
    }
    this.stopEventLoop();
    await this.stopDaemon(allowExternalStop);
    return this.ensureReady();
  }

  startEventLoop(callbacks: EventLoopCallbacks): void {
    if (this.sseRunning) return;
    this.sseRunning = true;
    void this.runEventLoop(callbacks);
  }

  stopEventLoop(): void {
    this.sseRunning = false;
    this.sseAbort?.abort();
    this.sseAbort = null;
  }

  private async runEventLoop(callbacks: EventLoopCallbacks): Promise<void> {
    let lastEventId: string | undefined;
    let consecutiveMisses = 0;

    while (this.sseRunning) {
      try {
        const health = await this.checkHealth();
        if (!health) {
          consecutiveMisses++;
          callbacks.onHealthUpdate(null);
          if (consecutiveMisses >= 2 && !this.stopping) {
            this.owner = 'none';
            const recovered = await this.ensureReady();
            consecutiveMisses = 0;
            callbacks.onHealthUpdate(recovered);
            callbacks.onRecovered();
          } else {
            await delay(1200);
            continue;
          }
        } else {
          consecutiveMisses = 0;
          callbacks.onHealthUpdate(health);
        }

        const token = this.readToken();
        const controller = new AbortController();
        this.sseAbort = controller;
        const headers: Record<string, string> = {
          Authorization: `Bearer ${token}`,
          Accept: 'text/event-stream',
        };
        if (lastEventId) headers['Last-Event-ID'] = lastEventId;

        const response = await fetch(`${this.paths.daemonUrl}/api/v1/events`, {
          method: 'GET',
          headers,
          signal: controller.signal,
          redirect: 'error',
        });

        if (!response.ok || !response.body) {
          await delay(2000);
          continue;
        }

        const reader = response.body.getReader();
        const decoder = new TextDecoder();
        let buffer = '';

        while (this.sseRunning) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const frames = buffer.split('\n\n');
          buffer = frames.pop() ?? '';
          for (const frame of frames) {
            const dataLine = frame.split('\n').find((line) => line.startsWith('data: '));
            if (!dataLine) continue;
            try {
              const event = JSON.parse(dataLine.slice(6)) as DaemonSseEvent;
              if (event.id) lastEventId = String(event.id);
              callbacks.onEvent(event);
              const refreshed = await this.checkHealth().catch(() => null);
              if (refreshed) callbacks.onHealthUpdate(refreshed);
            } catch {
              // Ignore malformed SSE frames
            }
          }
        }
      } catch {
        if (!this.sseRunning) break;
        await delay(2000);
      }
    }
  }
}
