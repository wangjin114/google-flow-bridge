import { z } from 'zod';

export const FLOW_DEFAULT_URL = 'https://flow.google.com/';
export const DEFAULT_DAEMON_PORT = 9345;
export const DEFAULT_CDP_PORT = 9344;
export const FORBIDDEN_CDP_PORTS = [9333] as const;

export const WorkflowTypeSchema = z.enum([
  'text_to_video',
  'frames_to_video',
  'ingredients_to_video',
  'create_image',
]);
export type WorkflowType = z.infer<typeof WorkflowTypeSchema>;

export const AspectRatioSchema = z.enum(['16:9', '9:16', '1:1']);
export type AspectRatio = z.infer<typeof AspectRatioSchema>;

export const FlowModelSchema = z.enum([
  'auto',
  'omni_1_2_flash',
  'veo_3_1_lite',
  'nano_banana_3',
  'nano_banana_2_1',
  'nano_banana_2_lite',
  'veo_3_1_fast',
  'veo_3_1_quality',
  'veo_3_fast',
  'veo_3_quality',
  'veo_2_fast',
  'veo_2_quality',
  'imagen_4',
  'nano_banana',
]);
export type FlowModel = z.infer<typeof FlowModelSchema>;

export const IMAGE_FLOW_MODELS: readonly FlowModel[] = [
  'auto',
  'nano_banana_3',
  'nano_banana_2_1',
  'nano_banana_2_lite',
  'imagen_4',
  'nano_banana',
] as const;

export const VIDEO_FLOW_MODELS: readonly FlowModel[] = [
  'auto',
  'omni_1_2_flash',
  'veo_3_1_lite',
  'veo_3_1_fast',
  'veo_3_1_quality',
  'veo_3_fast',
  'veo_3_quality',
  'veo_2_fast',
  'veo_2_quality',
] as const;

export const TaskStatusSchema = z.enum([
  'queued',
  'running',
  'needs_user_action',
  'downloading',
  'succeeded',
  'failed',
  'canceled',
]);
export type TaskStatus = z.infer<typeof TaskStatusSchema>;

export const ErrorCodeSchema = z.enum([
  'AUTH_REQUIRED',
  'CAPTCHA_REQUIRED',
  'POLICY_REJECTED',
  'QUOTA_EXHAUSTED',
  'SELECTOR_NOT_FOUND',
  'CDP_DISCONNECTED',
  'DOWNLOAD_FAILED',
  'TIMEOUT',
  'INVALID_INPUT',
  'INTERNAL_ERROR',
]);
export type ErrorCode = z.infer<typeof ErrorCodeSchema>;

export const UserActionReasonSchema = z.enum([
  'LOGIN_REQUIRED',
  'VERIFICATION_REQUIRED',
  'TERMS_CONSENT_REQUIRED',
  'MANUAL_INTERVENTION',
]);
export type UserActionReason = z.infer<typeof UserActionReasonSchema>;

export const BrowserBrandSchema = z.enum(['auto', 'edge', 'chrome']);
export type BrowserBrand = z.infer<typeof BrowserBrandSchema>;

export const ProfileStateSchema = z.enum([
  'stopped',
  'launching',
  'needs_login',
  'needs_verification',
  'ready',
  'error',
]);
export type ProfileState = z.infer<typeof ProfileStateSchema>;

export const ProfileRecordSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  label: z.string().min(1).max(80),
  browserBrand: BrowserBrandSchema.default('auto'),
  cdpPort: z.number().int().min(1024).max(65535),
  userDataDir: z.string().min(1),
  state: ProfileStateSchema,
  running: z.boolean(),
  loggedIn: z.boolean(),
  currentUrl: z.string().optional(),
  pageTitle: z.string().optional(),
  activeProjectUrl: z.string().optional(),
  lastError: z.string().optional(),
  updatedAt: z.string(),
});
export type ProfileRecord = z.infer<typeof ProfileRecordSchema>;

export const CreateProfileInputSchema = z.object({
  id: z.string().min(1).max(64).regex(/^[a-zA-Z0-9_-]+$/),
  label: z.string().min(1).max(80),
  browserBrand: BrowserBrandSchema.optional().default('auto'),
  cdpPort: z.number().int().min(1024).max(65535).optional(),
});
export type CreateProfileInput = z.infer<typeof CreateProfileInputSchema>;

export const LaunchProfileInputSchema = z.object({
  browserBrand: BrowserBrandSchema.optional(),
  openUrl: z.string().url().optional(),
});
export type LaunchProfileInput = z.infer<typeof LaunchProfileInputSchema>;

export const TaskInputsSchema = z.object({
  startFramePath: z.string().min(1).optional(),
  endFramePath: z.string().min(1).optional(),
  ingredientPaths: z.array(z.string().min(1)).max(4).optional(),
  projectUrl: z.string().url().optional(),
});
export type TaskInputs = z.infer<typeof TaskInputsSchema>;

