const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Pool } = require('pg');
const { PROTOCOL_VERSION } = require('@bosstodo/sync-contract');
const { inventory, TABLES, quote, fail } = require('./backup-inventory');
const { encryptStream, openVerifiedArchive } = require('./backup-archive');
const CloudSyncService = require('../sync-service');

function pgEnvironment(config) {
  const { host, port, database, user, password, sslmode, sslrootcert } = config;
  if ([host, database, user].some((value) => typeof value !== 'string' || !value || /[\0\r\n]/.test(value))
    || !/^[a-zA-Z_][a-zA-Z0-9_$-]{0,62}$/.test(database)
    || (sslmode !== undefined && !['verify-full', 'disable'].includes(sslmode))
    || !Number.isInteger(port) || port < 1 || port > 65535) throw fail('BACKUP_CONNECTION_INVALID');
  const local = ['127.0.0.1', '::1', 'localhost'].includes(host);
  if (!local && sslmode !== 'verify-full') throw fail('BACKUP_TLS_REQUIRED');
  // Never inherit libpq service, options or password files from the user's shell.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^PG/i.test(key)
    && !/PASSWORD|TOKEN|SECRET|DATABASE_URL|KEY_FILE/i.test(key)));
  return { ...env, PGHOST: host, PGPORT: String(port), PGDATABASE: database, PGUSER: user,
    ...(password ? { PGPASSWORD: password } : {}),
    PGSSLMODE: sslmode || 'disable', ...(sslrootcert ? { PGSSLROOTCERT: sslrootcert } : {}),
    PGCONNECT_TIMEOUT: '10', PGAPPNAME: 'bosstodo-backup-operator', PGCLIENTENCODING: 'UTF8' };
}

async function dbPool(config) {
  pgEnvironment(config);
  const ssl = config.sslmode === 'verify-full' ? {
    rejectUnauthorized: true, ...(config.sslrootcert ? { ca: await fs.readFile(config.sslrootcert, 'utf8') } : {})
  } : false;
  const pool = new Pool({ host: config.host, port: config.port, database: config.database,
    user: config.user, password: config.password, ssl, max: 2, connectionTimeoutMillis: 10000,
    application_name: 'bosstodo-backup-operator' });
  // Network loss between queries must fail the operation, never become an
  // unhandled EventEmitter error that can bypass cleanup and audit reporting.
  pool.on('error', () => { pool.backupConnectionFailed = true; });
  pool.on('connect', (client) => client.on('error', () => { pool.backupConnectionFailed = true; }));
  return pool;
}

function tool(binDir, name, args, config) {
  const executable = path.join(binDir, process.platform === 'win32' ? `${name}.exe` : name);
  const child = spawn(executable, args, {
    env: pgEnvironment(config), windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']
  });
  // PostgreSQL diagnostics may contain row contents or connection details.
  let diagnostics = '';
  child.stderr.on('data', (chunk) => {
    if (diagnostics.length < 16384) diagnostics += chunk.toString('utf8').slice(0, 16384 - diagnostics.length);
  });
  const failure = () => {
    const patterns = [
      ['SCHEMA_EXISTS', /schema "public" already exists/i],
      ['ARCHIVE_VERSION', /unsupported version .*file header/i],
      ['SERVER_SETTING', /unrecognized configuration parameter/i],
      ['PERMISSION', /permission denied|must be owner|must be member/i],
      ['CONNECTION', /connection .*failed|could not connect|password authentication failed/i],
      ['ARCHIVE_INPUT', /could not read from input file|input file does not appear|unexpected end of file/i]
    ];
    const category = patterns.find(([, pattern]) => pattern.test(diagnostics))?.[0] || 'FAILED';
    return fail(`BACKUP_TOOL_${category}`);
  };
  const done = new Promise((resolve, reject) => {
    child.once('error', () => reject(fail('BACKUP_TOOL_UNAVAILABLE')));
    child.once('close', (code) => code === 0 ? resolve() : reject(failure()));
  });
  done.catch(() => {});
  const timer = setTimeout(() => child.kill(), 30 * 60_000);
  done.finally(() => clearTimeout(timer)).catch(() => {});
  return { child, done };
}

