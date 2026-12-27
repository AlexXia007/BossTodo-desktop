const Fastify = require('fastify');
const { MAX_OPERATION_BYTES, PROTOCOL_VERSION, MIN_CLIENT_VERSION } = require('@bosstodo/sync-contract');
const { createRequestLimiter } = require('./request-limiter');

function createApp({ service, verify, metadata, operations = null, agentDomain = null, reminders = null,
  ipRateLimits = { api: 240, mcp: 240 }, accountRateLimits = { api: 240, mcp: 1200 },
  mcpOptions = {}, trustProxy = false }) {
  const { DEFAULT_SKILLS } = require('./agent-pairing-service');
  metadata = { ...metadata, agentSkills: { ...DEFAULT_SKILLS, ...(metadata.agentSkills || {}) } };
  const minClientVersion = metadata.minClientVersion || MIN_CLIENT_VERSION;
  const capabilities = [
    ...(agentDomain ? ['cloud-reminder-delivery-v1'] : []),
    'history-checkpoint-v1',
    'recovery-snapshot-v1',
    'recovery-commit-v1',
    'restore-generation-v1'
  ];
  // Parse without trusting the value. Validation runs inside the authorized
  // space transaction so a foreign space never leaks recovery information.
  const history = (request) => {
    const value = request.headers['x-bosstodo-history'];
    if (typeof value !== 'string' || value.length > 200) return null;
    try { return JSON.parse(value); } catch { return null; }
  };
  const restoreGeneration = (request) => {
    const value = request.headers['x-bosstodo-restore-generation'];
    if (value === undefined) return 0;
    if (typeof value !== 'string' || !/^\d+$/.test(value)) return null;
    const parsed = Number(value);
    return Number.isSafeInteger(parsed) ? parsed : null;
  };
  const app = Fastify({ logger: false, bodyLimit: MAX_OPERATION_BYTES + 4096, requestTimeout: 15000, trustProxy });
  const requestLimiter = createRequestLimiter({ lanes: {
    '/mcp': { perIp: ipRateLimits.mcp, perAccount: accountRateLimits.mcp, maxAccounts: 20_000 },
    '/v1/': { perIp: ipRateLimits.api, perAccount: accountRateLimits.api, maxAccounts: 20_000 },
    '*': { perIp: ipRateLimits.api, perAccount: accountRateLimits.api, maxAccounts: 20_000 }
  } });
  const admitMcp = (_request, principal) => requestLimiter.admitAccount(principal, '/mcp');
  app.addHook('onRequest', async (request, reply) => {
    request.observabilityStartedAt = process.hrtime.bigint();
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
    const route = request.routeOptions?.url || request.url;
    const ipLimit = requestLimiter.admitIp(request.ip, route);
    if (!ipLimit.allowed) return reply.header('Retry-After', String(ipLimit.retryAfter)).code(429)
      .send({ code: 'RATE_LIMIT', message: `请求较多，请等待 ${ipLimit.retryAfter} 秒后再试` });
    // MCP authenticates inside the gateway; its separate account lane is admitted there.
    if (ipLimit.lane === '/mcp') return;
    if (request.url.startsWith('/v1/')) {
      request.principal = await verify(request.headers.authorization);
      if (request.principal.tokenType === 'agent') {
        throw Object.assign(new Error('Agent 只能通过 MCP 访问 BossTodo'), { statusCode: 403, code: 'AGENT_MCP_REQUIRED' });
      }
      if (agentDomain) agentDomain.assertOwner(request.principal);
      const accountLimit = requestLimiter.admitAccount(request.principal, route);
      if (!accountLimit.allowed) return reply.header('Retry-After', String(accountLimit.retryAfter)).code(429)
        .send({ code: 'RATE_LIMIT', message: `请求较多，请等待 ${accountLimit.retryAfter} 秒后再试` });
    }
  });
  app.addHook('onResponse', async (request, reply) => {
    if (!operations || !request.observabilityStartedAt) return;
    const duration = Number(process.hrtime.bigint() - request.observabilityStartedAt) / 1e9;
    operations.observe(request, reply.statusCode, duration);
  });
  app.setErrorHandler((error, _request, reply) => {
    const code = error.code || 'INTERNAL_ERROR';
    const status = code === 'PERSONALIZATION_CONFLICT' ? 409 : error.statusCode || (
      ['AUTH_REQUIRED', 'AUTH_INVALID', 'SESSION_REVOKED'].includes(code) ? 401
        : ['SPACE_NOT_FOUND', 'DEVICE_NOT_FOUND'].includes(code) ? 404
            : ['AGENT_MCP_REQUIRED', 'DEVICE_UNAUTHORIZED', 'DEVICE_REVOKED', 'DEVICE_SESSION_MISMATCH', 'ACCOUNT_FROZEN',
            'ACCOUNT_DELETION_PENDING'].includes(code) ? 403
            : ['CONFLICT_PREVIEW_CHANGED', 'PERSONALIZATION_CONFLICT', 'RESOLUTION_REUSED', 'CONFLICT_RESOLVED', 'REMINDER_POLICY_CHANGED',
              'RECOVERY_SNAPSHOT_CHANGED', 'RECOVERY_OPERATION_REUSED', 'ACCOUNT_DELETION_REQUEST_REUSED',
              'RECOVERY_GENERATION_CHANGED', 'RESTORE_GENERATION_REQUIRED'].includes(code) ? 409
            : error.name === 'SyncError' ? 400 : 500);
    reply.code(status).send({
      code: status >= 500 ? 'INTERNAL_ERROR' : code,
      message: status >= 500 ? '云服务暂时不可用，请稍后重试' : error.message
    });
  });
  app.get('/health', async () => ({ ok: true, status: 'live', protocolVersion: PROTOCOL_VERSION }));
  app.get('/health/live', async () => ({ ok: true, status: 'live', protocolVersion: PROTOCOL_VERSION }));
  app.get('/health/ready', async (_request, reply) => {
    const result = operations ? await operations.readiness() : { ok: true, checks: {} };
    return reply.code(result.ok ? 200 : 503).send(result);
  });
  app.get('/metrics', async (request, reply) => {
    if (!operations || !operations.metricsAuthorized(request.headers.authorization)) {
      return reply.code(401).send({ code: 'METRICS_AUTH_REQUIRED', message: '需要监控访问凭证' });
    }
    return reply.type('text/plain; version=0.0.4; charset=utf-8').send(operations.renderMetrics());
  });
  const discovery = async () => ({
    ...metadata,
    protocolVersion: PROTOCOL_VERSION,
    minClientVersion,
    maxOperationBytes: MAX_OPERATION_BYTES,
    maxBatchChanges: 2000,
    capabilities,
    ...(agentDomain ? { agentTransport: 'mcp', mcpUrl: `${metadata.mcpOrigin || metadata.origin}/mcp` } : {})
  });
  app.get('/.well-known/bosstodo', discovery);
  app.get('/v1/capabilities', async () => ({
    protocolVersion: PROTOCOL_VERSION,
    minClientVersion,
    maxOperationBytes: MAX_OPERATION_BYTES,
    maxBatchChanges: 2000,
    capabilities
  }));
  app.get('/v1/account', (request) => service.account(request.principal));
  app.get('/v1/account/profile', (request) => service.accountProfile(request.principal));
  if (agentDomain) {
    app.get('/v1/account/personalization', (request) => agentDomain.getPersonalization(request.principal));
    app.patch('/v1/account/personalization', (request) => agentDomain.updatePersonalization(request.principal, request.body || {}));
    app.post('/v1/spaces/:spaceId/tasks/:taskId/complete', (request) =>
      agentDomain.ownerMutation(request.principal, { spaceId: request.params.spaceId, deviceId: request.headers['x-device-id'], tool: 'complete_task', input: { ...(request.body || {}), taskId: request.params.taskId } }));
    app.post('/v1/spaces/:spaceId/tasks/:taskId/review', (request) =>
      agentDomain.ownerMutation(request.principal, { spaceId: request.params.spaceId, deviceId: request.headers['x-device-id'], tool: 'review_task', input: { ...(request.body || {}), taskId: request.params.taskId } }));
    app.post('/v1/spaces/:spaceId/tasks/:taskId/abandon', (request) =>
      agentDomain.ownerMutation(request.principal, { spaceId: request.params.spaceId, deviceId: request.headers['x-device-id'], tool: 'abandon_task', input: { ...(request.body || {}), taskId: request.params.taskId } }));
    app.post('/v1/spaces/:spaceId/tasks/:taskId/delete', (request) =>
      agentDomain.ownerMutation(request.principal, { spaceId: request.params.spaceId, deviceId: request.headers['x-device-id'], tool: 'delete_task', input: { ...(request.body || {}), taskId: request.params.taskId } }));
    app.post('/v1/spaces/:spaceId/tasks/reorder', (request) =>
      agentDomain.ownerMutation(request.principal, { spaceId: request.params.spaceId, deviceId: request.headers['x-device-id'], tool: 'reorder_task_chain', input: request.body || {} }));
  }
  app.patch('/v1/account/profile', (request) =>
    service.updateAccountProfile(request.principal, request.body || {}, request.headers.authorization));
  app.post('/v1/account/password', (request) =>
    service.updateAccountPassword(request.principal, request.body || {}, request.headers.authorization));
  app.get('/v1/account/deletion', (request) => service.deletionStatus(request.principal));
  app.post('/v1/account/deletion', (request) => service.requestDeletion(request.principal, request.body || {}));
  app.post('/v1/account/deletion/cancel', (request) =>
    service.cancelDeletion(request.principal, request.body || {}));
  app.get('/v1/account/export', (request) => service.exportAccount(request.principal));
  app.post('/v1/session/logout', (request) => service.logout(request.principal));
  app.post('/v1/spaces/:spaceId/devices', (request) =>
    service.registerDevice(request.principal, request.params.spaceId, request.body || {}));
  app.get('/v1/spaces/:spaceId/devices', (request) => service.devices(request.principal, request.params.spaceId));
  app.get('/v1/spaces/:spaceId/reminder-policy', (request) =>
    service.reminderPolicy(request.principal, request.params.spaceId, request.headers['x-device-id']));
  app.post('/v1/spaces/:spaceId/reminder-policy', (request) =>
    service.setReminderPolicy(request.principal, request.params.spaceId, request.headers['x-device-id'], request.body));
  app.delete('/v1/spaces/:spaceId/devices/:deviceId', (request) =>
    service.revokeDevice(request.principal, request.params.spaceId, request.params.deviceId));
  app.post('/v1/spaces/:spaceId/sync/push', async (request, reply) => {
    const result = await service.push(request.principal, request.params.spaceId, request.headers['x-device-id'],
      request.body, history(request), restoreGeneration(request));
    return reply.code(result.ok ? 200 : 409).send(result);
  });
  app.get('/v1/spaces/:spaceId/sync/check', (request) =>
    service.checkHistory(request.principal, request.params.spaceId, request.headers['x-device-id'], history(request),
      restoreGeneration(request)));
  app.post('/v1/spaces/:spaceId/recovery/snapshot', (request) =>
    service.recoverySnapshot(request.principal, request.params.spaceId, request.headers['x-device-id'], request.body,
      restoreGeneration(request)));
  app.post('/v1/spaces/:spaceId/recovery/commit', (request) =>
    service.recoveryCommit(request.principal, request.params.spaceId, request.headers['x-device-id'], request.body));
  app.get('/v1/spaces/:spaceId/sync/pull', (request) =>
    service.pull(request.principal, request.params.spaceId, request.headers['x-device-id'], Number(request.query.cursor || 0),
      request.query.through === undefined ? undefined : Number(request.query.through), history(request),
      restoreGeneration(request)));
  app.get('/v1/spaces/:spaceId/sync/conflicts/:operationId', (request) =>
    service.previewConflict(request.principal, request.params.spaceId, request.headers['x-device-id'], request.params.operationId,
      history(request), restoreGeneration(request)));
  app.post('/v1/spaces/:spaceId/sync/resolve', (request) =>
    service.resolveConflict(request.principal, request.params.spaceId, request.headers['x-device-id'], request.body, history(request),
      restoreGeneration(request)));
  app.decorate('requestLimiter', requestLimiter);
  app.addHook('onClose', async () => { requestLimiter.close(); });
  if (agentDomain) {
    const { AgentPairingService } = require('./agent-pairing-service');
    const pairingService = new AgentPairingService(service, {
      agentTokenSecret: agentDomain.agentTokenSecret,
      skills: metadata.agentSkills || {}
    });
    require('./agent-routes').registerAgentRoutes(app, { domain: agentDomain, verify, metadata,
      reminders, mcpOptions, admitRequest: admitMcp, pairingService });
    require('./account-portal').registerAccountPortal(app,metadata);
  }
  if (operations?.observeRuntime) {
    const observe = () => operations.observeRuntime({ total: service.pool?.totalCount || 0,
      idle: service.pool?.idleCount || 0, waiting: service.pool?.waitingCount || 0,
      maximum: service.pool?.options?.max || 0 }, requestLimiter.snapshot());
    observe();
    const timer = setInterval(observe, 10_000);
    timer.unref?.();
    app.addHook('onClose', async () => clearInterval(timer));
  }
  return app;
}

module.exports = { createApp };
