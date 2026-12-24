const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const { _electron: electron } = require('playwright');

const root = path.resolve(__dirname, '..');
async function freePort() {
  const server = net.createServer();
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise(resolve => server.close(resolve));
  return String(port);
}

async function main() {
  const temporary = path.join(root, 'tmp', 'category-hierarchy');
  await fs.mkdir(temporary, { recursive: true });
  const profile = await fs.mkdtemp(path.join(temporary, 'profile-'));
  const app = await electron.launch({ executablePath: require('electron'), cwd: root, args: ['.'],
    env: { ...process.env, NODE_ENV: 'production', BOSSTODO_USER_DATA_DIR: profile,
      BOSSTODO_CACHE_DIR: path.join(profile, 'cache'), BOSSTODO_API_PORT: await freePort(),
      BOSSTODO_E2E_SKIP_SINGLE_INSTANCE: '1', BOSSTODO_E2E_DISABLE_GPU: '1' } });
  try {
    assert.equal(path.resolve(await app.evaluate(({ app }) => app.getPath('userData'))), profile);
    const page = app.windows().find(window => window.url().includes('task-manager'))
      || await app.waitForEvent('window', { predicate: window => window.url().includes('task-manager') });
    await page.locator('.workspace').waitFor();
    const ids = await page.evaluate(async () => {
      const { tasks, contacts, snapshot } = window.bosstodo;
      if ((await snapshot()).tasks.length) throw new Error('Expected an isolated empty profile');
      const person = await contacts.save({ name: 'Hierarchy test assignee' });
      const assigned = { ownerType: 'contact', ownerContactId: person.id };
      const parent = await tasks.create({ title: 'Delegated parent', ...assigned });
      const child = await tasks.create({ title: 'Default self child', parentTaskId: parent.id });
      const grandchild = await tasks.create({ title: 'Delegated grandchild', parentTaskId: child.id, ...assigned });
      await tasks.start(grandchild.id);
      const separate = await tasks.create({ title: 'Separate self task' });
      return { parent: parent.id, child: child.id, grandchild: grandchild.id, separate: separate.id,
        contact: person.id };
    });
    await page.reload();
    const row = key => page.locator(`.task-row[data-task-id="${ids[key]}"]`);
    const filter = (dimension, value) => page.locator(
      `[data-filter-dimension="${dimension}"][data-filter-value="${value}"]`);
    const expectRows = async keys => {
      await page.waitForFunction(expected => JSON.stringify([...document.querySelectorAll('.task-row')]
        .map(element => element.dataset.taskId).sort()) === JSON.stringify(expected), keys.map(key => ids[key]).sort());
    };
    const expectLevels = async entries => {
      for (const [key, level] of Object.entries(entries)) {
        assert.equal(await row(key).getAttribute('data-level'), String(level), key);
      }
    };

    await expectRows(['parent', 'child', 'grandchild', 'separate']);
    await expectLevels({ parent: 0, child: 1, grandchild: 2, separate: 0 });
    await filter('responsibility', 'mine').click();
    await expectRows(['parent', 'child', 'separate']);
    await expectLevels({ parent: 0, child: 1, separate: 0 });
    assert.equal(await page.locator('.task-header p').innerText(), '2 个事项');
    await filter('time', 'all').click();
    await page.getByRole('button', { name: '自定义导航', exact: true }).click();
    await page.getByRole('checkbox', { name: '任务状态', exact: true }).check();
    await page.keyboard.press('Escape');
    await filter('status', 'doing').click();
    await expectRows(['parent', 'child', 'grandchild']);
    await expectLevels({ parent: 0, child: 1, grandchild: 2 });
    assert.equal(await page.locator('.task-header p').innerText(), '1 个事项');
    await page.getByRole('button', { name: '自定义导航', exact: true }).click();
    await page.getByRole('checkbox', { name: '任务状态', exact: true }).uncheck();
    await page.keyboard.press('Escape');
    await expectRows(['parent', 'child', 'grandchild']);
    await page.getByRole('button', { name: '取消筛选：进行中', exact: true }).click();
    await expectRows(['parent', 'child', 'grandchild', 'separate']);
    const owners = await page.evaluate(async ids => {
      const result = {};
      for (const key of ['parent', 'child', 'grandchild']) {
        const task = await window.bosstodo.tasks.get(ids[key]);
        result[key] = [task.ownerType, task.ownerContactId];
      }
      return result;
    }, ids);
    assert.deepEqual(owners, { parent: ['contact', ids.contact], child: ['boss', null],
      grandchild: ['contact', ids.contact] });
    console.log('Hierarchy filters: ancestors, direct counts, hidden active filters and owner readback passed');
  } finally {
    await app.close();
  }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
