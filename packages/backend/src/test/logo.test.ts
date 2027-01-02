import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { readFile, writeFile } from 'node:fs/promises';
import { once } from 'node:events';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { deflateSync } from 'node:zlib';
import { createAdaptorServer } from '@hono/node-server';
import { DaemonSettingsResponseSchema, type MediaAsset } from '@flow-studio/protocol';
import { discoverBrowser } from '../browser.js';
import { loadToken } from '../config.js';
import { createPlaywrightLogoEngine, logoEngineAvailable, type LogoEngine } from '../logo-engine.js';
import {
  acceptCleanedImage,
  acceptCleanedVideo,
  classifyLogoFailure,
  cleanBitrateMbps,
  mp4Duration,
  parseImageDimensions,
  probeImageDimensions,
  probeVideoDuration,
} from '../media-probe.js';
import { createApp } from '../server.js';
import { Store } from '../store.js';
import { TaskManager } from '../task-manager.js';
import { cleanup, input, MockDriver, tempConfig } from './helpers.js';

function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c ^= buf[i]!;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Uint8Array): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcInput = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(crcInput), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}

function encodeRgbaPng(width: number, height: number, rgba: Uint8Array): Buffer {
  const sig = Buffer.from('89504e470d0a1a0a', 'hex');
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const rowOff = y * (stride + 1);
    raw[rowOff] = 0; // filter None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, rowOff + 1);
  }
  const idat = deflateSync(raw, { level: 1 });
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]);
}

function buildFakeMp4(durationMs: number, payloadBytes = 24_000): Buffer {
  const ftyp = Buffer.from('00000018667479706d703432000000006d70343269736f6d', 'hex');
  const mvhd = Buffer.alloc(40);
  mvhd.writeUInt32BE(40, 0);
  mvhd.write('mvhd', 4, 'ascii');
  mvhd[8] = 0; // version 0
  mvhd.writeUInt32BE(1000, 20); // timescale = 1000
  mvhd.writeUInt32BE(durationMs, 24); // duration in ms
  const moov = Buffer.alloc(8 + mvhd.length);
  moov.writeUInt32BE(moov.length, 0);
  moov.write('moov', 4, 'ascii');
  mvhd.copy(moov, 8);
  const mdat = Buffer.alloc(8 + payloadBytes);
  mdat.writeUInt32BE(mdat.length, 0);
  mdat.write('mdat', 4, 'ascii');
  return Buffer.concat([ftyp, moov, mdat]);
}

async function logoFixture(t: test.TestContext, engine: LogoEngine | null, videoBuf = buildFakeMp4(4000)) {
  const config = tempConfig();
  const token = loadToken(config);
  const store = new Store(config);
  const driver = new MockDriver(store);
  const origExec = driver.executeTask.bind(driver);
  driver.executeTask = async (task, exec) => {
    const assets = await origExec(task, exec);
    // Replace stub media bytes with valid probed media so LogoCleaner checks pass realistically.
    for (const asset of assets) {
      const replacement =
        asset.kind === 'video'
          ? videoBuf
          : encodeRgbaPng(64, 64, new Uint8Array(64 * 64 * 4).fill(120));
      await writeFile(asset.filePath, replacement);
      const { createHash } = await import('node:crypto');
      const sha256 = createHash('sha256').update(replacement).digest('hex');
      asset.bytes = replacement.length;
      asset.sha256 = sha256;
    }
    return assets;
  };
  const manager = new TaskManager(store, driver, engine);
  const app = createApp(manager, token);
  const server = createAdaptorServer({ fetch: app.fetch, overrideGlobalObjects: false }) as import('node:http').Server;
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  config.port = (server.address() as import('node:net').AddressInfo).port;
  const base = 'http://127.0.0.1:' + config.port;
  t.after(async () => {
    const closed = new Promise<void>((resolve) => server.close(() => resolve()));
    server.closeAllConnections();
    await closed;
    await manager.shutdown();
    store.close();
    cleanup(config);
  });
  function api(route: string, method = 'GET', body?: unknown, headers: Record<string, string> = {}) {
    return fetch(base + '/api/v1' + route, {
      method,
      body: body === undefined ? undefined : JSON.stringify(body),
      headers: { Authorization: 'Bearer ' + token, ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), ...headers },
      signal: AbortSignal.timeout(8000),
    });
  }
  async function waitTask(id: string) {
    for (let i = 0; i < 200; i++) {
      const task = store.task(id);
      if (task.status === 'succeeded' || task.status === 'failed') return task;
      await delay(10);
    }
    throw new Error('Task did not settle');
  }
  return { config, token, store, manager, base, api, waitTask };
}

