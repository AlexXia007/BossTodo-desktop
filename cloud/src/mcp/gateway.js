const crypto = require('node:crypto');
const { McpServer } = require('@modelcontextprotocol/sdk/server/mcp.js');
const { StreamableHTTPServerTransport } = require('@modelcontextprotocol/sdk/server/streamableHttp.js');
const { TOOL_DEFINITIONS } = require('./tool-definitions');
const { createMcpDomainServiceAdapter } = require('./domain-service');
const { createAuditId, success, failure, asMcpResult } = require('./envelope');
const { PERSONALIZATION_POLICY } = require('../secretary-personalization');

const MCP_PROTOCOL_VERSION = '2025-06-18';
const DEFAULT_PATH = '/mcp';

class StableMcpServer extends McpServer {
  createToolError(errorMessage) {
    const message = '工具名称或参数不符合合同，请核对工具字段后重试';
    return asMcpResult(failure('MCP_TOOL_ERROR', message));
  }
}

function registerMcpGateway(app, options = {}) {
  if (!app || typeof app.route !== 'function') throw new TypeError('A Fastify app is required');
  if (typeof options.verify !== 'function') throw new TypeError('The existing OIDC verifier is required');

  const path = options.path || DEFAULT_PATH;
  const domainService = createMcpDomainServiceAdapter(options.domainService);
  const sessions = new Map();
  let pendingSessions = 0;
  const maxHeaderLength = Number(options.maxHeaderLength || 512);
  const maxSessions = Number.isSafeInteger(options.maxSessions) && options.maxSessions > 0
    ? options.maxSessions : 500;
  const observeSessions = () => options.onSessionCount?.(sessions.size, maxSessions);
  const cleanup=setInterval(()=>{
    for(const [id,session]of sessions)if(Date.now()-session.lastUsedAt>30*60000){sessions.delete(id);session.closed=true;void session.server.close().catch(()=>{});}
    observeSessions();
  },60000);
  cleanup.unref?.();

  async function createSession(principal) {
    const session = {
      principal,
      server: createMcpServer({ domainService, principal, maxHeaderLength }),
      transport: null,
      sessionId: null,
      closed: false,
      lastUsedAt: Date.now()
    };

    session.transport = new StreamableHTTPServerTransport({
      sessionIdGenerator: () => crypto.randomUUID(),
      enableJsonResponse: true,
      maxRequestBodySize: Number(options.maxRequestBodySize || 1024 * 1024),
      onsessioninitialized: (sessionId) => {
        session.sessionId = sessionId;
        sessions.set(sessionId, session);
        observeSessions();
      },
      onsessionclosed: (sessionId) => {
        sessions.delete(sessionId);
        session.closed = true;
        observeSessions();
      },
      ...(Array.isArray(options.allowedHosts) ? { allowedHosts: options.allowedHosts } : {}),
      ...(Array.isArray(options.allowedOrigins) ? { allowedOrigins: options.allowedOrigins } : {}),
      ...(options.enableDnsRebindingProtection === true ? { enableDnsRebindingProtection: true } : {})
    });
    await session.server.connect(session.transport);
    return session;
  }

  async function handle(request, reply) {
    const auditId = createAuditId();
    let principal;
    try {
      principal = await options.verify(request.headers.authorization);
      assertPrincipal(principal);
    } catch (error) {
      if (options.resourceMetadataUrl) reply.header('WWW-Authenticate', `Bearer resource_metadata="${options.resourceMetadataUrl}"`);
      return sendHttpEnvelope(reply, 401, failure(
        error?.code === 'AUTH_REQUIRED' ? 'AUTH_REQUIRED' : 'AUTH_INVALID',
        publicAuthMessage(error),
        null,
        auditId
      ));
    }

    if (options.authorize) {
      try { await options.authorize(principal); }
      catch (error) { return sendHttpEnvelope(reply, 403, errorEnvelope(error, auditId)); }
    }

    if (options.admitRequest) {
      try {
        const admitted = await options.admitRequest(request, principal);
        if (admitted?.allowed === false) {
          reply.header('Retry-After', String(admitted.retryAfter || 60));
          return sendHttpEnvelope(reply, 429, failure('RATE_LIMIT', 'MCP 请求较多，请稍后再试', null, auditId));
        }
      } catch {
        return sendHttpEnvelope(reply, 503, failure('RATE_LIMIT_UNAVAILABLE', '请求控制暂时不可用，请稍后重试', null, auditId));
      }
    }

    const sessionId = firstHeader(request.headers, 'mcp-session-id');
    let session;
    if (sessionId) {
      session = sessions.get(sessionId);
      if (!session || session.closed) {
        return sendHttpEnvelope(reply, 404, failure('MCP_SESSION_NOT_FOUND', '会话不存在或已过期，请重新连接', null, auditId));
      }
      if (session.principal.accountId !== principal.accountId || session.principal.clientId !== principal.clientId) {
        return sendHttpEnvelope(reply, 403, failure('ACCOUNT_SCOPE_DENIED', '此会话不属于当前账号或 Agent', null, auditId));
      }
    } else {
      if (!isInitializeBody(request.body)) {
        return sendHttpEnvelope(reply, 400, failure(
          'MCP_SESSION_REQUIRED',
          '请先初始化 MCP 会话',
          null,
          auditId
        ));
      }
      if (sessions.size + pendingSessions >= maxSessions) return sendHttpEnvelope(reply, 503, failure('MCP_SESSION_LIMIT', 'MCP 连接数暂时已满，请稍后重试', null, auditId));
      pendingSessions++;
      try { session = await createSession(principal); }
      finally { pendingSessions--; }
    }

    request.raw.auth = toSdkAuthInfo(principal, request.headers.authorization);
    session.lastUsedAt=Date.now();
    reply.hijack();
    try {
      await session.transport.handleRequest(request.raw, reply.raw, request.body);
    } catch (error) {
      if (!reply.sent && !reply.raw.headersSent) {
        sendHttpEnvelope(reply, 500, failure('MCP_TRANSPORT_ERROR', '连接请求未完成，请先核验结果再重试', null, auditId));
      } else {
        request.log?.error?.(error);
      }
    }
  }

  app.route({
    method: ['GET', 'POST', 'DELETE'],
    url: path,
    config: { rateLimit: false },
    handler: handle
  });

  app.addHook('onClose', async () => {
    clearInterval(cleanup);
    const active = [...sessions.values()];
    sessions.clear();
    await Promise.allSettled(active.map(async (session) => {
      session.closed = true;
      await session.server.close();
    }));
    observeSessions();
  });

  observeSessions();
  return {
    path,
    sessions,
    maxSessions,
    toolNames: TOOL_DEFINITIONS.map((tool) => tool.name)
  };
}

