import { contextBridge, ipcRenderer } from 'electron';

export interface DesktopStatusPayload {
  daemonOwner: 'none' | 'external' | 'managed';
  daemonReady: boolean;
  daemonUrl: string;
  dataDir: string;
  outputsDir: string;
  extensionDir: string;
  cliBinPath: string | null;
  logFile: string;
  closeToTray: boolean;
  launchAtLogin: boolean;
  appVersion: string;
  activeTasks: number;
  lastError: string | null;
}

export interface DesktopLogsPayload {
  logFile: string;
  lines: string[];
}

export interface DesktopUpdateCheckResult {
  currentVersion: string;
  latestVersion: string | null;
  updateAvailable: boolean;
  releaseUrl: string;
  publishedAt?: string;
  error?: string;
}

export interface FlowDesktopApi {
  readonly isDesktop: true;
  readonly platform: string;
  getDesktopStatus(): Promise<DesktopStatusPayload>;
  setCloseToTray(enabled: boolean): Promise<DesktopStatusPayload>;
  setLaunchAtLogin(enabled: boolean): Promise<DesktopStatusPayload>;
  getDaemonLogs(): Promise<DesktopLogsPayload>;
  openLogFile(): Promise<void>;
  checkForUpdates(): Promise<DesktopUpdateCheckResult>;
  openOutputsFolder(): Promise<void>;
  openDataFolder(): Promise<void>;
  openExtensionFolder(): Promise<void>;
  revealAsset(assetId: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  restartDaemon(confirmExternal?: boolean): Promise<DesktopStatusPayload>;
  onFocusTask(listener: (taskId: string) => void): () => void;
  onDesktopStatus(listener: (status: DesktopStatusPayload) => void): () => void;
}

const api: FlowDesktopApi = {
  isDesktop: true,
  platform: process.platform,
  getDesktopStatus: () => ipcRenderer.invoke('flow:get-status'),
  setCloseToTray: (enabled: boolean) => ipcRenderer.invoke('flow:set-close-to-tray', Boolean(enabled)),
  setLaunchAtLogin: (enabled: boolean) => ipcRenderer.invoke('flow:set-launch-at-login', Boolean(enabled)),
  getDaemonLogs: () => ipcRenderer.invoke('flow:get-logs'),
  openLogFile: () => ipcRenderer.invoke('flow:open-log-file'),
  checkForUpdates: () => ipcRenderer.invoke('flow:check-updates'),
  openOutputsFolder: () => ipcRenderer.invoke('flow:open-outputs-folder'),
  openDataFolder: () => ipcRenderer.invoke('flow:open-data-folder'),
  openExtensionFolder: () => ipcRenderer.invoke('flow:open-extension-folder'),
  revealAsset: (assetId: string) => ipcRenderer.invoke('flow:reveal-asset', String(assetId)),
  openExternal: (url: string) => ipcRenderer.invoke('flow:open-external', String(url)),
  restartDaemon: (confirmExternal = false) =>
    ipcRenderer.invoke('flow:restart-daemon', Boolean(confirmExternal)),
  onFocusTask: (listener: (taskId: string) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, taskId: unknown) => {
      if (typeof taskId === 'string' && taskId) listener(taskId);
    };
    ipcRenderer.on('flow:focus-task', handler);
    return () => {
      ipcRenderer.removeListener('flow:focus-task', handler);
    };
  },
  onDesktopStatus: (listener: (status: DesktopStatusPayload) => void) => {
    const handler = (_event: Electron.IpcRendererEvent, status: DesktopStatusPayload) => {
      listener(status);
    };
    ipcRenderer.on('flow:desktop-status', handler);
    return () => {
      ipcRenderer.removeListener('flow:desktop-status', handler);
    };
  },
};

contextBridge.exposeInMainWorld('flowDesktop', api);
