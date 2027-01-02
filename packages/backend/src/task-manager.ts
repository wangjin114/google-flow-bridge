import { EventEmitter } from 'node:events';
import { mkdir, realpath, rm } from 'node:fs/promises';
import path from 'node:path';
import {
  CreateTaskInputSchema, type DaemonSettingsResponse, type ProfileRecord, type SseEvent, type SseEventType,
  type TaskRecord,
} from '@flow-studio/protocol';
import { flowUrl, InputError } from './config.js';
import { DriverError, PauseRequired, type FlowDriver } from './flow-driver.js';
import { LogoCleaner } from './logo-cleaner.js';
import type { LogoEngine } from './logo-engine.js';
import { atomicWrite } from './media-capture.js';
import type { Store } from './store.js';

export class EventBus {
  private emitter = new EventEmitter().setMaxListeners(0);
  constructor(readonly store: Store) {}
  publish(type: SseEventType, data: SseEvent['data']) {
    const event = this.store.event(type, data);
    this.emitter.emit('event', event);
    return event;
  }
  subscribe(listener: (event: SseEvent) => void) {
    this.emitter.on('event', listener);
    return () => { this.emitter.off('event', listener); };
  }
}

export class TaskManager {
  readonly bus: EventBus;
  readonly logoCleaner: LogoCleaner;
  private readonly locks = new Map<string, Promise<void>>();
  private readonly active = new Map<string, AbortController>();
  private stopping = false;

  constructor(readonly store: Store, readonly driver: FlowDriver, logoEngine: LogoEngine | null = null) {
    this.bus = new EventBus(store);
    this.logoCleaner = new LogoCleaner({
      store,
      engine: logoEngine,
      onAssetUpdated: (asset) => {
        this.bus.publish('asset.updated', { assetId: asset.id, taskId: asset.taskId, asset });
      },
      log: (level, msg, meta) => {
        const suffix = meta ? ' ' + JSON.stringify(meta) : '';
        if (level === 'error') console.error('[logo-cleaner] ' + msg + suffix);
        else if (level === 'warn') console.warn('[logo-cleaner] ' + msg + suffix);
        else console.log('[logo-cleaner] ' + msg + suffix);
      },
    });
    this.logoCleaner.resumePending();
    for (const profile of store.listProfiles()) this.schedule(profile.id);
  }

  getSettings(): DaemonSettingsResponse {
    return {
      settings: this.store.settings(),
      capabilities: { logoRemovalAvailable: this.logoCleaner.available },
    };
  }

  updateSettings(value: unknown): DaemonSettingsResponse {
    if (this.stopping) throw new InputError('Daemon is stopping', 503);
    const settings = this.store.saveSettings(value);
    const payload: DaemonSettingsResponse = {
      settings,
      capabilities: { logoRemovalAvailable: this.logoCleaner.available },
    };
    this.bus.publish('settings.updated', payload);
    return payload;
  }

  removeAssetLogo(assetId: string) {
    if (this.stopping) throw new InputError('Daemon is stopping', 503);
    return this.logoCleaner.enqueue(assetId, { enabled: true, force: true });
  }

  restoreAssetOriginal(assetId: string) {
    if (this.stopping) throw new InputError('Daemon is stopping', 503);
    return this.logoCleaner.restoreOriginal(assetId);
  }

  enqueueTask(value: unknown, key?: string) {
    if (this.stopping) throw new InputError('Daemon is stopping', 503);
    const input = CreateTaskInputSchema.parse(value);
    if (!input.prompt.trim()) throw new InputError('A prompt is required');
    const { inputs, workflow } = input;
    if (inputs.projectUrl) inputs.projectUrl = flowUrl(inputs.projectUrl);
    if (workflow === 'frames_to_video' && !inputs.startFramePath && !inputs.endFramePath)
      throw new InputError('Provide at least one frame');
    if (workflow === 'ingredients_to_video' && !inputs.ingredientPaths?.length)
      throw new InputError('Provide at least one ingredient');
    for (const field of ['startFramePath', 'endFramePath'] as const)
      if (inputs[field]) inputs[field] = this.store.resolveUpload(inputs[field]);
    if (inputs.ingredientPaths) inputs.ingredientPaths = inputs.ingredientPaths.map(file => this.store.resolveUpload(file));
    const { task, created } = this.store.createTask(input, key);
    if (created) {
      this.bus.publish('task.created', { taskId: task.id, task });
      this.schedule(task.profileId);
    }
    return task;
  }

