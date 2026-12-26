'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const manifest = require('../package.json');
const lock = require('../package-lock.json');
const { PUBLIC_CLOUD_URL, LOOPBACK_CLOUD_URL, defaultCloudUrl } = require('../src/main/cloud/default-cloud');

assert(require('semver').valid(manifest.version));
assert.equal(lock.version, manifest.version);
assert.equal(lock.packages[''].version, manifest.version);
assert.deepEqual(lock.packages[''].dependencies, manifest.dependencies);
assert.deepEqual(lock.packages[''].devDependencies, manifest.devDependencies);
assert.equal(PUBLIC_CLOUD_URL, 'https://ai.zhongcaowa.cn/bosstodo');
assert.equal(defaultCloudUrl({ NODE_ENV: 'production' }), PUBLIC_CLOUD_URL);
assert.equal(defaultCloudUrl({ NODE_ENV: 'development' }), LOOPBACK_CLOUD_URL);
assert.equal(defaultCloudUrl({ NODE_ENV: 'development', BOSSTODO_CLOUD_PORT: '14318', BOSSTODO_CLOUD_PATH: '/bosstodo' }),
  'http://127.0.0.1:14318/bosstodo');
assert.equal(defaultCloudUrl({ NODE_ENV: 'development', BOSSTODO_CLOUD_PORT: '24318', BOSSTODO_CLOUD_PATH: '/team/' }),
  'http://127.0.0.1:24318/team');
assert.throws(() => defaultCloudUrl({ NODE_ENV: 'development', BOSSTODO_CLOUD_PATH: '//other-host' }), /plain URL path/);
assert.equal(defaultCloudUrl({ NODE_ENV: 'production', BOSSTODO_CLOUD_ORIGIN: 'https://sync.example.test/bosstodo' }),
  'https://sync.example.test/bosstodo');
assert.match(fs.readFileSync('src/main/main.js', 'utf8'), /defaultServerUrl:\s*defaultCloudUrl\(\)/);
assert.match(fs.readFileSync('src/renderer/src/components/v2/CloudSettings.vue', 'utf8'),
  /:placeholder="state\?\.defaultServerUrl/);
for (const file of ['src/renderer/src/components/v2/CloudSettings.vue','src/renderer/src/components/v2/AccountSignIn.vue']) {
  const source = fs.readFileSync(file, 'utf8');
  assert(source.includes('developmentHelp'));
}
assert.equal(manifest.build.publish, undefined);

const extras = manifest.build.extraResources || [];
for (const expected of [
  ['skills/ai-secretary-codex-core', 'skills/ai-secretary-codex-core'],
  ['skills/bosstodo-mcp', 'skills/bosstodo-mcp'],
  ['scripts/install-skills.ps1', 'scripts/install-skills.ps1']
]) {
  assert(extras.some(item => item.from === expected[0] && item.to === expected[1]), 'Missing installed resource: ' + expected[1]);
}

const skillRoots = ['skills/ai-secretary-codex-core', 'skills/bosstodo-mcp'];
let skillFiles = 0;
for (const relativeRoot of skillRoots) {
  assert(fs.existsSync(path.join(relativeRoot, 'SKILL.md')), 'Missing Skill entry: ' + relativeRoot);
  const walk = directory => {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, item.name);
      assert(!item.isSymbolicLink(), 'Unexpected linked Skill file: ' + absolute);
      if (item.isDirectory()) walk(absolute);
      else if (item.isFile() && !item.name.endsWith('.pyc')) skillFiles++;
    }
  };
  walk(relativeRoot);
}
assert.equal(skillFiles, 28);
const docs = fs.readFileSync('docs/AGENT-INSTALL.md', 'utf8');
assert(docs.includes('BOSSTODO_MCP_TOKEN'));
assert(docs.includes('[mcp_servers.bosstodo]'));
assert(docs.includes('协议 **3**'));
assert(docs.includes('/.well-known/bosstodo'));
assert(docs.includes('127.0.0.1:14318/bosstodo'));
assert(docs.includes('PostgreSQL 数据库使用'));
assert(docs.includes('ai.zhongcaowa.cn/bosstodo/mcp'));
assert(fs.readFileSync('skills/README.md', 'utf8').includes('scripts/install-skills.ps1'));
const agents = fs.readFileSync('AGENTS.md', 'utf8');
assert(agents.includes('版本必须严格大于上一次 GitHub Release'));
assert(agents.includes('必须先递增 `package.json` 与 `package-lock.json`'));

const secretPatterns = [
  /-----BEGIN (?:RSA |EC |OPENSSH )?PRIVATE KEY-----/,
  /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{30,}|AKIA[0-9A-Z]{16})\b/,
  /https?:\/\/[^/\s:@]+:[^/\s@]+@/
];
for (const relativeRoot of skillRoots) {
  const walk = directory => {
    for (const item of fs.readdirSync(directory, { withFileTypes: true })) {
      const absolute = path.join(directory, item.name);
      if (item.isDirectory()) walk(absolute);
      else if (item.isFile() && !item.name.endsWith('.pyc')) {
        const content = fs.readFileSync(absolute, 'utf8');
        for (const pattern of secretPatterns) assert(!pattern.test(content), 'Potential credential in ' + absolute);
        assert(!/D:[\\/]myitem[\\/]BossTodo|C:[\\/]Users[\\/]Administrator/i.test(content), 'Machine-specific path in ' + absolute);
      }
    }
  };
  walk(relativeRoot);
}
console.log(JSON.stringify({ ok: true, version: manifest.version, publicCloudDefault: PUBLIC_CLOUD_URL,
  skills: skillRoots, skillFiles, mcpDocs: true, installedSkillResources: extras.length }));