function createMcpServer({ domainService, principal, maxHeaderLength }) {
  const server = new StableMcpServer({ name: 'bosstodo-mcp-gateway', version: '0.1.0' }, {
    instructions: `BossTodo 会在每个有记忆读取权限的业务工具结果中自动附带最新 personalization，业务错误时位于结果顶层。无需为了加载偏好额外调用工具，也不要把同一份偏好复制回输入参数。${PERSONALIZATION_POLICY.instruction}`
  });

  for (const definition of TOOL_DEFINITIONS) {
    server.registerTool(definition.name, {
      title: definition.title,
      description: definition.description,
      inputSchema: definition.inputSchema,
      annotations: {
        readOnlyHint: !definition.write,
        destructiveHint: definition.destructive === true,
        openWorldHint: false
      }
    }, async (input, extra) => {
      const auditId = createAuditId();
      try {
        const requestMeta = readRequestMeta(extra, definition, maxHeaderLength, input);
        const requestPrincipal = extra.authInfo?.extra?.principal;
        if (principal.accountId !== requestPrincipal?.accountId) {
          return asMcpResult(failure('ACCOUNT_SCOPE_DENIED', '授权账号已变化，请重新连接', null, auditId));
        }
        const context = {
          accountId: requestPrincipal.accountId,
          spaceId: input.spaceId,
          scope: Object.freeze({ accountId: requestPrincipal.accountId, spaceId: input.spaceId }),
          principal: requestPrincipal,
          auditId,
          requestId: extra.requestId,
          requestMeta
        };
        const data = await domainService.invoke(definition.name, input, context);
        return asMcpResult(success(data, auditId));
      } catch (error) {
        return asMcpResult(errorEnvelope(error, auditId));
      }
    });
  }

  return server;
}

