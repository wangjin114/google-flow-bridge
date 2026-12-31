import { useEffect, useState } from 'react';
import type { MediaAsset, WorkflowType } from '@flow-studio/protocol';
import { Copy, CopyPlus, Download, Film, FolderOpen, ImagePlus, Trash2 } from 'lucide-react';
import type { FlowApiClient } from '../api.ts';
import { getDesktopBridge } from '../desktop.ts';

interface LibraryTabProps {
  api: FlowApiClient;
  assets: MediaAsset[];
  hasMoreAssets: boolean;
  onLoadMoreAssets: () => void;
  onAssetDeleted: (assetId: string) => void;
  onUseAsStartFrame: (asset: MediaAsset) => void;
  onAddAsIngredient: (asset: MediaAsset) => void;
  onReusePrompt: (seed: { prompt: string; workflow?: WorkflowType }) => void;
}

type AssetFilter = 'all' | 'video' | 'image';

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function LibraryTab({
  api,
  assets,
  hasMoreAssets,
  onLoadMoreAssets,
  onAssetDeleted,
  onUseAsStartFrame,
  onAddAsIngredient,
  onReusePrompt,
}: LibraryTabProps) {
  const [filter, setFilter] = useState<AssetFilter>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<MediaAsset[] | null>(null);
  const [searching, setSearching] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [deletingId, setDeletingId] = useState<string | null>(null);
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

  async function copyPath(asset: MediaAsset) {
    await navigator.clipboard.writeText(asset.filePath);
    setCopiedId(asset.id);
    setTimeout(() => setCopiedId((prev) => (prev === asset.id ? null : prev)), 1800);
  }

  async function handleDelete(asset: MediaAsset) {
    if (!window.confirm(`Delete "${asset.prompt || asset.fileName}" from disk and library?`)) {
      return;
    }
    setDeletingId(asset.id);
    setFeedbackError(null);
    try {
      await api.deleteAsset(asset.id);
      onAssetDeleted(asset.id);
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
      <div className="section-header" style={{ flexWrap: 'wrap' }}>
        <div>
          <h2>Local asset library</h2>
          <p className="meta-text">
            Downloaded Google Flow videos and images saved locally with SHA-256 verification and metadata sidecars.
          </p>
        </div>

        <div className="inline-actions">
          <input
            type="search"
            className="search-input"
            aria-label="Search assets by prompt or filename"
            placeholder="Search prompt or file name..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
          />
          {desktop && (
            <button
              type="button"
              className="btn"
              onClick={() =>
                void desktop.openOutputsFolder().catch((err) => {
                  setFeedbackError(err instanceof Error ? err.message : String(err));
                })
              }
            >
              <FolderOpen size={14} />
              Open folder
            </button>
          )}
          <div className="segmented segmented-3" role="tablist" aria-label="Asset filter" style={{ width: 240 }}>
            {(['all', 'video', 'image'] as const).map((key) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={filter === key}
                className={`segmented-item${filter === key ? ' active' : ''}`}
                onClick={() => setFilter(key)}
              >
                {key === 'all' ? 'All' : key === 'video' ? 'Videos' : 'Images'}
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

      {searching && <p className="meta-text">Searching library...</p>}

      {visible.length === 0 ? (
        <section className="panel">
          <div className="panel-section">
            <p className="meta-text">
              {searchQuery.trim()
                ? `No local assets matched "${searchQuery.trim()}".`
                : `No downloaded ${filter === 'all' ? 'media assets' : `${filter}s`} found yet. Run a generation from Studio or MCP to populate this library.`}
            </p>
          </div>
        </section>
      ) : (
        <>
          <div className="library-grid">
            {visible.map((asset) => {
              const mediaUrl = api.withTokenQuery(asset.fileUrl);
              const heading = asset.prompt || asset.fileName;
              return (
                <article key={asset.id} className="asset-tile">
                  <div className="asset-preview">
                    {asset.kind === 'video' ? (
                      <video controls playsInline preload="metadata" src={mediaUrl} />
                    ) : (
                      <img src={mediaUrl} alt={heading} loading="lazy" />
                    )}
                  </div>
                  <div className="asset-body">
                    <div>
                      <h3 className="asset-prompt-title" title={heading}>
                        {heading}
                      </h3>
                      <p className="meta-text">
                        {asset.workflow ? `${asset.workflow.replace(/_/g, ' ')} · ` : ''}
                        {asset.kind} · {formatBytes(asset.bytes)} · {asset.capturedVia}
                      </p>
                      <p className="meta-text mono" style={{ marginTop: 4 }}>
                        {asset.fileName}
                      </p>
                    </div>
                    <div className="asset-actions">
                      {desktop && (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            setFeedbackError(null);
                            void desktop.revealAsset(asset.id).catch((err) => {
                              setFeedbackError(err instanceof Error ? err.message : String(err));
                            });
                          }}
                        >
                          <FolderOpen size={14} />
                          Show in Explorer
                        </button>
                      )}
                      <a className="btn" href={mediaUrl} download={asset.fileName}>
                        <Download size={14} />
                        Save
                      </a>
                      <button type="button" className="btn" onClick={() => void copyPath(asset)}>
                        <Copy size={14} />
                        {copiedId === asset.id ? 'Copied path' : 'Copy path'}
                      </button>
                      {asset.prompt && (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => onReusePrompt({ prompt: asset.prompt!, workflow: asset.workflow })}
                        >
                          <CopyPlus size={14} />
                          Reuse prompt
                        </button>
                      )}
                      {asset.kind === 'image' && (
                        <>
                          <button
                            type="button"
                            className="btn"
                            onClick={() => onUseAsStartFrame(asset)}
                          >
                            <Film size={14} />
                            Start frame
                          </button>
                          <button
                            type="button"
                            className="btn"
                            onClick={() => onAddAsIngredient(asset)}
                          >
                            <ImagePlus size={14} />
                            Ingredient
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        className="btn btn-danger"
                        disabled={deletingId === asset.id}
                        onClick={() => void handleDelete(asset)}
                      >
                        <Trash2 size={14} />
                        {deletingId === asset.id ? 'Deleting...' : 'Delete'}
                      </button>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>

          {!searchQuery.trim() && hasMoreAssets && (
            <div className="load-more-row">
              <button type="button" className="btn" onClick={onLoadMoreAssets}>
                Load more assets
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
