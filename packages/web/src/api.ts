import type {
  CreateProfileInput,
  CreateTaskInput,
  DaemonSettingsResponse,
  DomProbeResult,
  HealthResponse,
  LaunchProfileInput,
  McpConfigResponse,
  MediaAsset,
  ProfileRecord,
  SelectorOverrides,
  SelectorRegistry,
  SseEvent,
  TaskRecord,
  UpdateDaemonSettingsInput,
  UploadRecord,
} from '@flow-studio/protocol';

const TOKEN_STORAGE_KEY = 'flow_bridge_daemon_token';

export function resolveInitialToken(): string {
  const meta = document.querySelector('meta[name="flow-bridge-token"]');
  const metaValue = meta?.getAttribute('content')?.trim() ?? '';
  if (metaValue && !metaValue.includes('FLOW_BRIDGE_TOKEN')) {
    return metaValue;
  }
  const params = new URLSearchParams(window.location.search);
  const queryToken = params.get('token')?.trim();
  if (queryToken) {
    localStorage.setItem(TOKEN_STORAGE_KEY, queryToken);
    params.delete('token');
    const cleanSearch = params.toString();
    const cleanUrl = `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}${window.location.hash}`;
    window.history.replaceState(null, '', cleanUrl);
    return queryToken;
  }
  return localStorage.getItem(TOKEN_STORAGE_KEY) ?? '';
}

export function persistToken(token: string): void {
  const trimmed = token.trim();
  if (trimmed) {
    localStorage.setItem(TOKEN_STORAGE_KEY, trimmed);
  } else {
    localStorage.removeItem(TOKEN_STORAGE_KEY);
  }
}

export class FlowApiClient {
  private token: string;
  private baseUrl: string;

