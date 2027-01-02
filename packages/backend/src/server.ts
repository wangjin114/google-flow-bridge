import { randomUUID, timingSafeEqual } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { Readable } from 'node:stream';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { getMimeType } from 'hono/utils/mime';
import { z, ZodError } from 'zod';
import {
  DEFAULT_SELECTOR_REGISTRY, ExtensionHeartbeatSchema, LaunchProfileInputSchema, PatchSelectorsInputSchema,
  TaskStatusSchema, mergeSelectorRegistry, type HealthResponse, type McpConfigResponse,
} from '@flow-studio/protocol';
import { flowUrl, InputError, version, type Config } from './config.js';
import { atomicWrite, checkImage, maxUpload } from './media-capture.js';
import type { TaskManager } from './task-manager.js';

const limit = z.coerce.number().int().min(1).max(1000).optional();
const offset = z.coerce.number().int().min(0).max(100000).optional();
const localOrigin = /^(?:http:\/\/(?:127\.0\.0\.1|localhost)(?::\d{1,5})?|chrome-extension:\/\/[a-z0-9_-]+)$/i;

function authorized(value: string | undefined, token: string) {
  return !!value && Buffer.byteLength(value) === Buffer.byteLength(token) &&
    timingSafeEqual(Buffer.from(value), Buffer.from(token));
}

async function localFile(root: string, file: string) {
  const relative = path.relative(root, file);
  if (path.isAbsolute(relative) || relative === '..' || relative.startsWith('..' + path.sep))
    throw new InputError('File not found', 404);
  const actual = await realpath(file).catch(() => '');
  const rootReal = await realpath(root).catch(() => '');
  if (!actual || !rootReal) throw new InputError('File not found', 404);
  const actualCmp = process.platform === 'win32' ? actual.toLowerCase() : actual;
  const rootCmp = process.platform === 'win32' ? (rootReal + path.sep).toLowerCase() : (rootReal + path.sep);
  if (!actualCmp.startsWith(rootCmp)) throw new InputError('File not found', 404);
  return actual;
}

async function streamFile(c: Context, root: string, file: string, mime: string) {
  const actual = await localFile(root, file);
  const info = await stat(actual);
  if (!info.isFile()) throw new InputError('File not found', 404);
  const size = info.size;
  const range = c.req.header('range');
  let start = 0, end = size - 1;
  c.header('Accept-Ranges', 'bytes');
  c.header('Content-Type', mime);
  if (range !== undefined) {
    const match = /^bytes=(\d*)-(\d*)$/i.exec(range);
    if (match?.[1]) {
      start = Number(match[1]);
      if (match[2]) end = Math.min(end, Number(match[2]));
    } else if (match?.[2]) start = Math.max(0, size - Number(match[2]));
    else start = size;
    if (start >= size || end < start) {
      c.header('Content-Range', 'bytes */' + size);
      return c.body(null, 416);
    }
    c.header('Content-Range', 'bytes ' + start + '-' + end + '/' + size);
  }
  c.header('Content-Length', String(end - start + 1));
  const stream = size && c.req.method !== 'HEAD' ? Readable.toWeb(createReadStream(actual, { start, end })) : null;
  if (!stream) return c.body(null, range ? 206 : 200);
  return c.body(stream as ReadableStream<Uint8Array>, range ? 206 : 200);
}

async function parseUpload(c: Context) {
  if (c.req.header('Content-Type')?.startsWith('multipart/form-data')) {
    const form = await c.req.formData().catch(() => { throw new InputError('Invalid form'); });
    const file = form.get('file');
    if (!(file instanceof File)) throw new InputError('Expected a file field');
    return { fileName: file.name, mimeType: file.type, data: Buffer.from(await file.arrayBuffer()) };
  }
  const { fileName, mimeType, base64 } = z.object({
    fileName: z.string().min(1).max(255), mimeType: z.string(), base64: z.string().min(1),
  }).parse(await c.req.json());
  if (base64.length % 4 || /[^A-Za-z0-9+/=]/.test(base64)) throw new InputError('Invalid base64');
  const data = Buffer.from(base64, 'base64');
  if (data.toString('base64') !== base64) throw new InputError('Invalid base64');
  return { fileName, mimeType, data };
}

