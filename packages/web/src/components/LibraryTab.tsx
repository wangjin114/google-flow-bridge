import { useState } from 'react';
import type { MediaAsset } from '@flow-studio/protocol';
import { Copy, Download, Film, FolderOpen, ImagePlus } from 'lucide-react';
import type { FlowApiClient } from '../api.ts';
import { getDesktopBridge } from '../desktop.ts';

interface LibraryTabProps {
  api: FlowApiClient;
  assets: MediaAsset[];
  onUseAsStartFrame: (asset: MediaAsset) => void;
  onAddAsIngredient: (asset: MediaAsset) => void;
}

type AssetFilter = 'all' | 'video' | 'image';

function formatBytes(bytes: number): string {
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

export function LibraryTab({
  api,
  assets,
  onUseAsStartFrame,
  onAddAsIngredient,
}: LibraryTabProps) {
  const [filter, setFilter] = useState<AssetFilter>('all');
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [revealError, setRevealError] = useState<string | null>(null);
  const desktop = getDesktopBridge();

  const visible = assets.filter((a) => (filter === 'all' ? true : a.kind === filter));

  async function copyPath(asset: MediaAsset) {
    await navigator.clipboard.writeText(asset.filePath);
    setCopiedId(asset.id);
    setTimeout(() => setCopiedId((prev) => (prev === asset.id ? null : prev)), 1800);
  }

  return (
    <div className="stage-wrap">
      <div className="section-header">
        <div>
          <h2>Local asset library</h2>
          <p className="meta-text">
            Downloaded Google Flow videos and images saved locally with SHA-256 verification and metadata sidecars.
          </p>
        </div>

        <div className="inline-actions">
          {desktop && (
            <button
              type="button"
              className="btn"
              onClick={() =>
                void desktop.openOutputsFolder().catch((err) => {
                  setRevealError(err instanceof Error ? err.message : String(err));
                })
              }
            >
              <FolderOpen size={14} />
              Open folder
            </button>
          )}
          <div className="segmented segmented-3" role="tablist" aria-label="Asset filter" style={{ width: 280 }}>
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

      {revealError && (
        <p className="meta-text" style={{ color: 'var(--err)' }}>
          {revealError}
        </p>
      )}

      {visible.length === 0 ? (
        <section className="panel">
          <div className="panel-section">
            <p className="meta-text">
              No downloaded {filter === 'all' ? 'media assets' : `${filter}s`} found yet. Run a generation from Studio or MCP to populate this library.
            </p>
          </div>
        </section>
      ) : (
        <div className="library-grid">
          {visible.map((asset) => {
            const mediaUrl = api.withTokenQuery(asset.fileUrl);
            return (
              <article key={asset.id} className="asset-tile">
                <div className="asset-preview">
                  {asset.kind === 'video' ? (
                    <video controls playsInline preload="metadata" src={mediaUrl} />
                  ) : (
                    <img src={mediaUrl} alt={asset.fileName} loading="lazy" />
                  )}
                </div>
                <div className="asset-body">
                  <div>
                    <h3 style={{ marginBottom: 4 }}>{asset.fileName}</h3>
                    <p className="meta-text">
                      {asset.kind} · {formatBytes(asset.bytes)} · {asset.capturedVia}
                    </p>
                    <p className="meta-text mono" style={{ marginTop: 4 }}>
                      {asset.filePath}
                    </p>
                  </div>
                  <div className="asset-actions">
                    {desktop && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() => {
                          setRevealError(null);
                          void desktop.revealAsset(asset.id).catch((err) => {
                            setRevealError(err instanceof Error ? err.message : String(err));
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
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      )}
    </div>
  );
}
