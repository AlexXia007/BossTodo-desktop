CREATE TABLE IF NOT EXISTS accounts (
  account_id TEXT PRIMARY KEY,
  issuer TEXT NOT NULL,
  subject TEXT NOT NULL,
  email TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'disabled', 'deletion_pending', 'deleted')),
  deletion_requested_at TIMESTAMPTZ,
  deletion_scheduled_at TIMESTAMPTZ,
  deletion_request_id TEXT,
  credentials_valid_after TIMESTAMPTZ,
  disabled_at TIMESTAMPTZ,
  notification_resume_after TIMESTAMPTZ,
  deleted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (issuer, subject)
);

CREATE TABLE IF NOT EXISTS account_deletion_requests (
  account_id TEXT NOT NULL REFERENCES accounts(account_id),
  request_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'cancelled', 'completed')),
  requested_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  scheduled_at TIMESTAMPTZ NOT NULL,
  cancelled_at TIMESTAMPTZ,
  completed_at TIMESTAMPTZ,
  PRIMARY KEY (account_id, request_id)
);

CREATE TABLE IF NOT EXISTS spaces (
  account_id TEXT NOT NULL REFERENCES accounts(account_id),
  id TEXT NOT NULL,
  revision BIGINT NOT NULL DEFAULT 0 CHECK (revision >= 0),
  projection_revision BIGINT NOT NULL DEFAULT 0,
  reminder_mode TEXT NOT NULL DEFAULT 'single',
  reminder_device_id TEXT,
  reminder_policy_version BIGINT NOT NULL DEFAULT 0,
  restore_generation BIGINT NOT NULL DEFAULT 0 CHECK (restore_generation >= 0),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, id),
  UNIQUE (account_id)
);

CREATE TABLE IF NOT EXISTS reminder_policy_operations (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  policy JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, space_id, operation_id),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id)
);

CREATE TABLE IF NOT EXISTS devices (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  id TEXT NOT NULL,
  session_id TEXT NOT NULL,
  name TEXT NOT NULL,
  platform TEXT,
  architecture TEXT,
  app_version TEXT,
  last_sync_at TIMESTAMPTZ,
  sync_status TEXT,
  pending_changes INTEGER,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  PRIMARY KEY (account_id, id),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id)
);

CREATE TABLE IF NOT EXISTS revoked_sessions (
  account_id TEXT NOT NULL REFERENCES accounts(account_id),
  session_id TEXT NOT NULL,
  revoked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, session_id)
);

CREATE TABLE IF NOT EXISTS sync_entities (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  table_name TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  version BIGINT NOT NULL CHECK (version > 0),
  value JSONB,
  field_versions JSONB NOT NULL DEFAULT '{}',
  PRIMARY KEY (account_id, space_id, table_name, entity_key),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id)
);

CREATE TABLE IF NOT EXISTS sync_operations (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  revision BIGINT NOT NULL CHECK (revision > 0),
  records JSONB NOT NULL,
  history_hash TEXT,
  recovery_metadata JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, space_id, operation_id),
  UNIQUE (account_id, space_id, revision),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id)
);

CREATE TABLE IF NOT EXISTS sync_conflicts (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  operation_id TEXT NOT NULL,
  details JSONB NOT NULL,
  operation_payload JSONB,
  operation_hash TEXT,
  device_id TEXT,
  resolution_id TEXT,
  resolution_hash TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  resolved_at TIMESTAMPTZ,
  PRIMARY KEY (account_id, space_id, operation_id),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id)
);

DO $$
DECLARE target TEXT;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'accounts', 'account_deletion_requests', 'spaces', 'devices', 'revoked_sessions',
    'sync_entities', 'sync_operations', 'sync_conflicts', 'reminder_policy_operations'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', target);
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname = current_schema()
      AND tablename = target AND policyname = 'account_isolation') THEN
      EXECUTE format(
        'CREATE POLICY account_isolation ON %I USING (account_id = current_setting(''bosstodo.account_id'', true)) WITH CHECK (account_id = current_setting(''bosstodo.account_id'', true))',
        target
      );
    END IF;
  END LOOP;
END $$;

-- BossTodo account/profile data and readable cloud projections.
-- Authentication credentials remain owned by the configured OIDC provider.

