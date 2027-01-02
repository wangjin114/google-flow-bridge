import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type {
  AspectRatio,
  BrowserBrand,
  DaemonSettingsResponse,
  FlowModel,
  MediaAsset,
  ProfileRecord,
  SseEvent,
  TaskRecord,
  WorkflowType,
} from '@flow-studio/protocol';
import { ExternalLink, FolderOpen, Plus, Power, RefreshCw, RotateCw, Trash2, Users, X } from 'lucide-react';
import { FlowApiClient, persistToken, resolveInitialToken } from './api.ts';
import { getDesktopBridge } from './desktop.ts';
import { persistLocale, resolveInitialLocale, tr, type Locale } from './i18n.ts';
import { ConnectTab } from './components/ConnectTab.tsx';
import { InspectorTab } from './components/InspectorTab.tsx';
import { LibraryTab } from './components/LibraryTab.tsx';
import { StudioTab, type ComposerSeed } from './components/StudioTab.tsx';

type ActiveView = 'studio' | 'library' | 'inspector' | 'connect';

interface FrameRef {
  assetId?: string;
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

function BrandMark() {
  return (
    <svg className="brand-logo" viewBox="0 0 32 32" aria-hidden="true">
      <rect width="32" height="32" rx="8" fill="#161b23" stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
      <circle cx="16" cy="16" r="9.5" fill="none" stroke="#e5ad48" strokeWidth="2.2" />
      <polygon points="13.5,11.5 21.2,16 13.5,20.5" fill="#f2f5fa" />
    </svg>
  );
}

export default function App() {
  const [lang, setLang] = useState<Locale>(() => resolveInitialLocale());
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
  const [daemonSettings, setDaemonSettings] = useState<DaemonSettingsResponse | null>(null);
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

  function toggleLocale() {
    const next: Locale = lang === 'en' ? 'zh' : 'en';
    setLang(next);
    persistLocale(next);
  }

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
        const [profilesRes, tasksRes, assetsRes, settingsRes] = await Promise.all([
          api.listProfiles(),
          api.listTasks({ limit: nextTasksLimit }),
          api.listAssets({ limit: nextAssetsLimit }),
          api.getSettings().catch(() => null),
        ]);
        setAuthRequiredError(false);
        setBannerError(null);
        setProfiles(profilesRes.profiles);
        setTasks(tasksRes.tasks);
        setAssets(assetsRes.assets);
        if (settingsRes) setDaemonSettings(settingsRes);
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

  const applyAssetUpdate = useCallback(
    (updated: MediaAsset) => {
      const nextPreviewUrl = api.withTokenQuery(updated.fileUrl, updated.sha256.slice(0, 8));
      const syncRef = (ref: FrameRef | null): FrameRef | null =>
        ref && (ref.assetId === updated.id || ref.filePath === updated.originalFilePath)
          ? { ...ref, assetId: updated.id, filePath: updated.filePath, fileName: updated.fileName, previewUrl: nextPreviewUrl }
          : ref;
      setStartFrame((prev) => syncRef(prev));
      setEndFrame((prev) => syncRef(prev));
      setIngredients((prev) => prev.map((item) => syncRef(item) ?? item));
      setAssets((prev) =>
        prev.some((a) => a.id === updated.id) ? prev.map((a) => (a.id === updated.id ? updated : a)) : [updated, ...prev]
      );
      setTasks((prev) =>
        prev.map((t) =>
          t.id === updated.taskId || t.assets.some((a) => a.id === updated.id)
            ? {
                ...t,
                assets: t.assets.some((a) => a.id === updated.id)
                  ? t.assets.map((a) => (a.id === updated.id ? updated : a))
                  : t.assets,
              }
            : t
        )
      );
    },
    [api]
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
      if (ev.type === 'asset.updated') {
        const updated = ev.data.asset as MediaAsset | undefined;
        if (updated?.id) {
          applyAssetUpdate(updated);
          return;
        }
      }
      if (ev.type === 'settings.updated') {
        const nextSettings = ev.data as unknown as DaemonSettingsResponse | undefined;
        if (nextSettings?.settings && nextSettings?.capabilities) {
          setDaemonSettings(nextSettings);
          return;
        }
      }
      if (ev.type === 'asset.deleted') {
        const deletedAssetId = ev.data.assetId as string | undefined;
        if (deletedAssetId) {
          setAssets((prev) => prev.filter((a) => a.id !== deletedAssetId));
          setStartFrame((prev) => (prev?.assetId === deletedAssetId ? null : prev));
          setEndFrame((prev) => (prev?.assetId === deletedAssetId ? null : prev));
          setIngredients((prev) => prev.filter((item) => item.assetId !== deletedAssetId));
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
  }, [api, token, authRequiredError, refreshAll, refreshAssets, applyAssetUpdate]);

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
      assetId: asset.id,
      filePath: asset.filePath,
      fileName: asset.fileName,
      previewUrl: api.withTokenQuery(asset.fileUrl, asset.sha256.slice(0, 8)),
    });
    setWorkflow('frames_to_video');
    setActiveView('studio');
  }

  function handleAddAsIngredient(asset: MediaAsset) {
    setIngredients((prev) =>
      [
        ...prev,
        {
          assetId: asset.id,
          filePath: asset.filePath,
          fileName: asset.fileName,
          previewUrl: api.withTokenQuery(asset.fileUrl, asset.sha256.slice(0, 8)),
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
      setProfileError(lang === 'zh' ? '请填写显示名称与合法配置标识。' : 'Provide a profile label and valid ID.');
      return;
    }
    const parsedPort = newProfilePort.trim() ? Number(newProfilePort.trim()) : undefined;
    if (parsedPort !== undefined && (!Number.isInteger(parsedPort) || parsedPort < 1024 || parsedPort > 65535)) {
      setProfileError(lang === 'zh' ? 'CDP 端口必须为 1024 到 65535 之间的整数。' : 'CDP port must be an integer between 1024 and 65535.');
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
    const msg =
      lang === 'zh'
        ? `确定删除配置 "${profile.label}" (${profile.id}) 吗？已下载到本地的媒体文件会保留。`
        : `Delete profile "${profile.label}" (${profile.id})? Downloaded media files stay on disk.`;
    if (!window.confirm(msg)) return;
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
  let statusState = 'connecting';
  let statusText = tr(lang, 'statusConnecting');
  if (daemonOnline === false) {
    statusClass = 'err';
    statusState = 'offline';
    statusText = tr(lang, 'statusOffline');
  } else if (activeProfile) {
    if (activeProfile.state === 'ready' && activeProfile.loggedIn) {
      statusClass = 'ready';
      statusState = 'ready';
      statusText = `${tr(lang, 'statusReady')} · ${activeProfile.cdpPort}`;
    } else if (activeProfile.state === 'needs_login') {
      statusClass = 'warn';
      statusState = 'needs_login';
      statusText = tr(lang, 'statusNeedsLogin');
    } else if (activeProfile.state === 'needs_verification') {
      statusClass = 'warn';
      statusState = 'needs_verification';
      statusText = tr(lang, 'statusNeedsVerify');
    } else if (activeProfile.running) {
      statusClass = 'warn';
      statusState = activeProfile.state;
      statusText = activeProfile.state;
    } else {
      statusState = 'stopped';
      statusText = tr(lang, 'statusStopped');
    }
  }

  return (
    <div className="app-shell">
      <header className={desktop ? 'topbar is-desktop' : 'topbar'}>
        <div className="topbar-left">
          <div className="brand-wordmark">
            <BrandMark />
            <span>{desktop ? 'Flow Studio' : 'Flow Bridge'}</span>
          </div>

          <nav className="nav-tabs" aria-label="Workspace sections">
            {(
              [
                ['studio', tr(lang, 'navStudio'), null],
                ['library', tr(lang, 'navLibrary'), assets.length],
                ['inspector', tr(lang, 'navInspector'), null],
                ['connect', tr(lang, 'navConnect'), null],
              ] as const
            ).map(([key, label, count]) => (
              <button
                key={key}
                type="button"
                className={`nav-tab${activeView === key ? ' active' : ''}`}
                onClick={() => setActiveView(key)}
              >
                <span>{label}</span>
                {count !== null && count > 0 && <span className="nav-count">{count}</span>}
              </button>
            ))}
          </nav>
        </div>

        <div className="topbar-right">
          <span className={`session-status ${statusClass}`} data-status={statusState}>
            <span className="status-dot" aria-hidden="true" />
            <span>{statusText}</span>
          </span>

          {profiles.length > 0 && (
            <div className="inline-actions" style={{ gap: 4 }}>
              <select
                className="select-compact"
                aria-label={tr(lang, 'manageProfiles')}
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
                className="btn btn-ghost btn-icon"
                data-desktop-action="profiles"
                disabled={daemonOnline === false || authRequiredError}
                onClick={() => {
                  setProfileError(null);
                  setShowProfilesModal(true);
                }}
                aria-label={tr(lang, 'manageProfiles')}
                title={tr(lang, 'manageProfiles')}
              >
                <Users size={15} />
              </button>
            </div>
          )}

          <button
            type="button"
            className={activeProfile?.running ? 'btn btn-sm' : 'btn btn-accent-outline btn-sm'}
            disabled={busyBrowser || daemonOnline === false || authRequiredError}
            onClick={() => void handleLaunchOrStop()}
          >
            <Power size={14} />
            {busyBrowser
              ? tr(lang, 'working')
              : activeProfile?.running
                ? tr(lang, 'stopBrowser')
                : tr(lang, 'launchBrowser')}
          </button>

          {desktop && (
            <button
              type="button"
              className="btn btn-ghost btn-icon"
              data-desktop-action="outputs"
              onClick={() => void desktop.openOutputsFolder()}
              aria-label={tr(lang, 'openOutputs')}
              title={tr(lang, 'openOutputs')}
            >
              <FolderOpen size={15} />
            </button>
          )}

          <button
            type="button"
            className="btn btn-ghost btn-sm"
            style={{ padding: '0 8px', minWidth: 34 }}
            onClick={toggleLocale}
            title={lang === 'en' ? '切换到中文' : 'Switch to English'}
          >
            {lang === 'en' ? '中' : 'EN'}
          </button>

          <button
            type="button"
            className="btn btn-ghost btn-icon"
            onClick={() => void refreshAll()}
            aria-label={tr(lang, 'refresh')}
            title={tr(lang, 'refresh')}
          >
            <RefreshCw size={14} />
          </button>
        </div>
      </header>

      {daemonOnline === false && (
        <div className="alert-bar error">
          <p>{desktop ? tr(lang, 'offlineDesktopMsg') : tr(lang, 'offlineWebMsg')}</p>
          <div className="inline-actions">
            {desktop && (
              <button
                type="button"
                className="btn btn-primary btn-sm"
                disabled={restartingService}
                onClick={() => void handleDesktopRestart()}
              >
                <RotateCw size={14} />
                {restartingService ? tr(lang, 'restarting') : tr(lang, 'restartService')}
              </button>
            )}
            <button type="button" className="btn btn-sm" onClick={() => void refreshAll()}>
              {tr(lang, 'retry')}
            </button>
          </div>
        </div>
      )}

      {bannerError && (
        <div className="alert-bar error">
          <p>{bannerError}</p>
          <button type="button" className="btn btn-sm" onClick={() => setBannerError(null)}>
            {tr(lang, 'dismiss')}
          </button>
        </div>
      )}

      {actionTask && (
        <div className="alert-bar">
          <p>
            {actionTask.actionRequired?.message ||
              (lang === 'zh'
                ? '请在可见的 Google Flow 浏览器窗口完成登录或人机验证，完成后点击继续。'
                : 'Complete sign-in or verification in the visible Google Flow browser window.')}
          </p>
          <div className="inline-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={async () => {
                await api.resumeTask(actionTask.id);
                await refreshAll();
              }}
            >
              {tr(lang, 'resumeAfterVerify')}
            </button>
            <button
              type="button"
              className="btn btn-sm"
              onClick={() => {
                setSelectedTaskId(actionTask.id);
                setActiveView('studio');
              }}
            >
              <ExternalLink size={14} />
              {tr(lang, 'inspectTask')}
            </button>
          </div>
        </div>
      )}

      <main className="main-content">
        {authRequiredError ? (
          <section className="token-gate">
            <h1 style={{ marginBottom: 8 }}>{tr(lang, 'connectTitle')}</h1>
            <p className="meta-text" style={{ marginBottom: 18 }}>
              {tr(lang, 'connectHint')}
            </p>
            <form className="form-stack" onSubmit={handleSaveToken}>
              <label className="field">
                <span className="field-label">{tr(lang, 'bearerToken')}</span>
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
                {tr(lang, 'connectBtn')}
              </button>
            </form>
          </section>
        ) : (
          <>
            {activeView === 'studio' && (
              <StudioTab
                api={api}
                lang={lang}
                profileId={activeProfileId}
                browserRunning={Boolean(activeProfile?.running)}
                busyBrowser={busyBrowser}
                onLaunchBrowser={() => void handleLaunchOrStop()}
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
                logoRemovalAvailable={Boolean(daemonSettings?.capabilities.logoRemovalAvailable)}
                onAssetUpdated={applyAssetUpdate}
              />
            )}
            {activeView === 'library' && (
              <div className="page-container">
                <LibraryTab
                  api={api}
                  lang={lang}
                  assets={assets}
                  hasMoreAssets={hasMoreAssets}
                  onLoadMoreAssets={() => void handleLoadMoreAssets()}
                  onAssetUpdated={applyAssetUpdate}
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
                  logoRemovalAvailable={Boolean(daemonSettings?.capabilities.logoRemovalAvailable)}
                />
              </div>
            )}
            {activeView === 'inspector' && (
              <div className="page-container">
                <InspectorTab api={api} lang={lang} profileId={activeProfileId} />
              </div>
            )}
            {activeView === 'connect' && (
              <div className="page-container">
                <ConnectTab
                  api={api}
                  lang={lang}
                  daemonSettings={daemonSettings}
                  onSettingsChange={setDaemonSettings}
                />
              </div>
            )}
          </>
        )}
      </main>

      {showProfilesModal && (
        <div
          className="modal-backdrop"
          role="dialog"
          aria-modal="true"
          aria-label={tr(lang, 'profilesTitle')}
          onClick={(e) => {
            if (e.target === e.currentTarget) setShowProfilesModal(false);
          }}
        >
          <div className="modal-card">
            <div className="panel-section">
              <div className="section-header" style={{ marginBottom: 4 }}>
                <h2>{tr(lang, 'profilesTitle')}</h2>
                <button
                  type="button"
                  className="btn btn-ghost btn-icon"
                  aria-label="Close"
                  onClick={() => setShowProfilesModal(false)}
                >
                  <X size={16} />
                </button>
              </div>
              <p className="meta-text">{tr(lang, 'profilesSubtitle')}</p>
            </div>

            <div className="panel-section">
              <div className="form-stack" style={{ gap: 10 }}>
                {profiles.map((profile) => (
                  <div key={profile.id} className="profile-row">
                    <div style={{ minWidth: 0 }}>
                      <h3>{profile.label}</h3>
                      <p className="meta-text mono">
                        {profile.id} · port {profile.cdpPort} · {profile.browserBrand} · {profile.state}
                      </p>
                    </div>
                    <div className="inline-actions">
                      {activeProfileId !== profile.id && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() => {
                            setActiveProfileId(profile.id);
                            setShowProfilesModal(false);
                          }}
                        >
                          {tr(lang, 'switchProfile')}
                        </button>
                      )}
                      {profile.id !== 'default' && (
                        <button
                          type="button"
                          className="btn btn-danger btn-sm"
                          disabled={profileBusy || profile.running}
                          onClick={() => void handleDeleteProfile(profile)}
                        >
                          <Trash2 size={14} />
                          {tr(lang, 'deleteBtn')}
                        </button>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>

            <div className="panel-section">
              <h3 style={{ marginBottom: 12 }}>{tr(lang, 'createProfileTitle')}</h3>
              <form className="form-stack" onSubmit={(e) => void handleCreateProfile(e)}>
                <div className="row-2">
                  <label className="field">
                    <span className="field-label">{tr(lang, 'displayLabel')}</span>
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
                      placeholder={lang === 'zh' ? '工作账号' : 'Work account'}
                      required
                    />
                  </label>
                  <label className="field">
                    <span className="field-label">{tr(lang, 'profileIdLabel')}</span>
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
                    <span className="field-label">{tr(lang, 'browserLabel')}</span>
                    <select
                      className="select"
                      value={newProfileBrand}
                      onChange={(e) => setNewProfileBrand(e.target.value as BrowserBrand)}
                    >
                      <option value="auto">Auto (Edge / Chrome)</option>
                      <option value="edge">Microsoft Edge</option>
                      <option value="chrome">Google Chrome</option>
                    </select>
                  </label>
                  <label className="field">
                    <span className="field-label">{tr(lang, 'cdpPortLabel')}</span>
                    <input
                      type="number"
                      className="input"
                      min={1024}
                      max={65535}
                      value={newProfilePort}
                      onChange={(e) => setNewProfilePort(e.target.value)}
                      placeholder="9346+"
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
                    {profileBusy ? tr(lang, 'creating') : tr(lang, 'createProfileBtn')}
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
