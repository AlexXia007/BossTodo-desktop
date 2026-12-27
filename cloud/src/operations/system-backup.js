const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { Pool } = require('pg');
const { PROTOCOL_VERSION } = require('@bosstodo/sync-contract');
const { encryptStream, openVerifiedArchive, readKey } = require('./backup-archive');
const { quote, fail } = require('./backup-inventory');

function connection(url, allowPrivateNetwork) {
  const value = new URL(url);
  if (!['postgres:', 'postgresql:'].includes(value.protocol)) throw fail('BACKUP_CONNECTION_INVALID');
  const local = ['localhost', '127.0.0.1', '[::1]'].includes(value.hostname);
  const internal = allowPrivateNetwork && value.hostname === 'postgres';
  if (!local && !internal && value.searchParams.get('sslmode') !== 'verify-full') throw fail('BACKUP_TLS_REQUIRED');
  return {
    host: value.hostname, port: Number(value.port || 5432), database: decodeURIComponent(value.pathname.slice(1)),
    user: decodeURIComponent(value.username), password: decodeURIComponent(value.password),
    ssl: !local && !internal ? { rejectUnauthorized: true } : false,
  };
}

function pgTool(binDir, name, args, config) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    !/^PG/i.test(key) && !/PASSWORD|TOKEN|SECRET|DATABASE_URL|KEY_FILE/i.test(key)));
  Object.assign(env, { PGHOST: config.host, PGPORT: String(config.port), PGDATABASE: config.database,
    PGUSER: config.user, PGPASSWORD: config.password, PGSSLMODE: config.ssl ? 'verify-full' : 'disable',
    PGCLIENTENCODING: 'UTF8', PGCONNECT_TIMEOUT: '10' });
  const processHandle = spawn(path.join(binDir, `${name}${process.platform === 'win32' ? '.exe' : ''}`), args,
    { env, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
  processHandle.stderr.resume();
  const done = new Promise((resolve, reject) => {
    processHandle.once('error', () => reject(fail('BACKUP_TOOL_UNAVAILABLE')));
    processHandle.once('close', code => code === 0 ? resolve() : reject(fail('BACKUP_TOOL_FAILED')));
  });
  done.catch(() => {});
  const timeout = setTimeout(() => processHandle.kill(), 30 * 60_000);
  done.finally(() => clearTimeout(timeout)).catch(() => {});
  return { child: processHandle, done };
}

async function inventory(db, schemas) {
  await db.query("SET LOCAL timezone='UTC'; SET LOCAL datestyle='ISO,YMD'; SET LOCAL row_security=off");
  const unsupported = await db.query(`SELECT EXISTS(SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=ANY($1) AND (c.relkind NOT IN ('r','i','S') OR c.relispartition))
    OR EXISTS(SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname=ANY($1))
    OR EXISTS(SELECT 1 FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname=ANY($1) AND NOT t.tgisinternal) AS unsupported`, [schemas]);
  if (unsupported.rows[0].unsupported) throw fail('BACKUP_SCHEMA_UNSUPPORTED');
  const tables = (await db.query(`SELECT n.nspname AS schema,c.relname AS name,c.relrowsecurity,c.relforcerowsecurity
    FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname=ANY($1) AND c.relkind='r'
    ORDER BY n.nspname,c.relname`, [schemas])).rows;
  if (!tables.length || tables.length > 500) throw fail('BACKUP_SCHEMA_UNSUPPORTED');
  // Logical backups recreate live columns without the physical gaps left by dropped columns.
  const columns = (await db.query(`SELECT n.nspname,c.relname,
    (row_number() OVER (PARTITION BY a.attrelid ORDER BY a.attnum))::integer AS attnum,
    a.attname,format_type(a.atttypid,a.atttypmod) AS type,
    a.attnotnull,a.attidentity,a.attgenerated,pg_get_expr(d.adbin,d.adrelid) AS default_value
    FROM pg_attribute a JOIN pg_class c ON c.oid=a.attrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    LEFT JOIN pg_attrdef d ON d.adrelid=c.oid AND d.adnum=a.attnum
    WHERE n.nspname=ANY($1) AND c.relkind='r' AND a.attnum>0 AND NOT a.attisdropped
    ORDER BY n.nspname,c.relname,a.attnum`, [schemas])).rows;
  const constraints = (await db.query(`SELECT n.nspname,c.relname,k.conname,pg_get_constraintdef(k.oid) AS definition
    FROM pg_constraint k JOIN pg_class c ON c.oid=k.conrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=ANY($1) ORDER BY n.nspname,c.relname,k.conname`, [schemas])).rows;
  const indexes = (await db.query('SELECT schemaname,tablename,indexname,indexdef FROM pg_indexes WHERE schemaname=ANY($1) ORDER BY schemaname,tablename,indexname', [schemas])).rows;
  const policies = (await db.query('SELECT schemaname,tablename,policyname,permissive,roles,cmd,qual,with_check FROM pg_policies WHERE schemaname=ANY($1) ORDER BY schemaname,tablename,policyname', [schemas])).rows;
  const sequences = (await db.query(`SELECT n.nspname,c.relname,s.seqtypid::regtype::text AS type,s.seqstart,s.seqincrement,s.seqmax,s.seqmin,s.seqcache,s.seqcycle
    FROM pg_sequence s JOIN pg_class c ON c.oid=s.seqrelid JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname=ANY($1) ORDER BY n.nspname,c.relname`, [schemas])).rows;
  const result = {};
  for (const table of tables) {
    const digest = crypto.createHash('sha256');
    let count = 0;
    await db.query(`DECLARE system_backup_rows NO SCROLL CURSOR FOR SELECT to_jsonb(t)::text AS value
      FROM ${quote(table.schema)}.${quote(table.name)} t ORDER BY to_jsonb(t)::text COLLATE "C"`);
    try {
      while (true) {
        const rows = await db.query('FETCH FORWARD 256 FROM system_backup_rows');
        for (const row of rows.rows) { digest.update(row.value, 'utf8').update('\n'); count++; }
        if (rows.rowCount < 256) break;
      }
    } finally { await db.query('CLOSE system_backup_rows'); }
    result[`${table.schema}.${table.name}`] = { count, sha256: digest.digest('hex') };
  }
  return { schemaSha256: crypto.createHash('sha256').update(JSON.stringify({ tables, columns, constraints, indexes, policies, sequences })).digest('hex'), tables: result };
}

class SystemBackup {
  constructor({ directory, keyFile, keyId = 'system-backup-v1', backupSetId, binDir,
    businessUrl, identityUrl, restoreUrl, allowPrivateNetwork = false }) {
    Object.assign(this, { directory: path.resolve(directory), keyFile, keyId, backupSetId, binDir });
    this.components = [
      { name: 'business', schemas: ['public', 'admin'], config: connection(businessUrl, allowPrivateNetwork) },
      { name: 'identity', schemas: ['public'], config: connection(identityUrl, allowPrivateNetwork) },
    ];
    this.restoreConfig = connection(restoreUrl, allowPrivateNetwork);
  }

  async create(id) {
    const key = await readKey(this.keyFile);
    const staging = path.join(this.directory, `.${id}.partial`);
    const destination = path.join(this.directory, id);
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    await fs.mkdir(staging, { mode: 0o700 });
    const parts = [];
    try {
      for (const component of this.components) {
        const pool = new Pool({ ...component.config, max: 2 });
        const db = await pool.connect();
        let tool, encrypted;
        try {
          await db.query("BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY; SET LOCAL statement_timeout='30min'");
          const snapshot = (await db.query("SELECT pg_export_snapshot() AS id,current_setting('server_version_num') AS version")).rows[0];
          const manifest = { scope: 'system-database-v1', component: component.name, keyId: this.keyId,
            backupSetId: this.backupSetId, createdAt: new Date().toISOString(), protocolVersion: PROTOCOL_VERSION,
            serverMajor: Math.floor(Number(snapshot.version) / 10000), schemas: component.schemas,
            inventory: await inventory(db, component.schemas) };
          const filename = `${component.name}.bossbak`;
          tool = pgTool(this.binDir, 'pg_dump', ['--format=custom', '--no-owner', '--no-acl', '--no-password',
            ...component.schemas.map(schema => `--schema=${schema}`), `--snapshot=${snapshot.id}`], component.config);
          tool.child.stdin.end();
          encrypted = encryptStream(tool.child.stdout, path.join(staging, filename), key, manifest);
          await Promise.all([tool.done, encrypted]);
          await db.query('COMMIT');
          const checked = await openVerifiedArchive(path.join(staging, filename), key, staging, this.keyId);
          await checked.close();
          parts.push({ name: component.name, filename, createdAt: manifest.createdAt,
            sizeBytes: (await fs.stat(path.join(staging, filename))).size });
        } catch (error) {
          tool?.child.kill();
          await tool?.done.catch(() => {});
          await encrypted?.catch(() => {});
          await db.query('ROLLBACK').catch(() => {});
          throw error;
        } finally { db.release(); await pool.end(); }
      }
      const manifest = { id, format: 'bosstodo-system-backup-v1', backupSetId: this.backupSetId,
        keyId: this.keyId, createdAt: new Date().toISOString(), parts };
      const body = JSON.stringify(manifest);
      await fs.writeFile(path.join(staging, 'set.json'), JSON.stringify({ manifest,
        authentication: crypto.createHmac('sha256', key).update(body).digest('hex') }), { flag: 'wx', mode: 0o600 });
      await fs.rename(staging, destination);
      return { includes: ['business', 'identity', 'admin'], sizeBytes: parts.reduce((sum, part) => sum + part.sizeBytes, 0),
        snapshotTimes: parts.map(({ name, createdAt }) => ({ name, createdAt })), verified: true, restored: false };
    } finally { key.fill(0); }
  }

  async open(id) {
    if (!/^[a-f0-9-]{36}$/.test(id)) throw fail('BACKUP_NOT_FOUND');
    const folder = path.join(this.directory, id);
    const folderStat = await fs.lstat(folder);
    if (!folderStat.isDirectory() || folderStat.isSymbolicLink()) throw fail('BACKUP_FILE_INVALID');
    const key = await readKey(this.keyFile);
    try {
      const { manifest, authentication } = JSON.parse(await fs.readFile(path.join(folder, 'set.json'), 'utf8'));
      const expected = crypto.createHmac('sha256', key).update(JSON.stringify(manifest)).digest('hex');
      if (!/^[a-f0-9]{64}$/.test(authentication) || !crypto.timingSafeEqual(Buffer.from(authentication), Buffer.from(expected))
        || manifest.id !== id || manifest.backupSetId !== this.backupSetId || manifest.keyId !== this.keyId
        || manifest.format !== 'bosstodo-system-backup-v1'
        || JSON.stringify(manifest.parts.map(part => part.name)) !== JSON.stringify(['business', 'identity'])
        || manifest.parts.some(part => part.filename !== `${part.name}.bossbak`)) throw fail('BACKUP_AUTHENTICATION_FAILED');
      return { folder, key, manifest };
    } catch (error) { key.fill(0); throw error; }
  }

  async verify(id) {
    const { folder, key, manifest } = await this.open(id);
    try {
      for (const part of manifest.parts) {
        const archive = await openVerifiedArchive(path.join(folder, part.filename), key, folder, this.keyId);
        try {
          if (archive.manifest.scope !== 'system-database-v1' || archive.manifest.component !== part.name
            || archive.manifest.backupSetId !== this.backupSetId) throw fail('BACKUP_SET_MISMATCH');
        } finally { await archive.close(); }
      }
      return { verified: true, includes: ['business', 'identity', 'admin'] };
    } finally { key.fill(0); }
  }

  async restoreTest(id) {
    // Verify both components before creating any target database.
    await this.verify(id);
    const { folder, key, manifest } = await this.open(id);
    const control = new Pool({ ...this.restoreConfig, max: 1 });
    const created = [];
    const checked = [];
    try {
      const role = (await control.query('SELECT current_user AS name')).rows[0].name;
      for (const part of manifest.parts) {
        const target = `bosstodo_restore_${crypto.randomBytes(12).toString('hex')}`;
        await control.query(`CREATE DATABASE ${quote(target)} TEMPLATE template0`);
        created.push(target);
        await control.query(`REVOKE CONNECT ON DATABASE ${quote(target)} FROM PUBLIC`);
        const config = { ...this.restoreConfig, database: target };
        const archive = await openVerifiedArchive(path.join(folder, part.filename), key, folder, this.keyId);
        let processHandle, listFile;
        try {
          const serverMajor = Math.floor(Number((await control.query("SHOW server_version_num")).rows[0].server_version_num) / 10000);
          if (serverMajor !== archive.manifest.serverMajor) throw fail('RESTORE_SERVER_VERSION_MISMATCH');
          const list = pgTool(this.binDir, 'pg_restore', ['--list'], config);
          let toc = '';
          const readList = (async () => {
            for await (const chunk of list.child.stdout) {
              toc += chunk.toString('utf8');
              if (toc.length > 4 * 1024 * 1024) throw fail('BACKUP_TOC_TOO_LARGE');
            }
          })();
          const input = archive.decryptTo(list.child.stdin).catch(error => {
            if (!['EPIPE', 'ERR_STREAM_PREMATURE_CLOSE'].includes(error.code)) throw error;
          });
          await Promise.all([list.done, readList, input]);
          listFile = path.join(folder, `restore-${crypto.randomUUID()}.list`);
          await fs.writeFile(listFile, toc.split(/\r?\n/).filter(line => !/^\d+;\s+\d+\s+\d+\s+SCHEMA - public(?:\s|$)/.test(line)).join('\n'), { flag: 'wx', mode: 0o600 });
          processHandle = pgTool(this.binDir, 'pg_restore', ['--no-owner', '--no-acl', '--exit-on-error', '--single-transaction',
            '--no-password', `--dbname=${target}`, `--use-list=${listFile}`], config);
          processHandle.child.stdout.resume();
          await Promise.all([archive.decryptTo(processHandle.child.stdin), processHandle.done]);
          const pool = new Pool({ ...config, max: 1 });
          const db = await pool.connect();
          try {
            await db.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
            const restored = await inventory(db, archive.manifest.schemas);
            if (JSON.stringify(restored) !== JSON.stringify(archive.manifest.inventory)) {
              const expected = archive.manifest.inventory;
              const tableNames = [...new Set([...Object.keys(expected.tables), ...Object.keys(restored.tables)])].sort();
              throw Object.assign(fail('RESTORE_VERIFICATION_FAILED'), { verification: {
                component: part.name,
                schemaMatches: restored.schemaSha256 === expected.schemaSha256,
                changedTables: tableNames.filter(name => JSON.stringify(expected.tables[name]) !== JSON.stringify(restored.tables[name])),
              } });
            }
            await db.query('COMMIT');
            checked.push({ component: part.name, tables: Object.keys(restored.tables).length, structureAndDataMatch: true });
          } finally { db.release(); await pool.end(); }
        } finally {
          processHandle?.child.kill();
          await processHandle?.done.catch(() => {});
          if (listFile) await fs.unlink(listFile);
          await archive.close();
        }
      }
      return { verified: true, restored: true, isolated: true, components: checked, productionDataTouched: false,
        requiresCutoverReview: true, operator: role };
    } finally {
      try {
        for (const target of created) {
          if (!/^bosstodo_restore_[a-f0-9]{24}$/.test(target)) throw fail('RESTORE_TARGET_MISMATCH');
          await control.query(`DROP DATABASE ${quote(target)}`);
        }
      } finally { await control.end(); key.fill(0); }
    }
  }
}

module.exports = { SystemBackup, inventory };