export const TaskOptionsSchema = z.object({
  model: FlowModelSchema.optional().default('auto'),
  aspectRatio: AspectRatioSchema.optional().default('16:9'),
  outputCount: z.number().int().min(1).max(4).optional().default(1),
  timeoutSec: z.number().int().min(30).max(1800).optional().default(420),
  autoDownload: z.boolean().optional().default(true),
  removeLogo: z.boolean().optional(),
});
export type TaskOptions = z.infer<typeof TaskOptionsSchema>;

export const LogoStateSchema = z.enum(['pending', 'removed', 'none', 'failed']);
export type LogoState = z.infer<typeof LogoStateSchema>;

export const DaemonSettingsSchema = z.object({
  removeLogo: z.boolean().default(true),
});
export type DaemonSettings = z.infer<typeof DaemonSettingsSchema>;

export const UpdateDaemonSettingsInputSchema = z.object({
  removeLogo: z.boolean().optional(),
});
export type UpdateDaemonSettingsInput = z.infer<typeof UpdateDaemonSettingsInputSchema>;

export const DaemonSettingsResponseSchema = z.object({
  settings: DaemonSettingsSchema,
  capabilities: z.object({
    logoRemovalAvailable: z.boolean(),
  }),
});
export type DaemonSettingsResponse = z.infer<typeof DaemonSettingsResponseSchema>;

export const CreateTaskInputSchema = z.object({
  profileId: z.string().min(1).max(64).optional().default('default'),
  workflow: WorkflowTypeSchema,
  prompt: z.string().min(1).max(4000),
  inputs: TaskInputsSchema.optional().default({}),
  options: TaskOptionsSchema.optional().default({
    model: 'auto',
    aspectRatio: '16:9',
    outputCount: 1,
    timeoutSec: 420,
    autoDownload: true,
  }),
});
export type CreateTaskInput = z.infer<typeof CreateTaskInputSchema>;

export const MediaAssetSchema = z.object({
  id: z.string().min(1),
  taskId: z.string().min(1),
  kind: z.enum(['video', 'image']),
  mimeType: z.string().min(1),
  fileName: z.string().min(1),
  filePath: z.string().min(1),
  metadataPath: z.string().min(1),
  fileUrl: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  sha256: z.string().min(1),
  width: z.number().int().positive().optional(),
  height: z.number().int().positive().optional(),
  durationSec: z.number().positive().optional(),
  capturedVia: z.enum(['network_url', 'playwright_download', 'cdp_body']),
  prompt: z.string().optional(),
  workflow: WorkflowTypeSchema.optional(),
  logoState: LogoStateSchema.optional(),
  logoNote: z.string().optional(),
  logoAttempts: z.number().int().nonnegative().optional(),
  originalFileName: z.string().min(1).optional(),
  originalFilePath: z.string().min(1).optional(),
  originalFileUrl: z.string().min(1).optional(),
  originalBytes: z.number().int().nonnegative().optional(),
  originalSha256: z.string().min(1).optional(),
  createdAt: z.string(),
});
export type MediaAsset = z.infer<typeof MediaAssetSchema>;

export const TaskLogEntrySchema = z.object({
  ts: z.string(),
  level: z.enum(['info', 'warn', 'error']),
  step: z.string(),
  message: z.string(),
});
export type TaskLogEntry = z.infer<typeof TaskLogEntrySchema>;

export const ActionRequiredSchema = z.object({
  reason: UserActionReasonSchema,
  message: z.string(),
  screenshotUrl: z.string().optional(),
  browserUrl: z.string().optional(),
});
export type ActionRequired = z.infer<typeof ActionRequiredSchema>;

export const TaskErrorSchema = z.object({
  code: ErrorCodeSchema,
  message: z.string(),
  retryable: z.boolean(),
});
export type TaskError = z.infer<typeof TaskErrorSchema>;

export const TaskRecordSchema = z.object({
  id: z.string().min(1),
  profileId: z.string().min(1),
  workflow: WorkflowTypeSchema,
  status: TaskStatusSchema,
  prompt: z.string(),
  inputs: TaskInputsSchema,
  options: TaskOptionsSchema,
  projectUrl: z.string().optional(),
  remoteJobId: z.string().optional(),
  progressMessage: z.string().optional(),
  assets: z.array(MediaAssetSchema),
  logs: z.array(TaskLogEntrySchema),
  actionRequired: ActionRequiredSchema.optional(),
  error: TaskErrorSchema.optional(),
  createdAt: z.string(),
  updatedAt: z.string(),
});
export type TaskRecord = z.infer<typeof TaskRecordSchema>;

export const UploadRecordSchema = z.object({
  uploadId: z.string().min(1),
  fileName: z.string().min(1),
  filePath: z.string().min(1),
  mimeType: z.string().min(1),
  bytes: z.number().int().positive(),
  previewUrl: z.string().min(1),
});
export type UploadRecord = z.infer<typeof UploadRecordSchema>;

