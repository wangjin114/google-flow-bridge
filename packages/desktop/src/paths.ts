import { existsSync, realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export interface DesktopPaths {
  dataDir: string;
  outputsDir: string;
  tokenFile: string;
  prefsFile: string;
  logFile: string;
  port: number;
  cdpPort: number;
  daemonUrl: string;
  daemonEntry: string;
  webDistDir: string;
  logoEngineDir: string;
  extensionDir: string;
  iconsDir: string;
  cliBinPath: string | null;
}

export function samePath(a: string, b: string): boolean {
  const ra = path.resolve(a);
  const rb = path.resolve(b);
  return process.platform === 'win32' ? ra.toLowerCase() === rb.toLowerCase() : ra === rb;
}

export function isPathInside(rootDir: string, targetPath: string): string | null {
  try {
    const rootReal = realpathSync(rootDir);
    const targetReal = realpathSync(targetPath);
    const rootPrefix = rootReal.endsWith(path.sep) ? rootReal : rootReal + path.sep;
    if (process.platform === 'win32') {
      return targetReal.toLowerCase().startsWith(rootPrefix.toLowerCase()) ? targetReal : null;
    }
    return targetReal.startsWith(rootPrefix) ? targetReal : null;
  } catch {
    return null;
  }
}

function parsePort(raw: string | undefined, fallback: number, label: string): number {
  const value = raw ? Number(raw) : fallback;
  if (!Number.isInteger(value) || value < 1 || value > 65535) {
    throw new Error(`Invalid ${label}: ${raw}`);
  }
  return value;
}

export function resolveDesktopPaths(isPackaged: boolean, env: NodeJS.ProcessEnv = process.env): DesktopPaths {
  const dataDir = path.resolve(env.FLOW_DATA_DIR || path.join(homedir(), '.google-flow-bridge'));
  const port = parsePort(env.FLOW_PORT, 9345, 'FLOW_PORT');
  const cdpPort = parsePort(env.FLOW_CDP_PORT, 9344, 'FLOW_CDP_PORT');

  let daemonEntry: string;
  let webDistDir: string;
  let logoEngineDir: string;
  let extensionDir: string;
  let iconsDir: string;
  let cliBinPath: string | null = null;

  if (isPackaged) {
    const res = process.resourcesPath;
    daemonEntry = path.join(res, 'backend', 'daemon.js');
    webDistDir = path.join(res, 'web');
    logoEngineDir = path.join(res, 'logo-engine');
    extensionDir = path.join(res, 'extension');
    iconsDir = path.join(res, 'icons');
    const candidateCli = path.join(res, 'bin', process.platform === 'win32' ? 'gflow.cmd' : 'gflow');
    if (existsSync(candidateCli)) cliBinPath = candidateCli;
  } else {
    const desktopRoot = path.resolve(__dirname, '..');
    const repoRoot = path.resolve(desktopRoot, '../..');
    const stagedDaemon = path.join(desktopRoot, 'stage', 'backend', 'daemon.js');
    const stagedWeb = path.join(desktopRoot, 'stage', 'web');
    const stagedLogo = path.join(desktopRoot, 'stage', 'logo-engine');
    const stagedExt = path.join(desktopRoot, 'stage', 'extension');
    const stagedCli = path.join(desktopRoot, 'stage', 'bin', process.platform === 'win32' ? 'gflow.cmd' : 'gflow');

    daemonEntry = existsSync(stagedDaemon)
      ? stagedDaemon
      : path.join(repoRoot, 'packages', 'backend', 'dist', 'daemon.js');
    webDistDir = existsSync(path.join(stagedWeb, 'index.html'))
      ? stagedWeb
      : path.join(repoRoot, 'packages', 'web', 'dist');
    logoEngineDir = existsSync(path.join(stagedLogo, 'video-preview.html'))
      ? stagedLogo
      : path.join(repoRoot, 'packages', 'backend', 'dist', 'logo-engine');
    extensionDir = existsSync(path.join(stagedExt, 'manifest.json'))
      ? stagedExt
      : path.join(repoRoot, 'packages', 'extension');
    iconsDir = path.join(desktopRoot, 'assets', 'icons');
    if (existsSync(stagedCli)) cliBinPath = stagedCli;
  }

  return {
    dataDir,
    outputsDir: path.join(dataDir, 'outputs'),
    tokenFile: path.join(dataDir, 'daemon.token'),
    prefsFile: path.join(dataDir, 'desktop-prefs.json'),
    logFile: path.join(dataDir, 'desktop-daemon.log'),
    port,
    cdpPort,
    daemonUrl: `http://127.0.0.1:${port}`,
    daemonEntry,
    webDistDir,
    logoEngineDir,
    extensionDir,
    iconsDir,
    cliBinPath,
  };
}
