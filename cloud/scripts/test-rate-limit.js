const assert = require('node:assert/strict');
const path = require('node:path');
const { createApp } = require('../src/app');
const desktop = process.env.BOSSTODO_DESKTOP_ROOT || path.resolve(__dirname, '../../MoliTodo-source');
const { OidcLogin } = require(path.join(desktop, 'src/main/cloud/oidc-login'));
const SyncClient = require(path.join(desktop, 'src/infrastructure/sync/sync-client'));

async function main() {
  const app = createApp({ service: {}, verify: async () => ({}), metadata: {} });
  const origin = await app.listen({ host: '127.0.0.1', port: 0 });
  try {
    for (let index = 0; index < 240; index++) {
      const response = await fetch(`${origin}/health`);
      assert.equal(response.status, 200);
      await response.json();
    }
    const blocked = await fetch(`${origin}/health`);
    assert.equal(blocked.status, 429);
    assert.equal((await blocked.json()).code, 'RATE_LIMIT');
    const login = new OidcLogin({ allowLoopback: true });
    await assert.rejects(login.json(`${origin}/health`), (error) => {
      assert.equal(error.code, 'RATE_LIMIT');
      assert.equal(error.message, '请求较频繁，请稍后重试。本地资料已保留。');
      return true;
    });
    const retryAfter = Number(blocked.headers.get('retry-after'));
    assert(Number.isInteger(retryAfter) && retryAfter >= 1 && retryAfter <= 60);
    const session = { issuer: 'rate-test', accountId: 'isolated-account', subject: 'isolated-user', spaceId: 'isolated-space',
      serverUrl: origin, accessToken: 'isolated-test-token' };
    const client = new SyncClient({ repository: {}, getSession: async () => session });
    client.controller = new AbortController();
    await assert.rejects(client.request({
      server_url: origin, issuer: session.issuer, subject: session.subject, space_id: session.spaceId, device_id: 'isolated-device'
    }, '/reminder-policy'), (error) => {
      assert.equal(error.code, 'RATE_LIMIT');
      assert.equal(error.message, '请求较频繁，请稍后重试。本地资料已保留。');
      return true;
    });
    console.log(JSON.stringify({ passed: 3, checks: [
      '真实 HTTP 超出每分钟 240 次时返回 429 和恢复等待时间，不放宽生产限流',
      '账号设置将限流显示为明确中文提示，不误判断网或登录失效',
      '同步请求保留限流错误码和中文提示，不误撤销设备'
    ], productionDataTouched: false }));
  } finally { await app.close(); }
}
main().catch((error) => { console.error(error); process.exitCode = 1; });
