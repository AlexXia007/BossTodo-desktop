const { importPKCS8, SignJWT } = require('jose');

function normalizePrivateKey(value) {
  return String(value || '').replace(/\\n/g, '\n').trim();
}

class FCMSink {
  constructor({ projectId, clientEmail, privateKey, endpoint = 'https://fcm.googleapis.com/v1/projects' } = {}) {
    if (!projectId || !clientEmail || !privateKey) throw new Error('FCM provider configuration is incomplete');
    this.projectId = projectId;
    this.clientEmail = clientEmail;
    this.privateKey = normalizePrivateKey(privateKey);
    this.endpoint = endpoint.replace(/\/$/, '');
    this.cachedToken = null;
    this.cachedTokenAt = 0;
  }

  async accessToken() {
    if (this.cachedToken && Date.now() - this.cachedTokenAt < 50 * 60 * 1000) return this.cachedToken;
    const key = await importPKCS8(this.privateKey, 'RS256');
    const now = Math.floor(Date.now() / 1000);
    const assertion = await new SignJWT({ scope: 'https://www.googleapis.com/auth/firebase.messaging' })
      .setProtectedHeader({ alg: 'RS256', typ: 'JWT' })
      .setIssuer(this.clientEmail)
      .setSubject(this.clientEmail)
      .setAudience('https://oauth2.googleapis.com/token')
      .setIssuedAt(now)
      .setExpirationTime(now + 3600)
      .sign(key);
    const response = await fetch('https://oauth2.googleapis.com/token', {
      method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion })
    });
    if (!response.ok) throw new Error(`FCM OAuth failed: ${response.status}`);
    const value = await response.json();
    this.cachedToken = value.access_token;
    this.cachedTokenAt = Date.now();
    return this.cachedToken;
  }

  async send(message) {
    if (message.channel !== 'fcm') throw new Error('FCM sink received a non-FCM delivery');
    if (typeof message.targetKey !== 'string' || message.targetKey.length < 20) throw new Error('FCM registration token is invalid');
    const token = await this.accessToken();
    const reminder = message.reminder || {};
    const body = {
      message: {
        token: message.targetKey,
        data: Object.fromEntries(Object.entries({
          deliveryId: message.deliveryId,
          reminderId: message.reminderId,
          taskId: reminder.taskId || '',
          title: 'BossTodo提醒',
          message: reminder.message || '',
          nextAction: reminder.nextAction || ''
        }).map(([key, value]) => [key, String(value)])),
        // Data-only high-priority delivery lets the client render the same full-screen
        // reminder surface as local alarms instead of falling back to a generic tray card.
        android: { priority: 'HIGH', direct_boot_ok: true }
      }
    };
    const response = await fetch(`${this.endpoint}/${this.projectId}/messages:send`, {
      method: 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'idempotency-key': message.idempotencyKey },
      body: JSON.stringify(body)
    });
    const text = await response.text();
    if (!response.ok) throw new Error(`FCM delivery failed: ${response.status} ${text.slice(0, 300)}`);
    return { accepted: true, channel: 'fcm', providerReceipt: text ? JSON.parse(text) : {} };
  }
}

module.exports = { FCMSink, normalizePrivateKey };
