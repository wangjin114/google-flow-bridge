import { useRef, useState } from 'react';
import type {
  AspectRatio,
  FlowModel,
  MediaAsset,
  TaskRecord,
  UploadRecord,
  WorkflowType,
} from '@flow-studio/protocol';
import { Download, Film, FolderOpen, ImagePlus, Play, RotateCcw, Square, Trash2, Upload } from 'lucide-react';
import type { FlowApiClient } from '../api.ts';
import { getDesktopBridge } from '../desktop.ts';

interface FrameRef {
  filePath: string;
  fileName: string;
  previewUrl: string;
}

interface StudioTabProps {
  api: FlowApiClient;
  profileId: string;
  tasks: TaskRecord[];
  selectedTaskId: string | null;
  onSelectTask: (id: string) => void;
  onTaskCreated: (task: TaskRecord) => void;
  onTasksRefresh: () => Promise<void>;
  startFrame: FrameRef | null;
  endFrame: FrameRef | null;
  ingredients: FrameRef[];
  onSetStartFrame: (frame: FrameRef | null) => void;
  onSetEndFrame: (frame: FrameRef | null) => void;
  onSetIngredients: (items: FrameRef[]) => void;
  workflow: WorkflowType;
  onWorkflowChange: (wf: WorkflowType) => void;
}

const WORKFLOW_OPTIONS: Array<{ value: WorkflowType; label: string }> = [
  { value: 'text_to_video', label: 'Text to video' },
  { value: 'frames_to_video', label: 'Frames to video' },
  { value: 'ingredients_to_video', label: 'Ingredients' },
  { value: 'create_image', label: 'Create image' },
];

const MODEL_OPTIONS: Array<{ value: FlowModel; label: string }> = [
  { value: 'auto', label: 'Auto (Flow default)' },
  { value: 'omni_1_2_flash', label: 'Omni 1.2 Flash (Video)' },
  { value: 'veo_3_1_lite', label: 'Veo 3.1 - Lite (Video)' },
  { value: 'nano_banana_3', label: 'Nano Banana 3 (Image)' },
  { value: 'nano_banana_2_1', label: 'Nano Banana 2.1 (Image)' },
  { value: 'nano_banana_2_lite', label: 'Nano Banana 2 Lite (Image)' },
  { value: 'veo_3_1_fast', label: 'Veo 3.1 Fast' },
  { value: 'veo_3_1_quality', label: 'Veo 3.1 Quality' },
  { value: 'veo_3_fast', label: 'Veo 3 Fast' },
  { value: 'veo_3_quality', label: 'Veo 3 Quality' },
  { value: 'veo_2_fast', label: 'Veo 2 Fast' },
  { value: 'veo_2_quality', label: 'Veo 2 Quality' },
  { value: 'imagen_4', label: 'Imagen 4' },
  { value: 'nano_banana', label: 'Nano Banana' },
];

const RATIOS: AspectRatio[] = ['16:9', '9:16', '1:1'];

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

