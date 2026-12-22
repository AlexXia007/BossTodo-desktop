'use strict';
const assert = require('node:assert/strict');
const { defaultCloudUrl, PUBLIC_CLOUD_URL, LOOPBACK_CLOUD_URL } = require('../src/main/cloud/default-cloud');

assert.equal(PUBLIC_CLOUD_URL, 'https://ai.zhongcaowa.cn/bosstodo');
assert.equal(defaultCloudUrl({ NODE_ENV: 'production' }), PUBLIC_CLOUD_URL);
assert.equal(defaultCloudUrl({ NODE_ENV: 'development' }), LOOPBACK_CLOUD_URL);
assert.equal(defaultCloudUrl({ NODE_ENV: 'production', BOSSTODO_CLOUD_ORIGIN: 'https://sync.example.test/bosstodo' }),
  'https://sync.example.test/bosstodo');
assert.equal(defaultCloudUrl({ NODE_ENV: 'production', BOSSTODO_CLOUD_ORIGIN: '  ' }), PUBLIC_CLOUD_URL);
console.log(JSON.stringify({ ok: true, publicDefault: PUBLIC_CLOUD_URL, developmentDefault: LOOPBACK_CLOUD_URL }));
