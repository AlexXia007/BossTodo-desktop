const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const base = 'https://github.com/AlexXia007/BossTodo-desktop/releases/download/';
const release = 'boss-todo-ui-2026-12-25';
const report = JSON.parse(fs.readFileSync(path.join(root, 'output/readme-current/capture-report.json'), 'utf8'));
assert.equal(report.passed, true);
assert.equal(report.captures.length, 11);
assert.equal(report.productionDataTouched, false);
const assets = new Map(report.captures.map(item => [item.file, item]));
const referenced = new Set();
for (const file of ['README.md', 'README.en.md', 'docs/PRODUCT-STORY.md']) {
  const text = fs.readFileSync(path.join(root, file), 'utf8');
  for (const match of text.matchAll(/!\[[^\]]*\]\((https:\/\/[^)]+)\)/g)) {
    const url = new URL(match[1]);
    assert.equal(url.origin, 'https://github.com');
    const filename = url.pathname.split('/').at(-1);
    if (filename.endsWith('-ai-dialog.png')) {
      assert(match[1].startsWith(`${base}boss-todo-story-2026-12-21/`));
      continue;
    }
    assert(match[1].startsWith(`${base}${release}/`), `Stale product image reference: ${file}`);
    assert(assets.has(filename), `Missing screenshot: ${filename}`);
    referenced.add(filename);
  }
}
assert.equal(referenced.size, 11);
for (const asset of assets.values()) {
  const buffer = fs.readFileSync(path.join(root, 'output/readme-current/screenshots', asset.file));
  assert.equal(buffer.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
  assert.equal(crypto.createHash('sha256').update(buffer).digest('hex'), asset.sha256);
  assert.equal(buffer.length, asset.bytes);
}
console.log('PASS README/product-story images reference all 11 current verified Electron captures; historical dialogues labeled separately');
