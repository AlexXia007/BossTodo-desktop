const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const han = /\p{Script=Han}/u;
const releases = text => [...text.matchAll(/\]\((https:\/\/github\.com\/AlexXia007\/BossTodo-desktop\/releases\/download\/[^)]+)\)/g)].map(m => m[1]);
const versions = text => [...text.matchAll(/^## .*?(\d+\.\d+\.\d+(?:-[\w.]+)?)/gm)].map(m => m[1]);
for (const base of ['README', 'CHANGELOG', 'docs/AGENT-INSTALL']) {
  const zh = read(`${base}.md`), en = read(`${base}.en.md`);
  assert(zh.slice(0, 140).includes(`[English](${path.basename(base)}.en.md)`));
  assert(en.slice(0, 140).includes(`[简体中文](${path.basename(base)}.md)`));
  assert(!han.test(en.replace('[简体中文]', '')), `Unexpected Chinese prose in ${base}.en.md`);
  assert.deepEqual(releases(zh), releases(en), `Mismatched downloads or images in ${base}`);
  for (const [text, english] of [[zh, false], [en, true]]) {
    for (const [, link] of text.matchAll(/\]\(([^)]+)\)/g)) {
      if (!link.startsWith('https://')) assert(fs.existsSync(path.resolve(root, path.dirname(base), link.split('#')[0])), link);
    }
    if (base === 'CHANGELOG') continue;
    for (const item of ['Codex','Claude Code','WorkBuddy','MCP','/account/agents']) assert(text.includes(item), item);
    assert(releases(text).some(link => link.endsWith('.exe')));
    assert(releases(text).some(link => /\/BossTodo-Skills-[^/]+\.zip$/.test(link)));
    if (base === 'README') {
      const images = [...text.matchAll(/!\[([^\]]+)\]\(/g)];
      assert(images.length >= 11 && images.every(m => han.test(m[1]) !== english));
      assert(text.includes(english ? 'AI era' : 'AI 时代'));
      assert(text.includes(`](docs/AGENT-INSTALL${english ? '.en' : ''}.md)`));
      assert(text.includes(`](CHANGELOG${english ? '.en' : ''}.md)`));
    }
  }
}
assert.deepEqual(versions(read('CHANGELOG.md')), versions(read('CHANGELOG.en.md')));
assert.equal(versions(read('CHANGELOG.md'))[0], require('../package.json').version);
assert(read('AGENTS.md').includes('verify-bilingual-docs.cjs'));
console.log('PASS language switches, setup links, image localization, downloads and version history');
