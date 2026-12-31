const state = {
  daemonUrl: 'http://127.0.0.1:9345',
  token: '',
  currentProjectUrl: null,
  eventSource: null,
};

const els = {
  settingsPanel: document.getElementById('settingsPanel'),
  toggleSettingsBtn: document.getElementById('toggleSettingsBtn'),
  openStudioBtn: document.getElementById('openStudioBtn'),
  daemonUrlInput: document.getElementById('daemonUrlInput'),
  tokenInput: document.getElementById('tokenInput'),
  saveConfigBtn: document.getElementById('saveConfigBtn'),
  daemonStateText: document.getElementById('daemonStateText'),
  tabContextText: document.getElementById('tabContextText'),
  launchBrowserBtn: document.getElementById('launchBrowserBtn'),
  taskForm: document.getElementById('taskForm'),
  workflowSelect: document.getElementById('workflowSelect'),
  ratioSelect: document.getElementById('ratioSelect'),
  modelSelect: document.getElementById('modelSelect'),
  promptInput: document.getElementById('promptInput'),
  useProjectRow: document.getElementById('useProjectRow'),
  useCurrentProject: document.getElementById('useCurrentProject'),
  formMessage: document.getElementById('formMessage'),
  submitBtn: document.getElementById('submitBtn'),
  refreshTasksBtn: document.getElementById('refreshTasksBtn'),
  tasksList: document.getElementById('tasksList'),
};

const MODEL_CATALOG = {
  video: [
    ['auto', 'Auto (Flow default)'],
    ['omni_1_2_flash', 'Omni 1.2 Flash'],
    ['veo_3_1_lite', 'Veo 3.1 - Lite'],
    ['veo_3_1_fast', 'Veo 3.1 Fast'],
    ['veo_3_1_quality', 'Veo 3.1 Quality'],
  ],
  image: [
    ['auto', 'Auto (Flow default)'],
    ['nano_banana_3', 'Nano Banana 3'],
    ['nano_banana_2_1', 'Nano Banana 2.1'],
    ['nano_banana_2_lite', 'Nano Banana 2 Lite'],
    ['imagen_4', 'Imagen 4'],
  ],
};

function syncModelOptions() {
  if (!els.modelSelect) return;
  const list = els.workflowSelect.value === 'create_image' ? MODEL_CATALOG.image : MODEL_CATALOG.video;
  const current = els.modelSelect.value;
  els.modelSelect.innerHTML = '';
  for (const [value, label] of list) {
    const opt = document.createElement('option');
    opt.value = value;
    opt.textContent = label;
    els.modelSelect.appendChild(opt);
  }
  els.modelSelect.value = list.some(([value]) => value === current) ? current : 'auto';
}

function showMessage(text, isError = false) {
  els.formMessage.textContent = text;
  els.formMessage.style.color = isError ? '#ef4444' : '#e0a94c';
  els.formMessage.classList.toggle('hidden', !text);
}

async function apiRequest(path, options = {}) {
  const headers = new Headers(options.headers || {});
  if (state.token) {
    headers.set('Authorization', `Bearer ${state.token}`);
  }
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(`${state.daemonUrl}${path}`, {
    ...options,
    headers,
  });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw new Error(data.error || `HTTP ${response.status}`);
  }
  return data;
}

function normalizeLocalDaemonUrl(raw) {
  const parsed = new URL((raw || 'http://127.0.0.1:9345').trim());
  if (parsed.protocol !== 'http:' || (parsed.hostname !== '127.0.0.1' && parsed.hostname !== 'localhost')) {
    throw new Error('Daemon URL must use http://127.0.0.1 or http://localhost.');
  }
  return parsed.origin;
}

async function loadConfig() {
  const stored = await chrome.storage.local.get(['daemonUrl', 'token']);
  try {
    state.daemonUrl = normalizeLocalDaemonUrl(stored.daemonUrl || 'http://127.0.0.1:9345');
  } catch {
    state.daemonUrl = 'http://127.0.0.1:9345';
  }
  state.token = stored.token || '';
  els.daemonUrlInput.value = state.daemonUrl;
  els.tokenInput.value = state.token;
  if (!state.token) {
    els.settingsPanel.classList.remove('hidden');
  }
}

