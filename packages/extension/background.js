const DEFAULT_CONFIG = {
  daemonUrl: 'http://127.0.0.1:9345',
  token: '',
};

async function getConfig() {
  const stored = await chrome.storage.local.get(['daemonUrl', 'token']);
  return {
    daemonUrl: (stored.daemonUrl || DEFAULT_CONFIG.daemonUrl).replace(/\/+$/, ''),
    token: stored.token || '',
  };
}

async function daemonFetch(path, options = {}) {
  const { daemonUrl, token } = await getConfig();
  const headers = new Headers(options.headers || {});
  if (token) {
    headers.set('Authorization', `Bearer ${token}`);
  }
  if (options.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }
  const response = await fetch(`${daemonUrl}${path}`, {
    ...options,
    headers,
  });
  return response;
}

async function refreshBadge() {
  try {
    const { token } = await getConfig();
    if (!token) {
      await chrome.action.setBadgeText({ text: '' });
      return;
    }
    const res = await daemonFetch('/api/v1/tasks?limit=20');
    if (!res.ok) {
      await chrome.action.setBadgeText({ text: '!' });
      await chrome.action.setBadgeBackgroundColor({ color: '#b45309' });
      return;
    }
    const payload = await res.json();
    const tasks = Array.isArray(payload.tasks) ? payload.tasks : [];
    const needsAction = tasks.filter((t) => t.status === 'needs_user_action').length;
    const active = tasks.filter((t) => t.status === 'queued' || t.status === 'running' || t.status === 'downloading').length;

    if (needsAction > 0) {
      await chrome.action.setBadgeText({ text: 'ACT' });
      await chrome.action.setBadgeBackgroundColor({ color: '#d97706' });
    } else if (active > 0) {
      await chrome.action.setBadgeText({ text: String(active) });
      await chrome.action.setBadgeBackgroundColor({ color: '#0f766e' });
    } else {
      await chrome.action.setBadgeText({ text: '' });
    }
  } catch {
    await chrome.action.setBadgeText({ text: '' });
  }
}

chrome.runtime.onInstalled.addListener(() => {
  chrome.alarms.create('flow-bridge-badge', { periodInMinutes: 1 });
  refreshBadge();
});

chrome.alarms.onAlarm.addListener((alarm) => {
  if (alarm.name === 'flow-bridge-badge') {
    refreshBadge();
  }
});

chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
  if (message && message.type === 'FLOW_HEARTBEAT') {
    (async () => {
      try {
        const { token } = await getConfig();
        if (!token) {
          sendResponse({ ok: false, skipped: 'missing_token' });
          return;
        }
        const res = await daemonFetch('/api/v1/extension/heartbeat', {
          method: 'POST',
          body: JSON.stringify(message.payload),
        });
        sendResponse({ ok: res.ok });
      } catch (err) {
        sendResponse({ ok: false, error: String(err) });
      }
    })();
    return true;
  }

  if (message && message.type === 'REFRESH_BADGE') {
    refreshBadge().then(() => sendResponse({ ok: true }));
    return true;
  }

  return false;
});
