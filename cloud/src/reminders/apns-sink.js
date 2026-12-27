const http2 = require('node:http2');
const { URL } = require('node:url');

function normalizePrivateKey(value) {
  return String(value || '').replace(/\\n/g, '\n').trim();
}

function alertPayload(message, { bundleId } = {}) {
  return {
    aps: {
      alert: {
        title: 'BossTodo提醒',
        body: message.reminder?.message || message.reminder?.nextAction || '该处理一件事了。'
      },
      sound: 'default',
      category: 'BOSSTODO_REMINDER'
    },
    bosstodo: {
      deliveryId: message.deliveryId,
      reminderId: message.reminderId,
      taskId: message.reminder?.taskId || '',
      idempotencyKey: message.idempotencyKey,
      bundleId: bundleId || ''
    }
  };
}

class APNsSink {
  constructor({ teamId, keyId, privateKey, bundleId, environment = 'production', endpoint } = {}) {
    if (!teamId || !keyId || !privateKey || !bundleId) throw new Error('APNs provider configuration is incomplete');
    if (!['production', 'sandbox'].includes(environment)) throw new Error('APNs environment must be production or sandbox');
    this.teamId = teamId;
    this.keyId = keyId;
    this.privateKey = normalizePrivateKey(privateKey);
    this.bundleId = bundleId;
    this.environment = environment;
    this.endpoint = endpoint || (environment === 'sandbox' ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com');
    this.cachedToken = null;
    this.cachedTokenAt = 0;
  }

  async authorization() {
    if (this.cachedToken && Date.now() - this.cachedTokenAt < 50 * 60 * 1000) return this.cachedToken;
    const { importPKCS8, SignJWT } = await import('jose');
    const key = await importPKCS8(this.privateKey, 'ES256');
    this.cachedToken = await new SignJWT({ iss: this.teamId })
      .setProtectedHeader({ alg: 'ES256', kid: this.keyId })
      .setIssuedAt()
      .setExpirationTime('1h')
      .sign(key);
    this.cachedTokenAt = Date.now();
    return this.cachedToken;
  }

  async send(message) {
    if (message.channel !== 'apns') throw new Error('APNs sink received a non-APNs delivery');
    if (typeof message.targetKey !== 'string' || !/^[a-fA-F0-9]{32,256}$/.test(message.targetKey)) {
      throw new Error('APNs device token is invalid');
    }
    const endpoint = new URL(this.endpoint);
    const authorization = await this.authorization();
    const payload = JSON.stringify(alertPayload(message, { bundleId: this.bundleId }));
    const client = http2.connect(endpoint.origin);
    return new Promise((resolve, reject) => {
      let status = 0;
      let apnsId = '';
      let responseBody = '';
      let settled = false;
      const fail = (error) => {
        if (settled) return;
        settled = true;
        client.close();
        reject(error);
      };
      client.once('error', fail);
      const request = client.request({
        ':method': 'POST',
        ':path': `/3/device/${encodeURIComponent(message.targetKey)}`,
        authorization: `bearer ${authorization}`,
        'apns-topic': this.bundleId,
        'apns-push-type': 'alert',
        'apns-priority': '10',
        'content-type': 'application/json'
      });
      request.setEncoding('utf8');
      request.on('response', (headers) => {
        status = Number(headers[':status'] || 0);
        apnsId = String(headers['apns-id'] || '');
      });
      request.on('data', (chunk) => { responseBody += chunk; });
      request.on('error', fail);
      request.on('end', () => {
        if (settled) return;
        settled = true;
        client.close();
        if (status >= 200 && status < 300) resolve({ accepted: true, status, apnsId });
        else reject(new Error(`APNs delivery failed: ${status} ${responseBody.slice(0, 300)}`));
      });
      request.end(payload);
    });
  }
}

module.exports = { APNsSink, alertPayload, normalizePrivateKey };
