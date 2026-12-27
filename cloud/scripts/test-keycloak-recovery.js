const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { startIdentity } = require('./lib/test-identity-runtime');
const { startCloud, freePort } = require('./lib/test-cloud-runtime');
const { startMailbox, actionLink } = require('./lib/test-mailbox');

const desktop = process.env.BOSSTODO_DESKTOP_ROOT || path.resolve(__dirname, '../../MoliTodo-source');
const { _electron: electron, chromium } = require(path.join(desktop, 'node_modules/playwright'));
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function until(operation, label, timeout = 30000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await operation();
    if (value) return value;
    await wait(150);
  }
  throw new Error(`Timed out: ${label}`);
}

async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-identity-recovery-'));
  const output = path.resolve(process.env.BOSSTODO_IDENTITY_RECOVERY_REPORT_DIR
    || path.join(desktop, 'output/playwright/cloud-identity-recovery'));
  await fs.mkdir(output, { recursive: true });
  const checks = [];
  const report = async (status, extra = {}) => fs.writeFile(path.join(output, 'report.json'), JSON.stringify({
    status, checks, passed: checks.length, directory, productionDataTouched: false,
    realIdentity: 'Keycloak 26.7.4', realSmtp: true, externalEmailSent: false, ...extra
  }, null, 2), 'utf8');
  await report('running');
  const pass = (label) => { checks.push(label); console.log(`PASS ${label}`); };
  let identity, cloud, mailbox, browser, app, page, settings, loginPage, context;
  let inspectionPage;
  let authorizationUrl;
  let step = 'start fixtures';
  try {
    mailbox = await startMailbox();
    identity = await startIdentity({ seedUsers: false, mailTokenSeconds: 30, smtpServer: {
      host: '127.0.0.1', port: String(mailbox.port), from: 'no-reply@example.test',
      fromDisplayName: '茉莉账号', ssl: 'false', starttls: 'false', auth: 'false'
    } });
    console.log('Ready: real identity and isolated SMTP');
    cloud = await startCloud(identity);
    browser = await chromium.launch({ headless: true });
    const data = path.join(directory, 'desktop');
    const apiPort = await freePort();
    app = await electron.launch({
      executablePath: path.join(desktop, 'node_modules/electron/dist/electron.exe'),
      args: [path.join(__dirname, 'lib/electron-test-entry.cjs')], cwd: desktop,
      env: { ...process.env, BOSSTODO_DESKTOP_ROOT: desktop, BOSSTODO_USER_DATA_DIR: data,
        BOSSTODO_API_PORT: String(apiPort), BOSSTODO_E2E_DISABLE_GPU: '1', BOSSTODO_E2E_SKIP_SINGLE_INSTANCE: '1',
        BOSSTODO_ALLOW_LOOPBACK_CLOUD: '1', BOSSTODO_CLOUD_ORIGIN: cloud.origin },
      timeout: 30000
    });
    page = await until(() => app.windows().find((item) => item.url().includes('task-manager')), 'task window');
    await page.locator('.workspace').waitFor();
    const task = await page.evaluate(() => window.bosstodo.tasks.create({ title: '只保存在本机的验收材料' }));
    await page.evaluate(() => window.bosstodo.windows.showSettings({ tab: 'account', section: 'sync' }));
    settings = await until(() => app.windows().find((item) => item.url().includes('settings')), 'settings');
    await settings.getByRole('heading', { name: '账号与同步', exact: true }).waitFor();
    await app.evaluate(({ shell }) => {
      globalThis.testAuthorizationUrls = [];
      shell.openExternal = async (url) => { globalThis.testAuthorizationUrls.push(url); };
    });

    const state = () => settings.evaluate(() => window.bosstodo.cloud.state());
    const noUpload = async () => {
      assert.equal((await state()).activeId, 'guest');
      assert.equal((await cloud.admin.query('SELECT count(*)::int AS n FROM sync_operations')).rows[0].n, 0);
      assert.equal((await page.evaluate(() => window.bosstodo.snapshot())).tasks[0].id, task.id);
    };
    const beginLogin = async ({ reuseBrowser = false } = {}) => {
      if (!reuseBrowser || !context) {
        await context?.close();
        context = await browser.newContext();
      }
      loginPage = await context.newPage();
      inspectionPage = loginPage;
      await settings.getByRole('button', { name: '浏览器登录' }).click();
      const url = await until(() => app.evaluate(() => globalThis.testAuthorizationUrls.shift()), 'authorization request');
      authorizationUrl = url;
      await loginPage.goto(url);
    };
    const signedIn = async (email) => until(async () => {
      const value = await state();
      if (value.error) throw new Error(`Desktop login: ${value.error}`);
      return value.profiles.find((item) => item.email === email && item.signedIn);
    }, 'desktop accepts verified account');
    const logout = async () => {
      await settings.getByTitle('退出登录', { exact: true }).click();
      await until(async () => {
        const value = await state();
        return !value.busy && value.profiles.every((item) => !item.signedIn);
      }, 'logout complete');
    };
    const email = `registered-${crypto.randomBytes(4).toString('hex')}@example.test`;
    const originalPassword = crypto.randomBytes(24).toString('base64url');
    const newPassword = crypto.randomBytes(24).toString('base64url');

    step = 'register with verified email requirement';
    await beginLogin();
    for (const redirect of ['http://127.0.0.1:49152/another-path', 'https://external.example.test/callback',
      'http://127.0.0.1@external.example.test/callback']) {
      const invalidAuthorization = new URL(authorizationUrl);
      invalidAuthorization.searchParams.set('redirect_uri', redirect);
      const rejected = await context.request.get(invalidAuthorization.href, { maxRedirects: 0 });
      assert(rejected.status() >= 400, 'Invalid callback was not rejected');
    }
    pass('真实身份服务拒绝其他回调路径、外部地址和伪装回环地址');
    await loginPage.locator('#kc-registration a').click();
    const fillRegistration = async () => {
      for (const [name, value] of [['email', email], ['firstName', '验收'], ['lastName', '账号']]) {
        await loginPage.locator(`[name="${name}"]`).fill(value);
      }
      await loginPage.locator('input[type="submit"], button[type="submit"]').click();
    };
    await fillRegistration();
    const verification = await mailbox.waitFor(email);
    const verifyUrl = actionLink(verification, identity.issuer);
    assert.equal((await state()).profiles.length, 0);
    assert.equal((await cloud.admin.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n, 0);
    await noUpload();
    await loginPage.screenshot({ path: path.join(output, '01-email-verification-required.png') });
    pass('通过真实 SMTP 收到验证邮件；验证前桌面没有登录会话，云端没有事项账号');

    step = 'verify email and desktop login';
    await loginPage.goto(verifyUrl);
    await loginPage.locator('#password-new').fill('short');
    await loginPage.locator('#password-confirm').fill('short');
    await loginPage.locator('input[type="submit"], button[type="submit"]').click();
    await loginPage.getByText(/无效的密码.*12/).waitFor();
    assert.equal((await state()).profiles.length, 0);
    await noUpload();
    pass('邮箱验证后才设置初始密码；弱密码被拒绝，不产生桌面会话');
    await loginPage.locator('#password-new').fill(originalPassword);
    await loginPage.locator('#password-confirm').fill(originalPassword);
    await loginPage.locator('input[type="submit"], button[type="submit"]').click();
    const profile = await signedIn(email);
    await noUpload();
    await settings.screenshot({ path: path.join(output, '02-registered-not-uploaded.png') });
    assert.equal((await cloud.admin.query('SELECT count(*)::int AS n FROM accounts')).rows[0].n, 1);
    pass('验证邮件链接完成真实 PKCE 登录；新账号生成唯一空间，但未确认同步就不上传');

    step = 'unknown email recovery';
    await logout();
    await beginLogin();
    await loginPage.locator('a[href*="reset-credentials"]').click();
    await loginPage.locator('#username').fill(`unknown-${crypto.randomBytes(4).toString('hex')}@example.test`);
    const beforeUnknown = mailbox.count();
    await loginPage.locator('input[type="submit"], button[type="submit"]').click();
    const recoveryNotice = '#kc-info-message:visible, .alert-success:visible, .pf-m-success:visible';
    await loginPage.locator(recoveryNotice).first().waitFor();
    const unknownMessage = (await loginPage.locator(recoveryNotice).first().innerText()).trim();
    await wait(500);
    assert.equal(mailbox.count(), beforeUnknown);
    await settings.getByRole('button', { name: '取消登录等待' }).click();
    await until(async () => !(await state()).busy, 'cancel unknown recovery');
    pass('不存在的邮箱只能看到通用提示，不产生恢复邮件或桌面登录');

    step = 'request actual recovery email';
    await beginLogin();
    await loginPage.locator('a[href*="reset-credentials"]').click();
    await loginPage.locator('#username').fill(email);
    const beforeReset = mailbox.count();
    await loginPage.locator('input[type="submit"], button[type="submit"]').click();
    await loginPage.locator(recoveryNotice).first().waitFor();
    assert.equal((await loginPage.locator(recoveryNotice).first().innerText()).trim(), unknownMessage);
    const reset = await mailbox.waitFor(email, beforeReset);
    const resetUrl = actionLink(reset, identity.issuer);
    await noUpload();
    pass('真实恢复邮件送到原账号邮箱，对存在和不存在的邮箱给出相同提示');

    step = 'reject tampered recovery link';
    const invalid = new URL(resetUrl);
    const key = invalid.searchParams.get('key').split('.');
    key[2] = `${key[2][0] === 'A' ? 'B' : 'A'}${key[2].slice(1)}`;
    invalid.searchParams.set('key', key.join('.'));
    const invalidPage = await context.newPage();
    inspectionPage = invalidPage;
    const invalidResponse = await invalidPage.goto(invalid.href);
    await invalidPage.locator('#kc-error-message').waitFor();
    assert(invalidResponse.status() >= 400 && invalidResponse.status() < 500);
    await invalidPage.screenshot({ path: path.join(output, '03a-tampered-link-rejected.png') });
    assert.equal(await invalidPage.locator('#password-new').count(), 0);
    assert.equal((await state()).profiles.some((item) => item.signedIn), false);
    await invalidPage.close();
    inspectionPage = loginPage;
    pass('篡改的邮件链接不能打开重设密码表单，也不会给桌面发放会话');

    step = 'reset password';
    await loginPage.goto(resetUrl);
    await loginPage.locator('#password-new').fill(newPassword);
    await loginPage.locator('#password-confirm').fill(newPassword);
    await loginPage.screenshot({ path: path.join(output, '03-reset-password.png') });
    await loginPage.locator('input[type="submit"], button[type="submit"]').click();
    const recovered = await signedIn(email);
    assert.equal(recovered.id, profile.id);
    await noUpload();
    pass('邮件恢复后仍回到原账号空间，不产生第二个账号，也不改变本机资料');

    step = 'old link and old password invalidation';
    await logout();
    await context.close();
    context = await browser.newContext();
    const replay = await context.newPage();
    inspectionPage = replay;
    await replay.goto(resetUrl);
    await replay.getByText(/操作已过期/).waitFor();
    assert.equal(await replay.locator('#password-new').count(), 0);
    await replay.screenshot({ path: path.join(output, '04-reused-link-rejected.png') });
    await beginLogin();
    await loginPage.locator('#username').fill(email);
    await loginPage.locator('#password').fill(originalPassword);
    await loginPage.locator('#kc-login').click();
    await loginPage.getByText(/无效的用户名或密码/).waitFor();
    assert.equal((await state()).profiles.some((item) => item.signedIn), false);
    await loginPage.locator('#password').fill(newPassword);
    await loginPage.locator('#kc-login').click();
    assert.equal((await signedIn(email)).id, profile.id);
    await noUpload();
    pass('用过的重设链接不能再次改密；旧密码失败，新密码可重新登录原账号');
    await settings.screenshot({ path: path.join(output, '05-recovered-account.png') });

    step = 'reuse system browser after desktop logout';
    await logout();
    await beginLogin({ reuseBrowser: true });
    if (await loginPage.locator('#kc-login').isVisible()) {
      await loginPage.locator('#username').fill(email);
      await loginPage.locator('#password').fill(newPassword);
      await loginPage.locator('#kc-login').click();
    }
    assert.equal((await signedIn(email)).id, profile.id);
    await noUpload();
    pass('退出桌面账号后复用同一个浏览器仍可重新登录，不被残留会话或撤销记录锁住');

    step = 'expired recovery link';
    await logout();
    await beginLogin();
    await loginPage.locator('a[href*="reset-credentials"]').click();
    await loginPage.locator('#username').fill(email);
    const beforeExpiry = mailbox.count();
    await loginPage.locator('input[type="submit"], button[type="submit"]').click();
    const expiresUrl = actionLink(await mailbox.waitFor(email, beforeExpiry), identity.issuer);
    const claims = JSON.parse(Buffer.from(new URL(expiresUrl).searchParams.get('key').split('.')[1], 'base64url').toString('utf8'));
    const remaining = claims.exp * 1000 - Date.now();
    assert(remaining > 0 && remaining <= 35000, 'Test mail expiry override was not applied to a fresh link');
    await wait(remaining + 2000);
    await loginPage.goto(expiresUrl);
    await loginPage.getByText(/操作已过期/).waitFor();
    await loginPage.locator('#kc-login').waitFor();
    await loginPage.screenshot({ path: path.join(output, '05a-expired-link-rejected.png') });
    assert.equal(await loginPage.locator('#password-new').count(), 0);
    assert.equal((await state()).profiles.some((item) => item.signedIn), false);
    await settings.getByRole('button', { name: '取消登录等待' }).click();
    await until(async () => !(await state()).busy, 'cancel expired recovery');
    pass('邮件链接超过有效期后不能改密或登录；测试使用30秒有效期实际等待，不伪造验证结果');

    step = 'login brute force protection';
    await beginLogin();
    const loginError = () => loginPage.getByText(/无效的用户名或密码|帐户.*禁用|账户.*禁用|锁定/).first();
    for (let attempt = 0; attempt < 5; attempt++) {
      await loginPage.locator('#username').fill(email);
      await loginPage.locator('#password').fill(`wrong-${crypto.randomBytes(16).toString('hex')}`);
      await loginPage.locator('#kc-login').click();
      await loginError().waitFor();
      await wait(200);
    }
    await loginPage.locator('#password').fill(newPassword);
    await loginPage.locator('#kc-login').click();
    await loginError().waitFor();
    assert.equal((await state()).profiles.some((item) => item.signedIn), false);
    await noUpload();
    await loginPage.screenshot({ path: path.join(output, '06-login-attempts-throttled.png') });
    await settings.getByRole('button', { name: '取消登录等待' }).click();
    await until(async () => !(await state()).busy, 'cancel throttled login');
    pass('连续错误密码触发真实身份服务等待保护，短时间内即使正确密码也不会绕过');

    const health = await fetch(`http://127.0.0.1:${apiPort}/api/health`).then((value) => value.json());
    assert.equal(health.ok, true);
    assert.equal((await fetch(`http://127.0.0.1:${apiPort}/api/docs`).then((value) => value.json())).authentication.required, true);
    pass('完整注册和恢复后本机 health/docs 正常，原任务仍只保存在本机');
  } catch (error) {
    await inspectionPage?.screenshot({ path: path.join(output, 'failure-identity.png'), timeout: 5000 }).catch(() => {});
    await settings?.screenshot({ path: path.join(output, 'failure-settings.png'), timeout: 5000 }).catch(() => {});
    // Playwright errors can include action-token URLs; do not persist those credentials.
    const message = String(error.message).replace(/https?:\/\/[^\s"'<>]+/g, '[redacted URL]');
    const controls = await inspectionPage?.locator('input,button,[role="alert"],[class*="alert"]').evaluateAll((nodes) =>
      nodes.map((node) => ({ tag: node.tagName, id: node.id, name: node.getAttribute('name'),
        type: node.getAttribute('type'), class: node.className }))).catch(() => []);
    await report('failed', { step, error: message, controls });
    throw new Error(`Identity recovery failed at ${step}: ${message}`);
  } finally {
    const errors = [];
    for (const close of [() => app?.close(), () => browser?.close(), () => cloud?.close(),
      () => identity?.close(), () => mailbox?.close()]) {
      try { await close(); } catch (error) { errors.push(error); }
    }
    if (errors.length) {
      await report('failed', { step: 'cleanup' });
      throw new Error('Identity recovery cleanup failed');
    }
  }
    await report('passed', { cleanupCompleted: true, testOverrides: { mailTokenSeconds: 30, productionMailTokenSeconds: 900 }, notCovered: [
    'Public SMTP deliverability and provider reputation', 'Production identity persistence and backup',
    'Administrator MFA and production deployment'
  ] });
  console.log(JSON.stringify({ passed: checks.length, checks, output, cleanupCompleted: true }, null, 2));
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; setImmediate(() => process.exit(1)); });
