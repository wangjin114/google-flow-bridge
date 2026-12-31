export interface DesktopStatusPayload {
  daemonOwner: 'none' | 'external' | 'managed';
  daemonReady: boolean;
  daemonUrl: string;
  dataDir: string;
  outputsDir: string;
  extensionDir: string;
  closeToTray: boolean;
  appVersion: string;
  activeTasks: number;
  lastError: string | null;
}

export interface FlowDesktopApi {
  readonly isDesktop: true;
  readonly platform: string;
  getDesktopStatus(): Promise<DesktopStatusPayload>;
  setCloseToTray(enabled: boolean): Promise<DesktopStatusPayload>;
  openOutputsFolder(): Promise<void>;
  openDataFolder(): Promise<void>;
  openExtensionFolder(): Promise<void>;
  revealAsset(assetId: string): Promise<void>;
  openExternal(url: string): Promise<void>;
  restartDaemon(confirmExternal?: boolean): Promise<DesktopStatusPayload>;
  onFocusTask(listener: (taskId: string) => void): () => void;
  onDesktopStatus(listener: (status: DesktopStatusPayload) => void): () => void;
}

declare global {
  interface Window {
    flowDesktop?: FlowDesktopApi;
  }
}

export function getDesktopBridge(): FlowDesktopApi | null {
  return typeof window !== 'undefined' && window.flowDesktop?.isDesktop ? window.flowDesktop : null;
}
