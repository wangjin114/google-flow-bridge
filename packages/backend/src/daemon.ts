import { once } from 'node:events';
import { mkdirSync, realpathSync, rmSync } from 'node:fs';
import { createConnection, createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAdaptorServer } from '@hono/node-server';
import { atomicJson, loadToken, resolveConfig } from './config.js';
import { PlaywrightFlowDriver } from './flow-driver.js';
import { createPlaywrightLogoEngine, logoEngineAvailable } from './logo-engine.js';
import { digest } from './media-capture.js';
import { createApp } from './server.js';
import { Store } from './store.js';
import { TaskManager } from './task-manager.js';

export function mutexAddress(dataDir: string, platform: NodeJS.Platform = process.platform) {
  const hash = digest(platform === 'win32' ? dataDir.toLowerCase() : dataDir);
  if (platform === 'win32') return '\\\\.\\pipe\\flow-bridge-' + hash;
  if (platform === 'linux') return '\0flow-bridge-' + hash;
  return path.join(tmpdir(), 'flow-bridge-' + hash.slice(0, 32) + '.sock');
}

async function socketInUse(address: string): Promise<boolean> {
  return new Promise(resolve => {
    const probe = createConnection(address);
    probe.once('connect', () => { probe.destroy(); resolve(true); });
    probe.once('error', (err: NodeJS.ErrnoException) => {
      probe.destroy();
      resolve(err.code !== 'ECONNREFUSED' && err.code !== 'ENOENT');
    });
  });
}

// An OS-released lock guards recovery even if two clients choose different HTTP ports.
// The JSON file is discovery metadata only. Never signal an untrusted or recycled PID.
async function acquire(dataDir: string) {
  mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const dir = realpathSync.native(dataDir);
  const address = mutexAddress(dir);
  const isFileSocket = process.platform !== 'win32' && process.platform !== 'linux';
  const listenOnce = async () => {
    const server = createServer(socket => socket.destroy());
    server.listen(address);
    await once(server, 'listening');
    return server;
  };
  let mutex: ReturnType<typeof createServer>;
  try {
    mutex = await listenOnce();
  } catch (err) {
    if (isFileSocket && (err as NodeJS.ErrnoException)?.code === 'EADDRINUSE' && !(await socketInUse(address))) {
      rmSync(address, { force: true });
      mutex = await listenOnce();
    } else {
      throw err;
    }
  }
  return {
    close() {
      mutex.close();
      if (isFileSocket) rmSync(address, { force: true });
    },
  };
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
    const logoEngine = logoEngineAvailable(config.logoEngineDir)
      ? createPlaywrightLogoEngine({
          dir: config.logoEngineDir,
          log: (level, msg, meta) => {
            const suffix = meta ? ' ' + JSON.stringify(meta) : '';
            if (level === 'error') console.error('[logo-engine] ' + msg + suffix);
            else if (level === 'warn') console.warn('[logo-engine] ' + msg + suffix);
            else console.log('[logo-engine] ' + msg + suffix);
          },
        })
      : null;
    manager = new TaskManager(store, new PlaywrightFlowDriver(store), logoEngine);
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
