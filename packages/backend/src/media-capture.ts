import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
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
  const tmp = file + '.' + randomUUID() + '.tmp';
  await writeFile(tmp, bytes, { mode: 0o600, flag: 'wx' }).catch(async e => {
    if (e.code !== 'EEXIST') await rm(tmp, { force: true });
    throw e;
  });
  try {
    for (let attempt = 1; ; attempt++) {
      try {
        await rename(tmp, file);
        return;
      } catch (err) {
        const code = (err as NodeJS.ErrnoException)?.code;
        if ((code === 'EPERM' || code === 'EBUSY') && attempt < 5) {
          await delay(attempt * 30);
          continue;
        }
        throw err;
      }
    }
  } finally {
    await rm(tmp, { force: true });
  }
}
export function digest(data: string | Buffer) { return createHash('sha256').update(data).digest('hex'); }

export async function updateAssetMetadata(asset: MediaAsset): Promise<void> {
  let existing: Record<string, unknown> = {};
  try {
    const raw = await readFile(asset.metadataPath, 'utf8');
    const parsed = JSON.parse(raw);
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      existing = parsed as Record<string, unknown>;
    }
  } catch {
    // Missing or unreadable sidecar: rewrite cleanly from the authoritative asset record.
  }
  const merged: Record<string, unknown> = { ...existing, ...asset };
  for (const key of [
    'logoState',
    'logoNote',
    'logoAttempts',
    'originalFileName',
    'originalFilePath',
    'originalFileUrl',
    'originalBytes',
    'originalSha256',
  ] as const) {
    if (asset[key] === undefined) delete merged[key];
  }
  await atomicWrite(asset.metadataPath, Buffer.from(JSON.stringify(merged, null, 2)));
}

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

export function allowedSource(url: string) {
  if (!URL.canParse(url)) return false;
  const u = new URL(url);
  return u.protocol === 'https:' && !u.port && !u.username && !u.password &&
    (isFlowOrigin(u.origin) || /(^|\.)(labs\.google|flow-content\.google|googleusercontent\.com|googleapis\.com|googlevideo\.com|gstatic\.com)$/.test(u.hostname));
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

function raceAbort<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    void promise.catch(() => {});
    return Promise.reject(signal.reason ?? new Error('Aborted'));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(signal.reason ?? new Error('Aborted'));
    signal.addEventListener('abort', onAbort, { once: true });
    promise.then(
      value => { signal.removeEventListener('abort', onAbort); resolve(value); },
      err => { signal.removeEventListener('abort', onAbort); reject(err); },
    );
  });
}

export async function networkBytes(page: Page, url: string, signal?: AbortSignal) {
  let current = url;
  for (let hop = 0; hop < 4; hop++) {
    signal?.throwIfAborted();
    if (!allowedSource(current)) return;
    const response = await raceAbort(
      page.context().request.get(current, { timeout: 60000, maxRedirects: 0 }),
      signal,
    );
    try {
      const status = response.status();
      const location = response.headers()['location'];
      if (status >= 300 && status < 400 && location) {
        if (!URL.canParse(location, current)) return;
        current = new URL(location, current).href;
        continue;
      }
      return response.ok() ? await raceAbort(response.body(), signal) : undefined;
    } finally {
      await response.dispose().catch(() => {});
    }
  }
}

const EXCLUDED_MENU_ACTIONS = /gif|升级|upgrade|取消|cancel|delete|remove|trash|report|share|rename|copy|favorite|删除|移至回收站|移除|举报|分享|重命名|复制|收藏/i;

function menuItems(scope: Locator) {
  return scope.locator(
    ':is([role="menuitem"], [role="menuitemradio"], [role="option"], button):not(:disabled):not([disabled]):not([aria-disabled="true"]):not(.mat-mdc-menu-item-disabled)'
  ).filter({ visible: true });
}

async function pickDownloadOption(menu: Locator, kind: 'video' | 'image') {
  const candidates = menuItems(menu).filter({ hasNotText: EXCLUDED_MENU_ACTIONS });
  const preferred = kind === 'video'
    ? [
        candidates.filter({ hasText: /720p|原始|original|mp4/i }),
        candidates.filter({ hasText: /1080p|4k|hd|video|视频/i }),
      ]
    : [
        candidates.filter({ hasText: /原始|original|png|2k|1k|4k|jpg|jpeg|webp/i }),
      ];
  for (const group of preferred) {
    if (await group.count()) return group.first();
  }
}

export interface DownloadOptions {
  kind?: 'video' | 'image';
  isActionMenu?: boolean;
}

