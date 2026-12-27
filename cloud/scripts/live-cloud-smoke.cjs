const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const origin = process.env.BOSSTODO_LIVE_ORIGIN || 'https://ai.zhongcaowa.cn/bosstodo';
const accountFile = process.env.BOSSTODO_INITIAL_ACCOUNT_FILE || path.join(__dirname, '..', 'output', 'server-deploy', 'initial-account.txt');
const accountText = fs.readFileSync(accountFile, 'utf8');
const email = accountText.match(/^账号：(.+)$/m)?.[1]?.trim();
const password = accountText.match(/^初始密码：(.+)$/m)?.[1]?.trim();
if (!email || !password) throw new Error('初始账号文件格式无效');

const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'bosstodo-live-smoke-'));
const cookieFile = path.join(temp, 'cookies.txt');
const loginFile = path.join(temp, 'login.html');
const headersFile = path.join(temp, 'headers.txt');
const responseFile = path.join(temp, 'response.txt');

function curl(args) {
  return execFileSync('curl.exe', ['-sk', '--connect-timeout', '20', '--max-time', '60', ...args], { encoding: 'utf8' });
}

function parseJson(value, label) {
  try { return JSON.parse(value); } catch (error) { throw new Error(`${label} 返回不是 JSON：${error.message}`); }
}

function api(method, route, token, body) {
  const args = ['-X', method, '-H', `Authorization: Bearer ${token}`];
  if (body !== undefined) args.push('-H', 'content-type: application/json', '--data', JSON.stringify(body));
  return parseJson(curl([...args, `${origin}${route}`]), route);
}

function mcpRequest(token, sessionId, body, extra = {}) {
  const args = ['-X', 'POST', '-H', `Authorization: Bearer ${token}`, '-H', 'Accept: application/json, text/event-stream', '-H', 'content-type: application/json'];
  if (sessionId) args.push('-H', `MCP-Session-Id: ${sessionId}`);
  for (const [key, value] of Object.entries(extra)) args.push('-H', `${key}: ${value}`);
  args.push('-D', headersFile, '-o', responseFile, '--data', JSON.stringify(body), `${origin}/mcp`);
  curl(args);
  const response = fs.readFileSync(responseFile, 'utf8');
  const headers = fs.readFileSync(headersFile, 'utf8');
  const match = headers.match(/^mcp-session-id:\s*(.+)$/im);
  return { response: response ? parseJson(response, 'MCP') : null, sessionId: match?.[1]?.trim() || sessionId };
}

function mcpEnvelope(response) {
  const structured = response?.result?.structuredContent;
  if (structured) return structured;
  const text = response?.result?.content?.find(item => item.type === 'text')?.text;
  return text ? parseJson(text, 'MCP envelope') : null;
}

const verifier = crypto.randomBytes(32).toString('base64url');
const challenge = crypto.createHash('sha256').update(verifier).digest('base64url');
const state = crypto.randomUUID();
const authUrl = new URL(`${origin}/identity/realms/bosstodo/protocol/openid-connect/auth`);
authUrl.search = new URLSearchParams({
  client_id: 'bosstodo-desktop',
  redirect_uri: `${origin}/account/agents`,
  response_type: 'code',
  scope: 'openid profile email',
  state,
  code_challenge: challenge,
  code_challenge_method: 'S256'
});
curl(['-L', '-c', cookieFile, '-o', loginFile, authUrl.href]);
const loginHtml = fs.readFileSync(loginFile, 'utf8');
const actionValue = loginHtml.match(/<form[^>]+action="([^"]+)"/i)?.[1];
if (!actionValue) throw new Error('没有找到 Keycloak 登录表单');
const action = new URL(actionValue.replaceAll('&amp;', '&'), `${origin}/`).href;
const loginBody = new URLSearchParams({ username: email, password, credentialId: '' }).toString();
const finalUrl = curl(['-b', cookieFile, '-c', cookieFile, '-L', '-o', responseFile, '-w', '__URL__%{url_effective}', '-H', 'content-type: application/x-www-form-urlencoded', '--data', loginBody, action]).split('__URL__').pop().trim();
const redirect = new URL(finalUrl);
if (redirect.searchParams.get('state') !== state || !redirect.searchParams.get('code')) throw new Error('账号登录未返回授权码');

const token = parseJson(curl([
  '-X', 'POST', '--data-urlencode', 'client_id=bosstodo-desktop', '--data-urlencode', 'grant_type=authorization_code',
  '--data-urlencode', `code=${redirect.searchParams.get('code')}`, '--data-urlencode', `redirect_uri=${origin}/account/agents`,
  '--data-urlencode', `code_verifier=${verifier}`, `${origin}/identity/realms/bosstodo/protocol/openid-connect/token`
]), 'OIDC token').access_token;
if (!token) throw new Error('OIDC 登录没有返回 access_token');

