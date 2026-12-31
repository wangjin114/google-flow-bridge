import { existsSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const desktopDir = path.resolve(import.meta.dirname, '..');
const repoRoot = path.resolve(desktopDir, '../..');
const localElectronDist = path.join(repoRoot, 'node_modules', 'electron', 'dist');

const builderBin = path.join(
  repoRoot,
  'node_modules',
  '.bin',
  process.platform === 'win32' ? 'electron-builder.cmd' : 'electron-builder'
);

const args = ['--config', 'electron-builder.yml', '--win', '--x64', ...process.argv.slice(2)];
if (existsSync(path.join(localElectronDist, 'electron.exe'))) {
  args.push(`--config.electronDist=${localElectronDist}`);
}

const result = spawnSync(builderBin, args, {
  cwd: desktopDir,
  stdio: 'inherit',
  shell: process.platform === 'win32',
  env: {
    ...process.env,
    ...(process.env.ELECTRON_BUILDER_BINARIES_MIRROR || process.env.CI
      ? {}
      : { ELECTRON_BUILDER_BINARIES_MIRROR: 'https://npmmirror.com/mirrors/electron-builder-binaries/' }),
  },
});

if (result.error) {
  console.error(result.error);
  process.exit(1);
}
process.exit(result.status ?? 1);
