const { Pool } = require('pg');
const CloudSyncService = require('./sync-service');
const { createApp } = require('./app');
const { createVerifier } = require('./auth');
const { createOperations } = require('./observability');
const { loadSecret } = require('./secrets');
const { AgentDomainService } = require('./agent-domain-service');
const { CloudReminderStore } = require('./reminders/store');
const IdentityAccountService = require('./identity-account-service');
const { registerReleaseProxy } = require('./release-proxy');

function boundedInteger(value, fallback, min, max, name) {
  if (value === undefined || value === '') return fallback;
  if (!/^[0-9]+$/.test(String(value)) || Number(value) < min || Number(value) > max) {
    throw new Error(`${name} is outside its permitted range`);
  }
  return Number(value);
}

const REQUIRED_TABLES = [
  'accounts', 'account_deletion_requests', 'spaces', 'reminder_policy_operations',
  'devices', 'revoked_sessions', 'sync_entities', 'sync_operations', 'sync_conflicts',
  'account_profiles', 'account_login_identifiers', 'wechat_identities',
  'lists', 'contacts', 'contact_relation_tags', 'tasks', 'task_dependencies',
  'task_participants', 'task_reminders', 'task_events', 'task_plan_confirmations',
  'sync_entity_map', 'agent_authorizations', 'agent_plan_confirmations', 'audit_records',
  'cloud_reminder_deliveries', 'cloud_reminder_subscriptions', 'cloud_reminder_occurrences',
  'cloud_reminder_receipts', 'agent_authorization_scopes', 'agent_pairings', 'agent_idempotency_keys', 'secretary_memories'
];

async function main() {
  for (const key of ['DATABASE_URL', 'OIDC_ISSUER', 'OIDC_AUDIENCE', 'OIDC_DESKTOP_CLIENT_ID', 'OIDC_JWKS_URL', 'CLOUD_PUBLIC_ORIGIN', 'CLOUD_REGION', 'BOSSTODO_AGENT_TOKEN_SECRET']) {
    if (!process.env[key]) throw new Error(`Missing required configuration: ${key}`);
  }
  const observabilityToken = loadSecret({
    value: process.env.OBSERVABILITY_TOKEN,
    file: process.env.OBSERVABILITY_TOKEN_FILE,
    name: 'OBSERVABILITY_TOKEN'
  });
  const agentTokenSecret = loadSecret({
    value: process.env.BOSSTODO_AGENT_TOKEN_SECRET,
    file: process.env.BOSSTODO_AGENT_TOKEN_SECRET_FILE,
    name: 'BOSSTODO_AGENT_TOKEN_SECRET'
  });
  const firstPartyClientIds = String(process.env.OIDC_OWNER_CLIENT_IDS || process.env.OIDC_DESKTOP_CLIENT_ID)
    .split(',').map(value => value.trim()).filter(Boolean);
  if (typeof agentTokenSecret !== 'string' || Buffer.byteLength(agentTokenSecret, 'utf8') < 32) {
    throw new Error('BOSSTODO_AGENT_TOKEN_SECRET must contain at least 32 bytes');
  }
  const poolMaximum = boundedInteger(process.env.CLOUD_POOL_MAX, 10, 2, 20, 'CLOUD_POOL_MAX');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: poolMaximum, connectionTimeoutMillis: 5000 });
  const service = new CloudSyncService(pool, {
    identity: new IdentityAccountService({ baseUrl: process.env.OIDC_ACCOUNT_URL })
  });
  await service.assertSafeRole();
  const operations = createOperations({
    pool,
    jwksUrl: process.env.OIDC_JWKS_URL,
    metricsToken: observabilityToken,
    requiredTables: REQUIRED_TABLES
  });
  const app = createApp({
    service,
    agentDomain: new AgentDomainService(service, { ownerClientId: process.env.OIDC_DESKTOP_CLIENT_ID, ownerClientIds: firstPartyClientIds, ownerOrigin:process.env.CLOUD_PUBLIC_ORIGIN, agentTokenSecret }),
    reminders: new CloudReminderStore(pool),
    verify: createVerifier({
      issuer: process.env.OIDC_ISSUER,
      audience: process.env.OIDC_AUDIENCE,
      jwksUrl: process.env.OIDC_JWKS_URL,
      allowLoopback: process.env.ALLOW_INSECURE_LOOPBACK_OIDC === 'true',
      requireEmailVerified: process.env.OIDC_REQUIRE_EMAIL_VERIFIED !== 'false',
      agentTokenSecret
    }),
    metadata: {
      serviceName: 'BossTodo Cloud', origin: process.env.CLOUD_PUBLIC_ORIGIN,
      region: process.env.CLOUD_REGION, issuer: process.env.OIDC_ISSUER, audience: process.env.OIDC_AUDIENCE,
      clientId: process.env.OIDC_DESKTOP_CLIENT_ID,
      mcpOrigin: process.env.MCP_PUBLIC_ORIGIN || process.env.CLOUD_PUBLIC_ORIGIN,
      agentSkills: {
        url: process.env.BOSSTODO_SKILLS_URL,
        sha256: process.env.BOSSTODO_SKILLS_SHA256
      }
    },
    operations,
    trustProxy: boundedInteger(process.env.TRUST_PROXY_HOPS, 0, 0, 1, 'TRUST_PROXY_HOPS') === 1 ? 1 : false,
    ipRateLimits: { api: 240, mcp: 240 },
    accountRateLimits: { api: 240, mcp: 240 },
    mcpOptions: { maxSessions: boundedInteger(process.env.MCP_MAX_SESSIONS, 500, 20, 5000, 'MCP_MAX_SESSIONS'),
      onSessionCount: (active, maximum) => operations.observeMcpSessions(active, maximum) }
  });
  registerReleaseProxy(app, process.env.RELEASE_PROXY_ORIGIN);
  app.addHook('onClose', () => pool.end());
  let closing = false;
  const shutdown = async () => {
    if (closing) return;
    closing = true;
    operations.beginShutdown();
    await new Promise((resolve) => setTimeout(resolve, Number(process.env.SHUTDOWN_DRAIN_MS || 1000)));
    await app.close();
  };
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => shutdown().catch((error) => {
    console.error('BossTodo cloud graceful shutdown failed.');
    console.error(error?.stack || error);
    process.exitCode = 1;
  }));
  await app.listen({ host: process.env.HOST || '127.0.0.1', port: Number(process.env.PORT || 4317) });
  console.log('BossTodo cloud service started');
}

main().catch((error) => {
  console.error('BossTodo cloud startup failed. Check configuration and database access.');
  console.error(error?.stack || error);
  process.exitCode = 1;
});
