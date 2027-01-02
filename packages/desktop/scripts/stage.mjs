import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import * as esbuild from 'esbuild';

const desktopDir = path.resolve(import.meta.dirname, '..');
const repoRoot = path.resolve(desktopDir, '../..');
const distDir = path.join(desktopDir, 'dist');
const stageDir = path.join(desktopDir, 'stage');
const iconsDir = path.join(desktopDir, 'assets', 'icons');

if (!existsSync(path.join(iconsDir, 'app.ico'))) {
  execFileSync(process.execPath, [path.join(import.meta.dirname, 'generate-icons.mjs')], {
    stdio: 'inherit',
  });
}

rmSync(distDir, { recursive: true, force: true });
rmSync(stageDir, { recursive: true, force: true });
mkdirSync(distDir, { recursive: true });
mkdirSync(path.join(stageDir, 'backend', 'node_modules'), { recursive: true });
mkdirSync(path.join(stageDir, 'bin'), { recursive: true });

// 1. Bundle Electron main & sandboxed CommonJS preload scripts
await esbuild.build({
  entryPoints: [path.join(desktopDir, 'src', 'main.ts')],
  outfile: path.join(distDir, 'main.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
});

await esbuild.build({
  entryPoints: [path.join(desktopDir, 'src', 'preload.ts')],
  outfile: path.join(distDir, 'preload.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node24',
  external: ['electron'],
  sourcemap: true,
  logLevel: 'info',
});

// 2. Bundle backend daemon, MCP server, and CLI with playwright-core external (zero workspace symlinks)
const esmRequireBanner =
  "import { createRequire as __flowCreateRequire } from 'node:module'; const require = __flowCreateRequire(import.meta.url);";

for (const entry of ['daemon', 'mcp', 'cli']) {
  await esbuild.build({
    entryPoints: [path.join(repoRoot, 'packages', 'backend', 'src', `${entry}.ts`)],
    outfile: path.join(stageDir, 'backend', `${entry}.js`),
    bundle: true,
    platform: 'node',
    format: 'esm',
    target: 'node24',
    external: ['playwright-core'],
    banner: { js: esmRequireBanner },
    sourcemap: false,
    logLevel: 'info',
  });
}

writeFileSync(
  path.join(stageDir, 'backend', 'package.json'),
  JSON.stringify(
    {
      name: 'flow-studio-backend-runtime',
      version: '0.2.0',
      private: true,
      type: 'module',
    },
    null,
    2
  )
);

// 3. Copy playwright-core with symlinks dereferenced (keep a clean non-node_modules source for electron-builder)
const playwrightSrc = path.join(repoRoot, 'node_modules', 'playwright-core');
if (!existsSync(playwrightSrc)) {
  throw new Error(`playwright-core not found at ${playwrightSrc}. Run npm install first.`);
}
cpSync(playwrightSrc, path.join(stageDir, 'backend', 'node_modules', 'playwright-core'), {
  recursive: true,
  dereference: true,
});
cpSync(playwrightSrc, path.join(stageDir, 'playwright-core'), {
  recursive: true,
  dereference: true,
});

// 4. Copy built Web Studio static assets
const webDistSrc = path.join(repoRoot, 'packages', 'web', 'dist');
if (!existsSync(path.join(webDistSrc, 'index.html'))) {
  throw new Error(`Web Studio dist not found at ${webDistSrc}. Run npm run build:web first.`);
}
cpSync(webDistSrc, path.join(stageDir, 'web'), { recursive: true, dereference: true });

// 4b. Copy SHA-256 verified logo-removal engine assets
const logoEngineSrc = path.join(repoRoot, 'packages', 'backend', 'dist', 'logo-engine');
if (!existsSync(path.join(logoEngineSrc, 'video-preview.html'))) {
  throw new Error(`Logo engine assets not found at ${logoEngineSrc}. Run npm run build:backend first.`);
}
cpSync(logoEngineSrc, path.join(stageDir, 'logo-engine'), { recursive: true, dereference: true });

// 5. Copy unpacked MV3 browser companion extension
const extSrc = path.join(repoRoot, 'packages', 'extension');
if (!existsSync(path.join(extSrc, 'manifest.json'))) {
  throw new Error(`Extension directory not found at ${extSrc}.`);
}
cpSync(extSrc, path.join(stageDir, 'extension'), { recursive: true, dereference: true });

// 6. Write Windows command shims for MCP and interactive CLI
writeFileSync(
  path.join(stageDir, 'bin', 'gflow-mcp.cmd'),
  [
    '@echo off',
    'setlocal',
    'set "ELECTRON_RUN_AS_NODE=1"',
    'set "FLOW_WEB_DIST_DIR=%~dp0..\\web"',
    'set "FLOW_LOGO_ENGINE_DIR=%~dp0..\\logo-engine"',
    '"%~dp0..\\..\\Flow Studio.exe" "%~dp0..\\backend\\mcp.js" %*',
    '',
  ].join('\r\n')
);

writeFileSync(
  path.join(stageDir, 'bin', 'gflow.cmd'),
  [
    '@echo off',
    'setlocal',
    'set "FLOW_WEB_DIST_DIR=%~dp0..\\web"',
    'set "FLOW_LOGO_ENGINE_DIR=%~dp0..\\logo-engine"',
    'where node >nul 2>nul',
    'if %errorlevel%==0 (',
    '  node "%~dp0..\\backend\\cli.js" %*',
    ') else (',
    '  set "ELECTRON_RUN_AS_NODE=1"',
    '  "%~dp0..\\..\\Flow Studio.exe" "%~dp0..\\backend\\cli.js" %*',
    ')',
    '',
  ].join('\r\n')
);

console.log('Staged desktop runtime artifacts in', stageDir);
