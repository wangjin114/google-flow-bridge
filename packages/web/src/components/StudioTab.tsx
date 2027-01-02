import { useEffect, useMemo, useRef, useState } from 'react';
import {
  IMAGE_FLOW_MODELS,
  VIDEO_FLOW_MODELS,
  type AspectRatio,
  type FlowModel,
  type MediaAsset,
  type TaskRecord,
  type UploadRecord,
  type WorkflowType,
} from '@flow-studio/protocol';
import {
  ChevronDown,
  ChevronRight,
  Clapperboard,
  CopyPlus,
  Download,
  Eye,
  Film,
  FolderOpen,
  Image as ImageIcon,
  ImagePlus,
  Layers,
  Play,
  Power,
  RefreshCw,
  RotateCcw,
  Sparkles,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import type { FlowApiClient } from '../api.ts';
import { getDesktopBridge } from '../desktop.ts';
import { tr, type Locale } from '../i18n.ts';

interface FrameRef {
  assetId?: string;
  filePath: string;
  fileName: string;
  previewUrl: string;
}

export interface ComposerSeed {
  seq: number;
  workflow: WorkflowType;
  prompt: string;
  model: FlowModel;
  aspectRatio: AspectRatio;
  outputCount: number;
  projectUrl: string;
}

interface StudioTabProps {
  api: FlowApiClient;
  lang: Locale;
  profileId: string;
  browserRunning: boolean;
  busyBrowser: boolean;
  onLaunchBrowser: () => void;
  tasks: TaskRecord[];
  selectedTaskId: string | null;
  onSelectTask: (id: string) => void;
  onTaskCreated: (task: TaskRecord) => void;
  onTaskDeleted: (id: string) => void;
  onTasksRefresh: () => Promise<void>;
  hasMoreTasks: boolean;
  onLoadMoreTasks: () => void;
  startFrame: FrameRef | null;
  endFrame: FrameRef | null;
  ingredients: FrameRef[];
  onSetStartFrame: (frame: FrameRef | null) => void;
  onSetEndFrame: (frame: FrameRef | null) => void;
  onSetIngredients: (items: FrameRef[]) => void;
  workflow: WorkflowType;
  onWorkflowChange: (wf: WorkflowType) => void;
  onUseAsStartFrame: (asset: MediaAsset) => void;
  onAddAsIngredient: (asset: MediaAsset) => void;
  composerSeed: ComposerSeed | null;
  logoRemovalAvailable: boolean;
  onAssetUpdated: (asset: MediaAsset) => void;
}

type QueueFilter = 'all' | 'active' | 'done' | 'failed';

const MODEL_LABELS: Record<FlowModel, string> = {
  auto: 'Auto (Flow default)',
  omni_1_2_flash: 'Omni 1.2 Flash',
  veo_3_1_lite: 'Veo 3.1 Lite',
  nano_banana_3: 'Nano Banana 3',
  nano_banana_2_1: 'Nano Banana 2.1',
  nano_banana_2_lite: 'Nano Banana 2 Lite',
  veo_3_1_fast: 'Veo 3.1 Fast',
  veo_3_1_quality: 'Veo 3.1 Quality',
  veo_3_fast: 'Veo 3 Fast',
  veo_3_quality: 'Veo 3 Quality',
  veo_2_fast: 'Veo 2 Fast',
  veo_2_quality: 'Veo 2 Quality',
  imagen_4: 'Imagen 4',
  nano_banana: 'Nano Banana',
};

const RATIOS: AspectRatio[] = ['16:9', '9:16', '1:1'];

const VIDEO_STARTERS: Record<Locale, string[]> = {
  en: [
    'Slow tracking shot along a rain-slicked Kyoto alley at dusk, warm paper lanterns reflecting in puddles, 35mm cinema lens.',
    'Low-angle aerial glide over misty basalt sea cliffs at sunrise, golden rim light breaking through low coastal clouds.',
  ],
  zh: [
    '黄昏细雨中的京都石板小巷缓慢推进镜头，温暖纸灯笼倒映在积水中，35mm 电影镜头质感，自然雨声。',
    '清晨薄雾笼罩的玄武岩海岸悬崖低空航拍，金色晨光穿透低垂海云，电影级宽银幕构图。',
  ],
};

const IMAGE_STARTERS: Record<Locale, string[]> = {
  en: [
    'Minimalist matte bronze mechanical watch resting on wet dark slate, soft side key light, sharp macro studio photography.',
    'Sunlit concrete architectural courtyard with a solitary olive tree casting crisp geometric shadows, editorial medium-format photo.',
  ],
  zh: [
    '哑光青铜机械腕表静置在微湿的深色板岩上，柔和侧逆主光，微距棚拍质感，极简高级商业摄影。',
    '午后阳光洒进极简清水混凝土建筑庭院，一棵橄榄树投下利落几何光影，中画幅建筑杂志摄影。',
  ],
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleTimeString([], { hour12: false, hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function formatElapsed(startIso: string, nowMs: number): string {
  const start = Date.parse(startIso);
  if (Number.isNaN(start)) return '00:00';
  const sec = Math.max(0, Math.floor((nowMs - start) / 1000));
  const mm = String(Math.floor(sec / 60)).padStart(2, '0');
  const ss = String(sec % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export function StudioTab({
  api,
  lang,
  profileId,
  browserRunning,
  busyBrowser,
  onLaunchBrowser,
  tasks,
  selectedTaskId,
  onSelectTask,
  onTaskCreated,
  onTaskDeleted,
  onTasksRefresh,
  hasMoreTasks,
  onLoadMoreTasks,
  startFrame,
  endFrame,
  ingredients,
  onSetStartFrame,
  onSetEndFrame,
  onSetIngredients,
  workflow,
  onWorkflowChange,
  onUseAsStartFrame,
  onAddAsIngredient,
  composerSeed,
  logoRemovalAvailable,
  onAssetUpdated,
}: StudioTabProps) {
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState<FlowModel>('auto');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('16:9');
  const [outputCount, setOutputCount] = useState<number>(1);
  const [projectUrl, setProjectUrl] = useState('');
  const [timeoutSec, setTimeoutSec] = useState<number>(420);
  const [removeLogoMode, setRemoveLogoMode] = useState<'default' | 'on' | 'off'>('default');
  const [showAdvanced, setShowAdvanced] = useState(false);

  const [submitting, setSubmitting] = useState(false);
  const [uploadingSlot, setUploadingSlot] = useState<string | null>(null);
  const [dragTarget, setDragTarget] = useState<'start' | 'end' | 'ingredient' | null>(null);
  const [busyTaskAction, setBusyTaskAction] = useState<string | null>(null);
  const [selectedAssetIndex, setSelectedAssetIndex] = useState(0);
  const [showingOriginal, setShowingOriginal] = useState(false);
  const [logoBusyAssetId, setLogoBusyAssetId] = useState<string | null>(null);
  const [queueFilter, setQueueFilter] = useState<QueueFilter>('all');
  const [logsExpanded, setLogsExpanded] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [feedback, setFeedback] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const desktop = getDesktopBridge();

  const startInputRef = useRef<HTMLInputElement>(null);
  const endInputRef = useRef<HTMLInputElement>(null);
  const ingredientInputRef = useRef<HTMLInputElement>(null);

  const allowedModels = useMemo(
    () => (workflow === 'create_image' ? IMAGE_FLOW_MODELS : VIDEO_FLOW_MODELS),
    [workflow]
  );

  useEffect(() => {
    if (!allowedModels.includes(model)) {
      setModel('auto');
    }
  }, [allowedModels, model]);

  useEffect(() => {
    if (!composerSeed) return;
    setPrompt(composerSeed.prompt);
    setModel(composerSeed.model);
    setAspectRatio(composerSeed.aspectRatio);
    setOutputCount(composerSeed.outputCount);
    setProjectUrl(composerSeed.projectUrl);
    if (composerSeed.projectUrl) setShowAdvanced(true);
    setFeedback({
      kind: 'info',
      text: lang === 'zh' ? '已将提示词与参数填入创作台。' : 'Loaded prompt settings into composer.',
    });
  }, [composerSeed, lang]);

  const selectedTask = tasks.find((t) => t.id === selectedTaskId) ?? tasks[0] ?? null;
  const taskAssets = selectedTask?.assets ?? [];
  const safeAssetIndex = taskAssets.length > 0 ? Math.min(selectedAssetIndex, taskAssets.length - 1) : 0;
  const previewAsset: MediaAsset | null = taskAssets[safeAssetIndex] ?? null;
  const isSelectedActive =
    selectedTask !== null && ['queued', 'running', 'downloading'].includes(selectedTask.status);

  useEffect(() => {
    setSelectedAssetIndex(0);
    setShowingOriginal(false);
    if (selectedTask) {
      setLogsExpanded(['running', 'downloading', 'failed', 'needs_user_action'].includes(selectedTask.status));
    }
  }, [selectedTask?.id, selectedTask?.status]);

  useEffect(() => {
    if (!previewAsset?.originalFileUrl) {
      setShowingOriginal(false);
    }
  }, [previewAsset?.id, previewAsset?.originalFileUrl]);

  useEffect(() => {
    if (!isSelectedActive) return;
    setNowMs(Date.now());
    const id = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(id);
  }, [isSelectedActive]);

  useEffect(() => {
    if (taskAssets.length <= 1) return;
    const onKeyDown = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName)) return;
      if (e.key === 'ArrowRight') {
        setSelectedAssetIndex((idx) => (idx + 1) % taskAssets.length);
      } else if (e.key === 'ArrowLeft') {
        setSelectedAssetIndex((idx) => (idx - 1 + taskAssets.length) % taskAssets.length);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [taskAssets.length]);

  const filteredTasks = useMemo(() => {
    if (queueFilter === 'all') return tasks;
    if (queueFilter === 'active') {
      return tasks.filter((t) => ['queued', 'running', 'downloading', 'needs_user_action'].includes(t.status));
    }
    if (queueFilter === 'done') return tasks.filter((t) => t.status === 'succeeded');
    return tasks.filter((t) => t.status === 'failed' || t.status === 'canceled');
  }, [tasks, queueFilter]);

  async function handleFileUpload(file: File, target: 'start' | 'end' | 'ingredient') {
    setUploadingSlot(target);
    setFeedback(null);
    try {
      const uploaded: UploadRecord = await api.uploadFile(file);
      const ref: FrameRef = {
        filePath: uploaded.filePath,
        fileName: uploaded.fileName,
        previewUrl: api.withTokenQuery(uploaded.previewUrl),
      };
      if (target === 'start') onSetStartFrame(ref);
      if (target === 'end') onSetEndFrame(ref);
      if (target === 'ingredient') {
        onSetIngredients([...ingredients, ref].slice(0, 4));
      }
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setUploadingSlot(null);
    }
  }

  function handleDrop(e: React.DragEvent, target: 'start' | 'end' | 'ingredient') {
    e.preventDefault();
    setDragTarget(null);
    const file = e.dataTransfer.files?.[0];
    if (file && file.type.startsWith('image/')) {
      void handleFileUpload(file, target);
    }
  }

  async function submitPrompt() {
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt || submitting) return;

    if (workflow === 'frames_to_video' && !startFrame && !endFrame) {
      setFeedback({
        kind: 'error',
        text: lang === 'zh' ? '首尾帧模式请至少上传一张首帧或尾帧图片。' : 'Upload at least a start or end frame.',
      });
      return;
    }
    if (workflow === 'ingredients_to_video' && ingredients.length === 0) {
      setFeedback({
        kind: 'error',
        text: lang === 'zh' ? '参考素材模式请至少添加一张图片。' : 'Add at least one reference image.',
      });
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
      const clampedTimeout = Math.max(30, Math.min(1800, Number(timeoutSec) || 420));
      const { task } = await api.createTask({
        profileId,
        workflow,
        prompt: cleanPrompt,
        inputs: {
          startFramePath: workflow === 'frames_to_video' ? startFrame?.filePath : undefined,
          endFramePath: workflow === 'frames_to_video' ? endFrame?.filePath : undefined,
          ingredientPaths:
            workflow === 'ingredients_to_video' ? ingredients.map((i) => i.filePath) : undefined,
          projectUrl: projectUrl.trim() || undefined,
        },
        options: {
          model,
          aspectRatio,
          outputCount,
          timeoutSec: clampedTimeout,
          autoDownload: true,
          ...(removeLogoMode === 'default' ? {} : { removeLogo: removeLogoMode === 'on' }),
        },
      });
      onTaskCreated(task);
      onSelectTask(task.id);
      setFeedback({
        kind: 'info',
        text: lang === 'zh' ? '任务已加入 Google Flow 队列。' : `Queued task ${task.id}.`,
      });
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSubmitting(false);
    }
  }

  function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    void submitPrompt();
  }

  async function handleResume(taskId: string) {
    setFeedback(null);
    setBusyTaskAction('resume');
    try {
      await api.resumeTask(taskId);
      await onTasksRefresh();
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyTaskAction(null);
    }
  }

  async function handleCancel(taskId: string) {
    setFeedback(null);
    setBusyTaskAction('cancel');
    try {
      await api.cancelTask(taskId);
      await onTasksRefresh();
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyTaskAction(null);
    }
  }

  async function handleRetry(taskId: string) {
    setFeedback(null);
    setBusyTaskAction('retry');
    try {
      const { task } = await api.retryTask(taskId);
      onTaskCreated(task);
      onSelectTask(task.id);
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyTaskAction(null);
    }
  }

  async function handleDelete(task: TaskRecord) {
    const msg =
      lang === 'zh'
        ? '确定删除这条任务记录以及对应的本地生成文件吗？'
        : 'Delete this task record and its downloaded output files?';
    if (!window.confirm(msg)) return;
    setFeedback(null);
    setBusyTaskAction('delete');
    try {
      await api.deleteTask(task.id);
      onTaskDeleted(task.id);
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setBusyTaskAction(null);
    }
  }

  async function handleRemoveAssetLogo(asset: MediaAsset) {
    setFeedback(null);
    setLogoBusyAssetId(asset.id);
    try {
      const res = await api.removeAssetLogo(asset.id);
      onAssetUpdated(res.asset);
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setLogoBusyAssetId(null);
    }
  }

  async function handleRestoreOriginal(asset: MediaAsset) {
    setFeedback(null);
    setLogoBusyAssetId(asset.id);
    try {
      const res = await api.restoreAssetOriginal(asset.id);
      setShowingOriginal(false);
      onAssetUpdated(res.asset);
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setLogoBusyAssetId(null);
    }
  }

  function logoStatusLabel(asset: MediaAsset): string | null {
    if (asset.logoState === 'pending') return tr(lang, 'logoPending');
    if (asset.logoState === 'removed') return tr(lang, 'logoRemoved');
    if (asset.logoState === 'none') return tr(lang, 'logoNone');
    if (asset.logoState === 'failed') return tr(lang, 'logoFailed');
    return null;
  }

  function handleLoadTaskIntoComposer(task: TaskRecord) {
    onWorkflowChange(task.workflow);
    setPrompt(task.prompt);
    const valid = (task.workflow === 'create_image' ? IMAGE_FLOW_MODELS : VIDEO_FLOW_MODELS).includes(
      task.options.model
    );
    setModel(valid ? task.options.model : 'auto');
    setAspectRatio(task.options.aspectRatio);
    setOutputCount(task.options.outputCount);
    setProjectUrl(task.inputs.projectUrl ?? task.projectUrl ?? '');
    setTimeoutSec(task.options.timeoutSec ?? 420);
  }

  const workflowOptions: Array<{ value: WorkflowType; label: string; icon: typeof Film }> = [
    { value: 'text_to_video', label: tr(lang, 'wfTextToVideo'), icon: Film },
    { value: 'frames_to_video', label: tr(lang, 'wfFramesToVideo'), icon: Clapperboard },
    { value: 'ingredients_to_video', label: tr(lang, 'wfIngredientsToVideo'), icon: Layers },
    { value: 'create_image', label: tr(lang, 'wfCreateImage'), icon: ImageIcon },
  ];

  const starters = workflow === 'create_image' ? IMAGE_STARTERS[lang] : VIDEO_STARTERS[lang];
  const isTerminalTask =
    selectedTask !== null && ['succeeded', 'failed', 'canceled'].includes(selectedTask.status);

  return (
    <div className="studio-workspace">
      <aside className="composer-rail">
        <div className="section-header" style={{ marginBottom: 16 }}>
          <h2>{tr(lang, 'composeTitle')}</h2>
        </div>

        <form className="form-stack" onSubmit={handleSubmit}>
          <div className="field">
            <span className="field-label">{tr(lang, 'workflowLabel')}</span>
            <div className="segmented segmented-flex" role="tablist" aria-label={tr(lang, 'workflowLabel')}>
              {workflowOptions.map((opt) => {
                const Icon = opt.icon;
                return (
                  <button
                    key={opt.value}
                    type="button"
                    role="tab"
                    aria-selected={workflow === opt.value}
                    className={`segmented-item${workflow === opt.value ? ' active' : ''}`}
                    onClick={() => onWorkflowChange(opt.value)}
                  >
                    <Icon size={13} />
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </div>
          </div>

          <label className="field">
            <div className="field-head">
              <span className="field-label">{tr(lang, 'promptLabel')}</span>
              <span className="meta-text">{prompt.length} / 4000</span>
            </div>
            <textarea
              className="textarea"
              maxLength={4000}
              value={prompt}
              onChange={(e) => setPrompt(e.target.value)}
              onKeyDown={(e) => {
                if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') {
                  e.preventDefault();
                  void submitPrompt();
                }
              }}
              placeholder={tr(lang, 'promptPlaceholder')}
              required
            />
          </label>

          {!prompt.trim() && (
            <div className="field">
              <span className="field-label">{tr(lang, 'starterTitle')}</span>
              <div className="starter-list">
                {starters.map((sample, idx) => (
                  <button
                    key={idx}
                    type="button"
                    className="starter-item"
                    title={sample}
                    onClick={() => setPrompt(sample)}
                  >
                    {sample}
                  </button>
                ))}
              </div>
            </div>
          )}

          {workflow === 'frames_to_video' && (
            <div className="upload-grid">
              {(
                [
                  ['start', tr(lang, 'startFrame'), startFrame, onSetStartFrame, startInputRef],
                  ['end', tr(lang, 'endFrame'), endFrame, onSetEndFrame, endInputRef],
                ] as const
              ).map(([slot, label, frame, setter, inputRef]) => (
                <div
                  key={slot}
                  className={`dropzone${dragTarget === slot ? ' dragging' : ''}`}
                  onDragOver={(e) => {
                    e.preventDefault();
                    setDragTarget(slot);
                  }}
                  onDragLeave={() => setDragTarget((prev) => (prev === slot ? null : prev))}
                  onDrop={(e) => handleDrop(e, slot)}
                >
                  <span className="field-label">{label}</span>
                  {frame ? (
                    <>
                      <img src={frame.previewUrl} alt={frame.fileName} className="upload-thumb" />
                      <div className="upload-actions">
                        <span className="meta-text" style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {frame.fileName}
                        </span>
                        <button
                          type="button"
                          className="btn btn-ghost btn-icon"
                          onClick={() => setter(null)}
                          aria-label="Remove frame"
                        >
                          <Trash2 size={14} />
                        </button>
                      </div>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="dropzone-trigger"
                      disabled={uploadingSlot === slot}
                      onClick={() => inputRef.current?.click()}
                    >
                      <Upload size={16} />
                      <span>{uploadingSlot === slot ? tr(lang, 'uploading') : tr(lang, 'dropOrClick')}</span>
                    </button>
                  )}
                  <input
                    ref={inputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    hidden
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleFileUpload(file, slot);
                      e.target.value = '';
                    }}
                  />
                </div>
              ))}
            </div>
          )}

          {workflow === 'ingredients_to_video' && (
            <div
              className={`dropzone${dragTarget === 'ingredient' ? ' dragging' : ''}`}
              onDragOver={(e) => {
                e.preventDefault();
                setDragTarget('ingredient');
              }}
              onDragLeave={() => setDragTarget((prev) => (prev === 'ingredient' ? null : prev))}
              onDrop={(e) => handleDrop(e, 'ingredient')}
            >
              <div className="field-head">
                <span className="field-label">{tr(lang, 'ingredientsLabel')}</span>
                <span className="meta-text">{ingredients.length} / 4</span>
              </div>
              <div className="ingredient-list">
                {ingredients.map((item, idx) => (
                  <div key={`${item.filePath}-${idx}`} className="ingredient-row">
                    <img src={item.previewUrl} alt={item.fileName} />
                    <span className="meta-text" style={{ flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                      {item.fileName}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost btn-icon"
                      onClick={() => onSetIngredients(ingredients.filter((_, i) => i !== idx))}
                      aria-label="Remove ingredient"
                    >
                      <Trash2 size={14} />
                    </button>
                  </div>
                ))}
                {ingredients.length < 4 && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    disabled={uploadingSlot === 'ingredient'}
                    onClick={() => ingredientInputRef.current?.click()}
                  >
                    <ImagePlus size={14} />
                    {uploadingSlot === 'ingredient' ? tr(lang, 'uploading') : tr(lang, 'addIngredient')}
                  </button>
                )}
              </div>
              <input
                ref={ingredientInputRef}
                type="file"
                accept="image/png,image/jpeg,image/webp"
                hidden
                onChange={(e) => {
                  const file = e.target.files?.[0];
                  if (file) void handleFileUpload(file, 'ingredient');
                  e.target.value = '';
                }}
              />
            </div>
          )}

          <div className="row-2">
            <label className="field">
              <span className="field-label">
                {workflow === 'create_image' ? tr(lang, 'imageModel') : tr(lang, 'videoModel')}
              </span>
              <select
                className="select"
                value={model}
                onChange={(e) => setModel(e.target.value as FlowModel)}
              >
                {allowedModels.map((m) => (
                  <option key={m} value={m}>
                    {m === 'auto' && lang === 'zh' ? '自动 · Flow 默认' : MODEL_LABELS[m]}
                  </option>
                ))}
              </select>
            </label>

            <label className="field">
              <span className="field-label">{tr(lang, 'outputsLabel')}</span>
              <select
                className="select"
                value={outputCount}
                onChange={(e) => setOutputCount(Number(e.target.value))}
              >
                {[1, 2, 3, 4].map((n) => (
                  <option key={n} value={n}>
                    {n} {n === 1 ? tr(lang, 'outputUnit') : tr(lang, 'outputsUnit')}
                  </option>
                ))}
              </select>
            </label>
          </div>

          <div className="field">
            <span className="field-label">{tr(lang, 'aspectRatio')}</span>
            <div className="segmented segmented-3" role="tablist" aria-label={tr(lang, 'aspectRatio')}>
              {RATIOS.map((r) => (
                <button
                  key={r}
                  type="button"
                  role="tab"
                  aria-selected={aspectRatio === r}
                  className={`segmented-item${aspectRatio === r ? ' active' : ''}`}
                  onClick={() => setAspectRatio(r)}
                >
                  <span className={`ratio-box r-${r.replace(':', '-')}`} aria-hidden="true" />
                  <span>{r}</span>
                </button>
              ))}
            </div>
          </div>

          <div>
            <button
              type="button"
              className="disclosure-btn"
              onClick={() => setShowAdvanced((v) => !v)}
              aria-expanded={showAdvanced}
            >
              <span>{tr(lang, 'advancedOptions')}</span>
              {showAdvanced ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
            </button>
            {showAdvanced && (
              <div className="form-stack" style={{ marginTop: 10 }}>
                <label className="field">
                  <span className="field-label">{tr(lang, 'projectUrlLabel')}</span>
                  <input
                    type="url"
                    className="input"
                    value={projectUrl}
                    onChange={(e) => setProjectUrl(e.target.value)}
                    placeholder="https://flow.google.com/project/..."
                  />
                </label>
                <label className="field">
                  <span className="field-label">{tr(lang, 'timeoutLabel')}</span>
                  <input
                    type="number"
                    className="input"
                    min={30}
                    max={1800}
                    value={timeoutSec}
                    onChange={(e) => setTimeoutSec(Number(e.target.value))}
                  />
                </label>
                <label className="field">
                  <span className="field-label">{tr(lang, 'removeLogoOptionLabel')}</span>
                  <select
                    className="select"
                    value={removeLogoMode}
                    onChange={(e) => setRemoveLogoMode(e.target.value as 'default' | 'on' | 'off')}
                  >
                    <option value="default">{tr(lang, 'removeLogoOptionDefault')}</option>
                    <option value="on">{tr(lang, 'removeLogoOptionOn')}</option>
                    <option value="off">{tr(lang, 'removeLogoOptionOff')}</option>
                  </select>
                </label>
              </div>
            )}
          </div>

          {feedback && (
            <p
              className="meta-text"
              style={{ color: feedback.kind === 'error' ? 'var(--err)' : 'var(--accent)' }}
            >
              {feedback.text}
            </p>
          )}

          <div className="field" style={{ gap: 6 }}>
            <button type="submit" className="btn btn-primary" style={{ height: 40 }} disabled={submitting}>
              <Play size={15} />
              {submitting ? tr(lang, 'submittingCta') : tr(lang, 'generateCta')}
            </button>
            <span className="meta-text" style={{ textAlign: 'center' }}>
              {tr(lang, 'promptHint')}
            </span>
          </div>
        </form>
      </aside>

      <section className="stage-column">
        <div className="stage-monitor-wrap">
          <div className="monitor-frame">
            <div className="monitor-stage">
              {previewAsset ? (
                (() => {
                  const useOrig = showingOriginal && Boolean(previewAsset.originalFileUrl);
                  const mediaSrc = api.withTokenQuery(
                    useOrig ? previewAsset.originalFileUrl! : previewAsset.fileUrl,
                    useOrig ? previewAsset.originalSha256?.slice(0, 8) : previewAsset.sha256.slice(0, 8)
                  );
                  const mediaKey = `${previewAsset.id}-${useOrig ? 'orig' : previewAsset.sha256.slice(0, 8)}`;
                  return previewAsset.kind === 'video' ? (
                    <video key={mediaKey} controls playsInline preload="metadata" src={mediaSrc} />
                  ) : (
                    <img
                      key={mediaKey}
                      src={mediaSrc}
                      alt={selectedTask?.prompt ?? previewAsset.fileName}
                    />
                  );
                })()
              ) : selectedTask?.actionRequired?.screenshotUrl ? (
                <img
                  src={api.withTokenQuery(selectedTask.actionRequired.screenshotUrl)}
                  alt="Browser verification view"
                />
              ) : isSelectedActive && selectedTask ? (
                <>
                  <div className="viewfinder-corners" aria-hidden="true">
                    <span /><span /><span /><span />
                  </div>
                  <div className="monitor-empty">
                    <h3>
                      {selectedTask.status === 'queued'
                        ? tr(lang, 'queuedTitle')
                        : selectedTask.status === 'downloading'
                          ? tr(lang, 'downloadingTitle')
                          : tr(lang, 'generatingTitle')}
                    </h3>
                    <p>{selectedTask.progressMessage || selectedTask.prompt}</p>
                    <div className="progress-track">
                      <div className="progress-fill" />
                    </div>
                    <p className="mono">
                      {tr(lang, 'elapsed')} {formatElapsed(selectedTask.createdAt, nowMs)}
                    </p>
                  </div>
                </>
              ) : (
                <>
                  <div className="viewfinder-corners" aria-hidden="true">
                    <span /><span /><span /><span />
                  </div>
                  <div className="monitor-empty">
                    <Film size={28} style={{ color: 'var(--accent)', opacity: 0.85 }} />
                    <h3>{tr(lang, 'emptyMonitorTitle')}</h3>
                    <p>{browserRunning ? tr(lang, 'emptyMonitorReady') : tr(lang, 'emptyMonitorStopped')}</p>
                    {!browserRunning && (
                      <>
                        <div className="onboarding-steps">
                          <span>{tr(lang, 'stepLaunch')}</span>
                          <span>{tr(lang, 'stepGenerate')}</span>
                        </div>
                        <button
                          type="button"
                          className="btn btn-primary"
                          style={{ marginTop: 8 }}
                          disabled={busyBrowser}
                          onClick={onLaunchBrowser}
                        >
                          <Power size={14} />
                          {busyBrowser ? tr(lang, 'working') : tr(lang, 'launchBrowser')}
                        </button>
                      </>
                    )}
                  </div>
                </>
              )}
            </div>

            {taskAssets.length > 1 && (
              <div className="output-strip" role="tablist" aria-label="Task outputs">
                {taskAssets.map((asset, index) => (
                  <button
                    key={asset.id}
                    type="button"
                    role="tab"
                    aria-selected={index === safeAssetIndex}
                    className={`output-thumb-btn${index === safeAssetIndex ? ' active' : ''}`}
                    onClick={() => setSelectedAssetIndex(index)}
                  >
                    {asset.kind === 'video' ? (
                      <video
                        muted
                        preload="metadata"
                        src={api.withTokenQuery(asset.fileUrl, asset.sha256.slice(0, 8))}
                      />
                    ) : (
                      <img
                        src={api.withTokenQuery(asset.fileUrl, asset.sha256.slice(0, 8))}
                        alt={`Output ${index + 1}`}
                      />
                    )}
                    <span>
                      {index + 1} / {taskAssets.length}
                    </span>
                  </button>
                ))}
              </div>
            )}

            {selectedTask && (
              <div className="monitor-meta">
                <div style={{ minWidth: 0, flex: 1 }}>
                  <h3 style={{ marginBottom: 4 }}>{selectedTask.prompt}</h3>
                  <p className="meta-text">
                    {selectedTask.workflow.replace(/_/g, ' ')} · {selectedTask.options.aspectRatio} ·{' '}
                    {MODEL_LABELS[selectedTask.options.model] ?? selectedTask.options.model} ·{' '}
                    {selectedTask.status.replace(/_/g, ' ')}
                    {taskAssets.length > 1 ? ` · ${safeAssetIndex + 1}/${taskAssets.length}` : ''}
                    {previewAsset ? ` · ${formatBytes(previewAsset.bytes)}` : ''}
                    {previewAsset && logoStatusLabel(previewAsset) ? ` · ${logoStatusLabel(previewAsset)}` : ''}
                    {previewAsset && showingOriginal && previewAsset.originalFileUrl
                      ? ` (${tr(lang, 'viewOriginalBtn')})`
                      : ''}
                  </p>
                  {previewAsset?.logoNote && (
                    <p className="meta-text" style={{ color: previewAsset.logoState === 'failed' ? 'var(--warn)' : 'var(--muted)', marginTop: 4 }}>
                      {previewAsset.logoNote}
                    </p>
                  )}
                  {selectedTask.error && (
                    <p className="meta-text" style={{ color: 'var(--err)', marginTop: 6 }}>
                      {selectedTask.error.code}: {selectedTask.error.message}
                    </p>
                  )}
                  {selectedTask.actionRequired && (
                    <p className="meta-text" style={{ color: 'var(--warn)', marginTop: 6 }}>
                      {selectedTask.actionRequired.message}
                    </p>
                  )}
                </div>

                <div className="inline-actions">
                  {selectedTask.status === 'needs_user_action' && (
                    <button
                      type="button"
                      className="btn btn-primary btn-sm"
                      disabled={busyTaskAction !== null}
                      onClick={() => void handleResume(selectedTask.id)}
                    >
                      <RotateCcw size={14} />
                      {tr(lang, 'resumeAfterVerify')}
                    </button>
                  )}
                  {(selectedTask.status === 'queued' ||
                    selectedTask.status === 'running' ||
                    selectedTask.status === 'downloading' ||
                    selectedTask.status === 'needs_user_action') && (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={busyTaskAction !== null}
                      onClick={() => void handleCancel(selectedTask.id)}
                    >
                      <Square size={13} />
                      {tr(lang, 'cancelBtn')}
                    </button>
                  )}
                  {isTerminalTask && (
                    <>
                      <button
                        type="button"
                        className="btn btn-sm"
                        disabled={busyTaskAction !== null}
                        onClick={() => void handleRetry(selectedTask.id)}
                      >
                        <RefreshCw size={13} />
                        {tr(lang, 'retry')}
                      </button>
                      <button
                        type="button"
                        className="btn btn-sm"
                        onClick={() => handleLoadTaskIntoComposer(selectedTask)}
                      >
                        <CopyPlus size={13} />
                        {tr(lang, 'reusePrompt')}
                      </button>
                    </>
                  )}
                  {previewAsset && (
                    <>
                      {previewAsset.logoState !== 'removed' &&
                        previewAsset.logoState !== 'pending' &&
                        logoRemovalAvailable && (
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={logoBusyAssetId === previewAsset.id}
                            onClick={() => void handleRemoveAssetLogo(previewAsset)}
                          >
                            <Sparkles size={13} />
                            {tr(lang, 'removeLogoBtn')}
                          </button>
                        )}
                      {previewAsset.logoState === 'removed' && previewAsset.originalFileUrl && (
                        <>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => setShowingOriginal((v) => !v)}
                          >
                            <Eye size={13} />
                            {showingOriginal ? tr(lang, 'viewCleanedBtn') : tr(lang, 'viewOriginalBtn')}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            disabled={logoBusyAssetId === previewAsset.id}
                            onClick={() => void handleRestoreOriginal(previewAsset)}
                          >
                            <RotateCcw size={13} />
                            {tr(lang, 'restoreOriginalBtn')}
                          </button>
                        </>
                      )}
                      {previewAsset.kind === 'image' && (
                        <>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => onUseAsStartFrame(previewAsset)}
                          >
                            <Film size={13} />
                            {tr(lang, 'useStartFrame')}
                          </button>
                          <button
                            type="button"
                            className="btn btn-sm"
                            onClick={() => onAddAsIngredient(previewAsset)}
                          >
                            <ImagePlus size={13} />
                            {tr(lang, 'useIngredient')}
                          </button>
                        </>
                      )}
                      {desktop && (
                        <button
                          type="button"
                          className="btn btn-sm"
                          onClick={() =>
                            void desktop.revealAsset(previewAsset.id).catch((err) => {
                              setFeedback({
                                kind: 'error',
                                text: err instanceof Error ? err.message : String(err),
                              });
                            })
                          }
                        >
                          <FolderOpen size={13} />
                          {tr(lang, 'showInExplorer')}
                        </button>
                      )}
                      <a
                        className="btn btn-sm"
                        href={api.withTokenQuery(previewAsset.fileUrl, previewAsset.sha256.slice(0, 8))}
                        download={previewAsset.fileName}
                      >
                        <Download size={13} />
                        {tr(lang, 'download')}
                      </a>
                    </>
                  )}
                  {isTerminalTask && (
                    <button
                      type="button"
                      className="btn btn-danger btn-sm"
                      disabled={busyTaskAction !== null}
                      onClick={() => void handleDelete(selectedTask)}
                    >
                      <Trash2 size={13} />
                      {tr(lang, 'deleteBtn')}
                    </button>
                  )}
                </div>
              </div>
            )}

            {selectedTask && selectedTask.logs.length > 0 && (
              <div className="log-drawer">
                <button
                  type="button"
                  className="disclosure-btn"
                  style={{ padding: 0 }}
                  onClick={() => setLogsExpanded((v) => !v)}
                  aria-expanded={logsExpanded}
                >
                  <span>
                    {tr(lang, 'executionLog')} · {selectedTask.logs.length} {tr(lang, 'entriesUnit')}
                  </span>
                  {logsExpanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                </button>
                {logsExpanded && (
                  <div className="log-list">
                    {selectedTask.logs.map((entry, idx) => (
                      <div key={`${entry.ts}-${idx}`} className={`log-line ${entry.level}`}>
                        <span>{formatTime(entry.ts)}</span>
                        <span>{entry.step}</span>
                        <span>{entry.message}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>

        <div className="queue-section">
          <div className="section-header" style={{ marginBottom: 0 }}>
            <div className="inline-actions" style={{ gap: 10 }}>
              <h2>{tr(lang, 'taskQueue')}</h2>
              <span className="meta-text">
                {filteredTasks.length} {tr(lang, 'trackedUnit')}
              </span>
            </div>

            <div className="segmented" role="tablist" aria-label="Task filter" style={{ width: 280 }}>
              {(
                [
                  ['all', tr(lang, 'filterAll')],
                  ['active', tr(lang, 'filterActive')],
                  ['done', tr(lang, 'filterDone')],
                  ['failed', tr(lang, 'filterFailed')],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={key}
                  type="button"
                  role="tab"
                  aria-selected={queueFilter === key}
                  className={`segmented-item${queueFilter === key ? ' active' : ''}`}
                  onClick={() => setQueueFilter(key)}
                >
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div className="panel">
            {filteredTasks.length === 0 ? (
              <div className="panel-section">
                <p className="meta-text">{tr(lang, 'noTasksYet')}</p>
              </div>
            ) : (
              <>
                <div style={{ overflowX: 'auto' }}>
                  <table className="task-table">
                    <thead>
                      <tr>
                        <th style={{ width: 64 }} />
                        <th>{tr(lang, 'colStatus')}</th>
                        <th>{tr(lang, 'colWorkflow')}</th>
                        <th>{tr(lang, 'colPrompt')}</th>
                        <th>{tr(lang, 'colUpdated')}</th>
                        <th style={{ width: 84 }} />
                      </tr>
                    </thead>
                    <tbody>
                      {filteredTasks.map((task) => {
                        const thumb = task.assets[0];
                        const terminal = ['succeeded', 'failed', 'canceled'].includes(task.status);
                        return (
                          <tr
                            key={task.id}
                            className={selectedTask?.id === task.id ? 'selected' : ''}
                            onClick={() => onSelectTask(task.id)}
                          >
                            <td>
                              {thumb ? (
                                thumb.kind === 'video' ? (
                                  <video
                                    className="task-thumb"
                                    muted
                                    preload="metadata"
                                    src={api.withTokenQuery(thumb.fileUrl, thumb.sha256.slice(0, 8))}
                                  />
                                ) : (
                                  <img
                                    className="task-thumb"
                                    src={api.withTokenQuery(thumb.fileUrl, thumb.sha256.slice(0, 8))}
                                    alt=""
                                    loading="lazy"
                                  />
                                )
                              ) : (
                                <div className="task-thumb-placeholder">
                                  {task.workflow === 'create_image' ? <ImageIcon size={14} /> : <Film size={14} />}
                                </div>
                              )}
                            </td>
                            <td>
                              <span className={`status-text ${task.status}`}>
                                {task.status.replace(/_/g, ' ')}
                              </span>
                            </td>
                            <td style={{ whiteSpace: 'nowrap' }} className="meta-text">
                              {task.workflow.replace(/_/g, ' ')}
                              {task.assets.length > 1 ? ` · ${task.assets.length}` : ''}
                            </td>
                            <td className="prompt-cell" title={task.prompt}>
                              {task.prompt}
                            </td>
                            <td style={{ whiteSpace: 'nowrap' }} className="meta-text">
                              {formatTime(task.updatedAt)}
                            </td>
                            <td>
                              {terminal && (
                                <div
                                  className="row-actions"
                                  onClick={(e) => e.stopPropagation()}
                                >
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-icon"
                                    title={tr(lang, 'retry')}
                                    aria-label={tr(lang, 'retry')}
                                    onClick={() => void handleRetry(task.id)}
                                  >
                                    <RefreshCw size={14} />
                                  </button>
                                  <button
                                    type="button"
                                    className="btn btn-ghost btn-icon"
                                    title={tr(lang, 'deleteBtn')}
                                    aria-label={tr(lang, 'deleteBtn')}
                                    onClick={() => void handleDelete(task)}
                                  >
                                    <Trash2 size={14} />
                                  </button>
                                </div>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
                {hasMoreTasks && queueFilter === 'all' && (
                  <div className="load-more-row">
                    <button type="button" className="btn btn-sm" onClick={onLoadMoreTasks}>
                      {tr(lang, 'loadMoreTasks')}
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>
      </section>
    </div>
  );
}
