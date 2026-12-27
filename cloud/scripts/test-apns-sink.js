const assert = require('node:assert/strict');
const http2 = require('node:http2');
const { APNsSink, alertPayload } = require('../src/reminders/apns-sink');

async function main() {
  const { generateKeyPair, exportPKCS8 } = await import('jose');
  const { privateKey } = await generateKeyPair('ES256', { extractable: true });
  const privateKeyPem = await exportPKCS8(privateKey);
  let seen;
  const server = http2.createServer();
  server.on('stream', (stream, headers) => {
    let body = '';
    stream.setEncoding('utf8');
    stream.on('data', chunk => { body += chunk; });
    stream.on('end', () => {
      seen = { headers, body: JSON.parse(body) };
      stream.respond({ ':status': 200, 'apns-id': 'local-apns-receipt' });
      stream.end();
    });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const port = server.address().port;
    const sink = new APNsSink({ teamId: 'TEAM123', keyId: 'KEY123', privateKey: privateKeyPem,
      bundleId: 'com.bosstodo.mobile', environment: 'sandbox', endpoint: `http://127.0.0.1:${port}` });
    const result = await sink.send({ channel: 'apns', targetKey: 'a'.repeat(64), deliveryId: 'delivery-1',
      reminderId: 'reminder-1', idempotencyKey: 'idem-1', reminder: { taskId: 'task-1', message: '测试提醒' } });
    assert.equal(result.accepted, true);
    assert.equal(seen.headers['apns-topic'], 'com.bosstodo.mobile');
    assert.match(seen.headers.authorization, /^bearer /);
    assert.equal(seen.body.aps.alert.body, '测试提醒');
    assert.equal(seen.body.bosstodo.idempotencyKey, 'idem-1');
    assert.deepEqual(alertPayload({ deliveryId: 'd', reminderId: 'r', idempotencyKey: 'i', reminder: {} }, { bundleId: 'b' }).aps.sound, 'default');
    await assert.rejects(() => sink.send({ channel: 'apns', targetKey: 'not-a-device-token' }), /device token is invalid/);
    console.log(JSON.stringify({ passed: true, checks: ['ES256 provider token', 'APNs HTTP/2 headers', 'payload contract', 'device-token validation'] }, null, 2));
  } finally {
    await new Promise(resolve => server.close(resolve));
  }
}

main().catch(error => { console.error(error); process.exit(1); });
