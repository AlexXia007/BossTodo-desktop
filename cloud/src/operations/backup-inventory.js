const crypto = require('node:crypto');

const TABLES = [
  'account_deletion_requests', 'account_login_identifiers', 'account_profiles', 'accounts',
  'agent_authorization_scopes', 'agent_authorizations', 'agent_pairings', 'agent_idempotency_keys',
  'agent_plan_confirmations', 'audit_records', 'cloud_reminder_deliveries',
  'cloud_reminder_occurrences', 'cloud_reminder_receipts', 'cloud_reminder_subscriptions',
  'contact_relation_tags', 'contacts', 'devices', 'lists', 'reminder_policy_operations',
  'revoked_sessions', 'secretary_memories', 'spaces', 'sync_conflicts', 'sync_entities',
  'sync_entity_map', 'sync_operations', 'task_dependencies', 'task_events', 'task_participants',
  'task_plan_confirmations', 'task_reminders', 'tasks', 'wechat_identities'
].sort();
const quote = (name) => `"${name.replaceAll('"', '""')}"`;
const fail = (code) => Object.assign(new Error(code), { code });

async function assertSupportedSchema(db) {
  // The digest below covers ordinary tables, constraints, indexes and RLS.
  // Reject other executable/stateful objects rather than restoring them with
  // a misleading "complete inventory verified" result.
  const unsupported = await db.query(`WITH app_schema AS (
    SELECT oid FROM pg_namespace WHERE nspname = 'public'
  ) SELECT
    EXISTS (SELECT 1 FROM pg_class WHERE relnamespace IN (SELECT oid FROM app_schema)
      AND (relkind NOT IN ('r', 'i') OR relispartition)) OR
    EXISTS (SELECT 1 FROM pg_proc WHERE pronamespace IN (SELECT oid FROM app_schema)) OR
    EXISTS (SELECT 1 FROM pg_type t WHERE t.typnamespace IN (SELECT oid FROM app_schema)
      AND NOT EXISTS (SELECT 1 FROM pg_class c WHERE c.oid = t.typrelid AND c.relkind = 'r')
      AND NOT EXISTS (SELECT 1 FROM pg_type element JOIN pg_class c ON c.oid = element.typrelid
        WHERE element.oid = t.typelem AND t.typcategory = 'A' AND c.relkind = 'r')) OR
    EXISTS (SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid = t.tgrelid
      WHERE c.relnamespace IN (SELECT oid FROM app_schema) AND NOT t.tgisinternal) OR
    EXISTS (SELECT 1 FROM pg_rewrite r JOIN pg_class c ON c.oid = r.ev_class
      WHERE c.relnamespace IN (SELECT oid FROM app_schema)) OR
    EXISTS (SELECT 1 FROM pg_extension WHERE extnamespace IN (SELECT oid FROM app_schema)) OR
    EXISTS (SELECT 1 FROM pg_collation WHERE collnamespace IN (SELECT oid FROM app_schema)) OR
    EXISTS (SELECT 1 FROM pg_conversion WHERE connamespace IN (SELECT oid FROM app_schema)) OR
    EXISTS (SELECT 1 FROM pg_operator WHERE oprnamespace IN (SELECT oid FROM app_schema)) OR
    EXISTS (SELECT 1 FROM pg_opclass WHERE opcnamespace IN (SELECT oid FROM app_schema)) OR
    EXISTS (SELECT 1 FROM pg_opfamily WHERE opfnamespace IN (SELECT oid FROM app_schema)) OR
    EXISTS (SELECT 1 FROM pg_ts_config WHERE cfgnamespace IN (SELECT oid FROM app_schema)) OR
    EXISTS (SELECT 1 FROM pg_ts_dict WHERE dictnamespace IN (SELECT oid FROM app_schema)) OR
    EXISTS (SELECT 1 FROM pg_ts_parser WHERE prsnamespace IN (SELECT oid FROM app_schema)) OR
    EXISTS (SELECT 1 FROM pg_ts_template WHERE tmplnamespace IN (SELECT oid FROM app_schema))
    AS unsupported`);
  if (unsupported.rows[0].unsupported) throw fail('BACKUP_SCHEMA_UNSUPPORTED');
}

