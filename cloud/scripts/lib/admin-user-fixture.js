const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { Pool } = require('pg');
const { AdminStore } = require('../../src/admin/store');
const { freePort } = require('./test-cloud-runtime');
const { loadSchema } = require('./load-schema');
const { stopTestPostgres } = require('./stop-test-postgres');

async function startAdminUserFixture() {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-admin-users-'));
  const port = await freePort();
  const password = crypto.randomBytes(24).toString('hex');
  const postgres = new EmbeddedPostgres({ databaseDir: path.join(directory, 'db'), user: 'admin_fixture_owner', password, port,
    persistent: true, authMethod: 'scram-sha-256', initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-h', '127.0.0.1'], onLog() {}, onError() {} });
  let started = false;
  let owner;
  let pool;
  const close = async () => {
    await pool?.end();
    await owner?.end();
    if (started) await stopTestPostgres(postgres);
    if (!path.resolve(directory).startsWith(`${path.resolve(os.tmpdir())}${path.sep}`)) {
      throw new Error('Refusing to remove test data outside the temporary directory');
    }
    await fs.rm(directory, { recursive: true, force: true });
  };
  try {
    await postgres.initialise();
    await postgres.start();
    started = true;
    owner = new Pool({ host: '127.0.0.1', port, database: 'postgres', user: 'admin_fixture_owner', password });
    await owner.query(await loadSchema());
    await owner.query(`CREATE ROLE bosstodo_admin_fixture LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
      CREATE ROLE bosstodo_platform_admin NOLOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE;
      GRANT USAGE ON SCHEMA public TO bosstodo_admin_fixture;
      GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO bosstodo_admin_fixture;
      DO $$ DECLARE target TEXT; BEGIN
        FOREACH target IN ARRAY ARRAY['accounts','account_profiles','account_login_identifiers','spaces','devices',
          'revoked_sessions','agent_authorizations','agent_authorization_scopes','agent_pairings','agent_plan_confirmations',
          'audit_records','cloud_reminder_occurrences','cloud_reminder_subscriptions','cloud_reminder_deliveries'] LOOP
          EXECUTE format('CREATE POLICY admin_fixture_read ON %I FOR SELECT USING (current_user = ''bosstodo_admin_fixture'')',target);
        END LOOP;
      END $$`);
    await owner.query(await fs.readFile(path.resolve(__dirname, '../../src/admin/schema.sql'), 'utf8'));
    pool = new Pool({ host: '127.0.0.1', port, database: 'postgres', user: 'bosstodo_admin_fixture', password });
    await owner.query('GRANT USAGE ON SCHEMA admin TO bosstodo_admin_fixture; GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA admin TO bosstodo_admin_fixture');
    const store = new AdminStore(pool);
    const safeRole = await pool.query(`SELECT r.rolsuper,r.rolbypassrls,
      EXISTS(SELECT 1 FROM pg_tables WHERE schemaname=current_schema() AND tableowner=current_user) AS owns_tables
      FROM pg_roles r WHERE rolname=current_user`);
    if (safeRole.rows[0].rolsuper || safeRole.rows[0].rolbypassrls || safeRole.rows[0].owns_tables) {
      throw new Error('Admin fixture role must not own tables or bypass RLS');
    }
    return { store, owner, pool, close, directory };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { startAdminUserFixture };
