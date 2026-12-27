'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const { chromium } = require('../admin-ui/node_modules/playwright');

async function main() {
  const root = path.resolve(__dirname, '..');
  const output = path.join(root, 'output/playwright/production-admin-bootstrap');
  await fs.mkdir(output, { recursive: true });
  const origin = 'https://ai.zhongcaowa.cn';
  const base = origin + '/bosstodo/admin/';
  const report = { startedAt: new Date().toISOString(), checks: [], passwordChanged: false, responses: [], networkFailures: [] };
  const browserEnv = { ...process.env, NO_PROXY: '*' };
  for (const name of ['HTTP_PROXY', 'HTTPS_PROXY', 'ALL_PROXY', 'WS_PROXY', 'WSS_PROXY']) delete browserEnv[name];
  const proxy = http.createServer((request, response) => { response.writeHead(403); response.end(); });
  proxy.on('connect', (request, downstream, head) => {
    if (request.url !== 'ai.zhongcaowa.cn:443') { downstream.destroy(); return; }
    const upstream = net.connect(443, '127.0.0.1', () => {
      downstream.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      downstream.pipe(upstream); upstream.pipe(downstream);
    });
    upstream.on('error', () => downstream.destroy());
    downstream.on('error', () => upstream.destroy());
    downstream.on('close', () => upstream.destroy());
  });
  await new Promise(resolve => proxy.listen(0, '127.0.0.1', resolve));
  const browser = await chromium.launch({ headless: true, proxy: {
    server: process.env.ADMIN_VERIFY_PROXY || `http://127.0.0.1:${proxy.address().port}`,
  }, args: ['--disable-quic'], env: browserEnv });
  try {
    const context = await browser.newContext({ viewport: { width: 1366, height: 900 } });
    const page = await context.newPage();
    page.on('response', response => report.responses.push({ path: new URL(response.url()).pathname, status: response.status() }));
    page.on('requestfailed', request => report.networkFailures.push({ path: new URL(request.url()).pathname, error: request.failure()?.errorText }));
    const failures = [];
    page.on('pageerror', error => failures.push(error.message));
    const loaded = await page.goto(base, { waitUntil: 'domcontentloaded', timeout: 20000 });
    report.connection = await loaded.serverAddr();
    assert.equal(loaded.status(), 200);
    await page.getByRole('button', { name: /\u4f7f\u7528\u7edf\u4e00\u8eab\u4efd\u767b\u5f55/ }).waitFor();
    await page.screenshot({ path: path.join(output, '01-restricted-admin-login.png'), fullPage: true });
    report.checks.push('HTTPS admin bundle and real login screen loaded through SSH loopback');
    await page.getByRole('button', { name: /\u4f7f\u7528\u7edf\u4e00\u8eab\u4efd\u767b\u5f55/ }).click();
    await page.locator('#username').waitFor();
    assert(page.url().startsWith(origin + '/bosstodo/identity/realms/bosstodo-admin/'));
    await page.locator('#username').fill('admin');
    await page.locator('#password').fill('123456');
    await page.locator('#kc-login').click();
    await page.locator('#password-new').waitFor({ timeout: 30000 });
    await page.locator('#password-confirm').waitFor();
    assert.equal(await page.locator('#password-new').inputValue(), '');
    assert.equal(await page.locator('#password-confirm').inputValue(), '');
    await page.screenshot({ path: path.join(output, '02-mandatory-owner-password-change.png'), fullPage: true });
    report.checks.push('Initial administrator credential accepted and mandatory password change enforced');
    const deniedStatus = await page.evaluate(async () => {
      const response = await fetch('/bosstodo/admin/api/v1/overview', { redirect: 'manual' });
      return response.status;
    });
    assert.equal(deniedStatus, 401);
    report.checks.push('No administrator session granted before mandatory password change');
    assert.deepEqual(failures, []);
    report.checks.push('No browser runtime errors');
    report.status = 'passed';
  } catch (error) {
    report.status = 'failed';
    report.error = error.message.replace(/https?:\/\/[^\s)]+/g, '[URL]');
    throw error;
  } finally {
    await browser.close();
    await new Promise(resolve => proxy.close(resolve));
    report.finishedAt = new Date().toISOString();
    await fs.writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2), 'utf8');
    console.log(JSON.stringify(report));
  }
}
main().catch(() => { process.exitCode = 1; });
