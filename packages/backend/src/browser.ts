/// <reference lib="dom" />
import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { chromium, type Browser, type Locator, type Page } from 'playwright-core';
import {
  DEFAULT_SELECTOR_REGISTRY, FLOW_DEFAULT_URL, type ActionRequired, type BrowserBrand,
  type DomProbeResult, type LaunchProfileInput, type ProfileRecord, type SelectorRegistry, type SelectorStrategy,
} from '@flow-studio/protocol';
import { checkCdpPort, flowUrl, InputError } from './config.js';
import type { Store } from './store.js';

export function browserCandidates(brand: BrowserBrand, platform: NodeJS.Platform = process.platform, env: NodeJS.ProcessEnv = process.env): string[] {
  const choices = brand === 'auto'
    ? (platform === 'win32' ? (['edge', 'chrome'] as const) : (['chrome', 'edge'] as const))
    : ([brand] as const);
  const candidates: string[] = [];
  if (platform === 'win32') {
    const roots = [env.ProgramFiles, env['ProgramFiles(x86)'], env.LOCALAPPDATA].filter((v): v is string => Boolean(v));
    for (const choice of choices) {
      const exe = choice === 'edge' ? 'Microsoft/Edge/Application/msedge.exe' : 'Google/Chrome/Application/chrome.exe';
      for (const root of roots) candidates.push(path.join(root, exe));
    }
    return candidates;
  }
  if (platform === 'darwin') {
    const homeApps = path.join(homedir(), 'Applications');
    for (const choice of choices) {
      const rel = choice === 'edge'
        ? 'Microsoft Edge.app/Contents/MacOS/Microsoft Edge'
        : 'Google Chrome.app/Contents/MacOS/Google Chrome';
      candidates.push(path.join('/Applications', rel), path.join(homeApps, rel));
    }
    return candidates;
  }
  for (const choice of choices) {
    if (choice === 'edge') {
      candidates.push('/usr/bin/microsoft-edge', '/usr/bin/microsoft-edge-stable', '/usr/bin/microsoft-edge-beta');
    } else {
      candidates.push('/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium');
    }
  }
  return candidates;
}

export function discoverBrowser(brand: BrowserBrand) {
  if (process.env.FLOW_BROWSER_PATH) {
    const override = path.resolve(process.env.FLOW_BROWSER_PATH);
    if (!existsSync(override)) throw new InputError('FLOW_BROWSER_PATH does not exist', 503);
    return override;
  }
  for (const candidate of browserCandidates(brand)) {
    if (existsSync(candidate)) return candidate;
  }
  throw new InputError('Set FLOW_BROWSER_PATH to the Edge or Chrome executable', 503);
}

export function locatorFor(page: Page | Locator, strategy: SelectorStrategy) {
  switch (strategy.type) {
    case 'css': return page.locator('css=' + strategy.value);
    case 'xpath': return page.locator('xpath=' + strategy.value);
    case 'text': return page.getByText(strategy.value, { exact: strategy.exact });
    case 'role': return page.getByRole(strategy.role as Parameters<Page['getByRole']>[0], {
      name: strategy.nameRegex ? new RegExp(strategy.nameRegex, 'i') : strategy.name,
    });
  }
}

export async function resolveChain(page: Page, registry: SelectorRegistry, key: string, hidden = false, scope?: Locator) {
  const strategies = registry[key]?.strategies ?? [];
  for (const [index, strategy] of strategies.entries()) {
    try {
      // A CSS chain may include the overlay itself as an ancestor. Match it from
      // the document, then restrict the results to descendants of the open panel.
      const all = scope && strategy.type === 'css' && strategy.value.startsWith('.cdk-overlay-pane ')
        ? locatorFor(page, strategy).and(scope.locator('*'))
        : locatorFor(scope ?? page, strategy);
      const matches = hidden ? all : all.filter({ visible: true });
      const count = await matches.count();
      if (count) return { locator: matches.first(), all: matches, count, index, strategy };
    } catch {
      if (page.isClosed()) throw new InputError('Flow page closed', 503);
    }
  }
}

