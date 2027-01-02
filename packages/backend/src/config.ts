import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { DEFAULT_CDP_PORT, DEFAULT_DAEMON_PORT } from '@flow-studio/protocol';

export const version = '0.2.0';

export class InputError extends Error {
  constructor(message: string, readonly status: 400 | 404 | 409 | 413 | 503 = 400) {
    super(message);
  }
}

export function checkCdpPort(port: number, httpPort?: number) {
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || port === 9333 || port === httpPort)
    throw new InputError('Invalid or reserved CDP port');
  return port;
}

function resolveLogoEngineDir(env: NodeJS.ProcessEnv): string {
  if (env.FLOW_LOGO_ENGINE_DIR) return path.resolve(env.FLOW_LOGO_ENGINE_DIR);
  const sibling = path.resolve(import.meta.dirname, 'logo-engine');
  if (existsSync(path.join(sibling, 'video-preview.html'))) return sibling;
  const distSibling = path.resolve(import.meta.dirname, '..', 'dist', 'logo-engine');
  if (existsSync(path.join(distSibling, 'video-preview.html'))) return distSibling;
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  if (resourcesPath) {
    const packaged = path.join(resourcesPath, 'logo-engine');
    if (existsSync(path.join(packaged, 'video-preview.html'))) return packaged;
  }
  const parentPackaged = path.resolve(import.meta.dirname, '..', 'logo-engine');
  if (existsSync(path.join(parentPackaged, 'video-preview.html'))) return parentPackaged;
  return sibling;
}

export function resolveConfig(env: NodeJS.ProcessEnv = process.env) {
  const dataDir = path.resolve(env.FLOW_DATA_DIR || path.join(homedir(), '.google-flow-bridge'));
  const port = Number(env.FLOW_PORT || DEFAULT_DAEMON_PORT);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new InputError('Invalid FLOW_PORT');
  return {
    dataDir, host: '127.0.0.1' as const, port,
    defaultCdpPort: checkCdpPort(Number(env.FLOW_CDP_PORT || DEFAULT_CDP_PORT), port),
    webDistDir: env.FLOW_WEB_DIST_DIR ? path.resolve(env.FLOW_WEB_DIST_DIR) : path.resolve(import.meta.dirname, '../../web/dist'),
    logoEngineDir: resolveLogoEngineDir(env),
    tokenFile: path.join(dataDir, 'daemon.token'),
    lockFile: path.join(dataDir, 'daemon.lock.json'),
    dbFile: path.join(dataDir, 'flow-bridge.db'),
    selectorOverridesFile: path.join(dataDir, 'selector-overrides.json'),
    uploadsDir: path.join(dataDir, 'uploads'),
    outputsDir: path.join(dataDir, 'outputs'),
  };
}
export type Config = ReturnType<typeof resolveConfig>;

export function atomicJson(file: string, value: unknown) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try {
    writeFileSync(tmp, JSON.stringify(value, null, 2), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, file);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export function readToken(config: Config) {
  const token = readFileSync(config.tokenFile, 'utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(token)) throw new Error('Invalid daemon token file');
  return token;
}

// Only the daemon creates credentials, after acquiring the data directory lock.
export function loadToken(config: Config) {
  mkdirSync(config.dataDir, { recursive: true, mode: 0o700 });
  if (!existsSync(config.tokenFile))
    writeFileSync(config.tokenFile, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  return readToken(config);
}

export function isFlowOrigin(origin: string) {
  return origin === 'https://flow.google.com' || origin === 'https://flow.google';
}

export function flowUrl(value: string) {
  const url = URL.parse(value);
  if (!url || url.protocol !== 'https:' || url.username || url.password)
    throw new InputError('Expected a Google Flow URL');
  const flow = url.origin === 'https://labs.google' && /^\/fx\/(?:[\w-]+\/)?tools\/flow(?:\/|$)/.test(url.pathname);
  if (!flow && !isFlowOrigin(url.origin))
    throw new InputError('Expected a Google Flow URL');
  return url.origin + url.pathname;
}