async function inspectActiveTab() {
  state.currentProjectUrl = null;
  els.useProjectRow.classList.add('hidden');
  try {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    const info = flowTabInfo(tab?.url);
    if (!info) {
      els.tabContextText.textContent = 'Open Google Flow in a tab to bind the active project.';
      return;
    }
    if (info.projectUrl) {
      state.currentProjectUrl = info.projectUrl;
      els.useProjectRow.classList.remove('hidden');
      els.tabContextText.textContent = 'Active Flow project detected.';
    } else {
      els.tabContextText.textContent = 'Open a Flow project to use its URL.';
    }
  } catch {
    els.tabContextText.textContent = '';
  }
}

async function refreshHealth() {
  try {
    const res = await fetch(`${state.daemonUrl}/api/v1/health`);
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const health = await res.json();
    const def = (health.profilesSummary || []).find((p) => p.id === health.defaultProfileId);
    const profileDesc = def ? `${def.state}${def.loggedIn ? ', signed in' : ''}` : 'idle';
    els.daemonStateText.textContent = `Daemon ready (${profileDesc})`;
  } catch {
    els.daemonStateText.textContent = 'Daemon offline. Open Flow Studio or run npm run daemon.';
  }
}

function renderTasks(tasks) {
  els.tasksList.innerHTML = '';
  if (!tasks.length) {
    const p = document.createElement('p');
    p.className = 'muted';
    p.textContent = 'No tasks yet.';
    els.tasksList.appendChild(p);
    return;
  }

  for (const task of tasks) {
    const card = document.createElement('div');
    card.className = 'task-item';

    const head = document.createElement('div');
    head.className = 'task-head';

    const workflow = document.createElement('span');
    workflow.textContent = task.workflow.replace(/_/g, ' ');

    const status = document.createElement('span');
    status.className = `task-status ${task.status}`;
    status.textContent = task.status.replace(/_/g, ' ');

    head.appendChild(workflow);
    head.appendChild(status);
    card.appendChild(head);

    const prompt = document.createElement('p');
    prompt.className = 'task-prompt';
    prompt.textContent = task.prompt;
    card.appendChild(prompt);

    if (task.actionRequired && task.actionRequired.message) {
      const warn = document.createElement('p');
      warn.className = 'message';
      warn.textContent = task.actionRequired.message;
      card.appendChild(warn);
    }

    const actions = document.createElement('div');
    actions.className = 'task-actions';

    if (task.status === 'needs_user_action') {
      const resumeBtn = document.createElement('button');
      resumeBtn.type = 'button';
      resumeBtn.className = 'link-btn';
      resumeBtn.textContent = 'Resume after sign-in';
      resumeBtn.addEventListener('click', async () => {
        try {
          await apiRequest(`/api/v1/tasks/${encodeURIComponent(task.id)}/resume`, { method: 'POST' });
          await refreshTasks();
        } catch (err) {
          showMessage(err.message || 'Failed to resume task.', true);
        }
      });
      actions.appendChild(resumeBtn);
    }

    if (
      task.status === 'queued' ||
      task.status === 'running' ||
      task.status === 'downloading' ||
      task.status === 'needs_user_action'
    ) {
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'link-btn';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', async () => {
        try {
          await apiRequest(`/api/v1/tasks/${encodeURIComponent(task.id)}/cancel`, { method: 'POST' });
          await refreshTasks();
        } catch (err) {
          showMessage(err.message || 'Failed to cancel task.', true);
        }
      });
      actions.appendChild(cancelBtn);
    }

    if (Array.isArray(task.assets) && task.assets.length > 0) {
      const asset = task.assets[0];
      const openBtn = document.createElement('button');
      openBtn.type = 'button';
      openBtn.className = 'link-btn';
      openBtn.textContent = `View ${asset.kind} in Studio`;
      openBtn.addEventListener('click', () => {
        chrome.tabs.create({ url: state.daemonUrl });
      });
      actions.appendChild(openBtn);
    }

    if (actions.childElementCount > 0) {
      card.appendChild(actions);
    }

    els.tasksList.appendChild(card);
  }
}

