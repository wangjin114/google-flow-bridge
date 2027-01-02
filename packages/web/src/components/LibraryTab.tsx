import { useEffect, useState } from 'react';
import type { MediaAsset, WorkflowType } from '@flow-studio/protocol';
import {
  ChevronLeft,
  ChevronRight,
  Copy,
  CopyPlus,
  Download,
  Eye,
  Film,
  FolderOpen,
  ImagePlus,
  Maximize2,
  RotateCcw,
  Sparkles,
  Trash2,
  X,
} from 'lucide-react';
import type { FlowApiClient } from '../api.ts';
import { getDesktopBridge } from '../desktop.ts';
import { tr, type Locale } from '../i18n.ts';

interface LibraryTabProps {
  api: FlowApiClient;
  lang: Locale;
  assets: MediaAsset[];
  hasMoreAssets: boolean;
  onLoadMoreAssets: () => void;
  onAssetUpdated: (asset: MediaAsset) => void;
  onAssetDeleted: (assetId: string) => void;
  onUseAsStartFrame: (asset: MediaAsset) => void;
  onAddAsIngredient: (asset: MediaAsset) => void;
  onReusePrompt: (seed: { prompt: string; workflow?: WorkflowType }) => void;
  logoRemovalAvailable: boolean;
}

type AssetFilter = 'all' | 'video' | 'image';

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function LibraryTab({
  api,
  lang,
  assets,
  hasMoreAssets,
  onLoadMoreAssets,
  onAssetUpdated,
  onAssetDeleted,
  onUseAsStartFrame,
  onAddAsIngredient,
  onReusePrompt,
  logoRemovalAvailable,
}: LibraryTabProps) {
  const [filter, setFilter] = useState<AssetFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<MediaAsset[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
  const [logoBusyId, setLogoBusyId] = useState<string | null>(null);
  const [lightboxShowOriginal, setLightboxShowOriginal] = useState(false);
  const [lightboxAssetId, setLightboxAssetId] = useState<string | null>(null);
  const [feedbackError, setFeedbackError] = useState<string | null>(null);
  const desktop = getDesktopBridge();

  useEffect(() => {
    const trimmed = searchQuery.trim();
    if (!trimmed) {
      setSearchResults(null);
      setSearching(false);
      return;
    }
    let cancelled = false;
    setSearching(true);
    const timer = window.setTimeout(() => {
      api
        .listAssets({
          kind: filter === 'all' ? undefined : filter,
          q: trimmed,
          limit: 100,
        })
        .then((res) => {
          if (!cancelled) {
            setSearchResults(res.assets);
            setFeedbackError(null);
          }
        })
        .catch((err) => {
          if (!cancelled) {
            setFeedbackError(err instanceof Error ? err.message : String(err));
          }
        })
        .finally(() => {
          if (!cancelled) setSearching(false);
        });
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [api, filter, searchQuery]);

  const baseList = searchResults !== null ? searchResults : assets;
  const visible = baseList.filter((a) => (filter === 'all' ? true : a.kind === filter));
  const lightboxIndex = lightboxAssetId ? visible.findIndex((a) => a.id === lightboxAssetId) : -1;
  const lightboxAsset = lightboxIndex >= 0 ? visible[lightboxIndex] : null;

  useEffect(() => {
    setLightboxShowOriginal(false);
  }, [lightboxAssetId]);

  useEffect(() => {
    if (!lightboxAsset) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setLightboxAssetId(null);
      } else if (e.key === 'ArrowRight' && visible.length > 1) {
        setLightboxAssetId(visible[(lightboxIndex + 1) % visible.length].id);
      } else if (e.key === 'ArrowLeft' && visible.length > 1) {
        setLightboxAssetId(visible[(lightboxIndex - 1 + visible.length) % visible.length].id);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxAsset, lightboxIndex, visible]);

  async function copyPath(asset: MediaAsset) {
    await navigator.clipboard.writeText(asset.filePath);
    setCopiedId(asset.id);
    setTimeout(() => setCopiedId((prev) => (prev === asset.id ? null : prev)), 1800);
  }

  function applyLocalUpdate(updated: MediaAsset) {
    onAssetUpdated(updated);
    if (searchResults !== null) {
      setSearchResults((prev) => (prev ? prev.map((item) => (item.id === updated.id ? updated : item)) : null));
    }
  }

  async function handleRemoveLogo(asset: MediaAsset) {
    setLogoBusyId(asset.id);
    setFeedbackError(null);
    try {
      const res = await api.removeAssetLogo(asset.id);
      applyLocalUpdate(res.asset);
    } catch (err) {
      setFeedbackError(err instanceof Error ? err.message : String(err));
    } finally {
      setLogoBusyId(null);
    }
  }

  async function handleRestoreOriginal(asset: MediaAsset) {
    setLogoBusyId(asset.id);
    setFeedbackError(null);
    try {
      const res = await api.restoreAssetOriginal(asset.id);
      setLightboxShowOriginal(false);
      applyLocalUpdate(res.asset);
    } catch (err) {
      setFeedbackError(err instanceof Error ? err.message : String(err));
    } finally {
      setLogoBusyId(null);
    }
  }

  function logoLabel(asset: MediaAsset): string | null {
    if (asset.logoState === 'pending') return tr(lang, 'logoPending');
    if (asset.logoState === 'removed') return tr(lang, 'logoRemoved');
    if (asset.logoState === 'none') return tr(lang, 'logoNone');
    if (asset.logoState === 'failed') return tr(lang, 'logoFailed');
    return null;
  }

  async function handleDelete(asset: MediaAsset) {
    const msg =
      lang === 'zh'
        ? `确定从本地磁盘和素材库删除 "${asset.prompt || asset.fileName}" 吗？`
        : `Delete "${asset.prompt || asset.fileName}" from disk and library?`;
    if (!window.confirm(msg)) return;
    setDeletingId(asset.id);
    setFeedbackError(null);
    try {
      await api.deleteAsset(asset.id);
      onAssetDeleted(asset.id);
      if (lightboxAssetId === asset.id) {
        setLightboxAssetId(null);
      }
      if (searchResults !== null) {
        setSearchResults((prev) => (prev ? prev.filter((item) => item.id !== asset.id) : null));
      }
    } catch (err) {
      setFeedbackError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingId(null);
    }
  }

  return (
    <div className="stage-wrap">
      <div className="section-header" style={{ flexWrap: 'wrap', marginBottom: 4 }}>
        <div>
          <h2>{tr(lang, 'libraryTitle')}</h2>
          <p className="meta-text" style={{ marginTop: 4 }}>
            {tr(lang, 'librarySubtitle')}
          </p>
        </div>

        <div className="inline-actions">
          <input
            type="search"
            className="search-input"
            aria-label={tr(lang, 'searchPlaceholder')}
            placeholder={tr(lang, 'searchPlaceholder')}
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {desktop && (
            <button
              type="button"
              className="btn btn-sm"
              onClick={() =>
                void desktop.openOutputsFolder().catch((err) => {
                  setFeedbackError(err instanceof Error ? err.message : String(err));
                })
              }
            >
              <FolderOpen size={14} />
              {tr(lang, 'openFolder')}
            </button>
          )}
          <div className="segmented segmented-3" role="tablist" aria-label="Asset filter" style={{ width: 220 }}>
            {(
              [
                ['all', tr(lang, 'filterAll')],
                ['video', tr(lang, 'filterVideos')],
                ['image', tr(lang, 'filterImages')],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                className={`segmented-item${filter === key ? ' active' : ''}`}
                onClick={() => setFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
        </div>
      </div>

      {feedbackError && (
        <p className="meta-text" style={{ color: 'var(--err)' }}>
          {feedbackError}
        </p>
      )}

      {searching && <p className="meta-text">{tr(lang, 'searchingLibrary')}</p>}

      {visible.length === 0 ? (
        <section className="panel">
          <div className="panel-section">
            <p className="meta-text">
              {searchQuery.trim() ? tr(lang, 'noAssetsMatch') : tr(lang, 'noAssetsYet')}
            </p>
          </div>
        </section>
      ) : (
        <>
          <div className="library-grid">
            {visible.map((asset) => {
              const mediaUrl = api.withTokenQuery(asset.fileUrl, asset.sha256.slice(0, 8));
              const heading = asset.prompt || asset.fileName;
              const logoBadge = logoLabel(asset);
              return (
                <article key={asset.id} className="asset-tile">
                  <div
                    className="asset-preview"
                    role="button"
                    tabIndex={0}
                    onClick={() => setLightboxAssetId(asset.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' || e.key === ' ') {
                        e.preventDefault();
                        setLightboxAssetId(asset.id);
                      }
                    }}
                  >
                    {asset.kind === 'video' ? (
                      <video key={asset.sha256} muted playsInline preload="metadata" src={mediaUrl} />
                    ) : (
                      <img key={asset.sha256} src={mediaUrl} alt={heading} loading="lazy" />
                    )}
                  </div>
                  <div className="asset-body">
                    <div>
                      <h3 className="asset-prompt-title" title={heading}>
                        {heading}
                      </h3>
                      <p className="meta-text">
                        {asset.workflow ? `${asset.workflow.replace(/_/g, ' ')} · ` : ''}
                        {asset.kind} · {formatBytes(asset.bytes)}
                        {logoBadge ? ` · ${logoBadge}` : ''}
                      </p>
                    </div>
                    <div className="asset-footer">
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => setLightboxAssetId(asset.id)}
                      >
                        <Maximize2 size={13} />
                        {tr(lang, 'inspectMedia')}
                      </button>

                      <div className="inline-actions" style={{ gap: 4 }}>
                        {asset.kind === 'image' && (
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon"
                            title={tr(lang, 'useStartFrame')}
                            aria-label={tr(lang, 'useStartFrame')}
                            onClick={() => onUseAsStartFrame(asset)}
                          >
                            <Film size={15} />
                          </button>
                        )}
                        {desktop ? (
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon"
                            title={tr(lang, 'showInExplorer')}
                            aria-label={tr(lang, 'showInExplorer')}
                            onClick={() => {
                              setFeedbackError(null);
                              void desktop.revealAsset(asset.id).catch((err) => {
                                setFeedbackError(err instanceof Error ? err.message : String(err));
                              });
                            }}
                          >
                            <FolderOpen size={15} />
                          </button>
                        ) : (
                          <a
                            className="btn btn-ghost btn-icon"
                            href={mediaUrl}
                            download={asset.fileName}
                            title={tr(lang, 'download')}
                            aria-label={tr(lang, 'download')}
                          >
                            <Download size={15} />
                          </a>
                        )}
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          title={tr(lang, 'deleteBtn')}
                          aria-label={tr(lang, 'deleteBtn')}
                          disabled={deletingId === asset.id}
                          onClick={() => void handleDelete(asset)}
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {!searchQuery.trim() && hasMoreAssets && (
            <div className="load-more-row">
              <button type="button" className="btn btn-sm" onClick={onLoadMoreAssets}>
                {tr(lang, 'loadMoreAssets')}
              </button>
            </div>
          )}
        </>
      )}

      {lightboxAsset && (
        <div
          className="lightbox-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={lightboxAsset.prompt || lightboxAsset.fileName}
          onClick={(e) => {
            if (e.target === e.currentTarget) setLightboxAssetId(null);
          }}
        >
          <div className="lightbox-card">
            <div className="lightbox-media">
              {(() => {
                const useOrig = lightboxShowOriginal && Boolean(lightboxAsset.originalFileUrl);
                const src = api.withTokenQuery(
                  useOrig ? lightboxAsset.originalFileUrl! : lightboxAsset.fileUrl,
                  useOrig ? lightboxAsset.originalSha256?.slice(0, 8) : lightboxAsset.sha256.slice(0, 8)
                );
                const key = `${lightboxAsset.id}-${useOrig ? 'orig' : lightboxAsset.sha256.slice(0, 8)}`;
                return lightboxAsset.kind === 'video' ? (
                  <video key={key} controls autoPlay playsInline src={src} />
                ) : (
                  <img key={key} src={src} alt={lightboxAsset.prompt || lightboxAsset.fileName} />
                );
              })()}
            </div>

            <aside className="lightbox-sidebar">
              <div className="form-stack" style={{ gap: 14 }}>
                <div className="section-header" style={{ marginBottom: 0 }}>
                  <span className="meta-text">
                    {lightboxIndex + 1} / {visible.length}
                  </span>
                  <div className="inline-actions" style={{ gap: 4 }}>
                    {visible.length > 1 && (
                      <>
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          aria-label="Previous asset"
                          onClick={() =>
                            setLightboxAssetId(visible[(lightboxIndex - 1 + visible.length) % visible.length].id)
                          }
                        >
                          <ChevronLeft size={16} />
                        </button>
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          aria-label="Next asset"
                          onClick={() =>
                            setLightboxAssetId(visible[(lightboxIndex + 1) % visible.length].id)
                          }
                        >
                          <ChevronRight size={16} />
                        </button>
                      </>
                    )}
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon"
                      aria-label="Close"
                      onClick={() => setLightboxAssetId(null)}
                    >
                      <X size={16} />
                    </button>
                  </div>
                </div>

                <div>
                  <h3 style={{ lineHeight: 1.45, marginBottom: 8 }}>
                    {lightboxAsset.prompt || lightboxAsset.fileName}
                  </h3>
                  <p className="meta-text">
                    {lightboxAsset.workflow ? `${lightboxAsset.workflow.replace(/_/g, ' ')} · ` : ''}
                    {lightboxAsset.kind} · {formatBytes(lightboxAsset.bytes)} · {lightboxAsset.capturedVia}
                    {logoLabel(lightboxAsset) ? ` · ${logoLabel(lightboxAsset)}` : ''}
                  </p>
                  {lightboxAsset.logoNote && (
                    <p className="meta-text" style={{ color: lightboxAsset.logoState === 'failed' ? 'var(--warn)' : 'var(--muted)', marginTop: 6 }}>
                      {lightboxAsset.logoNote}
                    </p>
                  )}
                  {lightboxAsset.originalFilePath && (
                    <p className="meta-text" style={{ color: 'var(--ok)', marginTop: 4 }}>
                      {tr(lang, 'originalPreservedHint')}
                    </p>
                  )}
                </div>

                <div className="field" style={{ gap: 4 }}>
                  <span className="field-label">SHA-256</span>
                  <p className="meta-text mono">{lightboxAsset.sha256.slice(0, 24)}...</p>
                </div>

                <div className="field" style={{ gap: 4 }}>
                  <span className="field-label">{lang === 'zh' ? '本地路径' : 'Local file'}</span>
                  <p className="meta-text mono">{lightboxAsset.filePath}</p>
                </div>
              </div>

              <div className="lightbox-actions">
                {desktop && (
                  <button
                    type="button"
                    className="btn btn-primary btn-sm"
                    onClick={() => void desktop.revealAsset(lightboxAsset.id)}
                  >
                    <FolderOpen size={14} />
                    {tr(lang, 'showInExplorer')}
                  </button>
                )}
                <a
                  className="btn btn-sm"
                  href={api.withTokenQuery(lightboxAsset.fileUrl, lightboxAsset.sha256.slice(0, 8))}
                  download={lightboxAsset.fileName}
                >
                  <Download size={14} />
                  {tr(lang, 'download')}
                </a>
                {lightboxAsset.logoState !== 'removed' &&
                  lightboxAsset.logoState !== 'pending' &&
                  logoRemovalAvailable && (
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={logoBusyId === lightboxAsset.id}
                      onClick={() => void handleRemoveLogo(lightboxAsset)}
                    >
                      <Sparkles size={14} />
                      {tr(lang, 'removeLogoBtn')}
                    </button>
                  )}
                {lightboxAsset.logoState === 'removed' && lightboxAsset.originalFileUrl && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => setLightboxShowOriginal((v) => !v)}
                    >
                      <Eye size={14} />
                      {lightboxShowOriginal ? tr(lang, 'viewCleanedBtn') : tr(lang, 'viewOriginalBtn')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      disabled={logoBusyId === lightboxAsset.id}
                      onClick={() => void handleRestoreOriginal(lightboxAsset)}
                    >
                      <RotateCcw size={14} />
                      {tr(lang, 'restoreOriginalBtn')}
                    </button>
                  </>
                )}
                <button type="button" className="btn btn-sm" onClick={() => void copyPath(lightboxAsset)}>
                  <Copy size={14} />
                  {copiedId === lightboxAsset.id ? tr(lang, 'copiedPath') : tr(lang, 'copyPath')}
                </button>
                {lightboxAsset.prompt && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    onClick={() => {
                      setLightboxAssetId(null);
                      onReusePrompt({ prompt: lightboxAsset.prompt!, workflow: lightboxAsset.workflow });
                    }}
                  >
                    <CopyPlus size={14} />
                    {tr(lang, 'reusePrompt')}
                  </button>
                )}
                {lightboxAsset.kind === 'image' && (
                  <>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setLightboxAssetId(null);
                        onUseAsStartFrame(lightboxAsset);
                      }}
                    >
                      <Film size={14} />
                      {tr(lang, 'useStartFrame')}
                    </button>
                    <button
                      type="button"
                      className="btn btn-sm"
                      onClick={() => {
                        setLightboxAssetId(null);
                        onAddAsIngredient(lightboxAsset);
                      }}
                    >
                      <ImagePlus size={14} />
                      {tr(lang, 'useIngredient')}
                    </button>
                  </>
                )}
                <button
                  type="button"
                  className="btn btn-danger btn-sm"
                  disabled={deletingId === lightboxAsset.id}
                  onClick={() => void handleDelete(lightboxAsset)}
                >
                  <Trash2 size={14} />
                  {tr(lang, 'deleteBtn')}
                </button>
              </div>
            </aside>
          </div>
        </div>
      )}
    </div>
  );
}
