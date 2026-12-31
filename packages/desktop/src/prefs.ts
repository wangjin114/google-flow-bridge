import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { Display, Rectangle } from 'electron';

export interface SavedBounds {
  x: number;
  y: number;
  width: number;
  height: number;
  maximized?: boolean;
}

export interface DesktopPrefs {
  closeToTray: boolean;
  launchAtLogin: boolean;
  trayNoticeShown: boolean;
  bounds?: SavedBounds;
}

const DEFAULT_PREFS: DesktopPrefs = {
  closeToTray: true,
  launchAtLogin: false,
  trayNoticeShown: false,
};

export function loadPrefs(filePath: string): DesktopPrefs {
  try {
    if (!existsSync(filePath)) return { ...DEFAULT_PREFS };
    const parsed = JSON.parse(readFileSync(filePath, 'utf8')) as Partial<DesktopPrefs>;
    const prefs: DesktopPrefs = {
      closeToTray: typeof parsed.closeToTray === 'boolean' ? parsed.closeToTray : DEFAULT_PREFS.closeToTray,
      launchAtLogin: typeof parsed.launchAtLogin === 'boolean' ? parsed.launchAtLogin : DEFAULT_PREFS.launchAtLogin,
      trayNoticeShown: typeof parsed.trayNoticeShown === 'boolean' ? parsed.trayNoticeShown : false,
    };
    if (
      parsed.bounds &&
      Number.isFinite(parsed.bounds.x) &&
      Number.isFinite(parsed.bounds.y) &&
      Number.isFinite(parsed.bounds.width) &&
      Number.isFinite(parsed.bounds.height) &&
      parsed.bounds.width >= 640 &&
      parsed.bounds.height >= 480
    ) {
      prefs.bounds = {
        x: Math.round(parsed.bounds.x),
        y: Math.round(parsed.bounds.y),
        width: Math.round(parsed.bounds.width),
        height: Math.round(parsed.bounds.height),
        maximized: Boolean(parsed.bounds.maximized),
      };
    }
    return prefs;
  } catch {
    return { ...DEFAULT_PREFS };
  }
}

export function savePrefs(filePath: string, prefs: DesktopPrefs): void {
  mkdirSync(path.dirname(filePath), { recursive: true, mode: 0o700 });
  const tmp = `${filePath}.${randomUUID()}.tmp`;
  try {
    writeFileSync(tmp, JSON.stringify(prefs, null, 2), { mode: 0o600, flag: 'wx' });
    renameSync(tmp, filePath);
  } finally {
    rmSync(tmp, { force: true });
  }
}

function overlapArea(a: Rectangle, b: Rectangle): number {
  const xOverlap = Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x));
  const yOverlap = Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));
  return xOverlap * yOverlap;
}

export function resolveSafeBounds(
  saved: SavedBounds | undefined,
  displays: Display[],
  primaryDisplay: Display
): { width: number; height: number; x?: number; y?: number; maximized: boolean } {
  const work = primaryDisplay.workArea;
  const defaultWidth = Math.min(1380, Math.max(960, work.width - 80));
  const defaultHeight = Math.min(880, Math.max(640, work.height - 80));

  if (!saved) {
    return { width: defaultWidth, height: defaultHeight, maximized: false };
  }

  const candidate: Rectangle = {
    x: saved.x,
    y: saved.y,
    width: Math.max(960, Math.min(saved.width, 3840)),
    height: Math.max(640, Math.min(saved.height, 2160)),
  };

  const visible = displays.some((d) => overlapArea(candidate, d.workArea) >= 160 * 100);
  if (!visible) {
    return { width: defaultWidth, height: defaultHeight, maximized: Boolean(saved.maximized) };
  }

  return {
    x: candidate.x,
    y: candidate.y,
    width: candidate.width,
    height: candidate.height,
    maximized: Boolean(saved.maximized),
  };
}
