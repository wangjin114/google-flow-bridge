import { useEffect, useRef, useState } from 'react';
import type { DomProbeResult, SelectorOverrides } from '@flow-studio/protocol';
import { Camera, Download, RefreshCw, RotateCcw, Save, Upload } from 'lucide-react';
import type { FlowApiClient } from '../api.ts';

interface InspectorTabProps {
  api: FlowApiClient;
  profileId: string;
}

export function InspectorTab({ api, profileId }: InspectorTabProps) {
  const [probe, setProbe] = useState<DomProbeResult | null>(null);
  const [screenshotSrc, setScreenshotSrc] = useState<string | null>(null);
  const [overridesText, setOverridesText] = useState('{}');
  const [loadingProbe, setLoadingProbe] = useState(false);
  const [savingOverrides, setSavingOverrides] = useState(false);
  const [message, setMessage] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const importInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    void loadSelectors();
  }, []);

  async function loadSelectors() {
    try {
      const data = await api.getSelectors();
      setOverridesText(JSON.stringify(data.overrides ?? {}, null, 2));
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function runProbe() {
    setLoadingProbe(true);
    setMessage(null);
    try {
      const result = await api.probeDom(profileId);
      setProbe(result);
      setScreenshotSrc(
        api.withTokenQuery(
          `/api/v1/diagnostics/screenshot?profileId=${encodeURIComponent(profileId)}&t=${Date.now()}`
        )
      );
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setLoadingProbe(false);
    }
  }

  async function handleSaveOverrides() {
    setSavingOverrides(true);
    setMessage(null);
    try {
      const parsed = JSON.parse(overridesText) as SelectorOverrides;
      const result = await api.saveSelectorOverrides(parsed, Boolean(probe), profileId);
      if (result.probe) {
        setProbe(result.probe);
      }
      setMessage({ kind: 'info', text: 'Selector overrides saved and applied.' });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSavingOverrides(false);
    }
  }

  async function handleResetOverrides() {
    setSavingOverrides(true);
    setMessage(null);
    try {
      await api.resetSelectorOverrides();
      setOverridesText('{}');
      setMessage({ kind: 'info', text: 'Selector overrides cleared back to defaults.' });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSavingOverrides(false);
    }
  }

  function handleExportOverrides() {
    try {
      const parsed = JSON.parse(overridesText);
      const formatted = JSON.stringify(parsed, null, 2);
      const blob = new Blob([formatted], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement('a');
      anchor.href = url;
      anchor.download = 'flow-selector-overrides.json';
      anchor.click();
      URL.revokeObjectURL(url);
      setMessage({ kind: 'info', text: 'Exported selector overrides JSON.' });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : 'Invalid JSON in editor.' });
    }
  }

  async function handleImportOverrides(file: File) {
    try {
      const text = await file.text();
      const parsed = JSON.parse(text);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('Expected a JSON object mapping selector keys to strategy arrays.');
      }
      setOverridesText(JSON.stringify(parsed, null, 2));
      setMessage({ kind: 'info', text: `Loaded ${file.name}. Click Save overrides to apply.` });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    }
  }

  return (
    <div className="inspector-grid">
      <section className="panel">
        <div className="panel-section">
          <div className="section-header">
            <div>
              <h2>Live Flow DOM probe</h2>
              <p className="meta-text">
                Verify which selectors match the open Google Flow tab and inspect visible controls.
              </p>
            </div>
            <button type="button" className="btn btn-primary" onClick={() => void runProbe()} disabled={loadingProbe}>
              <RefreshCw size={15} />
              {loadingProbe ? 'Probing...' : 'Probe active page'}
            </button>
          </div>

          {probe ? (
            <p className="meta-text">
              Page: {probe.title || 'Untitled'} · {probe.loggedIn ? 'signed in' : 'sign-in required'}
              {probe.challengeDetected ? ' · human verification visible' : ''}
            </p>
          ) : (
            <p className="meta-text">
              Launch the Flow browser profile first, then run a probe to check selector health.
            </p>
          )}
        </div>

        {probe && (
          <>
            <div style={{ overflowX: 'auto' }}>
              <table className="task-table">
                <thead>
                  <tr>
                    <th>Selector key</th>
                    <th>Match</th>
                    <th>Strategy</th>
                    <th>Sample text</th>
                  </tr>
                </thead>
                <tbody>
                  {probe.selectors.map((sel) => (
                    <tr key={sel.key}>
                      <td className="mono">{sel.key}</td>
                      <td>
                        <span className={`status-text ${sel.matched ? 'succeeded' : 'failed'}`}>
                          {sel.matched ? `${sel.matchCount} matched` : 'missing'}
                        </span>
                      </td>
                      <td className="meta-text mono">{sel.matchedStrategy ?? 'none'}</td>
                      <td className="meta-text">{sel.sampleText ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {probe.interactiveSummary.length > 0 && (
              <div className="panel-section">
                <h3 style={{ marginBottom: 10 }}>Detected interactive elements</h3>
                <div style={{ maxHeight: 260, overflowY: 'auto' }}>
                  <table className="task-table">
                    <thead>
                      <tr>
                        <th>Tag / role</th>
                        <th>Label / text</th>
                        <th>Placeholder / testId</th>
                      </tr>
                    </thead>
                    <tbody>
                      {probe.interactiveSummary.map((el, idx) => (
                        <tr key={`${el.tag}-${idx}`}>
                          <td className="mono">
                            {el.tag}
                            {el.role ? `[${el.role}]` : ''}
                          </td>
                          <td className="meta-text">{el.ariaLabel || el.text || ''}</td>
                          <td className="meta-text mono">{el.placeholder || el.testId || ''}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </div>
            )}
          </>
        )}
      </section>

      <div className="stage-wrap">
        <section className="panel">
          <div className="panel-section">
            <div className="section-header">
              <h2>Viewport snapshot</h2>
              <button
                type="button"
                className="btn"
                onClick={() =>
                  setScreenshotSrc(
                    api.withTokenQuery(
                      `/api/v1/diagnostics/screenshot?profileId=${encodeURIComponent(profileId)}&t=${Date.now()}`
                    )
                  )
                }
              >
                <Camera size={15} />
                Capture
              </button>
            </div>
            {screenshotSrc ? (
              <img src={screenshotSrc} alt="Google Flow browser viewport" className="screenshot-frame" />
            ) : (
              <p className="meta-text">Capture a PNG snapshot of the managed Flow browser window.</p>
            )}
          </div>
        </section>

        <section className="panel">
          <div className="panel-section">
            <div className="section-header">
              <div>
                <h2>Selector overrides JSON</h2>
                <p className="meta-text">
                  Hot-patch, export, or import selector chains without restarting or rebuilding the app.
                </p>
              </div>
            </div>

            <textarea
              className="code-editor"
              value={overridesText}
              onChange={(e) => setOverridesText(e.target.value)}
              spellCheck={false}
            />

            {message && (
              <p
                className="meta-text"
                style={{
                  marginTop: 10,
                  color: message.kind === 'error' ? 'var(--err)' : 'var(--ok)',
                }}
              >
                {message.text}
              </p>
            )}

            <div className="inline-actions" style={{ marginTop: 12 }}>
              <button
                type="button"
                className="btn btn-primary"
                disabled={savingOverrides}
                onClick={() => void handleSaveOverrides()}
              >
                <Save size={15} />
                {savingOverrides ? 'Saving...' : 'Save overrides'}
              </button>
              <button
                type="button"
                className="btn"
                disabled={savingOverrides}
                onClick={() => void handleResetOverrides()}
              >
                <RotateCcw size={15} />
                Reset defaults
              </button>
              <button type="button" className="btn" onClick={() => importInputRef.current?.click()}>
                <Upload size={15} />
                Import JSON
              </button>
              <button type="button" className="btn" onClick={handleExportOverrides}>
                <Download size={15} />
                Export JSON
              </button>
              <input
                ref={importInputRef}
                type="file"
                accept=".json,application/json"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleImportOverrides(file);
                  e.target.value = '';
                }}
              />
            </div>
          </div>
        </section>
      </div>
    </div>
  );
}
