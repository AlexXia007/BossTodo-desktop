const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const { _electron: electron } = require('playwright');

const root = path.resolve(__dirname, '..');
const output = path.join(root, 'tmp', 'pause-time-tests');

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return String(port);
}

async function main() {
  await fs.mkdir(output, { recursive: true });
  const profile = await fs.mkdtemp(path.join(output, 'profile-'));
  const app = await electron.launch({
    executablePath: process.env.BOSSTODO_TEST_EXECUTABLE || require('electron'),
    cwd: root,
    args: process.env.BOSSTODO_TEST_EXECUTABLE ? [] : ['.'],
    env: {
      ...process.env,
      NODE_ENV: 'production',
      BOSSTODO_USER_DATA_DIR: profile,
      BOSSTODO_CACHE_DIR: path.join(profile, 'cache'),
      BOSSTODO_API_PORT: await freePort(),
      BOSSTODO_E2E_SKIP_SINGLE_INSTANCE: '1',
      BOSSTODO_E2E_DISABLE_GPU: '1'
    }
  });

  try {
    assert.equal(path.resolve(await app.evaluate(({ app: electronApp }) => electronApp.getPath('userData'))), profile);
    const manager = app.windows().find((page) => page.url().includes('task-manager'))
      || await app.waitForEvent('window', { predicate: (page) => page.url().includes('task-manager') });
    await manager.locator('.workspace').waitFor();
    const task = await manager.evaluate(() => window.bosstodo.tasks.create({ title: '暂停状态回归检查' }));
    await manager.evaluate(async (id) => {
      await window.bosstodo.tasks.start(id);
      const paused = await window.bosstodo.tasks.pause(id);
      if (paused.status !== 'todo') throw new Error(`暂停后状态不是待办中：${paused.status}`);
    }, task.id);
    const state = await manager.evaluate((id) => window.bosstodo.tasks.get(id), task.id);
    assert.equal(state.status, 'todo');
    assert(state.events.some((event) => event.eventType === 'paused'));

    await manager.locator(`[data-task-id="${task.id}"] .task-title`).click();
    await manager.locator('.detail-panel .title-input').waitFor();
    assert.equal(await manager.locator('.detail-panel .status-value').innerText(), '待办中');
    const day = new Date();
    const dateOnly = await manager.evaluate((date) => window.bosstodo.tasks.create({ title: '仅日期时间默认定位', scheduleMode: 'date', dueAt: date }), new Date(day.getFullYear(), day.getMonth(), day.getDate(), 12).toISOString());
    await manager.locator(`[data-task-id="${dateOnly.id}"] .task-title`).click();
    await manager.locator('.schedule-summary').click();
    await manager.locator('.schedule-editor').waitFor();
    await manager.locator('.schedule-editor .schedule-setting-row').first().click();
    const timeList = manager.locator('.schedule-editor .time-options');
    await timeList.waitFor();
    await manager.waitForFunction(() => {
      const container = document.querySelector('.schedule-editor .time-options');
      const selected = container?.querySelector('.selected');
      if (!container || !selected) return false;
      const parent = container.getBoundingClientRect();
      const child = selected.getBoundingClientRect();
      return child.top >= parent.top - 1 && child.bottom <= parent.bottom + 1;
    });
    const selectedTime = await timeList.locator('.selected').innerText();
    const scrollTop = await timeList.evaluate((element) => element.scrollTop);
    assert.match(selectedTime, /^\d{2}:\d{2}$/);
    if (Number(selectedTime.slice(0,2)) >= 6) assert(scrollTop > 0, 'the default selection must scroll the list');
    await manager.screenshot({ path: path.join(output, 'default-time-visible.png'), animations: 'disabled' });
    console.log(JSON.stringify({
      isolatedProfile: true,
      pausedTaskStatus: state.status,
      pausedActionRecorded: true,
      selectedTime,
      timeListScrollTop: scrollTop,
      selectedTimeVisible: true,
      screenshot: path.join(output, 'default-time-visible.png')
    }, null, 2));
  } finally {
    await app.close();
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