test('pure media probe and logo acceptance domain rules', () => {
  const sampleMp4 = buildFakeMp4(4032, 16_000);
  assert.equal(mp4Duration(sampleMp4), 4032);

  const samplePng = encodeRgbaPng(128, 96, new Uint8Array(128 * 96 * 4));
  assert.deepEqual(parseImageDimensions(samplePng), { width: 128, height: 96 });

  // Synthetic JPEG SOF0 header
  const fakeJpeg = Buffer.from([
    0xff, 0xd8, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00,
    0xff, 0xc0, 0x00, 0x0b, 0x08, 0x03, 0x00, 0x04, 0x00, 0x01, 0x01, 0x11, 0x00,
  ]);
  assert.deepEqual(parseImageDimensions(fakeJpeg), { width: 1024, height: 768 });

  // Synthetic WebP VP8X header (width=640, height=360 -> stored as -1)
  const fakeWebp = Buffer.alloc(30);
  fakeWebp.write('RIFF', 0, 'ascii');
  fakeWebp.write('WEBP', 8, 'ascii');
  fakeWebp.write('VP8X', 12, 'ascii');
  const w = 639;
  const h = 359;
  fakeWebp[24] = w & 0xff;
  fakeWebp[25] = (w >> 8) & 0xff;
  fakeWebp[26] = (w >> 16) & 0xff;
  fakeWebp[27] = h & 0xff;
  fakeWebp[28] = (h >> 8) & 0xff;
  fakeWebp[29] = (h >> 16) & 0xff;
  assert.deepEqual(parseImageDimensions(fakeWebp), { width: 640, height: 360 });

  assert.equal(cleanBitrateMbps({ bytes: 2_000_000, durationMs: 4000 }), 8);
  assert.equal(acceptCleanedVideo({ sourceMs: 4000, cleanedMs: 4100, cleanedBytes: 20_000, sourceBytes: 24_000 }).ok, true);
  assert.equal(acceptCleanedVideo({ sourceMs: 4000, cleanedMs: 3000, cleanedBytes: 20_000, sourceBytes: 24_000 }).ok, false);
  assert.equal(acceptCleanedVideo({ sourceMs: 4000, cleanedMs: 4000, cleanedBytes: 1000, sourceBytes: 24_000 }).ok, false);
  assert.equal(acceptCleanedImage({ source: { width: 64, height: 64 }, cleaned: { width: 64, height: 64 }, cleanedBytes: 500 }).ok, true);
  assert.equal(acceptCleanedImage({ source: { width: 64, height: 64 }, cleaned: { width: 32, height: 32 }, cleanedBytes: 500 }).ok, false);

  assert.equal(classifyLogoFailure('视频水印检测置信度偏低，已停止导出').state, 'none');
  assert.equal(classifyLogoFailure('low confidence: no watermark').state, 'none');
  assert.equal(classifyLogoFailure('WebCodecs H.264 unavailable').state, 'failed');
  assert.equal(classifyLogoFailure('timeout while processing').state, 'failed');
});

