'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { pipeline } = require('node:stream/promises');
const { createGzip } = require('node:zlib');

const root = path.resolve(__dirname, '..');
function command(program, args, stdio = 'inherit') {
  const child = spawn(program, args, { cwd: root, stdio, windowsHide: true });
  const done = new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', code => code === 0 ? resolve() : reject(new Error(`${program} failed (${code})`)));
  });
  done.catch(() => {});
  return { child, done };
}
async function digest(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return { path: file, bytes: (await fsp.stat(file)).size, sha256: hash.digest('hex') };
}
async function main() {
  const stamp = `admin-${new Date().toISOString().replace(/\D/g, '').slice(0, 14)}`;
  const directory = path.join(root, 'output', 'server-delivery', stamp);
  await fsp.mkdir(path.dirname(directory), { recursive: true });
  await fsp.mkdir(directory);
  const runtimeImage = `bosstodo-runtime:${stamp}`, identityImage = `bosstodo-identity:${stamp}`;
  await command('docker', ['build', '--build-arg', 'PUBLIC_BASE_PATH=/bosstodo/admin/', '-t', runtimeImage, '.']).done;
  await command('docker', ['build', '-f', 'docker/keycloak/Dockerfile', '-t', identityImage, '.']).done;
  const images = path.join(directory, 'images.tar.gz');
  const exporting = command('docker', ['save', runtimeImage, identityImage], ['ignore', 'pipe', 'inherit']);
  await Promise.all([exporting.done, pipeline(exporting.child.stdout, createGzip(), fs.createWriteStream(images, { flags: 'wx' }))]);
  const source = path.join(directory, 'source.tar.gz');
  await command('tar', ['-czf', source,
    '--exclude=admin-ui/node_modules', '--exclude=admin-ui/output', '--exclude=admin-ui/dist',
    '--exclude=identity-provider/target', '--exclude=__pycache__', '--exclude=*.pyc',
    'Dockerfile', '.dockerignore', 'package.json', 'package-lock.json', 'docker-compose.server.yml',
    'docker', 'scripts', 'src', 'vendor', 'identity-provider', 'admin-ui', 'deploy', 'config', 'docs']).done;
  const report = { directory, runtimeImage, identityImage, files: [await digest(images), await digest(source)],
    productionDeployed: false, preparedAt: new Date().toISOString() };
  await fsp.writeFile(path.join(directory, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report, null, 2));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