  private update(id: string, changes: Partial<TaskRecord>, message: string, type: SseEventType = 'task.updated') {
    const current = this.store.task(id);
    const step = changes.status ?? current.status;
    const task = this.store.saveTask({ ...current, ...changes, progressMessage: message, logs: [...current.logs, {
      ts: new Date().toISOString(), step, message,
      level: step === 'failed' ? 'error' : step === 'needs_user_action' ? 'warn' : 'info',
    }] });
    this.bus.publish(type, { taskId: id, profileId: task.profileId, task });
    return task;
  }
  resumeTask(id: string) {
    const task = this.store.task(id);
    if (task.status !== 'needs_user_action') throw new InputError('Task is not paused', 409);
    const queued = this.update(id, { status: 'queued', actionRequired: undefined }, 'Rechecking browser after manual action');
    this.schedule(task.profileId);
    return queued;
  }
  cancelTask(id: string) {
    const task = this.store.task(id);
    if (['failed', 'succeeded', 'canceled'].includes(task.status)) return task;
    this.active.get(id)?.abort();
    const canceled = this.update(id, { status: 'canceled', actionRequired: undefined }, 'Canceled by user', 'task.canceled');
    this.schedule(task.profileId);
    return canceled;
  }
  retryTask(id: string) {
    const task = this.store.task(id);
    if (['queued', 'running', 'downloading', 'needs_user_action'].includes(task.status))
      throw new InputError('Wait for or cancel the active task before retrying', 409);
    return this.enqueueTask({
      profileId: task.profileId,
      workflow: task.workflow,
      prompt: task.prompt,
      inputs: { ...task.inputs, projectUrl: task.inputs.projectUrl ?? task.projectUrl },
      options: task.options,
    });
  }
  private async safeRemoveInside(rootDir: string, targetPath: string, recursive = false) {
    const rootReal = await realpath(rootDir).catch(() => '');
    const targetReal = await realpath(targetPath).catch(() => '');
    if (!rootReal || !targetReal) return;
    const actualCmp = process.platform === 'win32' ? targetReal.toLowerCase() : targetReal;
    const rootCmp = process.platform === 'win32' ? (rootReal + path.sep).toLowerCase() : (rootReal + path.sep);
    if (!actualCmp.startsWith(rootCmp)) return;
    await rm(targetReal, { recursive, force: true }).catch(() => {});
  }
  async deleteTask(id: string) {
    const task = this.store.task(id);
    if (['queued', 'running', 'downloading', 'needs_user_action'].includes(task.status))
      throw new InputError('Cancel the active task before deleting it', 409);
    const assetIds = task.assets.map((asset) => asset.id);
    // Delete DB records first so no concurrent remove-logo/restore call can re-enqueue across the cancel await.
    const deleted = this.store.deleteTask(id);
    await Promise.all(assetIds.map((assetId) => this.logoCleaner.cancelAsset(assetId)));
    if (/^[\w-]+$/.test(deleted.id)) {
      await this.safeRemoveInside(this.store.config.outputsDir, path.join(this.store.config.outputsDir, deleted.id), true);
    }
    this.bus.publish('task.deleted', { taskId: deleted.id, profileId: deleted.profileId });
    return { ok: true, id: deleted.id };
  }
  async deleteAsset(id: string) {
    // Delete DB row before awaiting cancellation so concurrent requests cannot re-enqueue or mutate the asset.
    const deleted = this.store.deleteAsset(id);
    await this.logoCleaner.cancelAsset(id);
    await this.safeRemoveInside(this.store.config.outputsDir, deleted.filePath);
    if (deleted.originalFilePath) {
      await this.safeRemoveInside(this.store.config.outputsDir, deleted.originalFilePath);
    }
    await this.safeRemoveInside(this.store.config.outputsDir, deleted.metadataPath);
    this.bus.publish('asset.deleted', { assetId: deleted.id, taskId: deleted.taskId });
    return { ok: true, id: deleted.id };
  }
  deleteProfile(id: string) {
    if (this.stopping) throw new InputError('Daemon is stopping', 503);
    if (this.locks.has(id)) throw new InputError('Profile is busy', 409);
    const deleted = this.store.deleteProfile(id);
    this.bus.publish('profile.deleted', { profileId: deleted.id });
    return { ok: true, id: deleted.id };
  }