test('auto logo removal preserves original on immutable sibling path, supports restore and query-token streaming', async (t) => {
  const cleanedMp4 = buildFakeMp4(4010, 26_000);
  const cleanedBytes = Buffer.from(cleanedMp4);
  cleanedBytes[cleanedBytes.length - 1] = 0x7f;

  let cleanCalls = 0;
  const fakeEngine: LogoEngine = {
    async clean({ outputPath }) {
      cleanCalls++;
      await writeFile(outputPath, cleanedBytes);
    },
  };

  const { api, base, token, store, manager, waitTask } = await logoFixture(t, fakeEngine);

  const settingsRes = DaemonSettingsResponseSchema.parse(await (await api('/settings')).json());
  assert.equal(settingsRes.settings.removeLogo, true);
  assert.equal(settingsRes.capabilities.logoRemovalAvailable, true);

  const created = await (await api('/tasks', 'POST', input)).json();
  const doneTask = await waitTask(created.task.id);
  const assetId = doneTask.assets[0]!.id;
  await manager.logoCleaner.idle();

  assert.equal(cleanCalls, 1);
  const assetRes = await (await api('/assets/' + assetId)).json();
  const asset = assetRes.asset as MediaAsset;
  assert.equal(asset.logoState, 'removed');
  assert.ok(asset.fileName.includes('.clean.'));
  assert.ok(asset.originalFilePath && existsSync(asset.originalFilePath));
  assert.ok(existsSync(asset.filePath));
  assert.notEqual(asset.filePath, asset.originalFilePath);
  assert.equal(asset.originalFileUrl, `/api/v1/assets/${assetId}/original`);

  // Task hydration reflects updated asset automatically
  const refreshedTask = (await (await api('/tasks/' + doneTask.id)).json()).task;
  assert.equal(refreshedTask.assets[0].logoState, 'removed');
  assert.equal(refreshedTask.assets[0].sha256, asset.sha256);

  // Query token works on both /file and /original
  const cleanedStream = await fetch(`${base}/api/v1/assets/${assetId}/file?token=${token}`);
  assert.equal(cleanedStream.status, 200);
  assert.deepEqual(Buffer.from(await cleanedStream.arrayBuffer()), cleanedBytes);

  const origStream = await fetch(`${base}/api/v1/assets/${assetId}/original?token=${token}`);
  assert.equal(origStream.status, 200);
  assert.equal(Buffer.from(await origStream.arrayBuffer()).length, asset.originalBytes);

  // Range 206 support on /original
  const origRange = await fetch(`${base}/api/v1/assets/${assetId}/original?token=${token}`, {
    headers: { Range: 'bytes=0-15' },
  });
  assert.equal(origRange.status, 206);
  assert.equal((await origRange.arrayBuffer()).byteLength, 16);

  // Sidecar preserves original metadata fields
  const sidecar = JSON.parse(await readFile(asset.metadataPath, 'utf8'));
  assert.equal(sidecar.prompt, 'sunset');
  assert.equal(sidecar.logoState, 'removed');
  assert.equal(sidecar.originalFilePath, asset.originalFilePath);

  // Second remove-logo call is idempotent and does not re-clean
  const dup = await api(`/assets/${assetId}/remove-logo`, 'POST');
  assert.equal(dup.status, 200);
  assert.equal((await dup.json()).queued, false);
  assert.equal(cleanCalls, 1);

  // Restore original flips pointer back and deletes cleaned sibling
  const cleanedPathBeforeRestore = asset.filePath;
  const restoredRes = await api(`/assets/${assetId}/restore-original`, 'POST');
  assert.equal(restoredRes.status, 200);
  const restored = (await restoredRes.json()).asset as MediaAsset;
  assert.equal(restored.logoState, undefined);
  assert.equal(restored.originalFilePath, undefined);
  assert.equal(restored.filePath, asset.originalFilePath);
  assert.equal(existsSync(cleanedPathBeforeRestore), false);
  assert.equal(existsSync(restored.filePath), true);

  // Deleting asset after re-clean removes BOTH cleaned and original files
  await api(`/assets/${assetId}/remove-logo`, 'POST');
  await manager.logoCleaner.idle();
  const recleaned = store.asset(assetId);
  assert.equal(recleaned.logoState, 'removed');
  const cleanFile = recleaned.filePath;
  const origFile = recleaned.originalFilePath!;
  assert.equal((await api('/assets/' + assetId, 'DELETE')).status, 200);
  assert.equal(existsSync(cleanFile), false);
  assert.equal(existsSync(origFile), false);
});

