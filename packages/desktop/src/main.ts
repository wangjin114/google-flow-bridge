import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Menu,
  nativeImage,
  nativeTheme,
  Notification,
  screen,
  shell,
  Tray,
  type IpcMainInvokeEvent,
  type MenuItemConstructorOptions,
} from 'electron';
import { DaemonSupervisor, type DaemonHealth, type DaemonSseEvent } from './daemon-supervisor';
import { isPathInside, resolveDesktopPaths, type DesktopPaths } from './paths';
import { loadPrefs, resolveSafeBounds, savePrefs, type DesktopPrefs } from './prefs';
import type { DesktopStatusPayload, DesktopUpdateCheckResult } from './preload';

const APP_ID = 'com.flowstudio.desktop';
const APP_TITLE = 'Flow Studio';
const GITHUB_RELEASES_API = 'https://api.github.com/repos/wangjin114/google-flow-bridge/releases/latest';
const GITHUB_RELEASES_PAGE = 'https://github.com/wangjin114/google-flow-bridge/releases';

const isSmokeTest = process.argv.includes('--smoke-test');
const hasCustomDataDir = Boolean(process.env.FLOW_DATA_DIR);

app.setAppUserModelId(APP_ID);

let hasInstanceLock = true;
if (!(isSmokeTest && hasCustomDataDir)) {
  hasInstanceLock = app.requestSingleInstanceLock();
  if (!hasInstanceLock) {
    app.quit();
  }
}

let paths: DesktopPaths;
let prefs: DesktopPrefs;
let supervisor: DaemonSupervisor;
let mainWindow: BrowserWindow | null = null;
let tray: Tray | null = null;
let isQuitting = false;
let quitDialogOpen = false;
let boundsSaveTimer: NodeJS.Timeout | null = null;
let currentTrayIcon: 'idle' | 'active' | 'warn' = 'idle';
const notifiedEvents = new Set<string>();

function iconFile(name: string): string {
  return path.join(paths.iconsDir, name);
}

function loadTrayImage(kind: 'idle' | 'active' | 'warn') {
  const file =
    kind === 'active'
      ? iconFile('tray-active.ico')
      : kind === 'warn'
        ? iconFile('tray-warn.ico')
        : iconFile('tray.ico');
  const fallback = iconFile('app.png');
  return nativeImage.createFromPath(existsSync(file) ? file : fallback);
}

function buildStatusPayload(): DesktopStatusPayload {
  const health = supervisor.getLastHealth();
  return {
    daemonOwner: supervisor.getOwner(),
    daemonReady: Boolean(health?.ok),
    daemonUrl: paths.daemonUrl,
    dataDir: paths.dataDir,
    outputsDir: paths.outputsDir,
    extensionDir: paths.extensionDir,
    cliBinPath: paths.cliBinPath,
    logFile: paths.logFile,
    closeToTray: prefs.closeToTray,
    launchAtLogin: prefs.launchAtLogin,
    appVersion: app.getVersion(),
    activeTasks: health?.activeTasks ?? 0,
    lastError: supervisor.getLastError(),
  };
}

function parseSemver(raw: string): [number, number, number] | null {
  const match = /^v?(\d+)\.(\d+)\.(\d+)/.exec(raw.trim());
  if (!match) return null;
  return [Number(match[1]), Number(match[2]), Number(match[3])];
}

function isNewerVersion(latest: string, current: string): boolean {
  const a = parseSemver(latest);
  const b = parseSemver(current);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) {
    if (a[i] !== b[i]) return a[i] > b[i];
  }
  return false;
}

