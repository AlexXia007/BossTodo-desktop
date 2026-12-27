const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { freePort, startCloud } = require('./lib/test-cloud-runtime');
const { startIdentity } = require('./lib/test-identity-runtime');
const testHistoryUi = require('./lib/test-history-ui');

const desktop = process.env.BOSSTODO_DESKTOP_ROOT || path.resolve(__dirname, '../../MoliTodo-source');
const { _electron: electron, chromium } = require(path.join(desktop, 'node_modules/playwright'));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(operation, label, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  let lastError;
  while (Date.now() < deadline) {
    try { const result = await operation(); if (result) return result; } catch (error) {
      if (error.fatal) throw error;
      lastError = error;
    }
    await wait(150);
  }
  throw new Error(`${label}: ${lastError?.message || 'timeout'}`);
}

async function assertReadable(page, selector) {
  const samples = await page.locator(selector).evaluateAll((elements) => {
    const rgb = (value) => (value.match(/[\d.]+/g) || []).map(Number);
    const luminance = (channels) => channels.slice(0, 3).map((value) => {
      const channel = value / 255;
      return channel <= 0.04045 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4;
    }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
    return elements.filter((element) => element.getClientRects().length && !element.disabled).map((element) => {
      let ancestor = element;
      let background = [255, 255, 255];
      while (ancestor) {
        const color = rgb(getComputedStyle(ancestor).backgroundColor);
        if (color.length === 3 || color[3] === 1) { background = color; break; }
        ancestor = ancestor.parentElement;
      }
      const text = luminance(rgb(getComputedStyle(element).color));
      const surface = luminance(background);
      return { text: element.textContent.trim(), ratio: (Math.max(text, surface) + 0.05) / (Math.min(text, surface) + 0.05) };
    });
  });
  assert(samples.length > 0, `No visible contrast samples: ${selector}`);
  for (const sample of samples) assert(sample.ratio >= 4.5, `Unreadable text: ${sample.text} (${sample.ratio.toFixed(2)})`);
}

async function main() {
  const historyOnly = process.argv.includes('--history-only');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-real-identity-'));
  const output = path.resolve(process.env.BOSSTODO_IDENTITY_REPORT_DIR
    || path.join(desktop, 'output/playwright', historyOnly ? 'cloud-history' : 'cloud-account'));
  await fs.mkdir(output, { recursive: true });
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({ status: 'running', directory }), 'utf8');
  const checks = [];
  const pass = (label) => { checks.push(label); console.log(`PASS ${label}`); };
  const apps = [];
  let identity, cloud, browser;
  try {
    identity = await startIdentity();
    console.log('Ready: real Keycloak');
    cloud = await startCloud(identity);
    console.log('Ready: real PostgreSQL cloud');
    browser = await chromium.launch({ headless: true });
    const openDesktop = async (name) => {
      const data = path.join(directory, name);
      const apiPort = await freePort();
      const app = await electron.launch({
        executablePath: path.join(desktop, 'node_modules/electron/dist/electron.exe'),
        args: [path.join(__dirname, 'lib/electron-test-entry.cjs')], cwd: desktop,
        env: { ...process.env, BOSSTODO_DESKTOP_ROOT: desktop, BOSSTODO_USER_DATA_DIR: data, BOSSTODO_API_PORT: String(apiPort),
          BOSSTODO_E2E_DISABLE_GPU: '1', BOSSTODO_E2E_SKIP_SINGLE_INSTANCE: '1',
          BOSSTODO_ALLOW_LOOPBACK_CLOUD: '1', BOSSTODO_CLOUD_ORIGIN: cloud.origin },
        timeout: 30_000
      });
      apps.push(app);
      app.process().stderr.on('data', (data) => {
        const text = data.toString();
        if (text.includes('启动失败')) console.error(text);
      });
      const page = await until(() => app.windows().find((item) => item.url().includes('task-manager')), 'Task window');
      page.on('pageerror', (error) => console.error(`[${name} renderer] ${error.message}`));
      await page.locator('.workspace').waitFor();
      await page.evaluate(() => window.bosstodo.windows.showSettings({ tab: 'account', section: 'sync' }));
      const settings = await until(() => app.windows().find((item) => item.url().includes('settings')), 'Settings window');
      await settings.getByRole('heading', { name: '账号与同步', exact: true }).waitFor();
      await app.evaluate(async ({ shell, app, ipcMain }, desktop) => {
        const require = globalThis.testRequire;
        globalThis.testAuthorizationUrls = [];
        globalThis.testPanelLifecycle = [];
        app.on('browser-window-created', (_event, window) => {
          const id = window.id;
          for (const eventName of ['blur', 'close', 'closed']) {
            window.on(eventName, () => globalThis.testPanelLifecycle.push({
              id, event: eventName, at: Date.now()
            }));
          }
        });
        // Only the OS browser launcher is redirected to an isolated browser. OIDC itself is real.
        shell.openExternal = async (url) => { globalThis.testAuthorizationUrls.push(url); };
        const { OidcLogin } = require(require('node:path').join(desktop, 'src/main/cloud/oidc-login'));
        globalThis.testPrepareReplies = [];
        const ready = ipcMain._invokeHandlers.get('bosstodo:profile:ready');
        ipcMain._invokeHandlers.set('bosstodo:profile:ready', (event, reply) => {
          globalThis.testPrepareReplies.push({ senderId: event.sender.id, ok: reply.ok });
          return ready(event, reply);
        });
        const json = OidcLogin.prototype.json;
        OidcLogin.prototype.json = async function (url, options) {
          try { return await json.call(this, url, options); } catch (error) {
            if (url.endsWith('/v1/account') && options?.headers?.Authorization) {
              const token = options.headers.Authorization.slice(7);
              const claims = JSON.parse(Buffer.from(token.split('.')[1], 'base64url').toString('utf8'));
              globalThis.testAccountClaims = {
                issuer: claims.iss, audience: claims.aud, verified: claims.email_verified,
                hasEmail: typeof claims.email === 'string', hasSub: typeof claims.sub === 'string',
                hasSid: typeof claims.sid === 'string', lifetime: claims.exp - claims.iat
              };
            }
            throw error;
          }
        };
        const login = OidcLogin.prototype.login;
        OidcLogin.prototype.login = async function (...args) {
          try { return await login.apply(this, args); } catch (error) {
            const cause = error.cause;
            globalThis.testLoginFailure = { code: cause?.code, name: cause?.name,
              message: ['ReferenceError', 'TypeError'].includes(cause?.name) ? cause.message : undefined,
              oauthError: cause?.error, description: cause?.error_description };
            throw error;
          }
        };
      }, desktop);
      return { app, page, settings, data, apiPort };
    };
    const login = async (device, name) => {
      const context = await browser.newContext();
      const loginPage = await context.newPage();
      try {
        await device.settings.getByRole('button', { name: '浏览器登录' }).click();
        const url = await until(() => device.app.evaluate(() => globalThis.testAuthorizationUrls.shift()), 'System-browser authorization URL');
        const authorization = new URL(url);
        assert.equal(authorization.searchParams.get('code_challenge_method'), 'S256');
        assert(authorization.searchParams.get('state') && authorization.searchParams.get('nonce'));
        await loginPage.goto(url);
        await loginPage.locator('#username').fill(name);
        await loginPage.locator('#password').fill(identity.password);
        await loginPage.locator('#kc-login').click();
        await until(async () => {
          if (await loginPage.locator('#kc-login').isVisible()) {
            const error = await loginPage.locator('#input-error').textContent().catch(() => '');
            if (error) throw new Error(error);
          }
          return loginPage.url().includes('/callback');
        }, 'Loopback callback');
        const state = await until(async () => {
          const value = await device.settings.evaluate(() => window.bosstodo.cloud.state());
          if (value.error) {
            const diagnostic = await device.app.evaluate(() => ({ failure: globalThis.testLoginFailure, claims: globalThis.testAccountClaims }));
            throw Object.assign(new Error(`${value.error}: ${JSON.stringify(diagnostic)}`), { fatal: true });
          }
          return value.profiles.some((profile) => profile.email === `${name}@example.test` && profile.signedIn) && value;
        }, 'Desktop accepted login');
        return state.profiles.find((profile) => profile.email === `${name}@example.test`);
      } finally {
        await context.close();
      }
    };
    const switchByClick = async (device, button) => {
      await Promise.all([
        device.page.waitForEvent('domcontentloaded', { timeout: 30000 }),
        button.click()
      ]);
      await device.page.locator('.workspace').waitFor();
      await until(async () => !(await device.settings.evaluate(() => window.bosstodo.cloud.state())).busy,
        'Profile switch fully committed');
    };
    const a = await openDesktop('device-a');
    const task = await a.page.evaluate(() => window.bosstodo.tasks.create({ title: '隔离测试：审定季度预算方案' }));
    await a.settings.screenshot({ path: path.join(output, '01-local-only.png') });
    const profileA = await login(a, 'alice');
    assert.equal((await a.settings.evaluate(() => window.bosstodo.cloud.state())).activeId, 'guest');
    assert.equal((await cloud.admin.query('SELECT count(*)::int AS count FROM sync_operations')).rows[0].count, 0);
    assert.equal((await a.page.evaluate(() => window.bosstodo.snapshot())).tasks.length, 1);
    pass('真实 Keycloak 浏览器 PKCE 登录后，Electron 不上传、不切换本机资料');

    const nativeVault = await a.app.evaluate(async ({ app, safeStorage }, id) => {
      const require = globalThis.testRequire;
      const fs = require('node:fs/promises');
      const path = require('node:path');
      const blob = await fs.readFile(path.join(app.getPath('userData'), 'secure-sessions', `${id}.bin`));
      const session = JSON.parse(safeStorage.decryptString(blob));
      return {
        available: safeStorage.isEncryptionAvailable(), subject: session.subject,
        containsPlaintext: blob.includes(Buffer.from(session.accessToken)) || blob.includes(Buffer.from(session.refreshToken))
      };
    }, profileA.id);
    assert(nativeVault.available && nativeVault.subject && !nativeVault.containsPlaintext);
    assert.equal(await a.settings.evaluate(async () => {
      const state = JSON.stringify(await window.bosstodo.cloud.state());
      return state.includes('refreshToken') || state.includes('accessToken');
    }), false);
    pass('真实 Electron safeStorage 可加密解密凭证，磁盘无明文令牌且页面拿不到令牌');

    await a.settings.getByRole('button', { name: '连接资料', exact: true }).click();
    await a.settings.getByRole('dialog').waitFor();
    assert(await a.settings.getByRole('button', { name: '确认上传并开启同步' }).isDisabled());
    await a.settings.screenshot({ path: path.join(output, '02-import-consent.png') });
    await a.settings.getByRole('checkbox').check();
    await switchByClick(a, a.settings.getByRole('button', { name: '确认上传并开启同步' }));
    await until(async () => {
      const state = await a.settings.evaluate(() => window.bosstodo.cloud.state());
      return state.activeId === profileA.id && state.sync.phase === 'synced';
    }, 'First import sync');
    assert.equal((await cloud.admin.query("SELECT count(*)::int AS count FROM sync_entities WHERE table_name = 'tasks'")).rows[0].count, 1);
    assert((await fs.readdir(path.join(a.data, 'backups'))).length > 0);
    await a.settings.screenshot({ path: path.join(output, '03-account-synced.png') });
    pass('真实 UI 明确授权后才上传到 PostgreSQL，导入前生成本机备份');

    const b = await openDesktop('device-b');
    const profileB = await login(b, 'alice');
    assert.equal(profileB.id, profileA.id);
    await b.settings.getByRole('button', { name: '连接资料', exact: true }).click();
    await b.settings.getByRole('checkbox').check();
    await switchByClick(b, b.settings.getByRole('button', { name: '确认连接', exact: true }));
    await until(async () => (await b.page.evaluate(() => window.bosstodo.snapshot())).tasks.some((item) => item.id === task.id),
      'Second Electron downloaded task');
    await b.page.locator('.workspace').waitFor({ timeout: 15000 });
    await b.page.evaluate((id) => window.bosstodo.tasks.update(id, { title: '隔离测试：审定新版预算方案' }), task.id);
    await b.settings.evaluate(() => window.bosstodo.cloud.sync());
    await a.settings.evaluate(() => window.bosstodo.cloud.sync());
    await until(async () => (await a.page.evaluate((id) => window.bosstodo.tasks.get(id), task.id)).title === '隔离测试：审定新版预算方案',
      'Two Electron clients consistent');
    pass('两个真实 Electron 客户端通过私有服务同步同一任务并回读一致');

    if (historyOnly) {
      await testHistoryUi({ device: a, cloud, output, until, assertReadable });
      pass('真实服务端历史分叉时中文提示恢复核对，保留事项且可本地新增，重复点击不绕过保护，窄窗口可读');
    } else {
    await a.settings.evaluate(() => window.bosstodo.cloud.pause(true));
    await b.settings.evaluate(() => window.bosstodo.cloud.pause(true));
    await a.page.evaluate((id) => window.bosstodo.tasks.update(id, { title: '云端保留：预算会审定版' }), task.id);
    await b.page.evaluate((id) => window.bosstodo.tasks.update(id, { title: '本机待选：预算会讨论版' }), task.id);
    await a.settings.evaluate(() => window.bosstodo.cloud.pause(false));
    await a.settings.evaluate(() => window.bosstodo.cloud.sync());
    await b.settings.evaluate(() => window.bosstodo.cloud.pause(false));
    await b.settings.evaluate(() => window.bosstodo.cloud.sync());
    await until(async () => (await b.settings.evaluate(() => window.bosstodo.cloud.state())).conflictCount === 1, 'Real conflict detected');
    await b.settings.getByRole('button', { name: '处理同步差异', exact: true }).click();
    const conflictDialog = b.settings.getByRole('dialog', { name: '核对同步差异' });
    await conflictDialog.waitFor();
    assert(await conflictDialog.getByRole('button', { name: '确认并同步', exact: true }).isDisabled());
    assert(await conflictDialog.getByText('云端保留：预算会审定版', { exact: true }).count());
    assert(await conflictDialog.getByText('本机待选：预算会讨论版', { exact: true }).count());
    await b.settings.screenshot({ path: path.join(output, '05-conflict-differences.png') });
    await b.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes('settings')).setSize(760, 620);
    });
    await b.settings.screenshot({ path: path.join(output, '05b-conflict-narrow.png') });
    assert.equal(await conflictDialog.evaluate((element) => element.scrollWidth > element.clientWidth), false);
    assert.equal(await b.settings.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await conflictDialog.getByTitle('关闭差异', { exact: true }).focus();
    await b.settings.keyboard.press('Shift+Tab');
    assert(await conflictDialog.getByRole('button', { name: '暂不处理', exact: true }).evaluate((element) => element === document.activeElement));
    pass('真实双端并发形成冲突，界面显示本机与云端中文差异且默认没有替用户选择');

    await a.page.evaluate((id) => window.bosstodo.tasks.update(id, { expectedResult: '冲突预览之后新补的云端交付要求' }), task.id);
    await a.settings.evaluate(() => window.bosstodo.cloud.sync());
    await conflictDialog.getByRole('radio', { name: '保留云端', exact: true }).check();
    await conflictDialog.getByRole('button', { name: '确认并同步', exact: true }).click();
    await conflictDialog.getByRole('alert').filter({ hasText: '云端资料又有更新' }).waitFor();
    assert.equal((await b.page.evaluate((id) => window.bosstodo.tasks.get(id), task.id)).title, '本机待选：预算会讨论版');
    await conflictDialog.getByRole('button', { name: '刷新差异', exact: true }).click();
    await until(async () => !(await conflictDialog.getByRole('radio', { name: '保留云端', exact: true }).isChecked()), 'Old choice cleared');
    assert(await conflictDialog.getByRole('button', { name: '确认并同步', exact: true }).isDisabled());
    pass('真实 UI 拒绝过期预览，刷新后清空旧选择且本机内容仍在');

    await b.page.evaluate((id) => window.bosstodo.tasks.update(id, { detail: '冲突处理期间继续补充的本机详情' }), task.id);
    await conflictDialog.getByRole('radio', { name: '保留云端', exact: true }).check();
    await conflictDialog.getByRole('button', { name: '确认并同步', exact: true }).click();
    await conflictDialog.waitFor({ state: 'hidden' });
    await until(async () => (await b.settings.evaluate(() => window.bosstodo.cloud.state())).conflictCount === 0, 'Conflict cleared');
    await a.settings.evaluate(() => window.bosstodo.cloud.sync());
    for (const device of [a, b]) {
      const result = await device.page.evaluate((id) => window.bosstodo.tasks.get(id), task.id);
      assert.equal(result.title, '云端保留：预算会审定版');
      assert.equal(result.detail, '冲突处理期间继续补充的本机详情');
      assert.equal(result.expectedResult, '冲突预览之后新补的云端交付要求');
    }
    await b.settings.screenshot({ path: path.join(output, '06-conflict-resolved.png') });
    pass('点击明确选择后两个 Electron 与 PostgreSQL 一致，同时保留云端新要求和本机后续详情');

    const recurring = await a.page.evaluate(() => window.bosstodo.tasks.create({
      title: '循环同步验收：每日核对交付清单', scheduleMode: 'point',
      dueAt: '2027-03-10T10:00:00+08:00', repeatRule: { type: 'daily' },
      reminders: [{ kind: 'do', rule: { mode: 'relative', beforeMinutes: 30 } }]
    }));
    await a.settings.evaluate(() => window.bosstodo.cloud.sync());
    await b.settings.evaluate(() => window.bosstodo.cloud.sync());
    for (const device of [a, b]) {
      await device.settings.evaluate(() => window.bosstodo.cloud.pause(true));
      await device.page.evaluate((id) => window.bosstodo.tasks.complete(id, '本次交付清单已核对'), recurring.id);
    }
    for (const device of [a, b]) {
      await device.settings.evaluate(() => window.bosstodo.cloud.pause(false));
      await device.settings.evaluate(() => window.bosstodo.cloud.sync());
    }
    await until(async () => (await b.settings.evaluate(() => window.bosstodo.cloud.state())).conflictCount === 1,
      'Concurrent recurring completion conflict');
    await b.settings.getByRole('button', { name: '处理同步差异', exact: true }).click();
    const recurringDialog = b.settings.getByRole('dialog', { name: '核对同步差异', exact: true });
    await recurringDialog.getByText('第 1 次完成；已安排 1 条下一次提醒', { exact: true }).first().waitFor();
    assert.equal(await recurringDialog.getByRole('button', { name: '确认并同步', exact: true }).isDisabled(), true);
    assert(!/occurrenceSequence|nextReminderIds|event_recurrence_|reminder_recurrence_/.test(await recurringDialog.innerText()));
    await recurringDialog.screenshot({ path: path.join(output, '06b-recurring-conflict.png') });
    const remoteChoices = recurringDialog.getByRole('radio', { name: '保留云端', exact: true });
    for (let index = 0; index < await remoteChoices.count(); index++) await remoteChoices.nth(index).check();
    await recurringDialog.getByRole('button', { name: '确认并同步', exact: true }).click();
    await recurringDialog.waitFor({ state: 'hidden' });
    await a.settings.evaluate(() => window.bosstodo.cloud.sync());
    for (const device of [a, b]) {
      const result = await device.page.evaluate((id) => window.bosstodo.tasks.get(id), recurring.id);
      assert.equal(result.dueAt, '2027-03-11T02:00:00.000Z');
      assert.equal(result.reminders.filter((item) => item.status === 'scheduled').length, 1);
      assert.equal(result.events.filter((item) => item.eventType === 'recurrence_advanced').length, 1);
    }
    pass('真实双端完成同次重复事项，中文冲突卡片明确选择后只生成一次下一期和一条提醒');

    const sequence = await a.page.evaluate(async () => [
      await window.bosstodo.tasks.create({ title: '关系同步验收：准备合作方案' }),
      await window.bosstodo.tasks.create({ title: '关系同步验收：审核合作方案' })
    ]);
    await a.settings.evaluate(() => window.bosstodo.cloud.sync());
    await b.settings.evaluate(() => window.bosstodo.cloud.sync());
    for (const device of [a, b]) await device.settings.evaluate(() => window.bosstodo.cloud.pause(true));
    await a.page.evaluate(([first, second]) =>
      window.bosstodo.tasks.update(first.id, { dependencyIds: [second.id] }), sequence);
    await b.page.evaluate(([first, second]) =>
      window.bosstodo.tasks.update(second.id, { dependencyIds: [first.id] }), sequence);
    for (const device of [a, b]) {
      await device.settings.evaluate(() => window.bosstodo.cloud.pause(false));
      await device.settings.evaluate(() => window.bosstodo.cloud.sync());
    }
    await until(async () => (await b.settings.evaluate(() => window.bosstodo.cloud.state())).conflictCount === 1,
      'Cross-record dependency conflict');
    await b.settings.getByRole('button', { name: '处理同步差异', exact: true }).click();
    const structureDialog = b.settings.getByRole('dialog', { name: '核对同步差异', exact: true });
    await structureDialog.getByRole('heading', { name: '事项关系互相冲突', exact: true }).waitFor();
    assert.equal(await structureDialog.getByRole('button', { name: '确认并同步', exact: true }).isDisabled(), true);
    assert.equal(await structureDialog.getByRole('checkbox').count(), 2);
    assert(!/task_dependencies|parent_task_id|task_[a-f0-9-]+/.test(await structureDialog.innerText()));
    assert.equal(await structureDialog.evaluate((element) => element.scrollWidth > element.clientWidth), false);
    assert.equal(await b.settings.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await structureDialog.screenshot({ path: path.join(output, '06c-structure-conflict.png') });
    await structureDialog.getByRole('checkbox', {
      name: `取消关系：${sequence[0].title} / ${sequence[1].title}`, exact: true
    }).check();
    await structureDialog.getByRole('button', { name: '确认并同步', exact: true }).click();
    await structureDialog.waitFor({ state: 'hidden' });
    await a.settings.evaluate(() => window.bosstodo.cloud.sync());
    for (const device of [a, b]) {
      const result = await device.page.evaluate(async ([first, second]) => [
        await window.bosstodo.tasks.get(first.id), await window.bosstodo.tasks.get(second.id)
      ], sequence);
      assert.deepEqual(result[0].dependencyIds, []);
      assert.deepEqual(result[1].dependencyIds, [sequence[0].id]);
    }
    pass('真实关系冲突面板列出双方先后顺序，默认禁止提交，明确取消反向关系后两端任务链一致');

    const mixedTasks = await a.page.evaluate(async () => [
      await window.bosstodo.tasks.create({ title: '混合冲突验收：初稿' }),
      await window.bosstodo.tasks.create({ title: '混合冲突验收：审定' })
    ]);
    await a.settings.evaluate(() => window.bosstodo.cloud.sync());
    await b.settings.evaluate(() => window.bosstodo.cloud.sync());
    for (const device of [a, b]) await device.settings.evaluate(() => window.bosstodo.cloud.pause(true));
    await a.page.evaluate(async ([first, second]) => {
      await window.bosstodo.tasks.update(first.id, { dependencyIds: [second.id] });
      await window.bosstodo.tasks.update(second.id, { detail: '云端的审定说明' });
    }, mixedTasks);
    await b.page.evaluate(([first, second]) =>
      window.bosstodo.tasks.update(second.id, { dependencyIds: [first.id], detail: '本机保留的详细审定说明' }), mixedTasks);
    for (const device of [a, b]) {
      await device.settings.evaluate(() => window.bosstodo.cloud.pause(false));
      await device.settings.evaluate(() => window.bosstodo.cloud.sync());
    }
    await until(async () => (await b.settings.evaluate(() => window.bosstodo.cloud.state())).conflictCount === 1, 'Mixed conflict');
    await b.settings.getByRole('button', { name: '处理同步差异', exact: true }).click();
    const mixedDialog = b.settings.getByRole('dialog', { name: '核对同步差异', exact: true });
    await mixedDialog.getByRole('radio', { name: '保留本机', exact: true }).check();
    await mixedDialog.getByRole('button', { name: '确认并同步', exact: true }).click();
    await mixedDialog.getByRole('heading', { name: '事项关系互相冲突', exact: true }).waitFor();
    assert.equal(await mixedDialog.getByRole('radio', { name: '保留本机', exact: true }).isChecked(), true);
    assert.equal(await mixedDialog.getByRole('radio', { name: '保留本机', exact: true }).isDisabled(), true);
    assert.equal(await mixedDialog.getByRole('button', { name: '确认并同步', exact: true }).isDisabled(), true);
    await mixedDialog.screenshot({ path: path.join(output, '06d-mixed-structure-conflict.png') });
    await mixedDialog.getByRole('checkbox', {
      name: `取消关系：${mixedTasks[0].title} / ${mixedTasks[1].title}`, exact: true
    }).check();
    await mixedDialog.getByRole('button', { name: '确认并同步', exact: true }).click();
    await mixedDialog.waitFor({ state: 'hidden' });
    await a.settings.evaluate(() => window.bosstodo.cloud.sync());
    for (const device of [a, b]) {
      const result = await device.page.evaluate(async ([first, second]) => [
        await window.bosstodo.tasks.get(first.id), await window.bosstodo.tasks.get(second.id)
      ], mixedTasks);
      assert.deepEqual(result[0].dependencyIds, []);
      assert.deepEqual(result[1].dependencyIds, [mixedTasks[0].id]);
      assert.equal(result[1].detail, '本机保留的详细审定说明');
    }
    pass('真实界面先选择内容再核对循环关系，前次选择保留且未提前提交，最终两端内容与顺序一致');
    await cloud.waitForRateBudget();

    for (const action of ['detach', 'restore']) {
      const contact = await a.page.evaluate((name) => window.bosstodo.contacts.save({ name }), `关联恢复验收：${action === 'detach' ? '旧协作人' : '需保留协作人'}`);
      await a.settings.evaluate(() => window.bosstodo.cloud.sync());
      await b.settings.evaluate(() => window.bosstodo.cloud.sync());
      for (const device of [a, b]) await device.settings.evaluate(() => window.bosstodo.cloud.pause(true));
      await a.page.evaluate((id) => window.bosstodo.contacts.delete(id), contact.id);
      const assignedTask = await b.page.evaluate((ownerContactId) =>
        window.bosstodo.tasks.create({ title: '关联恢复验收：交付下季度计划', ownerType: 'contact', ownerContactId }), contact.id);
      for (const device of [a, b]) {
        await device.settings.evaluate(() => window.bosstodo.cloud.pause(false));
        await device.settings.evaluate(() => window.bosstodo.cloud.sync());
      }
      await until(async () => (await b.settings.evaluate(() => window.bosstodo.cloud.state())).conflictCount === 1, 'Deleted reference conflict');
      await b.settings.getByRole('button', { name: '处理同步差异', exact: true }).click();
      const referenceDialog = b.settings.getByRole('dialog', { name: '核对同步差异', exact: true });
      await referenceDialog.getByRole('heading', { name: '关联资料已删除', exact: true }).waitFor();
      assert.equal(await referenceDialog.getByRole('radio').count(), 2);
      assert.equal(await referenceDialog.locator('input:checked').count(), 0);
      assert.equal(await referenceDialog.getByRole('button', { name: '确认并同步', exact: true }).isDisabled(), true);
      assert.equal(await referenceDialog.evaluate((element) => element.scrollWidth > element.clientWidth), false);
      assert(!/owner_contact_id|contact_[a-f0-9-]+/.test(await referenceDialog.innerText()));
      await referenceDialog.screenshot({ path: path.join(output, `06${action === 'detach' ? 'e' : 'f'}-reference-${action}.png`) });
      await referenceDialog.getByRole('radio', {
        name: action === 'detach' ? '保持删除，处理失效关联' : '恢复资料，保留关联', exact: true
      }).check();
      await referenceDialog.getByRole('button', { name: '确认并同步', exact: true }).click();
      await referenceDialog.waitFor({ state: 'hidden' });
      await a.settings.evaluate(() => window.bosstodo.cloud.sync());
      for (const device of [a, b]) {
        const result = await device.page.evaluate((id) => window.bosstodo.tasks.get(id), assignedTask.id);
        const people = await device.page.evaluate(() => window.bosstodo.contacts.list());
        assert.equal(result.ownerType, action === 'detach' ? 'boss' : 'contact');
        assert.equal(result.ownerContactId, action === 'detach' ? null : contact.id);
        assert.equal(people.some((item) => item.id === contact.id), action === 'restore');
      }
      pass(action === 'detach'
        ? '真实失效关联界面明确保持联系人删除，事项保留并归本人负责，两端一致'
        : '真实失效关联界面明确恢复联系人，预览默认未选且确认后两端委派关系恢复');
    }

    for (const action of ['detach', 'reopen']) {
      await cloud.waitForRateBudget();
      const root = await a.page.evaluate(() => window.bosstodo.tasks.create({
        title: '状态同步验收：季度合作项目', acceptanceRequired: true,
        dueAt: '2027-08-21T10:00:00+08:00', reminders: [{ kind: 'do', rule: { mode: 'relative', beforeMinutes: 0 } }]
      }));
      const parent = action === 'reopen'
        ? await a.page.evaluate((parentTaskId) => window.bosstodo.tasks.create({
          title: '状态同步验收：原合作阶段', parentTaskId, acceptanceRequired: true
        }), root.id) : root;
      await a.settings.evaluate(() => window.bosstodo.cloud.sync());
      await b.settings.evaluate(() => window.bosstodo.cloud.sync());
      for (const device of [a, b]) await device.settings.evaluate(() => window.bosstodo.cloud.pause(true));
      await a.page.evaluate((id) => window.bosstodo.tasks.delete(id), root.id);
      const child = await b.page.evaluate((parentTaskId) => window.bosstodo.tasks.create({
        title: '状态同步验收：离线补充的交付工作', parentTaskId,
        dueAt: '2027-08-22T10:00:00+08:00', reminders: [{ kind: 'do', rule: { mode: 'relative', beforeMinutes: 10 } }]
      }), parent.id);
      for (const device of [a, b]) {
        await device.settings.evaluate(() => window.bosstodo.cloud.pause(false));
        await device.settings.evaluate(() => window.bosstodo.cloud.sync());
      }
      await until(async () => (await b.settings.evaluate(() => window.bosstodo.cloud.state())).conflictCount === 1,
        'Parent task state conflict');
      await b.settings.getByRole('button', { name: '处理同步差异', exact: true }).click();
      const stateDialog = b.settings.getByRole('dialog', { name: '核对同步差异', exact: true });
      await stateDialog.getByRole('heading', { name: '主事项与子事项状态不一致', exact: true }).waitFor();
      assert.equal(await stateDialog.getByRole('radio').count(), 2);
      assert.equal(await stateDialog.locator('input:checked').count(), 0);
      assert.equal(await stateDialog.getByRole('button', { name: '确认并同步', exact: true }).isDisabled(), true);
      assert.equal(await stateDialog.evaluate((element) => element.scrollWidth > element.clientWidth), false);
      assert.equal(await b.settings.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
      assert(!/parent_task_id|task_[a-f0-9-]+/.test(await stateDialog.innerText()));
      if (action === 'reopen') {
        assert.equal(await stateDialog.locator('.choices .effects li').count(), 2);
        assert((await stateDialog.innerText()).includes('不重启旧提醒'));
      }
      await assertReadable(b.settings, '.task-state-conflict .explanation, .task-state-conflict .hint, .task-state-conflict .effects li');
      await stateDialog.screenshot({ path: path.join(output, `06${action === 'detach' ? 'g' : 'h'}-task-state-${action}.png`) });
      await stateDialog.getByRole('radio', {
        name: action === 'detach' ? '保留主事项状态，子事项独立保留' : '重新打开主事项，保留子事项关系', exact: true
      }).check();
      await stateDialog.getByRole('button', { name: '确认并同步', exact: true }).click();
      await stateDialog.waitFor({ state: 'hidden' });
      await a.settings.evaluate(() => window.bosstodo.cloud.sync());
      for (const device of [a, b]) {
        const result = await device.page.evaluate(async ([rootId, parentId, childId]) => [
          await window.bosstodo.tasks.get(rootId), await window.bosstodo.tasks.get(parentId),
          await window.bosstodo.tasks.get(childId)
        ], [root.id, parent.id, child.id]);
        assert.equal(result[0].isDeleted, action === 'detach');
        assert.equal(result[1].isDeleted, action === 'detach');
        assert.equal(result[2].parentTaskId, action === 'detach' ? null : parent.id);
        assert.equal(result[2].isDeleted, false);
        assert.equal(result[2].reminders.filter((item) => item.status === 'scheduled').length, 1);
        assert.equal(result[2].reminders[0].remindAt, '2027-08-22T01:50:00.000Z');
        assert.equal(result[0].reminders.filter((item) => item.status === 'scheduled').length, 0);
      }
      pass(action === 'detach'
        ? '真实状态核对界面默认不代选，明确保持父事项删除后子事项及提前提醒在两端完整独立保留'
        : '真实状态核对界面列明需重新打开的两层父事项，确认后关系一致且旧提醒不重启，窄窗口文字可读');
    }

    const closedRoot = await a.page.evaluate(() => window.bosstodo.tasks.create({ title: '分步核对验收：已完成合作事项' }));
    await a.settings.evaluate(() => window.bosstodo.cloud.sync());
    await b.settings.evaluate(() => window.bosstodo.cloud.sync());
    for (const device of [a, b]) await device.settings.evaluate(() => window.bosstodo.cloud.pause(true));
    await a.page.evaluate((id) => window.bosstodo.tasks.complete(id), closedRoot.id);
    const lateChild = await b.page.evaluate((parentTaskId) => window.bosstodo.tasks.create({
      title: '分步核对验收：离线增加的必要补充', parentTaskId
    }), closedRoot.id);
    for (const device of [a, b]) {
      await device.settings.evaluate(() => window.bosstodo.cloud.pause(false));
      await device.settings.evaluate(() => window.bosstodo.cloud.sync());
    }
    await until(async () => (await b.settings.evaluate(() => window.bosstodo.cloud.state())).conflictCount === 1,
      'Content then task state conflict');
    await b.settings.getByRole('button', { name: '处理同步差异', exact: true }).click();
    const stagedStateDialog = b.settings.getByRole('dialog', { name: '核对同步差异', exact: true });
    await stagedStateDialog.getByRole('radio', { name: '保留云端', exact: true }).check();
    await stagedStateDialog.getByRole('button', { name: '确认并同步', exact: true }).click();
    await stagedStateDialog.getByRole('heading', { name: '主事项与子事项状态不一致', exact: true }).waitFor();
    assert.equal(await stagedStateDialog.getByRole('radio', { name: '保留云端', exact: true }).isChecked(), true);
    assert.equal(await stagedStateDialog.getByRole('radio', { name: '保留云端', exact: true }).isDisabled(), true);
    assert.equal(await stagedStateDialog.getByRole('button', { name: '确认并同步', exact: true }).isDisabled(), true);
    const beforeFinalState = await a.page.evaluate((id) => window.bosstodo.tasks.get(id), closedRoot.id);
    assert.equal(beforeFinalState.status, 'done');
    assert.equal(beforeFinalState.children.length, 0);
    await stagedStateDialog.getByRole('radio', { name: '重新打开主事项，保留子事项关系', exact: true }).check();
    await stagedStateDialog.getByRole('button', { name: '确认并同步', exact: true }).click();
    await stagedStateDialog.waitFor({ state: 'hidden' });
    await a.settings.evaluate(() => window.bosstodo.cloud.sync());
    for (const device of [a, b]) {
      const result = await device.page.evaluate((id) => window.bosstodo.tasks.get(id), closedRoot.id);
      assert.equal(result.status, 'todo');
      assert.equal(result.children[0].id, lateChild.id);
    }
    pass('真实界面先保留云端内容再明确重新打开主事项，内容选择保留且确认前云端不写入半份子事项');

    console.log('Waiting for real rate-limit window before ordering journeys');
    await cloud.waitForRateBudget();
    for (const chain of [false, true]) {
      const parent = await a.page.evaluate((chain) => window.bosstodo.tasks.create({
        title: chain ? '顺序核对：上线验收任务链' : '顺序核对：下周工作安排'
      }), chain);
      const items = [];
      for (const title of ['资料准备', '功能核对', '发布确认']) {
        items.push(await a.page.evaluate((input) => window.bosstodo.tasks.create(input), {
          title, parentTaskId: parent.id, ...(chain && items.length ? { dependencyIds: [items.at(-1).id] } : {})
        }));
      }
      await a.settings.evaluate(() => window.bosstodo.cloud.sync());
      await b.settings.evaluate(() => window.bosstodo.cloud.sync());
      for (const device of [a, b]) await device.settings.evaluate(() => window.bosstodo.cloud.pause(true));
      const remoteIds = [items[1].id, items[2].id, items[0].id];
      const localIds = [items[2].id, items[0].id, items[1].id];
      for (const [device, orderedIds] of [[a, remoteIds], [b, localIds]]) {
        await device.page.evaluate(({ chain, parentTaskId, orderedIds }) => chain
          ? window.bosstodo.tasks.reorderChain({ orderedIds })
          : window.bosstodo.tasks.move({ taskId: orderedIds[0], parentTaskId, orderedIds }),
        { chain, parentTaskId: parent.id, orderedIds });
      }
      for (const device of [a, b]) {
        await device.settings.evaluate(() => window.bosstodo.cloud.pause(false));
        await device.settings.evaluate(() => window.bosstodo.cloud.sync());
      }
      await until(async () => (await b.settings.evaluate(() => window.bosstodo.cloud.state())).conflictCount === 1,
        'Whole ordering conflict');
      await b.settings.getByRole('button', { name: '处理同步差异', exact: true }).click();
      const orderDialog = b.settings.getByRole('dialog', { name: '核对同步差异', exact: true });
      await orderDialog.getByRole('heading', { name: '任务顺序同时被修改', exact: true }).waitFor();
      assert.equal(await orderDialog.getByRole('button', { name: '确认并同步', exact: true }).isDisabled(), true);
      const columns = orderDialog.locator('.order-column');
      assert.deepEqual(await columns.nth(0).locator('li').evaluateAll((elements) => elements.map((element) =>
        [...element.querySelectorAll('span')].map((span) => span.textContent.trim()).join(''))),
      ['1发布确认', '2资料准备', '3功能核对']);
      assert.equal(await orderDialog.locator('.group-title').innerText(), `${parent.title} · 子事项`);
      if (chain) {
        assert.equal(await columns.nth(0).locator('.relation').count(), 2);
        assert.equal(await columns.nth(1).locator('.relation').count(), 2);
        assert.deepEqual(await columns.nth(0).locator('.relation').evaluateAll((elements) =>
          elements.map((element) => element.textContent.trim())),
        ['发布确认 → 资料准备', '资料准备 → 功能核对']);
      }
      await assertReadable(b.settings, '.ordering-conflict h3, .group-title, .ordering-conflict .explanation, .column-title, .order-column li, .relation, .ordering-conflict .choice');
      await b.app.evaluate(({ BrowserWindow }) => {
        BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes('settings')).setSize(760, 620);
      });
      assert.equal(await orderDialog.evaluate((element) => element.scrollWidth > element.clientWidth), false);
      await b.settings.screenshot({ path: path.join(output, chain ? '06j-chain-ordering.png' : '06i-sibling-ordering.png') });
      await orderDialog.getByRole('radio', {
        name: chain ? '保留本机顺序与前置关系' : '保留云端顺序', exact: true
      }).check();
      await orderDialog.getByRole('button', { name: '确认并同步', exact: true }).click();
      await orderDialog.waitFor({ state: 'hidden' });
      await a.settings.evaluate(() => window.bosstodo.cloud.sync());
      const expected = chain ? localIds : remoteIds;
      for (const device of [a, b]) {
        const result = (await device.page.evaluate(() => window.bosstodo.snapshot())).tasks
          .filter((item) => item.parentTaskId === parent.id).sort((x, y) => x.sortOrder - y.sortOrder);
        assert.deepEqual(result.map((item) => item.id), expected);
        if (chain) result.forEach((item, index) => assert.deepEqual(item.dependencyIds, index ? [expected[index - 1]] : []));
      }
      pass(chain
        ? '真实任务链冲突界面同时展示排名与前置关系，选择本机后两端实际执行关系一致，无横向溢出'
        : '真实普通事项排序冲突展示完整双列与所属事项，默认不代选，选择云端后两端完整顺序一致');
    }

    console.log('Waiting for real rate-limit window before reminder-device journeys');
    await cloud.waitForRateBudget();
    const panelFor = async (device, title) => until(async () => {
      const panel = device.app.windows().find((page) => page.url().includes('task-panel'));
      if (!panel || !(await panel.locator('.matter-context').filter({ hasText: title }).count())) return false;
      const visible = await device.app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows().some((window) => window.webContents.getURL().includes('task-panel') && window.isVisible()));
      return visible && panel;
    }, `Visible reminder: ${title}`);
    assert.equal((await a.page.evaluate(() => window.bosstodo.reminders.deliveryState())).allowed, true);
    assert.equal((await b.page.evaluate(() => window.bosstodo.reminders.deliveryState())).allowed, false);
    const singleTitle = '提醒设备验收：请检查季度资料';
    const singleReminderTask = await a.page.evaluate((title) => window.bosstodo.tasks.create({
      title, reminders: [{ kind: 'do', remindAt: new Date(Date.now() + 2000).toISOString(),
        message: '请检查季度资料是否齐全', reason: '独立双端提醒验收', nextAction: '确认资料齐全' }]
    }), singleTitle);
    await a.settings.evaluate(() => window.bosstodo.cloud.sync());
    await b.settings.evaluate(() => window.bosstodo.cloud.sync());
    const singlePanel = await panelFor(a, singleTitle);
    assert.equal(await b.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((window) => window.webContents.getURL().includes('task-panel') && window.isVisible())), false);
    await singlePanel.screenshot({ path: path.join(output, '07-single-device-reminder.png') });
    await assertReadable(singlePanel, '.briefing h1, .briefing .context span, .briefing .context p, .briefing .actions button');
    await singlePanel.getByRole('button', { name: '稍后提醒', exact: true }).click();
    await singlePanel.locator('.followup-form').waitFor();
    await assertReadable(singlePanel, '.form-head h2, .form-head p, .time-options button, .field span');
    await singlePanel.screenshot({ path: path.join(output, '07b-followup-form.png') });
    await singlePanel.getByRole('button', { name: '返回', exact: true }).click();
    await singlePanel.getByRole('button', { name: '固定窗口', exact: true }).click();
    assert.equal(await singlePanel.getByRole('button', { name: '固定窗口', exact: true })
      .evaluate((element) => element.classList.contains('active')), true);
    pass('首台设备默认负责提醒，真实到点后只有第一台 Electron 弹窗');

    await a.settings.getByRole('button', { name: '更改', exact: true }).click();
    const policyA = a.settings.getByRole('region', { name: '提醒设备设置', exact: true });
    await policyA.getByRole('combobox', { name: '提醒用哪台电脑' }).selectOption(profileB.deviceId);
    await policyA.getByRole('button', { name: '保存设置', exact: true }).click();
    await until(async () => !(await a.page.evaluate(() => window.bosstodo.reminders.deliveryState())).allowed, 'First device disabled');
    await b.settings.evaluate(() => window.bosstodo.cloud.sync());
    const transferredPanel = await panelFor(b, singleTitle);
    await transferredPanel.getByRole('button', { name: '固定窗口', exact: true }).click();
    assert.equal(await a.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((window) => window.webContents.getURL().includes('task-panel') && window.isVisible())), false);
    await a.settings.screenshot({ path: path.join(output, '08-selected-reminder-device.png') });
    await transferredPanel.getByRole('button', { name: '已经完成', exact: true }).click();
    await transferredPanel.locator('.receipt').waitFor();
    await assertReadable(transferredPanel, '.receipt strong, .receipt p');
    await transferredPanel.screenshot({ path: path.join(output, '08b-reminder-receipt.png') });
    pass('真实提醒正文、稍后提醒表单和完成回执在浅色背景可读，文字对比度逐项验收');
    await until(async () => (await b.page.evaluate((id) => window.bosstodo.tasks.get(id), singleReminderTask.id)).status === 'done',
      'Transferred reminder completed');
    await b.settings.evaluate(() => window.bosstodo.cloud.sync());
    await a.settings.evaluate(() => window.bosstodo.cloud.sync());
    pass('真实设置切换到第二台后旧弹窗关闭，第二台接手尚未处理的提醒并正常完成');
    await until(() => transferredPanel.isClosed(), 'Previous completion receipt dismissed');

    await b.settings.getByRole('button', { name: '更改', exact: true }).click();
    const policyB = b.settings.getByRole('region', { name: '提醒设备设置', exact: true });
    await policyA.getByRole('radio', { name: '所有设备', exact: true }).check();
    await policyA.getByRole('button', { name: '保存设置', exact: true }).click();
    await until(async () => (await a.settings.evaluate(() => window.bosstodo.cloud.state())).reminderSettings.policy.mode === 'all',
      'First device updated policy while second editor stayed open');
    await policyB.getByRole('radio', { name: '所有设备', exact: true }).check();
    await policyB.getByRole('button', { name: '保存设置', exact: true }).click();
    await policyB.getByRole('alert').filter({ hasText: '提醒设备设置已被其他设备修改' }).waitFor();
    assert.equal((await b.page.evaluate(() => window.bosstodo.reminders.deliveryState())).allowed, true);
    await b.settings.screenshot({ path: path.join(output, '08c-stale-policy.png') });
    await policyB.getByRole('button', { name: '刷新设备', exact: true }).click();
    await until(async () => (await b.settings.evaluate(() => window.bosstodo.cloud.state())).reminderSettings.policy.mode === 'all',
      'Refreshed latest all-device policy');
    assert.equal(await policyB.getByRole('button', { name: '保存设置', exact: true }).isDisabled(), true);
    assert.equal(await policyB.getByRole('radio', { name: '所有设备', exact: true }).isChecked(), true);
    pass('两端同时调整提醒设备时旧编辑被中文提示拒绝，不误停当前提醒，刷新后显示最新设置');
    await a.settings.evaluate(() => window.bosstodo.cloud.sync());
    // Two logical computers share one Windows desktop in this fixture. Use the
    // existing pin setting so OS focus changes cannot dismiss either reminder.
    for (const device of [a, b]) {
      await device.page.evaluate(() => window.bosstodo.windows.setPanelPinned(true));
    }
    const allTitle = '所有设备验收：核对发布清单';
    const allReminderTask = await a.page.evaluate((title) => window.bosstodo.tasks.create({
      title, reminders: [{ kind: 'do', remindAt: new Date(Date.now() + 2000).toISOString(),
        message: '请核对发布清单', reason: '双端处理一致性验收', nextAction: '核对后标记完成' }]
    }), allTitle);
    await a.settings.evaluate(() => window.bosstodo.cloud.sync());
    await b.settings.evaluate(() => window.bosstodo.cloud.sync());
    const allPanelA = await panelFor(a, allTitle);
    const allPanelB = await panelFor(b, allTitle);
    await allPanelB.screenshot({ path: path.join(output, '09-all-device-reminder.png') });
    await allPanelA.getByRole('button', { name: '已经完成', exact: true }).click();
    await until(async () => (await a.page.evaluate((id) => window.bosstodo.tasks.get(id), allReminderTask.id)).status === 'done', 'First completed all-device reminder');
    await a.settings.evaluate(() => window.bosstodo.cloud.sync());
    await b.settings.evaluate(() => window.bosstodo.cloud.sync());
    await until(async () => !(await b.app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().some((window) => window.webContents.getURL().includes('task-panel') && window.isVisible()))),
      'Remote handled reminder removed from visible panel');
    assert.equal((await b.page.evaluate((id) => window.bosstodo.tasks.get(id), allReminderTask.id)).status, 'done');
    await assert.rejects(b.page.evaluate((id) => window.bosstodo.reminders.resolve(id, 'complete'), allReminderTask.reminders[0].id), /已经处理过/);
    pass('所有设备真实弹窗，第一台处理并同步后第二台自动移除旧提醒且不能重复完成');

    let limited = false;
    for (let attempt = 0; attempt <= 240 && !limited; attempt++) {
      const response = await fetch(`${cloud.origin}/health`);
      limited = response.status === 429;
      await response.json();
    }
    assert.equal(limited, true);
    await policyB.getByRole('button', { name: '刷新设备', exact: true }).click();
    const rateAlert = policyB.getByRole('alert');
    await rateAlert.filter({ hasText: '请求较频繁，请稍后重试。本地资料已保留。' }).waitFor();
    assert(!/SyncError|Error invoking/.test(await rateAlert.innerText()));
    assert.equal((await b.page.evaluate(() => window.bosstodo.reminders.deliveryState())).allowed, true);
    await b.settings.screenshot({ path: path.join(output, '10-rate-limit-feedback.png') });
    await cloud.waitForRateBudget();
    await policyB.getByRole('button', { name: '刷新设备', exact: true }).click();
    await until(async () => await rateAlert.count() === 0, 'Rate-limit recovery without signing out');
    await until(async () => !(await b.settings.evaluate(() => window.bosstodo.cloud.state())).busy
      && await policyB.getByRole('button', { name: '刷新设备', exact: true }).isEnabled(),
    'Recovered settings operation fully finished');
    pass('真实触发服务限流时显示准确中文、不带英文异常名、不误撤销提醒设备，等待窗口后原界面可恢复');

    const accountTaskCount = (await b.page.evaluate(() => window.bosstodo.snapshot())).tasks.length;
    await b.settings.evaluate(() => window.bosstodo.cloud.pause(true));
    await b.page.evaluate(() => window.bosstodo.tasks.create({ title: '隔离测试：离线待上传' }));
    await switchByClick(b, b.settings.getByTitle('退出登录', { exact: true }));
    await until(async () => {
      const state = await b.settings.evaluate(() => window.bosstodo.cloud.state());
      if (state.error) {
        const diagnostics = await b.app.evaluate(() => globalThis.testPrepareReplies);
        throw Object.assign(new Error(`${state.error}; prepare replies=${JSON.stringify(diagnostics)}`), { fatal: true });
      }
      return state.activeId === 'guest' && !state.busy;
    }, 'Logout returns guest');
    assert.equal((await b.page.evaluate(() => window.bosstodo.snapshot())).tasks.length, 0);
    await assert.rejects(fs.access(path.join(b.data, 'secure-sessions', `${profileB.id}.bin`)), { code: 'ENOENT' });
    await switchByClick(b, b.settings.getByRole('button', { name: '打开资料库', exact: true }));
    await until(async () => (await b.page.evaluate(() => window.bosstodo.snapshot())).tasks.length === accountTaskCount + 1, 'Offline account still readable');
    assert.equal((await b.page.evaluate(() => window.bosstodo.reminders.deliveryState())).allowed, false);
    pass('退出删除实际加密凭证且切回本机，未上传的离线修改仍保存在原账号资料库');

    const health = await fetch(`http://127.0.0.1:${a.apiPort}/api/health`).then((response) => response.json());
    assert.equal(health.ok, true);
    const docs = await fetch(`http://127.0.0.1:${a.apiPort}/api/docs`).then((response) => response.json());
    assert(docs);
    await a.app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find((item) => item.webContents.getURL().includes('settings'));
      win.setSize(760, 620);
    });
    await a.settings.screenshot({ path: path.join(output, '04-minimum-settings-width.png') });
    const narrowPolicy = a.settings.getByRole('region', { name: '提醒设备设置', exact: true });
    await narrowPolicy.scrollIntoViewIfNeeded();
    await narrowPolicy.screenshot({ path: path.join(output, '08d-reminder-settings-narrow.png') });
    assert.equal(await narrowPolicy.evaluate((element) => element.scrollWidth > element.clientWidth), false);
    const overflow = await a.settings.evaluate(() => document.documentElement.scrollWidth > innerWidth);
    assert.equal(overflow, false);
    pass('隔离运行态 health/docs 可读，账号页最小窗口宽度无横向溢出');

    await testHistoryUi({ device: a, cloud, output, until, assertReadable });
    pass('真实服务端历史分叉时账号页提示恢复核对且不覆盖本机，重复点击不绕过保护，窄窗口提示可读');

    // Intentionally replaying an old refresh token can invalidate the session.
    // Run this destructive identity test only after all authenticated journeys.
    const nativeRefresh = await a.app.evaluate(async ({ app, safeStorage }, { id, desktop }) => {
      const require = globalThis.testRequire;
      const fs = require('node:fs/promises');
      const path = require('node:path');
      const { OidcLogin } = require(path.join(desktop, 'src/main/cloud/oidc-login'));
      const vaultPath = path.join(app.getPath('userData'), 'secure-sessions', `${id}.bin`);
      const original = JSON.parse(safeStorage.decryptString(await fs.readFile(vaultPath)));
      const login = new OidcLogin({ openExternal: async () => {}, allowLoopback: true });
      const refreshed = await login.refresh(original);
      await fs.writeFile(vaultPath, safeStorage.encryptString(JSON.stringify(refreshed)));
      let reuseRejected = false;
      try { await login.refresh(original); } catch { reuseRejected = true; }
      return { rotated: refreshed.refreshToken !== original.refreshToken, reuseRejected };
    }, { id: profileA.id, desktop });
    assert(nativeRefresh.rotated && nativeRefresh.reuseRejected);
    pass('真实 Keycloak 刷新令牌轮换，旧刷新令牌重放被拒绝');
    }
  } catch (error) {
    console.error('Test cloud response counts:', JSON.stringify(cloud?.diagnostics()));
    for (let index = 0; index < apps.length; index++) {
      console.error(`Failure windows ${index}: ${JSON.stringify(apps[index].windows().map((page) => page.url()))}`);
      console.error(`Window lifecycle ${index}: ${JSON.stringify(await apps[index].evaluate(() => globalThis.testPanelLifecycle).catch(() => []))}`);
      const settings = apps[index].windows().find((page) => page.url().includes('settings'));
      await settings?.screenshot({ path: path.join(output, `failure-${index}-settings.png`), timeout: 5000 }).catch(() => {});
      const tasks = apps[index].windows().find((page) => page.url().includes('task-manager'));
      await tasks?.screenshot({ path: path.join(output, `failure-${index}-tasks.png`), timeout: 5000 }).catch(() => {});
    }
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({
      status: 'failed', passed: checks.length, checks, directory, productionDataTouched: false
    }, null, 2), 'utf8');
    throw error;
  } finally {
    const cleanupErrors = [];
    for (const close of [
      ...apps.reverse().map((app) => () => app.close()),
      () => browser?.close(), () => cloud?.close(), () => identity?.close()
    ]) {
      try { await close(); } catch (error) { cleanupErrors.push(error); }
    }
    if (cleanupErrors.length) {
      await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({
        status: 'failed', phase: 'cleanup', passed: checks.length, checks, directory, productionDataTouched: false
      }, null, 2), 'utf8');
      throw new AggregateError(cleanupErrors, 'Test resources did not close cleanly');
    }
  }
  await fs.writeFile(path.join(output, 'report.json'), JSON.stringify({
    status: 'passed', passed: checks.length, checks, directory, realIdentity: 'Keycloak 26.7.4', realPostgres: true,
    cleanupCompleted: true, productionDataTouched: false,
    reminderFixture: 'Two isolated Electron clients share one Windows desktop; the built-in pin setting prevents focus dismissal. Policy revocation and remote completion still close pinned reminders.',
    scope: historyOnly ? 'Focused history protection journey; not full cloud-account regression' : 'Full cloud-account journey',
    notCovered: ['registration email verification', 'password reset', 'production deployment',
      'user-confirmed history reconciliation', ...(historyOnly ? ['full conflict and reminder UI regression'] : [])]
  }, null, 2), 'utf8');
  console.log(JSON.stringify({ passed: checks.length, checks, output, cleanupCompleted: true }, null, 2));
}

main().catch((error) => { console.error(error); process.exitCode = 1; setImmediate(() => process.exit(1)); });