test('per-task override, no-watermark detection, corrupted output refusal, and resolveUpload compatibility', async (t) => {
  let mode: 'none' | 'bad_length' | 'clean_image' = 'none';
  const fakeEngine: LogoEngine = {
    async clean({ outputPath }) {
      if (mode === 'none') throw new Error('low confidence: no watermark');
      if (mode === 'bad_length') {
        await writeFile(outputPath, buildFakeMp4(1500, 22_000));
        return;
      }
      await writeFile(outputPath, encodeRgbaPng(64, 64, new Uint8Array(64 * 64 * 4).fill(200)));
    },
  };

  const { api, store, manager, waitTask } = await logoFixture(t, fakeEngine);

  // Turn global removeLogo off
  const off = DaemonSettingsResponseSchema.parse(
    await (await api('/settings', 'PUT', { removeLogo: false })).json()
  );
  assert.equal(off.settings.removeLogo, false);

  // Task inheriting off -> stays uncleaned
  const t1 = await waitTask((await (await api('/tasks', 'POST', input)).json()).task.id);
  await manager.logoCleaner.idle();
  assert.equal(store.asset(t1.assets[0]!.id).logoState, undefined);

  // Task explicitly requesting removeLogo: true -> hits no-watermark path
  const t2 = await waitTask(
    (await (await api('/tasks', 'POST', { ...input, options: { removeLogo: true } })).json()).task.id
  );
  await manager.logoCleaner.idle();
  assert.equal(store.asset(t2.assets[0]!.id).logoState, 'none');
  assert.equal(store.asset(t2.assets[0]!.id).originalFilePath, undefined);

  // Corrupted video duration is rejected and original kept
  mode = 'bad_length';
  await api(`/assets/${t1.assets[0]!.id}/remove-logo`, 'POST');
  await manager.logoCleaner.idle();
  assert.equal(store.asset(t1.assets[0]!.id).logoState, 'failed');
  assert.equal(store.asset(t1.assets[0]!.id).originalFilePath, undefined);

  // Cleaned image still passes store.resolveUpload for frames_to_video chaining
  mode = 'clean_image';
  const imgTask = await waitTask(
    (await (await api('/tasks', 'POST', { prompt: 'watch', workflow: 'create_image', options: { removeLogo: true } })).json()).task.id
  );
  await manager.logoCleaner.idle();
  const imgAsset = store.asset(imgTask.assets[0]!.id);
  assert.equal(imgAsset.logoState, 'removed');
  assert.equal(store.resolveUpload(imgAsset.filePath), imgAsset.filePath);
  assert.equal(store.resolveUpload(imgAsset.originalFilePath!), imgAsset.originalFilePath);
});

test('deleteAsset aborts an in-flight logo clean cleanly without recreating files', async (t) => {
  let aborted = false;
  let startedResolve!: () => void;
  const started = new Promise<void>((resolve) => { startedResolve = resolve; });
  const slowEngine: LogoEngine = {
    async clean({ signal }) {
      startedResolve();
      await new Promise<void>((_resolve, reject) => {
        signal.addEventListener('abort', () => {
          aborted = true;
          reject(new Error('cancelled'));
        }, { once: true });
      });
    },
  };

  const { api, manager, waitTask } = await logoFixture(t, slowEngine);
  const done = await waitTask((await (await api('/tasks', 'POST', input)).json()).task.id);
  const assetId = done.assets[0]!.id;
  await started;

  // Restore while pending must return 409
  assert.equal((await api(`/assets/${assetId}/restore-original`, 'POST')).status, 409);

  // Delete aborts clean cleanly
  assert.equal((await api(`/assets/${assetId}`, 'DELETE')).status, 200);
  await manager.logoCleaner.idle();
  assert.equal(aborted, true);
});

test('startup resumePending sweeps stale part files and caps retry attempts against crash loops', async (t) => {
  const config = tempConfig();
  const store = new Store(config);
  const driver = new MockDriver(store);
  const origExec = driver.executeTask.bind(driver);
  driver.executeTask = async (task, exec) => {
    const assets = await origExec(task, exec);
    for (const asset of assets) {
      const vid = buildFakeMp4(4000, 24_000);
      await writeFile(asset.filePath, vid);
      asset.bytes = vid.length;
    }
    return assets;
  };
  const manager1 = new TaskManager(store, driver, null);
  t.after(async () => {
    await manager1.shutdown();
    store.close();
    cleanup(config);
  });

  const t1 = manager1.enqueueTask(input);
  const t2 = manager1.enqueueTask(input);
  for (let i = 0; i < 200; i++) {
    if (store.task(t1.id).status === 'succeeded' && store.task(t2.id).status === 'succeeded') break;
    await delay(10);
  }
  const a1 = store.task(t1.id).assets[0]!;
  const a2 = store.task(t2.id).assets[0]!;
  store.updateAssetLogoState(a1.id, { logoState: 'pending', logoAttempts: 1 });
  store.updateAssetLogoState(a2.id, { logoState: 'pending', logoAttempts: 2 });

  const stalePart = path.join(path.dirname(a1.filePath), `.${a1.id}.logo-deadbeef.part`);
  await writeFile(stalePart, Buffer.from('stale'));
  assert.equal(existsSync(stalePart), true);

  let cleanedIds: string[] = [];
  const fakeEngine: LogoEngine = {
    async clean({ outputPath }) {
      cleanedIds.push(path.basename(outputPath));
      await writeFile(outputPath, buildFakeMp4(4000, 25_000));
    },
  };
  const manager2 = new TaskManager(store, driver, fakeEngine);
  t.after(async () => {
    await manager2.shutdown();
  });
  await manager2.logoCleaner.idle();
  await delay(50);

  assert.equal(existsSync(stalePart), false, 'stale part file must be swept on startup');
  assert.equal(cleanedIds.length, 1, 'only pending asset below retry cap should be resumed');
  assert.equal(store.asset(a1.id).logoState, 'removed');
  assert.equal(store.asset(a2.id).logoState, 'failed');
});