CREATE TABLE IF NOT EXISTS account_profiles (
  account_id TEXT PRIMARY KEY REFERENCES accounts(account_id),
  username TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
  identity_managed_at TIMESTAMPTZ,
  email_verified_at TIMESTAMPTZ,
  phone_verified_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_account_profiles_username
  ON account_profiles (lower(username))
  WHERE username <> '';

CREATE TABLE IF NOT EXISTS account_login_identifiers (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('username', 'email', 'phone')),
  value_normalized TEXT NOT NULL,
  value_display TEXT NOT NULL DEFAULT '',
  verified_at TIMESTAMPTZ,
  is_primary INTEGER NOT NULL DEFAULT 0 CHECK (is_primary IN (0, 1)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, kind),
  UNIQUE (kind, value_normalized)
);

CREATE TABLE IF NOT EXISTS wechat_identities (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  provider TEXT NOT NULL DEFAULT 'wechat'
    CHECK (provider IN ('wechat', 'wechat_work')),
  wx_user_id TEXT NOT NULL DEFAULT '',
  wx_openid TEXT NOT NULL,
  wx_unionid TEXT NOT NULL DEFAULT '',
  wx_nickname TEXT NOT NULL DEFAULT '',
  wx_avatar_url TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (provider, wx_openid),
  UNIQUE (provider, wx_unionid)
);

CREATE INDEX IF NOT EXISTS idx_wechat_identities_account
  ON wechat_identities (account_id, updated_at DESC);


-- The following tables are typed, readable projections of the public sync
-- contract. Their values intentionally mirror the local SQLite contract:
-- JSON fields remain JSON text and timestamps remain ISO text. sync_entities
-- remains the versioned source used for conflict and recovery decisions.

CREATE TABLE IF NOT EXISTS lists (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (account_id, space_id, id),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id)
);

CREATE TABLE IF NOT EXISTS contacts (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  id TEXT NOT NULL,
  name TEXT NOT NULL,
  nickname TEXT NOT NULL,
  aliases TEXT NOT NULL,
  relation_type TEXT NOT NULL,
  relation_tags TEXT NOT NULL,
  organization TEXT NOT NULL,
  department TEXT NOT NULL,
  title TEXT NOT NULL,
  responsibilities TEXT NOT NULL,
  common_tasks TEXT NOT NULL,
  phone TEXT NOT NULL,
  email TEXT NOT NULL,
  wechat TEXT NOT NULL,
  notes TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (account_id, space_id, id),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id)
);

CREATE TABLE IF NOT EXISTS contact_relation_tags (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  name TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, space_id, name),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id)
);

CREATE TABLE IF NOT EXISTS tasks (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  id TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  detail_mode TEXT NOT NULL,
  detail_items TEXT NOT NULL,
  status TEXT NOT NULL,
  status_before_done TEXT,
  parent_task_id TEXT,
  list_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL,
  schedule_mode TEXT NOT NULL,
  repeat_rule TEXT NOT NULL,
  due_at TEXT,
  start_at TEXT,
  end_at TEXT,
  expected_result TEXT NOT NULL,
  owner_type TEXT NOT NULL DEFAULT 'boss' CHECK (owner_type IN ('boss', 'contact')),
  owner_contact_id TEXT,
  is_required INTEGER NOT NULL,
  acceptance_required INTEGER NOT NULL,
  acceptance_status TEXT NOT NULL,
  needs_codex_attention INTEGER NOT NULL,
  codex_attention_reason TEXT NOT NULL,
  is_abandoned INTEGER NOT NULL,
  is_pinned INTEGER NOT NULL,
  is_deleted INTEGER NOT NULL,
  completed_at TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (account_id, space_id, id),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id)
);

CREATE INDEX IF NOT EXISTS idx_cloud_tasks_scope_order
  ON tasks (account_id, space_id, parent_task_id, list_id, sort_order);
CREATE INDEX IF NOT EXISTS idx_cloud_tasks_due
  ON tasks (account_id, space_id, due_at);

CREATE TABLE IF NOT EXISTS task_dependencies (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  depends_on_task_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, space_id, task_id, depends_on_task_id),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id)
);

CREATE TABLE IF NOT EXISTS task_participants (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  contact_id TEXT NOT NULL,
  role TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT to_char(CURRENT_TIMESTAMP AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
  PRIMARY KEY (account_id, space_id, task_id, contact_id, role),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id)
);

