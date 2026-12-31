import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { Store } from '../store.js';
import { loadToken, resolveConfig } from '../config.js';
import { cleanup, input, tempConfig } from './helpers.js';

test('WAL, isolated profiles, reserved ports and persistent token', t => {
  const config = tempConfig();
  assert.throws(() => resolveConfig({ FLOW_CDP_PORT: '9333' }));
  const token = loadToken(config);
  assert.match(token, /^[0-9a-f]{64}$/);
  assert.equal(loadToken(config), token);
  const store = new Store(config);
  t.after(() => { store.close(); cleanup(config); });
  assert.equal(store.db.prepare('PRAGMA journal_mode').get()!.journal_mode, 'wal');
  assert.equal(store.db.prepare('PRAGMA busy_timeout').get()!.timeout, 5000);
  const profile = store.profile('default');
  assert.equal(profile.cdpPort, 9344);
  assert.ok(existsSync(profile.userDataDir));
  assert.equal(store.createProfile({ id: 'other', label: 'Other' }).cdpPort, 9346);
  for (const id of ['OTHER', '..', 'aux']) assert.throws(() => store.createProfile({ id, label: 'test' }));
  assert.throws(() => store.createProfile({ id: 'bad', label: 'Bad', cdpPort: 9333 }));
});

test('idempotency, transaction rollback, selector replacement and durable event replay', t => {
  const config = tempConfig();
  let store = new Store(config);
  t.after(() => { store.close(); cleanup(config); });
  const { task } = store.createTask(input, 'once');
  assert.equal(store.createTask(input, 'once').created, false);
  assert.throws(() => store.createTask({ ...input, prompt: 'different' }, 'once'));
  assert.throws(() => store.transaction(() => { store.createTask(input); throw new Error('rollback'); }));
  assert.equal(store.listTasks().length, 1);
  const first = store.event('task.created', { taskId: task.id });
  const second = store.event('task.updated', { taskId: task.id });
  const overrides = { submit_button: [{ type: 'css', value: '#run' }] };
  store.saveOverrides(overrides);
  assert.throws(() => store.saveOverrides({ submit_button: [] }));
  assert.throws(() => store.saveOverrides({ test: [{ type: 'role', role: 'button', nameRegex: '[' }] }));
  store.close();
  store = new Store(config);
  assert.deepEqual(store.eventsAfter(Number(first.id)), [second]);
  assert.ok(Number(store.event('daemon.ready', {}).id) > Number(second.id));
  assert.equal(store.createTask(input, 'once').task.id, task.id);
  assert.deepEqual(store.selectors().submit_button.strategies, overrides.submit_button);
  store.saveOverrides({});
  assert.ok(store.selectors().submit_button.strategies.length > 1);
});

test('restart fails orphaned work and preserves queued and paused work', t => {
  const config = tempConfig();
  const store = new Store(config);
  for (const status of ['running', 'downloading', 'queued', 'needs_user_action'] as const)
    store.saveTask({ ...store.createTask(input).task, status });
  store.close();
  const reopened = new Store(config);
  t.after(() => { reopened.close(); cleanup(config); });
  const failed = reopened.listTasks({ status: 'failed' });
  assert.equal(failed.length, 2);
  assert.ok(failed.every(task => task.error?.retryable && task.error.code === 'CDP_DISCONNECTED' && task.logs.length));
  assert.equal(reopened.listTasks({ status: 'queued' }).length, 1);
  assert.equal(reopened.listTasks({ status: 'needs_user_action' }).length, 1);
});

test('profile deletion, search pagination and event log pruning', t => {
  const config = tempConfig();
  const store = new Store(config);
  t.after(() => { store.close(); cleanup(config); });
  assert.throws(() => store.deleteProfile('default'));
  store.createProfile({ id: 'temp', label: 'Temp' });
  store.createTask({ ...input, profileId: 'temp', prompt: 'golden canyon drone shot' });
  assert.equal(store.listTasks({ q: 'CANYON' }).length, 1);
  assert.throws(() => store.deleteProfile('temp'));
  const t1 = store.listTasks({ profileId: 'temp' })[0];
  store.saveTask({ ...t1, status: 'canceled' });
  assert.equal(store.deleteProfile('temp').id, 'temp');
  assert.throws(() => store.profile('temp'));
  for (let i = 0; i < 12; i++) store.event('daemon.ready', { n: i });
  store.pruneEvents(5);
  assert.equal(store.eventsAfter(0).length, 5);
});
