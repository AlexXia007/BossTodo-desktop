const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const configPath = process.env.WORKBUDDY_MCP_CONFIG || path.join(process.env.USERPROFILE || os.homedir(), '.workbuddy', 'mcp.json');
const config = JSON.parse(fs.readFileSync(configPath, 'utf8'));
const server = config.mcpServers?.bosstodo;
const url = server?.url;
const authorization = server?.headers?.Authorization;
const loopback = process.env.BOSSTODO_ALLOW_LOOPBACK_MCP === '1' && /^http:\/\/127\.0\.0\.1:\d+\//.test(url || '');
if (!url || (!loopback && !/^https:\/\//i.test(url)) || !/^Bearer\s+\S+$/i.test(authorization || '')) {
  throw new Error('WorkBuddy BossTodo MCP 配置不完整');
}

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'bosstodo-workbuddy-check-'));
const headersPath = path.join(temp, 'headers.txt');
const bodyPath = path.join(temp, 'body.txt');

function request(payload, sessionId) {
  const args = [
    '-sk', '--connect-timeout', '20', '--max-time', '60', '-X', 'POST',
    '-H', `Authorization: ${authorization}`, '-H', 'Accept: application/json, text/event-stream',
    '-H', 'content-type: application/json'
  ];
  if (sessionId) args.push('-H', `MCP-Session-Id: ${sessionId}`);
  args.push('-D', headersPath, '-o', bodyPath, '--data', JSON.stringify(payload), url);
  execFileSync('curl.exe', args, { stdio: 'ignore' });
  const headers = fs.readFileSync(headersPath, 'utf8');
  const body = fs.readFileSync(bodyPath, 'utf8').trim();
  const session = headers.match(/^mcp-session-id:\s*(.+)$/im)?.[1]?.trim() || sessionId || null;
  const dataLine = body.split(/\r?\n/).find(line => line.startsWith('data:'));
  const jsonText = dataLine ? dataLine.slice(5).trim() : body;
  return { sessionId: session, payload: jsonText ? JSON.parse(jsonText) : null };
}

const initialized = request({
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'workbuddy-config-check', version: '1.0.0' } }
});
if (!initialized.sessionId) throw new Error('WorkBuddy Key 未能建立 MCP 会话');
request({ jsonrpc: '2.0', method: 'notifications/initialized', params: {} }, initialized.sessionId);
const context = request({
  jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_context', arguments: {} }
}, initialized.sessionId).payload;
const structured = context?.result?.structuredContent;
if (structured?.code !== 'OK') throw new Error('WorkBuddy Key 的 get_context 未通过');
console.log(JSON.stringify({ ok: true, configPath, url, initialize: true, getContext: true }));