CREATE TABLE IF NOT EXISTS task_reminders (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  remind_at TEXT NOT NULL,
  rule TEXT NOT NULL,
  kind TEXT NOT NULL,
  message TEXT NOT NULL,
  reason TEXT NOT NULL,
  next_action TEXT NOT NULL,
  suggested_followups TEXT NOT NULL,
  status TEXT NOT NULL,
  resolved_at TEXT,
  resolved_action TEXT,
  resolution_note TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (account_id, space_id, id),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id)
);

CREATE INDEX IF NOT EXISTS idx_cloud_reminders_due
  ON task_reminders (account_id, space_id, status, remind_at);

CREATE TABLE IF NOT EXISTS task_events (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  content TEXT NOT NULL,
  data TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, space_id, id),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id)
);

CREATE INDEX IF NOT EXISTS idx_cloud_events_task
  ON task_events (account_id, space_id, task_id, created_at DESC);

CREATE TABLE IF NOT EXISTS task_plan_confirmations (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  confirmation_id TEXT NOT NULL,
  root_task_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (account_id, space_id, confirmation_id),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id)
);

-- Explicit local-to-cloud correspondence. The current protocol intentionally
-- keeps local and cloud entity keys equal, but this table makes that contract
-- queryable and leaves room for a future ID translation without losing proof.
CREATE TABLE IF NOT EXISTS sync_entity_map (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  table_name TEXT NOT NULL,
  entity_key TEXT NOT NULL,
  local_table_name TEXT NOT NULL,
  local_entity_key TEXT NOT NULL,
  cloud_table_name TEXT NOT NULL,
  cloud_entity_key TEXT NOT NULL,
  first_seen_revision BIGINT NOT NULL,
  last_seen_revision BIGINT NOT NULL,
  value_hash TEXT NOT NULL DEFAULT '',
  is_deleted INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0, 1)),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, space_id, table_name, entity_key),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id)
);

CREATE INDEX IF NOT EXISTS idx_sync_entity_map_local
  ON sync_entity_map (account_id, space_id, local_table_name, local_entity_key);

DO $$
DECLARE target TEXT;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'account_profiles', 'account_login_identifiers', 'wechat_identities',
    'lists', 'contacts', 'contact_relation_tags', 'tasks',
    'task_dependencies', 'task_participants', 'task_reminders',
    'task_events', 'task_plan_confirmations', 'sync_entity_map'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', target);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = current_schema() AND tablename = target
        AND policyname = 'account_isolation'
    ) THEN
      EXECUTE format(
        'CREATE POLICY account_isolation ON %I
         USING (account_id = current_setting(''bosstodo.account_id'', true))
         WITH CHECK (account_id = current_setting(''bosstodo.account_id'', true))',
        target
      );
    END IF;
  END LOOP;
END $$;

-- Agent authorizations, idempotent MCP writes, audit records and secretary memory.
-- Passwords stay in the OIDC provider. Raw Agent Tokens are never stored; only authorization metadata and token version are persisted.

CREATE TABLE IF NOT EXISTS agent_authorizations (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  agent_id TEXT NOT NULL,
  client_id TEXT NOT NULL,
  display_name TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  token_version INTEGER NOT NULL DEFAULT 1 CHECK (token_version > 0),
  PRIMARY KEY (account_id, agent_id),
  UNIQUE (account_id, client_id)
);

