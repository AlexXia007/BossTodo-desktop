const { Client } = require('pg');
const { spawn } = require('node:child_process');
const { initializeSchema, configureSchemaTimeouts } = require('./lib/initialize-schema');

const schemaTimeouts = {
  lockTimeoutMs: process.env.SCHEMA_LOCK_TIMEOUT_MS,
  statementTimeoutMs: process.env.SCHEMA_STATEMENT_TIMEOUT_MS
};

async function waitForDatabase(url) {
  for (let attempt = 1; attempt <= 60; attempt++) {
    const client = new Client({ connectionString: url, connectionTimeoutMillis: 3000 });
    try {
      await client.connect();
      return client;
    } catch (error) {
      await client.end().catch(() => {});
      if (attempt === 60) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  }
}

async function main() {
  const admin = await waitForDatabase(process.env.DATABASE_ADMIN_URL);
  const identifier = value => {
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(value || '')) throw new Error('Database identifier is invalid');
    return `"${value}"`;
  };
  const databaseName = process.env.BOSSTODO_DB_NAME || 'bosstodo';
  const appRole = process.env.BOSSTODO_APP_ROLE || 'bosstodo_app';
  const platformRoleName = process.env.BOSSTODO_PLATFORM_ADMIN_ROLE || 'bosstodo_platform_admin';
  const backupRole = process.env.BOSSTODO_BACKUP_ROLE || 'bosstodo_backup';
  const workerRole = process.env.BOSSTODO_REMINDER_WORKER_ROLE || 'bosstodo_reminder_worker';
  try {
    await configureSchemaTimeouts(admin, schemaTimeouts);
    if (!process.env.PLATFORM_ADMIN_PASSWORD || process.env.PLATFORM_ADMIN_PASSWORD.length < 32) {
      throw new Error('PLATFORM_ADMIN_PASSWORD must contain at least 32 characters');
    }
    const platformRole = await admin.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [platformRoleName]);
    if (!platformRole.rowCount) {
      const createRole = await admin.query("SELECT format('CREATE ROLE %I LOGIN PASSWORD %L NOSUPERUSER NOCREATEDB NOCREATEROLE NOINHERIT NOREPLICATION BYPASSRLS', $1::text, $2::text) AS statement", [platformRoleName, process.env.PLATFORM_ADMIN_PASSWORD]);
      await admin.query(createRole.rows[0].statement);
      await admin.query(`GRANT CONNECT ON DATABASE ${identifier(databaseName)} TO ${identifier(platformRoleName)}`);
    }
    const platformPassword = await admin.query("SELECT format('ALTER ROLE %I PASSWORD %L', $1::text, $2::text) AS statement", [platformRoleName, process.env.PLATFORM_ADMIN_PASSWORD]);
    await admin.query(platformPassword.rows[0].statement);
    // Role creation above is committed before schema initialization and later cross-database grants.
    await initializeSchema(admin, schemaTimeouts);
    await admin.query(`GRANT USAGE ON SCHEMA public TO ${identifier(appRole)}`);
    await admin.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO ${identifier(appRole)}`);
    await admin.query(`GRANT USAGE ON SCHEMA public TO ${identifier(platformRoleName)}`);
    await admin.query(`GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${identifier(platformRoleName)}`);
    await admin.query(`GRANT INSERT,UPDATE ON accounts,account_profiles,account_login_identifiers,revoked_sessions TO ${identifier(platformRoleName)}`);
    await admin.query(`GRANT DELETE ON account_login_identifiers TO ${identifier(platformRoleName)}`);
    await admin.query(`GRANT UPDATE ON spaces,devices,agent_authorizations,agent_plan_confirmations,cloud_reminder_subscriptions,cloud_reminder_deliveries TO ${identifier(platformRoleName)}`);
    if (process.env.BACKUP_OPERATOR_PASSWORD) {
      if (process.env.BACKUP_OPERATOR_PASSWORD.length < 32) throw new Error('Backup operator password is too short');
      const exists = await admin.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [backupRole]);
      if (!exists.rowCount) await admin.query(`CREATE ROLE ${identifier(backupRole)} LOGIN NOSUPERUSER NOCREATEROLE CREATEDB NOINHERIT BYPASSRLS`);
      const password = await admin.query("SELECT format('ALTER ROLE %I PASSWORD %L', $1::text, $2::text) AS statement", [backupRole, process.env.BACKUP_OPERATOR_PASSWORD]);
      await admin.query(password.rows[0].statement);
      await admin.query(`GRANT CONNECT ON DATABASE ${identifier(databaseName)},keycloak,postgres TO ${identifier(backupRole)}`);
      await admin.query(`GRANT USAGE ON SCHEMA public,admin TO ${identifier(backupRole)}; GRANT SELECT ON ALL TABLES IN SCHEMA public,admin TO ${identifier(backupRole)}; GRANT SELECT ON ALL SEQUENCES IN SCHEMA public,admin TO ${identifier(backupRole)}`);
      const identityUrl = new URL(process.env.DATABASE_ADMIN_URL);
      identityUrl.pathname = '/keycloak';
      const identity = await waitForDatabase(identityUrl.href);
      try {
        await configureSchemaTimeouts(identity, schemaTimeouts);
        await identity.query(`GRANT USAGE ON SCHEMA public TO ${identifier(backupRole)}; GRANT SELECT ON ALL TABLES IN SCHEMA public TO ${identifier(backupRole)}; GRANT SELECT ON ALL SEQUENCES IN SCHEMA public TO ${identifier(backupRole)}`);
        for (const role of ['keycloak','keycloak_local']) {
          if ((await identity.query('SELECT 1 FROM pg_roles WHERE rolname=$1',[role])).rowCount) {
            await identity.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${identifier(role)} IN SCHEMA public GRANT SELECT ON TABLES TO ${identifier(backupRole)}`);
            await identity.query(`ALTER DEFAULT PRIVILEGES FOR ROLE ${identifier(role)} IN SCHEMA public GRANT SELECT ON SEQUENCES TO ${identifier(backupRole)}`);
          }
        }
      } finally { await identity.end(); }
    }
    const worker = await admin.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [workerRole]);
    if (worker.rowCount) {
      await admin.query(`GRANT USAGE ON SCHEMA public TO ${identifier(workerRole)}`);
      await admin.query(`GRANT SELECT ON accounts,spaces,devices,tasks,task_reminders TO ${identifier(workerRole)}`);
      await admin.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON cloud_reminder_occurrences,cloud_reminder_subscriptions,cloud_reminder_deliveries,cloud_reminder_receipts TO ${identifier(workerRole)}`);
    }
  } finally {
    await admin.end();
  }
  const child = spawn(process.execPath, ['src/server.js'], { stdio: 'inherit' });
  child.once('exit', (code, signal) => process.exit(code ?? (signal ? 1 : 0)));
}

main().catch((error) => {
  console.error('BossTodo cloud container initialization failed');
  console.error(error?.stack || error);
  process.exitCode = 1;
});
