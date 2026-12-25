'use strict';
const assert = require('node:assert/strict');
const { defaultCloudUrl, PUBLIC_CLOUD_URL, LOOPBACK_CLOUD_URL, LOCAL_LOGIN_URL, DEVELOPMENT_HELP } = require('../src/main/cloud/default-cloud');

assert.equal(PUBLIC_CLOUD_URL, 'https://ai.zhongcaowa.cn/bosstodo');
assert.equal(defaultCloudUrl({ NODE_ENV: 'production' }), PUBLIC_CLOUD_URL);
assert.equal(defaultCloudUrl({ NODE_ENV: 'development' }), LOOPBACK_CLOUD_URL);
assert.equal(LOCAL_LOGIN_URL, 'http://127.0.0.1:14318/bosstodo');
assert.equal(defaultCloudUrl({ NODE_ENV: 'development', BOSSTODO_CLOUD_PORT: '14318' }), LOCAL_LOGIN_URL);
assert.equal(defaultCloudUrl({ NODE_ENV: 'development', BOSSTODO_CLOUD_PORT: '24318', BOSSTODO_CLOUD_PATH: '/team/' }), 'http://127.0.0.1:24318/team');
assert.throws(() => defaultCloudUrl({ NODE_ENV: 'development', BOSSTODO_CLOUD_PATH: '//other-host' }), /plain URL path/);
assert.equal(defaultCloudUrl({ NODE_ENV: 'development', BOSSTODO_CLOUD_ORIGIN: 'http://127.0.0.1:14318/custom' }), 'http://127.0.0.1:14318/custom');
assert.match(DEVELOPMENT_HELP, /14318\/bosstodo/);
assert.match(DEVELOPMENT_HELP, /15432/);
assert.match(DEVELOPMENT_HELP, /不是登录地址/);
assert.match(DEVELOPMENT_HELP, /开发环境 Docker 登录入口/);
assert.equal(defaultCloudUrl({ NODE_ENV: 'production', BOSSTODO_CLOUD_ORIGIN: 'https://sync.example.test/bosstodo' }),
  'https://sync.example.test/bosstodo');
assert.equal(defaultCloudUrl({ NODE_ENV: 'production', BOSSTODO_CLOUD_ORIGIN: '  ' }), PUBLIC_CLOUD_URL);
console.log(JSON.stringify({ ok: true, publicDefault: PUBLIC_CLOUD_URL, developmentDefault: LOOPBACK_CLOUD_URL,
  localLoginUrl: LOCAL_LOGIN_URL, developmentHelp: DEVELOPMENT_HELP }));
