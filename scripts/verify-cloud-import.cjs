'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const root = path.join(__dirname, '..', 'cloud');
const required = [
  'package.json', 'package-lock.json', 'README.md', 'AGENTS.md', 'Dockerfile', '.dockerignore',
  'docker-compose.local.yml', 'docker-compose.server.yml', '.env.example',
  'src/server.js', 'src/app.js', 'src/agent-pairing-service.js', 'src/agent-domain-service.js',
  'admin-ui/package.json', 'identity-provider', 'vendor/bosstodo-sync-contract-3.0.1.tgz',
  'docs/云端连接与部署说明.md'
];
for (const relative of required) {
  assert(fs.existsSync(path.join(root, relative)), 'Missing cloud file: ' + relative);
}

const forbiddenDirectories = new Set(['node_modules', 'dist', 'output', 'tmp', '.runtime', 'history']);
const forbiddenExtensions = /\.(db|db-shm|db-wal|log|zip|exe|blockmap|pem|key)$/i;
const files = [];
const walk = directory => {
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      assert(!forbiddenDirectories.has(entry.name), 'Cloud import contains generated directory: ' + absolute);
      walk(absolute);
    } else if (entry.isFile()) {
      assert(!forbiddenExtensions.test(entry.name), 'Cloud import contains generated or sensitive file: ' + absolute);
      assert(entry.name !== '.env', 'Cloud import contains a real .env file: ' + absolute);
      files.push(absolute);
    }
  }
};
// Verify publishable repository content, excluding ignored dependency/build
// trees required by local tests and packaging.
const publishable = execFileSync('git', ['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', 'cloud'],
  { cwd: path.resolve(root, '..'), encoding: 'utf8' }).split('\0').filter(Boolean);
for (const relative of publishable) {
  assert(!relative.split('/').some(part => forbiddenDirectories.has(part)), 'Generated cloud content: ' + relative);
  assert(!forbiddenExtensions.test(relative), 'Generated or sensitive cloud file: ' + relative);
  assert(!relative.split('/').some(part => part === '.env'), 'Real environment file in cloud source');
  files.push(path.resolve(root, '..', relative));
}

const secretPatterns = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----\s*[A-Za-z0-9+/=\s]{100,}/,
  /ghp_[A-Za-z0-9]{20,}/,
  /AKIA[0-9A-Z]{16}/,
  /218\.244\.144\.57/
];
for (const file of files) {
  const text = fs.readFileSync(file, 'utf8');
  for (const pattern of secretPatterns) {
    assert(!pattern.test(text), 'Cloud import contains sensitive content: ' + file);
  }
}

const packageJson = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
assert.equal(packageJson.dependencies['@bosstodo/sync-contract'], 'file:vendor/bosstodo-sync-contract-3.0.1.tgz');
const compose = fs.readFileSync(path.join(root, 'docker-compose.server.yml'), 'utf8');
assert(compose.includes('boss-todo-3.0.9/BossTodo-Skills-3.0.9.zip'), 'Cloud must advertise the current Skill package');
console.log(JSON.stringify({ ok: true, files: files.length, required: required.length, contract: '3.0.1' }));