function readRequestMeta(extra, definition, maxHeaderLength, input = {}) {
  const headers = extra?.requestInfo?.headers || {};
  const read = (header, field) => {
    const value = boundedHeader(headers, header, maxHeaderLength);
    if (value !== undefined && input[field] !== undefined && value !== String(input[field])) throw requestError('MCP_METADATA_MISMATCH', '请求头与工具参数不一致');
    return value ?? (input[field] === undefined ? undefined : String(input[field]));
  };
  const confirmationId = read('confirmationid', 'confirmationId');
  const idempotencyKey = read('idempotency-key', 'idempotencyKey');
  const expectedVersionText = read('expectedversion', 'expectedVersion');

  if (definition.write && !idempotencyKey) {
    throw requestError('MCP_IDEMPOTENCY_REQUIRED', '写入必须携带幂等编号');
  }
  if (definition.confirmationRequired && !confirmationId) {
    throw requestError('MCP_CONFIRMATION_REQUIRED', '写入必须携带老板已确认的预览编号');
  }
  if (definition.write && expectedVersionText === undefined) {
    throw requestError('MCP_EXPECTED_VERSION_REQUIRED', '写入必须携带预期版本');
  }

  let expectedVersion;
  if (expectedVersionText !== undefined) {
    if (!/^\d+$/.test(expectedVersionText)) {
      throw requestError('MCP_EXPECTED_VERSION_INVALID', '预期版本必须是非负整数');
    }
    expectedVersion = Number(expectedVersionText);
    if (!Number.isSafeInteger(expectedVersion)) {
      throw requestError('MCP_EXPECTED_VERSION_INVALID', '预期版本超出范围');
    }
  }

  return {
    confirmationId,
    idempotencyKey,
    expectedVersion,
    protocolVersion: MCP_PROTOCOL_VERSION
  };
}

function boundedHeader(headers, name, maxLength) {
  const value = firstHeader(headers, name);
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    throw requestError('MCP_HEADER_INVALID', `请求头 ${name} 无效`);
  }
  return value;
}

function firstHeader(headers, name) {
  const expected = name.toLowerCase();
  const key = Object.keys(headers || {}).find((candidate) => candidate.toLowerCase() === expected);
  if (!key) return undefined;
  const value = headers[key];
  return Array.isArray(value) ? value[0] : value;
}

function requestError(code, publicMessage) {
  const error = new Error(publicMessage);
  error.code = code;
  error.publicMessage = publicMessage;
  error.expose = true;
  return error;
}

function errorEnvelope(error, auditId) {
  const code = /^[A-Z][A-Z0-9_]+$/.test(error?.code || '') ? error.code : 'DOMAIN_SERVICE_ERROR';
  const message = error?.publicMessage || (error?.expose === true ? error.message : '业务请求未完成，请核验后重试');
  const data = error?.data === undefined ? null : error.data;
  // Preserve error payloads (including conflict arrays) for existing clients.
  return { ...failure(code, message, data, auditId),
    ...(error?.personalization ? { personalization: error.personalization } : {}) };
}

function assertPrincipal(principal) {
  if (!principal || typeof principal.accountId !== 'string' || principal.accountId.length === 0) {
    const error = new Error('Invalid authenticated principal');
    error.code = 'AUTH_INVALID';
    throw error;
  }
}

function publicAuthMessage(error) {
  if (error?.code === 'AUTH_REQUIRED') return '请先登录并授权';
  return '登录验证失败，请重新授权';
}

function toSdkAuthInfo(principal, authorization) {
  const match = /^Bearer\s+([^\s]+)$/i.exec(authorization || '');
  return {
    token: match ? match[1] : '',
    clientId: principal.clientId || 'bosstodo-cloud',
    scopes: Array.isArray(principal.scopes) ? principal.scopes : [],
    expiresAt: principal.expiresAt || Math.floor(Date.now() / 1000) + 60,
    extra: { principal }
  };
}

function isInitializeBody(body) {
  if (Array.isArray(body)) return body.some((message) => message?.method === 'initialize');
  return body?.method === 'initialize';
}

function sendHttpEnvelope(reply, statusCode, envelope) {
  if (reply.sent || reply.raw?.headersSent) return;
  return reply.code(statusCode).type('application/json; charset=utf-8').send(envelope);
}

module.exports = {
  MCP_PROTOCOL_VERSION,
  DEFAULT_PATH,
  registerMcpGateway,
  createMcpServer,
  readRequestMeta
};
