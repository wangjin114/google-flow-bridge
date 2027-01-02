#!/usr/bin/env node
import { setTimeout as delay } from 'node:timers/promises';
import { parseArgs } from 'node:util';
import type { MediaAsset } from '@flow-studio/protocol';
import { assetPath, DaemonClient, profilePath, query, taskPath } from './client.js';

const help = `gflow [--json] [--profile default]
  daemon start|stop|status
  status | launch [--browser auto|edge|chrome] [--project-url URL]
  video "prompt" [--mode text|frames|ingredients] [--start FILE] [--end FILE] [--ingredient FILE ...]
  image "prompt"
    generation options: [--model MODEL] [--ratio 16:9|9:16|1:1] [--count N] [--remove-logo|--no-remove-logo] [--wait]
  tasks [--status STATUS] [--limit N] | task ID | cancel ID | resume ID
  remove-logo ASSET_ID [--wait] | restore-original ASSET_ID
  settings [--remove-logo|--no-remove-logo]
  inspect [--selector-key KEY] | mcp`;

async function main() {
  const { values: flags, positionals: [command, arg, ...more] } = parseArgs({
    allowPositionals: true,
    options: {
      profile: { type: 'string' }, browser: { type: 'string' }, 'project-url': { type: 'string' },
      mode: { type: 'string' }, start: { type: 'string' }, end: { type: 'string' },
      ingredient: { type: 'string', multiple: true }, model: { type: 'string' }, ratio: { type: 'string' },
      count: { type: 'string' }, wait: { type: 'boolean' }, 'timeout-sec': { type: 'string' },
      'remove-logo': { type: 'boolean' }, 'no-remove-logo': { type: 'boolean' },
      status: { type: 'string' }, limit: { type: 'string' }, 'selector-key': { type: 'string' },
      json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
    },
  });
  if (!command || flags.help) { console.log(help); return; }
  if (command === 'mcp') { await (await import('./mcp.js')).startMcp(); return; }
  const client = new DaemonClient();
  const profile = profilePath(flags.profile);
  const removeLogoFlag = flags['remove-logo'] ? true : flags['no-remove-logo'] ? false : undefined;
  async function run() {
    switch (command) {
      case 'daemon':
        if (arg === 'start') return client.start();
        if (arg === 'stop') return client.stop();
        if (arg === 'status') return (await client.health()) ?? { running: false };
        break;
      case 'status': return client.request(profile + '/status');
      case 'launch': return client.request(profile + '/launch', 'POST', {
        browserBrand: flags.browser, openUrl: flags['project-url'],
      });
      case 'image':
      case 'video': {
        if (!arg) throw new Error('Supply a quoted prompt');
        const modes: Record<string, string> = { text: 'text_to_video', frames: 'frames_to_video', ingredients: 'ingredients_to_video' };
        const workflow = command === 'image' ? 'create_image' : modes[flags.mode ?? 'text'];
        const ingredientPaths = flags.ingredient ? [...flags.ingredient, ...more] : undefined;
        return client.createTask({ workflow, prompt: arg, profileId: flags.profile,
          inputs: { startFramePath: flags.start, endFramePath: flags.end, ingredientPaths, projectUrl: flags['project-url'] },
          options: { model: flags.model, aspectRatio: flags.ratio, outputCount: Number(flags.count ?? 1),
            timeoutSec: Number(flags['timeout-sec'] ?? 420), ...(removeLogoFlag !== undefined ? { removeLogo: removeLogoFlag } : {}) },
        }, flags.wait);
      }
      case 'tasks': return client.request('/tasks' + query({ status: flags.status, limit: flags.limit ?? 20, profileId: flags.profile }));
      case 'task':
      case 'resume':
      case 'cancel':
        if (!arg) throw new Error('Supply a task ID');
        return command === 'task' ? client.request(taskPath(arg)) : client.request(taskPath(arg) + '/' + command, 'POST');
      case 'remove-logo': {
        if (!arg) throw new Error('Supply an asset ID');
        const res = await client.request<{ asset: MediaAsset; queued: boolean }>(assetPath(arg) + '/remove-logo', 'POST');
        if (!flags.wait || !res.queued) return res;
        const deadline = Date.now() + Number(flags['timeout-sec'] ?? 300) * 1000;
        while (Date.now() < deadline) {
          const current = await client.request<{ asset: MediaAsset }>(assetPath(arg));
          if (current.asset.logoState !== 'pending') return { ...current, queued: false };
          await delay(750);
        }
        return { ...(await client.request<{ asset: MediaAsset }>(assetPath(arg))), waitTimedOut: true };
      }
      case 'restore-original':
        if (!arg) throw new Error('Supply an asset ID');
        return client.request(assetPath(arg) + '/restore-original', 'POST');
      case 'settings':
        return removeLogoFlag === undefined
          ? client.request('/settings')
          : client.request('/settings', 'PUT', { removeLogo: removeLogoFlag });
      case 'inspect': return client.request('/diagnostics/dom' + query({ profileId: flags.profile, selectorKey: flags['selector-key'] }));
    }
    throw new Error(help);
  }
  const result = await run();
  if (flags.json) console.log(JSON.stringify(result));
  else console.dir(result, { depth: null, colors: process.stdout.isTTY });
}

main().catch(error => {
  console.error(process.argv.includes('--json') ? JSON.stringify({ error: error.message }) : error.message);
  process.exitCode = 1;
});
