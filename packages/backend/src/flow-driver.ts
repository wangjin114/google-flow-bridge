import { setTimeout as delay } from 'node:timers/promises';
import type { Locator, Page } from 'playwright-core';
import type {
  ActionRequired, DomProbeResult, ErrorCode, LaunchProfileInput, MediaAsset, ProfileRecord,
  SelectorRegistry, TaskRecord,
} from '@flow-studio/protocol';
import { BrowserManager, gate, isFlow, resolveChain } from './browser.js';
import { flowUrl } from './config.js';
import { digest, downloadBytes, elementBytes, networkBytes, watchMedia, writeAsset, detectMime } from './media-capture.js';
import type { Store } from './store.js';

export class PauseRequired extends Error {
  constructor(readonly action: ActionRequired) { super(action.message); }
}
export class DriverError extends Error {
  constructor(readonly code: ErrorCode, message: string, readonly retryable = false) { super(message); }
}
export interface Execution {
  signal: AbortSignal;
  progress(message: string, changes?: Partial<Pick<TaskRecord, 'status' | 'projectUrl' | 'assets'>>): void;
}
export interface FlowDriver {
  launchProfile(id: string, input?: LaunchProfileInput): Promise<ProfileRecord>;
  stopProfile(id: string): Promise<ProfileRecord>;
  getProfileStatus(id: string): Promise<ProfileRecord>;
  probeDom(id: string, key?: string, registry?: SelectorRegistry): Promise<DomProbeResult>;
  captureScreenshot(id: string): Promise<Buffer>;
  executeTask(task: TaskRecord, execution: Execution): Promise<MediaAsset[]>;
  shutdown?(): Promise<void>;
}

async function results(page: Page, registry: SelectorRegistry, key: string) {
  const found = await resolveChain(page, registry, key);
  if (!found) return [];
  const items = await found.all.evaluateAll(nodes => {
    const allTiles = Array.from(document.querySelectorAll('flow-grid-tile-container'));
    return nodes.map((node, index) => {
      const tile = node.closest('flow-grid-tile-container');
      const tileIndex = tile ? allTiles.indexOf(tile) : -1;
      const video = node.tagName === 'SOURCE' ? node.closest('video')
        : node.tagName === 'VIDEO' ? node as HTMLVideoElement : null;
      if (video) {
        const source = node.tagName === 'SOURCE' ? (node as HTMLSourceElement).src : '';
        return {
          index,
          tileIndex,
          isVideo: true,
          url: video.currentSrc || video.src || source,
          size: Math.max(video.videoWidth, video.videoHeight),
        };
      }
      const img = node as HTMLImageElement;
      return {
        index,
        tileIndex,
        isVideo: false,
        url: img.currentSrc || img.src,
        size: Math.max(img.naturalWidth, img.naturalHeight),
      };
    });
  });
  const valid = items
    .filter(item => item.url && item.size >= 256)
    .map(item => ({
      ...item,
      locator: found.all.nth(item.index),
      tile: item.tileIndex >= 0 ? page.locator('flow-grid-tile-container').nth(item.tileIndex) : undefined,
    }));
  const deduped: typeof valid = [];
  const byTile = new Map<number, number>();
  for (const item of valid) {
    if (item.tileIndex < 0) {
      deduped.push(item);
      continue;
    }
    const existingIdx = byTile.get(item.tileIndex);
    if (existingIdx === undefined) {
      byTile.set(item.tileIndex, deduped.length);
      deduped.push(item);
    } else if (item.isVideo && !deduped[existingIdx].isVideo) {
      deduped[existingIdx] = item;
    }
  }
  return deduped;
}

export class PlaywrightFlowDriver extends BrowserManager implements FlowDriver {
  constructor(store: Store) { super(store); }