  constructor(token: string, baseUrl = '') {
    this.token = token;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  setToken(token: string): void {
    this.token = token.trim();
  }

  getToken(): string {
    return this.token;
  }

  withTokenQuery(path: string, versionTag?: string): string {
    const clean = path.startsWith('http') ? path : `${this.baseUrl}${path}`;
    const [base, existingQuery] = clean.split('?', 2);
    const params = new URLSearchParams(existingQuery ?? '');
    if (this.token) params.set('token', this.token);
    if (versionTag) params.set('v', versionTag);
    const qs = params.toString();
    return qs ? `${base}?${qs}` : base;
  }

  private async request<T>(path: string, init: RequestInit = {}, authenticated = true): Promise<T> {
    const headers = new Headers(init.headers ?? {});
    if (authenticated && this.token) {
      headers.set('Authorization', `Bearer ${this.token}`);
    }
    if (init.body && !(init.body instanceof FormData) && !headers.has('Content-Type')) {
      headers.set('Content-Type', 'application/json');
    }
    const response = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers,
    });
    const text = await response.text();
    let parsed: unknown = {};
    if (text) {
      try {
        parsed = JSON.parse(text);
      } catch {
        parsed = { error: text };
      }
    }
    if (!response.ok) {
      const errObj = parsed as { error?: string; message?: string };
      const message = errObj.error || errObj.message || `Request failed with status ${response.status}`;
      const error = new Error(message) as Error & { status?: number };
      error.status = response.status;
      throw error;
    }
    return parsed as T;
  }

  getHealth(): Promise<HealthResponse> {
    return this.request<HealthResponse>('/api/v1/health', {}, false);
  }

  getSettings(): Promise<DaemonSettingsResponse> {
    return this.request<DaemonSettingsResponse>('/api/v1/settings');
  }

  updateSettings(input: UpdateDaemonSettingsInput): Promise<DaemonSettingsResponse> {
    return this.request<DaemonSettingsResponse>('/api/v1/settings', {
      method: 'PUT',
      body: JSON.stringify(input),
    });
  }

  listProfiles(): Promise<{ profiles: ProfileRecord[] }> {
    return this.request<{ profiles: ProfileRecord[] }>('/api/v1/profiles');
  }

  createProfile(input: CreateProfileInput): Promise<{ profile: ProfileRecord }> {
    return this.request<{ profile: ProfileRecord }>('/api/v1/profiles', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  deleteProfile(profileId: string): Promise<{ ok: boolean; id: string }> {
    return this.request<{ ok: boolean; id: string }>(
      `/api/v1/profiles/${encodeURIComponent(profileId)}`,
      { method: 'DELETE' }
    );
  }

  launchProfile(
    profileId: string,
    input: LaunchProfileInput = {}
  ): Promise<{ profile: ProfileRecord; screenshotUrl?: string }> {
    return this.request<{ profile: ProfileRecord; screenshotUrl?: string }>(
      `/api/v1/profiles/${encodeURIComponent(profileId)}/launch`,
      {
        method: 'POST',
        body: JSON.stringify(input),
      }
    );
  }

  stopProfile(profileId: string): Promise<{ profile: ProfileRecord }> {
    return this.request<{ profile: ProfileRecord }>(
      `/api/v1/profiles/${encodeURIComponent(profileId)}/stop`,
      { method: 'POST' }
    );
  }

  probeProfileStatus(profileId: string): Promise<{ profile: ProfileRecord }> {
    return this.request<{ profile: ProfileRecord }>(
      `/api/v1/profiles/${encodeURIComponent(profileId)}/status`
    );
  }

  async uploadFile(file: File): Promise<UploadRecord> {
    const form = new FormData();
    form.append('file', file, file.name);
    return this.request<UploadRecord>('/api/v1/uploads', {
      method: 'POST',
      body: form,
    });
  }

  createTask(input: CreateTaskInput): Promise<{ task: TaskRecord }> {
    return this.request<{ task: TaskRecord }>('/api/v1/tasks', {
      method: 'POST',
      body: JSON.stringify(input),
    });
  }

  listTasks(params?: {
    status?: string;
    profileId?: string;
    q?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ tasks: TaskRecord[] }> {
    const qs = new URLSearchParams();
    if (params?.status) qs.set('status', params.status);
    if (params?.profileId) qs.set('profileId', params.profileId);
    if (params?.q) qs.set('q', params.q);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.offset) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request<{ tasks: TaskRecord[] }>(`/api/v1/tasks${suffix}`);
  }

  getTask(taskId: string): Promise<{ task: TaskRecord }> {
    return this.request<{ task: TaskRecord }>(`/api/v1/tasks/${encodeURIComponent(taskId)}`);
  }

  resumeTask(taskId: string): Promise<{ task: TaskRecord }> {
    return this.request<{ task: TaskRecord }>(`/api/v1/tasks/${encodeURIComponent(taskId)}/resume`, {
      method: 'POST',
    });
  }

  cancelTask(taskId: string): Promise<{ task: TaskRecord }> {
    return this.request<{ task: TaskRecord }>(`/api/v1/tasks/${encodeURIComponent(taskId)}/cancel`, {
      method: 'POST',
    });
  }

  retryTask(taskId: string): Promise<{ task: TaskRecord }> {
    return this.request<{ task: TaskRecord }>(`/api/v1/tasks/${encodeURIComponent(taskId)}/retry`, {
      method: 'POST',
    });
  }

  deleteTask(taskId: string): Promise<{ ok: boolean; id: string }> {
    return this.request<{ ok: boolean; id: string }>(
      `/api/v1/tasks/${encodeURIComponent(taskId)}`,
      { method: 'DELETE' }
    );
  }

  listAssets(params?: {
    kind?: 'video' | 'image';
    taskId?: string;
    q?: string;
    limit?: number;
    offset?: number;
  }): Promise<{ assets: MediaAsset[] }> {
    const qs = new URLSearchParams();
    if (params?.kind) qs.set('kind', params.kind);
    if (params?.taskId) qs.set('taskId', params.taskId);
    if (params?.q) qs.set('q', params.q);
    if (params?.limit) qs.set('limit', String(params.limit));
    if (params?.offset) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return this.request<{ assets: MediaAsset[] }>(`/api/v1/assets${suffix}`);
  }

  getAsset(assetId: string): Promise<{ asset: MediaAsset }> {
    return this.request<{ asset: MediaAsset }>(`/api/v1/assets/${encodeURIComponent(assetId)}`);
  }

  deleteAsset(assetId: string): Promise<{ ok: boolean; id: string }> {
    return this.request<{ ok: boolean; id: string }>(
      `/api/v1/assets/${encodeURIComponent(assetId)}`,
      { method: 'DELETE' }
    );
  }

  removeAssetLogo(assetId: string): Promise<{ asset: MediaAsset; queued: boolean }> {
    return this.request<{ asset: MediaAsset; queued: boolean }>(
      `/api/v1/assets/${encodeURIComponent(assetId)}/remove-logo`,
      { method: 'POST' }
    );
  }

  restoreAssetOriginal(assetId: string): Promise<{ asset: MediaAsset }> {
    return this.request<{ asset: MediaAsset }>(
      `/api/v1/assets/${encodeURIComponent(assetId)}/restore-original`,
      { method: 'POST' }
    );
  }

  probeDom(profileId: string, selectorKey?: string): Promise<DomProbeResult> {
    const qs = new URLSearchParams({ profileId });
    if (selectorKey) qs.set('selectorKey', selectorKey);
    return this.request<DomProbeResult>(`/api/v1/diagnostics/dom?${qs.toString()}`);
  }

  getSelectors(): Promise<{
    defaults: SelectorRegistry;
    overrides: SelectorOverrides;
    effective: SelectorRegistry;
  }> {
    return this.request('/api/v1/selectors');
  }

  saveSelectorOverrides(
    overrides: SelectorOverrides,
    validate: boolean,
    profileId: string
  ): Promise<{
    overrides: SelectorOverrides;
    effective: SelectorRegistry;
    probe?: DomProbeResult;
  }> {
    return this.request('/api/v1/selectors/overrides', {
      method: 'PUT',
      body: JSON.stringify({ overrides, validate, profileId }),
    });
  }

  resetSelectorOverrides(): Promise<{ overrides: SelectorOverrides; effective: SelectorRegistry }> {
    return this.request('/api/v1/selectors/overrides', { method: 'DELETE' });
  }

  getMcpConfig(): Promise<McpConfigResponse> {
    return this.request<McpConfigResponse>('/api/v1/mcp-config');
  }

  subscribeEvents(onEvent: (ev: SseEvent) => void, onError?: () => void): () => void {
    if (!this.token) {
      return () => {};
    }
    const url = this.withTokenQuery('/api/v1/events');
    const es = new EventSource(url);
    const eventTypes = [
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
    ] as const;

    const handler = (raw: MessageEvent) => {
      try {
        const parsed = JSON.parse(raw.data) as SseEvent;
        onEvent(parsed);
      } catch {
        // Ignore malformed ping frames
      }
    };

    for (const type of eventTypes) {
      es.addEventListener(type, handler as EventListener);
    }
    es.onerror = () => {
      onError?.();
    };

    return () => {
      es.close();
    };
  }
}
