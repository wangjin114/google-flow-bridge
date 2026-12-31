import { once } from 'node:events';
import { mkdirSync, realpathSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import { createAdaptorServer } from '@hono/node-server';
import { atomicJson, loadToken, resolveConfig } from './config.js';
import { PlaywrightFlowDriver } from './flow-driver.js';
import { digest } from './media-capture.js';
import { createApp } from './server.js';
import { Store } from './store.js';
import { TaskManager } from './task-manager.js';

// An OS-released lock guards recovery even if two clients choose different HTTP ports.
// The JSON file is discovery metadata only. Never signal an untrusted or recycled PID.
async function acquire(dataDir: string) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const dir = realpathSync.native(dataDir);
  const name = 'flow-bridge-' + digest(process.platform === 'win32' ? dir.toLowerCase() : dir);
  const mutex = createServer(socket => socket.destroy());
  const address = process.platform === 'win32' ? '\\\\.\\pipe\\' + name : '\0' + name;
  mutex.listen(address);
  await once(mutex, 'listening');
  return mutex;
}

export async function startDaemon(config = resolveConfig()) {
  const mutex = await acquire(config.dataDir);
  let app: ReturnType<typeof createApp> | undefined;
  let store: Store | undefined;
  let manager: TaskManager | undefined;
  let closing: Promise<void> | undefined;
  let wroteLock = false;
  const server = createAdaptorServer({
    overrideGlobalObjects: false,
    fetch: req => app ? app.fetch(req) : new Response('Starting', { status: 503 }),
  }) as import('node:http').Server;

  const shutdown = async () => {
    process.off('SIGTERM', stop);
    process.off('SIGINT', stop);
    const closed = new Promise<void>(resolve => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
    try { await manager?.shutdown(); }
    finally {
      store?.close();
      if (wroteLock) rmSync(config.lockFile, { force: true });
      mutex.close();
    }
  };
  function stop() { return closing ??= shutdown(); }

  try {
    server.listen(config.port, '127.0.0.1');
    await once(server, 'listening');
    config.port = (server.address() as import('node:net').AddressInfo).port;
    const token = loadToken(config);
    store = new Store(config);
    manager = new TaskManager(store, new PlaywrightFlowDriver(store));
    app = createApp(manager, token, () => { void stop(); });
    atomicJson(config.lockFile, { pid: process.pid, port: config.port, startedAt: new Date().toISOString() });
    wroteLock = true;
    manager.bus.publish('daemon.ready', { port: config.port });
    process.once('SIGTERM', stop);
    process.once('SIGINT', stop);
    return { server, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) startDaemon().catch(error => {
  console.error('Flow daemon startup failed:', error.code ?? error.message);
  process.exitCode = 1;
});