function mcpConfig(config: Config): McpConfigResponse {
  const mcpEntryPath = path.resolve(import.meta.dirname, 'mcp.js');
  const cliEntryPath = path.resolve(import.meta.dirname, 'cli.js');
  const env: Record<string, string> = {
    FLOW_PORT: String(config.port),
    FLOW_DATA_DIR: config.dataDir,
    FLOW_CDP_PORT: String(config.defaultCdpPort),
  };
  if (process.versions.electron || process.env.ELECTRON_RUN_AS_NODE === '1') {
    env.ELECTRON_RUN_AS_NODE = '1';
  }
  if (process.env.FLOW_WEB_DIST_DIR) {
    env.FLOW_WEB_DIST_DIR = config.webDistDir;
  }
  if (process.env.FLOW_LOGO_ENGINE_DIR) {
    env.FLOW_LOGO_ENGINE_DIR = config.logoEngineDir;
  }
  const command = process.execPath;
  const entry = { command, args: [mcpEntryPath], env };
  const codexToml = ['[mcp_servers.google_flow]', 'command = ' + JSON.stringify(command),
    'args = ' + JSON.stringify(entry.args), '[mcp_servers.google_flow.env]',
    ...Object.entries(env).map(([k, v]) => k + ' = ' + JSON.stringify(v))].join('\n');
  return { daemonUrl: 'http://' + config.host + ':' + config.port, dataDir: config.dataDir, mcpEntryPath, cliEntryPath,
    snippets: { t3Code: { mcpServers: { google_flow: entry } }, claudeDesktop: { mcpServers: { google_flow: entry } }, codexToml } };
}

function eventStream(c: Context, manager: TaskManager) {
  const { store, bus } = manager;
  const last = c.req.header('last-event-id');
  let cursor = last ? z.coerce.number().int().nonnegative().safe().parse(last) : store.latestEventId();
  const encoder = new TextEncoder();
  let cleanup = () => {};
  let flush = () => {};
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      const send = (text: string) => {
        if (closed) return false;
        try {
          controller.enqueue(encoder.encode(text));
          return true;
        } catch {
          cleanup();
          return false;
        }
      };
      flush = () => {
        if (closed || (controller.desiredSize ?? 0) <= 0) return;
        for (const event of store.eventsAfter(cursor, 50)) {
          if (!send('id: ' + event.id + '\nevent: ' + event.type + '\ndata: ' + JSON.stringify(event) + '\n\n')) break;
          cursor = Number(event.id);
          if ((controller.desiredSize ?? 0) <= 0) break;
        }
      };
      const unsubscribe = bus.subscribe(flush);
      const ping = setInterval(() => { if (!closed && (controller.desiredSize ?? 0) > 0) send(': ping\n\n'); }, 15000);
      ping.unref();
      cleanup = () => { closed = true; unsubscribe(); clearInterval(ping); };
      c.req.raw.signal.addEventListener('abort', cleanup, { once: true });
      send(': connected\n\n');
    },
    pull() { flush(); },
    cancel() { cleanup(); },
  });
  return c.body(body, 200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache, no-transform' });
}

