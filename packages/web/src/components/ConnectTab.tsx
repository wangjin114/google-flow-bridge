import { useEffect, useState } from 'react';
import type { McpConfigResponse } from '@flow-studio/protocol';
import { Check, Copy, FolderOpen, Monitor, RotateCw } from 'lucide-react';
import type { FlowApiClient } from '../api.ts';
import { getDesktopBridge, type DesktopStatusPayload } from '../desktop.ts';

interface ConnectTabProps {
  api: FlowApiClient;
}

type ClientTab = 't3' | 'claude' | 'codex' | 'cli';

export function ConnectTab({ api }: ConnectTabProps) {
  const [mcpConfig, setMcpConfig] = useState<McpConfigResponse | null>(null);
  const [activeTab, setActiveTab] = useState<ClientTab>('t3');
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [desktopStatus, setDesktopStatus] = useState<DesktopStatusPayload | null>(null);
  const [desktopMessage, setDesktopMessage] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const [restarting, setRestarting] = useState(false);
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

  async function handleRestartService() {
    if (!desktop) return;
    const isExternal = desktopStatus?.daemonOwner === 'external';
    if (isExternal && !window.confirm('The local daemon was started externally (for example by MCP or CLI). Restart it anyway?')) {
      return;
    }
    setRestarting(true);
    setDesktopMessage(null);
    try {
      const next = await desktop.restartDaemon(isExternal);
      setDesktopStatus(next);
      setDesktopMessage({ kind: 'info', text: 'Local Flow service restarted.' });
    } catch (err) {
      setDesktopMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setRestarting(false);
    }
  }

  async function copyText(key: string, value: string) {
    await navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 1800);
  }

  const cliExamples = [
    'npm run cli -- status',
    'npm run cli -- launch --browser edge',
    'npm run cli -- video "Slow tracking shot of rain over neon Tokyo alley" --ratio 16:9 --wait',
    'npm run cli -- image "Architectural concrete pavilion at golden hour" --ratio 16:9 --wait',
    'npm run cli -- inspect',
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
              <h2>MCP server and CLI</h2>
              <p className="meta-text">
                Call Google Flow directly from T3 Code, Antigravity, Claude Code, or Codex through stdio MCP.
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
                  className="btn btn-primary"
                  disabled={!activeSnippet}
                  onClick={() => void copyText('snippet', activeSnippet)}
                >
                  {copiedKey === 'snippet' ? <Check size={15} /> : <Copy size={15} />}
                  {copiedKey === 'snippet' ? 'Copied config' : 'Copy snippet'}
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
              <h2>Browser companion extension</h2>
              <p className="meta-text">
                Load the unpacked Manifest V3 extension in Edge or Chrome to submit prompts and detect your active Flow project tab.
              </p>
            </div>
          </div>

          <div className="form-stack">
            <div>
              <span className="field-label">Daemon endpoint</span>
              <p className="mono" style={{ margin: '4px 0 0' }}>
                {mcpConfig?.daemonUrl ?? 'http://127.0.0.1:9345'}
              </p>
            </div>

            <div>
              <span className="field-label">Local data directory</span>
              <p className="mono" style={{ margin: '4px 0 0' }}>
                {mcpConfig?.dataDir ?? '~/.google-flow-bridge'}
              </p>
            </div>

            <div>
              <span className="field-label">Install steps</span>
              <p className="meta-text" style={{ marginTop: 4 }}>
                1. Open edge://extensions or chrome://extensions and enable Developer mode.
              </p>
              <p className="meta-text" style={{ marginTop: 4 }}>
                2. Click Load unpacked and select the packages/extension folder in this repository.
              </p>
              <p className="meta-text" style={{ marginTop: 4 }}>
                3. Open the extension popup, click Config, and paste the bearer token below.
              </p>
            </div>

            <div className="inline-actions">
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => void copyText('token', api.getToken())}
              >
                {copiedKey === 'token' ? <Check size={15} /> : <Copy size={15} />}
                {copiedKey === 'token' ? 'Token copied' : 'Copy extension bearer token'}
              </button>
              {desktop && (
                <button
                  type="button"
                  className="btn"
                  onClick={() =>
                    void desktop.openExtensionFolder().catch((err) => {
                      setDesktopMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
                    })
                  }
                >
                  <FolderOpen size={15} />
                  Open extension folder
                </button>
              )}
            </div>
          </div>
        </div>
      </section>

      {desktop && (
        <section className="panel" style={{ gridColumn: '1 / -1' }}>
          <div className="panel-section">
            <div className="section-header">
              <div>
                <h2 style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <Monitor size={18} />
                  Desktop app settings
                </h2>
                <p className="meta-text">
                  Flow Studio v{desktopStatus?.appVersion ?? '0.1.0'} shares the local service, browser login, and SQLite state with MCP and CLI.
                </p>
              </div>
              <span className={`session-status ${desktopStatus?.daemonReady ? 'ready' : 'warn'}`}>
                {desktopStatus?.daemonOwner === 'managed'
                  ? 'Managed local service'
                  : desktopStatus?.daemonOwner === 'external'
                    ? 'Attached to external service'
                    : 'Service connecting'}
              </span>
            </div>

            <div className="form-stack">
              <label
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  cursor: 'pointer',
                  fontSize: 'var(--text-body)',
                }}
              >
                <input
                  type="checkbox"
                  checked={desktopStatus?.closeToTray ?? true}
                  onChange={(e) => void handleToggleTray(e.target.checked)}
                />
                <span>Minimize to system tray when closing window so active generations and MCP keep running</span>
              </label>

              {desktopMessage && (
                <p
                  className="meta-text"
                  style={{ color: desktopMessage.kind === 'error' ? 'var(--err)' : 'var(--ok)' }}
                >
                  {desktopMessage.text}
                </p>
              )}

              <div className="inline-actions">
                <button type="button" className="btn" onClick={() => void desktop.openOutputsFolder()}>
                  <FolderOpen size={15} />
                  Open outputs folder
                </button>
                <button type="button" className="btn" onClick={() => void desktop.openDataFolder()}>
                  <FolderOpen size={15} />
                  Open data folder
                </button>
                <button
                  type="button"
                  className="btn"
                  disabled={restarting}
                  onClick={() => void handleRestartService()}
                >
                  <RotateCw size={15} />
                  {restarting ? 'Restarting...' : 'Restart local service'}
                </button>
              </div>
            </div>
          </div>
        </section>
      )}
    </div>
  );
}
