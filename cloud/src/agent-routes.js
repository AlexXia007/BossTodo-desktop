const { registerMcpGateway } = require('./mcp/gateway');
const { SCOPES } = require('./agent-domain-service');

function registerAgentRoutes(app, { domain, verify, metadata, reminders, mcpOptions = {}, admitRequest, pairingService }) {
  const origin = metadata.mcpOrigin || metadata.origin;
  const resource = `${origin}/mcp`;
  const resourceMetadataUrl = `${origin}/.well-known/oauth-protected-resource/mcp`;
  const gateway = registerMcpGateway(app, { ...mcpOptions, verify, domainService: domain,
    authorize: p => domain.authorize(p), resourceMetadataUrl, admitRequest,
    allowedOrigins: mcpOptions.allowedOrigins || [origin],
    allowedHosts: mcpOptions.allowedHosts || [new URL(origin).host],
    enableDnsRebindingProtection: mcpOptions.enableDnsRebindingProtection ?? true });
  app.get('/.well-known/oauth-protected-resource/mcp', async () => ({
    resource, authorization_servers: [metadata.issuer], scopes_supported: SCOPES,
    bearer_methods_supported: ['header']
  }));
  pairingService.endpoints = { mcpUrl: resource, pairingOrigin: origin };
  app.post('/v1/agent-pairings', r => pairingService.create(r.principal,r.body || {}));
  app.get('/v1/agent-pairings/:pairingId', r => pairingService.status(r.principal,r.params.pairingId));
  app.delete('/v1/agent-pairings/:pairingId', r => pairingService.cancel(r.principal,r.params.pairingId));
  app.post('/agent-pairings/:pairingId/exchange', r => pairingService.exchange(r.params.pairingId,r.body || {}));
  app.patch('/v1/agents/:agentId', r => {
    if (r.body?.scopes && !r.body?.name) return domain.updateScopes(r.principal,r.params.agentId,r.body.scopes);
    return domain.rename(r.principal,r.params.agentId,r.body?.name);
  });
  app.delete('/v1/agents/:agentId', r => domain.revoke(r.principal,r.params.agentId));
  app.get('/v1/agents', r => {
    domain.assertOwner(r.principal);
    return domain.sync.scoped(r.principal, async db => ({ agents: (await db.query(
      `SELECT a.agent_id,a.client_id,a.display_name,a.status,a.created_at,a.revoked_at,a.last_used_at,
        COALESCE((SELECT json_agg(s.scope ORDER BY s.scope) FROM agent_authorization_scopes s
          WHERE s.account_id=a.account_id AND s.agent_id=a.agent_id),'[]'::json) AS scopes
       FROM agent_authorizations a WHERE a.account_id=$1`,[r.principal.accountId])).rows }));
  });
  app.get('/v1/agent-plans/:id', r => {
    domain.assertOwner(r.principal);
    return domain.sync.scoped(r.principal, async db => {
      const draft=(await db.query(
        'SELECT confirmation_id,space_id,payload_hash,plan,expected_version,status,confirmed_at FROM agent_plan_confirmations WHERE account_id=$1 AND confirmation_id=$2',
        [r.principal.accountId,r.params.id])).rows[0] || null;
      if(draft)draft.entityNames=Object.fromEntries((await db.query(`SELECT value->>'id' AS id,COALESCE(value->>'title',value->>'name',value->>'message') AS name
        FROM sync_entities WHERE account_id=$1 AND space_id=$2 AND table_name IN ('tasks','contacts','task_reminders') AND value IS NOT NULL`,
        [r.principal.accountId,draft.space_id])).rows.map(row=>[row.id,row.name]));
      return {draft};
    });
  });
  app.post('/v1/agent-plans/:id/confirm', r => domain.confirm(r.principal,r.params.id,r.body?.payloadHash));
  if (reminders) {
    app.post('/v1/spaces/:spaceId/push-subscriptions', r => reminders.subscribe(r.principal,r.params.spaceId,{...r.body,deviceId:r.headers['x-device-id']}));
    app.get('/v1/spaces/:spaceId/push-deliveries', r => reminders.deliveries(r.principal,r.params.spaceId,r.headers['x-device-id'],{state:r.query.state}));
    app.post('/v1/spaces/:spaceId/push-deliveries/:id/actions', r => reminders.action(r.principal,r.params.spaceId,r.params.id,{...r.body,deviceId:r.headers['x-device-id']}));
  }
  return gateway;
}
module.exports = { registerAgentRoutes };