// Inventory is taken in the same exported MVCC snapshot as pg_dump.
// No row contents, account identifiers, or credentials leave this function.
async function inventory(db) {
  await db.query("SET LOCAL timezone = 'UTC'");
  await db.query("SET LOCAL datestyle = 'ISO, YMD'");
  await db.query('SET LOCAL row_security = off');
  await assertSupportedSchema(db);
  const tables = await db.query(`SELECT c.relname, c.relrowsecurity, c.relforcerowsecurity
    FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
    WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p') ORDER BY c.relname`);
  if (JSON.stringify(tables.rows.map((row) => row.relname)) !== JSON.stringify(TABLES)
    || tables.rows.some((row) => !row.relrowsecurity || !row.relforcerowsecurity)) throw fail('BACKUP_SCHEMA_UNSUPPORTED');
  const schema = await db.query(`SELECT
    (SELECT jsonb_agg(row_to_json(a) ORDER BY a.table_name, a.ordinal_position)
      FROM (SELECT table_name, ordinal_position, column_name, data_type, udt_name, is_nullable, column_default
        FROM information_schema.columns WHERE table_schema = 'public') a) AS columns,
    (SELECT jsonb_agg(row_to_json(b) ORDER BY b.relname, b.conname)
      FROM (SELECT c.relname, k.conname, pg_get_constraintdef(k.oid) AS definition
        FROM pg_constraint k JOIN pg_class c ON c.oid = k.conrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public') b) AS constraints,
    (SELECT jsonb_agg(row_to_json(p) ORDER BY p.tablename, p.policyname)
      FROM (SELECT tablename, policyname, permissive, roles, cmd, qual, with_check
        FROM pg_policies WHERE schemaname = 'public') p) AS policies,
    (SELECT jsonb_agg(row_to_json(i) ORDER BY i.tablename, i.indexname)
      FROM (SELECT tablename, indexname, indexdef FROM pg_indexes WHERE schemaname = 'public') i) AS indexes`);
  const schemaSha256 = crypto.createHash('sha256')
    .update(JSON.stringify({ tables: tables.rows, definition: schema.rows[0] })).digest('hex');
  const result = {};
  for (const table of TABLES) {
    const pk = await db.query(`SELECT a.attname FROM pg_index i
      JOIN pg_class c ON c.oid = i.indrelid JOIN pg_namespace n ON n.oid = c.relnamespace
      CROSS JOIN LATERAL unnest(i.indkey) WITH ORDINALITY AS k(attnum, ord)
      JOIN pg_attribute a ON a.attrelid = c.oid AND a.attnum = k.attnum
      WHERE i.indisprimary AND n.nspname = 'public' AND c.relname = $1 ORDER BY k.ord`, [table]);
    if (!pk.rowCount) throw fail('BACKUP_SCHEMA_UNSUPPORTED');
    await db.query(`DECLARE backup_rows NO SCROLL CURSOR FOR SELECT to_jsonb(t)::text AS value
      FROM public.${quote(table)} t ORDER BY ${pk.rows.map((row) => quote(row.attname)).join(', ')}`);
    const hash = crypto.createHash('sha256');
    let count = 0;
    try {
      while (true) {
        const rows = await db.query('FETCH FORWARD 256 FROM backup_rows');
        for (const row of rows.rows) { hash.update(row.value, 'utf8'); hash.update('\n'); count++; }
        if (rows.rowCount < 256) break;
      }
    } finally { await db.query('CLOSE backup_rows'); }
    result[table] = { count, sha256: hash.digest('hex') };
  }
  return { schemaSha256, tables: result };
}

module.exports = { TABLES, inventory, quote, fail };
