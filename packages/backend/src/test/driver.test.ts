import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { FLOW_DEFAULT_URL } from '@flow-studio/protocol';
import { BrowserManager, discoverBrowser, gate, resolveChain } from '../browser.js';
import { PlaywrightFlowDriver, DriverError, PauseRequired } from '../flow-driver.js';
import { Store } from '../store.js';
import { flowUrl } from '../config.js';
import { elementBytes } from '../media-capture.js';
import { cleanup, input, png, tempConfig } from './helpers.js';

test('current and legacy Flow routes are exact HTTPS origins', () => {
  for (const base of ['https://flow.google.com', 'https://flow.google', 'https://labs.google/fx/tools/flow',
    'https://labs.google/fx/zh-CN/tools/flow']) {
    assert.equal(flowUrl(base + '/project/demo?utm=test#view'), base + '/project/demo');
  }
  for (const value of ['http://flow.google.com/', 'https://flow.google.com.example/', 'https://flow.google.com:8443/',
    'https://user@flow.google.com/', 'https://labs.google/fx/tools/flowing', 'https://labs.google/fx/tools/flow/../other',
    'https://accounts.google.com/', 'blob:https://flow.google.com/abc']) assert.throws(() => flowUrl(value));
});

const materialComposer = `
  <header>
    <button aria-haspopup="menu" onclick="record('promo')">Introducing Nano Banana 3</button>
    <div role="textbox" contenteditable="true">Describe</div>
    <button role="tab">快速流程</button>
    <button role="tab" onclick="record('projects'); create.hidden=false">项目</button>
    <a href="/project/old">Previous project</a>
    <button id="create" hidden><mat-icon>add</mat-icon>新建项目</button>
  </header>
  <button class="settings-trigger-button" hidden>Settings</button>
  <main hidden>
    <button class="switch checked" aria-label="Flow 智能体">spark</button>
    <button class="empty-chip">开始</button><button class="empty-chip">结束</button>
    <button class="add-menu-trigger">add</button>
    <input type="file" multiple hidden onchange="record('wrong input')">
    <div class="ProseMirror" role="textbox" contenteditable="true"><p>old draft</p></div>
    <button type="submit" class="generate-icon-button mat-mdc-button-disabled"
      disabled aria-disabled="true" aria-label="开始生成">arrow_forward</button>
  </main>
  <output></output>
  <script>
    const log = [], record = value => log.push(value);
    const settings = document.querySelector('.settings-trigger-button');
    const agent = document.querySelector('.switch');
    const editor = document.querySelector('.ProseMirror');
    const generate = document.querySelector('.generate-icon-button');
    create.onclick = () => {
      record('new');
      history.pushState(null, '', '/project/demo');
      document.querySelector('header').remove();
      setTimeout(() => document.querySelector('main').hidden = false, 80);
    };
    agent.onclick = () => {
      record('agent off');
      agent.classList.remove('checked');
      setTimeout(() => settings.hidden = false, 100);
    };
    function pane() {
      const el = document.createElement('div');
      el.className = 'cdk-overlay-pane';
      document.body.append(el);
      return el;
    }
    function button(parent, role, label, action) {
      const el = document.createElement('button');
      el.setAttribute('role', role);
      el.innerHTML = label;
      el.onclick = action;
      parent.append(el);
      return el;
    }
    document.onkeydown = e => {
      if (e.key === 'Escape') document.querySelectorAll('.cdk-overlay-pane').item(
        document.querySelectorAll('.cdk-overlay-pane').length - 1)?.remove();
      if (e.key === 'Backspace') record('delete');
    };
    settings.onclick = () => {
      record('settings');
      const panel = pane();
      function radio(icon, label, selected = false) {
        const el = button(panel, 'radio', (icon ? '<mat-icon>' + icon + '</mat-icon>' : '') + label,
          () => record(label));
        el.className = 'mat-button-toggle-button';
        el.setAttribute('aria-checked', String(selected));
        return el;
      }
      const image = radio('image', '图片');
      radio('videocam', '视频');
      radio('crop_free', '帧', true);
      radio('chrome_extension', '素材');
      const wide = radio('crop_16_9', '16:9'), tall = radio('crop_9_16', '9:16');
      const ratio = button(panel, 'button', '16:9', () => {
        const menu = pane();
        for (const label of ['16:9 宽屏', '9:16 故事', '1:1 方形']) {
          button(menu, 'menuitemradio', label, () => {
            record(label); ratio.textContent = label; menu.remove();
          });
        }
      });
      ratio.className = 'aspect-ratio-menu-trigger';
      ratio.setAttribute('aria-haspopup', 'menu');
      ratio.hidden = true;
      image.addEventListener('click', () => {
        wide.hidden = tall.hidden = true;
        ratio.hidden = false;
        model.textContent = '🍌 Nano Banana 2.1';
      });
      const model = button(panel, 'button', 'Choose model', () => {
        record('models');
        const menu = pane();
        const models = ratio.hidden ? ['Omni 1.2 Flash', 'Veo 3.1 - Lite']
          : ['🍌 Nano Banana 2 Lite', '🍌 Nano Banana 2.1', '🍌 Nano Banana 3'];
        for (const label of models) {
          const select = () => { record(label); model.textContent = label; menu.remove(); };
          const item = button(menu, 'menuitem', label, select);
          if (label.includes('Omni')) item.className = 'mat-mdc-menu-trigger';
          if (label.includes('Veo')) {
            item.setAttribute('aria-haspopup', 'menu');
            item.onclick = () => record('wrong parent');
            item.onmouseenter = () => {
              const child = pane();
              button(child, 'menuitem', 'Other', () => record('wrong child'));
              button(child, 'menuitem', label, () => { child.remove(); select(); });
            };
          }
        }
      });
      model.setAttribute('aria-haspopup', 'menu');
      for (let i = 1; i <= 4; i++) radio('', 'x' + i, i === 4);
    };
    for (const chip of document.querySelectorAll('.empty-chip,.add-menu-trigger')) {
      chip.onclick = () => {
        if (document.querySelector('.cdk-overlay-pane')) record('overlay left open');
        const picker = pane();
        const upload = button(picker, 'button', '上传媒体', () => {
          const file = document.createElement('input');
          file.type = 'file';
          file.multiple = chip.textContent === 'add';
          file.onchange = () => record(chip.textContent + ':' + [...file.files].map(f => f.name).join(','));
          file.click();
        });
        upload.className = 'sidebar-upload-btn';
      };
    }
    editor.oninput = e => {
      if (e.inputType !== 'insertText') return;
      if (document.querySelector('.cdk-overlay-pane')) record('overlay left open');
      record(editor.textContent);
      generate.disabled = false;
      setTimeout(() => generate.setAttribute('aria-disabled', 'false'), 80);
      setTimeout(() => generate.classList.remove('mat-mdc-button-disabled'), 260);
    };
    generate.onclick = () => {
      record(generate.matches('.mat-mdc-button-disabled,[aria-disabled=true]') ? 'too early' : 'submit');
      document.querySelector('output').textContent = 'Verify you are human';
    };
  </script>
`;