CREATE TABLE IF NOT EXISTS agent_authorization_scopes (
  account_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  scope TEXT NOT NULL CHECK (scope IN (
    'tasks:read', 'tasks:write', 'contacts:read', 'contacts:write',
    'reminders:read', 'reminders:write', 'memory:read', 'memory:write',
    'audit:read'
  )),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, agent_id, scope),
  FOREIGN KEY (account_id, agent_id) REFERENCES agent_authorizations(account_id, agent_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS agent_pairings (
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  pairing_id TEXT NOT NULL PRIMARY KEY,
  space_id TEXT NOT NULL,
  agent_id TEXT,
  code_hash TEXT NOT NULL,
  scopes JSONB NOT NULL CHECK (jsonb_typeof(scopes) = 'array'),
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'consumed', 'cancelled')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at TIMESTAMPTZ NOT NULL,
  consumed_at TIMESTAMPTZ,
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, agent_id) REFERENCES agent_authorizations(account_id, agent_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS agent_idempotency_keys (
  account_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  response JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, agent_id, idempotency_key),
  FOREIGN KEY (account_id, agent_id) REFERENCES agent_authorizations(account_id, agent_id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS audit_records (
  audit_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL REFERENCES accounts(account_id) ON DELETE CASCADE,
  space_id TEXT,
  agent_id TEXT,
  actor_type TEXT NOT NULL CHECK (actor_type IN ('agent', 'desktop', 'system', 'owner')),
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL DEFAULT '',
  entity_id TEXT NOT NULL DEFAULT '',
  request_id TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL CHECK (outcome IN ('succeeded', 'rejected', 'failed')),
  details JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_records_account_time
  ON audit_records (account_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_audit_records_agent_time
  ON audit_records (account_id, agent_id, created_at DESC);

CREATE TABLE IF NOT EXISTS agent_plan_confirmations (
  context_hash TEXT NOT NULL DEFAULT '',
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  agent_id TEXT NOT NULL,
  confirmation_id TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  plan JSONB NOT NULL,
  expected_version BIGINT NOT NULL CHECK (expected_version >= 0),
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'committed', 'expired')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  confirmed_at TIMESTAMPTZ,
  committed_at TIMESTAMPTZ,
  PRIMARY KEY (account_id, space_id, confirmation_id),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id),
  FOREIGN KEY (account_id, agent_id) REFERENCES agent_authorizations(account_id, agent_id)
);

CREATE TABLE IF NOT EXISTS secretary_memories (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  memory_id TEXT NOT NULL,
  memory_key TEXT NOT NULL,
  content JSONB NOT NULL,
  source TEXT NOT NULL DEFAULT 'agent',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, space_id, memory_id),
  UNIQUE (account_id, space_id, memory_key),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id)
);

CREATE INDEX IF NOT EXISTS idx_secretary_memories_key
  ON secretary_memories (account_id, space_id, memory_key);

DO $$
DECLARE target TEXT;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'agent_authorizations', 'agent_authorization_scopes', 'agent_pairings', 'agent_idempotency_keys',
    'audit_records', 'agent_plan_confirmations', 'secretary_memories'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', target);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = current_schema() AND tablename = target
        AND policyname = 'account_isolation'
    ) THEN
      EXECUTE format(
        'CREATE POLICY account_isolation ON %I
         USING (account_id = current_setting(''bosstodo.account_id'', true))
         WITH CHECK (account_id = current_setting(''bosstodo.account_id'', true))',
        target
      );
    END IF;
  END LOOP;
END $$;

-- Cloud reminder delivery state is intentionally separate from the public
-- task_reminders sync projection. The public contract remains scheduled or
-- resolved; dispatch and device-specific delivery live in these tables.

