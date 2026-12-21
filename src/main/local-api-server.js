const http = require('node:http');
const { version } = require('../../package.json');

function deny(code, message, statusCode = 403) {
  throw Object.assign(new Error(message), { code, statusCode });
}

// Desktop data uses trusted IPC; synchronization and MCP use the cloud domain API.
// The loopback listener is diagnostic-only and never accepts old Agent credentials.
class LocalApiServer {
  constructor({ windowManager } = {}) {
    this.windowManager = windowManager;
    this.server = null;
    this.state = { enabled: true, running: false, host: '127.0.0.1', port: 12549,
      baseUrl: 'http://127.0.0.1:12549', docsUrl: 'http://127.0.0.1:12549/api/docs', lastError: null };
  }

  async initialize() {
    try { await this.applyConfig(this.windowManager?.getConfig?.() || {}); }
    catch { await this.stop(); this.state.lastError = '本机诊断接口无法启动，请检查端口是否占用'; }
  }

  normalizeConfig(config = {}) {
    const api = config.apiServer || config;
    const host = api.host === 'localhost' ? '127.0.0.1' : (api.host || '127.0.0.1');
    if (host !== '127.0.0.1') deny('LOOPBACK_REQUIRED', '本机接口仅允许监听 127.0.0.1', 400);
    const parsed = Number.parseInt(process.env.BOSSTODO_API_PORT || api.port, 10);
    const port = Number.isInteger(parsed) && parsed > 0 && parsed < 65536 ? parsed : 12549;
    const baseUrl = `http://${host}:${port}`;
    return { enabled: api.enabled !== false, host, port, baseUrl,
      docsUrl: `${baseUrl}/api/docs`, openApiUrl: `${baseUrl}/api/openapi.json` };
  }

  getState() { return { ...this.state, running: Boolean(this.server?.listening) }; }

  async applyConfig(config = {}) {
    const next = this.normalizeConfig(config);
    const changed = next.host !== this.state.host || next.port !== this.state.port || !this.server;
    this.state = { ...this.state, ...next };
    if (!next.enabled) await this.stop();
    else if (changed) { await this.stop(); await this.start(); }
    return this.getState();
  }

  async start() {
    this.server = http.createServer({ headersTimeout: 5000, requestTimeout: 15000, maxHeaderSize: 8192 }, (request, response) => {
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('X-Content-Type-Options', 'nosniff');
      response.setHeader('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'");
      // Consume no request data and close the connection after the diagnostic response.
      response.setHeader('Connection', 'close');
      try { this.handleRequest(request, response); } catch (error) {
        this.send(response, error.statusCode || 400, { ok: false, code: error.code || 'REQUEST_FAILED',
          error: /[\u4e00-\u9fff]/.test(error.message || '') ? error.message : '请求未完成' });
      }
    });
    await new Promise((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.state.port, this.state.host, () => { this.server.off('error', reject); resolve(); });
    });
    this.server.on('error', () => { this.state.lastError = '本机诊断接口发生错误'; });
    this.state.running = true;
    this.state.lastError = null;
  }

  async stop() {
    if (!this.server) return;
    const server = this.server;
    this.server = null;
    await new Promise(resolve => { server.close(resolve); server.closeIdleConnections?.(); });
    this.state.running = false;
  }
  async dispose() { await this.stop(); }

  validateTransport(request) {
    if (request.socket.remoteAddress !== '127.0.0.1') deny('LOOPBACK_REQUIRED', '仅允许本机连接');
    if (![`127.0.0.1:${this.state.port}`, `localhost:${this.state.port}`].includes(request.headers.host)
      || !request.url.startsWith('/') || request.url.startsWith('//')) deny('INVALID_HOST', '本机接口地址不匹配');
    if ('origin' in request.headers || request.headers['sec-fetch-site'] && request.headers['sec-fetch-site'] !== 'none'
      || request.method === 'OPTIONS') deny('BROWSER_ORIGIN_DENIED', '不接受网页跨站访问本机接口');
    for (const header of ['host', 'authorization', 'x-bosstodo-context', 'x-bosstodo-pairing']) {
      if (request.rawHeaders.filter((value, index) => index % 2 === 0 && value.toLowerCase() === header).length > 1) {
        deny('DUPLICATE_HEADER', '请求包含重复的安全标识', 400);
      }
    }
  }

  handleRequest(request, response) {
    this.validateTransport(request);
    const pathname = new URL(request.url, this.state.baseUrl).pathname.replace(/\/$/, '') || '/';
    if (request.method === 'GET') {
      if (pathname === '/api/health') return this.send(response, 200, { ok: true, version, database: 'bosstodo-dev', mode: 'diagnostics-only' });
      if (['/', '/api', '/api/docs'].includes(pathname)) return this.send(response, 200, this.docs());
      if (pathname === '/api/openapi.json') return this.send(response, 200, this.openApi());
    }
    deny('AGENT_MCP_REQUIRED', '本机 Agent 接口已停用，请登录后通过云端 MCP 办理事项', 410);
  }

  send(response, status, data) {
    if (response.headersSent) return;
    response.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    response.end(JSON.stringify(data));
  }

  docs() {
    return { version, mode: 'diagnostics-only', agentTransport: 'mcp',
      rule: 'Agent 统一使用云端 MCP；桌面数据通过主进程 IPC，自动同步通过云端领域 API。本机接口只提供诊断信息。',
      discovery: '设置 > Agent 连接；MCP 地址由已登录服务的 /.well-known/bosstodo 提供。',
      resources: { health: ['GET /api/health'], documentation: ['GET /api/docs', 'GET /api/openapi.json'] } };
  }
  openApi() {
    return { openapi: '3.0.3', info: { title: 'BossTodo Desktop Diagnostics', version },
      servers: [{ url: this.state.baseUrl }], paths: {
        '/api/health': { get: { summary: '检查本机运行状态', responses: { 200: { description: '运行正常' } } } },
        '/api/docs': { get: { summary: '读取接口用途与 MCP 入口说明', responses: { 200: { description: '接口说明' } } } }
      } };
  }
}
module.exports = LocalApiServer;
