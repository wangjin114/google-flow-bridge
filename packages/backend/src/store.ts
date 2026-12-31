import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  CreateProfileInputSchema, CreateTaskInputSchema, DEFAULT_SELECTOR_REGISTRY, mergeSelectorRegistry,
  ProfileRecordSchema, SelectorOverridesSchema, TaskRecordSchema, UploadRecordSchema,
  type MediaAsset, type ProfileRecord, type SelectorOverrides, type SseEvent, type SseEventType,
  type TaskRecord, type TaskStatus, type UploadRecord,
} from '@flow-studio/protocol';
import { atomicJson, checkCdpPort, InputError, type Config } from './config.js';

const now = () => new Date().toISOString();
type Row = Record<string, unknown>;
function decode<T>(row: Row): T { return JSON.parse(String(row.json)); }

export class Store {
  readonly db: DatabaseSync;
  constructor(readonly config: Config) {
    for (const dir of [config.outputsDir, config.uploadsDir, path.join(config.dataDir, 'profiles')])
      mkdirSync(dir, { recursive: true, mode: 0o700 });
    this.db = new DatabaseSync(config.dbFile);
    this.db.exec(`
      PRAGMA busy_timeout=5000;
      PRAGMA journal_mode=WAL;
      PRAGMA foreign_keys=ON;
      CREATE TABLE IF NOT EXISTS profiles(id TEXT PRIMARY KEY COLLATE NOCASE, port INTEGER UNIQUE, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS tasks(id TEXT PRIMARY KEY, profile TEXT REFERENCES profiles(id), status TEXT, json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS task_queue ON tasks(status, profile);
      CREATE TABLE IF NOT EXISTS task_logs(task TEXT REFERENCES tasks(id) ON DELETE CASCADE, json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS log_task ON task_logs(task);
      CREATE TABLE IF NOT EXISTS assets(id TEXT PRIMARY KEY, task TEXT REFERENCES tasks(id) ON DELETE CASCADE, kind TEXT, json TEXT NOT NULL);
      CREATE INDEX IF NOT EXISTS asset_task ON assets(task);
      CREATE TABLE IF NOT EXISTS events(id INTEGER PRIMARY KEY AUTOINCREMENT, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS idempotency_keys(key TEXT PRIMARY KEY, task TEXT REFERENCES tasks(id) ON DELETE CASCADE, input TEXT);
      CREATE TABLE IF NOT EXISTS uploads(id TEXT PRIMARY KEY, json TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS submissions(task TEXT PRIMARY KEY REFERENCES tasks(id) ON DELETE CASCADE, json TEXT NOT NULL);
    `);
    if (!this.listProfiles().length)
      this.createProfile({ id: 'default', label: 'Default Profile', cdpPort: config.defaultCdpPort });
    for (const profile of this.listProfiles()) {
      if (profile.running || profile.state !== 'stopped')
        this.saveProfile({ ...profile, running: false, loggedIn: false, state: 'stopped',
          currentUrl: undefined, pageTitle: undefined, activeProjectUrl: undefined });
    }
    for (const status of ['running', 'downloading'] as const) {
      for (const task of this.listTasks({ status, limit: -1 })) {
        const message = 'Daemon interrupted during execution';
        this.transaction(() => {
          const failed = this.saveTask({ ...task, status: 'failed', progressMessage: message,
            error: { code: 'CDP_DISCONNECTED', retryable: true, message },
            logs: [...task.logs, { ts: now(), step: 'recovery', level: 'error', message }] });
          this.event('task.failed', { taskId: task.id, task: failed });
        });
      }
    }
  }

  close() { this.db.close(); }

