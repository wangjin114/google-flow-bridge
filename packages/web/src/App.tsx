import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AspectRatio,
  BrowserBrand,
  FlowModel,
  MediaAsset,
  ProfileRecord,
  SseEvent,
  TaskRecord,
  WorkflowType,
} from '@flow-studio/protocol';
import { Clapperboard, ExternalLink, FolderOpen, Plus, Power, RefreshCw, RotateCw, Trash2, Users, X } from 'lucide-react';
import { FlowApiClient, persistToken, resolveInitialToken } from './api.ts';
import { getDesktopBridge } from './desktop.ts';
import { ConnectTab } from './components/ConnectTab.tsx';
import { InspectorTab } from './components/InspectorTab.tsx';
import { LibraryTab } from './components/LibraryTab.tsx';
import { StudioTab, type ComposerSeed } from './components/StudioTab.tsx';

type ActiveView = 'studio' | 'library' | 'inspector' | 'connect';

interface FrameRef {
  filePath: string;
  fileName: string;
  previewUrl: string;
}

const TASKS_PAGE_SIZE = 40;
const ASSETS_PAGE_SIZE = 60;

function slugifyProfileId(label: string): string {
  return label
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

export default function App() {
  const [token, setToken] = useState<string>(() => resolveInitialToken());
  const [tokenDraft, setTokenDraft] = useState('');
  const [authRequiredError, setAuthRequiredError] = useState(false);

  const api = useMemo(() => new FlowApiClient(token), [token]);
  const desktop = useMemo(() => getDesktopBridge(), []);

  const [activeView, setActiveView] = useState<ActiveView>('studio');
  const [profiles, setProfiles] = useState<ProfileRecord[]>([]);
  const [activeProfileId, setActiveProfileId] = useState('default');
  const [tasks, setTasks] = useState<TaskRecord[]>([]);
  const [assets, setAssets] = useState<MediaAsset[]>([]);
  const [tasksLimit, setTasksLimit] = useState(TASKS_PAGE_SIZE);
  const [assetsLimit, setAssetsLimit] = useState(ASSETS_PAGE_SIZE);
  const [hasMoreTasks, setHasMoreTasks] = useState(false);
  const [hasMoreAssets, setHasMoreAssets] = useState(false);
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  const [workflow, setWorkflow] = useState<WorkflowType>('text_to_video');
  const [startFrame, setStartFrame] = useState<FrameRef | null>(null);
  const [endFrame, setEndFrame] = useState<FrameRef | null>(null);
  const [ingredients, setIngredients] = useState<FrameRef[]>([]);
  const [composerSeed, setComposerSeed] = useState<ComposerSeed | null>(null);

  const [daemonOnline, setDaemonOnline] = useState<boolean | null>(null);
  const [busyBrowser, setBusyBrowser] = useState(false);
  const [restartingService, setRestartingService] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const [showProfilesModal, setShowProfilesModal] = useState(false);
  const [newProfileLabel, setNewProfileLabel] = useState('');
  const [newProfileId, setNewProfileId] = useState('');
  const [newProfileIdTouched, setNewProfileIdTouched] = useState(false);
  const [newProfileBrand, setNewProfileBrand] = useState<BrowserBrand>('auto');
  const [newProfilePort, setNewProfilePort] = useState('');
  const [profileBusy, setProfileBusy] = useState(false);
  const [profileError, setProfileError] = useState<string | null>(null);

  const assetRefreshTimer = useRef<number | null>(null);

  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? profiles[0] ?? null;
  const actionTask = tasks.find((t) => t.status === 'needs_user_action') ?? null;

  const refreshAssets = useCallback(
    async (limitOverride?: number) => {
      if (!api.getToken()) return;
      const limit = limitOverride ?? assetsLimit;
      try {
        const assetsRes = await api.listAssets({ limit });
        setAssets(assetsRes.assets);
        setHasMoreAssets(assetsRes.assets.length >= limit);
      } catch {
        // Non-fatal background refresh
      }
    },
    [api, assetsLimit]
  );

  const refreshAll = useCallback(
    async (overrides?: { tasksLimit?: number; assetsLimit?: number }) => {
      try {
        await api.getHealth();
        setDaemonOnline(true);
      } catch {
        setDaemonOnline(false);
        return;
      }

      if (!api.getToken()) {
        setAuthRequiredError(true);
        return;
      }

      const nextTasksLimit = overrides?.tasksLimit ?? tasksLimit;
      const nextAssetsLimit = overrides?.assetsLimit ?? assetsLimit;

      try {
        const [profilesRes, tasksRes, assetsRes] = await Promise.all([
          api.listProfiles(),
          api.listTasks({ limit: nextTasksLimit }),
          api.listAssets({ limit: nextAssetsLimit }),
        ]);
        setAuthRequiredError(false);
        setBannerError(null);
        setProfiles(profilesRes.profiles);
        setTasks(tasksRes.tasks);
        setAssets(assetsRes.assets);
        setHasMoreTasks(tasksRes.tasks.length >= nextTasksLimit);
        setHasMoreAssets(assetsRes.assets.length >= nextAssetsLimit);
        if (profilesRes.profiles.length > 0 && !profilesRes.profiles.some((p) => p.id === activeProfileId)) {
          setActiveProfileId(profilesRes.profiles[0].id);
        }
      } catch (err) {
        const status = (err as { status?: number }).status;
        if (status === 401 || status === 403) {
          setAuthRequiredError(true);
        } else {
          setBannerError(err instanceof Error ? err.message : String(err));
        }
      }
    },
    [api, activeProfileId, tasksLimit, assetsLimit]
  );

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    if (!token || authRequiredError) return;
    const scheduleAssetRefresh = () => {
      if (assetRefreshTimer.current !== null) {
        window.clearTimeout(assetRefreshTimer.current);
      }
      assetRefreshTimer.current = window.setTimeout(() => {
        assetRefreshTimer.current = null;
        void refreshAssets();
      }, 250);
    };

    const handleEvent = (ev: SseEvent) => {
      if (ev.type === 'daemon.ready') {
        void refreshAll();
        return;
      }
      if (ev.type === 'profile.updated') {
        const updated = ev.data.profile as ProfileRecord | undefined;
        if (updated?.id) {
          setProfiles((prev) => {
            const exists = prev.some((p) => p.id === updated.id);
            return exists ? prev.map((p) => (p.id === updated.id ? updated : p)) : [...prev, updated];
          });
          return;
        }
      }
      if (ev.type === 'profile.deleted') {
        const deletedId = ev.data.profileId as string | undefined;
        if (deletedId) {
          setProfiles((prev) => prev.filter((p) => p.id !== deletedId));
          setActiveProfileId((prev) => (prev === deletedId ? 'default' : prev));
          return;
        }
      }
      if (
        ev.type === 'task.created' ||
        ev.type === 'task.updated' ||
        ev.type === 'task.needs_user_action' ||
        ev.type === 'task.completed' ||
        ev.type === 'task.failed' ||
        ev.type === 'task.canceled'
      ) {
        const updated = ev.data.task as TaskRecord | undefined;
        if (updated?.id) {
          setTasks((prev) => {
            const exists = prev.some((t) => t.id === updated.id);
            return exists ? prev.map((t) => (t.id === updated.id ? updated : t)) : [updated, ...prev];
          });
          if (ev.type === 'task.completed' || (updated.assets && updated.assets.length > 0)) {
            scheduleAssetRefresh();
          }
          return;
        }
      }
      if (ev.type === 'task.deleted') {
        const deletedTaskId = ev.data.taskId as string | undefined;
        if (deletedTaskId) {
          setTasks((prev) => prev.filter((t) => t.id !== deletedTaskId));
          setAssets((prev) => prev.filter((a) => a.taskId !== deletedTaskId));
          setSelectedTaskId((prev) => (prev === deletedTaskId ? null : prev));
          return;
        }
      }
      if (ev.type === 'asset.deleted') {
        const deletedAssetId = ev.data.assetId as string | undefined;
        if (deletedAssetId) {
          setAssets((prev) => prev.filter((a) => a.id !== deletedAssetId));
          setTasks((prev) =>
            prev.map((t) =>
              t.assets.some((a) => a.id === deletedAssetId)
                ? { ...t, assets: t.assets.filter((a) => a.id !== deletedAssetId) }
                : t
            )
          );
          return;
        }
      }
    };

    const unsubscribe = api.subscribeEvents(handleEvent);
    return () => {
      unsubscribe();
      if (assetRefreshTimer.current !== null) {
        window.clearTimeout(assetRefreshTimer.current);
        assetRefreshTimer.current = null;
      }
    };
  }, [api, token, authRequiredError, refreshAll, refreshAssets]);

  useEffect(() => {
    if (!desktop) return;
    return desktop.onFocusTask((taskId) => {
      setSelectedTaskId(taskId);
      setActiveView('studio');
      void refreshAll();
    });
  }, [desktop, refreshAll]);

  async function handleLaunchOrStop() {
    if (!activeProfile) return;
    setBusyBrowser(true);
    setBannerError(null);
    try {
      if (activeProfile.running) {
        await api.stopProfile(activeProfile.id);
      } else {
        await api.launchProfile(activeProfile.id, { browserBrand: activeProfile.browserBrand });
      }
      await refreshAll();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyBrowser(false);
    }
  }

  async function handleDesktopRestart() {
    if (!desktop) return;
    setRestartingService(true);
    setBannerError(null);
    try {
      await desktop.restartDaemon(false);
      await refreshAll();
    } catch (err) {
      setBannerError(err instanceof Error ? err.message : String(err));
    } finally {
      setRestartingService(false);
    }
  }

  function handleSaveToken(event: React.FormEvent) {
    event.preventDefault();
    const trimmed = tokenDraft.trim();
    if (!trimmed) return;
    persistToken(trimmed);
    setToken(trimmed);
    setAuthRequiredError(false);
  }

  function handleUseAsStartFrame(asset: MediaAsset) {
    setStartFrame({
      filePath: asset.filePath,
      fileName: asset.fileName,
      previewUrl: api.withTokenQuery(asset.fileUrl),
    });
    setWorkflow('frames_to_video');
    setActiveView('studio');
  }

  function handleAddAsIngredient(asset: MediaAsset) {
    setIngredients((prev) =>
      [
        ...prev,
        {
          filePath: asset.filePath,
          fileName: asset.fileName,
          previewUrl: api.withTokenQuery(asset.fileUrl),
        },
      ].slice(0, 4)
    );
    setWorkflow('ingredients_to_video');
    setActiveView('studio');
  }

  function handleReusePrompt(seed: {
    prompt: string;
    workflow?: WorkflowType;
    model?: FlowModel;
    aspectRatio?: AspectRatio;
    outputCount?: number;
    projectUrl?: string;
  }) {
    const targetWorkflow = seed.workflow ?? workflow;
    setWorkflow(targetWorkflow);
    setComposerSeed({
      seq: Date.now(),
      workflow: targetWorkflow,
      prompt: seed.prompt,
      model: seed.model ?? 'auto',
      aspectRatio: seed.aspectRatio ?? '16:9',
      outputCount: seed.outputCount ?? 1,
      projectUrl: seed.projectUrl ?? '',
    });
    setActiveView('studio');
  }

  async function handleCreateProfile(event: React.FormEvent) {
    event.preventDefault();
    const label = newProfileLabel.trim();
    const id = (newProfileId.trim() || slugifyProfileId(label)).trim();
    if (!label || !id) {
      setProfileError('Provide a profile label and valid ID.');
      return;
    }
    const parsedPort = newProfilePort.trim() ? Number(newProfilePort.trim()) : undefined;
    if (parsedPort !== undefined && (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535)) {
      setProfileError('CDP port must be an integer between 1024 and 65535.');
      return;
    }

    setProfileBusy(true);
    setProfileError(null);
    try {
      const { profile } = await api.createProfile({
        id,
        label,
        browserBrand: newProfileBrand,
        cdpPort: parsedPort,
      });
      setProfiles((prev) => [...prev, profile]);
      setActiveProfileId(profile.id);
      setNewProfileLabel('');
      setNewProfileId('');
      setNewProfileIdTouched(false);
      setNewProfileBrand('auto');
      setNewProfilePort('');
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : String(err));
    } finally {
      setProfileBusy(false);
    }
  }

  async function handleDeleteProfile(profile: ProfileRecord) {
    if (profile.id === 'default') return;
    if (!window.confirm(`Delete profile "${profile.label}" (${profile.id})? Downloaded media files stay on disk.`)) {
      return;
    }
    setProfileBusy(true);
    setProfileError(null);
    try {
      await api.deleteProfile(profile.id);
      setProfiles((prev) => prev.filter((p) => p.id !== profile.id));
      if (activeProfileId === profile.id) {
        setActiveProfileId('default');
      }
    } catch (err) {
      setProfileError(err instanceof Error ? err.message : String(err));
    } finally {
      setProfileBusy(false);
    }
  }

  async function handleLoadMoreTasks() {
    const next = tasksLimit + TASKS_PAGE_SIZE;
    setTasksLimit(next);
    await refreshAll({ tasksLimit: next });
  }

  async function handleLoadMoreAssets() {
    const next = assetsLimit + ASSETS_PAGE_SIZE;
    setAssetsLimit(next);
    await refreshAssets(next);
  }

  let statusClass = '';
  let statusText = 'Connecting to daemon...';
  if (daemonOnline === false) {
    statusClass = 'err';
    statusText = 'Daemon offline';
  } else if (activeProfile) {
    if (activeProfile.state === 'ready' && activeProfile.loggedIn) {
      statusClass = 'ready';
      statusText = `Flow ready (port ${activeProfile.cdpPort})`;
    } else if (activeProfile.state === 'needs_login' || activeProfile.state === 'needs_verification') {
      statusClass = 'warn';
      statusText = activeProfile.state === 'needs_login' ? 'Sign in required' : 'Verification required';
    } else if (activeProfile.running) {
      statusClass = 'warn';
      statusText = `Browser ${activeProfile.state}`;
    } else {
      statusText = 'Browser stopped';
    }
  }

  return (
    <div className="app-shell">
      <header className="topbar">
        <div className="topbar-left">
          <div className="brand-wordmark">
            <span className="brand-mark" aria-hidden="true">
              <Clapperboard size={15} />
            </span>
            <span>{desktop ? 'Flow Studio' : 'Flow Bridge'}</span>
          </div>

          <nav className="nav-tabs" aria-label="Workspace sections">
            {(
              [
                ['studio', 'Studio'],
                ['library', `Library (${assets.length})`],
                ['inspector', 'Inspector'],
                ['connect', 'Connect'],
              ] as const
            ).map(([key, label]) => (
              <button
                key={key}
                type="button"
                className={`nav-tab${activeView === key ? ' active' : ''}`}
                onClick={() => setActiveView(key)}
              >
                {label}
              </button>
            ))}
          </nav>
        </div>

        <div className="topbar-right">
          <span className={`session-status ${statusClass}`}>{statusText}</span>

          {profiles.length > 0 && (
            <div className="inline-actions" style={{ gap: 4 }}>
              <select
                className="select-compact"
                aria-label="Browser profile"
                value={activeProfileId}
                onChange={(e) => setActiveProfileId(e.target.value)}
              >
                {profiles.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.label}
                  </option>
                ))}
              </select>
              <button
                type="button"
                className="btn btn-ghost"
                disabled={daemonOnline === false || authRequiredError}
                onClick={() => {
                  setProfileError(null);
                  setShowProfilesModal(true);
                }}
                aria-label="Manage profiles"
                title="Manage Google Flow profiles"
              >
                <Users size={15} />
              </button>
            </div>
          )}

          <button
            type="button"
            className={activeProfile?.running ? 'btn' : 'btn btn-primary'}
            disabled={busyBrowser || daemonOnline === false || authRequiredError}
            onClick={() => void handleLaunchOrStop()}
          >
            <Power size={15} />
            {busyBrowser
              ? 'Working...'
              : activeProfile?.running
                ? 'Stop browser'
                : 'Launch Flow browser'}
          </button>

          {desktop && (
            <button
              type="button"
              className="btn btn-ghost"
              onClick={() => void desktop.openOutputsFolder()}
              aria-label="Open outputs folder"
              title="Open outputs folder"
            >
              <FolderOpen size={15} />
            </button>
          )}

          <button
            type="button"
            className="btn btn-ghost"
            onClick={() => void refreshAll()}
            aria-label="Refresh status"
          >
            <RefreshCw size={15} />
          </button>
        </div>
      </header>

      {daemonOnline === false && (
        <div className="alert-bar error">
          <p>
            {desktop
              ? 'Local Flow service is currently offline. Restart the bundled service or retry connecting.'
              : 'Local Flow daemon is not reachable on 127.0.0.1:9345. Start it with npm run daemon.'}
          </p>
          <div className="inline-actions">
            {desktop && (
              <button
                type="button"
                className="btn btn-primary"
                disabled={restartingService}
                onClick={() => void handleDesktopRestart()}
              >
                <RotateCw size={14} />
                {restartingService ? 'Restarting...' : 'Restart local service'}
              </button>
            )}
            <button type="button" className="btn" onClick={() => void refreshAll()}>
              Retry
            </button>
          </div>
        </div>
      )}

      {bannerError && (
        <div className="alert-bar error">
          <p>{bannerError}</p>
          <button type="button" className="btn" onClick={() => setBannerError(null)}>
            Dismiss
          </button>
        </div>
      )}

      {actionTask && (
        <div className="alert-bar">
          <p>
            Task {actionTask.id} paused: {actionTask.actionRequired?.message || 'Complete sign-in or verification in the visible Google Flow browser window.'}
          </p>
          <div className="inline-actions">
            <button
              type="button"
              className="btn btn-primary"
              onClick={async () => {
                await api.resumeTask(actionTask.id);
                await refreshAll();
              }}
            >
              Resume after verification
            </button>
            <button
              type="button"
              className="btn"
              onClick={() => {
                setSelectedTaskId(actionTask.id);
                setActiveView('studio');
              }}
            >
              <ExternalLink size={14} />
              Inspect task
            </button>
          </div>
        </div>
      )}

      <main className="main-content">
        {authRequiredError ? (
          <section className="token-gate">
            <h1 style={{ marginBottom: 8 }}>Connect to Flow daemon</h1>
            <p className="meta-text" style={{ marginBottom: 18 }}>
              Open Studio directly from http://127.0.0.1:9345 for automatic sign-in, or paste the local token from ~/.google-flow-bridge/daemon.token below.
            </p>
            <form className="form-stack" onSubmit={handleSaveToken}>
              <label className="field">
                <span className="field-label">Daemon bearer token</span>
                <input
                  type="password"
                  className="input"
                  value={tokenDraft}
                  onChange={(e) => setTokenDraft(e.target.value)}
                  placeholder="64-character hex token"
                  required
                />
              </label>
              <button type="submit" className="btn btn-primary">
                Connect Studio
              </button>
            </form>
          </section>
        ) : (
          <>
            {activeView === 'studio' && (
              <StudioTab
                api={api}
                profileId={activeProfileId}
                tasks={tasks}
                selectedTaskId={selectedTaskId}
                onSelectTask={setSelectedTaskId}
                onTaskCreated={(task) => setTasks((prev) => [task, ...prev.filter((t) => t.id !== task.id)])}
                onTaskDeleted={(taskId) => {
                  setTasks((prev) => prev.filter((t) => t.id !== taskId));
                  setAssets((prev) => prev.filter((a) => a.taskId !== taskId));
                  setSelectedTaskId((prev) => (prev === taskId ? null : prev));
                }}
                onTasksRefresh={() => refreshAll()}
                hasMoreTasks={hasMoreTasks}
                onLoadMoreTasks={() => void handleLoadMoreTasks()}
                startFrame={startFrame}
                endFrame={endFrame}
                ingredients={ingredients}
                onSetStartFrame={setStartFrame}
                onSetEndFrame={setEndFrame}
                onSetIngredients={setIngredients}
                workflow={workflow}
                onWorkflowChange={setWorkflow}
                onUseAsStartFrame={handleUseAsStartFrame}
                onAddAsIngredient={handleAddAsIngredient}
                composerSeed={composerSeed}
              />
            )}
            {activeView === 'library' && (
              <LibraryTab
                api={api}
                assets={assets}
                hasMoreAssets={hasMoreAssets}
                onLoadMoreAssets={() => void handleLoadMoreAssets()}
                onAssetDeleted={(assetId) => {
                  setAssets((prev) => prev.filter((a) => a.id !== assetId));
                  setTasks((prev) =>
                    prev.map((t) =>
                      t.assets.some((a) => a.id === assetId)
                        ? { ...t, assets: t.assets.filter((a) => a.id !== assetId) }
                        : t
                    )
                  );
                }}
                onUseAsStartFrame={handleUseAsStartFrame}
                onAddAsIngredient={handleAddAsIngredient}
                onReusePrompt={handleReusePrompt}
              />
            )}
            {activeView === 'inspector' && (
              <InspectorTab api={api} profileId={activeProfileId} />
            )}
            {activeView === 'connect' && <ConnectTab api={api} />}
          </>
        )}
      </main>

      {showProfilesModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label="Manage Google Flow profiles"
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowProfilesModal(false);
          }}
        >
          <div className="modal-card">
            <div className="panel-section">
              <div className="section-header" style={{ marginBottom: 4 }}>
                <h2>Isolated browser profiles</h2>
                <button
                  type="button"
                  className="btn btn-ghost"
                  aria-label="Close profiles dialog"
                  onClick={() => setShowProfilesModal(false)}
                >
                  <X size={16} />
                </button>
              </div>
              <p className="meta-text">
                Each profile keeps its own Google account login, browser data folder, and CDP port so multiple accounts can run independently.
              </p>
            </div>

            <div className="panel-section">
              <div className="form-stack" style={{ gap: 10 }}>
                {profiles.map((profile) => (
                  <div key={profile.id} className="profile-row">
                    <div style={{ minWidth: 0 }}>
                      <h3>{profile.label}</h3>
                      <p className="meta-text mono">
                        id: {profile.id} · port {profile.cdpPort} · {profile.browserBrand} · {profile.state}
                      </p>
                    </div>
                    <div className="inline-actions">
                      {activeProfileId !== profile.id && (
                        <button
                          type="button"
                          className="btn"
                          onClick={() => {
                            setActiveProfileId(profile.id);
                            setShowProfilesModal(false);
                          }}
                        >
                          Switch
                        </button>
                      )}
                      {profile.id !== 'default' && (
                        <button
                          type="button"
                          className="btn btn-danger"
                          disabled={profileBusy || profile.running}
                          onClick={() => void handleDeleteProfile(profile)}
                          title={profile.running ? 'Stop browser before deleting' : 'Delete profile'}
                        >
                          <Trash2 size={14} />
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="panel-section">
              <h3 style={{ marginBottom: 12 }}>Create new profile</h3>
              <form className="form-stack" onSubmit={(e) => void handleCreateProfile(e)}>
                <div className="row-2">
                  <label className="field">
                    <span className="field-label">Display label</span>
                    <input
                      type="text"
                      className="input"
                      value={newProfileLabel}
                      onChange={(e) => {
                        const value = e.target.value;
                        setNewProfileLabel(value);
                        if (!newProfileIdTouched) {
                          setNewProfileId(slugifyProfileId(value));
                        }
                      }}
                      placeholder="Work account"
                      required
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">Profile ID</span>
                    <input
                      type="text"
                      className="input mono"
                      value={newProfileId}
                      onChange={(e) => {
                        setNewProfileIdTouched(true);
                        setNewProfileId(e.target.value);
                      }}
                      placeholder="work-account"
                      pattern="[a-zA-Z0-9_-]+"
                      required
                    />
                  </label>
                </div>

                <div className="row-2">
                  <label className="field">
                    <span className="field-label">Browser</span>
                    <select
                      className="select"
                      value={newProfileBrand}
                      onChange={(e) => setNewProfileBrand(e.target.value as BrowserBrand)}
                    >
                      <option value="auto">Auto (Edge or Chrome)</option>
                      <option value="edge">Microsoft Edge</option>
                      <option value="chrome">Google Chrome</option>
                    </select>
                  </label>
                  <label className="field">
                    <span className="field-label">CDP port (optional)</span>
                    <input
                      type="number"
                      className="input"
                      min={1024}
                      max={65535}
                      value={newProfilePort}
                      onChange={(e) => setNewProfilePort(e.target.value)}
                      placeholder="Auto assign from 9346"
                    />
                  </label>
                </div>

                {profileError && (
                  <p className="meta-text" style={{ color: 'var(--err)' }}>
                    {profileError}
                  </p>
                )}

                <div className="inline-actions">
                  <button type="submit" className="btn btn-primary" disabled={profileBusy}>
                    <Plus size={15} />
                    {profileBusy ? 'Creating...' : 'Create profile'}
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
