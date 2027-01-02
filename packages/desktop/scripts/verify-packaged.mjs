import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

function safeRmDir(target) {
  try {
    rmSync(target, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 });
  } catch (err) {
    console.warn(`Cleanup warning for ${target}:`, err instanceof Error ? err.message : String(err));
  }
}

const execFileAsync = promisify(execFile);
const desktopDir = path.resolve(import.meta.dirname, '..');
const repoRoot = path.resolve(desktopDir, '../..');
const sourceUnpackedDir = path.join(repoRoot, 'dist-desktop', 'win-unpacked');

if (!existsSync(path.join(sourceUnpackedDir, 'Flow Studio.exe'))) {
  throw new Error(`Packaged executable not found at ${sourceUnpackedDir}`);
}

// Verify bundled playwright-core actually landed inside packaged resources (never rely on repo node_modules)
const bundledPlaywrightPkg = path.join(
  sourceUnpackedDir,
  'resources',
  'backend',
  'node_modules',
  'playwright-core',
  'package.json'
);
assert.equal(
  existsSync(bundledPlaywrightPkg),
  true,
  `Bundled playwright-core missing from packaged resources: ${bundledPlaywrightPkg}`
);

const bundledLogoEngine = path.join(sourceUnpackedDir, 'resources', 'logo-engine', 'video-preview.html');
const bundledLogoImage = path.join(sourceUnpackedDir, 'resources', 'logo-engine', 'logo-image.js');
assert.equal(
  existsSync(bundledLogoEngine),
  true,
  `Bundled logo engine missing from packaged resources: ${bundledLogoEngine}`
);
assert.equal(
  existsSync(bundledLogoImage),
  true,
  `Bundled image logo engine missing from packaged resources: ${bundledLogoImage}`
);

// Copy unpacked app completely outside the monorepo tree so Node ESM resolution cannot walk up to repo node_modules
const isolatedInstallRoot = mkdtempSync(path.join(tmpdir(), 'flow-studio-isolated-app-'));
const unpackedDir = path.join(isolatedInstallRoot, 'Flow Studio');
cpSync(sourceUnpackedDir, unpackedDir, { recursive: true, dereference: true });

const unpackedExe = path.join(unpackedDir, 'Flow Studio.exe');
const packagedMcpEntry = path.join(unpackedDir, 'resources', 'backend', 'mcp.js');
const packagedWebDir = path.join(unpackedDir, 'resources', 'web');
const packagedLogoEngineDir = path.join(unpackedDir, 'resources', 'logo-engine');

async function freePort() {
  const srv = createServer();
  srv.listen(0, '127.0.0.1');
  await once(srv, 'listening');
  const { port } = srv.address();
  await new Promise((resolve) => srv.close(resolve));
  return port;
}

async function runSmoke(extraEnv) {
  const env = { ...process.env, ...extraEnv };
  delete env.ELECTRON_RUN_AS_NODE;
  const { stdout, stderr } = await execFileAsync(unpackedExe, ['--smoke-test'], {
    cwd: unpackedDir,
    env,
    timeout: 45000,
    windowsHide: true,
  });
  const line = stdout
    .split(/\r?\n/)
    .find((entry) => entry.startsWith('FLOW_STUDIO_SMOKE_OK '));
  if (!line) {
    throw new Error(`Smoke test marker missing.\nstdout:\n${stdout}\nstderr:\n${stderr}`);
  }
  return JSON.parse(line.slice('FLOW_STUDIO_SMOKE_OK '.length));
}