  transaction<T>(fn: () => T): T {
    if (this.db.isTransaction) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = fn();
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  listProfiles() {
    return this.db.prepare('SELECT json FROM profiles ORDER BY rowid').all().map(decode<ProfileRecord>);
  }
  profile(id: string) {
    const row = this.db.prepare('SELECT json FROM profiles WHERE id=? COLLATE BINARY').get(id);
    if (!row) throw new InputError('Profile not found', 404);
    return decode<ProfileRecord>(row);
  }
  createProfile(value: unknown) {
    const input = CreateProfileInputSchema.parse(value);
    if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(input.id)) throw new InputError('Reserved profile name');
    const profiles = this.listProfiles();
    let port = input.cdpPort ?? 9346;
    if (!input.cdpPort) while (port === this.config.port || profiles.some(p => p.cdpPort === port)) port++;
    checkCdpPort(port, this.config.port);
    if (profiles.some(p => p.id.toLowerCase() === input.id.toLowerCase() || p.cdpPort === port))
      throw new InputError('Profile or CDP port already registered', 409);
    const userDataDir = path.join(this.config.dataDir, 'profiles', input.id);
    mkdirSync(userDataDir, { recursive: true, mode: 0o700 });
    return this.saveProfile({ ...input, cdpPort: port, userDataDir, running: false,
      loggedIn: false, state: 'stopped', updatedAt: now() });
  }
  saveProfile(value: ProfileRecord) {
    const p = ProfileRecordSchema.parse({ ...value, updatedAt: now() });
    checkCdpPort(p.cdpPort, this.config.port);
    this.db.prepare('INSERT INTO profiles VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET json=excluded.json, port=excluded.port')
      .run(p.id, p.cdpPort, JSON.stringify(p));
    return p;
  }

  createTask(value: unknown, key?: string) {
    const input = CreateTaskInputSchema.parse(value);
    this.profile(input.profileId);
    return this.transaction(() => {
      if (key) {
        const existing = this.db.prepare('SELECT task,input FROM idempotency_keys WHERE key=?').get(key);
        if (existing) {
          if (existing.input !== JSON.stringify(input)) throw new InputError('Idempotency key already used for another request', 409);
          return { task: this.task(String(existing.task)), created: false };
        }
      }
      const ts = now();
      const task = this.saveTask({ ...input, id: randomUUID(), status: 'queued', logs: [], assets: [],
        projectUrl: input.inputs.projectUrl, createdAt: ts, updatedAt: ts });
      if (key) this.db.prepare('INSERT INTO idempotency_keys VALUES(?,?,?)').run(key, task.id, JSON.stringify(input));
      return { task, created: true };
    });
  }
  saveTask(value: TaskRecord) {
    const task = TaskRecordSchema.parse({ ...value, updatedAt: now() });
    const { assets, logs, ...core } = task;
    return this.transaction(() => {
      this.db.prepare('INSERT INTO tasks VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET status=excluded.status,json=excluded.json')
        .run(task.id, task.profileId, task.status, JSON.stringify(core));
      this.db.prepare('DELETE FROM task_logs WHERE task=?').run(task.id);
      const log = this.db.prepare('INSERT INTO task_logs VALUES(?,?)');
      for (const entry of logs) log.run(task.id, JSON.stringify(entry));
      this.db.prepare('DELETE FROM assets WHERE task=?').run(task.id);
      const insert = this.db.prepare('INSERT INTO assets VALUES(?,?,?,?)');
      for (const asset of assets) {
        if (asset.taskId !== task.id) throw new InputError('Mismatched asset owner');
        insert.run(asset.id, task.id, asset.kind, JSON.stringify(asset));
      }
      return task;
    });
  }
  task(id: string) {
    const row = this.db.prepare('SELECT json FROM tasks WHERE id=?').get(id);
    if (!row) throw new InputError('Task not found', 404);
    const logs = this.db.prepare('SELECT json FROM task_logs WHERE task=? ORDER BY rowid').all(id)
      .map(decode<TaskRecord['logs'][number]>);
    return { ...decode<TaskRecord>(row), logs, assets: this.listAssets({ taskId: id, limit: -1 }).reverse() };
  }
  listTasks({ status, profileId, limit = 50 }: { status?: TaskStatus; profileId?: string; limit?: number } = {}) {
    return this.db.prepare(`SELECT id FROM tasks WHERE (? IS NULL OR status=?) AND (? IS NULL OR profile=?)
      ORDER BY rowid DESC LIMIT ?`).all(status ?? null, status ?? null, profileId ?? null, profileId ?? null, limit)
      .map(row => this.task(String(row.id)));
  }
  activeCount() {
    return Number(this.db.prepare("SELECT count(*) n FROM tasks WHERE status IN ('queued','running','needs_user_action','downloading')").get()!.n);
  }
  saveSubmission(id: string, baseline: string[]) {
    this.db.prepare('INSERT INTO submissions VALUES(?,?)').run(id, JSON.stringify(baseline));
  }
  submission(id: string) {
    const row = this.db.prepare('SELECT json FROM submissions WHERE task=?').get(id);
    return row && decode<string[]>(row);
  }
  listAssets({ taskId, kind, limit = 50 }: { taskId?: string; kind?: MediaAsset['kind']; limit?: number } = {}) {
    return this.db.prepare(`SELECT json FROM assets WHERE (? IS NULL OR task=?) AND (? IS NULL OR kind=?)
      ORDER BY rowid DESC LIMIT ?`).all(taskId ?? null, taskId ?? null, kind ?? null, kind ?? null, limit).map(decode<MediaAsset>);
  }
  asset(id: string) {
    const row = this.db.prepare('SELECT json FROM assets WHERE id=?').get(id);
    if (!row) throw new InputError('Asset not found', 404);
    return decode<MediaAsset>(row);
  }
  addUpload(value: UploadRecord) {
    const upload = UploadRecordSchema.parse(value);
    this.db.prepare('INSERT INTO uploads VALUES(?,?)').run(upload.uploadId, JSON.stringify(upload));
    return upload;
  }
  upload(id: string) {
    const row = this.db.prepare('SELECT json FROM uploads WHERE id=?').get(id);
    if (!row) throw new InputError('Upload not found', 404);
    return decode<UploadRecord>(row);
  }
  resolveUpload(value: string) {
    const asset = this.db.prepare("SELECT json FROM assets WHERE id=? AND kind='image'").get(path.parse(value).name);
    if (asset && decode<MediaAsset>(asset).filePath === value) return value;
    const upload = this.upload(path.parse(value).name);
    if (value !== upload.uploadId && value !== upload.filePath) throw new InputError('Use a registered upload');
    return upload.filePath;
  }

