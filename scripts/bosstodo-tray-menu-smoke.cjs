'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const Module = require('node:module');

// 用最小的 Electron 与 electron-store 替身加载主进程窗口管理器，不启动真实应用。
const tray = {
  handlers: {},
  menus: [],
  popups: 0,
  on(event, handler) { this.handlers[event] = handler; },
  setContextMenu(menu) { this.menus.push(menu.template); },
  setToolTip() {},
  popUpContextMenu() { this.popups += 1; }
};
class MemoryStore {
  constructor(options) { this.data = structuredClone(options.defaults || {}); }
  get(key, fallback) {
    const value = key.split('.').reduce((node, part) => (node == null ? undefined : node[part]), this.data);
    return value === undefined ? fallback : value;
  }
  set(key, value) {
    const parts = key.split('.');
    let node = this.data;
    for (const part of parts.slice(0, -1)) node = node[part] ||= {};
    node[parts[parts.length - 1]] = value;
    return this;
  }
}
const electron = {
  BrowserWindow: class {},
  Tray: class { constructor() { return tray; } },
  Menu: { buildFromTemplate: (template) => ({ template }) },
  app: { getPath: () => os.tmpdir(), isPackaged: false },
  nativeImage: { createFromPath: () => ({ isEmpty: () => false, resize: () => ({}) }) },
  screen: { on() {} }
};
const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electron;
  if (request === 'electron-store') return MemoryStore;
  return originalLoad.call(this, request, parent, isMain);
};
const WindowManager = require('../src/main/window-manager.js');
Module._load = originalLoad;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const manager = new WindowManager(null);
manager.resolveResource = (resource) => path.join(__dirname, '..', resource);
const opened = [];
manager.createTaskManagerWindow = (options = {}) => { opened.push(options); };

(async () => {
  manager.createTray();
  // createTray 自己会先建一次菜单，等它完成后再开始断言。
  await wait(0);
  tray.menus.length = 0;

  // 已连接云端且今天有任务：第一行显示“打开任务管理”和今天数量。
  manager.appInstance = { cloud: { accessState: () => ({ allowed: true }) } };
  manager.taskService = { getSnapshot: async () => ({ counts: { today: 3 } }) };
  await manager.updateTrayMenu();
  const template = tray.menus[0];
  assert.deepEqual(template.map((item) => item.label || item.type),
    ['打开任务管理（今天 3）', '隐藏悬浮入口', '设置', 'separator', '退出 BossTodo']);
  await template[0].click();
  assert.deepEqual(opened, [{ timeFilter: 'today' }], '第一行打开任务管理并显示今天的任务');
  await template[1].click();
  await wait(0);
  assert.equal(tray.menus[1][1].label, '显示悬浮入口', '悬浮入口开关切换后更新菜单文字');

  // 未连接云端时第一行只显示“打开任务管理”。
  manager.appInstance = null;
  await manager.updateTrayMenu();
  assert.equal(tray.menus.at(-1)[0].label, '打开任务管理');

  // 双击：显示任务管理窗口，不改变窗口当前的筛选，并取消还没弹出的单击菜单。
  tray.handlers.click();
  await wait(60);
  assert.equal(tray.popups, 0, '单击先等待双击判定');
  tray.handlers['double-click']();
  assert.deepEqual(opened.at(-1), {}, '双击只显示窗口，不带筛选条件');
  await wait(600);
  assert.equal(tray.popups, 0, '双击后不再弹出菜单');

  // 单击：超过双击间隔后弹出菜单；右键：立即弹出菜单。
  tray.handlers.click();
  await wait(600);
  assert.equal(tray.popups, 1, '单击在双击间隔后弹出菜单');
  tray.handlers['right-click']();
  assert.equal(tray.popups, 2, '右键立即弹出菜单');

  // 悬浮入口显示新图标，不再显示字母 B；图标源文件随仓库分发。
  const floating = fs.readFileSync(path.join(__dirname, '../src/renderer/src/components/float_view/FloatingIcon.vue'), 'utf8');
  assert.match(floating, /src="\/icon-3\.png"/);
  assert.doesNotMatch(floating, /<span>B<\/span>/);
  for (const file of ['../resources/icon.svg', '../resources/tray-icon.svg']) {
    assert.match(fs.readFileSync(path.join(__dirname, file), 'utf8'), /<svg[\s\S]+<\/svg>/);
  }
  const metadata = require('../package.json');
  assert.equal(metadata.scripts['test:tray'], 'node scripts/bosstodo-tray-menu-smoke.cjs');
  assert.match(metadata.scripts.test, /npm run test:tray\b/);
  console.log('PASS BossTodo tray menu order, double-click, right-click and icon wiring');
})().catch((error) => { console.error(error); process.exit(1); });
