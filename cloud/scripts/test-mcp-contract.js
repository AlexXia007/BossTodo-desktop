const assert = require('node:assert/strict');
const Fastify = require('fastify');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const {
  registerMcpGateway,
  TOOL_NAMES,
  DOMAIN_SERVICE_METHODS,
  createMcpDomainServiceAdapter,
  readRequestMeta
} = require('../src/mcp-server');

function principalFor(accountId) {
  return {
    accountId,
    issuer: 'https://issuer.example.test',
    subject: accountId,
    sessionId: `session-${accountId}`,
    email: `${accountId}@example.test`,
    emailVerified: true,
    username: accountId,
    displayName: accountId,
    timezone: 'Asia/Shanghai',
    clientId: 'bosstodo-test-client',
    scopes: ['bosstodo']
  };
}

function envelopeOf(result) {
  assert.equal(typeof result?.content?.[0]?.text, 'string');
  const envelope = JSON.parse(result.content[0].text);
  assert.deepEqual(Object.keys(envelope).sort(), ['auditId', 'code', 'data', 'message']);
  assert.match(envelope.auditId, /^[0-9a-f-]{36}$/);
  assert.equal(result.structuredContent.code, envelope.code);
  return envelope;
}

function createFakeDomainService(calls) {
  return Object.fromEntries(DOMAIN_SERVICE_METHODS.map((method) => [method, async (input, context) => {
    calls.push({ method, input, context });
    return {
      method,
      accountId: context.accountId,
      spaceId: context.spaceId,
      requestMeta: context.requestMeta
    };
  }]));
}

async function createClient(url, headers) {
  const transport = new StreamableHTTPClientTransport(new URL(url), {
    requestInit: { headers }
  });
  const client = new Client({ name: 'mcp-contract-test', version: '0.1.0' });
  await client.connect(transport);
  return { client, transport };
}