  async executeTask(task: TaskRecord, execution: Execution) {
    const { signal, progress } = execution;
    const { profileId, inputs, options, workflow } = task;
    const registry = this.store.selectors();
    const page = await this.ensurePage(profileId, { openUrl: task.projectUrl });
    this.store.saveProfile(await this.getProfileStatus(profileId));
    const check = async () => {
      signal.throwIfAborted();
      if (page.isClosed()) throw new DriverError('CDP_DISCONNECTED', 'Flow tab closed', true);
      const action = await gate(page, registry);
      if (action) throw new PauseRequired(action);
      const alert = await resolveChain(page, registry, 'error_toast');
      const text = (await alert?.all.allTextContents())?.join(' ') ?? '';
      if (/policy|safety|not allowed|violat|blocked prompt|restricted content|政策|违规|无法生成此内容/i.test(text))
        throw new DriverError('POLICY_REJECTED', 'Flow rejected this request under its content policy');
      if (/out of credits|credit limit|not enough credits|insufficient credits|quota|额度不足|配额|积分不足/i.test(text)
          || await resolveChain(page, registry, 'quota_banner'))
        throw new DriverError('QUOTA_EXHAUSTED', 'Flow credits or quota exhausted');
      signal.throwIfAborted();
    };
    const find = async (name: string) => (await resolveChain(page, registry, name))?.locator;
    const required = async (name: string, timeout = 8000) => {
      const end = Date.now() + timeout;
      do {
        await check();
        const hit = await resolveChain(page, registry, name);
        if (hit) return hit.locator;
        await delay(250, undefined, { signal });
      } while (Date.now() < end);
      throw new DriverError('SELECTOR_NOT_FOUND', 'Missing Flow control: ' + name, true);
    };
    const click = async (locator: Locator) => {
      await check();
      await locator.click({ timeout: 5000 });
    };
    const panes = page.locator('.cdk-overlay-pane').filter({ visible: true });
    const dismiss = async () => {
      await check();
      await page.keyboard.press('Escape');
      await panes.first().waitFor({ state: 'hidden', timeout: 2500 });
    };
    const chooseFile = async (button: Locator) => {
      await check();
      const [chooser] = await Promise.all([
        page.waitForEvent('filechooser', { timeout: 2000 }).catch(() => undefined),
        button.click({ timeout: 2000 }),
      ]);
      await check();
      return chooser;
    };
    const upload = async (triggerKey: string, files: string[], offset = 0) => {
      for (let i = 0; i < files.length;) {
        const trigger = await find(triggerKey);
        let chooser = trigger && await chooseFile(trigger);
        if (trigger && !chooser && await panes.count()) {
          const uploadButton = await resolveChain(page, registry, 'upload_media_button', false, panes.last());
          if (uploadButton) chooser = await chooseFile(uploadButton.locator);
        }
        await check();
        if (chooser) {
          const batch = chooser.isMultiple() ? files.slice(i) : [files[i]];
          await chooser.setFiles(batch, { timeout: 10000 });
          i += batch.length;
        } else {
          const input = await resolveChain(page, registry, 'file_upload_input', true);
          if (!input) throw new DriverError('SELECTOR_NOT_FOUND', 'Missing file input: ' + triggerKey, true);
          const field = input.all.nth(Math.min(offset + i, input.count - 1));
          const multiple = await field.evaluate(node => (node as HTMLInputElement).multiple);
          const batch = multiple ? files.slice(i) : [files[i]];
          await field.setInputFiles(batch, { timeout: 10000 });
          i += batch.length;
        }
        if (await panes.count()) {
          await panes.first().waitFor({ state: 'hidden', timeout: 600 }).catch(() => {});
          if (await panes.count()) await dismiss();
        }
      }
    };
    const selected = (item: Locator) => item.evaluate(el =>
      el.matches('[aria-checked="true"], [aria-selected="true"]'), undefined, { timeout: 4000 });
    const toggle = async (item: Locator) => {
      if (!await selected(item)) await click(item);
    };
    const menuChoice = async (pattern: RegExp, model: boolean, material: boolean) => {
      const roles = '[role="menuitem"], [role="menuitemradio"], [role="option"]';
      const scope = material ? panes.last() : page.locator(
        '[role="listbox"], [role="menu"], [role="dialog"], [data-radix-popper-content-wrapper]'
      ).filter({ visible: true });
      const choices = scope.locator(roles).filter({ visible: true, hasText: pattern });
      if (!material) {
        const fallback = page.getByRole('option', { name: pattern }).or(page.getByRole('menuitem', { name: pattern }))
          .or(page.getByRole('menuitemradio', { name: pattern }));
        await click(choices.or(scope.getByText(pattern)).or(fallback).filter({ visible: true }).first());
        return;
      }
      const item = choices.first();
      await item.waitFor({ state: 'visible', timeout: 4000 });
      if (model && await item.evaluate(el => el.matches('[aria-haspopup="menu"],.mat-mdc-menu-trigger'))) {
        // Pin the parent before hovering: the newest pane changes when the child menu opens.
        const depth = await panes.count();
        const parent = panes.nth(depth - 1).locator(roles).filter({ visible: true, hasText: pattern }).first();
        const children = panes.nth(depth).locator(roles).filter({ visible: true });
        await parent.hover({ timeout: 3000 });
        await children.first().waitFor({ state: 'visible', timeout: 800 }).catch(() => {});
        if (await children.count()) {
          const match = children.filter({ hasText: pattern });
          await click((await match.count() ? match : children).first());
        } else await click(parent);
      } else await click(item);
      await panes.nth(1).waitFor({ state: 'hidden', timeout: 2500 });
    };
    const settings = async (panel?: Locator) => {
      const button = panel ? undefined : await find('settings_button');
      if (button) await click(button);
      const material = !!panel && await panel.evaluate(el => el.matches('.cdk-overlay-pane'));
      const select = async (key: string, pattern: RegExp, optional: boolean) => {
        if (panel) {
          const choices = panel.locator('[role="tab"],[role="radio"],[role="menuitemradio"],button:not([aria-haspopup])')
            .filter({ hasText: pattern, visible: true });
          if (await choices.count()) {
            await toggle(choices.first());
            return;
          }
        }
        const control = (await resolveChain(page, registry, key, false, panel))?.locator;
        if (!control && optional) return;
        if (!control) throw new DriverError('SELECTOR_NOT_FOUND', 'Missing Flow control: ' + key, true);
        if (pattern.test(await control.innerText({ timeout: 1500 }))) return;
        await click(control);
        await menuChoice(pattern, key === 'model_control', material);
      };
      const ratio = options.aspectRatio;
      await select('aspect_ratio_control', new RegExp('(?:^|crop_' + ratio.replace(':', '_') + '\\s*)\\s*' + ratio, 'i'),
        !panel && ratio === '16:9');
      if (options.model !== 'auto') {
        // Protocol slugs cover Omni, Veo, Imagen and Nano Banana, including dotted versions.
        const model = new RegExp(options.model.split('_').join('[\\s.\\-–—]*') + '(?!\\d)', 'i');
        await select('model_control', model, false);
      }
      await select('output_count_control', new RegExp('^\\s*[x×]?\\s*' + options.outputCount + '\\s*[x×]?\\s*$', 'i'),
        !panel && options.outputCount === 1);
      if (panel || (button && await button.getAttribute('aria-expanded', { timeout: 1000 }).catch(() => null) !== 'false'))
        await dismiss();
    };

    const openComposer = async () => {
      const deadline = Date.now() + 20000;
      let openedTab = false, started = false, leavingAgent = false;
      do {
        await check();
        const agent = !leavingAgent && await find('flow_agent_toggle');
        if (agent) {
          await click(agent);
          leavingAgent = true;
        }
        const inProject = new URL(page.url()).pathname.includes('/project/');
        const projects = !inProject && await find('projects_tab');
        const menu = await resolveChain(page, registry, 'composer_model_menu');
        const mode = await resolveChain(page, registry, 'mode_selector');
        // The home prompt and unrelated aria-haspopup menus also match the legacy fallbacks.
        const generic = (hit: NonNullable<typeof menu>) => hit.strategy.type === 'css'
          && hit.strategy.value.includes('[aria-haspopup="menu"]');
        if (menu && !generic(menu)) return menu.locator;
        if (!leavingAgent && mode && !generic(mode)) return;
        if (!projects && !await page.locator('button.settings-trigger-button[hidden]').count()) {
          if (menu) return menu.locator;
          if (!leavingAgent && (mode || await find('mode_' + workflow))) return;
        }
        if (!inProject && !started && !leavingAgent && !task.projectUrl?.includes('/project/')) {
          const start = await find('new_project_button');
          if (start && !(await start.getAttribute('href'))?.includes('/project/')) {
            await click(start);
            started = true;
          } else if (projects && !openedTab) {
            await click(projects);
            openedTab = true;
          }
        }
        await delay(150, undefined, { signal });
      } while (Date.now() < deadline);
      throw new DriverError('SELECTOR_NOT_FOUND', 'Missing Flow project composer', true);
    };
    const chooseMode = async (menu?: Locator) => {
      if (!menu) {
        if (!(await find('mode_' + workflow))) await click(await required('mode_selector'));
        await toggle(await required('mode_' + workflow));
        await settings();
        return;
      }
      // A gallery tab outside the model menu can have the same name.
      await click(menu);
      const panel = await required('composer_panel');
      const choice = (icon: string, label: RegExp) => {
        const controls = panel.locator('[role="tab"],[role="radio"],[role="menuitem"],button');
        return controls.filter({ has: page.locator('mat-icon').filter({ hasText: new RegExp('^\\s*' + icon + '\\s*$') }) })
          .or(controls.filter({ hasText: label })).or(panel.getByRole('radio', { name: label }))
          .or(panel.getByRole('tab', { name: label })).or(panel.getByRole('button', { name: label }))
          .filter({ visible: true }).first();
      };
      if (workflow === 'create_image') {
        await toggle(choice('image', /^(?:image\s*)?(?:image|图片|图像)$/i));
      } else {
        await toggle(choice('videocam', /^(?:videocam\s*)?(?:video|视频)$/i));
        const frames = choice('crop_free', /^(?:crop_free\s*)?(?:frames|帧|首尾帧)$/i);
        if (workflow === 'frames_to_video') await toggle(frames);
        else if (workflow === 'ingredients_to_video' || (await frames.count() && await selected(frames)))
          await toggle(choice('chrome_extension', /^(?:chrome_extension\s*)?(?:ingredients|references|素材|参考素材)$/i));
      }
      await settings(panel);
    };

    const kind = workflow === 'create_image' ? 'image' : 'video';
    const key = 'result_' + kind;
    const seen = this.store.submission(task.id);
    const baseline = new Set(seen);
    const assets = [...task.assets];
    const captured = new Set<string>();
    const watcher = watchMedia(page);
    try {
      await check();
      if (!seen) {
        progress('Opening the Flow composer');
        await chooseMode(await openComposer());
        if (workflow === 'frames_to_video') {
          if (inputs.startFramePath) await upload('start_frame_trigger', [inputs.startFramePath]);
          if (inputs.endFramePath) await upload('end_frame_trigger', [inputs.endFramePath], 1);
        }
        if (workflow === 'ingredients_to_video') await upload('ingredient_trigger', inputs.ingredientPaths ?? []);
        const prompt = await required('prompt_input');
        await check();
        if (await prompt.evaluate(node => (node as HTMLElement).isContentEditable)) {
          await click(prompt);
          await page.keyboard.press('ControlOrMeta+A');
          await page.keyboard.press('Backspace');
          await page.keyboard.insertText(task.prompt);
        } else await prompt.fill(task.prompt, { timeout: 5000 });
        const submit = (await required('submit_button')).and(
          page.locator(':not(:disabled):not([disabled]):not([aria-disabled="true"]):not(.mat-mdc-button-disabled)')
        );
        await submit.waitFor({ state: 'visible', timeout: 4000 });
        for (const item of await results(page, registry, key)) baseline.add(digest(item.url));
        await check();
        const projectUrl = flowUrl(page.url());
        progress('Submitting generation', { projectUrl });
        // Persist intent before the click. An ambiguous submission must never be replayed.
        this.store.saveSubmission(task.id, [...baseline]);
        watcher.urls.clear();
        await submit.click({ timeout: 5000 });
      }
      progress(seen ? 'Rechecking submitted generation' : 'Waiting for generation');
      while (true) {
        await check();
        const fresh = (await results(page, registry, key)).filter(item => !baseline.has(digest(item.url)));
        if (!options.autoDownload && new Set(fresh.map(i => i.url)).size >= options.outputCount) return assets;
        if (options.autoDownload) for (const item of fresh) {
          if (captured.has(item.url)) continue;
          await check();
          progress('Capturing output ' + (assets.length + 1), { status: 'downloading' });
          const card = await this.revealCard(page, item.tile);
          try {
            const control = await this.downloadControl(page, item.locator, card, registry, fresh.length);
            const skipThumbUrl = kind === 'video' && !item.isVideo;
            const tiers: [MediaAsset['capturedVia'], () => Promise<Buffer | undefined>][] = [
              ['network_url', async () => !skipThumbUrl && watcher.urls.has(item.url) ? networkBytes(page, item.url, signal) : undefined],
              ['playwright_download', async () => control ? downloadBytes(page, control.locator, signal, { kind, isActionMenu: control.isActionMenu }) : undefined],
              ['cdp_body', async () => {
                if (!skipThumbUrl) {
                  const direct = await elementBytes(page, item.url);
                  if (direct && detectMime(direct)?.startsWith(kind + '/')) return direct;
                }
                if (kind === 'video') {
                  const videoSrc = await this.cardVideoUrl(card);
                  if (videoSrc) {
                    const viaNet = await networkBytes(page, videoSrc, signal);
                    if (viaNet && detectMime(viaNet)?.startsWith('video/')) return viaNet;
                    return elementBytes(page, videoSrc);
                  }
                }
              }],
            ];
            for (const [via, read] of tiers) {
              await check();
              const data = await read().catch(() => undefined);
              if (!data || !detectMime(data)?.startsWith(kind + '/')) continue;
              captured.add(item.url);
              if (assets.some(a => a.sha256 === digest(data))) break;
              await check();
              const asset = await writeAsset(this.store.config, { ...task, projectUrl: flowUrl(page.url()) }, data, via, item.url);
              assets.push(asset);
              progress('Saved output ' + assets.length, { assets });
              break;
            }
          } finally {
            if (card) await page.mouse.move(1, 1).catch(() => {});
          }
          await check();
          if (!captured.has(item.url)) throw new DriverError('DOWNLOAD_FAILED', 'No valid media from Flow', true);
          if (assets.length >= options.outputCount) return assets;
        }
        await delay(900, undefined, { signal });
      }
    } catch (err) {
      if (err instanceof PauseRequired || err instanceof DriverError || signal.aborted) throw err;
      const errCode = (err as NodeJS.ErrnoException)?.code;
      if (errCode && /^(?:ENOSPC|EACCES|EPERM|EROFS|ENOENT|EMFILE|EISDIR)$/.test(errCode)) {
        throw new DriverError('DOWNLOAD_FAILED', 'Local storage error: ' + errCode, false);
      }
      if (!page.isClosed()) {
        try {
          await check();
        } catch (checkErr) {
          if (checkErr instanceof PauseRequired || checkErr instanceof DriverError || signal.aborted) throw checkErr;
          throw new DriverError('CDP_DISCONNECTED', 'Flow disconnected', true);
        }
      }
      if (page.isClosed() || !isFlow(page.url())) throw new DriverError('CDP_DISCONNECTED', 'Flow disconnected', true);
      throw new DriverError('SELECTOR_NOT_FOUND', 'Flow controls changed or were unavailable. Inspect the DOM.', true);
    } finally {
      watcher.close();
    }
  }