async function checkForUpdates(): Promise<DesktopUpdateCheckResult> {
  const currentVersion = app.getVersion();
  try {
    const response = await fetch(GITHUB_RELEASES_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `Flow-Studio/${currentVersion}`,
      },
      signal: AbortSignal.timeout(6000),
      redirect: 'follow',
    });
    if (!response.ok) {
      return {
        currentVersion,
        latestVersion: null,
        updateAvailable: false,
        releaseUrl: GITHUB_RELEASES_PAGE,
        error: `Could not check GitHub Releases (HTTP ${response.status}).`,
      };
    }
    const payload = (await response.json()) as {
      tag_name?: string;
      html_url?: string;
      published_at?: string;
    };
    const latestTag = (payload.tag_name || '').replace(/^v/i, '').trim() || null;
    const releaseUrl =
      typeof payload.html_url === 'string' && isAllowedExternalUrl(payload.html_url)
        ? payload.html_url
        : GITHUB_RELEASES_PAGE;
    return {
      currentVersion,
      latestVersion: latestTag,
      updateAvailable: Boolean(latestTag && isNewerVersion(latestTag, currentVersion)),
      releaseUrl,
      publishedAt: payload.published_at,
    };
  } catch (err) {
    return {
      currentVersion,
      latestVersion: null,
      updateAvailable: false,
      releaseUrl: GITHUB_RELEASES_PAGE,
      error: err instanceof Error ? err.message : 'Unable to reach GitHub Releases.',
    };
  }
}

function openServiceLogFile(): void {
  mkdirSync(paths.dataDir, { recursive: true, mode: 0o700 });
  if (!existsSync(paths.logFile)) {
    writeFileSync(paths.logFile, '', { mode: 0o600 });
  }
  void shell.openPath(paths.logFile);
}

function applyLaunchAtLogin(enabled: boolean): void {
  prefs = { ...prefs, launchAtLogin: enabled };
  savePrefs(paths.prefsFile, prefs);
  if (app.isPackaged && !isSmokeTest) {
    app.setLoginItemSettings({ openAtLogin: enabled });
  }
}

function pushDesktopStatus(): void {
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('flow:desktop-status', buildStatusPayload());
  }
}

function isAuthorizedSender(event: IpcMainInvokeEvent): boolean {
  const url = event.senderFrame?.url || '';
  if (!url) return false;
  if (mainWindow && !mainWindow.isDestroyed() && event.senderFrame !== mainWindow.webContents.mainFrame) {
    return false;
  }
  try {
    return new URL(url).origin === new URL(paths.daemonUrl).origin;
  } catch {
    return false;
  }
}

function assertAuthorized(event: IpcMainInvokeEvent): void {
  if (!isAuthorizedSender(event)) {
    throw new Error('Unauthorized IPC origin');
  }
}

