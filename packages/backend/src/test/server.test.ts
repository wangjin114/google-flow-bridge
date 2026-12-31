import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { FLOW_DEFAULT_URL, HealthResponseSchema, McpConfigResponseSchema, TaskRecordSchema } from '@flow-studio/protocol';
import { DaemonClient } from '../client.js';
import { checkImage, detectMime, maxUpload } from '../media-capture.js';
import { fixture, input, mp4, png } from './helpers.js';

test('public health, origin and bearer boundaries, Web Studio token, config and static paths', async t => {
  const { base, api, token, config } = await fixture(t);
  const health = await (await fetch(base + '/api/v1/health')).text();
  assert.equal(HealthResponseSchema.parse(JSON.parse(health)).port, config.port);
  assert.ok(!health.includes(token));
  assert.equal((await fetch(base + '/api/v1/tasks')).status, 401);
  assert.equal((await api('/tasks', 'GET', undefined, { Authorization: 'Bearer wrong' })).status, 401);
  assert.equal((await fetch(base + '/api/v1/tasks?token=' + token)).status, 401);
  assert.equal((await fetch(base + '/api/v1/diagnostics/screenshot?token=' + token)).status, 200);
  for (const origin of ['https://example.com', 'http://localhost.bad', 'null', 'http://127.0.0.1:80@evil.com']) {
    const res = await api('/health', 'GET', undefined, { Origin: origin });
    assert.equal(res.status, 403);
    assert.equal(res.headers.get('access-control-allow-origin'), null);
  }
  for (const origin of ['http://127.0.0.1:9001', 'http://localhost:5001', 'chrome-extension://abc']) {
    const res = await fetch(base + '/api/v1/tasks', { method: 'OPTIONS', headers: { Origin: origin } });
    assert.equal(res.status, 204);
    assert.equal(res.headers.get('access-control-allow-origin'), origin);
  }
  await mkdir(path.join(config.webDistDir, 'assets'), { recursive: true });
  await writeFile(path.join(config.webDistDir, 'index.html'), '<html><head></head><body></body></html>');
  await writeFile(path.join(config.webDistDir, 'assets', 'app.js'), 'export {}');
  const html = await (await fetch(base)).text();
  assert.ok(html.includes('<head><meta name="flow-bridge-token" content="' + token + '">'));
  assert.equal(await (await fetch(base + '/assets/app.js')).text(), 'export {}');
  assert.equal((await fetch(base + '/assets/..%2f..%2fdaemon.token')).status, 404);
  assert.equal((await fetch(base + '/assets/%E0%A4%A')).status, 400);
  const mcp = McpConfigResponseSchema.parse(await (await api('/mcp-config')).json());
  assert.ok(path.isAbsolute(mcp.mcpEntryPath) && path.isAbsolute(mcp.cliEntryPath));
  assert.ok(!JSON.stringify(mcp).includes(token));
  const prevElectronFlag = process.env.ELECTRON_RUN_AS_NODE;
  const prevWebDir = process.env.FLOW_WEB_DIST_DIR;
  process.env.ELECTRON_RUN_AS_NODE = '1';
  process.env.FLOW_WEB_DIST_DIR = config.webDistDir;
  try {
    const electronMcp = McpConfigResponseSchema.parse(await (await api('/mcp-config')).json());
    const t3Entry = (electronMcp.snippets.t3Code as { mcpServers: { google_flow: { env: Record<string, string> } } }).mcpServers.google_flow;
    assert.equal(t3Entry.env.ELECTRON_RUN_AS_NODE, '1');
    assert.equal(t3Entry.env.FLOW_WEB_DIST_DIR, config.webDistDir);
    assert.ok(electronMcp.snippets.codexToml.includes('ELECTRON_RUN_AS_NODE = "1"'));
  } finally {
    if (prevElectronFlag === undefined) delete process.env.ELECTRON_RUN_AS_NODE;
    else process.env.ELECTRON_RUN_AS_NODE = prevElectronFlag;
    if (prevWebDir === undefined) delete process.env.FLOW_WEB_DIST_DIR;
    else process.env.FLOW_WEB_DIST_DIR = prevWebDir;
  }
});