test('offline 2026 Flow home, Material composer and ProseMirror', { timeout: 60000 }, async t => {
  let executablePath: string;
  try { executablePath = discoverBrowser('auto'); }
  catch { return t.skip('No local Chrome or Edge available'); }
  const config = tempConfig();
  const store = new Store(config);
  const context = await chromium.launchPersistentContext(path.join(config.dataDir, 'material'), {
    headless: true, executablePath, offline: true, serviceWorkers: 'block',
    args: ['--disable-background-networking', '--disable-sync', '--no-first-run'],
    env: { ...process.env, TEMP: config.dataDir, TMP: config.dataDir, TMPDIR: config.dataDir },
  });
  try {
    await context.route('**/*', route => route.fulfill({ contentType: 'text/html; charset=utf-8', body: materialComposer }));
    const page = context.pages()[0] ?? await context.newPage();
    const driver = new class extends PlaywrightFlowDriver {
      override async ensurePage() { return page; }
    }(store);
    const first = path.join(config.uploadsDir, 'a.png'), last = path.join(config.uploadsDir, 'b.png');
    await writeFile(first, png);
    await writeFile(last, png);
    const prompt = '黎明 🌅';
    for (const [workflow, model, aspectRatio, outputCount, expected] of [
      ['create_image', 'nano_banana_3', '1:1', 2, ['图片', '1:1 方形', 'models', '🍌 Nano Banana 3', 'x2']],
      ['create_image', 'nano_banana_2_1', '16:9', 1, ['图片', 'x1']],
      ['create_image', 'nano_banana_2_lite', '9:16', 3, ['图片', '9:16 故事', 'models', '🍌 Nano Banana 2 Lite', 'x3']],
      ['text_to_video', 'omni_1_2_flash', '16:9', 1, ['视频', '素材', '16:9', 'models', 'Omni 1.2 Flash', 'x1']],
      ['frames_to_video', 'veo_3_1_lite', '9:16', 3,
        ['视频', '9:16', 'models', 'Veo 3.1 - Lite', 'x3', '开始:a.png', '结束:b.png']],
      ['ingredients_to_video', 'auto', '16:9', 4, ['视频', '素材', '16:9', 'add:a.png,b.png']],
    ] as const) {
      await t.test(workflow + ' ' + model, async () => {
        await page.goto(FLOW_DEFAULT_URL);
        if (model === 'nano_banana_2_1')
          await page.locator('.ProseMirror').evaluate(node => node.removeAttribute('role'));
        const task = store.createTask({ prompt, workflow, options: { model, aspectRatio, outputCount },
          inputs: { startFramePath: first, endFramePath: last, ingredientPaths: [first, last] } }).task;
        await assert.rejects(driver.executeTask(task, { signal: AbortSignal.timeout(14000), progress: () => {} }), PauseRequired);
        assert.equal(page.url(), FLOW_DEFAULT_URL + 'project/demo');
        assert.deepEqual(await page.evaluate('log'), ['projects', 'new', 'agent off', 'settings', ...expected,
          'delete', prompt, 'submit']);
      });
    }
    await t.test('disabled Material submit never records submission intent', async () => {
      await page.goto(FLOW_DEFAULT_URL + 'project/blocked');
      await page.setContent(`
        <button role="tab" aria-selected="true" onclick="this.remove()">Text to Video</button>
        <textarea></textarea>
        <button class="generate-icon-button mat-mdc-button-disabled" type="submit"
          onclick="this.textContent='Verify you are human'">Generate</button>
      `);
      const task = store.createTask(input).task;
      await assert.rejects(driver.executeTask(task, { signal: AbortSignal.timeout(8000), progress: () => {} }),
        (err: unknown) => err instanceof DriverError && err.code === 'SELECTOR_NOT_FOUND');
      assert.equal(await page.locator('textarea').inputValue(), input.prompt);
      assert.equal(await page.getByRole('tab').count(), 1);
      assert.equal(store.submission(task.id), undefined);
    });
    await t.test('legacy combobox, model dropdown and direct chooser', async () => {
      await page.goto(FLOW_DEFAULT_URL + 'project/legacy');
      await page.setContent(`
        <button role="combobox" aria-label="模式" aria-haspopup="menu"
          onclick="this.nextElementSibling.hidden=false">Mode</button>
        <button role="option" hidden onclick="this.hidden=true">Frames to Video</button>
        <button role="combobox" aria-label="Model" onclick="this.nextElementSibling.hidden=false">Model</button>
        <div role="listbox" hidden><button role="option" onclick="this.parentNode.remove()">Veo 3.1 - Fast</button></div>
        <button onclick="this.nextElementSibling.click()">Start frame</button>
        <input type="file" hidden>
        <textarea></textarea><button onclick="this.textContent='Verify you are human'">Generate</button>
      `);
      const task = store.createTask({ ...input, workflow: 'frames_to_video', inputs: { startFramePath: first },
        options: { model: 'veo_3_1_fast' } }).task;
      await assert.rejects(driver.executeTask(task, { signal: AbortSignal.timeout(12000), progress: () => {} }), PauseRequired);
      assert.equal(await page.locator('input').evaluate(node => (node as HTMLInputElement).files?.[0].name), 'a.png');
      assert.equal(await page.locator('[role=listbox]').count(), 0);
    });
  } finally {
    await context.close();
    store.close();
    cleanup(config);
  }
});