export function isFlow(url: string) {
  try { flowUrl(url); return true; } catch { return false; }
}
function safeUrl(page: Page) {
  const url = new URL(page.url());
  return url.origin + url.pathname;
}
export async function gate(page: Page, registry: SelectorRegistry): Promise<ActionRequired | undefined> {
  const browserUrl = safeUrl(page);
  const body = await page.locator('body').innerText({ timeout: 2000 }).catch(() => '');
  const indicator = async (key: string) => await resolveChain(page, DEFAULT_SELECTOR_REGISTRY, key)
    || (registry[key].strategies[0] !== DEFAULT_SELECTOR_REGISTRY[key].strategies[0] && await resolveChain(page, registry, key));
  if (/\/challenge\/|\/sorry\//i.test(browserUrl) ||
      /verify (?:that )?you(?: are human|[’']re human|r identity)|verify it[’']s you|2.step verification|two.factor authentication|人机验证|验证您的身份|两步验证|完成验证/i.test(body) ||
      await indicator('verification_challenge')) {
    return { reason: 'VERIFICATION_REQUIRED', message: 'Finish verification in the visible browser, then resume.', browserUrl };
  }
  if (/consent\.google\.|\/consent(?:\/|$)/i.test(browserUrl) ||
      (/terms of service|terms of use|服务条款|使用条款/i.test(body) &&
        await page.getByRole('button', { name: /accept|agree|同意|接受/i }).filter({ visible: true }).count()) ||
      /(?:agree to|accept|review) (?:the |our |google )?(?:updated )?terms|terms (?:of service )?(?:and conditions|consent)|同意.{0,12}(?:条款|协议)|接受.{0,8}条款/i.test(body)) {
    return { reason: 'TERMS_CONSENT_REQUIRED', message: 'Review the terms in the browser, then resume.', browserUrl };
  }
  if (/^https:\/\/flow\.google\.com\/about\/?$/.test(browserUrl) ||
      /^https:\/\/accounts\.google\./.test(browserUrl) || /sign in (?:again|to continue)|session (?:has )?expired|请重新登录/i.test(body)
      || await indicator('login_indicator')) {
    return { reason: 'LOGIN_REQUIRED', message: 'Sign in manually in the visible browser, then resume.', browserUrl };
  }
  if (!isFlow(page.url())) return { reason: 'MANUAL_INTERVENTION', message: 'Return the pinned tab to Google Flow, then resume.', browserUrl };
}

async function probe(port: number) {
  const response = await fetch('http://127.0.0.1:' + checkCdpPort(port) + '/json/version', {
    signal: AbortSignal.timeout(900), redirect: 'error',
  }).catch(() => undefined);
  if (!response) return;
  const info = await response.json().catch(() => null) as { webSocketDebuggerUrl?: string } | null;
  if (!response.ok || !info?.webSocketDebuggerUrl) throw new InputError('CDP port already in use', 409);
  const ws = new URL(info.webSocketDebuggerUrl);
  if (ws.protocol !== 'ws:' || !['127.0.0.1', 'localhost'].includes(ws.hostname) || Number(ws.port) !== port)
    throw new InputError('Invalid local CDP endpoint', 409);
  ws.hostname = '127.0.0.1';
  return ws.href;
}

export class BrowserManager {
  private readonly browsers = new Map<string, Browser>();
  private readonly children = new Map<string, ChildProcess>();
  private readonly pages = new Map<string, Page>();
  private readonly connecting = new Map<string, Promise<Page>>();
  constructor(readonly store: Store) {}

  private async connect(profile: ProfileRecord, input: LaunchProfileInput) {
    const { id, cdpPort, userDataDir } = profile;
    checkCdpPort(cdpPort, this.store.config.port);
    const openUrl = flowUrl(input.openUrl || FLOW_DEFAULT_URL);
    let browser = this.browsers.get(id);
    if (!browser?.isConnected()) {
      let endpoint = await probe(cdpPort);
      if (!endpoint) {
        if (!this.children.has(id)) {
          const child = spawn(discoverBrowser(input.browserBrand ?? profile.browserBrand), [
            '--user-data-dir=' + userDataDir, '--remote-debugging-port=' + cdpPort,
            '--no-first-run', '--no-default-browser-check', '--disable-background-mode',
            '--disable-features=msEdgeStartupBoost', '--disable-background-timer-throttling',
            '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', FLOW_DEFAULT_URL,
          ], { stdio: 'ignore', windowsHide: false });
          this.children.set(id, child);
          const forget = () => { if (this.children.get(id) === child) this.children.delete(id); };
          child.once('exit', forget).on('error', forget);
        }
        for (let n = 0; n < 50 && !endpoint && this.children.has(id); n++) {
          await delay(250);
          endpoint = await probe(cdpPort);
        }
      }
      if (!endpoint) throw new InputError('Local browser CDP did not start', 503);
      browser = await chromium.connectOverCDP(endpoint, { timeout: 10000, noDefaults: !this.children.has(id) });
      this.browsers.set(id, browser);
      browser.once('disconnected', () => {
        if (this.browsers.get(id) === browser) {
          this.browsers.delete(id);
          this.pages.delete(id);
          this.store.saveProfile({ ...this.store.profile(id), state: 'stopped', running: false, loggedIn: false,
            currentUrl: undefined, pageTitle: undefined, activeProjectUrl: undefined });
        }
      });
    }
    const context = browser.contexts()[0];
    if (!context) throw new InputError('No default browser context', 503);
    let page = this.pages.get(id);
    if (!page || page.isClosed()) {
      page = context.pages().find(p => isFlow(p.url()) && (!input.openUrl || safeUrl(p) === openUrl));
      if (!page) {
        page = await context.newPage();
        await page.goto(openUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
      }
      this.pages.set(id, page);
      page.once('close', () => {
        if (this.pages.get(id) !== page) return;
        this.pages.delete(id);
        this.store.saveProfile({ ...this.store.profile(id), state: 'error', loggedIn: false,
          currentUrl: undefined, pageTitle: undefined, activeProjectUrl: undefined, lastError: 'Flow tab closed' });
      });
    } else if (input.openUrl && safeUrl(page) !== openUrl && !(await gate(page, this.store.selectors()))) {
      await page.goto(openUrl, { waitUntil: 'domcontentloaded', timeout: 30000 });
    }
    return page;
  }

  async ensurePage(id: string, input: LaunchProfileInput = {}) {
    const current = this.connecting.get(id);
    if (current) return current;
    const started = this.connect(this.store.profile(id), input);
    this.connecting.set(id, started);
    try { return await started; } finally { this.connecting.delete(id); }
  }
  page(id: string) {
    this.store.profile(id);
    const page = this.pages.get(id);
    if (!page || page.isClosed()) throw new InputError('Launch the profile first', 409);
    return page;
  }

  async launchProfile(id: string, input: LaunchProfileInput = {}) {
    await this.ensurePage(id, input);
    // Flow's landing page can redirect after DOMContentLoaded. Only wait on launch.
    const deadline = Date.now() + 5000;
    let profile = await this.getProfileStatus(id);
    while (profile.state === 'launching' && Date.now() < deadline) {
      await delay(250);
      profile = await this.getProfileStatus(id);
    }
    return profile;
  }
  async stopProfile(id: string) {
    await this.connecting.get(id)?.catch(() => {});
    const browser = this.browsers.get(id);
    const child = this.children.get(id);
    this.pages.delete(id);
    this.browsers.delete(id);
    // For connectOverCDP, close releases the transport. Never send Browser.close to a shared endpoint.
    await browser?.close().catch(() => {});
    if (child?.pid && child.exitCode === null && !child.killed) {
      const exited = new Promise<void>(resolve => child.once('exit', () => resolve()));
      child.kill();
      await Promise.race([exited, delay(2000, undefined, { ref: false })]);
    }
    return this.getProfileStatus(id);
  }
  async shutdown() {
    const ids = new Set([...this.browsers.keys(), ...this.children.keys(), ...this.connecting.keys()]);
    await Promise.allSettled([...ids].map(id => this.stopProfile(id)));
  }
  async getProfileStatus(id: string): Promise<ProfileRecord> {
    const profile = this.store.profile(id);
    const page = this.pages.get(id);
    const running = !!this.browsers.get(id)?.isConnected();
    const action = page && !page.isClosed() ? await gate(page, this.store.selectors()) : undefined;
    const currentUrl = page && safeUrl(page);
    const loggedIn = !!page && !action && !!(await resolveChain(page, this.store.selectors(), 'prompt_input')
      || await resolveChain(page, this.store.selectors(), 'new_project_button') || currentUrl?.includes('/project/'));
    return { ...profile, running, loggedIn, currentUrl, lastError: undefined,
      state: !running ? 'stopped' : action?.reason === 'LOGIN_REQUIRED' ? 'needs_login'
        : action ? 'needs_verification' : loggedIn ? 'ready' : page ? 'launching' : 'error',
      pageTitle: await page?.title().catch(() => undefined),
      activeProjectUrl: isFlow(currentUrl ?? '') && currentUrl?.includes('/project/') ? currentUrl : undefined,
      updatedAt: new Date().toISOString() };
  }
  captureScreenshot(id: string) { return this.page(id).screenshot({ type: 'png', timeout: 5000 }); }

  async probeDom(id: string, key?: string, registry = this.store.selectors()): Promise<DomProbeResult> {
    const page = this.page(id);
    const status = await this.getProfileStatus(id);
    const selectors: DomProbeResult['selectors'] = [];
    const interactiveSummary: DomProbeResult['interactiveSummary'] = [];
    // Do not inspect account form fields or sample text from verification pages.
    if (isFlow(page.url()) && !['needs_login', 'needs_verification'].includes(status.state)) {
      for (const name of key ? [key] : Object.keys(registry)) {
        const hit = await resolveChain(page, registry, name, name === 'file_upload_input');
        selectors.push({ key: name, matched: !!hit, matchCount: hit?.count ?? 0,
          matchedStrategyIndex: hit?.index, matchedStrategy: hit && JSON.stringify(hit.strategy),
          sampleText: (await hit?.locator.textContent({ timeout: 500 }).catch(() => ''))?.trim().slice(0, 100) });
      }
      interactiveSummary.push(...await page.locator('button,a,input,textarea,[role],[contenteditable=true]').evaluateAll(
        nodes => nodes.slice(0, 100).map(node => ({
          tag: node.tagName.toLowerCase(), role: node.getAttribute('role') ?? undefined,
          ariaLabel: node.getAttribute('aria-label') ?? undefined, testId: node.getAttribute('data-testid') ?? undefined,
          placeholder: node.getAttribute('placeholder') ?? undefined,
          text: node.matches('button,a') ? node.textContent?.trim().slice(0, 100) : undefined,
        }))));
    }
    return { profileId: id, url: safeUrl(page), title: status.pageTitle ?? '', loggedIn: status.loggedIn,
      challengeDetected: status.state === 'needs_verification', timestamp: new Date().toISOString(),
      screenshotUrl: '/api/v1/diagnostics/screenshot?profileId=' + id, selectors, interactiveSummary };
  }
}