export function StudioTab({
  api,
  profileId,
  tasks,
  selectedTaskId,
  onSelectTask,
  onTaskCreated,
  onTasksRefresh,
  startFrame,
  endFrame,
  ingredients,
  onSetStartFrame,
  onSetEndFrame,
  onSetIngredients,
  workflow,
  onWorkflowChange,
}: StudioTabProps) {
  const [prompt, setPrompt] = useState('');
  const [model, setModel] = useState<FlowModel>('auto');
  const [aspectRatio, setAspectRatio] = useState<AspectRatio>('16:9');
  const [outputCount, setOutputCount] = useState<number>(1);
  const [projectUrl, setProjectUrl] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [uploadingSlot, setUploadingSlot] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ kind: 'info' | 'error'; text: string } | null>(null);
  const desktop = getDesktopBridge();

  const startInputRef = useRef<HTMLInputElement>(null);
  const endInputRef = useRef<HTMLInputElement>(null);
  const ingredientInputRef = useRef<HTMLInputElement>(null);

  const selectedTask = tasks.find((t) => t.id === selectedTaskId) ?? tasks[0] ?? null;
  const previewAsset: MediaAsset | null = selectedTask?.assets?.[0] ?? null;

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

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    const cleanPrompt = prompt.trim();
    if (!cleanPrompt) return;

    if (workflow === 'frames_to_video' && !startFrame) {
      setFeedback({ kind: 'error', text: 'Upload or pick a start frame for Frames to video.' });
      return;
    }
    if (workflow === 'ingredients_to_video' && ingredients.length === 0) {
      setFeedback({ kind: 'error', text: 'Add at least one reference image for Ingredients to video.' });
      return;
    }

    setSubmitting(true);
    setFeedback(null);
    try {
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
          timeoutSec: 420,
          autoDownload: true,
        },
      });
      onTaskCreated(task);
      onSelectTask(task.id);
      setFeedback({ kind: 'info', text: `Task ${task.id} queued for Google Flow.` });
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleResume(taskId: string) {
    setFeedback(null);
    try {
      await api.resumeTask(taskId);
      await onTasksRefresh();
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    }
  }

  async function handleCancel(taskId: string) {
    setFeedback(null);
    try {
      await api.cancelTask(taskId);
      await onTasksRefresh();
    } catch (err) {
      setFeedback({ kind: 'error', text: err instanceof Error ? err.message : String(err) });
    }
  }

  return (
    <div className="studio-grid">
      <section className="panel">
        <div className="panel-section">
          <div className="section-header">
            <h2>Compose shot</h2>
          </div>

          <form className="form-stack" onSubmit={handleSubmit}>
            <div className="field">
              <span className="field-label">Workflow</span>
              <div className="segmented" role="tablist" aria-label="Flow workflow">
                {WORKFLOW_OPTIONS.map((opt) => (
                  <button
                    key={opt.value}
                    type="button"
                    role="tab"
                    aria-selected={workflow === opt.value}
                    className={`segmented-item${workflow === opt.value ? ' active' : ''}`}
                    onClick={() => onWorkflowChange(opt.value)}
                  >
                    {opt.label}
                  </button>
                ))}
              </div>
            </div>

            <label className="field">
              <span className="field-label">Prompt</span>
              <textarea
                className="textarea"
                value={prompt}
                onChange={(e) => setPrompt(e.target.value)}
                placeholder="Describe camera framing, motion, lighting, lens character, and ambient audio..."
                required
              />
            </label>

            {workflow === 'frames_to_video' && (
              <div className="upload-grid">
                <div className="upload-slot">
                  <span className="field-label">Start frame</span>
                  {startFrame ? (
                    <>
                      <img src={startFrame.previewUrl} alt={startFrame.fileName} className="upload-thumb" />
                      <div className="upload-actions">
                        <span className="meta-text">{startFrame.fileName}</span>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() => onSetStartFrame(null)}
                          aria-label="Remove start frame"
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      disabled={uploadingSlot === 'start'}
                      onClick={() => startInputRef.current?.click()}
                    >
                      <Upload size={15} />
                      {uploadingSlot === 'start' ? 'Uploading...' : 'Upload start frame'}
                    </button>
                  )}
                  <input
                    ref={startInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    hidden
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleFileUpload(file, 'start');
                      e.target.value = '';
                    }}
                  />
                </div>

                <div className="upload-slot">
                  <span className="field-label">End frame (optional)</span>
                  {endFrame ? (
                    <>
                      <img src={endFrame.previewUrl} alt={endFrame.fileName} className="upload-thumb" />
                      <div className="upload-actions">
                        <span className="meta-text">{endFrame.fileName}</span>
                        <button
                          type="button"
                          className="btn btn-ghost"
                          onClick={() => onSetEndFrame(null)}
                          aria-label="Remove end frame"
                        >
                          <Trash2 size={15} />
                        </button>
                      </div>
                    </>
                  ) : (
                    <button
                      type="button"
                      className="btn"
                      disabled={uploadingSlot === 'end'}
                      onClick={() => endInputRef.current?.click()}
                    >
                      <Upload size={15} />
                      {uploadingSlot === 'end' ? 'Uploading...' : 'Upload end frame'}
                    </button>
                  )}
                  <input
                    ref={endInputRef}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    hidden
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      if (file) void handleFileUpload(file, 'end');
                      e.target.value = '';
                    }}
                  />
                </div>
              </div>
            )}

            {workflow === 'ingredients_to_video' && (
              <div className="field">
                <span className="field-label">Reference ingredients (up to 4 images)</span>
                <div className="ingredient-list">
                  {ingredients.map((item, idx) => (
                    <div key={`${item.filePath}-${idx}`} className="ingredient-row">
                      <img src={item.previewUrl} alt={item.fileName} />
                      <span className="meta-text" style={{ flex: 1 }}>
                        {item.fileName}
                      </span>
                      <button
                        type="button"
                        className="btn btn-ghost"
                        onClick={() => onSetIngredients(ingredients.filter((_, i) => i !== idx))}
                        aria-label="Remove ingredient"
                      >
                        <Trash2 size={15} />
                      </button>
                    </div>
                  ))}
                  {ingredients.length < 4 && (
                    <button
                      type="button"
                      className="btn"
                      disabled={uploadingSlot === 'ingredient'}
                      onClick={() => ingredientInputRef.current?.click()}
                    >
                      <ImagePlus size={15} />
                      {uploadingSlot === 'ingredient' ? 'Uploading...' : 'Add ingredient image'}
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
                <span className="field-label">Model</span>
                <select
                  className="select"
                  value={model}
                  onChange={(e) => setModel(e.target.value as FlowModel)}
                >
                  {MODEL_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
              </label>

              <label className="field">
                <span className="field-label">Outputs per prompt</span>
                <select
                  className="select"
                  value={outputCount}
                  onChange={(e) => setOutputCount(Number(e.target.value))}
                >
                  <option value={1}>1 output</option>
                  <option value={2}>2 outputs</option>
                  <option value={3}>3 outputs</option>
                  <option value={4}>4 outputs</option>
                </select>
              </label>
            </div>

            <div className="field">
              <span className="field-label">Aspect ratio</span>
              <div className="segmented segmented-3" role="tablist" aria-label="Aspect ratio">
                {RATIOS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    role="tab"
                    aria-selected={aspectRatio === r}
                    className={`segmented-item${aspectRatio === r ? ' active' : ''}`}
                    onClick={() => setAspectRatio(r)}
                  >
                    {r}
                  </button>
                ))}
              </div>
            </div>

            <label className="field">
              <span className="field-label">Flow project URL (optional)</span>
              <input
                type="url"
                className="input"
                value={projectUrl}
                onChange={(e) => setProjectUrl(e.target.value)}
                placeholder="https://flow.google.com/project/..."
              />
            </label>

            {feedback && (
              <p
                className="meta-text"
                style={{ color: feedback.kind === 'error' ? 'var(--err)' : 'var(--accent)' }}
              >
                {feedback.text}
              </p>
            )}

            <button type="submit" className="btn btn-primary" disabled={submitting}>
              <Play size={15} />
              {submitting ? 'Submitting to Flow...' : 'Generate in Google Flow'}
            </button>
          </form>
        </div>
      </section>

      <div className="stage-wrap">
        <section className="panel">
          <div className="monitor-stage">
            {previewAsset ? (
              previewAsset.kind === 'video' ? (
                <video
                  key={previewAsset.id}
                  controls
                  playsInline
                  preload="metadata"
                  src={api.withTokenQuery(previewAsset.fileUrl)}
                />
              ) : (
                <img
                  key={previewAsset.id}
                  src={api.withTokenQuery(previewAsset.fileUrl)}
                  alt={selectedTask?.prompt ?? previewAsset.fileName}
                />
              )
            ) : selectedTask?.actionRequired?.screenshotUrl ? (
              <img
                src={api.withTokenQuery(selectedTask.actionRequired.screenshotUrl)}
                alt="Browser window requiring manual action"
              />
            ) : (
              <div className="monitor-empty">
                <Film size={28} style={{ marginBottom: 10, opacity: 0.7 }} />
                <p style={{ margin: 0 }}>
                  {selectedTask
                    ? `Task ${selectedTask.id} is ${selectedTask.status.replace(/_/g, ' ')}. Generated videos and stills appear here automatically.`
                    : 'Submit a prompt on the left or invoke flow_create_task from your MCP agent to monitor results here.'}
                </p>
              </div>
            )}
          </div>

          {selectedTask && (
            <div className="monitor-meta">
              <div style={{ minWidth: 0, flex: 1 }}>
                <h3 style={{ marginBottom: 4 }}>{selectedTask.prompt}</h3>
                <p className="meta-text">
                  {selectedTask.workflow.replace(/_/g, ' ')} · {selectedTask.options.aspectRatio ?? '16:9'} ·{' '}
                  {selectedTask.options.model ?? 'auto'} · status {selectedTask.status.replace(/_/g, ' ')}
                  {previewAsset ? ` · ${formatBytes(previewAsset.bytes)} (${previewAsset.capturedVia})` : ''}
                </p>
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
                    className="btn btn-primary"
                    onClick={() => handleResume(selectedTask.id)}
                  >
                    <RotateCcw size={15} />
                    Resume task
                  </button>
                )}
                {(selectedTask.status === 'queued' ||
                  selectedTask.status === 'running' ||
                  selectedTask.status === 'downloading' ||
                  selectedTask.status === 'needs_user_action') && (
                  <button
                    type="button"
                    className="btn btn-danger"
                    onClick={() => handleCancel(selectedTask.id)}
                  >
                    <Square size={14} />
                    Cancel
                  </button>
                )}
                {previewAsset && (
                  <>
                    {desktop && (
                      <button
                        type="button"
                        className="btn"
                        onClick={() =>
                          void desktop.revealAsset(previewAsset.id).catch((err) => {
                            setFeedback({
                              kind: 'error',
                              text: err instanceof Error ? err.message : String(err),
                            });
                          })
                        }
                      >
                        <FolderOpen size={15} />
                        Show in Explorer
                      </button>
                    )}
                    <a
                      className="btn"
                      href={api.withTokenQuery(previewAsset.fileUrl)}
                      download={previewAsset.fileName}
                    >
                      <Download size={15} />
                      Download
                    </a>
                  </>
                )}
              </div>
            </div>
          )}

          {selectedTask && selectedTask.logs.length > 0 && (
            <div className="log-drawer">
              <div className="section-header" style={{ marginBottom: 8 }}>
                <h3>Execution log</h3>
                <span className="meta-text">{selectedTask.logs.length} entries</span>
              </div>
              <div className="log-list">
                {selectedTask.logs.map((entry, idx) => (
                  <div key={`${entry.ts}-${idx}`} className={`log-line ${entry.level}`}>
                    <span>{formatTime(entry.ts)}</span>
                    <span>{entry.step}</span>
                    <span>{entry.message}</span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </section>

        <section className="panel">
          <div className="panel-section" style={{ paddingBottom: 12 }}>
            <div className="section-header" style={{ marginBottom: 0 }}>
              <h2>Task queue</h2>
              <span className="meta-text">{tasks.length} tracked</span>
            </div>
          </div>

          {tasks.length === 0 ? (
            <div className="panel-section">
              <p className="meta-text">No Flow generations recorded yet.</p>
            </div>
          ) : (
            <div style={{ overflowX: 'auto' }}>
              <table className="task-table">
                <thead>
                  <tr>
                    <th>Status</th>
                    <th>Workflow</th>
                    <th>Prompt</th>
                    <th>Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {tasks.map((task) => (
                    <tr
                      key={task.id}
                      className={selectedTask?.id === task.id ? 'selected' : ''}
                      onClick={() => onSelectTask(task.id)}
                    >
                      <td>
                        <span className={`status-text ${task.status}`}>
                          {task.status.replace(/_/g, ' ')}
                        </span>
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }}>{task.workflow.replace(/_/g, ' ')}</td>
                      <td className="prompt-cell" title={task.prompt}>
                        {task.prompt}
                      </td>
                      <td style={{ whiteSpace: 'nowrap' }} className="meta-text">
                        {formatTime(task.updatedAt)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </div>
  );
}
