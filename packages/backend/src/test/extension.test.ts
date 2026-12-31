import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { discoverBrowser } from '../browser.js';

test('extension manifest covers flow.google.com host permissions and content scripts', () => {
  const manifestPath = path.resolve(import.meta.dirname, '../../../extension/manifest.json');
  const manifest = JSON.parse(readFileSync(manifestPath, 'utf8')) as {
    version: string;
    host_permissions: string[];
    content_scripts: Array<{ matches: string[] }>;
  };
  assert.equal(manifest.version, '0.2.0');
  assert.ok(manifest.host_permissions.includes('https://flow.google.com/*'));
  assert.ok(manifest.content_scripts[0].matches.includes('https://flow.google.com/*'));
});

test('extension popup checks the active project again before queueing', { timeout: 30000 }, async t => {
  let executablePath: string;
  try { executablePath = discoverBrowser('auto'); }
  catch { return t.skip('No local Chrome or Edge available'); }
  const browser = await chromium.launch({
    executablePath,
    headless: true,
    args: ['--disable-background-networking', '--disable-sync', '--no-first-run'],
  });
  try {
    const page = await browser.newPage({ offline: true });
    await page.addInitScript(`
      window.activeUrl = 'https://flow.google.com/project/first';
      window.queued = [];
      window.chrome = window.chrome || {};
      window.chrome.tabs = { query: async () => [{ id: 1, url: window.activeUrl }] };
      window.chrome.storage = { local: { get: async () => ({ token: 'fixture' }) } };
      window.chrome.runtime = { sendMessage() {} };
      window.EventSource = class { addEventListener() {} close() {} };
      window.fetch = async (url, options) => {
        if (options?.method === 'POST') window.queued.push(JSON.parse(options.body));
        return Response.json({ tasks: [], task: { id: 'fixture' } });
      };
    `);
    await page.goto(pathToFileURL(path.resolve(import.meta.dirname, '../../../extension/popup.html')).href);
    await page.locator('#useProjectRow').waitFor({ timeout: 5000 });
    await page.fill('#promptInput', 'offline fixture');
    await page.evaluate("window.activeUrl = 'https://labs.google/fx/zh-CN/tools/flow/project/next?x=1#view'");
    await page.click('#submitBtn');
    await page.getByText(/active tab changed/).waitFor({ timeout: 2000 });
    assert.equal(await page.evaluate('window.queued.length'), 0);
    await page.click('#submitBtn');
    await page.getByText(/Queued task fixture/).waitFor({ timeout: 2000 });
    assert.equal(await page.evaluate('window.queued[0].inputs.projectUrl'), 'https://labs.google/fx/zh-CN/tools/flow/project/next');
    await page.selectOption('#workflowSelect', 'create_image');
    await page.selectOption('#modelSelect', 'nano_banana_3');
    await page.fill('#promptInput', 'snow globe');
    await page.click('#submitBtn');
    await page.getByText(/Queued task fixture/).waitFor({ timeout: 2000 });
    assert.equal(await page.evaluate('window.queued[1].options.model'), 'nano_banana_3');
    for (const url of ['https://flow.google.com.example/project/x', 'https://labs.google/fx/tools/flowing/project/x',
      'https://flow.google.com:8080/project/x', 'https://user@flow.google.com/project/x', 'https://flow.google.com/?q=/project/x'])
      assert.equal(await page.evaluate('flowTabInfo(' + JSON.stringify(url) + ')?.projectUrl'), undefined);
  } finally { await browser.close(); }
});
