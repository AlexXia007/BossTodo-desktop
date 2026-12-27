const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

async function main() {
  const root = path.resolve(__dirname, '..');
  const desktop = process.env.BOSSTODO_DESKTOP_ROOT || path.resolve(root, '../MoliTodo-source');
  const source = path.join(desktop, 'src/shared/sync-contract');
  const manifest = JSON.parse(await fs.readFile(path.join(source, 'package.json'), 'utf8'));
  if (manifest.name !== '@bosstodo/sync-contract' || require('../package.json').dependencies[manifest.name] !== `file:vendor/bosstodo-sync-contract-${manifest.version}.tgz`) {
    throw new Error('Update the private dependency version before packing a new contract version.');
  }
  const npm = process.env.npm_execpath;
  if (!npm) throw new Error('Run this script through npm run contract:update.');
  await fs.mkdir(path.join(root, 'vendor'), { recursive: true });
  const result = await promisify(execFile)(process.execPath,
    [npm, 'pack', source, '--pack-destination', path.join(root, 'vendor'), '--json'], {
      cwd: root, windowsHide: true
    });
  const packed = JSON.parse(result.stdout)[0];
  console.log(JSON.stringify({ filename: packed.filename, integrity: packed.integrity, files: packed.files.map((file) => file.path) }, null, 2));
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