const account = api('GET', '/v1/account', token);
const scopes = ['tasks:read', 'tasks:write', 'contacts:read', 'contacts:write', 'reminders:read', 'reminders:write', 'memory:read', 'memory:write', 'audit:read'];
const grant = api('POST', '/v1/agents', token, { name: 'live-cloud-smoke', clientId: `live-cloud-smoke-${crypto.randomBytes(4).toString('hex')}`, scopes });
if (!grant.token || !grant.agentId) throw new Error('云端没有返回 Agent 授权结果');

let session = mcpRequest(grant.token, null, {
  jsonrpc: '2.0', id: 1, method: 'initialize',
  params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'live-cloud-smoke', version: '1.0.0' } }
});
if (!session.sessionId) throw new Error('MCP 没有返回会话编号');
mcpRequest(grant.token, session.sessionId, { jsonrpc: '2.0', method: 'notifications/initialized', params: {} });
const context = mcpRequest(grant.token, session.sessionId, { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_context', arguments: {} } }).response;
const contextText = JSON.stringify(context);
if (!contextText.includes(account.accountId)) throw new Error('MCP get_context 未返回当前账号');
if (!contextText.includes('personalization')) throw new Error('MCP get_context 未返回账号级个性化上下文');

const originalFields = mcpEnvelope(context)?.data?.personalization?.fields || { personalInfo: '', schedulingHabits: '', assistantSettings: '' };
const marker = `云端秘书闭环测试 ${Date.now()}`;
const temporaryFields = { ...originalFields, assistantSettings: `${originalFields.assistantSettings ? `${originalFields.assistantSettings}\n` : ''}${marker}` };
let temporarySaved = false;
try {
  const preview = mcpRequest(grant.token, session.sessionId, {
    jsonrpc: '2.0', id: 3, method: 'tools/call', params: {
      name: 'preview_task_plan', arguments: { plan: { mutation: { tool: 'save_memory', input: { key: 'secretary.personalization', value: temporaryFields } } } }
    }
  }).response;
  const previewEnvelope = mcpEnvelope(preview);
  if (previewEnvelope?.code !== 'OK') throw new Error('秘书记忆预览失败');
  const draft = previewEnvelope.data;
  const committed = mcpRequest(grant.token, session.sessionId, {
    jsonrpc: '2.0', id: 4, method: 'tools/call', params: {
      name: 'save_memory', arguments: {
        key: 'secretary.personalization', value: temporaryFields,
        confirmationId: draft.confirmationId, expectedVersion: draft.expectedVersion,
        idempotencyKey: crypto.randomUUID(), confirmationMode: 'conversation'
      }
    }
  }, {
    confirmationid: draft.confirmationId,
    expectedversion: String(draft.expectedVersion)
  }).response;
  if (mcpEnvelope(committed)?.code !== 'OK') throw new Error('秘书记忆写入失败');
  temporarySaved = true;
  const afterSave = mcpEnvelope(mcpRequest(grant.token, session.sessionId, {
    jsonrpc: '2.0', id: 5, method: 'tools/call', params: { name: 'get_context', arguments: {} }
  }).response);
  if (!String(afterSave?.data?.personalization?.prompt || '').includes(marker)) throw new Error('写入后的秘书记忆没有进入 personalization.prompt');
} finally {
  if (temporarySaved) {
    const restorePreview = mcpEnvelope(mcpRequest(grant.token, session.sessionId, {
      jsonrpc: '2.0', id: 6, method: 'tools/call', params: {
        name: 'preview_task_plan', arguments: { plan: { mutation: { tool: 'save_memory', input: { key: 'secretary.personalization', value: originalFields } } } }
      }
    }).response);
    if (restorePreview?.code === 'OK') {
      const restored = mcpRequest(grant.token, session.sessionId, {
        jsonrpc: '2.0', id: 7, method: 'tools/call', params: {
          name: 'save_memory', arguments: {
            key: 'secretary.personalization', value: originalFields,
            confirmationId: restorePreview.data.confirmationId, expectedVersion: restorePreview.data.expectedVersion,
            idempotencyKey: crypto.randomUUID(), confirmationMode: 'conversation'
          }
        }
      }, {
        confirmationid: restorePreview.data.confirmationId,
        expectedversion: String(restorePreview.data.expectedVersion)
      }).response;
      if (mcpEnvelope(restored)?.code !== 'OK') throw new Error('秘书记忆恢复失败');
    }
  }
}

api('DELETE', `/v1/agents/${encodeURIComponent(grant.agentId)}`, token);
console.log(JSON.stringify({ ok: true, account: account.accountId, mcp: true, context: true, memoryPrompt: true, memoryRestored: true, revokedSmokeAgent: true }));