CREATE TABLE IF NOT EXISTS cloud_reminder_occurrences (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  reminder_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  remind_at TIMESTAMPTZ NOT NULL,
  source_status TEXT NOT NULL CHECK (source_status IN ('scheduled', 'resolved')),
  source_updated_at TIMESTAMPTZ NOT NULL,
  source JSONB NOT NULL,
  state TEXT NOT NULL DEFAULT 'scheduled' CHECK (state IN ('scheduled', 'resolved')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, space_id, occurrence_id),
  UNIQUE (account_id, space_id, reminder_id),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_cloud_reminder_occurrences_due
  ON cloud_reminder_occurrences (source_status, remind_at);
CREATE INDEX IF NOT EXISTS idx_cloud_reminder_occurrences_scope
  ON cloud_reminder_occurrences (account_id, space_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS cloud_reminder_subscriptions (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  device_id TEXT NOT NULL,
  channel TEXT NOT NULL DEFAULT 'push-test',
  target_key TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'revoked')),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ,
  PRIMARY KEY (account_id, space_id, subscription_id),
  UNIQUE (account_id, space_id, device_id, channel, target_key),
  FOREIGN KEY (account_id, space_id) REFERENCES spaces(account_id, id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, device_id) REFERENCES devices(account_id, id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_cloud_reminder_subscriptions_active
  ON cloud_reminder_subscriptions (account_id, space_id, status, device_id);

CREATE TABLE IF NOT EXISTS cloud_reminder_deliveries (
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  occurrence_id TEXT NOT NULL,
  subscription_id TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'scheduled'
    CHECK (state IN ('scheduled', 'dispatching', 'delivered', 'acknowledged', 'snoozed', 'resolved', 'cancelled')),
  attempts INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  next_attempt_at TIMESTAMPTZ NOT NULL,
  lease_owner TEXT,
  lease_expires_at TIMESTAMPTZ,
  snoozed_until TIMESTAMPTZ,
  delivered_at TIMESTAMPTZ,
  acknowledged_at TIMESTAMPTZ,
  resolved_at TIMESTAMPTZ,
  last_error TEXT NOT NULL DEFAULT '',
  provider_receipt JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (account_id, space_id, delivery_id),
  UNIQUE (account_id, space_id, idempotency_key),
  UNIQUE (account_id, space_id, occurrence_id, subscription_id),
  FOREIGN KEY (account_id, space_id, occurrence_id)
    REFERENCES cloud_reminder_occurrences(account_id, space_id, occurrence_id) ON DELETE CASCADE,
  FOREIGN KEY (account_id, space_id, subscription_id)
    REFERENCES cloud_reminder_subscriptions(account_id, space_id, subscription_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_cloud_reminder_deliveries_claim
  ON cloud_reminder_deliveries (state, next_attempt_at, lease_expires_at);
CREATE INDEX IF NOT EXISTS idx_cloud_reminder_deliveries_scope
  ON cloud_reminder_deliveries (account_id, space_id, updated_at DESC);

CREATE TABLE IF NOT EXISTS cloud_reminder_receipts (
  receipt_id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  space_id TEXT NOT NULL,
  delivery_id TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('push', 'action')),
  idempotency_key TEXT NOT NULL,
  payload_hash TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL DEFAULT '',
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  result JSONB NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (account_id, space_id, kind, idempotency_key),
  FOREIGN KEY (account_id, space_id, delivery_id)
    REFERENCES cloud_reminder_deliveries(account_id, space_id, delivery_id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_cloud_reminder_receipts_delivery
  ON cloud_reminder_receipts (account_id, space_id, delivery_id, created_at DESC);

DO $$
DECLARE target TEXT;
BEGIN
  FOREACH target IN ARRAY ARRAY[
    'cloud_reminder_occurrences', 'cloud_reminder_subscriptions',
    'cloud_reminder_deliveries', 'cloud_reminder_receipts'
  ] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', target);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', target);
    IF NOT EXISTS (
      SELECT 1 FROM pg_policies
      WHERE schemaname = current_schema() AND tablename = target
        AND policyname = 'account_isolation'
    ) THEN
      EXECUTE format(
        'CREATE POLICY account_isolation ON %I
         USING (account_id = current_setting(''bosstodo.account_id'', true))
         WITH CHECK (account_id = current_setting(''bosstodo.account_id'', true))',
        target
      );
      EXECUTE format(
        'CREATE POLICY cloud_reminder_worker ON %I
         USING (current_user = ''bosstodo_reminder_worker'')
         WITH CHECK (current_user = ''bosstodo_reminder_worker'')',
        target
      );
    END IF;
  END LOOP;
END $$;

-- The worker reads the existing projection across accounts. It never writes
-- this shared table; user actions that become sync records remain owned by
-- the normal sync service integration.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_policies
    WHERE schemaname = current_schema() AND tablename = 'task_reminders'
      AND policyname = 'cloud_reminder_worker_read'
  ) THEN
    CREATE POLICY cloud_reminder_worker_read ON task_reminders
      FOR SELECT
      USING (current_user = 'bosstodo_reminder_worker');
  END IF;
END $$;

-- Dedicated worker can only read scheduling inputs, never modify tasks or identities.
DO $$
DECLARE target TEXT;
BEGIN
  FOREACH target IN ARRAY ARRAY['tasks','devices','spaces','accounts'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_policies WHERE schemaname=current_schema() AND tablename=target AND policyname='cloud_reminder_worker_read') THEN
      EXECUTE format('CREATE POLICY cloud_reminder_worker_read ON %I FOR SELECT USING (current_user = ''bosstodo_reminder_worker'')',target);
    END IF;
  END LOOP;
END $$;
