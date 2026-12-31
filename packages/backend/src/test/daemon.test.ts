import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { createServer, type AddressInfo } from 'node:net';
import path from 'node:path';
import { promisify } from 'node:util';
import { startDaemon } from '../daemon.js';
import { DaemonClient } from '../client.js';
import { tempConfig, cleanup } from './helpers.js';

test('exclusive data directory even on different ports and lock release', async () => {
  const config = tempConfig();
  const daemon = await startDaemon(config);
  try {
    assert.ok(existsSync(config.lockFile));
    await assert.rejects(startDaemon({ ...config, port: 0 }), { code: 'EADDRINUSE' });
    const client = new DaemonClient(config);
    assert.equal((await client.health())?.port, config.port);
    assert.equal((await client.request<{ profile: { state: string } }>('/profiles/default/status')).profile.state, 'stopped');
  } finally {
    await daemon.stop();
    assert.ok(!existsSync(config.lockFile));
    cleanup(config);
  }
});

test('CLI --json status auto-starts once and authenticated stop removes the lock', { timeout: 30000 }, async () => {
  const config = tempConfig();
  const socket = createServer().listen(0, '127.0.0.1');
  await once(socket, 'listening');
  config.port = (socket.address() as AddressInfo).port;
  await new Promise<void>(resolve => socket.close(() => resolve()));
  const cli = async (...args: string[]) => {
    const { stdout } = await promisify(execFile)(process.execPath, [path.resolve(import.meta.dirname, '../cli.js'), ...args, '--json'], {
      windowsHide: true, timeout: 15000, env: { ...process.env, FLOW_DATA_DIR: config.dataDir,
        FLOW_PORT: String(config.port), FLOW_CDP_PORT: '9344' },
    });
    return JSON.parse(stdout);
  };
  try {
    assert.equal((await cli('daemon', 'status')).running, false);
    const results = await Promise.all([cli('status'), cli('daemon', 'start')]);
    assert.equal(results[0].profile.id, 'default');
    assert.equal(results[1].port, config.port);
    assert.equal((await cli('daemon', 'stop')).running, false);
    assert.ok(!existsSync(config.lockFile));
  } finally {
    await new DaemonClient(config).stop();
    cleanup(config);
  }
});