async function main() {
  const calls = [];
  const app = Fastify({ logger: false });
  const principal = principalFor('account-a');
  let seenAuthorization = null;
  registerMcpGateway(app, {
    verify: async (authorization) => {
      seenAuthorization = authorization;
      if (authorization === 'Bearer test-token') return principal;
      if (authorization === 'Bearer test-token-refresh') {
        return { ...principal, sessionId: 'session-account-a-refresh', displayName: 'refreshed-account-a' };
      }
      if (authorization === 'Bearer test-token-b') return principalFor('account-b');
      {
        const error = new Error('invalid token');
        error.code = 'AUTH_INVALID';
        throw error;
      }
    },
    domainService: createFakeDomainService(calls),
    path: '/mcp'
  });

  await app.listen({ host: '127.0.0.1', port: 0 });
  const address = app.server.address();
  const url = `http://127.0.0.1:${address.port}/mcp`;
  const clients = [];
  try {
    const read = await createClient(url, { authorization: 'Bearer test-token' });
    clients.push(read);
    assert.equal(seenAuthorization, 'Bearer test-token');
    assert.match(read.client.getInstructions(), /自动附带最新 personalization/);
    assert.match(read.client.getInstructions(), /不能扩大授权/);

    const listed = await read.client.listTools();
    assert.deepEqual(listed.tools.map((tool) => tool.name), TOOL_NAMES);

    const contextResult = await read.client.callTool({
      name: 'get_context',
      arguments: { spaceId: 'space-a' }
    });
    const contextEnvelope = envelopeOf(contextResult);
    assert.equal(contextEnvelope.code, 'OK');
    assert.equal(contextEnvelope.data.accountId, 'account-a');
    assert.equal(contextEnvelope.data.spaceId, 'space-a');
    assert.equal(calls.at(-1).context.scope.accountId, 'account-a');
    assert.equal(calls.at(-1).context.scope.spaceId, 'space-a');

    const invalidArguments = await read.client.callTool({
      name: 'get_context',
      arguments: { spaceId: '' }
    });
    assert.equal(envelopeOf(invalidArguments).code, 'MCP_TOOL_ERROR');

    const refreshed = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-refresh',
        'mcp-session-id': read.transport.sessionId,
        'mcp-protocol-version': '2025-06-18',
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json'
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 11,
        method: 'tools/call',
        params: { name: 'get_context', arguments: { spaceId: 'space-a' } }
      })
    });
    assert.equal(refreshed.status, 200);
    const refreshedPayload = await refreshed.json();
    assert.equal(refreshedPayload.result.structuredContent.code, 'OK');
    assert.equal(calls.at(-1).context.principal.sessionId, 'session-account-a-refresh');

    const missingIdempotency = await read.client.callTool({
      name: 'update_task',
      arguments: { spaceId: 'space-a', taskId: 'task-a', patch: { title: 'updated' } }
    });
    assert.equal(envelopeOf(missingIdempotency).code, 'MCP_IDEMPOTENCY_REQUIRED');

    const confirmationOnly = await createClient(url, {
      authorization: 'Bearer test-token',
      'Idempotency-Key': 'idempotency-confirmation-check'
    });
    clients.push(confirmationOnly);
    const missingConfirmation = await confirmationOnly.client.callTool({
      name: 'commit_task_plan',
      arguments: { spaceId: 'space-a', plan: { tasks: [{key:'a',title:'Plan A'}] } }
    });
    assert.equal(envelopeOf(missingConfirmation).code, 'MCP_CONFIRMATION_REQUIRED');

    const write = await createClient(url, {
      authorization: 'Bearer test-token',
      confirmationId: 'confirmation-a',
      'Idempotency-Key': 'idempotency-a',
      expectedVersion: '12'
    });
    clients.push(write);
    const committed = await write.client.callTool({
      name: 'commit_task_plan',
      arguments: { spaceId: 'space-a', plan: { tasks: [{key:'a',title:'Plan A'}] } }
    });
    const commitEnvelope = envelopeOf(committed);
    assert.equal(commitEnvelope.code, 'OK');
    assert.equal(commitEnvelope.data.requestMeta.confirmationId, 'confirmation-a');
    assert.equal(commitEnvelope.data.requestMeta.idempotencyKey, 'idempotency-a');
    assert.equal(commitEnvelope.data.requestMeta.expectedVersion, 12);
    const direct = await write.client.callTool({ name: 'commit_task_plan', arguments: {
      spaceId: 'space-a', confirmationMode: 'direct_instruction', userInstruction: '明天下午3点提醒交报告'
    } });
    assert.equal(envelopeOf(direct).code, 'OK');
    assert.equal(calls.at(-1).input.confirmationMode, 'direct_instruction');
    assert.equal(calls.at(-1).input.userInstruction, '明天下午3点提醒交报告');

    const writeUpdate = await write.client.callTool({
      name: 'update_task',
      arguments: { spaceId: 'space-a', taskId: 'task-a', patch: { title: 'updated' } }
    });
    assert.equal(envelopeOf(writeUpdate).code, 'OK');

    const automaticInput = { memoryType: 'assistant_preference', content: '以后回复尽量简短',
      sourceText: '以后回复尽量简短', idempotencyKey: 'automatic-contract', expectedVersion: 0 };
    const automatic = await read.client.callTool({ name: 'save_automatic_memory', arguments: automaticInput });
    assert.equal(envelopeOf(automatic).code, 'OK');
    assert.equal(calls.at(-1).context.requestMeta.confirmationId, undefined);
    const { idempotencyKey, ...withoutKey } = automaticInput;
    assert.equal(envelopeOf(await read.client.callTool({ name: 'save_automatic_memory', arguments: withoutKey })).code, 'MCP_IDEMPOTENCY_REQUIRED');
    const { expectedVersion, ...withoutVersion } = automaticInput;
    assert.equal(envelopeOf(await read.client.callTool({ name: 'save_automatic_memory', arguments: withoutVersion })).code, 'MCP_EXPECTED_VERSION_REQUIRED');
    assert.equal(envelopeOf(await read.client.callTool({ name: 'save_automatic_memory', arguments: { ...automaticInput, memoryType: 'task' } })).code, 'MCP_TOOL_ERROR');
    assert.equal(envelopeOf(await read.client.callTool({ name: 'save_automatic_memory', arguments: { ...automaticInput, sourceText: undefined } })).code, 'MCP_TOOL_ERROR');

    const crossAccount = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: 'Bearer test-token-b',
        'mcp-session-id': read.transport.sessionId,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
    });
    assert.equal(crossAccount.status, 403);
    assert.equal((await crossAccount.json()).code, 'ACCOUNT_SCOPE_DENIED');

    const deniedResponse = await fetch(url, {
      method: 'POST',
      headers: {
        authorization: 'Bearer wrong-token',
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json'
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} })
    });
    assert.equal(deniedResponse.status, 401);
    const deniedEnvelope = await deniedResponse.json();
    assert.deepEqual(Object.keys(deniedEnvelope).sort(), ['auditId', 'code', 'data', 'message']);
    assert.equal(deniedEnvelope.code, 'AUTH_INVALID');

    assert.throws(
      () => readRequestMeta({ requestInfo: { headers: {} } }, { write: true, confirmationRequired: false }, 512),
      (error) => error.code === 'MCP_IDEMPOTENCY_REQUIRED'
    );
    assert.throws(
      () => readRequestMeta({ requestInfo: { headers: { 'expectedVersion': 'not-a-number' } } }, { write: false, confirmationRequired: false }, 512),
      (error) => error.code === 'MCP_EXPECTED_VERSION_INVALID'
    );

    const unavailable = createMcpDomainServiceAdapter(null);
    await assert.rejects(unavailable.invoke('get_context', {}, {}), (error) => {
      assert.equal(error.code, 'MCP_DOMAIN_SERVICE_UNAVAILABLE');
      return true;
    });

    assert.equal(calls.filter((call) => call.context.accountId !== 'account-a').length, 0);
    console.log(`MCP contract test passed: ${TOOL_NAMES.length} tools, account/space scope, auth, headers, envelope`);
  } finally {
    await Promise.allSettled(clients.map(({ client }) => client.close()));
    await app.close();
  }
}

main().catch((error) => {
  console.error(error?.stack || error);
  process.exitCode = 1;
});
