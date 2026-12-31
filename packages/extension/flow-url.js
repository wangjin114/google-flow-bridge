// Shared by the popup (activeTab) and the legacy content script.
function flowTabInfo(value) {
  let url;
  try { url = new URL(value); } catch { return; }
  if (url.protocol !== 'https:' || url.username || url.password) return;
  const legacy = url.origin === 'https://labs.google' &&
    /^\/fx\/(?:[\w-]+\/)?tools\/flow(?:\/|$)/.test(url.pathname);
  if (!legacy && url.origin !== 'https://flow.google.com' && url.origin !== 'https://flow.google') return;
  const tabUrl = url.origin + url.pathname;
  return { tabUrl, projectUrl: /\/project\/[^/]+/.test(url.pathname) ? tabUrl : undefined };
}
