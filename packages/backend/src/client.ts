import { spawn } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  CreateTaskInputSchema, HealthResponseSchema, SseEventSchema, type HealthResponse,
  type SseEvent, type TaskRecord, type UploadRecord,
} from '@flow-studio/protocol';
import { InputError, readToken, resolveConfig } from './config.js';
import { checkImage, detectMime, maxUpload } from './media-capture.js';

export function query(params: Record<string, unknown>) {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) if (value !== undefined) search.set(key, String(value));
  return search.size ? '?' + search : '';
}
export const profilePath = (id = 'default') => '/profiles/' + encodeURIComponent(id);
export const taskPath = (id: string) => '/tasks/' + encodeURIComponent(id);
export const assetPath = (id: string) => '/assets/' + encodeURIComponent(id);

export class DaemonClient {
  readonly baseUrl: string;
  private starting?: Promise<HealthResponse>;
  constructor(readonly config = resolveConfig()) {
    this.baseUrl = 'http://127.0.0.1:' + config.port + '/api/v1';
  }

  async health() {
    const response = await fetch(this.baseUrl + '/health', {
      signal: AbortSignal.timeout(1500), redirect: 'error',
    }).catch(() => undefined);
    if (!response) return;
    if (response.status === 503) return;
    const health = HealthResponseSchema.safeParse(await response.json().catch(() => null));
    if (!health.success || !health.data.ok || health.data.dataDir !== this.config.dataDir ||
        health.data.port !== this.config.port) throw new Error('Daemon port is occupied or belongs to another data directory');
    return health.data;
  }

  async start() {
    if (!this.starting) this.starting = this.ensure().finally(() => { this.starting = undefined; });
    return this.starting;
  }
  private async ensure() {
    const existing = await this.health();
    if (existing) return existing;
    const lock = await readFile(this.config.lockFile, 'utf8').then(s => JSON.parse(s)).catch(() => undefined);
    if (lock?.port === this.config.port && Number.isInteger(lock.pid) && lock.pid > 0) {
      try {
        process.kill(lock.pid, 0);
        await delay(300);
        const ready = await this.health();
        if (ready) return ready;
      } catch { /* Stale metadata. The OS lock arbitrates simultaneous starts. */ }
    }
    const daemonPath = path.join(import.meta.dirname, 'daemon.js');
    const childEnv: NodeJS.ProcessEnv = {
      ...process.env,
      FLOW_PORT: String(this.config.port),
      FLOW_DATA_DIR: this.config.dataDir,
      FLOW_CDP_PORT: String(this.config.defaultCdpPort),
    };
    if (process.versions.electron || process.env.ELECTRON_RUN_AS_NODE === '1') {
      childEnv.ELECTRON_RUN_AS_NODE = '1';
    }
    if (process.env.FLOW_WEB_DIST_DIR) {
      childEnv.FLOW_WEB_DIST_DIR = this.config.webDistDir;
    }
    if (process.env.FLOW_LOGO_ENGINE_DIR) {
      childEnv.FLOW_LOGO_ENGINE_DIR = this.config.logoEngineDir;
    }
    const child = spawn(process.execPath, [daemonPath], {
      detached: true, stdio: 'ignore', windowsHide: true,
      env: childEnv,
    });
    let failed = false;
    child.on('error', () => { failed = true; });
    child.unref();
    for (let n = 0; n < 80 && !failed; n++) {
      await delay(125);
      const health = await this.health();
      if (health) return health;
    }
    throw new Error('Daemon did not start. Check the configured data directory and port.');
  }

  private async fetchApi(route: string, method: string, body?: unknown, signal?: AbortSignal, lastId?: string) {
    const headers = new Headers({ Authorization: 'Bearer ' + readToken(this.config) });
    if (lastId) headers.set('Last-Event-ID', lastId);
    if (body !== undefined) headers.set('Content-Type', 'application/json');
    const response = await fetch(this.baseUrl + route, { method, headers, signal, redirect: 'error',
      body: body === undefined ? undefined : JSON.stringify(body) });
    if (!response.ok) {
      const error = await response.json().catch(() => ({})) as { error?: string };
      throw new Error(error.error || 'HTTP ' + response.status);
    }
    return response;
  }
  async request<T = unknown>(route: string, method = 'GET', body?: unknown): Promise<T> {
    await this.start();
    return (await this.fetchApi(route, method, body, AbortSignal.timeout(90000))).json() as Promise<T>;
  }
  async stop() {
    if (!await this.health()) return { running: false };
    await this.fetchApi('/daemon/stop', 'POST', undefined, AbortSignal.timeout(5000));
    for (let i = 0; i < 300; i++) {
      await delay(100);
      if (!await readFile(this.config.lockFile).catch(() => undefined) && !await this.health()) return { running: false };
    }
    throw new Error('Daemon shutdown is still pending');
  }
  async *events(signal: AbortSignal, lastId?: string): AsyncGenerator<SseEvent> {
    await this.start();
    const response = await this.fetchApi('/events', 'GET', undefined, signal, lastId);
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      while (true) {
        const chunk = await reader.read();
        if (chunk.done) return;
        buffer += decoder.decode(chunk.value, { stream: true });
        const frames = buffer.split('\n\n');
        buffer = frames.pop()!;
        for (const frame of frames) {
          const data = frame.split('\n').find(line => line.startsWith('data: '));
          if (data) yield SseEventSchema.parse(JSON.parse(data.slice(6)));
        }
      }
    } finally { await reader.cancel().catch(() => {}); }
  }

  private async upload(file: string) {
    if (/^[a-f0-9-]{36}$/i.test(file)) return file;
    const absolute = path.resolve(file);
    if (path.dirname(absolute) === this.config.uploadsDir ||
        path.dirname(path.dirname(absolute)) === this.config.outputsDir) return absolute;
    const info = await stat(absolute);
    if (!info.isFile() || info.size > maxUpload) throw new InputError('Expected an image file up to 25 MiB');
    const data = await readFile(absolute);
    const mimeType = detectMime(data) || '';
    const fileName = path.basename(absolute);
    checkImage(fileName, mimeType, data);
    const upload = await this.request<UploadRecord>('/uploads', 'POST', { fileName, mimeType, base64: data.toString('base64') });
    return upload.filePath;
  }
  async createTask(value: unknown, wait = false, timeoutSec?: number) {
    const input = CreateTaskInputSchema.parse(value);
    for (const key of ['startFramePath', 'endFramePath'] as const)
      if (input.inputs[key]) input.inputs[key] = await this.upload(input.inputs[key]);
    if (input.inputs.ingredientPaths)
      input.inputs.ingredientPaths = await Promise.all(input.inputs.ingredientPaths.map(file => this.upload(file)));
    const result = await this.request<{ task: TaskRecord }>('/tasks', 'POST', input);
    if (!wait) return result;
    const deadline = Date.now() + (timeoutSec ?? input.options.timeoutSec) * 1000;
    while (Date.now() < deadline) {
      const current = await this.request<{ task: TaskRecord }>(taskPath(result.task.id));
      if (!['running', 'queued', 'downloading'].includes(current.task.status)) return current;
      await delay(750);
    }
    return { ...await this.request<{ task: TaskRecord }>(taskPath(result.task.id)), waitTimedOut: true };
  }
}
