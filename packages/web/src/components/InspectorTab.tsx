import { useEffect, useRef, useState } from 'react';
import type { DomProbeResult, SelectorOverrides } from '@flow-studio/protocol';
import { Camera, Download, RefreshCw, RotateCcw, Save, Upload } from 'lucide-react';
import type { FlowApiClient } from '../api.ts';
import { tr, type Locale } from '../i18n.ts';

interface InspectorTabProps {
  api: FlowApiClient;
  lang: Locale;
  profileId: string;
}

export function InspectorTab({ api, lang, profileId }: InspectorTabProps) {
  const [probe, setProbe] = useState<DomProbeResult | null>(null);
  const [onlyMissing, setOnlyMissing] = useState(false);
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
      setMessage({
        kind: 'info',
        text: lang === 'zh' ? '选择器覆盖规则已保存并生效。' : 'Selector overrides saved and applied.',
      });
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
      setMessage({
        kind: 'info',
        text: lang === 'zh' ? '已恢复默认选择器配置。' : 'Selector overrides cleared back to defaults.',
      });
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
      setMessage({
        kind: 'info',
        text: lang === 'zh' ? '已导出选择器规则 JSON 文件。' : 'Exported selector overrides JSON.',
      });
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
      setMessage({
        kind: 'info',
        text:
          lang === 'zh'
            ? `已载入 ${file.name}，点击保存覆盖规则使其生效。`
            : `Loaded ${file.name}. Click Save overrides to apply.`,
      });
    } catch (err) {
      setMessage({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    }
  }

  const matchedCount = probe ? probe.selectors.filter((s) => s.matched).length : 0;
  const totalCount = probe ? probe.selectors.length : 0;
  const ratioPct = totalCount > 0 ? Math.round((matchedCount / totalCount) * 100) : 0;
  const displayedSelectors = probe
    ? onlyMissing
      ? probe.selectors.filter((s) => !s.matched)
      : probe.selectors
    : [];

  return (
    <div className="inspector-grid">
      <section className="panel">
        <div className="panel-section">
          <div className="section-header">
            <div>
              <h2>{tr(lang, 'inspectorTitle')}</h2>
              <p className="meta-text" style={{ marginTop: 4 }}>
                {tr(lang, 'inspectorSubtitle')}
              </p>
            </div>
            <button type="button" className="btn btn-primary btn-sm" onClick={() => void runProbe()} disabled={loadingProbe}>
              <RefreshCw size={14} />
              {loadingProbe ? tr(lang, 'probing') : tr(lang, 'probePage')}
            </button>
          </div>

          {probe ? (
            <div>
              <div className="section-header" style={{ marginBottom: 4 }}>
                <p className="meta-text">
                  {probe.title || 'Untitled'} · {matchedCount} / {totalCount} {tr(lang, 'matchedSummary')}
                  {probe.challengeDetected ? ' · verification visible' : ''}
                </p>
                <div className="segmented segmented-2" role="tablist" style={{ width: 190 }}>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={!onlyMissing}
                    className={`segmented-item${!onlyMissing ? ' active' : ''}`}
                    onClick={() => setOnlyMissing(false)}
                  >
                    {tr(lang, 'allSelectors')}
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={onlyMissing}
                    className={`segmented-item${onlyMissing ? ' active' : ''}`}
                    onClick={() => setOnlyMissing(true)}
                  >
                    {tr(lang, 'missingOnly')}
                  </button>
                </div>
              </div>
              <div className="health-bar-track">
                <div className="health-bar-fill" style={{ width: `${ratioPct}%` }} />
              </div>
            </div>
          ) : (
            <p className="meta-text">
              {lang === 'zh'
                ? '请先启动并登录 Flow 浏览器，再点击探测当前页面。'
                : 'Launch the Flow browser profile first, then run a probe to check selector health.'}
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
                  {displayedSelectors.map((sel) => (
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
                <h3 style={{ marginBottom: 10 }}>
                  {lang === 'zh' ? '页面可见交互元素' : 'Detected interactive elements'}
                </h3>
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
              <h2>{tr(lang, 'viewportTitle')}</h2>
              <button
                type="button"
                className="btn btn-sm"
                onClick={() =>
                  setScreenshotSrc(
                    api.withTokenQuery(
                      `/api/v1/diagnostics/screenshot?profileId=${encodeURIComponent(profileId)}&t=${Date.now()}`
                    )
                  )
                }
              >
                <Camera size={14} />
                {tr(lang, 'captureBtn')}
              </button>
            </div>
            {screenshotSrc ? (
              <img src={screenshotSrc} alt="Google Flow browser viewport" className="screenshot-frame" />
            ) : (
              <p className="meta-text">
                {lang === 'zh'
                  ? '点击截取快照查看当前托管浏览器窗口画面。'
                  : 'Capture a PNG snapshot of the managed Flow browser window.'}
              </p>
            )}
          </div>
        </section>

        <section className="panel">
          <div className="panel-section">
            <div className="section-header">
              <div>
                <h2>{tr(lang, 'overridesTitle')}</h2>
                <p className="meta-text" style={{ marginTop: 4 }}>
                  {tr(lang, 'overridesSubtitle')}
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
                className="btn btn-primary btn-sm"
                disabled={savingOverrides}
                onClick={() => void handleSaveOverrides()}
              >
                <Save size={14} />
                {savingOverrides ? tr(lang, 'saving') : tr(lang, 'saveOverrides')}
              </button>
              <button
                type="button"
                className="btn btn-sm"
                disabled={savingOverrides}
                onClick={() => void handleResetOverrides()}
              >
                <RotateCcw size={14} />
                {tr(lang, 'resetDefaults')}
              </button>
              <button type="button" className="btn btn-sm" onClick={() => importInputRef.current?.click()}>
                <Upload size={14} />
                {tr(lang, 'importJson')}
              </button>
              <button type="button" className="btn btn-sm" onClick={handleExportOverrides}>
                <Download size={14} />
                {tr(lang, 'exportJson')}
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