async function refreshTasks() {
  if (!state.token) {
    renderTasks([]);
    return;
  }
  try {
    const data = await apiRequest('/api/v1/tasks?limit=12');
    renderTasks(Array.isArray(data.tasks) ? data.tasks : []);
    chrome.runtime.sendMessage({ type: 'REFRESH_BADGE' }, () => void chrome.runtime.lastError);
  } catch (err) {
    showMessage(`Auth or connection error: ${err.message}`, true);
  }
}

function connectEvents() {
  if (state.eventSource) {
    state.eventSource.close();
    state.eventSource = null;
  }
  if (!state.token) return;
  const url = `${state.daemonUrl}/api/v1/events?token=${encodeURIComponent(state.token)}`;
  const es = new EventSource(url);
  const onEvent = () => {
    refreshTasks();
    refreshHealth();
  };
  es.addEventListener('task.created', onEvent);
  es.addEventListener('task.updated', onEvent);
  es.addEventListener('task.needs_user_action', onEvent);
  es.addEventListener('task.completed', onEvent);
  es.addEventListener('task.failed', onEvent);
  es.addEventListener('task.canceled', onEvent);
  es.addEventListener('profile.updated', refreshHealth);
  state.eventSource = es;
}

els.toggleSettingsBtn.addEventListener('click', () => {
  els.settingsPanel.classList.toggle('hidden');
});

els.openStudioBtn.addEventListener('click', () => {
  chrome.tabs.create({ url: state.daemonUrl });
});

els.saveConfigBtn.addEventListener('click', async () => {
  try {
    state.daemonUrl = normalizeLocalDaemonUrl(els.daemonUrlInput.value);
  } catch (err) {
    showMessage(err.message, true);
    return;
  }
  state.token = els.tokenInput.value.trim();
  await chrome.storage.local.set({ daemonUrl: state.daemonUrl, token: state.token });
  els.settingsPanel.classList.add('hidden');
  showMessage('Connection saved.');
  await refreshHealth();
  await refreshTasks();
  connectEvents();
});

els.launchBrowserBtn.addEventListener('click', async () => {
  if (!state.token) {
    els.settingsPanel.classList.remove('hidden');
    showMessage('Paste your Flow Studio bearer token first.', true);
    return;
  }
  try {
    showMessage('Launching isolated Google Flow browser...');
    await apiRequest('/api/v1/profiles/default/launch', {
      method: 'POST',
      body: JSON.stringify({ browserBrand: 'auto' }),
    });
    await refreshHealth();
    showMessage('Google Flow browser is running.');
  } catch (err) {
    showMessage(err.message, true);
  }
});

els.refreshTasksBtn.addEventListener('click', () => {
  refreshHealth();
  refreshTasks();
});

els.workflowSelect.addEventListener('change', syncModelOptions);

els.taskForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!state.token) {
    els.settingsPanel.classList.remove('hidden');
    showMessage('Paste your Flow Studio bearer token first.', true);
    return;
  }
  const prompt = els.promptInput.value.trim();
  if (!prompt) return;

  els.submitBtn.disabled = true;
  showMessage('Queueing Google Flow job...');
  try {
    const inputs = {};
    if (state.currentProjectUrl && els.useCurrentProject.checked) {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (flowTabInfo(tab?.url)?.projectUrl !== state.currentProjectUrl) {
        await inspectActiveTab();
        throw new Error('The active tab changed. Review the project before submitting.');
      }
      inputs.projectUrl = state.currentProjectUrl;
    }
    const payload = {
      profileId: 'default',
      workflow: els.workflowSelect.value,
      prompt,
      inputs,
      options: {
        aspectRatio: els.ratioSelect.value,
        model: els.modelSelect?.value || 'auto',
        outputCount: 1,
        autoDownload: true,
      },
    };
    const result = await apiRequest('/api/v1/tasks', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    els.promptInput.value = '';
    showMessage(`Queued task ${result.task.id}.`);
    await refreshTasks();
  } catch (err) {
    showMessage(err.message, true);
  } finally {
    els.submitBtn.disabled = false;
  }
});

window.addEventListener('unload', () => {
  if (state.eventSource) {
    state.eventSource.close();
  }
});

(async () => {
  syncModelOptions();
  await loadConfig();
  await Promise.all([refreshHealth(), inspectActiveTab()]);
  await refreshTasks();
  connectEvents();
})();
