import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import path from 'node:path';
import type { TestContext } from 'node:test';
import { createAdaptorServer } from '@hono/node-server';
import { FLOW_DEFAULT_URL, type DomProbeResult, type TaskRecord, type TaskStatus } from '@flow-studio/protocol';
import { loadToken, resolveConfig } from '../config.js';
import { Store } from '../store.js';
import { createApp } from '../server.js';
import { TaskManager } from '../task-manager.js';
import { DriverError, PauseRequired, type Execution, type FlowDriver } from '../flow-driver.js';
import { writeAsset } from '../media-capture.js';

export const png = Buffer.from('89504e470d0a1a0a010203', 'hex');
export const mp4 = Buffer.from('00000018667479706d70343200000000', 'hex');
export const input = { prompt: 'sunset', workflow: 'text_to_video' };
export function tempConfig() {
  const dir = mkdtempSync(path.join(tmpdir(), 'flow-test-'));
  return { ...resolveConfig({ FLOW_DATA_DIR: dir }), port: 0, webDistDir: path.join(dir, 'web') };
}
export function cleanup(config: ReturnType<typeof tempConfig>) {
  const dir = path.resolve(config.dataDir);
  if (path.dirname(dir) !== path.resolve(tmpdir()) || !/^flow-test-[\w-]{6}$/.test(path.basename(dir)))
    throw new Error('Unexpected test directory');
  rmSync(dir, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}

export class MockDriver implements FlowDriver {
  constructor(readonly store: Store) {}
  calls: string[] = [];
  async getProfileStatus(id: string) { return this.store.profile(id); }
  async launchProfile(id: string) {
    return { ...this.store.profile(id), state: 'ready' as const, running: true, loggedIn: true };
  }
  async stopProfile(id: string) {
    return { ...this.store.profile(id), state: 'stopped' as const, running: false, loggedIn: false };
  }
  async captureScreenshot() { return png; }
  async probeDom(profileId: string, key?: string): Promise<DomProbeResult> {
    return { profileId, url: FLOW_DEFAULT_URL, title: 'Flow', timestamp: new Date().toISOString(),
      loggedIn: true, challengeDetected: false, interactiveSummary: [],
      selectors: key ? [{ key, matched: true, matchCount: 1 }] : [] };
  }
  async executeTask(task: TaskRecord, { signal, progress }: Execution) {
    const first = !this.calls.includes(task.id);
    this.calls.push(task.id);
    if (task.prompt === 'pause' && first)
      throw new PauseRequired({ reason: 'VERIFICATION_REQUIRED', message: 'Verify manually' });
    if (task.prompt === 'block') await delay(30000, undefined, { signal });
    if (task.prompt === 'quota') throw new DriverError('QUOTA_EXHAUSTED', 'No credits');
    if (task.prompt === 'policy') throw new DriverError('POLICY_REJECTED', 'Rejected');
    progress('Downloading', { status: 'downloading' });
    return [await writeAsset(this.store.config, task, task.workflow === 'create_image' ? png : mp4,
      'network_url', 'https://storage.googleapis.com/output?signature=private')];
  }
}

export async function fixture(t: TestContext) {
  const config = tempConfig();
  const token = loadToken(config);
  const store = new Store(config);
  const driver = new MockDriver(store);
  const manager = new TaskManager(store, driver);
  const app = createApp(manager, token);
  const server = createAdaptorServer({ fetch: app.fetch, overrideGlobalObjects: false }) as import('node:http').Server;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  config.port = (server.address() as import('node:net').AddressInfo).port;
  const base = 'http://127.0.0.1:' + config.port;
  t.after(async () => {
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
    await manager.shutdown();
    store.close();
    cleanup(config);
  });
  function api(route: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
    return fetch(base + '/api/v1' + route, { method, body: body instanceof FormData ? body : JSON.stringify(body),
      headers: { Authorization: 'Bearer ' + token, ...headers }, signal: AbortSignal.timeout(6000) });
  }
  async function wait(id: string, status: TaskStatus) {
    for (let i = 0; i < 200; i++) {
      const task = store.task(id);
      if (task.status === status) return task;
      await delay(10);
    }
    throw new Error('Expected ' + status + ', got ' + store.task(id).status);
  }
  return { config, token, store, driver, manager, base, api, wait };
}