test('real PlaywrightLogoEngine removes a real Gemini alpha logo and leaves an unmarked PNG untouched', { timeout: 60000 }, async (t) => {
  let executablePath: string;
  try {
    executablePath = discoverBrowser('auto');
  } catch {
    return t.skip('No local Chrome or Edge available');
  }
  const engineDir = path.resolve(import.meta.dirname, '../logo-engine');
  assert.equal(logoEngineAvailable(engineDir), true, 'dist/logo-engine must be built before running tests');

  const { WatermarkEngine } = await import('@pilio/gemini-watermark-remover/browser');
  const wmEngine = await WatermarkEngine.create();
  const alpha48 = await wmEngine.getAlphaMap(48);

  const width = 1024;
  const height = 1024;
  const basePixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const i = (y * width + x) * 4;
      const v = 70 + Math.round(25 * Math.sin(x / 70) + 15 * Math.cos(y / 61));
      basePixels[i] = v;
      basePixels[i + 1] = v + 10;
      basePixels[i + 2] = v + 20;
      basePixels[i + 3] = 255;
    }
  }
  const unmarkedPng = encodeRgbaPng(width, height, basePixels);

  const markedPixels = basePixels.slice();
  for (let y = 0; y < 48; y++) {
    for (let x = 0; x < 48; x++) {
      const i = ((height - 80 + y) * width + (width - 80 + x)) * 4;
      const a = alpha48[y * 48 + x] ?? 0;
      for (let c = 0; c < 3; c++) {
        markedPixels[i + c] = Math.round((markedPixels[i + c] ?? 0) * (1 - a) + 255 * a);
      }
    }
  }
  const markedPng = encodeRgbaPng(width, height, markedPixels);

  const config = tempConfig();
  const engine = createPlaywrightLogoEngine({ dir: engineDir, browserPath: executablePath });
  t.after(async () => {
    await engine.dispose?.();
    cleanup(config);
  });

  const unmarkedPath = path.join(config.dataDir, 'unmarked.png');
  const unmarkedOut = path.join(config.dataDir, 'unmarked.out.png');
  const markedPath = path.join(config.dataDir, 'marked.png');
  const markedOut = path.join(config.dataDir, 'marked.out.png');
  await writeFile(unmarkedPath, unmarkedPng);
  await writeFile(markedPath, markedPng);

  assert.deepEqual(await probeImageDimensions(markedPath), { width: 1024, height: 1024 });

  // Unmarked image must be rejected as low-confidence (no watermark)
  await assert.rejects(
    () =>
      engine.clean({
        file: unmarkedPath,
        outputPath: unmarkedOut,
        kind: 'image',
        mime: 'image/png',
        bitrateMbps: 8,
        signal: AbortSignal.timeout(30_000),
      }),
    /low confidence|no watermark/i
  );

  // Marked image must be cleaned with matching PNG format and 1024x1024 dimensions
  await engine.clean({
    file: markedPath,
    outputPath: markedOut,
    kind: 'image',
    mime: 'image/png',
    bitrateMbps: 8,
    signal: AbortSignal.timeout(30_000),
  });
  assert.equal(existsSync(markedOut), true);
  assert.deepEqual(await probeImageDimensions(markedOut), { width: 1024, height: 1024 });
  const cleanedBuf = await readFile(markedOut);
  assert.ok(cleanedBuf.length > 10_000);
  assert.notEqual(Buffer.compare(cleanedBuf, markedPng), 0);

  // Verify probeVideoDuration reads a real disk MP4 cleanly
  const sampleVideoPath = path.join(config.dataDir, 'sample.mp4');
  await writeFile(sampleVideoPath, buildFakeMp4(5200, 12_000));
  assert.equal(await probeVideoDuration(sampleVideoPath), 5200);
});