  private async revealCard(page: Page, tile?: Locator) {
    if (!tile || !await tile.count()) return;
    await page.bringToFront().catch(() => {});
    await tile.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
    await tile.hover({ timeout: 3000 }).catch(() => {});
    return tile;
  }

  private async cardVideoUrl(card?: Locator) {
    if (!card) return;
    const video = card.locator('video[src], video source[src]').first();
    await video.waitFor({ state: 'attached', timeout: 2500 }).catch(() => {});
    if (!await video.count()) return;
    return video.evaluate(node => {
      const el = node.tagName === 'SOURCE' ? node.closest('video') : node as HTMLVideoElement;
      const src = node.tagName === 'SOURCE' ? (node as HTMLSourceElement).src : '';
      return el?.currentSrc || el?.src || src || '';
    }).catch(() => undefined);
  }

  private async downloadControl(
    page: Page,
    media: Locator,
    tile: Locator | undefined,
    registry: SelectorRegistry,
    count: number
  ): Promise<{ locator: Locator; isActionMenu: boolean } | undefined> {
    const card = tile ?? media.locator(
      'xpath=ancestor::*[.//a[@download] or .//button[contains(translate(concat(@aria-label," ",normalize-space(.)),"DOWNLOADEXPORT","downloadexport"),"download") or contains(translate(concat(@aria-label," ",normalize-space(.)),"DOWNLOADEXPORT","downloadexport"),"export") or contains(concat(@aria-label," ",normalize-space(.)),"下载") or contains(concat(@aria-label," ",normalize-space(.)),"导出")]][1]'
    );
    const local = card.getByRole('button', { name: /download|export|下载|导出/i })
      .or(card.locator('a[download], button.download-button'))
      .filter({ visible: true });
    if (await local.count() === 1) return { locator: local.first(), isActionMenu: false };
    if (tile) {
      const more = tile.locator('button[aria-haspopup="menu"]').filter({ visible: true });
      const namedMore = more.filter({ hasText: /more_vert/i })
        .or(tile.getByRole('button', { name: /more|options|更多/i }).filter({ visible: true }));
      if (await namedMore.count()) return { locator: namedMore.first(), isActionMenu: true };
      if (await more.count() === 1) return { locator: more.first(), isActionMenu: true };
    }
    const global = await resolveChain(page, registry, 'download_button');
    if (count === 1 && global?.count === 1) return { locator: global.locator, isActionMenu: false };
  }
}