export const SelectorStrategySchema = z.union([
  z.object({ type: z.literal('css'), value: z.string().min(1) }),
  z.object({
    type: z.literal('role'),
    role: z.string().min(1),
    name: z.string().optional(),
    nameRegex: z.string().optional(),
  }),
  z.object({
    type: z.literal('text'),
    value: z.string().min(1),
    exact: z.boolean().optional(),
  }),
  z.object({ type: z.literal('xpath'), value: z.string().min(1) }),
]);
export type SelectorStrategy = z.infer<typeof SelectorStrategySchema>;

export const SelectorChainSchema = z.object({
  key: z.string().min(1),
  description: z.string().min(1),
  required: z.boolean().default(false),
  strategies: z.array(SelectorStrategySchema).min(1),
});
export type SelectorChain = z.infer<typeof SelectorChainSchema>;

export const SelectorRegistrySchema = z.record(z.string(), SelectorChainSchema);
export type SelectorRegistry = z.infer<typeof SelectorRegistrySchema>;

export const SelectorOverridesSchema = z.record(
  z.string(),
  z.array(SelectorStrategySchema).min(1)
);
export type SelectorOverrides = z.infer<typeof SelectorOverridesSchema>;

export const PatchSelectorsInputSchema = z.object({
  overrides: SelectorOverridesSchema,
  validate: z.boolean().optional().default(false),
  profileId: z.string().optional().default('default'),
});
export type PatchSelectorsInput = z.infer<typeof PatchSelectorsInputSchema>;

export const DomProbeSelectorResultSchema = z.object({
  key: z.string(),
  matched: z.boolean(),
  matchedStrategyIndex: z.number().int().nonnegative().optional(),
  matchedStrategy: z.string().optional(),
  matchCount: z.number().int().nonnegative(),
  sampleText: z.string().optional(),
});
export type DomProbeSelectorResult = z.infer<typeof DomProbeSelectorResultSchema>;

export const InteractiveElementSummarySchema = z.object({
  tag: z.string(),
  role: z.string().optional(),
  ariaLabel: z.string().optional(),
  text: z.string().optional(),
  testId: z.string().optional(),
  placeholder: z.string().optional(),
});
export type InteractiveElementSummary = z.infer<typeof InteractiveElementSummarySchema>;

export const DomProbeResultSchema = z.object({
  profileId: z.string(),
  url: z.string(),
  title: z.string(),
  loggedIn: z.boolean(),
  challengeDetected: z.boolean(),
  timestamp: z.string(),
  screenshotUrl: z.string().optional(),
  selectors: z.array(DomProbeSelectorResultSchema),
  interactiveSummary: z.array(InteractiveElementSummarySchema),
});
export type DomProbeResult = z.infer<typeof DomProbeResultSchema>;

export const ExtensionHeartbeatSchema = z.object({
  tabUrl: z.string().url(),
  title: z.string().max(300),
  loggedIn: z.boolean(),
  projectUrl: z.string().url().optional(),
  detectedKeys: z.array(z.string()).default([]),
  extensionVersion: z.string().optional(),
  timestamp: z.string().optional(),
});
export type ExtensionHeartbeat = z.infer<typeof ExtensionHeartbeatSchema>;

export const HealthResponseSchema = z.object({
  ok: z.boolean(),
  version: z.string(),
  uptimeSec: z.number().nonnegative(),
  port: z.number().int(),
  dataDir: z.string(),
  authRequired: z.boolean(),
  defaultProfileId: z.string(),
  activeTasks: z.number().int().nonnegative(),
  logoRemovalAvailable: z.boolean().optional(),
  profilesSummary: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      state: ProfileStateSchema,
      running: z.boolean(),
      loggedIn: z.boolean(),
      cdpPort: z.number().int(),
    })
  ),
});
export type HealthResponse = z.infer<typeof HealthResponseSchema>;

export const SseEventTypeSchema = z.enum([
  'daemon.ready',
  'profile.updated',
  'profile.deleted',
  'task.created',
  'task.updated',
  'task.needs_user_action',
  'task.completed',
  'task.failed',
  'task.canceled',
  'task.deleted',
  'asset.updated',
  'asset.deleted',
  'settings.updated',
  'selector.degraded',
  'extension.heartbeat',
]);
export type SseEventType = z.infer<typeof SseEventTypeSchema>;

export const SseEventSchema = z.object({
  id: z.string(),
  type: SseEventTypeSchema,
  timestamp: z.string(),
  data: z.record(z.string(), z.unknown()),
});
export type SseEvent = z.infer<typeof SseEventSchema>;

export const McpConfigResponseSchema = z.object({
  daemonUrl: z.string(),
  dataDir: z.string(),
  mcpEntryPath: z.string(),
  cliEntryPath: z.string(),
  snippets: z.object({
    t3Code: z.record(z.string(), z.unknown()),
    claudeDesktop: z.record(z.string(), z.unknown()),
    codexToml: z.string(),
  }),
});
export type McpConfigResponse = z.infer<typeof McpConfigResponseSchema>;
