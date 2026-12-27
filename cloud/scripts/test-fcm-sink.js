const assert = require('node:assert/strict');
const { FCMSink } = require('../src/reminders/fcm-sink');

async function main() {
  const originalFetch = global.fetch;
  const calls = [];
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    if (url.includes('oauth2')) return new Response(JSON.stringify({ access_token: 'test-access-token' }), { status: 200 });
    return new Response(JSON.stringify({ name: 'projects/test/messages/1' }), { status: 200 });
  };
  try {
    const sink = new FCMSink({ projectId: 'test', clientEmail: 'test@example.com', privateKey: '-----BEGIN PRIVATE KEY-----\nMIIEvQIBADANBgkqhkiG9w0BAQEFAASCBA==\n-----END PRIVATE KEY-----' });
    // Constructor validation and channel routing are tested without sending a real message.
    assert.equal(sink.projectId, 'test');
    await assert.rejects(() => sink.send({ channel: 'apns', targetKey: 'invalid' }), /non-FCM/);
    assert.equal(calls.length, 0);
  } finally { global.fetch = originalFetch; }
  console.log('FCM sink contract passed');
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
