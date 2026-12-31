(() => {
  function detectSnapshot() {
    const info = flowTabInfo(window.location.href);
    if (!info) return;
    const title = document.title || 'Google Flow';
    const detectedKeys = [];

    if (document.querySelector('textarea, [contenteditable="true"][role="textbox"], div.ProseMirror[contenteditable="true"]')) {
      detectedKeys.push('prompt_input');
    }
    if (document.querySelector('input[type="file"]')) {
      detectedKeys.push('file_upload_input');
    }
    if (document.querySelector('video')) {
      detectedKeys.push('result_video');
    }
    if (document.querySelector('img[src*="storage.googleapis.com"], img[src*="googleusercontent.com"]')) {
      detectedKeys.push('result_image');
    }
    if (document.querySelector('iframe[src*="recaptcha"]')) {
      detectedKeys.push('verification_challenge');
    }

    const buttons = Array.from(document.querySelectorAll('button, a'));
    const hasSignIn = buttons.some((el) => {
      const label = (el.textContent || el.getAttribute('aria-label') || '').trim().toLowerCase();
      return label === 'sign in' || label === 'log in' || label === '登录';
    });

    const loggedIn = !hasSignIn && !!(info.projectUrl || detectedKeys.includes('prompt_input'));

    return {
      ...info,
      title,
      loggedIn,
      detectedKeys,
      extensionVersion: chrome.runtime.getManifest().version,
      timestamp: new Date().toISOString(),
    };
  }

  function sendHeartbeat() {
    try {
      const snapshot = detectSnapshot();
      if (!snapshot) return;
      chrome.runtime.sendMessage({ type: 'FLOW_HEARTBEAT', payload: snapshot }, () => {
        void chrome.runtime.lastError;
      });
    } catch {
      // Ignore transient unloading errors
    }
  }

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (message && message.type === 'GET_PAGE_SNAPSHOT') {
      sendResponse({ ok: true, snapshot: detectSnapshot() });
      return true;
    }
    return false;
  });

  setTimeout(sendHeartbeat, 2000);
  setInterval(sendHeartbeat, 30000);
})();
