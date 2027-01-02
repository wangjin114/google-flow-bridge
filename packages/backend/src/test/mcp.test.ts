import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fixture, input } from './helpers.js';

test('real stdio MCP handshake, ten tools and clean JSON-RPC calls', { timeout: 20000 }, async t => {
  const { config } = await fixture(t);
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve(import.meta.dirname, '../mcp.js')],
    env: { FLOW_DATA_DIR: config.dataDir, FLOW_PORT: String(config.port) },
    stderr: 'pipe',
  });
  const errors: Error[] = [];
  const client = new Client({ name: 'integration-test', version: '1' });
  client.onerror = err => errors.push(err);
  try {
    await client.connect(transport);
    const { tools } = await client.listTools();
    assert.deepEqual(tools.map(tool => tool.name).sort(), [
      'flow_status', 'flow_launch', 'flow_create_task', 'flow_get_task', 'flow_list_tasks',
      'flow_control_task', 'flow_list_assets', 'flow_remove_logo', 'flow_inspect_dom', 'flow_patch_selectors',
    ].sort());
    async function call(name: string, args: Record<string, unknown> = {}) {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError, JSON.stringify(result.content));
      return JSON.parse((result.content as { text: string }[])[0].text);
    }
    assert.equal((await call('flow_status')).profile.id, 'default');
    assert.equal((await call('flow_launch')).profile.running, true);
    assert.equal((await call('flow_inspect_dom')).title, 'Flow');
    assert.deepEqual((await call('flow_patch_selectors', { overrides: {} })).overrides, {});
    const { task } = await call('flow_create_task', { ...input, prompt: 'pause', wait: true });
    assert.equal(task.status, 'needs_user_action');
    assert.equal((await call('flow_get_task', { taskId: task.id })).task.id, task.id);
    assert.equal((await call('flow_list_tasks')).tasks.length, 1);
    assert.equal((await call('flow_control_task', { taskId: task.id, action: 'cancel' })).task.status, 'canceled');
    assert.deepEqual((await call('flow_list_assets')).assets, []);
    assert.deepEqual(errors, []);
  } finally {
    await client.close();
  }
});