  event(type: SseEventType, data: SseEvent['data']): SseEvent {
    const body = { type, data, timestamp: now() };
    const result = this.db.prepare('INSERT INTO events(json) VALUES(?)').run(JSON.stringify(body));
    return { id: String(result.lastInsertRowid), ...body };
  }
  eventsAfter(id: number, limit = 1000): SseEvent[] {
    return this.db.prepare('SELECT id,json FROM events WHERE id>? ORDER BY id LIMIT ?').all(id, limit)
      .map(row => ({ ...decode<SseEvent>(row), id: String(row.id) }));
  }
  latestEventId() { return Number(this.db.prepare('SELECT max(id) id FROM events').get()?.id ?? 0); }
  overrides(): SelectorOverrides {
    const file = this.config.selectorOverridesFile;
    return existsSync(file) ? SelectorOverridesSchema.parse(JSON.parse(readFileSync(file, 'utf8'))) : {};
  }
  validateOverrides(value: unknown) {
    const overrides = SelectorOverridesSchema.parse(value);
    for (const [key, chain] of Object.entries(overrides)) {
      if (!key || key in Object.prototype) throw new InputError('Invalid selector key');
      for (const strategy of chain) {
        if (strategy.type === 'role' && strategy.nameRegex) {
          try { new RegExp(strategy.nameRegex, 'i'); } catch { throw new InputError('Invalid selector regex'); }
        }
      }
    }
    return overrides;
  }
  saveOverrides(value: unknown) {
    const overrides = this.validateOverrides(value);
    atomicJson(this.config.selectorOverridesFile, overrides);
    return overrides;
  }
  selectors() { return mergeSelectorRegistry(DEFAULT_SELECTOR_REGISTRY, this.overrides()); }
}