test('profile lifecycle, diagnostics, selectors and extension heartbeat', async t => {
  const { api } = await fixture(t);
  assert.equal((await api('/profiles', 'POST', { id: 'other', label: 'Other' })).status, 201);
  assert.equal((await (await api('/profiles')).json()).profiles.length, 2);
  assert.equal((await api('/profiles/not-found/status')).status, 404);
  assert.equal((await api('/profiles/default/launch', 'POST', { openUrl: 'https://unrelated.example/' })).status, 400);
  assert.equal((await (await api('/profiles/default/launch', 'POST')).json()).profile.running, true);
  assert.equal((await (await api('/profiles/default/status')).json()).profile.loggedIn, true);
  assert.equal((await (await api('/profiles/default/stop', 'POST')).json()).profile.running, false);
  assert.equal((await (await api('/diagnostics/dom?selectorKey=prompt_input')).json()).selectors[0].key, 'prompt_input');
  assert.deepEqual(Buffer.from(await (await api('/diagnostics/screenshot')).arrayBuffer()), png);
  const overrides = { submit_button: [{ type: 'text', value: 'Go' }] };
  const put = await (await api('/selectors/overrides', 'PUT', { overrides, validate: true })).json();
  assert.equal(put.probe.profileId, 'default');
  assert.deepEqual((await (await api('/selectors')).json()).effective.submit_button.strategies, overrides.submit_button);
  assert.deepEqual((await (await api('/selectors/overrides', 'DELETE')).json()).overrides, {});
  assert.equal((await api('/extension/heartbeat', 'POST', { tabUrl: FLOW_DEFAULT_URL, title: 'Flow', loggedIn: true })).status, 200);
});

test('magic bytes, upload restrictions, multipart and base64 previews', async t => {
  const { api } = await fixture(t);
  assert.equal(detectMime(png), 'image/png');
  assert.equal(detectMime(mp4), 'video/mp4');
  assert.equal(detectMime(Buffer.from('RIFFxxxxWEBP')), 'image/webp');
  assert.equal(detectMime(Buffer.from('ffd8ff', 'hex')), 'image/jpeg');
  assert.equal(detectMime(Buffer.from('ftyp')), undefined);
  assert.throws(() => checkImage('x.png', 'image/png', Buffer.alloc(maxUpload + 1)));
  const body = { fileName: 'frame.png', mimeType: 'image/png', base64: png.toString('base64') };
  for (const invalid of [{ fileName: '../frame.png' }, { fileName: 'fake.jpg' }, { mimeType: 'text/plain' },
    { base64: '1234' }, { base64: mp4.toString('base64') }]) {
    assert.equal((await api('/uploads', 'POST', { ...body, ...invalid })).status, 400);
  }
  const form = new FormData();
  form.set('file', new File([new Uint8Array(png)], 'frame.png', { type: 'image/png' }));
  for (const payload of [body, form]) {
    const res = await api('/uploads', 'POST', payload);
    assert.equal(res.status, 201);
    const upload = await res.json();
    assert.deepEqual(Buffer.from(await (await api('/uploads/' + upload.uploadId + '/file')).arrayBuffer()), png);
    assert.equal((await api('/tasks', 'POST', { ...input, workflow: 'frames_to_video',
      inputs: { startFramePath: upload.filePath } })).status, 202);
  }
  assert.equal((await api('/tasks', 'POST', { ...input, workflow: 'ingredients_to_video',
    inputs: { ingredientPaths: ['private.png'] } })).status, 404);
});

test('idempotent pause, explicit resume, screenshots, sidecars and MP4 ranges', async t => {
  const { api, driver, wait } = await fixture(t);
  const post = () => api('/tasks', 'POST', { ...input, prompt: 'pause' }, { 'Idempotency-Key': 'once' });
  const task = TaskRecordSchema.parse((await (await post()).json()).task);
  const paused = await wait(task.id, 'needs_user_action');
  const route = '/tasks/' + task.id;
  assert.equal((await (await post()).json()).task.id, task.id);
  assert.equal(driver.calls.length, 1);
  assert.equal(paused.actionRequired?.reason, 'VERIFICATION_REQUIRED');
  const screenshot = await api(paused.actionRequired!.screenshotUrl!.replace('/api/v1', ''));
  assert.deepEqual(Buffer.from(await screenshot.arrayBuffer()), png);
  assert.equal((await (await api('/tasks?status=needs_user_action')).json()).tasks.length, 1);
  assert.equal((await api(route + '/resume', 'POST')).status, 200);
  await wait(task.id, 'succeeded');
  assert.equal((await api(route + '/resume', 'POST')).status, 409);
  const done = TaskRecordSchema.parse((await (await api(route)).json()).task);
  const asset = done.assets[0];
  assert.equal(asset.sha256, createHash('sha256').update(mp4).digest('hex'));
  assert.equal((await (await api('/assets?kind=video&taskId=' + done.id)).json()).assets.length, 1);
  const meta = await (await api('/assets/' + asset.id + '/meta')).json();
  assert.equal(meta.sourceUrl, 'https://storage.googleapis.com/output');
  const file = '/assets/' + asset.id + '/file';
  assert.deepEqual(Buffer.from(await (await api(file)).arrayBuffer()), mp4);
  for (const [range, start, end] of [['bytes=4-7', 4, 7], ['bytes=-4', 12, 15], ['bytes=2-', 2, 15]] as const) {
    const partial = await api(file, 'GET', undefined, { Range: range });
    assert.equal(partial.status, 206);
    assert.equal(partial.headers.get('accept-ranges'), 'bytes');
    assert.equal(partial.headers.get('content-range'), 'bytes ' + start + '-' + end + '/16');
    assert.deepEqual(Buffer.from(await partial.arrayBuffer()), mp4.subarray(start, end + 1));
  }
  assert.equal((await api(file, 'GET', undefined, { Range: 'bytes=500-' })).status, 416);
});

