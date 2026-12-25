const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const read = name => fs.readFileSync(path.join(root, name), 'utf8');
const readme = read('README.md');
const changelog = read('CHANGELOG.md');
const contributors = read('AGENTS.md');
assert(readme.startsWith('# BossTodo · Your Personal Secretary'));
assert.match(readme, /^## Tell it once\. Your secretary keeps track\./m);
assert(readme.includes('**我们的目标，是做好个人 AI Todo'));
for (const phrase of [
  'See today\'s work at a glance', '五个时间入口常驻',
  'A meeting in an hour?', '## 一小时后有会',
  'Delegate the work.', '## 交代给同事的事',
  'Plan the week', '## 把这一周的工作',
  'Let the follow-up run in the background', '## 有人惦记后续',
  'Set how your secretary works with you', '## 设置秘书如何配合你',
  'Built for people who move work forward', '## 给需要亲自推进事情的人',
  'What is included today', '## 当前版本包含什么',
  'Development', '## 本地开发',
  'Open source and credits', '## 开源与致谢'
]) assert(readme.includes(phrase), `Missing bilingual README section: ${phrase}`);
assert(readme.includes('[Changelog / 更新日志](CHANGELOG.md)'));
assert(changelog.startsWith('# Changelog / 更新日志'));
assert.match(changelog, /## Unreleased \/ 未发布/);
assert.match(changelog, /## \[3\.0\.0-dev\.2\] - 2026-12-22 \/ 已发布/);
assert(changelog.includes('source commits and preview image releases are not installer or cloud releases'));
assert(contributors.includes('README 对外主文案用英文、中文逐段对照'));
assert(contributors.includes('CHANGELOG.md'));
assert(contributors.includes('已发布版本与未发布源码变化分开列示'));
assert(read('docs/VALIDATION.md').includes('README and'));
assert(read('docs/VALIDATION.md').includes('`CHANGELOG.md`'));
const imageAlt = [...readme.matchAll(/!\[([^\]]+)\]\(https:\/\/[^)]+\)/g)].map(match => match[1]);
assert.equal(imageAlt.length, 11);
assert(imageAlt.every(value => value.includes(' / ') && /[\u3400-\u9fff]/u.test(value)),
  'Every README product image must include English and Chinese alt text');
console.log('PASS README language pairing, changelog release state and future update convention');
