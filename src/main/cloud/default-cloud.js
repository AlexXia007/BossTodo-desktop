'use strict';

const PUBLIC_CLOUD_URL = 'https://ai.zhongcaowa.cn/bosstodo';
const LOOPBACK_CLOUD_ORIGIN = 'http://127.0.0.1:14318';
const LOOPBACK_CLOUD_PATH = '/bosstodo';
const LOOPBACK_CLOUD_URL = `${LOOPBACK_CLOUD_ORIGIN}${LOOPBACK_CLOUD_PATH}`;
const LOCAL_LOGIN_URL = LOOPBACK_CLOUD_URL;
const DEVELOPMENT_HELP = `开发环境 Docker 登录入口：${LOCAL_LOGIN_URL}。本机 PostgreSQL 数据库端口 15432 不是登录地址。`;

function defaultCloudUrl(environment = process.env) {
  if (typeof environment.BOSSTODO_CLOUD_ORIGIN === 'string'
    && environment.BOSSTODO_CLOUD_ORIGIN.trim()) {
    return environment.BOSSTODO_CLOUD_ORIGIN.trim();
  }
  if (environment.NODE_ENV === 'development') {
    const port = String(environment.BOSSTODO_CLOUD_PORT || '14318');
    if (!/^\d+$/.test(port) || Number(port) < 1024 || Number(port) > 65535) throw new Error('BOSSTODO_CLOUD_PORT must be a TCP port from 1024 to 65535.');
    const route = String(environment.BOSSTODO_CLOUD_PATH || LOOPBACK_CLOUD_PATH).trim();
    if (!route.startsWith('/') || route.startsWith('//') || /[?#\s\\]/.test(route)) throw new Error('BOSSTODO_CLOUD_PATH must be a plain URL path.');
    return `http://127.0.0.1:${port}${route.replace(/\/+$/, '') || '/'}`;
  }
  return PUBLIC_CLOUD_URL;
}

module.exports = { PUBLIC_CLOUD_URL, LOOPBACK_CLOUD_URL, LOOPBACK_CLOUD_ORIGIN, LOOPBACK_CLOUD_PATH,
  LOCAL_LOGIN_URL, DEVELOPMENT_HELP, defaultCloudUrl };
