import { useCallback, useEffect, useMemo, useState } from 'react';
import type {
  MediaAsset,
  ProfileRecord,
  TaskRecord,
  WorkflowType,
} from '@flow-studio/protocol';
import { Clapperboard, ExternalLink, FolderOpen, Power, RefreshCw } from 'lucide-react';
import { FlowApiClient, persistToken, resolveInitialToken } from './api.ts';
import { getDesktopBridge } from './desktop.ts';
import { ConnectTab } from './components/ConnectTab.tsx';
import { InspectorTab } from './components/InspectorTab.tsx';
import { LibraryTab } from './components/LibraryTab.tsx';
import { StudioTab } from './components/StudioTab.tsx';

type ActiveView = 'studio' | 'library' | 'inspector' | 'connect';

interface FrameRef {
  filePath: string;
  fileName: string;
  previewUrl: string;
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
  const [selectedTaskId, setSelectedTaskId] = useState<string | null>(null);

  const [workflow, setWorkflow] = useState<WorkflowType>('text_to_video');
  const [startFrame, setStartFrame] = useState<FrameRef | null>(null);
  const [endFrame, setEndFrame] = useState<FrameRef | null>(null);
  const [ingredients, setIngredients] = useState<FrameRef[]>([]);

  const [daemonOnline, setDaemonOnline] = useState<boolean | null>(null);
  const [busyBrowser, setBusyBrowser] = useState(false);
  const [bannerError, setBannerError] = useState<string | null>(null);

  const activeProfile = profiles.find((p) => p.id === activeProfileId) ?? profiles[0] ?? null;
  const actionTask = tasks.find((t) => t.status === 'needs_user_action') ?? null;

  const refreshAll = useCallback(async () => {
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

    try {
      const [profilesRes, tasksRes, assetsRes] = await Promise.all([
        api.listProfiles(),
        api.listTasks({ limit: 40 }),
        api.listAssets({ limit: 60 }),
      ]);
      setAuthRequiredError(false);
      setBannerError(null);
      setProfiles(profilesRes.profiles);
      setTasks(tasksRes.tasks);
      setAssets(assetsRes.assets);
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
  }, [api, activeProfileId]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  useEffect(() => {
    if (!token || authRequiredError) return;
    const unsubscribe = api.subscribeEvents(() => {
      void refreshAll();
    });
    return unsubscribe;
  }, [api, token, authRequiredError, refreshAll]);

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
          <p>Local Flow daemon is not reachable on 127.0.0.1:9345. Start it with npm run daemon.</p>
          <button type="button" className="btn" onClick={() => void refreshAll()}>
            Retry
          </button>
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
                onTasksRefresh={refreshAll}
                startFrame={startFrame}
                endFrame={endFrame}
                ingredients={ingredients}
                onSetStartFrame={setStartFrame}
                onSetEndFrame={setEndFrame}
                onSetIngredients={setIngredients}
                workflow={workflow}
                onWorkflowChange={setWorkflow}
              />
            )}
            {activeView === 'library' && (
              <LibraryTab
                api={api}
                assets={assets}
                onUseAsStartFrame={handleUseAsStartFrame}
                onAddAsIngredient={handleAddAsIngredient}
              />
            )}
            {activeView === 'inspector' && (
              <InspectorTab api={api} profileId={activeProfileId} />
            )}
            {activeView === 'connect' && <ConnectTab api={api} />}
          </>
        )}
      </main>
    </div>
  );
}
