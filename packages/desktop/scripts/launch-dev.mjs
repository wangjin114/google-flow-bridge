import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

const desktopDir = path.resolve(import.meta.dirname, '..');
const repoRoot = path.resolve(desktopDir, '../..');
const electronExe = path.join(repoRoot, 'node_modules', 'electron', 'dist', 'electron.exe');

if (!existsSync(electronExe)) {
  console.error(`Electron binary not found at ${electronExe}. Run npm install first.`);
  process.exit(1);
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;

const child = spawn(electronExe, [desktopDir, ...process.argv.slice(2)], {
  cwd: desktopDir,
  env,
  stdio: 'inherit',
});

child.on('exit', (code, signal) => {
  if (signal) process.exit(1);
  process.exit(code ?? 0);
});