export async function downloadBytes(
  page: Page,
  button: Locator,
  signal: AbortSignal,
  options: 'video' | 'image' | DownloadOptions = 'video'
) {
  const kind = typeof options === 'string' ? options : (options.kind ?? 'video');
  const isActionMenu = typeof options === 'string' ? false : Boolean(options.isActionMenu);
  const mimePrefix = kind + '/';
  let resolveMedia!: (data: Buffer | undefined) => void;
  let settled = false;
  let inFlightCount = 0;
  let armed = !isActionMenu;
  const finish = (data: Buffer | undefined) => {
    if (settled) return;
    settled = true;
    resolveMedia(data);
  };
  const mediaPromise = new Promise<Buffer | undefined>(resolve => { resolveMedia = resolve; });

  let activeDownload: { cancel(): Promise<void>; delete(): Promise<void> } | undefined;
  const onAbort = () => {
    void activeDownload?.cancel().catch(() => {});
    finish(undefined);
  };
  signal.addEventListener('abort', onAbort, { once: true });

  const onResponse = (res: Response) => {
    if (settled || !armed || res.status() !== 200 || !allowedSource(res.url())) return;
    const contentType = res.headers()['content-type'] ?? '';
    if (!contentType.toLowerCase().startsWith(mimePrefix)) return;
    inFlightCount++;
    void res.body().then(buf => {
      if (!settled && buf.length >= 16 && detectMime(buf)?.startsWith(mimePrefix)) finish(buf);
    }).catch(() => {}).finally(() => {
      inFlightCount = Math.max(0, inFlightCount - 1);
    });
  };
  const onDownload = (download: import('playwright-core').Download) => {
    if (settled) {
      void download.cancel().catch(() => {});
      return;
    }
    inFlightCount++;
    activeDownload = download;
    void (async () => {
      try {
        signal.throwIfAborted();
        const stream = await download.createReadStream();
        const chunks: Buffer[] = [];
        for await (const chunk of stream) chunks.push(Buffer.from(chunk));
        const buf = Buffer.concat(chunks);
        if (detectMime(buf)?.startsWith(mimePrefix)) finish(buf);
      } catch {
        // Allow response capture or caller fallback to complete cleanly.
      } finally {
        inFlightCount = Math.max(0, inFlightCount - 1);
        await download.delete().catch(() => {});
      }
    })();
  };

  page.on('response', onResponse);
  page.on('download', onDownload);
  const materialMenus = page.locator(
    '.cdk-overlay-pane:has([role="menuitem"], [role="menuitemradio"], [role="option"])'
  ).filter({ visible: true });
  const genericMenus = page.locator('[role="menu"], [role="listbox"]').filter({ visible: true });
  const currentMenus = async () => (await materialMenus.count()) ? materialMenus : genericMenus;
  const hardTimer = setTimeout(() => {
    void activeDownload?.cancel().catch(() => {});
    finish(undefined);
  }, 60000);

  let openedMenu = false;
  let idleTimer: ReturnType<typeof setTimeout> | undefined;
  try {
    signal.throwIfAborted();
    const initialMenus = await currentMenus();
    if (await initialMenus.count()) {
      await initialMenus.first().waitFor({ state: 'hidden', timeout: 800 }).catch(() => {});
    }
    const beforeMaterial = await materialMenus.count();
    const beforeGeneric = await genericMenus.count();
    await button.click({ timeout: 5000 });

    // Wait briefly to see whether clicking started a direct download or opened an overlay menu.
    const menuReady = Promise.any([
      materialMenus.nth(beforeMaterial).waitFor({ state: 'visible', timeout: 1500 }).then(() => true),
      genericMenus.nth(beforeGeneric).waitFor({ state: 'visible', timeout: 1500 }).then(() => true),
    ]).catch(() => false);
    const firstEvent = await Promise.race([
      mediaPromise.then(data => ({ kind: 'media' as const, data })),
      menuReady.then(hasMenu => ({ kind: 'menu' as const, hasMenu })),
    ]);
    if (firstEvent.kind === 'media' && firstEvent.data) return firstEvent.data;

    if (firstEvent.kind === 'menu' && firstEvent.hasMenu) {
      openedMenu = true;
      const menus = await currentMenus();
      let depth = await menus.count();
      let topMenu = menus.nth(Math.max(0, depth - 1));
      let readyForQualityPick = !isActionMenu;
      // Support 2-level card action menus (e.g. "More options" -> "Download" -> quality submenu).
      const downloadEntry = menuItems(topMenu).filter({ hasText: /download|export|下载|导出/i });
      if (await downloadEntry.count()) {
        // Pin the parent menu by index before hovering so opening a child submenu never shifts `entry`.
        const entry = downloadEntry.first();
        const hasSubmenu = await entry.evaluate(el =>
          el.matches('[aria-haspopup="menu"], .mat-mdc-menu-trigger')
        ).catch(() => false);
        armed = true;
        if (hasSubmenu) {
          await entry.hover({ timeout: 3000 });
          let subOpened = await menus.nth(depth).waitFor({ state: 'visible', timeout: 1000 })
            .then(() => true).catch(() => false);
          if (!subOpened) {
            await entry.click({ timeout: 3000 });
            subOpened = await menus.nth(depth).waitFor({ state: 'visible', timeout: 1000 })
              .then(() => true).catch(() => false);
          }
          readyForQualityPick = subOpened;
        } else {
          await entry.click({ timeout: 3000 });
          const subOpened = await menus.nth(depth).waitFor({ state: 'visible', timeout: 1000 })
            .then(() => true).catch(() => false);
          readyForQualityPick = subOpened;
        }
        if (settled) return await mediaPromise;
        depth = await menus.count();
        if (depth) topMenu = menus.nth(depth - 1);
      } else if (isActionMenu) {
        // Action menu has no Download item: never fall through and click Delete/Share/Rename.
        return undefined;
      }

      if (readyForQualityPick && !settled && inFlightCount === 0) {
        const option = await pickDownloadOption(topMenu, kind);
        if (option) {
          armed = true;
          await option.click({ timeout: 4000 });
        } else {
          return undefined;
        }
      }
    }

    // Fail fast if no download or 200 media transfer starts; once in flight, wait up to hardTimer.
    const idleTimeoutMs = openedMenu ? 15000 : 10000;
    idleTimer = setTimeout(() => {
      if (inFlightCount === 0) finish(undefined);
    }, idleTimeoutMs);
    return await mediaPromise;
  } finally {
    clearTimeout(hardTimer);
    if (idleTimer) clearTimeout(idleTimer);
    signal.removeEventListener('abort', onAbort);
    page.off('response', onResponse);
    page.off('download', onDownload);
    if (openedMenu) {
      const menus = await currentMenus().catch(() => materialMenus);
      for (let i = 0; i < 2 && await menus.count().catch(() => 0); i++) {
        await page.keyboard.press('Escape').catch(() => {});
      }
    }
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
