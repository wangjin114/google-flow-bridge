import { createHash, randomUUID } from 'node:crypto';
import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { Locator, Page, Response } from 'playwright-core';
import type { MediaAsset, TaskRecord } from '@flow-studio/protocol';
import { InputError, isFlowOrigin, type Config } from './config.js';

export const maxUpload = 25 * 1024 * 1024;
const png = Buffer.from('89504e470d0a1a0a', 'hex');
export const extensions = { 'video/mp4': '.mp4', 'image/png': '.png', 'image/webp': '.webp', 'image/jpeg': '.jpg' };
export function detectMime(data: Buffer): keyof typeof extensions | undefined {
  if (data.toString('latin1', 4, 8) === 'ftyp') return 'video/mp4';
  if (data.subarray(0, 8).equals(png)) return 'image/png';
  if (data.toString('latin1', 0, 4) === 'RIFF' && data.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
  if (data[0] === 255 && data[1] === 216 && data[2] === 255) return 'image/jpeg';
}

export function checkImage(name: string, mime: string, data: Buffer) {
  if (data.length > maxUpload) throw new InputError('Image exceeds 25 MiB', 413);
  const actual = detectMime(data);
  if (!actual || actual === 'video/mp4' || mime !== actual ||
      path.extname(name).toLowerCase().replace(/^\.jpeg$/, '.jpg') !== extensions[actual])
    throw new InputError('Expected matching PNG, JPEG or WebP image, extension and MIME type');
  return extensions[actual];
}

export async function atomicWrite(file: string, bytes: Buffer) {
  const tmp = file + '.tmp';
  await writeFile(tmp, bytes, { mode: 0o600, flag: 'wx' }).catch(async e => {
    if (e.code !== 'EEXIST') await rm(tmp, { force: true });
    throw e;
  });
  try { await rename(tmp, file); } finally { await rm(tmp, { force: true }); }
}
export function digest(data: string | Buffer) { return createHash('sha256').update(data).digest('hex'); }

function cleanUrl(source?: string) {
  if (!source || !URL.canParse(source)) return;
  const url = new URL(source);
  if (url.protocol === 'https:') return url.origin + url.pathname;
}

export async function writeAsset(config: Config, task: TaskRecord, data: Buffer,
  capturedVia: MediaAsset['capturedVia'], source?: string): Promise<MediaAsset> {
  const mimeType = detectMime(data);
  const kind = task.workflow === 'create_image' ? 'image' : 'video';
  if (!mimeType?.startsWith(kind + '/') || !/^[\w-]+$/.test(task.id)) throw new InputError('Invalid media');
  const dir = path.join(config.outputsDir, task.id);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const id = randomUUID();
  const fileName = id + extensions[mimeType];
  const filePath = path.join(dir, fileName);
  const metadataPath = path.join(dir, id + '.meta.json');
  const asset: MediaAsset = { id, taskId: task.id, kind, mimeType, fileName, filePath, metadataPath,
    fileUrl: '/api/v1/assets/' + id + '/file', bytes: data.length, sha256: digest(data),
    capturedVia, createdAt: new Date().toISOString() };
  await atomicWrite(filePath, data);
  try {
    await atomicWrite(metadataPath, Buffer.from(JSON.stringify({ ...asset, sourceUrl: cleanUrl(source),
      workflow: task.workflow, prompt: task.prompt, options: task.options, profileId: task.profileId,
      projectUrl: cleanUrl(task.projectUrl) }, null, 2)));
  } catch (err) {
    await rm(filePath, { force: true });
    throw err;
  }
  return asset;
}

function allowedSource(url: string) {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === 'https:' && !u.port && !u.username && !u.password &&
    (isFlowOrigin(u.origin) || /(^|\.)(labs\.google|googleusercontent\.com|googleapis\.com|googlevideo\.com|gstatic\.com)$/.test(u.hostname));
}

// Match requests to newly rendered results, not unrelated avatars or preloaded history.
export function watchMedia(page: Page) {
  const urls = new Set<string>();
  const record = (res: Response) => {
    if (res.ok() && allowedSource(res.url()) && /^(video|image)\//.test(res.headers()['content-type'] ?? ''))
      urls.add(res.url());
  };
  page.on('response', record);
  return { urls, close: () => { page.off('response', record); } };
}

export async function networkBytes(page: Page, url: string) {
  if (!allowedSource(url)) return;
  const response = await page.context().request.get(url, { timeout: 20000, maxRedirects: 0 });
  try { return response.ok() ? await response.body() : undefined; }
  finally { await response.dispose(); }
}

export async function downloadBytes(page: Page, button: Locator, signal: AbortSignal) {
  const [download] = await Promise.all([
    page.waitForEvent('download', { timeout: 8000 }), button.click({ timeout: 4000 }),
  ]);
  const abort = () => { void download.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  const timer = setTimeout(abort, 60000);
  try {
    signal.throwIfAborted();
    const stream = await download.createReadStream();
    const chunks: Buffer[] = [];
    for await (const chunk of stream) chunks.push(Buffer.from(chunk));
    return Buffer.concat(chunks);
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', abort);
    await download.delete().catch(() => {});
  }
}

export async function elementBytes(page: Page, source: string) {
  const origin = new URL(page.url()).origin;
  const localBlob = (origin === 'https://labs.google' || isFlowOrigin(origin)) && source.startsWith('blob:' + origin + '/');
  if (!allowedSource(source) && !localBlob &&
      !/^data:image\/(png|jpeg|webp);base64,/.test(source)) return;
  const base64 = await page.evaluate(async url => {
    const response = await fetch(url, { signal: AbortSignal.timeout(30000), redirect: 'error' });
    if (!response.ok) return;
    const blob = await response.blob();
    if (blob.size < 8192) return;
    return new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result).split(',')[1]);
      reader.onerror = reject;
      reader.readAsDataURL(blob);
    });
  }, source);
  if (base64) return Buffer.from(base64, 'base64');
}
