import { useEffect, useState } from 'react';
import type { DaemonSettingsResponse, McpConfigResponse } from '@flow-studio/protocol';
import { Check, Copy, ExternalLink, FileText, FolderOpen, Monitor, RefreshCw, RotateCw, Sparkles } from 'lucide-react';
import type { FlowApiClient } from '../api.ts';
import {
  getDesktopBridge,
  type DesktopLogsPayload,
  type DesktopStatusPayload,
  type DesktopUpdateCheckResult,
} from '../desktop.ts';
import { tr, type Locale } from '../i18n.ts';

interface ConnectTabProps {
  api: FlowApiClient;
  lang: Locale;
  daemonSettings: DaemonSettingsResponse | null;
  onSettingsChange: (next: DaemonSettingsResponse) => void;
}

type ClientTab = 't3' | 'claude' | 'codex' | 'cli';

export function ConnectTab({ api, lang, daemonSettings, onSettingsChange }: ConnectTabProps) {
  const [mcpConfig, setMcpConfig] = useState<McpConfigResponse | null>(null);
  const [activeTab, setActiveTab] = useState<ClientTab>('t3');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [settingsBusy, setSettingsBusy] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [desktopStatus, setDesktopStatus] = useState<DesktopStatusPayload | null>(null);
  const [desktopMessage, setDesktopMessage] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [restarting, setRestarting] = useState(false);
  const [checkingUpdates, setCheckingUpdates] = useState(false);
  const [updateInfo, setUpdateInfo] = useState<DesktopUpdateCheckResult | null>(null);
  const [showLogs, setShowLogs] = useState(false);
  const [logsPayload, setLogsPayload] = useState<DesktopLogsPayload | null>(null);
  const desktop = getDesktopBridge();

  useEffect(() => {
    api
      .getMcpConfig()
      .then(setMcpConfig)
      .catch((err) => setError(err instanceof Error ? err.message : String(err)));
  }, [api]);

  useEffect(() => {
    if (!desktop) return;
    void desktop.getDesktopStatus().then(setDesktopStatus).catch(() => {});
    return desktop.onDesktopStatus(setDesktopStatus);
  }, [desktop]);

  async function handleToggleRemoveLogo(enabled: boolean) {
    setSettingsBusy(true);
    setSettingsError(null);
    try {
      const next = await api.updateSettings({ removeLogo: enabled });
      onSettingsChange(next);
    } catch (err) {
      setSettingsError(err instanceof Error ? err.message : String(err));
    } finally {
      setSettingsBusy(false);
    }
  }

  async function handleToggleTray(enabled: boolean) {
    if (!desktop) return;
    setDesktopMessage(null);
    try {
      const next = await desktop.setCloseToTray(enabled);
      setDesktopStatus(next);
    } catch (err) {
      setDesktopMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleToggleLaunchAtLogin(enabled: boolean) {
    if (!desktop) return;
    setDesktopMessage(null);
    try {
      const next = await desktop.setLaunchAtLogin(enabled);
      setDesktopStatus(next);
    } catch (err) {
      setDesktopMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleRestartService() {
    if (!desktop) return;
    const isExternal = desktopStatus?.daemonOwner === 'external';
    const confirmMsg =
      lang === 'zh'
        ? '当前本地服务由外部进程启动，确定重启吗？'
        : 'The local daemon was started externally. Restart it anyway?';
    if (isExternal && !window.confirm(confirmMsg)) {
      return;
    }
    setRestarting(true);
    setDesktopMessage(null);
    try {
      const next = await desktop.restartDaemon(isExternal);
      setDesktopStatus(next);
      setDesktopMessage({
        kind: 'info',
        text: lang === 'zh' ? '本地 Flow 服务已重启。' : 'Local Flow service restarted.',
      });
    } catch (err) {
      setDesktopMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setRestarting(false);
    }
  }

  async function handleCheckUpdates() {
    if (!desktop) return;
    setCheckingUpdates(true);
    setDesktopMessage(null);
    try {
      const result = await desktop.checkForUpdates();
      setUpdateInfo(result);
      if (result.error) {
        setDesktopMessage({ kind: 'error', text: result.error });
      } else if (result.updateAvailable && result.latestVersion) {
        setDesktopMessage({
          kind: 'info',
          text:
            lang === 'zh'
              ? `发现新版本 v${result.latestVersion}，当前为 v${result.currentVersion}。`
              : `Version v${result.latestVersion} is available (currently v${result.currentVersion}).`,
        });
      } else {
        setDesktopMessage({
          kind: 'info',
          text:
            lang === 'zh'
              ? `当前 Flow Studio v${result.currentVersion} 已是最新版本。`
              : `Flow Studio v${result.currentVersion} is up to date.`,
        });
      }
    } catch (err) {
      setDesktopMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setCheckingUpdates(false);
    }
  }

  async function handleLoadLogs() {
    if (!desktop) return;
    try {
      const data = await desktop.getDaemonLogs();
      setLogsPayload(data);
      setShowLogs(true);
    } catch (err) {
      setDesktopMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function copyText(key: string, value: string) {
    await navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
  }

  const cliPrefix = desktopStatus?.cliBinPath ? `"${desktopStatus.cliBinPath}"` : 'npm run cli --';
  const cliExamples = [
    `${cliPrefix} status`,
    `${cliPrefix} launch --browser edge`,
    `${cliPrefix} video "Slow tracking shot of rain over neon Tokyo alley" --ratio 16:9 --wait`,
    `${cliPrefix} image "Architectural concrete pavilion at golden hour" --ratio 16:9 --wait`,
    `${cliPrefix} inspect`,
  ].join('\n');

  let activeSnippet = '';
  if (mcpConfig) {
    if (activeTab === 't3') activeSnippet = JSON.stringify(mcpConfig.snippets.t3Code, null, 2);
    if (activeTab === 'claude') activeSnippet = JSON.stringify(mcpConfig.snippets.claudeDesktop, null, 2);
    if (activeTab === 'codex') activeSnippet = mcpConfig.snippets.codexToml;
    if (activeTab === 'cli') activeSnippet = cliExamples;
  }

  return (
    <div className="connect-grid">
      <section className="panel">
        <div className="panel-section">
          <div className="section-header">
            <div>
              <h2>{tr(lang, 'mcpTitle')}</h2>
              <p className="meta-text" style={{ marginTop: 4 }}>
                {tr(lang, 'mcpSubtitle')}
              </p>
            </div>
          </div>

          <div className="segmented" role="tablist" aria-label="Client snippet" style={{ marginBottom: 14 }}>
            {(
              [
                ['t3', 'T3 Code'],
                ['claude', 'Claude'],
                ['codex', 'Codex TOML'],
                ['cli', 'CLI'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={activeTab === key}
                className={`segmented-item${activeTab === key ? ' active' : ''}`}
                onClick={() => setActiveTab(key)}
              >
                {label}
              </button>
            ))}
          </div>

          {error ? (
            <p className="meta-text" style={{ color: 'var(--err)' }}>
              {error}
            </p>
          ) : (
            <>
              <pre className="code-block">{activeSnippet || 'Loading local MCP paths...'}</pre>
              <div className="inline-actions" style={{ marginTop: 12 }}>
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={!activeSnippet}
                  onClick={() => void copyText('snippet', activeSnippet)}
                >
                  {copiedKey === 'snippet' ? <Check size={14} /> : <Copy size={14} />}
                  {copiedKey === 'snippet' ? tr(lang, 'copied') : tr(lang, 'copySnippet')}
                </button>
              </div>
            </>
          )}
        </div>
      </section>

      <section className="panel">
        <div className="panel-section">
          <div className="section-header">
            <div>
              <h2>{tr(lang, 'extTitle')}</h2>
              <p className="meta-text" style={{ marginTop: 4 }}>
                {tr(lang, 'extSubtitle')}
              </p>
            </div>
          </div>

          <div className="form-stack">
            <div>
              <span className="field-label">{tr(lang, 'daemonEndpoint')}</span>
              <p className="mono" style={{ margin: '4px 0 0' }}>
                {mcpConfig?.daemonUrl ?? 'http://127.0.0.1:9345'}
              </p>
            </div>

            <div>
              <span className="field-label">{tr(lang, 'dataDirectory')}</span>
              <p className="mono" style={{ margin: '4px 0 0' }}>
                {mcpConfig?.dataDir ?? '~/.google-flow-bridge'}
              </p>
            </div>

            <div>
              <span className="field-label">{lang === 'zh' ? '安装步骤' : 'Install steps'}</span>
              {lang === 'zh' ? (
                <>
                  <p className="meta-text" style={{ marginTop: 4 }}>
                    1. 打开 edge://extensions 或 chrome://extensions 并开启开发人员模式。
                  </p>
                  <p className="meta-text" style={{ marginTop: 4 }}>
                    2. 点击加载解压缩的扩展，选择{desktop ? '下方软件内置的扩展目录。' : '仓库中的 packages/extension 目录。'}
                  </p>
                  <p className="meta-text" style={{ marginTop: 4 }}>
                    3. 打开扩展弹窗进入 Config，粘贴下方访问令牌即可连接。
                  </p>
                </>
              ) : (
                <>
                  <p className="meta-text" style={{ marginTop: 4 }}>
                    1. Open edge://extensions or chrome://extensions and enable Developer mode.
                  </p>
                  <p className="meta-text" style={{ marginTop: 4 }}>
                    2. Click Load unpacked and select {desktop ? 'the bundled extension folder below.' : 'the packages/extension folder in this repository.'}
                  </p>
                  <p className="meta-text" style={{ marginTop: 4 }}>
                    3. Open the extension popup, click Config, and paste the bearer token below.
                  </p>
                </>
              )}
            </div>

            <div className="inline-actions">
              <button
                type="button"
                className="btn btn-primary btn-sm"
                onClick={() => void copyText('token', api.getToken())}
              >
                {copiedKey === 'token' ? <Check size={14} /> : <Copy size={14} />}
                {copiedKey === 'token' ? tr(lang, 'tokenCopied') : tr(lang, 'copyToken')}
              </button>
              <section className="panel" style={{ gridColumn: '1 / -1' }}>
        <div className="panel-section">
          <div className="section-header">
            <div>
              <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Sparkles size={17} />
                {tr(lang, 'mediaSettingsTitle')}
              </h2>
              <p className="meta-text" style={{ marginTop: 4 }}>
                {tr(lang, 'mediaSettingsSubtitle')}
              </p>
            </div>
            <span
              className={`session-status ${daemonSettings?.capabilities.logoRemovalAvailable ? 'ready' : 'warn'}`}
            >
              <span className="status-dot" aria-hidden="true" />
              <span>
                {daemonSettings?.capabilities.logoRemovalAvailable
                  ? tr(lang, 'logoEngineReady')
                  : tr(lang, 'logoEngineUnavailable')}
              </span>
            </span>
          </div>

          <div className="form-stack">
            <div className="setting-row">
              <div>
                <h3 style={{ marginBottom: 2 }}>{tr(lang, 'removeLogoLabel')}</h3>
                <p className="meta-text">{tr(lang, 'removeLogoDesc')}</p>
              </div>
              <label className="toggle-switch">
                <input
                  type="checkbox"
                  disabled={settingsBusy || !daemonSettings}
                  checked={daemonSettings?.settings.removeLogo ?? true}
                  onChange={(e) => void handleToggleRemoveLogo(e.target.checked)}
                />
                <span className="toggle-slider" />
              </label>
            </div>
            {settingsError && (
              <p className="meta-text" style={{ color: 'var(--err)' }}>
                {settingsError}
              </p>
            )}
          </div>
        </div>
      </section>

      {desktop && (
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() =>
                    void desktop.openExtensionFolder().catch((err) => {
                      setDesktopMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
                    })
                  }
                >
                  <FolderOpen size={14} />
                  {tr(lang, 'openExtFolder')}
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      <section className="panel" style={{ gridColumn: '1 / -1' }}>
        <div className="panel-section">
          <div className="section-header">
            <div>
              <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Sparkles size={17} />
                {tr(lang, 'mediaSettingsTitle')}
              </h2>
              <p className="meta-text" style={{ marginTop: 4 }}>
                {tr(lang, 'mediaSettingsSubtitle')}
              </p>
            </div>
            <span
              className={`session-status ${daemonSettings?.capabilities.logoRemovalAvailable ? 'ready' : 'warn'}`}
            >
              <span className="status-dot" aria-hidden="true" />
              <span>
                {daemonSettings?.capabilities.logoRemovalAvailable
                  ? tr(lang, 'logoEngineReady')
                  : tr(lang, 'logoEngineUnavailable')}
              </span>
            </span>
          </div>

          <div className="form-stack">
            <div className="setting-row">
              <div>
                <h3 style={{ marginBottom: 2 }}>{tr(lang, 'removeLogoLabel')}</h3>
                <p className="meta-text">{tr(lang, 'removeLogoDesc')}</p>
              </div>
              <label className="toggle-switch">
                <input
                  type="checkbox"
                  disabled={settingsBusy || !daemonSettings}
                  checked={daemonSettings?.settings.removeLogo ?? true}
                  onChange={(e) => void handleToggleRemoveLogo(e.target.checked)}
                />
                <span className="toggle-slider" />
              </label>
            </div>
            {settingsError && (
              <p className="meta-text" style={{ color: 'var(--err)' }}>
                {settingsError}
              </p>
            )}
          </div>
        </div>
      </section>

      {desktop && (
        <section className="panel" style={{ gridColumn: '1 / -1' }}>
          <div className="panel-section">
            <div className="section-header">
              <div>
                <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Monitor size={17} />
                  {tr(lang, 'desktopSettings')} · v{desktopStatus?.appVersion ?? '0.2.0'}
                </h2>
                <p className="meta-text" style={{ marginTop: 4 }}>
                  {tr(lang, 'desktopSubtitle')}
                </p>
              </div>
              <span className={`session-status ${desktopStatus?.daemonReady ? 'ready' : 'warn'}`}>
                <span className="status-dot" aria-hidden="true" />
                <span>
                  {desktopStatus?.daemonOwner === 'managed'
                    ? tr(lang, 'serviceManaged')
                    : desktopStatus?.daemonOwner === 'external'
                      ? tr(lang, 'serviceExternal')
                      : tr(lang, 'serviceConnecting')}
                </span>
              </span>
            </div>

            <div className="form-stack">
              <div className="row-2">
                <div className="setting-row">
                  <div>
                    <h3 style={{ marginBottom: 2 }}>{tr(lang, 'closeToTrayLabel')}</h3>
                    <p className="meta-text">{tr(lang, 'closeToTrayDesc')}</p>
                  </div>
                  <label className="toggle-switch">
                    <input
                      type="checkbox"
                      checked={desktopStatus?.closeToTray ?? true}
                      onChange={(e) => void handleToggleTray(e.target.checked)}
                    />
                    <span className="toggle-slider" />
                  </label>
                </div>

                <div className="setting-row">
                  <div>
                    <h3 style={{ marginBottom: 2 }}>{tr(lang, 'launchAtLoginLabel')}</h3>
                    <p className="meta-text">{tr(lang, 'launchAtLoginDesc')}</p>
                  </div>
                  <label className="toggle-switch">
                    <input
                      type="checkbox"
                      checked={desktopStatus?.launchAtLogin ?? false}
                      onChange={(e) => void handleToggleLaunchAtLogin(e.target.checked)}
                    />
                    <span className="toggle-slider" />
                  </label>
                </div>
              </div>

              {desktopMessage && (
                <p
                  className="meta-text"
                  style={{ color: desktopMessage.kind === 'error' ? 'var(--err)' : 'var(--ok)' }}
                >
                  {desktopMessage.text}
                </p>
              )}

              <div className="inline-actions">
                <button type="button" className="btn btn-sm" onClick={() => void desktop.openOutputsFolder()}>
                  <FolderOpen size={14} />
                  {tr(lang, 'openFolder')}
                </button>
                <button type="button" className="btn btn-sm" onClick={() => void desktop.openDataFolder()}>
                  <FolderOpen size={14} />
                  {tr(lang, 'openDataFolder')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={restarting}
                  onClick={() => void handleRestartService()}
                >
                  <RotateCw size={14} />
                  {restarting ? tr(lang, 'restarting') : tr(lang, 'restartService')}
                </button>
                <button
                  type="button"
                  className="btn btn-sm"
                  disabled={checkingUpdates}
                  onClick={() => void handleCheckUpdates()}
                >
                  <RefreshCw size={14} />
                  {checkingUpdates ? tr(lang, 'checking') : tr(lang, 'checkUpdates')}
                </button>
                {updateInfo?.updateAvailable && updateInfo.releaseUrl && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void desktop.openExternal(updateInfo.releaseUrl)}
                  >
                    <ExternalLink size={14} />
                    v{updateInfo.latestVersion}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  onClick={() => (showLogs ? setShowLogs(false) : void handleLoadLogs())}
                >
                  <FileText size={14} />
                  {showLogs ? tr(lang, 'hideLogs') : tr(lang, 'viewLogs')}
                </button>
              </div>

              {showLogs && (
                <div className="form-stack" style={{ gap: 10 }}>
                  <div className="inline-actions">
                    <span className="meta-text mono">{logsPayload?.logFile ?? desktopStatus?.logFile ?? ''}</span>
                    <button type="button" className="btn btn-sm" onClick={() => void handleLoadLogs()}>
                      <RefreshCw size={13} />
                      {tr(lang, 'refresh')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => void copyText('logs', (logsPayload?.lines ?? []).join('\n'))}
                    >
                      {copiedKey === 'logs' ? <Check size={13} /> : <Copy size={13} />}
                      {copiedKey === 'logs' ? tr(lang, 'copied') : tr(lang, 'copyLogs')}
                    </button>
                    <button type="button" className="btn btn-sm" onClick={() => void desktop.openLogFile()}>
                      <FolderOpen size={13} />
                      {tr(lang, 'openLogFile')}
                    </button>
                  </div>
                  <pre className="log-viewer">
                    {logsPayload && logsPayload.lines.length > 0
                      ? logsPayload.lines.join('\n')
                      : tr(lang, 'noLogsYet')}
                  </pre>
                </div>
              )}
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
