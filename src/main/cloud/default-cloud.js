'use strict';

const PUBLIC_CLOUD_URL = 'https://ai.zhongcaowa.cn/bosstodo';
const LOOPBACK_CLOUD_URL = 'http://127.0.0.1:14318';

function defaultCloudUrl(environment = process.env) {
  if (typeof environment.BOSSTODO_CLOUD_ORIGIN === 'string'
    && environment.BOSSTODO_CLOUD_ORIGIN.trim()) {
    return environment.BOSSTODO_CLOUD_ORIGIN.trim();
  }
  return environment.NODE_ENV === 'development' ? LOOPBACK_CLOUD_URL : PUBLIC_CLOUD_URL;
}

module.exports = { PUBLIC_CLOUD_URL, LOOPBACK_CLOUD_URL, defaultCloudUrl };