try {
  // Case 1: Managed mode from isolated directory outside repo
  const managedDir = mkdtempSync(path.join(tmpdir(), 'flow-desktop-managed-'));
  const managedPort = await freePort();
  const managedCdpPort = await freePort();
  const screenshotPath = process.env.FLOW_SMOKE_SCREENSHOT || '';
  try {
    const probe = await runSmoke({
      FLOW_DATA_DIR: managedDir,
      FLOW_PORT: String(managedPort),
      FLOW_CDP_PORT: String(managedCdpPort),
      ...(screenshotPath ? { FLOW_SMOKE_SCREENSHOT: screenshotPath } : {}),
    });
    assert.equal(probe.hasBridge, true, 'preload bridge must be exposed');
    assert.equal(probe.hasBrand, true, 'Studio React UI must mount');
    assert.equal(probe.brandText, 'Flow Studio', 'desktop header must display Flow Studio');
    assert.equal(probe.hasOutputsBtn, true, 'desktop outputs folder button must render');
    assert.equal(probe.hasProfilesBtn, true, 'desktop profiles manager button must render');
    assert.equal(probe.title, 'Flow Studio');
    assert.equal(probe.statusState, 'stopped');
    assert.deepEqual(probe.consoleErrors, [], 'desktop renderer must have zero console errors');
    assert.equal(probe.status.daemonOwner, 'managed');
    assert.equal(probe.status.daemonReady, true);
    assert.equal(probe.status.appVersion, '0.2.0');
    assert.ok(typeof probe.status.cliBinPath === 'string' && probe.status.cliBinPath.endsWith('gflow.cmd'));
    assert.equal(existsSync(path.join(managedDir, 'daemon.lock.json')), false, 'managed daemon must stop cleanly on exit');
    console.log('PASS [1/3] Isolated managed mode verified:', JSON.stringify(probe));
  } finally {
    await delay(200);
    safeRmDir(managedDir);
  }

  // Case 2: External mode — Flow Studio attaches to existing daemon and leaves it running on exit
  const externalDir = mkdtempSync(path.join(tmpdir(), 'flow-desktop-external-'));
  const externalPort = await freePort();
  const externalCdpPort = await freePort();
  const { startDaemon } = await import('../../backend/dist/daemon.js');
  const { resolveConfig } = await import('../../backend/dist/config.js');
  const externalConfig = resolveConfig({
    ...process.env,
    FLOW_DATA_DIR: externalDir,
    FLOW_PORT: String(externalPort),
    FLOW_CDP_PORT: String(externalCdpPort),
  });
  const externalDaemon = await startDaemon(externalConfig);
  try {
    const probe = await runSmoke({
      FLOW_DATA_DIR: externalDir,
      FLOW_PORT: String(externalPort),
      FLOW_CDP_PORT: String(externalCdpPort),
    });
    assert.equal(probe.hasBridge, true);
    assert.equal(probe.hasBrand, true);
    assert.equal(probe.status.daemonOwner, 'external', 'must attach as external daemon');
    assert.equal(probe.status.daemonReady, true);

    const healthRes = await fetch(`http://127.0.0.1:${externalPort}/api/v1/health`);
    assert.equal(healthRes.status, 200, 'external daemon must remain alive after Flow Studio quits');
    const health = await healthRes.json();
    assert.equal(health.ok, true);
    console.log('PASS [2/3] Isolated external attach mode verified:', JSON.stringify(probe));

    // Case 3: Packaged MCP server executed via isolated Flow Studio.exe with ELECTRON_RUN_AS_NODE=1
    const transport = new StdioClientTransport({
      command: unpackedExe,
      args: [packagedMcpEntry],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        FLOW_DATA_DIR: externalDir,
        FLOW_PORT: String(externalPort),
        FLOW_CDP_PORT: String(externalCdpPort),
        FLOW_WEB_DIST_DIR: packagedWebDir,
        FLOW_LOGO_ENGINE_DIR: packagedLogoEngineDir,
      },
      stderr: 'pipe',
    });
    const mcpClient = new Client({ name: 'desktop-packaged-mcp-test', version: '1' });
    try {
      await mcpClient.connect(transport);
      const { tools } = await mcpClient.listTools();
      assert.equal(tools.length, 10, 'packaged MCP server must expose all 10 Flow tools');
      const statusRes = await mcpClient.callTool({ name: 'flow_status', arguments: {} });
      assert.ok(!statusRes.isError, JSON.stringify(statusRes.content));
      const parsed = JSON.parse(statusRes.content[0].text);
      assert.equal(parsed.profile.id, 'default');
      console.log('PASS [3/3] Isolated packaged MCP stdio via Flow Studio.exe verified (10 tools, flow_status ok)');
    } finally {
      await mcpClient.close();
      await delay(300);
    }
  } finally {
    await externalDaemon.stop();
    await delay(200);
    safeRmDir(externalDir);
  }
} finally {
  await delay(300);
  safeRmDir(isolatedInstallRoot);
}

console.log('ALL ISOLATED PACKAGED DESKTOP CHECKS PASSED');