async function restoreList(archive, binDir, connection, workDir) {
  const listing = tool(binDir, 'pg_restore', ['--list'], connection);
  let output = '';
  const input = archive.decryptTo(listing.child.stdin).catch((error) => {
    // --list only needs the archive header/TOC and may close stdin early.
    // The complete encrypted file has already been authenticated.
    if (!['EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(error.code)) throw error;
  });
  try {
    await Promise.all([input, listing.done, (async () => {
      for await (const chunk of listing.child.stdout) {
        output += chunk.toString('utf8');
        if (Buffer.byteLength(output, 'utf8') > 1024 * 1024) throw fail('BACKUP_TOC_TOO_LARGE');
      }
    })()]);
    const lines = output.split(/\r?\n/);
    const schema = lines.filter((line) => /^\d+;\s+\d+\s+\d+\s+SCHEMA - public(?:\s|$)/.test(line));
    if (schema.length > 1 || !lines.some((line) => /\sTABLE public accounts\s/.test(line))) {
      throw fail('BACKUP_TOC_INVALID');
    }
    // Fresh PostgreSQL databases already contain public. Omit only its CREATE
    // entry; never use --clean or drop a schema to make recovery succeed.
    const selected = lines.filter((line) => !schema.includes(line)).join('\n');
    const filename = path.join(workDir, `restore-${crypto.randomUUID()}.list`);
    await fs.writeFile(filename, selected, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    return filename;
  } catch (error) {
    listing.child.kill();
    await listing.done.catch(() => {});
    await input.catch(() => {});
    throw error;
  }
}

async function assertEmptyTarget(db, expectedDatabase) {
  const identity = await db.query('SELECT current_database() AS name');
  if (identity.rows[0].name !== expectedDatabase) throw fail('RESTORE_TARGET_MISMATCH');
  const objects = await db.query(`SELECT
    (SELECT count(*) FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_toast%'
      AND n.nspname NOT LIKE 'pg_temp%') +
    (SELECT count(*) FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_%') +
    (SELECT count(*) FROM pg_type t JOIN pg_namespace n ON n.oid = t.typnamespace
      WHERE n.nspname NOT IN ('pg_catalog', 'information_schema') AND n.nspname NOT LIKE 'pg_%')
    AS count`);
  if (Number(objects.rows[0].count)) throw fail('RESTORE_TARGET_NOT_EMPTY');
  // pg_restore --no-acl skips source grants, but target-side default grants
  // still apply to newly created tables. Refuse them before restoring so a
  // failed verification cannot leave data readable through inherited ACLs.
  const defaults = await db.query(`SELECT 1 FROM pg_default_acl
    WHERE defaclrole = (SELECT oid FROM pg_roles WHERE rolname = current_user)
      AND defaclnamespace IN (0, (SELECT oid FROM pg_namespace WHERE nspname = 'public'))`);
  if (defaults.rowCount) throw fail('RESTORE_TARGET_DEFAULT_PRIVILEGES');
  const sessions = await db.query(`SELECT 1 FROM pg_stat_activity WHERE datname = current_database()
    AND pid <> pg_backend_pid() AND backend_type = 'client backend'`);
  if (sessions.rowCount) throw fail('RESTORE_TARGET_IN_USE');
}

async function createBackup({ connection, binDir, outputDir, workDir, key, keyId, backupSetId }) {
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(backupSetId || '')) throw fail('BACKUP_SET_ID_INVALID');
  const pool = await dbPool(connection);
  let db, process, encrypted;
  const id = crypto.randomUUID();
  const filename = path.join(outputDir, `bosstodo-${id}.bossbak`);
  const partial = path.join(outputDir, `.${id}.partial`);
  try {
    await fs.mkdir(outputDir, { recursive: true, mode: 0o700 });
    await fs.mkdir(workDir, { recursive: true, mode: 0o700 });
    db = await pool.connect();
    await db.query("SET statement_timeout = '30min'");
    await db.query("SET lock_timeout = '10s'");
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const snapshot = await db.query('SELECT pg_export_snapshot() AS snapshot, current_setting(\'server_version_num\') AS version');
    const manifest = { createdAt: new Date().toISOString(), keyId, backupSetId, protocolVersion: PROTOCOL_VERSION,
      serverMajor: Math.floor(Number(snapshot.rows[0].version) / 10000), inventory: await inventory(db) };
    process = tool(binDir, 'pg_dump', [
      '--format=custom', '--no-owner', '--no-acl', '--schema=public', '--no-password',
      '--strict-names', '--lock-wait-timeout=10000', `--snapshot=${snapshot.rows[0].snapshot}`
    ], connection);
    process.child.stdin.end();
    encrypted = encryptStream(process.child.stdout, partial, key, manifest);
    await Promise.all([process.done, encrypted]);
    await db.query('COMMIT');
    const verified = await openVerifiedArchive(partial, key, workDir, keyId);
    await verified.close();
    if (pool.backupConnectionFailed) throw fail('BACKUP_CONNECTION_LOST');
    // link is atomic and fails if the target exists; never overwrite a backup.
    await fs.link(partial, filename);
    await fs.unlink(partial);
    return { filename, manifest, bytes: (await fs.stat(filename)).size };
  } catch (error) {
    process?.child.kill();
    process?.child.stdout.destroy();
    await process?.done.catch(() => {});
    await encrypted?.catch(() => {});
    await db?.query('ROLLBACK').catch(() => {});
    await fs.unlink(partial).catch((err) => { if (err.code !== 'ENOENT') throw err; });
    throw error;
  } finally { db?.release(); await pool.end(); }
}

async function restoreBackup({ connection, binDir, filename, workDir, key, keyId, backupSetId, expectedDatabase, appRole }) {
  if (!expectedDatabase || expectedDatabase !== connection.database
    || !/^[a-zA-Z0-9_-]{8,100}$/.test(backupSetId || '')
    || !/^[a-z_][a-z0-9_]{0,62}$/.test(appRole || '') || appRole === connection.user) throw fail('RESTORE_CONFIRMATION_REQUIRED');
  await fs.mkdir(workDir, { recursive: true, mode: 0o700 });
  const archive = await openVerifiedArchive(filename, key, workDir, keyId);
  let pool, db, process, listFile, decrypted;
  try {
    if (archive.manifest.backupSetId !== backupSetId) throw fail('BACKUP_SET_MISMATCH');
    if (archive.manifest.protocolVersion !== PROTOCOL_VERSION) throw fail('BACKUP_PROTOCOL_UNSUPPORTED');
    pool = await dbPool(connection);
    db = await pool.connect();
    await db.query("SET statement_timeout = '30min'");
    await db.query("SET lock_timeout = '10s'");
    const version = (await db.query("SHOW server_version_num")).rows[0].server_version_num;
    if (Math.floor(Number(version) / 10000) !== archive.manifest.serverMajor) throw fail('RESTORE_SERVER_VERSION_MISMATCH');
    const locked = await db.query('SELECT pg_try_advisory_lock(1886022761, 1) AS locked');
    if (!locked.rows[0].locked) throw fail('RESTORE_ALREADY_RUNNING');
    await assertEmptyTarget(db, expectedDatabase);
    const role = await db.query('SELECT rolsuper, rolbypassrls, rolcreaterole, rolcreatedb FROM pg_roles WHERE rolname = $1', [appRole]);
    if (!role.rowCount || Object.values(role.rows[0]).some(Boolean)) throw fail('RESTORE_APP_ROLE_UNSAFE');
    const unsafeMembership = await db.query(`SELECT 1 FROM pg_roles r
      WHERE pg_has_role($1, r.oid, 'MEMBER')
      AND (r.rolsuper OR r.rolbypassrls OR r.rolcreaterole OR r.rolcreatedb OR r.rolname = current_user)`, [appRole]);
    if (unsafeMembership.rowCount) throw fail('RESTORE_APP_ROLE_UNSAFE');
    listFile = await restoreList(archive, binDir, connection, workDir);
    process = tool(binDir, 'pg_restore', [
      '--dbname', expectedDatabase, '--no-owner', '--no-acl', '--no-password',
      '--single-transaction', '--exit-on-error', '--use-list', listFile
    ], connection);
    process.child.stdout.resume();
    decrypted = archive.decryptTo(process.child.stdin);
    await Promise.all([process.done, decrypted]);
    await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const restored = await inventory(db);
    await db.query('COMMIT');
    if (JSON.stringify(restored) !== JSON.stringify(archive.manifest.inventory)) throw fail('RESTORE_VERIFICATION_FAILED');
    await db.query('BEGIN');
    await db.query('REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC');
    await db.query(`GRANT USAGE ON SCHEMA public TO ${quote(appRole)}`);
    for (const table of TABLES) await db.query(`GRANT SELECT, INSERT, UPDATE, DELETE ON public.${quote(table)} TO ${quote(appRole)}`);
    await db.query(`SET LOCAL ROLE ${quote(appRole)}`);
    await new CloudSyncService(db).assertSafeRole();
    const visible = await db.query('SELECT count(*)::int AS count FROM accounts');
    if (visible.rows[0].count !== 0) throw fail('RESTORE_ISOLATION_FAILED');
    await db.query('COMMIT');
    if (pool.backupConnectionFailed) throw fail('BACKUP_CONNECTION_LOST');
    return { verified: true, createdAt: archive.manifest.createdAt,
      inventory: restored, requiresCutoverReview: true };
  } catch (error) {
    process?.child.kill();
    process?.child.stdin.destroy();
    await process?.done.catch(() => {});
    await decrypted?.catch(() => {});
    await db?.query('ROLLBACK').catch(() => {});
    throw error;
  } finally {
    if (db) { await db.query('SELECT pg_advisory_unlock(1886022761, 1)').catch(() => {}); db.release(); }
    await pool?.end();
    if (listFile) await fs.unlink(listFile);
    await archive.close();
  }
}

module.exports = { createBackup, restoreBackup, dbPool };