test('offline composer in isolated Chromium: four modes, manual gates and no resubmission', { timeout: 45000 }, async t => {
  let executablePath: string;
  try { executablePath = discoverBrowser('auto'); }
  catch { return t.skip('No local Chrome or Edge available'); }
  const config = tempConfig();
  const store = new Store(config);
  const context = await chromium.launchPersistentContext(path.join(config.dataDir, 'fixture'), {
    headless: true, executablePath, serviceWorkers: 'block', offline: true,
    args: ['--disable-background-networking', '--disable-sync', '--no-first-run', '--remote-debugging-port=0'],
    env: { ...process.env, TEMP: config.dataDir, TMP: config.dataDir, TMPDIR: config.dataDir },
  });
  try {
    const page = context.pages()[0] ?? await context.newPage();
    await context.route('**/*', route => route.fulfill({ status: 200, contentType: 'text/html', body: '<body></body>' }));
    await page.goto(FLOW_DEFAULT_URL);
    const portFile = path.join(config.dataDir, 'fixture', 'DevToolsActivePort');
    const port = Number((await readFile(portFile, 'utf8')).split('\n')[0]);
    store.createProfile({ id: 'attached', label: 'Attached', cdpPort: port });
    const external = new BrowserManager(store);
    try {
      await page.setContent('<script>setTimeout(() => { document.body.innerHTML = "<button>Sign in</button>"; }, 600)</script>');
      assert.equal((await external.launchProfile('attached')).state, 'needs_login');
      await page.goto('https://flow.google.com/about');
      assert.equal((await external.getProfileStatus('attached')).state, 'needs_login');
      await page.goto('https://flow.google.com/project/demo?tracking=1');
      await page.setContent('<a href="/login">Sign in</a>');
      assert.equal((await external.getProfileStatus('attached')).state, 'needs_login');
      await page.setContent('<textarea></textarea>');
      const status = await external.getProfileStatus('attached');
      assert.equal(status.state, 'ready');
      assert.equal(status.activeProjectUrl, 'https://flow.google.com/project/demo');
      const blob = await page.evaluate(() => URL.createObjectURL(new Blob([new Uint8Array(9000)])));
      assert.equal((await elementBytes(page, blob))?.length, 9000);
      assert.equal((await external.captureScreenshot('attached')).subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
      await external.stopProfile('attached');
      assert.equal(page.isClosed(), false);
      assert.equal(await page.title(), '');
    } finally { await external.shutdown(); }
    const registry = store.selectors();
    const driver = new class extends PlaywrightFlowDriver {
      override async ensurePage() { return page; }
    }(store);
    const execution = { signal: AbortSignal.timeout(38000), progress: () => {} };
    const file = path.join(config.uploadsDir, 'test.png');
    await writeFile(file, png);
    for (const [html, reason] of [
      ['<button>Sign in</button>', 'LOGIN_REQUIRED'],
      ['<div>2-Step Verification</div>', 'VERIFICATION_REQUIRED'],
      ['<div>Please accept the terms</div>', 'TERMS_CONSENT_REQUIRED'],
      ['<div id="captcha-form">challenge</div>', 'VERIFICATION_REQUIRED'],
    ]) {
      await page.setContent(html);
      assert.equal((await gate(page, registry))?.reason, reason);
      await assert.rejects(driver.executeTask(store.createTask(input).task, execution), PauseRequired);
    }
    for (const [text, code] of [['Out of credits', 'QUOTA_EXHAUSTED'], ['Policy violation', 'POLICY_REJECTED']]) {
      await page.setContent('<div role="alert">' + text + '</div>');
      await assert.rejects(driver.executeTask(store.createTask(input).task, execution),
        (err: unknown) => err instanceof DriverError && err.code === code);
    }
    for (const workflow of ['text_to_video', 'frames_to_video', 'ingredients_to_video', 'create_image']) {
      const mode = workflow.replaceAll('_', ' ');
      const tag = workflow === 'create_image' ? 'img' : 'video';
      await page.setContent(`
        <main><button role="tab" onclick="this.dataset.selected='yes'">${mode}</button>
        <textarea id="PINHOLE_TEXT_AREA_ELEMENT_ID"></textarea>
        <input type="file" accept="image/png" hidden multiple>
        <button id="run">Generate</button><output></output></main>
        <script>{
          const run = document.querySelector('#run');
          run.onclick = () => {
            run.dataset.count = String(Number(run.dataset.count || 0) + 1);
            const result = document.createElement('${tag}');
            result.style.cssText = 'width: 512px; height: 256px';
            Object.defineProperty(result, '${tag === 'img' ? 'naturalWidth' : 'videoWidth'}', { value: 512 });
            result.src = 'blob:https://labs.google/offline';
            document.querySelector('main').append(result);
            document.querySelector('output').textContent = 'Verify you are human';
          };
        }</script>`);
      const hit = await resolveChain(page, { custom: { key: 'custom', required: false, description: 'fallback',
        strategies: [{ type: 'text', value: 'missing', exact: true }, { type: 'xpath', value: '//button[@id="run"]' }] } }, 'custom');
      assert.equal(hit?.index, 1);
      const task = store.createTask({ ...input, workflow, options: { autoDownload: false },
        inputs: { startFramePath: file, ingredientPaths: [file] } }).task;
      await assert.rejects(driver.executeTask(task, execution), PauseRequired);
      assert.equal(await page.locator('[role=tab]').getAttribute('data-selected'), 'yes');
      assert.equal(await page.locator('textarea').inputValue(), input.prompt);
      if (workflow === 'frames_to_video' || workflow === 'ingredients_to_video')
        assert.equal(await page.locator('input').evaluate(node => (node as HTMLInputElement).files?.length), 1);
      await page.locator('output').evaluate(node => { node.textContent = ''; });
      await driver.executeTask(task, execution);
      assert.equal(await page.locator('#run').getAttribute('data-count'), '1');
    }
    for (const workflow of ['text_to_video', 'frames_to_video', 'ingredients_to_video', 'create_image']) {
      await page.setContent(`
        <button role="tab" onclick="throw Error('gallery')">Images</button>
        <button aria-haspopup="menu" onclick="this.nextElementSibling.hidden=false">Nano Banana Pro</button>
        <div role="menu" hidden onclick="document.querySelector('output').textContent+=event.target.textContent+'|'">
          <button role="tab">Image</button><button role="tab">Video</button>
          <button role="tab">Frames</button><button role="tab">Ingredients</button>
          <button role="tab">16:9</button><button role="tab">9:16</button>
          <button role="tab">x1</button><button role="tab">x2</button>
        </div>
        <div contenteditable="true" data-slate-editor="true"></div>
        <input type="file" accept="image/png" hidden multiple>
        <button onclick="this.textContent='Verify you are human'">Generate</button><output></output>
      `);
      const task = store.createTask({ ...input, workflow, options: { aspectRatio: '9:16', outputCount: 2 },
        inputs: { startFramePath: file, ingredientPaths: [file] } }).task;
      await assert.rejects(driver.executeTask(task, execution), PauseRequired);
      const mode = workflow === 'create_image' ? 'Image' : 'Video';
      const sub = workflow === 'frames_to_video' ? 'Frames|' : workflow === 'ingredients_to_video' ? 'Ingredients|' : '';
      assert.equal(await page.locator('output').textContent(), mode + '|' + sub + '9:16|x2|');
      assert.equal(await page.locator('[contenteditable]').textContent(), input.prompt);
    }
    await page.setContent(`
      <button aria-haspopup="menu">Veo 3.1 Fast</button>
      <div role="menu"><button role="tab">Video</button><button role="tab">16:9</button></div>
      <button aria-label="Outputs per prompt">1</button>
      <textarea></textarea><button onclick="this.textContent='Verify you are human'">Generate</button>
    `);
    const blocked = store.createTask(input).task;
    await assert.rejects(driver.executeTask(blocked, execution), /output_count_control/);
    assert.equal(store.submission(blocked.id), undefined);
    await page.goto(FLOW_DEFAULT_URL);
    await page.setContent(`
      <button hidden onclick="this.hidden=true;document.querySelector('main').hidden=false">New project</button>
      <main hidden><button role="tab">Text to Video</button><textarea></textarea>
        <button onclick="this.textContent='Verify you are human'">Generate</button>
      </main><script>setTimeout(() => document.querySelector('button').hidden=false, 500)</script>
    `);
    await assert.rejects(driver.executeTask(store.createTask(input).task, execution), PauseRequired);
    assert.equal(await page.locator('textarea').inputValue(), input.prompt);
  } finally {
    await context.close();
    store.close();
    cleanup(config);
  }
});