function isAllowedExternalUrl(raw: string): boolean {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function splashDataUrl(message: string, isError = false): string {
  const escaped = message.replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch] || ch);
  const accent = isError ? '#eb5757' : '#e5ad48';
  const actionsHtml = isError
    ? `<div class="actions">
        <a class="btn primary" href="flow-splash://retry">Retry startup</a>
        <a class="btn" href="flow-splash://open-logs">Open log file</a>
      </div>`
    : '';
  const html = `<!doctype html>
<html>
<head>
<meta charset="utf-8" />
<title>${APP_TITLE}</title>
<style>
  html, body {
    margin: 0; height: 100%; background: #090b0f; color: #f2f5fa;
    font-family: "Inter", "Segoe UI", system-ui, sans-serif;
    display: flex; align-items: center; justify-content: center;
    -webkit-app-region: drag;
  }
  .card {
    text-align: center; max-width: 500px; padding: 34px;
    background: #10141a; border: 1px solid rgba(255,255,255,0.08); border-radius: 14px;
    box-shadow: 0 24px 64px rgba(0,0,0,0.55);
    -webkit-app-region: no-drag;
  }
  .ring {
    width: 40px; height: 40px; margin: 0 auto 18px;
    border-radius: 50%; border: 2.5px solid rgba(255,255,255,0.08); border-top-color: ${accent};
    ${isError ? '' : 'animation: spin 0.85s cubic-bezier(0.4, 0, 0.2, 1) infinite;'}
  }
  @keyframes spin { to { transform: rotate(360deg); } }
  h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; letter-spacing: -0.02em; }
  p { margin: 0; font-size: 13px; color: #96a0b2; line-height: 1.55; white-space: pre-wrap; word-break: break-word; text-align: ${isError ? 'left' : 'center'}; }
  .actions { display: flex; justify-content: center; gap: 10px; margin-top: 22px; }
  .btn {
    display: inline-block; padding: 8px 16px; border-radius: 8px;
    border: 1px solid rgba(255,255,255,0.12); background: #161b23; color: #f2f5fa;
    text-decoration: none; font-size: 13px; font-weight: 500;
  }
  .btn.primary { border-color: transparent; background: #e5ad48; color: #0b0d11; font-weight: 600; }
</style>
</head>
<body>
  <div class="card">
    <div class="ring"></div>
    <h1>${APP_TITLE}</h1>
    <p>${escaped}</p>
    ${actionsHtml}
  </div>
</body>
</html>`;
  return `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
}

function showAndFocusWindow(focusTaskId?: string): void {
  if (!mainWindow || mainWindow.isDestroyed()) return;
  if (!mainWindow.isVisible()) mainWindow.show();
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.focus();
  if (focusTaskId) {
    mainWindow.webContents.send('flow:focus-task', focusTaskId);
  }
}

function saveWindowBounds(): void {
  if (boundsSaveTimer) {
    clearTimeout(boundsSaveTimer);
    boundsSaveTimer = null;
  }
  if (!mainWindow || mainWindow.isDestroyed()) return;
  const maximized = mainWindow.isMaximized();
  const rect = maximized ? mainWindow.getNormalBounds() : mainWindow.getBounds();
  prefs = {
    ...prefs,
    bounds: {
      x: rect.x,
      y: rect.y,
      width: rect.width,
      height: rect.height,
      maximized,
    },
  };
  try {
    savePrefs(paths.prefsFile, prefs);
  } catch {
    // Non-fatal
  }
}

function scheduleSaveWindowBounds(): void {
  if (boundsSaveTimer) clearTimeout(boundsSaveTimer);
  boundsSaveTimer = setTimeout(() => {
    boundsSaveTimer = null;
    saveWindowBounds();
  }, 300);
}

function sendNotification(title: string, body: string, taskId?: string): void {
  if (isSmokeTest || !Notification.isSupported()) return;
  const note = new Notification({
    title,
    body,
    icon: existsSync(iconFile('app.png')) ? iconFile('app.png') : undefined,
  });
  note.on('click', () => showAndFocusWindow(taskId));
  note.show();
}

function updateTray(health: DaemonHealth | null): void {
  if (!tray) return;
  const defaultProfile = health?.profilesSummary.find((p) => p.id === (health.defaultProfileId || 'default')) ?? health?.profilesSummary[0];
  const needsAction = defaultProfile?.state === 'needs_login' || defaultProfile?.state === 'needs_verification';
  const activeTasks = health?.activeTasks ?? 0;

  const iconKind: 'idle' | 'active' | 'warn' = needsAction
    ? 'warn'
    : activeTasks > 0 || (defaultProfile?.running && defaultProfile?.loggedIn)
      ? 'active'
      : 'idle';

  if (iconKind !== currentTrayIcon) {
    tray.setImage(loadTrayImage(iconKind));
    currentTrayIcon = iconKind;
  }

  let statusLabel = 'Local service offline';
  if (health?.ok) {
    if (activeTasks > 0) {
      statusLabel = `Generating (${activeTasks} active)`;
    } else if (needsAction) {
      statusLabel = defaultProfile?.state === 'needs_login' ? 'Flow sign-in required' : 'Flow verification required';
    } else if (defaultProfile?.state === 'ready' && defaultProfile?.loggedIn) {
      statusLabel = 'Flow ready';
    } else if (defaultProfile?.running) {
      statusLabel = `Flow browser ${defaultProfile.state}`;
    } else {
      statusLabel = 'Service ready (browser stopped)';
    }
  }
  tray.setToolTip(`${APP_TITLE} - ${statusLabel}`);

  const browserRunning = Boolean(defaultProfile?.running);
  const template: MenuItemConstructorOptions[] = [
    { label: `${APP_TITLE}: ${statusLabel}`, enabled: false },
    { type: 'separator' },
    { label: 'Open Flow Studio', click: () => showAndFocusWindow() },
    {
      label: browserRunning ? 'Stop Flow Browser' : 'Launch Flow Browser',
      enabled: Boolean(health?.ok),
      click: async () => {
        try {
          const profileId = defaultProfile?.id || 'default';
          if (browserRunning) {
            await supervisor.apiRequest(`/profiles/${encodeURIComponent(profileId)}/stop`, 'POST');
          } else {
            await supervisor.apiRequest(`/profiles/${encodeURIComponent(profileId)}/launch`, 'POST', {});
          }
          const refreshed = await supervisor.checkHealth();
          updateTray(refreshed);
          pushDesktopStatus();
        } catch (err) {
          sendNotification('Flow browser error', err instanceof Error ? err.message : String(err));
        }
      },
    },
    { type: 'separator' },
    {
      label: 'Open Outputs Folder',
      click: () => {
        mkdirSync(paths.outputsDir, { recursive: true });
        void shell.openPath(paths.outputsDir);
      },
    },
    {
      label: 'Open Data Folder',
      click: () => {
        mkdirSync(paths.dataDir, { recursive: true });
        void shell.openPath(paths.dataDir);
      },
    },
    {
      label: 'Minimize to Tray on Close',
      type: 'checkbox',
      checked: prefs.closeToTray,
      click: (item) => {
        prefs = { ...prefs, closeToTray: item.checked };
        savePrefs(paths.prefsFile, prefs);
        pushDesktopStatus();
        updateTray(supervisor.getLastHealth());
      },
    },
    { type: 'separator' },
    {
      label: 'Restart Local Service',
      click: async () => {
        await handleRestartDaemon(true);
      },
    },
    {
      label: 'Quit Flow Studio',
      click: () => {
        void requestQuit();
      },
    },
  ];
  tray.setContextMenu(Menu.buildFromTemplate(template));
}

function setupAppMenu(): void {
  const template: MenuItemConstructorOptions[] = [
    {
      label: 'File',
      submenu: [
        {
          label: 'Open Outputs Folder',
          accelerator: 'CmdOrCtrl+Shift+O',
          click: () => {
            mkdirSync(paths.outputsDir, { recursive: true });
            void shell.openPath(paths.outputsDir);
          },
        },
        {
          label: 'Open Data Folder',
          click: () => {
            mkdirSync(paths.dataDir, { recursive: true });
            void shell.openPath(paths.dataDir);
          },
        },
        {
          label: 'Open Extension Folder',
          click: () => {
            if (existsSync(paths.extensionDir)) {
              void shell.openPath(paths.extensionDir);
            }
          },
        },
        {
          label: 'Open Service Log',
          click: () => openServiceLogFile(),
        },
        { type: 'separator' },
        {
          label: 'Restart Local Service',
          click: () => {
            void handleRestartDaemon(true);
          },
        },
        { type: 'separator' },
        {
          label: 'Quit Flow Studio',
          accelerator: 'CmdOrCtrl+Q',
          click: () => {
            void requestQuit();
          },
        },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Help',
      submenu: [
        {
          label: 'Open Google Flow Web',
          click: () => void shell.openExternal('https://flow.google.com/'),
        },
        {
          label: 'Check for Updates...',
          click: async () => {
            const result = await checkForUpdates();
            if (result.error) {
              await dialog.showMessageBox({
                type: 'warning',
                title: 'Update check failed',
                message: result.error,
              });
              return;
            }
            if (result.updateAvailable && result.latestVersion) {
              const choice = await dialog.showMessageBox({
                type: 'info',
                title: 'Update available',
                message: `${APP_TITLE} v${result.latestVersion} is available`,
                detail: `You are currently running v${result.currentVersion}. Open the GitHub Release page to download the new installer?`,
                buttons: ['Open Releases', 'Later'],
                defaultId: 0,
                cancelId: 1,
              });
              if (choice.response === 0) {
                void shell.openExternal(result.releaseUrl);
              }
            } else {
              await dialog.showMessageBox({
                type: 'info',
                title: 'Up to date',
                message: `${APP_TITLE} v${result.currentVersion} is the latest version.`,
              });
            }
          },
        },
        {
          label: 'About Flow Studio',
          click: () => {
            const owner = supervisor.getOwner();
            void dialog.showMessageBox({
              type: 'info',
              title: `About ${APP_TITLE}`,
              message: `${APP_TITLE} v${app.getVersion()}`,
              detail: [
                `Daemon endpoint: ${paths.daemonUrl}`,
                `Daemon mode: ${owner === 'managed' ? 'Managed by Flow Studio' : owner === 'external' ? 'Attached to external service' : 'Offline'}`,
                `Data directory: ${paths.dataDir}`,
              ].join('\n'),
            });
          },
        },
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function handleSseEvent(event: DaemonSseEvent): void {
  const taskId = typeof event.data.taskId === 'string' ? event.data.taskId : undefined;
  const task = (event.data.task as { prompt?: string; assets?: unknown[]; actionRequired?: { message?: string }; error?: { message?: string } } | undefined);
  const dedupeKey = taskId ? `${event.type}:${taskId}:${event.id}` : '';
  const shouldNotify = !dedupeKey || !notifiedEvents.has(dedupeKey);
  if (dedupeKey) {
    notifiedEvents.add(dedupeKey);
    if (notifiedEvents.size > 200) notifiedEvents.clear();
  }

  if (shouldNotify && event.type === 'task.completed') {
    const prompt = task?.prompt ? task.prompt.slice(0, 72) : 'Your Google Flow generation finished.';
    const count = Array.isArray(task?.assets) ? task.assets.length : 0;
    sendNotification(
      'Flow generation ready',
      count > 0 ? `${prompt} (${count} file${count === 1 ? '' : 's'} saved)` : prompt,
      taskId
    );
  } else if (shouldNotify && event.type === 'task.needs_user_action') {
    const message = task?.actionRequired?.message || 'Complete sign-in or verification in the visible Flow browser window.';
    sendNotification('Google Flow needs attention', message, taskId);
  } else if (shouldNotify && event.type === 'task.failed') {
    const message = task?.error?.message || 'A Google Flow generation failed.';
    sendNotification('Flow generation failed', message, taskId);
  }
  pushDesktopStatus();
}

async function handleRestartDaemon(confirmExternal: boolean): Promise<DesktopStatusPayload> {
  if (supervisor.getOwner() === 'external' && !confirmExternal) {
    throw new Error('Local service is managed by another client (such as MCP or CLI). Pass confirmation to restart it.');
  }
  const health = await supervisor.restart(confirmExternal);
  updateTray(health);
  supervisor.startEventLoop({
    onEvent: handleSseEvent,
    onHealthUpdate: (h) => {
      updateTray(h);
      pushDesktopStatus();
    },
    onRecovered: () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        void mainWindow.loadURL(`${paths.daemonUrl}/`);
      }
    },
  });
  if (mainWindow && !mainWindow.isDestroyed()) {
    await mainWindow.loadURL(`${paths.daemonUrl}/`);
  }
  const payload = buildStatusPayload();
  pushDesktopStatus();
  return payload;
}

async function requestQuit(): Promise<void> {
  if (isQuitting || quitDialogOpen) return;
  const owner = supervisor.getOwner();
  const health = await supervisor.checkHealth().catch(() => null);
  const activeTasks = health?.activeTasks ?? 0;

  let stopManagedOnExit = owner === 'managed';

  if (owner === 'managed' && activeTasks > 0 && !isSmokeTest) {
    quitDialogOpen = true;
    try {
      const choice = await dialog.showMessageBox({
        type: 'question',
        title: `Quit ${APP_TITLE}`,
        message: `${activeTasks} Google Flow generation task${activeTasks === 1 ? ' is' : 's are'} still running.`,
        detail: 'You can keep the lightweight background service running so active tasks finish, or stop the service and quit now.',
        buttons: ['Keep service running & Quit', 'Stop service & Quit', 'Cancel'],
        defaultId: 0,
        cancelId: 2,
      });
      if (choice.response === 2) return;
      stopManagedOnExit = choice.response === 1;
    } finally {
      quitDialogOpen = false;
    }
  }

  isQuitting = true;
  saveWindowBounds();
  supervisor.stopEventLoop();
  if (stopManagedOnExit) {
    await supervisor.stopDaemon(false);
  }
  tray?.destroy();
  tray = null;
  app.quit();
}

function registerIpc(): void {
  ipcMain.handle('flow:get-status', async (event) => {
    assertAuthorized(event);
    await supervisor.checkHealth().catch(() => null);
    return buildStatusPayload();
  });

  ipcMain.handle('flow:set-close-to-tray', async (event, enabled: boolean) => {
    assertAuthorized(event);
    prefs = { ...prefs, closeToTray: Boolean(enabled) };
    savePrefs(paths.prefsFile, prefs);
    updateTray(supervisor.getLastHealth());
    const status = buildStatusPayload();
    pushDesktopStatus();
    return status;
  });

  ipcMain.handle('flow:set-launch-at-login', async (event, enabled: boolean) => {
    assertAuthorized(event);
    applyLaunchAtLogin(Boolean(enabled));
    const status = buildStatusPayload();
    pushDesktopStatus();
    return status;
  });

  ipcMain.handle('flow:get-logs', async (event) => {
    assertAuthorized(event);
    return {
      logFile: paths.logFile,
      lines: supervisor.readLogTail(120),
    };
  });

  ipcMain.handle('flow:open-log-file', async (event) => {
    assertAuthorized(event);
    openServiceLogFile();
  });

  ipcMain.handle('flow:check-updates', async (event) => {
    assertAuthorized(event);
    return checkForUpdates();
  });

  ipcMain.handle('flow:open-outputs-folder', async (event) => {
    assertAuthorized(event);
    mkdirSync(paths.outputsDir, { recursive: true });
    await shell.openPath(paths.outputsDir);
  });

  ipcMain.handle('flow:open-data-folder', async (event) => {
    assertAuthorized(event);
    mkdirSync(paths.dataDir, { recursive: true });
    await shell.openPath(paths.dataDir);
  });

  ipcMain.handle('flow:open-extension-folder', async (event) => {
    assertAuthorized(event);
    if (!existsSync(paths.extensionDir)) {
      throw new Error('Extension folder is not available in this installation.');
    }
    await shell.openPath(paths.extensionDir);
  });

  ipcMain.handle('flow:reveal-asset', async (event, assetId: string) => {
    assertAuthorized(event);
    if (typeof assetId !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(assetId)) {
      throw new Error('Invalid asset id');
    }
    const result = await supervisor.apiRequest<{ asset: { id: string; filePath: string } }>(
      `/assets/${encodeURIComponent(assetId)}`
    );
    const asset = result.asset;
    if (!asset) {
      throw new Error('Asset not found');
    }
    const safePath = isPathInside(paths.outputsDir, asset.filePath);
    if (!safePath) {
      throw new Error('Asset file path is outside the local outputs directory');
    }
    shell.showItemInFolder(safePath);
  });

  ipcMain.handle('flow:open-external', async (event, url: string) => {
    assertAuthorized(event);
    if (typeof url !== 'string' || !isAllowedExternalUrl(url)) {
      throw new Error('Only HTTPS external URLs are allowed');
    }
    await shell.openExternal(url);
  });

  ipcMain.handle('flow:restart-daemon', async (event, confirmExternal: boolean) => {
    assertAuthorized(event);
    return handleRestartDaemon(Boolean(confirmExternal));
  });
}

function createWindow(): BrowserWindow {
  const safeBounds = resolveSafeBounds(prefs.bounds, screen.getAllDisplays(), screen.getPrimaryDisplay());
  const win = new BrowserWindow({
    width: safeBounds.width,
    height: safeBounds.height,
    x: safeBounds.x,
    y: safeBounds.y,
    minWidth: 1040,
    minHeight: 660,
    title: APP_TITLE,
    backgroundColor: '#090b0f',
    autoHideMenuBar: true,
    ...(process.platform === 'win32'
      ? {
          titleBarStyle: 'hidden',
          titleBarOverlay: {
            color: '#0c0f14',
            symbolColor: '#96a0b2',
            height: 52,
          },
        }
      : {}),
    icon: existsSync(iconFile('app.ico')) ? iconFile('app.ico') : iconFile('app.png'),
    show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      spellcheck: true,
    },
  });

  if (safeBounds.maximized && !isSmokeTest) {
    win.maximize();
  }

  win.once('ready-to-show', () => {
    if (!isSmokeTest) {
      win.show();
    }
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (isAllowedExternalUrl(url)) {
      void shell.openExternal(url);
    }
    return { action: 'deny' };
  });

  win.webContents.on('will-navigate', (event, targetUrl) => {
    const currentUrl = win.webContents.getURL();
    if (currentUrl.startsWith('data:text/html;') && targetUrl === 'flow-splash://retry') {
      event.preventDefault();
      void startAndLoadDaemon();
      return;
    }
    if (currentUrl.startsWith('data:text/html;') && targetUrl === 'flow-splash://open-logs') {
      event.preventDefault();
      openServiceLogFile();
      return;
    }
    const allowed =
      targetUrl.startsWith(`${paths.daemonUrl}/`) ||
      targetUrl === paths.daemonUrl ||
      targetUrl.startsWith('data:text/html;');
    if (!allowed) {
      event.preventDefault();
      if (isAllowedExternalUrl(targetUrl)) {
        void shell.openExternal(targetUrl);
      }
    }
  });

  win.on('resize', () => scheduleSaveWindowBounds());
  win.on('move', () => scheduleSaveWindowBounds());

  win.on('close', (event) => {
    if (isQuitting || isSmokeTest) return;
    if (prefs.closeToTray && tray) {
      event.preventDefault();
      saveWindowBounds();
      win.hide();
      if (!prefs.trayNoticeShown) {
        prefs = { ...prefs, trayNoticeShown: true };
        savePrefs(paths.prefsFile, prefs);
        sendNotification(
          `${APP_TITLE} is running in the system tray`,
          'Active Google Flow tasks and MCP connections stay alive. Right-click the tray icon to quit.'
        );
      }
      return;
    }
    event.preventDefault();
    void requestQuit();
  });

  return win;
}

app.on('second-instance', () => {
  showAndFocusWindow();
});

app.on('before-quit', () => {
  if (mainWindow && !mainWindow.isDestroyed()) {
    saveWindowBounds();
  }
});

app.on('window-all-closed', () => {
  if (isQuitting || isSmokeTest) {
    app.quit();
  }
});

async function startAndLoadDaemon(): Promise<boolean> {
  if (!mainWindow || mainWindow.isDestroyed()) return false;
  await mainWindow.loadURL(splashDataUrl('Starting local Google Flow service...'));
  try {
    const health = await supervisor.ensureReady();
    updateTray(health);
    supervisor.startEventLoop({
      onEvent: handleSseEvent,
      onHealthUpdate: (h) => {
        updateTray(h);
        pushDesktopStatus();
      },
      onRecovered: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          void mainWindow.loadURL(`${paths.daemonUrl}/`);
        }
      },
    });
    const urlSuffix = isSmokeTest && process.env.FLOW_SMOKE_LANG
      ? `/?lang=${encodeURIComponent(process.env.FLOW_SMOKE_LANG)}`
      : '/';
    await mainWindow.loadURL(`${paths.daemonUrl}${urlSuffix}`);
    return true;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await mainWindow.loadURL(splashDataUrl(`Could not start local service:\n${message}`, true));
    return false;
  }
}

async function bootstrap(): Promise<void> {
  nativeTheme.themeSource = 'dark';
  paths = resolveDesktopPaths(app.isPackaged);
  prefs = loadPrefs(paths.prefsFile);
  supervisor = new DaemonSupervisor(paths);

  setupAppMenu();
  registerIpc();

  if (!isSmokeTest) {
    tray = new Tray(loadTrayImage('idle'));
    tray.setToolTip(`${APP_TITLE} - Starting local service...`);
    tray.on('double-click', () => showAndFocusWindow());
    tray.on('click', () => showAndFocusWindow());
    updateTray(null);
  }

  mainWindow = createWindow();
  const smokeConsoleErrors: string[] = [];
  if (isSmokeTest) {
    mainWindow.webContents.on('console-message', (_event, level, message) => {
      if (level >= 2) smokeConsoleErrors.push(message);
    });
  }

  const started = await startAndLoadDaemon();
  if (!started) {
    if (isSmokeTest) {
      console.error('FLOW_STUDIO_SMOKE_FAILED ' + (supervisor.getLastError() || 'Startup failed'));
      isQuitting = true;
      await supervisor.stopDaemon(false);
      app.exit(1);
    }
    return;
  }

  if (isSmokeTest) {
    const probe = await mainWindow.webContents.executeJavaScript(`(async () => {
      const deadline = Date.now() + 8000;
      while (Date.now() < deadline) {
        const brand = document.querySelector('.brand-wordmark');
        const statusEl = document.querySelector('.session-status');
        const statusState = statusEl?.getAttribute('data-status') || '';
        if (brand && statusState && statusState !== 'connecting') break;
        await new Promise((r) => setTimeout(r, 100));
      }
      const hasBridge = Boolean(window.flowDesktop && window.flowDesktop.isDesktop === true);
      const status = hasBridge ? await window.flowDesktop.getDesktopStatus() : null;
      const title = document.title;
      const brandText = document.querySelector('.brand-wordmark')?.textContent?.trim() || '';
      const hasBrand = Boolean(brandText);
      const statusEl = document.querySelector('.session-status');
      const statusText = statusEl?.textContent?.trim() || '';
      const statusState = statusEl?.getAttribute('data-status') || '';
      const hasOutputsBtn = Boolean(document.querySelector('[data-desktop-action="outputs"]'));
      const hasProfilesBtn = Boolean(document.querySelector('[data-desktop-action="profiles"]'));
      return { hasBridge, title, hasBrand, brandText, statusText, statusState, hasOutputsBtn, hasProfilesBtn, status };
    })()`);
    if (process.env.FLOW_SMOKE_SCREENSHOT) {
      const img = await mainWindow.webContents.capturePage();
      writeFileSync(process.env.FLOW_SMOKE_SCREENSHOT, img.toPNG());
    }
    console.log('FLOW_STUDIO_SMOKE_OK ' + JSON.stringify({ ...probe, consoleErrors: smokeConsoleErrors }));
    isQuitting = true;
    supervisor.stopEventLoop();
    await supervisor.stopDaemon(false);
    app.exit(0);
  }
}

if (hasInstanceLock) {
  void app.whenReady().then(bootstrap);
}
