import { randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream, existsSync } from 'node:fs';
import { readFile, rm, stat } from 'node:fs/promises';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser } from 'playwright-core';
import { discoverBrowser } from './browser.js';
import { LOGO_MAX_BYTES } from './media-probe.js';

const IDLE_CLOSE_MS = 90_000;
const STALL_MS = 3 * 60_000;
const MAX_OUTPUT_BYTES = LOGO_MAX_BYTES + 32 * 1024 * 1024;
const MAX_VIDEO_JOBS_PER_BROWSER = 3;
const DENOISE_BACKEND = 'allenk-fdncnn-browser-spike';
const COOKIE_NAME = '__gflow_le';

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.onnx': 'application/octet-stream',
  '.json': 'application/json',
};

const ENGINE_CSP =
  "default-src 'self'; script-src 'self' 'wasm-unsafe-eval' blob:; worker-src 'self' blob:; style-src 'self' 'unsafe-inline'; img-src 'self' blob: data:; media-src 'self' blob: data:; connect-src 'self' blob: data:; object-src 'none'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

const ISOLATION_HEADERS: Record<string, string> = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'X-Content-Type-Options': 'nosniff',
  'Cache-Control': 'no-store',
};

export interface LogoEngineInput {
  file: string;
  outputPath: string;
  kind: 'image' | 'video';
  mime: string;
  bitrateMbps: number;
  signal: AbortSignal;
  onProgress?: (progress: number) => void;
}

export interface LogoEngine {
  clean(input: LogoEngineInput): Promise<void>;
  dispose?(): Promise<void> | void;
}

export interface PlaywrightLogoEngineOptions {
  dir: string;
  browserPath?: string;
  log?: (level: 'info' | 'warn' | 'error', msg: string, meta?: Record<string, unknown>) => void;
}

interface ActiveTransfer {
  inputPath: string;
  outputPath: string;
  receivedBytes: number;
  uploaded: boolean;
}

export function logoEngineAvailable(dir: string): boolean {
  return (
    existsSync(path.join(dir, 'video-preview.html')) &&
    existsSync(path.join(dir, 'video-app.js')) &&
    existsSync(path.join(dir, 'logo-image.js'))
  );
}

function safeEqual(a: string | undefined, b: string): boolean {
  if (!a || Buffer.byteLength(a) !== Buffer.byteLength(b)) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

function parseCookie(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx <= 0) continue;
    if (part.slice(0, idx).trim() === name) return part.slice(idx + 1).trim();
  }
  return undefined;
}