export function createApp(manager: TaskManager, token: string, onStop?: () => void) {
  const { store, driver, bus } = manager;
  const { config } = store;
  const app = new Hono();
  app.onError((error, c) => {
    if (error instanceof InputError) return c.json({ error: error.message }, error.status);
    if (error instanceof ZodError) return c.json({ error: 'Invalid input: ' + error.issues.map(i => i.path.join('.')).join(', ') }, 400);
    if (error instanceof SyntaxError) return c.json({ error: 'Malformed JSON' }, 400);
    return c.json({ error: 'Unable to complete request' }, 500);
  });
  app.use('*', async (c, next) => {
    c.header('X-Content-Type-Options', 'nosniff');
    c.header('Referrer-Policy', 'no-referrer');
    c.header('Cache-Control', 'no-store');
    const host = c.req.header('host') || new URL(c.req.url).host;
    if (!/^(?:localhost|127\.0\.0\.1)(?::\d+)?$/i.test(host)) return c.json({ error: 'Invalid host' }, 403);
    const origin = c.req.header('Origin');
    if (origin !== undefined && !localOrigin.test(origin)) return c.json({ error: 'Forbidden origin' }, 403);
    if (!c.req.path.startsWith('/api/v1/')) return next();
    c.header('Vary', 'Origin');
    if (origin) {
      c.header('Access-Control-Allow-Origin', origin);
      c.header('Access-Control-Allow-Methods', 'GET, POST, PUT, DELETE, OPTIONS');
      c.header('Access-Control-Allow-Headers', 'Authorization, Content-Type, Idempotency-Key, Last-Event-ID, Range');
      c.header('Access-Control-Expose-Headers', 'Accept-Ranges, Content-Range, Content-Length');
    }
    if (c.req.method === 'OPTIONS') return c.body(null, 204);
    const queryTokenAllowed = c.req.method === 'GET' && (
      c.req.path === '/api/v1/events' ||
      c.req.path === '/api/v1/diagnostics/screenshot' ||
      /^\/api\/v1\/(?:assets\/[^/]+\/(?:file|original)|uploads\/[^/]+\/file)$/.test(c.req.path)
    );
    const bearer = /^Bearer (.+)$/i.exec(c.req.header('Authorization') ?? '')?.[1];
    if (!(c.req.method === 'GET' && c.req.path === '/api/v1/health') &&
        !authorized(bearer, token) && !(queryTokenAllowed && authorized(c.req.query('token'), token)))
      return c.json({ error: 'Unauthorized' }, 401);
    return next();
  });
  const api = new Hono();
  api.use('*', (c, next) => !['POST', 'PUT'].includes(c.req.method) ? next() : bodyLimit({
    maxSize: c.req.path === '/api/v1/uploads' ? Math.ceil(maxUpload * 4 / 3) + 65536 : 1024 * 1024,
    onError: ctx => ctx.json({ error: 'Request too large' }, 413),
  })(c, next));
  api.get('/health', c => c.json({
    ok: true, version, uptimeSec: process.uptime(), port: config.port, dataDir: config.dataDir, authRequired: true,
    defaultProfileId: 'default', activeTasks: store.activeCount(),
    logoRemovalAvailable: manager.logoCleaner.available,
    profilesSummary: store.listProfiles().map(({ id, label, state, running, loggedIn, cdpPort }) =>
      ({ id, label, state, running, loggedIn, cdpPort })),
  } satisfies HealthResponse));
  api.get('/settings', c => c.json(manager.getSettings()));
  api.put('/settings', async c => c.json(manager.updateSettings(await c.req.json())));
  if (onStop) api.post('/daemon/stop', c => {
    setTimeout(onStop, 50);
    return c.json({ ok: true });
  });
  const status = async (id: string) => {
    store.profile(id);
    return store.saveProfile(await driver.getProfileStatus(id));
  };
  api.get('/profiles', async c => c.json({ profiles: await Promise.all(store.listProfiles().map(p => status(p.id))) }));
  api.post('/profiles', async c => c.json({ profile: manager.recordProfile(store.createProfile(await c.req.json())) }, 201));
  api.get('/profiles/:id/status', async c => c.json({ profile: await status(c.req.param('id')) }));
  api.post('/profiles/:id/launch', async c => {
    const input = LaunchProfileInputSchema.parse(JSON.parse((await c.req.text()) || '{}'));
    if (input.openUrl) input.openUrl = flowUrl(input.openUrl);
    const id = c.req.param('id');
    const profile = await manager.controlProfile(id, () => driver.launchProfile(id, input));
    return c.json({ profile, screenshotUrl: '/api/v1/diagnostics/screenshot?profileId=' + id });
  });
  api.post('/profiles/:id/stop', async c => {
    const id = c.req.param('id');
    return c.json({ profile: await manager.controlProfile(id, () => driver.stopProfile(id)) });
  });
  api.delete('/profiles/:id', c => c.json(manager.deleteProfile(c.req.param('id'))));

  api.post('/uploads', async c => {
    const { fileName, mimeType, data } = await parseUpload(c);
    if (/[\\/\0]/.test(fileName) || fileName.length > 255) throw new InputError('Invalid filename');
    const ext = checkImage(fileName, mimeType, data);
    const uploadId = randomUUID();
    const filePath = path.join(config.uploadsDir, uploadId + ext);
    await atomicWrite(filePath, data);
    return c.json(store.addUpload({ uploadId, fileName, filePath, mimeType, bytes: data.length,
      previewUrl: '/api/v1/uploads/' + uploadId + '/file' }), 201);
  });
  api.get('/uploads/:id/file', c => {
    const upload = store.upload(c.req.param('id'));
    return streamFile(c, config.uploadsDir, upload.filePath, upload.mimeType);
  });
  api.post('/tasks', async c => c.json({ task: manager.enqueueTask(await c.req.json(),
    z.string().min(1).max(256).optional().parse(c.req.header('Idempotency-Key'))) }, 202));
  api.get('/tasks', c => c.json({ tasks: store.listTasks({
    status: TaskStatusSchema.optional().parse(c.req.query('status')),
    profileId: c.req.query('profileId'),
    q: c.req.query('q'),
    limit: limit.parse(c.req.query('limit')),
    offset: offset.parse(c.req.query('offset')),
  }) }));
  api.get('/tasks/:id', c => c.json({ task: store.task(c.req.param('id')) }));
  api.post('/tasks/:id/resume', c => c.json({ task: manager.resumeTask(c.req.param('id')) }));
  api.post('/tasks/:id/cancel', c => c.json({ task: manager.cancelTask(c.req.param('id')) }));
  api.post('/tasks/:id/retry', c => c.json({ task: manager.retryTask(c.req.param('id')) }, 202));
  api.delete('/tasks/:id', async c => c.json(await manager.deleteTask(c.req.param('id'))));
  api.get('/assets', c => c.json({ assets: store.listAssets({
    kind: z.enum(['video', 'image']).optional().parse(c.req.query('kind')),
    taskId: c.req.query('taskId'),
    q: c.req.query('q'),
    limit: limit.parse(c.req.query('limit')),
    offset: offset.parse(c.req.query('offset')),
  }) }));
  api.get('/assets/:id', c => c.json({ asset: store.asset(c.req.param('id')) }));
  api.delete('/assets/:id', async c => c.json(await manager.deleteAsset(c.req.param('id'))));
  api.post('/assets/:id/remove-logo', c => {
    const result = manager.removeAssetLogo(c.req.param('id'));
    return c.json(result, result.queued ? 202 : 200);
  });
  api.post('/assets/:id/restore-original', async c => c.json({ asset: await manager.restoreAssetOriginal(c.req.param('id')) }));
  api.get('/assets/:id/file', c => {
    const asset = store.asset(c.req.param('id'));
    return streamFile(c, config.outputsDir, asset.filePath, asset.mimeType);
  });
  api.get('/assets/:id/original', c => {
    const asset = store.asset(c.req.param('id'));
    if (!asset.originalFilePath) throw new InputError('No preserved original file for this asset', 404);
    return streamFile(c, config.outputsDir, asset.originalFilePath, asset.mimeType);
  });
  api.get('/assets/:id/meta', async c => {
    const file = await localFile(config.outputsDir, store.asset(c.req.param('id')).metadataPath);
    return c.json(JSON.parse(await readFile(file, 'utf8')));
  });

  api.get('/diagnostics/dom', async c => {
    const id = store.profile(c.req.query('profileId') ?? 'default').id;
    return c.json(await driver.probeDom(id, c.req.query('selectorKey')));
  });
  api.get('/diagnostics/screenshot', async c => {
    const taskId = c.req.query('taskId');
    if (taskId) {
      const file = path.join(config.outputsDir, store.task(taskId).id, 'diagnostic.png');
      return streamFile(c, config.outputsDir, file, 'image/png');
    }
    const id = store.profile(c.req.query('profileId') ?? 'default').id;
    return c.body(new Uint8Array(await driver.captureScreenshot(id)), 200, { 'Content-Type': 'image/png' });
  });
  const selectors = () => ({ defaults: DEFAULT_SELECTOR_REGISTRY, overrides: store.overrides(), effective: store.selectors() });
  api.get('/selectors', c => c.json(selectors()));
  api.put('/selectors/overrides', async c => {
    const { profileId, validate, overrides } = PatchSelectorsInputSchema.parse(await c.req.json());
    let probe;
    if (validate) {
      store.profile(profileId);
      const previous = JSON.stringify(store.overrides());
      const candidate = mergeSelectorRegistry(DEFAULT_SELECTOR_REGISTRY, store.validateOverrides(overrides));
      probe = await driver.probeDom(profileId, undefined, candidate);
      if (JSON.stringify(store.overrides()) !== previous) throw new InputError('Selectors changed during validation', 409);
    }
    store.saveOverrides(overrides);
    return c.json({ ...selectors(), probe });
  });
  api.delete('/selectors/overrides', c => { store.saveOverrides({}); return c.json(selectors()); });
  api.post('/extension/heartbeat', async c => {
    const heartbeat = ExtensionHeartbeatSchema.parse(await c.req.json());
    heartbeat.tabUrl = flowUrl(heartbeat.tabUrl);
    if (heartbeat.projectUrl) heartbeat.projectUrl = flowUrl(heartbeat.projectUrl);
    bus.publish('extension.heartbeat', heartbeat);
    return c.json({ ok: true });
  });
  api.get('/mcp-config', c => c.json(mcpConfig(config)));
  api.get('/events', c => eventStream(c, manager));
  app.route('/api/v1', api);

  app.get('/', async c => {
    const html = await readFile(path.join(config.webDistDir, 'index.html'), 'utf8').catch(() => undefined);
    if (!html) return c.text('Web Studio has not been built.', 503);
    c.header(
      'Content-Security-Policy',
      "default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self'"
    );
    return c.html(html.replace(/<head\b[^>]*>/i, head => head + '<meta name="flow-bridge-token" content="' + token + '">'));
  });
  app.get('/assets/*', c => {
    const root = path.join(config.webDistDir, 'assets');
    let decoded: string;
    try {
      decoded = decodeURIComponent(c.req.path.slice('/assets/'.length));
    } catch {
      throw new InputError('Invalid asset path', 400);
    }
    const file = path.resolve(root, decoded);
    return streamFile(c, root, file, getMimeType(file) || 'application/octet-stream');
  });
  return app;
}