  recordProfile(profile: ProfileRecord) {
    const saved = this.store.saveProfile(profile);
    this.bus.publish('profile.updated', { profileId: saved.id, profile: saved });
    return saved;
  }
  async controlProfile(id: string, operation: () => Promise<ProfileRecord>) {
    this.store.profile(id);
    if (this.locks.has(id)) throw new InputError('Profile is busy', 409);
    if (this.stopping) throw new InputError('Daemon is stopping', 503);
    const result = Promise.resolve().then(operation).then(profile => this.recordProfile(profile));
    this.lock(id, result.then(() => {}, () => {}));
    return result;
  }
  private lock(id: string, work: Promise<void>) {
    const pending = work.finally(() => {
      this.locks.delete(id);
      this.schedule(id);
    });
    this.locks.set(id, pending);
  }
  private schedule(profileId: string) {
    if (this.stopping || this.locks.has(profileId)) return;
    if (this.store.listTasks({ status: 'needs_user_action', profileId, limit: 1 }).length) return;
    const next = this.store.db.prepare("SELECT id FROM tasks WHERE profile=? AND status='queued' ORDER BY rowid LIMIT 1").get(profileId);
    if (!next) return;
    this.lock(profileId, Promise.resolve().then(() => this.run(String(next.id))).catch(() => {
      console.error('Unable to persist task transition');
    }));
  }

  private async run(id: string) {
    if (this.stopping || this.store.task(id).status !== 'queued') return;
    const task = this.update(id, { status: 'running' }, 'Starting Flow');
    const controller = new AbortController();
    this.active.set(id, controller);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(task.options.timeoutSec * 1000)]);
    try {
      const assets = await this.driver.executeTask(task, {
        signal, progress: (message, changes) => {
          signal.throwIfAborted();
          this.update(id, changes ?? {}, message);
        },
      });
      signal.throwIfAborted();
      this.update(id, { status: 'succeeded', assets }, 'Generation complete', 'task.completed');
      const shouldRemoveLogo = task.options.removeLogo ?? this.store.settings().removeLogo;
      if (shouldRemoveLogo && this.logoCleaner.available) {
        for (const asset of assets) {
          try {
            this.logoCleaner.enqueue(asset.id, { enabled: true });
          } catch {
            // Non-fatal: keep the completed original asset intact.
          }
        }
      }
    } catch (error) {
      if (this.store.task(id).status === 'canceled') return;
      if (error instanceof PauseRequired && !signal.aborted) {
        const action = { ...error.action };
        try {
          const dir = path.join(this.store.config.outputsDir, id);
          await mkdir(dir, { recursive: true, mode: 0o700 });
          await atomicWrite(path.join(dir, 'diagnostic.png'), await this.driver.captureScreenshot(task.profileId));
          action.screenshotUrl = '/api/v1/diagnostics/screenshot?taskId=' + id;
        } catch {
          action.message += ' Screenshot unavailable.';
        }
        if (!controller.signal.aborted) {
          const profile = this.store.profile(task.profileId);
          this.recordProfile({ ...profile, running: true, loggedIn: false,
            state: action.reason === 'LOGIN_REQUIRED' ? 'needs_login' : 'needs_verification' });
          this.update(id, { status: 'needs_user_action', actionRequired: action }, action.message, 'task.needs_user_action');
          return;
        }
        if (this.store.task(id).status === 'canceled') return;
      }
      const failure = this.stopping ? new DriverError('CDP_DISCONNECTED', 'Daemon stopped', true)
        : signal.aborted ? new DriverError('TIMEOUT', 'Task timed out', true)
        : error instanceof DriverError ? error
        : error instanceof InputError || /closed|disconnect|connectOverCDP/i.test(String(error))
          ? new DriverError('CDP_DISCONNECTED', 'Could not connect to Flow', true)
          : new DriverError('INTERNAL_ERROR', 'Flow execution failed', true);
      const { code, message, retryable } = failure;
      if (code === 'SELECTOR_NOT_FOUND') this.bus.publish('selector.degraded', { taskId: id, message });
      this.update(id, { status: 'failed', error: { code, message, retryable } }, message, 'task.failed');
    } finally {
      this.active.delete(id);
    }
  }
  async shutdown() {
    this.stopping = true;
    for (const controller of this.active.values()) controller.abort();
    await Promise.allSettled(this.locks.values());
    await this.logoCleaner.shutdown();
    await this.driver.shutdown?.();
  }
}