export function createPlaywrightLogoEngine(opts: PlaywrightLogoEngineOptions): LogoEngine {
  const dir = path.resolve(opts.dir);
  const log = opts.log ?? (() => {});
  const secret = randomBytes(32).toString('hex');
  const transfers = new Map<string, ActiveTransfer>();

  let httpServer: Server | null = null;
  let httpPort = 0;
  let browser: Browser | null = null;
  let idleTimer: ReturnType<typeof setTimeout> | null = null;
  let videoJobsSinceLaunch = 0;
  let disposed = false;

  const isAuthorized = (req: IncomingMessage): boolean => {
    const expectedHost = `127.0.0.1:${httpPort}`;
    if (req.headers.host !== expectedHost) return false;
    const headerSecret = Array.isArray(req.headers['x-logo-engine-auth'])
      ? req.headers['x-logo-engine-auth'][0]
      : req.headers['x-logo-engine-auth'];
    if (safeEqual(headerSecret, secret)) return true;
    return safeEqual(parseCookie(req.headers.cookie, COOKIE_NAME), secret);
  };

  const handleRequest = async (req: IncomingMessage, res: ServerResponse): Promise<void> => {
    if (!isAuthorized(req)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', ...ISOLATION_HEADERS });
      res.end('Forbidden');
      return;
    }

    const url = new URL(req.url || '/', `http://127.0.0.1:${httpPort}`);
    let relPath: string;
    try {
      relPath = decodeURIComponent(url.pathname);
    } catch {
      res.writeHead(400, ISOLATION_HEADERS);
      res.end('Bad request');
      return;
    }

    const inputMatch = /^\/input\/([0-9a-f]{32})$/.exec(relPath);
    if (inputMatch && (req.method === 'GET' || req.method === 'HEAD')) {
      const transfer = transfers.get(inputMatch[1]!);
      if (!transfer) {
        res.writeHead(404, ISOLATION_HEADERS);
        res.end('Not found');
        return;
      }
      const info = await stat(transfer.inputPath).catch(() => null);
      if (!info?.isFile()) {
        res.writeHead(404, ISOLATION_HEADERS);
        res.end('Not found');
        return;
      }
      const size = info.size;
      const rangeHeader = req.headers.range;
      let start = 0;
      let end = Math.max(0, size - 1);
      let status = 200;
      const headers: Record<string, string> = {
        'Content-Type': 'application/octet-stream',
        'Accept-Ranges': 'bytes',
        ...ISOLATION_HEADERS,
      };
      if (rangeHeader) {
        const m = /^bytes=(\d*)-(\d*)$/i.exec(rangeHeader);
        if (m?.[1]) {
          start = Number(m[1]);
          if (m[2]) end = Math.min(end, Number(m[2]));
        } else if (m?.[2]) {
          start = Math.max(0, size - Number(m[2]));
        } else {
          start = size;
        }
        if (start >= size || end < start) {
          res.writeHead(416, { 'Content-Range': `bytes */${size}`, ...ISOLATION_HEADERS });
          res.end();
          return;
        }
        status = 206;
        headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
      }
      headers['Content-Length'] = String(size ? end - start + 1 : 0);
      res.writeHead(status, headers);
      if (req.method === 'HEAD' || size === 0) {
        res.end();
        return;
      }
      const rs = createReadStream(transfer.inputPath, { start, end });
      rs.on('error', () => {
        if (!res.destroyed) res.destroy();
      });
      rs.pipe(res);
      return;
    }

    const outputMatch = /^\/output\/([0-9a-f]{32})$/.exec(relPath);
    if (outputMatch && req.method === 'POST') {
      const transfer = transfers.get(outputMatch[1]!);
      if (!transfer) {
        res.writeHead(404, ISOLATION_HEADERS);
        res.end('Not found');
        return;
      }
      let total = 0;
      let failed = false;
      const ws = createWriteStream(transfer.outputPath, { mode: 0o600, flags: 'w' });
      const abortUpload = (code: number, msg: string) => {
        if (failed) return;
        failed = true;
        ws.destroy();
        void rm(transfer.outputPath, { force: true }).catch(() => {});
        if (!res.headersSent) {
          res.writeHead(code, { 'Content-Type': 'text/plain; charset=utf-8', ...ISOLATION_HEADERS });
          res.end(msg);
        }
      };
      req.on('data', (chunk: Buffer) => {
        if (failed) return;
        total += chunk.length;
        if (total > MAX_OUTPUT_BYTES) {
          abortUpload(413, 'Output too large');
          req.destroy();
          return;
        }
        if (!ws.write(chunk)) {
          req.pause();
          ws.once('drain', () => {
            if (!failed) req.resume();
          });
        }
      });
      req.on('aborted', () => abortUpload(499, 'Aborted'));
      req.on('error', () => abortUpload(500, 'Stream error'));
      ws.on('error', () => abortUpload(500, 'Disk write error'));
      req.on('end', () => {
        if (!failed) ws.end();
      });
      ws.on('finish', () => {
        if (failed) return;
        transfer.receivedBytes = total;
        transfer.uploaded = true;
        res.writeHead(200, { 'Content-Type': 'application/json', ...ISOLATION_HEADERS });
        res.end(JSON.stringify({ ok: true, bytes: total }));
      });
      return;
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, ISOLATION_HEADERS);
      res.end('Method not allowed');
      return;
    }

    if (relPath === '/favicon.ico') {
      res.writeHead(204, ISOLATION_HEADERS);
      res.end();
      return;
    }

    const relative = relPath === '/' ? 'video-preview.html' : relPath.replace(/^\/+/, '');
    const filePath = path.resolve(dir, relative);
    const dirPrefix = dir.endsWith(path.sep) ? dir : dir + path.sep;
    const inside =
      process.platform === 'win32'
        ? filePath.toLowerCase().startsWith(dirPrefix.toLowerCase())
        : filePath.startsWith(dirPrefix);
    if (!inside) {
      res.writeHead(403, ISOLATION_HEADERS);
      res.end('Forbidden');
      return;
    }

    try {
      const data = await readFile(filePath);
      const ext = path.extname(filePath).toLowerCase();
      const headers: Record<string, string | string[]> = {
        'Content-Type': MIME_TYPES[ext] ?? 'application/octet-stream',
        'Content-Length': String(data.length),
        ...ISOLATION_HEADERS,
      };
      if (ext === '.html') {
        headers['Content-Security-Policy'] = ENGINE_CSP;
        headers['Set-Cookie'] = `${COOKIE_NAME}=${secret}; HttpOnly; SameSite=Strict; Path=/`;
      }
      res.writeHead(200, headers);
      res.end(req.method === 'HEAD' ? undefined : data);
    } catch {
      res.writeHead(404, ISOLATION_HEADERS);
      res.end('Not found');
    }
  };

  const ensureServer = async (): Promise<string> => {
    if (httpServer && httpPort > 0) return `http://127.0.0.1:${httpPort}`;
    const srv = createServer((req, res) => {
      void handleRequest(req, res).catch(() => {
        if (!res.headersSent) {
          res.writeHead(500, ISOLATION_HEADERS);
          res.end('Internal error');
        }
      });
    });
    srv.listen(0, '127.0.0.1');
    await once(srv, 'listening');
    httpServer = srv;
    httpPort = (srv.address() as AddressInfo).port;
    return `http://127.0.0.1:${httpPort}`;
  };

  const closeBrowser = async (): Promise<void> => {
    const active = browser;
    browser = null;
    videoJobsSinceLaunch = 0;
    if (active) {
      await active.close().catch(() => {});
    }
  };

  const closeServer = async (): Promise<void> => {
    const srv = httpServer;
    httpServer = null;
    httpPort = 0;
    if (srv) {
      srv.closeAllConnections?.();
      await new Promise<void>((resolve) => srv.close(() => resolve()));
    }
  };

  const ensureBrowser = async (): Promise<Browser> => {
    if (browser?.isConnected()) return browser;
    const executablePath = opts.browserPath ?? discoverBrowser('auto');
    const launched = await chromium.launch({
      executablePath,
      headless: true,
      args: [
        '--headless=new',
        '--no-first-run',
        '--no-default-browser-check',
        '--disable-background-networking',
        '--disable-background-timer-throttling',
        '--disable-renderer-backgrounding',
        '--disable-backgrounding-occluded-windows',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      ],
    });
    launched.once('disconnected', () => {
      if (browser === launched) browser = null;
    });
    browser = launched;
    videoJobsSinceLaunch = 0;
    return launched;
  };

  const scheduleIdleClose = () => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
      idleTimer = null;
      void closeBrowser().then(() => closeServer());
    }, IDLE_CLOSE_MS);
    idleTimer.unref?.();
  };

  return {
    async clean({ file, outputPath, kind, mime, bitrateMbps, signal, onProgress }) {
      if (disposed) throw new Error('Logo engine disposed');
      if (signal.aborted) throw new Error('cancelled');
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }

      const origin = await ensureServer();
      const activeBrowser = await ensureBrowser();
      const token = randomBytes(16).toString('hex');
      const transfer: ActiveTransfer = {
        inputPath: file,
        outputPath,
        receivedBytes: 0,
        uploaded: false,
      };
      transfers.set(token, transfer);

      const context = await activeBrowser.newContext({
        extraHTTPHeaders: { 'X-Logo-Engine-Auth': secret },
        serviceWorkers: 'block',
        permissions: [],
        viewport: { width: 1280, height: 900 },
      });

      const onAbort = () => {
        void context.close().catch(() => {});
      };
      signal.addEventListener('abort', onAbort, { once: true });

      try {
        await context.route('**/*', (route) => {
          const reqUrl = route.request().url();
          if (reqUrl.startsWith(origin + '/') || reqUrl.startsWith('blob:') || reqUrl.startsWith('data:')) {
            return route.continue();
          }
          return route.abort('blockedbyclient');
        });

        const page = await context.newPage();
        let consoleWarnings = 0;
        page.on('console', (msg) => {
          const type = msg.type();
          if (consoleWarnings < 40 && (type === 'warning' || type === 'error')) {
            consoleWarnings++;
            log('warn', 'logo engine console', { type, text: msg.text().slice(0, 400) });
          }
        });
        page.on('pageerror', (err) => {
          log('warn', 'logo engine pageerror', { message: err.message.slice(0, 400) });
        });

        await page.goto(`${origin}/video-preview.html`, { waitUntil: 'domcontentloaded', timeout: 30_000 });
        if (signal.aborted) throw new Error('cancelled');

        if (kind === 'image') {
          await page.evaluate(
            async ({ inputUrl, outputUrl, imageModuleUrl, targetMime }) => {
              const mod = (await import(imageModuleUrl)) as {
                removeWatermarkFromImage: (
                  img: HTMLImageElement,
                  opts: { adaptiveMode: 'auto' }
                ) => Promise<{
                  canvas: HTMLCanvasElement & {
                    convertToBlob?: (o: { type: string; quality: number }) => Promise<Blob>;
                  };
                  meta?: {
                    applied?: boolean;
                    selectionDebug?: { hardReject?: boolean };
                    decisionPath?: {
                      decision?: string;
                      detectionCandidate?: { evidence?: { productionEvidence?: boolean } };
                    };
                  };
                }>;
              };
              const res = await fetch(inputUrl);
              if (!res.ok) throw new Error('input ' + res.status);
              const blob = await res.blob();
              const objectUrl = URL.createObjectURL(blob);
              try {
                const img = new Image();
                img.src = objectUrl;
                await img.decode();
                const { canvas, meta } = await mod.removeWatermarkFromImage(img, { adaptiveMode: 'auto' });
                if (
                  !meta?.applied ||
                  meta.selectionDebug?.hardReject ||
                  meta.decisionPath?.decision !== 'accept' ||
                  meta.decisionPath?.detectionCandidate?.evidence?.productionEvidence !== true
                ) {
                  throw new Error('low confidence: no watermark');
                }
                if (!['image/png', 'image/jpeg', 'image/webp'].includes(targetMime)) {
                  throw new Error('unsupported image format');
                }
                const outBlob = canvas.convertToBlob
                  ? await canvas.convertToBlob({ type: targetMime, quality: 0.98 })
                  : await new Promise<Blob>((resolve, reject) => {
                      canvas.toBlob(
                        (b) => (b ? resolve(b) : reject(new Error('image export failed'))),
                        targetMime,
                        0.98
                      );
                    });
                if (outBlob.type !== targetMime) {
                  throw new Error('image format mismatch');
                }
                const up = await fetch(outputUrl, { method: 'POST', body: outBlob });
                if (!up.ok) throw new Error('output upload failed: ' + up.status);
              } finally {
                URL.revokeObjectURL(objectUrl);
              }
            },
            {
              inputUrl: `${origin}/input/${token}`,
              outputUrl: `${origin}/output/${token}`,
              imageModuleUrl: `${origin}/logo-image.js`,
              targetMime: mime,
            }
          );
        } else {
          const bps = Math.round(bitrateMbps * 1_000_000);
          await page.evaluate(
            async ({ inputUrl, denoiseBackend, targetBps }) => {
              Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' });
              Object.defineProperty(document, 'hidden', { configurable: true, get: () => true });
              const w = window as unknown as Record<string, unknown>;
              w.__gwrDisableWebGpuDenoise = true;
              w.__gwrVideoOverrideDenoiseBackend = denoiseBackend;
              w.__gwrVideoOverrideAllowLowConfidence = false;
              w.__gwrVideoOverrideBitrate = targetBps;

              const res = await fetch(inputUrl);
              if (!res.ok) throw new Error('input ' + res.status);
              const blob = await res.blob();
              const inputFile = new File([blob], 'flow-video.mp4', { type: 'video/mp4' });
              const dt = new DataTransfer();
              dt.items.add(inputFile);
              const input = document.getElementById('fileInput') as HTMLInputElement | null;
              if (!input) throw new Error('Missing #fileInput in logo engine');
              input.files = dt.files;
              input.dispatchEvent(new Event('change', { bubbles: true }));
            },
            {
              inputUrl: `${origin}/input/${token}`,
              denoiseBackend: DENOISE_BACKEND,
              targetBps: bps,
            }
          );

          const readyBy = Date.now() + 30_000;
          while (
            !(await page.evaluate(() => {
              const btn = document.getElementById('processBtn') as HTMLButtonElement | null;
              return Boolean(btn && !btn.disabled);
            }))
          ) {
            if (signal.aborted) throw new Error('cancelled');
            if (Date.now() > readyBy) throw new Error('engine did not accept the file (timeout)');
            await delay(250, undefined, { signal }).catch(() => {
              throw new Error('cancelled');
            });
          }

          await page.evaluate(() => {
            (document.getElementById('processBtn') as HTMLButtonElement | null)?.click();
          });

          let lastSnapshot = '';
          let lastChangeAt = Date.now();
          const startedAt = Date.now();
          let lastHeartbeat = startedAt;

          for (;;) {
            if (signal.aborted) {
              await page
                .evaluate(() => {
                  (document.getElementById('cancelBtn') as HTMLButtonElement | null)?.click();
                })
                .catch(() => {});
              throw new Error('cancelled');
            }

            const snap = await page.evaluate(() => {
              const statusEl = document.getElementById('status');
              const progressObj = (globalThis as Record<string, unknown>).__gwrVideoCliProgress as
                | { progress?: number; processedFrames?: number }
                | undefined;
              const downloadEl = document.getElementById('downloadBtn') as HTMLAnchorElement | null;
              const readyDownload = Boolean(
                downloadEl?.href &&
                  downloadEl.href.startsWith('blob:') &&
                  downloadEl.getAttribute('aria-disabled') !== 'true'
              );
              return {
                tone: statusEl?.dataset?.tone || '',
                text: statusEl?.textContent || '',
                progress: typeof progressObj?.progress === 'number' ? progressObj.progress : null,
                frames: progressObj?.processedFrames ?? null,
                bar: document.getElementById('progressBar')?.style?.width || '',
                readyDownload,
              };
            });

            if (Date.now() - lastHeartbeat > 30_000) {
              lastHeartbeat = Date.now();
              log('info', 'logo engine working', {
                bar: snap.bar,
                progress: snap.progress,
                frames: snap.frames,
                sec: Math.round((Date.now() - startedAt) / 1000),
              });
            }

            if (snap.tone === 'error') {
              throw new Error(snap.text || 'engine error');
            }
            if (snap.tone === 'success' && snap.readyDownload) {
              break;
            }

            const key = `${snap.progress}|${snap.frames}|${snap.bar}|${snap.text}`;
            if (key !== lastSnapshot) {
              lastSnapshot = key;
              lastChangeAt = Date.now();
              if (snap.progress !== null) onProgress?.(snap.progress);
            } else if (Date.now() - lastChangeAt > STALL_MS) {
              throw new Error(
                `engine made no progress (timeout) at ${snap.progress ?? '-'}: ${snap.text.slice(0, 200)}`
              );
            }

            await delay(1000, undefined, { signal }).catch(() => {
              throw new Error('cancelled');
            });
          }

          await page.evaluate(
            async ({ outputUrl }) => {
              const a = document.getElementById('downloadBtn') as HTMLAnchorElement | null;
              if (!a?.href) throw new Error('Missing cleaned video blob URL');
              const blob = await (await fetch(a.href)).blob();
              const up = await fetch(outputUrl, { method: 'POST', body: blob });
              if (!up.ok) throw new Error('output upload failed: ' + up.status);
            },
            { outputUrl: `${origin}/output/${token}` }
          );

          videoJobsSinceLaunch++;
        }

        if (!transfer.uploaded || transfer.receivedBytes <= 0) {
          throw new Error('engine output incomplete');
        }
      } finally {
        signal.removeEventListener('abort', onAbort);
        transfers.delete(token);
        await context.close().catch(() => {});
        if (videoJobsSinceLaunch >= MAX_VIDEO_JOBS_PER_BROWSER) {
          await closeBrowser();
        }
        if (!disposed) scheduleIdleClose();
      }
    },

    async dispose() {
      disposed = true;
      if (idleTimer) {
        clearTimeout(idleTimer);
        idleTimer = null;
      }
      transfers.clear();
      await closeBrowser();
      await closeServer();
    },
  };
}
