import { createHash, randomBytes } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { open, readdir, realpath, rename, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import type { MediaAsset } from '@flow-studio/protocol';
import { InputError } from './config.js';
import type { LogoEngine } from './logo-engine.js';
import { detectMime, extensions, updateAssetMetadata } from './media-capture.js';
import {
  acceptCleanedImage,
  acceptCleanedVideo,
  classifyLogoFailure,
  cleanBitrateMbps,
  probeImageDimensions,
  probeVideoDuration,
  shouldCleanLogo,
} from './media-probe.js';
import type { Store } from './store.js';

export interface LogoCleanerDeps {
  store: Store;
  engine: LogoEngine | null;
  onAssetUpdated: (asset: MediaAsset) => void;
  probeVideo?: (file: string) => Promise<number | null>;
  probeImage?: (file: string) => Promise<{ width: number; height: number } | null>;
  log?: (level: 'info' | 'warn' | 'error', msg: string, meta?: Record<string, unknown>) => void;
  timeoutMs?: number;
  maxAutoResumeAttempts?: number;
}

async function hashFile(file: string): Promise<{ sha256: string; bytes: number }> {
  const hash = createHash('sha256');
  let bytes = 0;
  await new Promise<void>((resolve, reject) => {
    const stream = createReadStream(file);
    stream.on('data', (chunk: string | Buffer) => {
      const buf = typeof chunk === 'string' ? Buffer.from(chunk) : chunk;
      bytes += buf.length;
      hash.update(buf);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve());
  });
  return { sha256: hash.digest('hex'), bytes };
}

async function readMagicHeader(file: string): Promise<Buffer> {
  const fh = await open(file, 'r');
  try {
    const buf = Buffer.alloc(16);
    const { bytesRead } = await fh.read(buf, 0, 16, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

async function safeUnlinkInside(rootDir: string, targetPath: string): Promise<void> {
  const rootReal = await realpath(rootDir).catch(() => '');
  const targetReal = await realpath(targetPath).catch(() => '');
  if (!rootReal || !targetReal) return;
  const actualCmp = process.platform === 'win32' ? targetReal.toLowerCase() : targetReal;
  const rootCmp = process.platform === 'win32' ? (rootReal + path.sep).toLowerCase() : (rootReal + path.sep);
  if (!actualCmp.startsWith(rootCmp)) return;
  await rm(targetReal, { force: true }).catch(() => {});
}

export class LogoCleaner {
  private readonly queue: string[] = [];
  private readonly active = new Map<string, { controller: AbortController; done: Promise<void> }>();
  private runningId: string | null = null;
  private pumping = false;
  private stopped = false;

  private readonly probeVideo: (file: string) => Promise<number | null>;
  private readonly probeImage: (file: string) => Promise<{ width: number; height: number } | null>;
  private readonly log: (level: 'info' | 'warn' | 'error', msg: string, meta?: Record<string, unknown>) => void;
  private readonly timeoutMs: number;
  private readonly maxAutoResumeAttempts: number;

  constructor(private readonly deps: LogoCleanerDeps) {
    this.probeVideo = deps.probeVideo ?? probeVideoDuration;
    this.probeImage = deps.probeImage ?? probeImageDimensions;
    this.log = deps.log ?? (() => {});
    this.timeoutMs = deps.timeoutMs ?? 20 * 60_000;
    this.maxAutoResumeAttempts = deps.maxAutoResumeAttempts ?? 2;
  }

  get available(): boolean {
    return this.deps.engine !== null;
  }

  isBusy(assetId: string): boolean {
    return this.active.has(assetId) || this.queue.includes(assetId);
  }

  /** Sweeps stale temp files and re-queues pending assets left behind by an interrupted daemon. */
  resumePending(): void {
    void this.sweepPartFiles();
    for (const asset of this.deps.store.pendingLogoAssets()) {
      if (asset.originalFilePath || asset.logoState !== 'pending') continue;
      const attempts = asset.logoAttempts ?? 0;
      if (!this.deps.engine) {
        const failed = this.deps.store.updateAssetLogoState(asset.id, {
          logoState: 'failed',
          logoNote: 'Logo removal engine unavailable on restart; original kept',
        });
        if (failed) {
          void updateAssetMetadata(failed).catch(() => {});
          this.deps.onAssetUpdated(failed);
        }
        continue;
      }
      if (attempts >= this.maxAutoResumeAttempts) {
        const failed = this.deps.store.updateAssetLogoState(asset.id, {
          logoState: 'failed',
          logoNote: 'Logo removal exceeded automatic retry limit; original kept',
        });
        if (failed) {
          void updateAssetMetadata(failed).catch(() => {});
          this.deps.onAssetUpdated(failed);
        }
        continue;
      }
      if (!this.queue.includes(asset.id) && !this.active.has(asset.id)) {
        this.queue.push(asset.id);
      }
    }
    if (this.queue.length > 0) void this.pump();
  }

  enqueue(assetId: string, opts: { enabled: boolean; force?: boolean }): { asset: MediaAsset; queued: boolean } {
    if (this.stopped) throw new InputError('Daemon is stopping', 503);
    const asset = this.deps.store.asset(assetId);
    if (asset.logoState === 'removed' && asset.originalFilePath) {
      return { asset, queued: false };
    }
    if (this.isBusy(assetId)) {
      return { asset, queued: true };
    }
    if (!shouldCleanLogo({ enabled: opts.enabled || Boolean(opts.force), kind: asset.kind, bytes: asset.bytes })) {
      return { asset, queued: false };
    }
    if (!this.deps.engine) {
      if (opts.force) {
        throw new InputError('Logo removal engine is not available in this build', 503);
      }
      return { asset, queued: false };
    }

    const updated = this.deps.store.updateAssetLogoState(assetId, {
      logoState: 'pending',
      logoNote: undefined,
      logoAttempts: opts.force ? 0 : (asset.logoAttempts ?? 0),
    });
    if (!updated) throw new InputError('Asset not found', 404);
    void updateAssetMetadata(updated).catch(() => {});
    this.deps.onAssetUpdated(updated);
    this.queue.push(assetId);
    void this.pump();
    return { asset: updated, queued: true };
  }

  async restoreOriginal(assetId: string): Promise<MediaAsset> {
    if (this.stopped) throw new InputError('Daemon is stopping', 503);
    const current = this.deps.store.asset(assetId);
    if (current.logoState === 'pending' || this.isBusy(assetId)) {
      throw new InputError('Wait for logo removal to finish before restoring the original', 409);
    }
    if (
      !current.originalFilePath ||
      !current.originalFileName ||
      current.originalBytes === undefined ||
      !current.originalSha256
    ) {
      throw new InputError('No preserved original file exists for this asset', 409);
    }
    const origStat = await stat(current.originalFilePath).catch(() => null);
    if (!origStat?.isFile()) {
      throw new InputError('Preserved original file is missing from disk', 404);
    }

    const oldCleanedPath = current.filePath !== current.originalFilePath ? current.filePath : undefined;
    const restored = this.deps.store.updateAsset(assetId, (latest) => {
      if (
        latest.sha256 !== current.sha256 ||
        !latest.originalFilePath ||
        !latest.originalFileName ||
        latest.originalBytes === undefined ||
        !latest.originalSha256
      ) {
        return null;
      }
      return {
        ...latest,
        fileName: latest.originalFileName,
        filePath: latest.originalFilePath,
        bytes: latest.originalBytes,
        sha256: latest.originalSha256,
        logoState: undefined,
        logoNote: undefined,
        originalFileName: undefined,
        originalFilePath: undefined,
        originalFileUrl: undefined,
        originalBytes: undefined,
        originalSha256: undefined,
      };
    });
    if (!restored) {
      throw new InputError('Asset changed while restoring original', 409);
    }
    await updateAssetMetadata(restored).catch(() => {});
    if (oldCleanedPath) {
      await safeUnlinkInside(this.deps.store.config.outputsDir, oldCleanedPath);
    }
    this.deps.onAssetUpdated(restored);
    return restored;
  }

  async cancelAsset(assetId: string): Promise<void> {
    const idx = this.queue.indexOf(assetId);
    if (idx >= 0) this.queue.splice(idx, 1);
    const active = this.active.get(assetId);
    if (active) {
      active.controller.abort();
      await active.done.catch(() => {});
    }
  }

  async cancelTask(taskId: string): Promise<void> {
    const assets = this.deps.store.listAssets({ taskId, limit: -1 });
    await Promise.all(assets.map((a) => this.cancelAsset(a.id)));
  }

  async idle(): Promise<void> {
    while (this.pumping || this.runningId !== null || this.queue.length > 0 || this.active.size > 0) {
      await new Promise((r) => setTimeout(r, 10));
    }
  }

  async shutdown(): Promise<void> {
    this.stopped = true;
    this.queue.length = 0;
    const pending: Promise<void>[] = [];
    for (const entry of this.active.values()) {
      entry.controller.abort();
      pending.push(entry.done);
    }
    await Promise.allSettled(pending);
    await this.deps.engine?.dispose?.();
  }

  private async sweepPartFiles(): Promise<void> {
    const root = this.deps.store.config.outputsDir;
    const entries = await readdir(root, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const taskDir = path.join(root, entry.name);
      const files = await readdir(taskDir).catch(() => []);
      for (const file of files) {
        if (/\.logo-[0-9a-f]+\.part$/i.test(file)) {
          await rm(path.join(taskDir, file), { force: true }).catch(() => {});
        }
      }
    }
  }

  private async pump(): Promise<void> {
    if (this.pumping || this.stopped) return;
    this.pumping = true;
    try {
      while (!this.stopped) {
        const id = this.queue.shift();
        if (!id) break;
        this.runningId = id;
        const controller = new AbortController();
        const done = this.cleanOne(id, controller).catch((err) => {
          this.log('error', 'logo cleaner crashed', {
            assetId: id,
            error: err instanceof Error ? err.stack : String(err),
          });
          this.markResult(id, 'failed', 'Logo removal crashed; original kept');
        });
        this.active.set(id, { controller, done });
        try {
          await done;
        } finally {
          this.active.delete(id);
          this.runningId = null;
        }
      }
    } finally {
      this.pumping = false;
      if (!this.stopped && this.queue.length > 0) {
        void this.pump();
      }
    }
  }

  private markResult(id: string, state: 'none' | 'failed', note: string): void {
    const updated = this.deps.store.updateAssetLogoState(id, { logoState: state, logoNote: note });
    if (updated) {
      void updateAssetMetadata(updated).catch(() => {});
      this.deps.onAssetUpdated(updated);
    }
  }

  private async cleanOne(id: string, controller: AbortController): Promise<void> {
    const { store, engine } = this.deps;
    const asset = store.assetOrNull(id);
    if (!asset || asset.logoState === 'removed' || asset.originalFilePath) return;
    if (!engine) {
      this.markResult(id, 'failed', 'Logo removal engine is not available in this build');
      return;
    }

    // Persist attempt count before running heavy work to prevent crash-looping on poison-pill media.
    store.updateAssetLogoState(id, { logoAttempts: (asset.logoAttempts ?? 0) + 1 });

    const sourceStat = await stat(asset.filePath).catch(() => null);
    if (!sourceStat?.isFile()) {
      this.markResult(id, 'failed', 'Source media file is missing from disk');
      return;
    }

    const sourceMs =
      asset.kind === 'video'
        ? asset.durationSec
          ? Math.round(asset.durationSec * 1000)
          : await this.probeVideo(asset.filePath).catch(() => null)
        : null;
    const sourceImage =
      asset.kind === 'image' ? await this.probeImage(asset.filePath).catch(() => null) : null;
    if (asset.kind === 'image' && !sourceImage) {
      this.markResult(id, 'failed', 'Could not read source image dimensions; original kept');
      return;
    }

    const dir = path.dirname(asset.filePath);
    const partPath = path.join(dir, `.${asset.id}.logo-${randomBytes(4).toString('hex')}.part`);
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    timer.unref?.();
    const started = Date.now();

    try {
      await engine.clean({
        file: asset.filePath,
        outputPath: partPath,
        kind: asset.kind,
        mime: asset.mimeType,
        bitrateMbps: cleanBitrateMbps({ bytes: sourceStat.size, durationMs: sourceMs }),
        signal: controller.signal,
      });
    } catch (err) {
      await rm(partPath, { force: true }).catch(() => {});
      if (this.stopped || !store.assetOrNull(id)) {
        // Leave pending on daemon shutdown so restart can resume; drop silently if deleted.
        return;
      }
      const rawMsg = err instanceof Error ? err.message : String(err);
      const classified = classifyLogoFailure(controller.signal.aborted ? `timeout ${rawMsg}` : rawMsg);
      this.log(classified.state === 'none' ? 'info' : 'warn', 'logo not removed', {
        assetId: id,
        reason: rawMsg.slice(0, 300),
      });
      this.markResult(id, classified.state, classified.note);
      return;
    } finally {
      clearTimeout(timer);
    }

    try {
      const partStat = await stat(partPath).catch(() => null);
      if (!partStat?.isFile() || partStat.size <= 0) {
        await rm(partPath, { force: true }).catch(() => {});
        this.markResult(id, 'failed', 'Cleaned media output was empty; original kept');
        return;
      }

      const magic = detectMime(await readMagicHeader(partPath));
      if (magic !== asset.mimeType) {
        await rm(partPath, { force: true }).catch(() => {});
        this.markResult(id, 'failed', 'Cleaned media format did not match original; original kept');
        return;
      }

      const check =
        asset.kind === 'image'
          ? acceptCleanedImage({
              source: sourceImage,
              cleaned: await this.probeImage(partPath).catch(() => null),
              cleanedBytes: partStat.size,
            })
          : acceptCleanedVideo({
              sourceMs,
              cleanedMs: await this.probeVideo(partPath).catch(() => null),
              cleanedBytes: partStat.size,
              sourceBytes: sourceStat.size,
            });
      if (!check.ok) {
        await rm(partPath, { force: true }).catch(() => {});
        this.log('warn', 'logo cleaned copy refused', { assetId: id, reason: check.reason });
        this.markResult(id, 'failed', `${check.reason}; original kept`);
        return;
      }

      const { sha256, bytes } = await hashFile(partPath);
      const ext = extensions[asset.mimeType as keyof typeof extensions] ?? path.extname(asset.filePath);
      const cleanFileName = `${asset.id}.clean.${sha256.slice(0, 8)}${ext}`;
      const cleanFilePath = path.join(dir, cleanFileName);

      // Move verified part file to an immutable sibling path (avoids Windows EPERM/EBUSY on locked playback files).
      await rm(cleanFilePath, { force: true }).catch(() => {});
      await rename(partPath, cleanFilePath);

      // Atomic compare-and-swap on the asset record so concurrent deletion or replacement drops the clean copy safely.
      const updated = store.updateAsset(id, (current) => {
        if (current.sha256 !== asset.sha256 || current.filePath !== asset.filePath || current.originalFilePath) {
          return null;
        }
        return {
          ...current,
          fileName: cleanFileName,
          filePath: cleanFilePath,
          bytes,
          sha256,
          logoState: 'removed',
          logoNote: undefined,
          originalFileName: current.fileName,
          originalFilePath: current.filePath,
          originalFileUrl: `/api/v1/assets/${id}/original`,
          originalBytes: current.bytes,
          originalSha256: current.sha256,
        };
      });

      if (!updated) {
        await rm(cleanFilePath, { force: true }).catch(() => {});
        return;
      }

      await updateAssetMetadata(updated).catch(() => {});
      this.deps.onAssetUpdated(updated);
      this.log('info', 'logo removed', {
        assetId: id,
        ms: Date.now() - started,
        bytesIn: sourceStat.size,
        bytesOut: bytes,
      });
    } catch (err) {
      await rm(partPath, { force: true }).catch(() => {});
      throw err;
    }
  }
}
