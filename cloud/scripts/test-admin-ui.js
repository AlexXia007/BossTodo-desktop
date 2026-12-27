const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const root = path.resolve(__dirname, '..');
const uiRoot = path.join(root, 'admin-ui');
const outputDir = path.join(uiRoot, 'output');
fs.mkdirSync(outputDir, { recursive: true });

function run(label, args, options = {}) {
  console.log(`\n[admin-ui] ${label}`);
  const result = spawnSync(process.execPath, args, {
    cwd: uiRoot,
    stdio: 'inherit',
    env: process.env,
    ...options,
  });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}

run('组件与 API 单测', [path.join(uiRoot, 'node_modules/vitest/vitest.mjs'), 'run']);
for (const basePath of ['/bosstodo/admin/', '/admin/']) {
  run(`浏览器流程 ${basePath}`, [path.join(uiRoot, 'scripts/ui-smoke.mjs')], {
    env: { ...process.env, PUBLIC_BASE_PATH: basePath },
  });
}

console.log('\n后台管理 UI 验收通过。');