test('serial per profile, parallel across profiles, abort running and queued tasks', async t => {
  const { api, driver, wait } = await fixture(t);
  const add = async (prompt: string, profileId = 'default') =>
    (await (await api('/tasks', 'POST', { ...input, prompt, profileId })).json()).task.id;
  const running = await add('block');
  await wait(running, 'running');
  const queued = await add('queued');
  assert.equal((await api('/profiles/default/stop', 'POST')).status, 409);
  await api('/profiles', 'POST', { id: 'other', label: 'Other' });
  await wait(await add('sunset', 'other'), 'succeeded');
  assert.ok(!driver.calls.includes(queued));
  for (const id of [queued, running]) {
    await api('/tasks/' + id + '/cancel', 'POST');
    await wait(id, 'canceled');
  }
  assert.equal((await wait(await add('quota'), 'failed')).error?.code, 'QUOTA_EXHAUSTED');
  assert.equal((await wait(await add('policy'), 'failed')).error?.code, 'POLICY_REJECTED');
  assert.ok(!driver.calls.includes(queued));
});

test('SSE Last-Event-ID replay then live events in increasing order', { timeout: 8000 }, async t => {
  const { config, manager } = await fixture(t);
  const first = manager.bus.publish('daemon.ready', {});
  const second = manager.bus.publish('profile.updated', { profileId: 'default' });
  const client = new DaemonClient(config);
  const stream = client.events(AbortSignal.timeout(5000), first.id);
  try {
    assert.deepEqual((await stream.next()).value, second);
    const live = manager.bus.publish('extension.heartbeat', { title: 'Flow' });
    assert.deepEqual((await stream.next()).value, live);
  } finally {
    await stream.return(undefined);
  }
});

test('asset detail, prompt search, retry, deletion and profile removal', async t => {
  const { api, wait } = await fixture(t);
  const firstRes = await api('/tasks', 'POST', { ...input, workflow: 'create_image', prompt: 'winter cabin snow' });
  const firstTask = (await firstRes.json()).task;
  const done = await wait(firstTask.id, 'succeeded');
  const asset = done.assets[0];
  const single = await (await api('/assets/' + asset.id)).json();
  assert.equal(single.asset.id, asset.id);
  assert.equal(single.asset.prompt, 'winter cabin snow');
  assert.equal(single.asset.workflow, 'create_image');
  assert.equal((await (await api('/assets?q=CABIN')).json()).assets.length, 1);
  assert.equal((await (await api('/assets?q=nonexistent')).json()).assets.length, 0);
  const retryRes = await api('/tasks/' + done.id + '/retry', 'POST');
  assert.equal(retryRes.status, 202);
  const retried = await wait((await retryRes.json()).task.id, 'succeeded');
  assert.notEqual(retried.id, done.id);
  assert.equal(retried.prompt, done.prompt);
  assert.equal((await (await api('/assets?limit=1&offset=1')).json()).assets.length, 1);

  assert.equal(existsSync(asset.filePath), true);
  assert.equal((await api('/assets/' + asset.id, 'DELETE')).status, 200);
  assert.equal((await api('/assets/' + asset.id)).status, 404);
  assert.equal(existsSync(asset.filePath), false);

  assert.equal((await api('/tasks/' + retried.id, 'DELETE')).status, 200);
  assert.equal((await api('/tasks/' + retried.id)).status, 404);
  assert.equal(existsSync(retried.assets[0].filePath), false);

  assert.equal((await api('/profiles/default', 'DELETE')).status, 400);
  assert.equal((await api('/profiles', 'POST', { id: 'alt', label: 'Alt Account' })).status, 201);
  assert.equal((await api('/profiles/alt', 'DELETE')).status, 200);
  assert.equal((await api('/profiles/alt/status')).status, 404);
});
