'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const electronDist = path.join(root, 'node_modules/electron/dist');
const installedVersion = require('electron/package.json').version;
if (fs.readFileSync(path.join(electronDist, 'version'), 'utf8').trim().replace(/^v/, '') !== installedVersion) {
  throw new Error('Local Electron distribution does not match the installed version; reinstall Electron first.');
}
const output = path.resolve(root, process.env.BOSSTODO_BUILD_OUTPUT_DIR || 'dist');
const result = spawnSync(process.execPath, [
  '--require', path.join(__dirname, 'windows-builder-file-io.cjs'),
  path.join(root, 'node_modules/electron-builder/cli.js'), '--publish', 'never',
  '-c.electronDist=' + electronDist, '-c.directories.output=' + output, ...process.argv.slice(2)
], { cwd: root, stdio: 'inherit', windowsHide: true,
  env: { ...process.env, BOSSTODO_BUILD_OUTPUT_DIR: output } });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
