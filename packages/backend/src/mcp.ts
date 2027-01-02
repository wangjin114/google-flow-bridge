#!/usr/bin/env node
import { realpathSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import {
  BrowserBrandSchema, CreateTaskInputSchema, PatchSelectorsInputSchema, TaskStatusSchema,
  type MediaAsset,
} from '@flow-studio/protocol';
import { assetPath, DaemonClient, profilePath, query, taskPath } from './client.js';
import { version } from './config.js';

export async function startMcp(client = new DaemonClient()) {
  const server = new McpServer({ name: 'google-flow-bridge', version });
  const profileId = z.string().regex(/^[\w-]+$/).optional();
  const taskId = z.string().min(1);
  const limit = z.number().int().positive().max(1000).optional();
  async function reply(request: Promise<unknown>) {
    try {
      const result = await request;
      return { content: [{ type: 'text' as const, text: JSON.stringify(result) }] };
    } catch (error) {
      return { isError: true, content: [{ type: 'text' as const, text: error instanceof Error ? error.message : 'Request failed' }] };
    }
  }

  server.registerTool('flow_status', { description: 'Check Flow profile connection and login state.', inputSchema: { profileId } },
    args => reply(client.request(profilePath(args.profileId) + '/status')));
  server.registerTool('flow_launch', {
    description: 'Launch or attach a visible isolated Flow profile. Complete login and verification manually.',
    inputSchema: { profileId, browserBrand: BrowserBrandSchema.optional(), projectUrl: z.string().url().optional() },
  }, args => reply(client.request(profilePath(args.profileId) + '/launch', 'POST', {
    browserBrand: args.browserBrand, openUrl: args.projectUrl,
  })));
  server.registerTool('flow_create_task', {
    description: 'Enqueue an image or video generation. Supply local reference image paths in inputs. Wait stops at manual action.',
    inputSchema: { ...CreateTaskInputSchema.shape, wait: z.boolean().optional(), timeoutSec: z.number().int().positive().max(1800).optional() },
  }, ({ wait, timeoutSec, ...input }) => reply(client.createTask(input, wait, timeoutSec)));
  server.registerTool('flow_get_task', { description: 'Read task, logs, assets and required user action.', inputSchema: { taskId } },
    args => reply(client.request(taskPath(args.taskId))));
  server.registerTool('flow_list_tasks', {
    description: 'List recent tasks.', inputSchema: { profileId, limit, status: TaskStatusSchema.optional() },
  }, args => reply(client.request('/tasks' + query(args))));
  server.registerTool('flow_control_task', {
    description: 'Cancel a task or explicitly resume after the user completes a manual step.',
    inputSchema: { taskId, action: z.enum(['resume', 'cancel']) },
  }, args => reply(client.request(taskPath(args.taskId) + '/' + args.action, 'POST')));
  server.registerTool('flow_list_assets', {
    description: 'List saved generated media.', inputSchema: { limit, taskId: taskId.optional(), kind: z.enum(['image', 'video']).optional() },
  }, args => reply(client.request('/assets' + query(args))));
  server.registerTool('flow_remove_logo', {
    description: 'Remove the visible Gemini logo from a saved image or video locally (keeping the original), or restore the preserved original.',
    inputSchema: {
      assetId: z.string().min(1),
      action: z.enum(['remove', 'restore']).optional().default('remove'),
      wait: z.boolean().optional(),
      timeoutSec: z.number().int().positive().max(1200).optional(),
    },
  }, ({ assetId, action, wait, timeoutSec }) => reply((async () => {
    if (action === 'restore') {
      return client.request(assetPath(assetId) + '/restore-original', 'POST');
    }
    const res = await client.request<{ asset: MediaAsset; queued: boolean }>(assetPath(assetId) + '/remove-logo', 'POST');
    if (!wait || !res.queued) return res;
    const deadline = Date.now() + (timeoutSec ?? 300) * 1000;
    while (Date.now() < deadline) {
      const current = await client.request<{ asset: MediaAsset }>(assetPath(assetId));
      if (current.asset.logoState !== 'pending') return { ...current, queued: false };
      await delay(750);
    }
    const latest = await client.request<{ asset: MediaAsset }>(assetPath(assetId));
    return { ...latest, queued: latest.asset.logoState === 'pending', waitTimedOut: true };
  })()));
  server.registerTool('flow_inspect_dom', {
    description: 'Probe Flow controls and selector matches.', inputSchema: { profileId, selectorKey: z.string().optional() },
  }, args => reply(client.request('/diagnostics/dom' + query(args))));
  server.registerTool('flow_patch_selectors', {
    description: 'Replace selector overrides. Optionally probe against the selected profile.',
    inputSchema: PatchSelectorsInputSchema.shape,
  }, args => reply(client.request('/selectors/overrides', 'PUT', args)));
  await server.connect(new StdioServerTransport());
  return server;
}

function isMainModule() {
  if (!process.argv[1]) return false;
  try {
    return realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isMainModule()) startMcp().catch(error => { console.error(error.message); process.exitCode = 1; });
