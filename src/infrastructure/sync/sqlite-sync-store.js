const crypto = require('node:crypto');
const SqliteDownloadStore = require('./sqlite-download-store');
const SqliteRecoveryStore = require('./sqlite-recovery-store');
const captureOrdering = require('./sqlite-ordering-capture');
const projectionInsert = require('./sqlite-projection-insert');
const { EMPTY_CHECKPOINT, validateCheckpoint } = require('./history-checkpoint');
const {
  PROTOCOL_VERSION, TABLES, requireSync, entityKey, validateRow,
  validateOperation, changedFields, validateGraph, validateReminderPolicy
} = require('../../shared/sync-contract');

const q = (identifier) => `"${identifier}"`;
const now = () => new Date().toISOString();

class SqliteSyncStore {
  constructor(repository) {
    this.repository = repository;
    this.ready = false;
    this.downloads = new SqliteDownloadStore(this);
    this.recovery = new SqliteRecoveryStore(this);
  }

  get db() { return this.repository.db; }

  async initialize() {
    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS sync_control (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        enabled INTEGER NOT NULL DEFAULT 0,
        capture INTEGER NOT NULL DEFAULT 1,
        batch_id TEXT
      );
      INSERT OR IGNORE INTO sync_control (id) VALUES (1);
      CREATE TABLE IF NOT EXISTS sync_binding (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        server_url TEXT NOT NULL, account_id TEXT NOT NULL, issuer TEXT NOT NULL, subject TEXT NOT NULL,
        space_id TEXT NOT NULL, device_id TEXT NOT NULL,
        cursor INTEGER NOT NULL DEFAULT 0, restore_generation INTEGER NOT NULL DEFAULT 0,
        recovery_required INTEGER NOT NULL DEFAULT 0,
        history_revision INTEGER, history_hash TEXT,
        recovery_target_generation INTEGER,
        last_synced_at TEXT,
        consent_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sync_change_log (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, batch_id TEXT NOT NULL,
        table_name TEXT NOT NULL, entity_key TEXT NOT NULL,
        before_json TEXT, after_json TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_sync_change_batch ON sync_change_log(batch_id, sequence);
      CREATE TABLE IF NOT EXISTS sync_outbox (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT,
        operation_id TEXT NOT NULL UNIQUE, payload TEXT NOT NULL, request_payload TEXT,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sync_shadow (
        table_name TEXT NOT NULL, entity_key TEXT NOT NULL,
        version INTEGER NOT NULL, value_json TEXT,
        field_versions TEXT NOT NULL DEFAULT '{}', own_field_versions TEXT NOT NULL DEFAULT '{}',
        PRIMARY KEY (table_name, entity_key)
      );
      CREATE TABLE IF NOT EXISTS sync_entity_map (
        table_name TEXT NOT NULL,
        entity_key TEXT NOT NULL,
        account_id TEXT NOT NULL,
        local_table_name TEXT NOT NULL,
        local_entity_key TEXT NOT NULL,
        cloud_table_name TEXT NOT NULL,
        cloud_entity_key TEXT NOT NULL,
        first_seen_revision INTEGER NOT NULL,
        last_seen_revision INTEGER NOT NULL,
        value_hash TEXT NOT NULL DEFAULT '',
        is_deleted INTEGER NOT NULL DEFAULT 0 CHECK (is_deleted IN (0, 1)),
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        PRIMARY KEY (table_name, entity_key)
      );
      CREATE INDEX IF NOT EXISTS idx_sync_entity_map_local
        ON sync_entity_map(local_table_name, local_entity_key);
      CREATE TABLE IF NOT EXISTS sync_local_conflicts (
        operation_id TEXT PRIMARY KEY,
        details TEXT NOT NULL,
        recorded_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sync_resolutions (
        operation_id TEXT PRIMARY KEY,
        request_json TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sync_reminder_policy (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        policy_json TEXT, checked_at TEXT,
        blocked INTEGER NOT NULL DEFAULT 0
      );
      INSERT OR IGNORE INTO sync_reminder_policy (id) VALUES (1);
    `);
    for (const [name, schema] of Object.entries(TABLES)) {
      const json = (prefix) => `json_object(${schema.columns.map((column) => `'${column}', ${prefix}.${q(column)}`).join(', ')})`;
      const key = (prefix) => `json_array(${schema.keys.map((column) => `${prefix}.${q(column)}`).join(', ')})`;
      for (const action of ['INSERT', 'UPDATE', 'DELETE']) {
        const prefix = action === 'DELETE' ? 'OLD' : 'NEW';
        const relevant = name === 'task_events' ? ` AND ${prefix}.event_type <> 'reminder_fired'` : '';
        await this.db.exec(`
          CREATE TRIGGER IF NOT EXISTS sync_guard_${name}_${action}
          BEFORE ${action} ON ${q(name)}
          WHEN (SELECT enabled = 1 AND capture = 1 AND batch_id IS NULL FROM sync_control WHERE id = 1)${relevant}
          BEGIN SELECT RAISE(ABORT, 'SYNC_TRANSACTION_REQUIRED'); END;
          CREATE TRIGGER IF NOT EXISTS sync_capture_${name}_${action}
          AFTER ${action} ON ${q(name)}
          WHEN (SELECT enabled = 1 AND capture = 1 FROM sync_control WHERE id = 1)${relevant}
          BEGIN
            INSERT INTO sync_change_log (batch_id, table_name, entity_key, before_json, after_json)
            SELECT batch_id, '${name}', ${key(prefix)},
              ${action === 'INSERT' ? 'NULL' : json('OLD')},
              ${action === 'DELETE' ? 'NULL' : json('NEW')}
            FROM sync_control WHERE id = 1;
          END;
        `);
      }
    }
    await this.downloads.initialize();
    await this.recovery.initialize();
    this.ready = true;
  }

  async begin(batchId, source) {
    if (!this.ready) return;
    await this.db.run('UPDATE sync_control SET batch_id = ?, capture = ? WHERE id = 1', batchId, source === 'remote' ? 0 : 1);
  }

  async finish(batchId) {
    if (!this.ready) return;
    const entries = await this.db.all('SELECT * FROM sync_change_log WHERE batch_id = ? ORDER BY sequence', batchId);
    const grouped = new Map();
    for (const entry of entries) {
      const key = `${entry.table_name}:${entry.entity_key}`;
      const previous = grouped.get(key);
      grouped.set(key, {
        table: entry.table_name, key: entry.entity_key,
        before: previous ? previous.before : JSON.parse(entry.before_json),
        after: JSON.parse(entry.after_json)
      });
    }
    const ordering = await captureOrdering(this.db, grouped);
    const changes = [];
    for (const change of ordering.changes) {
      const shadow = await this.db.get(
        'SELECT version FROM sync_shadow WHERE table_name = ? AND entity_key = ?', change.table, change.key);
      changes.push({ ...change, baseVersion: shadow?.version || 0 });
    }
    if (changes.length) await this.enqueue({
      protocolVersion: PROTOCOL_VERSION, operationId: batchId, changes,
      ...(ordering.groups.length ? { orderingGroups: ordering.groups } : {})
    });
    await this.db.run('DELETE FROM sync_change_log WHERE batch_id = ?', batchId);
    await this.db.run('UPDATE sync_control SET batch_id = NULL, capture = 1 WHERE id = 1');
  }

  async enqueue(operation) {
    validateOperation(operation);
    await this.db.run('INSERT INTO sync_outbox (operation_id, payload, created_at) VALUES (?, ?, ?)',
      operation.operationId, JSON.stringify(operation), now());
  }

  async records() {
    const records = [];
    for (const [name, schema] of Object.entries(TABLES)) {
      const filter = name === 'task_events' ? " WHERE event_type <> 'reminder_fired'" : '';
      const rows = await this.db.all(`SELECT ${schema.columns.map(q).join(', ')} FROM ${q(name)}${filter}`);
      records.push(...rows.map((value) => ({ table: name, key: entityKey(name, value), value })));
    }
    return records;
  }

  async binding() {
    return this.db.get('SELECT * FROM sync_binding WHERE id = 1');
  }

  async saveLastSyncedAt(value) {
    requireSync(typeof value === 'string' && value.length > 0, 'INVALID_SYNC_TIME', '同步时间无效');
    requireSync(await this.binding(), 'LOCAL_ONLY', '当前资料库未连接云端');
    await this.repository.transaction(() =>
      this.db.run('UPDATE sync_binding SET last_synced_at = ? WHERE id = 1', value), { source: 'remote' });
    return value;
  }

  async historyCheckpoint() {
    const binding = await this.binding();
    requireSync(binding, 'LOCAL_ONLY', '当前资料库未连接云端');
    let proof;
    if (binding.history_revision !== null && binding.history_revision !== undefined) {
      proof = validateCheckpoint({ revision: binding.history_revision, hash: binding.history_hash });
    } else {
      const shadow = await this.db.get('SELECT count(*) AS count FROM sync_shadow');
      requireSync(binding.cursor === 0 && shadow.count === 0, 'HISTORY_PROOF_REQUIRED',
        '此资料库缺少原同步历史凭据，请核对升级方案；不要删除本地资料');
      proof = { ...EMPTY_CHECKPOINT };
    }
    const staged = await this.downloads.state();
    requireSync(!staged || staged.cursor === staged.baseCursor || staged.checkpoint,
      'HISTORY_PROOF_REQUIRED', '旧下载暂存缺少历史凭据，请先核对升级方案，本地资料已保留');
    if (staged?.checkpoint?.revision === proof.revision) {
      requireSync(staged.checkpoint.hash === proof.hash, 'SYNC_HISTORY_CHANGED',
        '下载暂存与本机确认的历史不一致，本地资料已保留');
    }
    if (staged?.checkpoint && staged.checkpoint.revision > proof.revision) proof = staged.checkpoint;
    return proof;
  }

  async saveHistoryCheckpoint(input) {
    const proof = validateCheckpoint(input);
    const binding = await this.binding();
    requireSync(binding, 'LOCAL_ONLY', '当前资料库未连接云端');
    if (binding.history_revision === proof.revision) {
      requireSync(binding.history_hash === proof.hash, 'SYNC_HISTORY_CHANGED', '同一版本的云端历史不一致，本地资料已保留');
    }
    if (binding.history_revision == null || binding.history_revision < proof.revision) {
      await this.db.run('UPDATE sync_binding SET history_revision = ?, history_hash = ? WHERE id = 1',
        proof.revision, proof.hash);
    }
  }

  async saveRestoreGeneration(input) {
    requireSync(Number.isSafeInteger(input) && input >= 0, 'INVALID_RESTORE_GENERATION',
      '云端恢复世代信息无效，本地资料已保留');
    const binding = await this.binding();
    requireSync(binding, 'LOCAL_ONLY', '当前资料库未连接云端');
    requireSync(!binding.recovery_required, 'RECOVERY_REQUIRED',
      '本机尚未接入云端恢复结果，请先完成恢复核对');
    const current = Number(binding.restore_generation || 0);
    requireSync(input >= current, 'RECOVERY_GENERATION_CHANGED',
      '云端恢复世代已变化，请重新核对本机资料');
    if (input > current) {
      await this.db.run('UPDATE sync_binding SET restore_generation = ? WHERE id = 1', input);
    }
  }

  async markRecoveryRequired(input) {
    requireSync(Number.isSafeInteger(input) && input >= 0, 'INVALID_RESTORE_GENERATION',
      '云端恢复世代信息无效，本地资料已保留');
    const binding = await this.binding();
    requireSync(binding, 'LOCAL_ONLY', '当前资料库未连接云端');
    const current = Number(binding.restore_generation || 0);
    requireSync(input >= current, 'RECOVERY_GENERATION_CHANGED',
      '云端恢复世代已回退，请重新核对本机资料');
    await this.db.run(
      `UPDATE sync_binding
       SET recovery_required = 1,
           recovery_target_generation = MAX(COALESCE(recovery_target_generation, 0), ?)
       WHERE id = 1`, input);
    return this.binding();
  }

  async completeRecoveryGeneration(input) {
    requireSync(Number.isSafeInteger(input) && input >= 0, 'INVALID_RESTORE_GENERATION',
      '云端恢复世代信息无效，本地资料已保留');
    return this.repository.transaction(async () => {
      const binding = await this.binding();
      requireSync(binding?.recovery_required, 'RECOVERY_NOT_REQUIRED',
        '当前没有等待接入的云端恢复结果');
      requireSync(Number(binding.recovery_target_generation) === input,
        'RECOVERY_GENERATION_CHANGED', '云端恢复世代已变化，请重新核对本机资料');
      await this.db.run(
        `UPDATE sync_binding
         SET restore_generation = ?, recovery_required = 0, recovery_target_generation = NULL
         WHERE id = 1`, input);
      return this.binding();
    }, { source: 'remote' });
  }

  async reminderPolicy() {
    const row = await this.db.get('SELECT * FROM sync_reminder_policy WHERE id = 1');
    try {
      return { policy: row?.policy_json ? validateReminderPolicy(JSON.parse(row.policy_json)) : null,
        checkedAt: row?.checked_at || null, blocked: Boolean(row?.blocked) };
    } catch {
      return { policy: null, checkedAt: row?.checked_at || null, blocked: true, invalid: true };
    }
  }

  async saveReminderPolicy(policy) {
    validateReminderPolicy(policy);
    return this.repository.transaction(async () => {
      requireSync(await this.binding(), 'LOCAL_ONLY', '请先登录账号，再设置提醒设备');
      const previous = await this.reminderPolicy();
      if (previous.policy?.version > policy.version) return false;
      requireSync(previous.policy?.version !== policy.version || (previous.policy.mode === policy.mode
        && previous.policy.deviceId === policy.deviceId), 'INVALID_REMINDER_POLICY', '相同版本的提醒设备设置不一致');
      const json = JSON.stringify(policy);
      const changed = previous.blocked || JSON.stringify(previous.policy) !== json;
      await this.db.run('UPDATE sync_reminder_policy SET policy_json = ?, checked_at = ?, blocked = 0 WHERE id = 1', json, now());
      return changed;
    }, { source: 'remote' });
  }

  async blockReminderDelivery() {
    return this.repository.transaction(() =>
      this.db.run('UPDATE sync_reminder_policy SET blocked = 1 WHERE id = 1'), { source: 'remote' });
  }

  async reminderDeliveryState() {
    const binding = await this.binding();
    if (!binding) return { allowed: true, reason: 'local' };
    const { policy, checkedAt, blocked } = await this.reminderPolicy();
    const allowed = Boolean(policy && !blocked && (policy.mode === 'all'
      || (policy.deviceAvailable && policy.deviceId === binding.device_id)));
    return { allowed, reason: blocked ? 'unauthorized' : !policy ? 'unknown' : allowed ? 'selected' : 'other_device',
      policy, checkedAt };
  }

  async bind(identity, { consent = false, uploadExisting = false } = {}) {
    requireSync(consent === true, 'CONSENT_REQUIRED', '请先确认是否将资料连接到这个账号');
    const { accountId, issuer, subject, spaceId, deviceId } = identity;
    for (const value of [accountId, issuer, subject, spaceId, deviceId]) {
      requireSync(typeof value === 'string' && value.length > 0 && value.length < 2048,
        'INVALID_IDENTITY', '同步账号信息不完整');
    }
    let url;
    try { url = new URL(identity.serverUrl); } catch {}
    requireSync(url && !url.username && !url.password && !url.search && !url.hash
      && url.pathname.startsWith('/')
      && (url.protocol === 'https:' || (url.protocol === 'http:' && ['127.0.0.1', '[::1]'].includes(url.hostname))),
    'INVALID_SERVER', '云服务地址必须使用 HTTPS，本机开发服务除外');
    const serverUrl = `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
    return this.repository.transaction(async () => {
      const existing = await this.binding();
      if (existing) {
        requireSync(existing.server_url === serverUrl && existing.issuer === issuer
          && existing.account_id === accountId && existing.subject === subject
          && existing.space_id === spaceId && existing.device_id === deviceId,
        'PROFILE_MISMATCH', '当前资料已绑定其他账号或设备，请先退出当前账号再连接');
        await this.saveAccountProfile(identity);
        return existing;
      }
      await this.db.run(
        `INSERT INTO sync_binding
          (id, server_url, account_id, issuer, subject, space_id, device_id, restore_generation, consent_at)
         VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)`, serverUrl, accountId, issuer, subject, spaceId, deviceId,
        Number.isSafeInteger(identity.restoreGeneration) ? identity.restoreGeneration : 0, now());
      await this.saveAccountProfile(identity);
      if (uploadExisting) {
        const records = await this.records();
        validateGraph(records);
        if (records.length) {
          await this.enqueue({
            protocolVersion: PROTOCOL_VERSION,
            operationId: crypto.randomUUID(),
            changes: records.map(({ table, key, value }) => ({ table, key, before: null, after: value, baseVersion: 0 }))
          });
        }
      } else {
        // Download must not silently overwrite an existing local database.
        const records = await this.records();
        requireSync(records.every((record) => record.table === 'lists' && record.value.id === 'inbox'),
          'NONEMPTY_PROFILE', '当前资料已有内容，不能直接覆盖本地事项');
      }
      await this.db.run('UPDATE sync_control SET enabled = 1 WHERE id = 1');
      return this.binding();
    });
  }

  async refreshAccountIdentity(identity) {
    const binding = await this.binding();
    requireSync(binding, 'PROFILE_NOT_BOUND', '当前资料库还没有连接云端账号');
    const identityUrl = new URL(identity.serverUrl);
    const serverUrl = `${identityUrl.origin}${identityUrl.pathname.replace(/\/+$/, '')}`;
    requireSync(binding.server_url === serverUrl
      && binding.issuer === identity.issuer
      && binding.subject === identity.subject
      && binding.account_id === identity.accountId
      && binding.space_id === identity.spaceId
      && binding.device_id === identity.deviceId,
    'PROFILE_MISMATCH', '当前离线副本与账号身份不一致，已停止同步');
    return this.repository.transaction(async () => {
      await this.saveAccountProfile(identity);
      return this.binding();
    });
  }

  async saveAccountProfile(identity) {
    const profile = identity?.profile;
    if (!profile || !this.db) return;
    const timestamp = now();
    await this.db.run(
      `INSERT INTO account_profiles
        (id, account_id, username, display_name, avatar_url, phone, email, timezone, created_at, updated_at)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET
         account_id = excluded.account_id,
         username = excluded.username,
         display_name = excluded.display_name,
         avatar_url = excluded.avatar_url,
         phone = excluded.phone,
         email = excluded.email,
         timezone = excluded.timezone,
         updated_at = excluded.updated_at`,
      identity.accountId,
      profile.username || '',
      profile.displayName || '',
      profile.avatarUrl || '',
      profile.phone || '',
      profile.email || '',
      profile.timezone || 'Asia/Shanghai',
      timestamp,
      timestamp
    );
  }

  async pending(limit = 100) {
    requireSync(Number.isInteger(limit) && limit > 0 && limit <= 1000, 'INVALID_LIMIT', '同步批次数量无效');
    const rows = await this.db.all('SELECT * FROM sync_outbox ORDER BY sequence LIMIT ?', limit);
    return rows.map((row) => ({ sequence: row.sequence, createdAt: row.created_at, ...JSON.parse(row.payload) }));
  }

  async prepareUpload() {
    return this.repository.transaction(async () => {
      const row = await this.db.get('SELECT * FROM sync_outbox ORDER BY sequence LIMIT 1');
      if (!row) return null;
      if (row.request_payload) return JSON.parse(row.request_payload);
      const operation = JSON.parse(row.payload);
      if (await this.includeUnacknowledgedInbox(operation)) {
        await this.db.run('UPDATE sync_outbox SET payload = ? WHERE operation_id = ?', JSON.stringify(operation), operation.operationId);
      }
      for (const change of operation.changes) {
        const shadow = await this.db.get('SELECT * FROM sync_shadow WHERE table_name = ? AND entity_key = ?',
          change.table, change.key);
        if (!shadow?.value_json || !change.before) continue;
        const value = JSON.parse(shadow.value_json);
        const versions = JSON.parse(shadow.field_versions);
        const own = JSON.parse(shadow.own_field_versions);
        const known = (field) => value[field] === change.before[field]
          && own[field] === (versions[field] || shadow.version);
        if (change.after) {
          // Only rebase fields acknowledged from this device's preceding edits, not unseen remote edits.
          for (const field of Object.keys(change.before)) {
            if (known(field)) {
              change.fieldBaseVersions ||= {};
              change.fieldBaseVersions[field] = Math.max(change.baseVersion, own[field]);
            }
          }
        } else if (Object.keys(change.before).filter((field) => field !== 'updated_at').every((field) =>
          value[field] === change.before[field] && ((versions[field] || shadow.version) <= change.baseVersion || known(field)))) {
          change.baseVersion = Math.max(change.baseVersion, shadow.version);
        }
      }
      validateOperation(operation);
      await this.db.run('UPDATE sync_outbox SET request_payload = ? WHERE operation_id = ?',
        JSON.stringify(operation), operation.operationId);
      return operation;
    }, { source: 'remote' });
  }

  async includeUnacknowledgedInbox(operation) {
    const key = JSON.stringify(['inbox']);
    if (!operation.changes.some(change => change.table === 'tasks' && change.after?.list_id === 'inbox')
      || operation.changes.some(change => change.table === 'lists' && change.key === key)
      || await this.db.get('SELECT 1 FROM sync_shadow WHERE table_name = ? AND entity_key = ?', 'lists', key)) return false;
    const inbox = await this.db.get(`SELECT ${TABLES.lists.columns.map(q).join(', ')} FROM lists WHERE id = ?`, 'inbox');
    // Only the untouched built-in seed may be supplied automatically. Never restore a cloud tombstone.
    if (!inbox || inbox.name !== '收集箱' || inbox.color !== '#4F7DF3' || inbox.sort_order !== 0
      || inbox.created_at !== inbox.updated_at) return false;
    operation.changes.unshift({ table: 'lists', key, before: null, after: inbox, baseVersion: 0 });
    validateOperation(operation);
    return true;
  }

  async saveConflicts(operationId, conflicts) {
    return this.repository.transaction(async () => {
      const pending = await this.db.get('SELECT request_payload FROM sync_outbox WHERE operation_id = ?', operationId);
      requireSync(pending && Array.isArray(conflicts) && conflicts.length > 0,
        'INVALID_CONFLICT', '冲突记录与待上传操作不一致');
      const changes = JSON.parse(pending.request_payload).changes;
      for (const conflict of conflicts) {
        requireSync(changes.some((change) => change.table === conflict.table && change.key === conflict.key),
          'INVALID_CONFLICT', '冲突中包含不属于当前操作的记录');
      }
      await this.db.run(
        `INSERT INTO sync_local_conflicts (operation_id, details, recorded_at) VALUES (?, ?, ?)
         ON CONFLICT(operation_id) DO UPDATE SET details = excluded.details, recorded_at = excluded.recorded_at`,
        operationId, JSON.stringify(conflicts), now());
    }, { source: 'remote' });
  }

  async conflicts() {
    const rows = await this.db.all('SELECT operation_id, details, recorded_at FROM sync_local_conflicts ORDER BY recorded_at');
    return rows.map((row) => ({ operationId: row.operation_id, recordedAt: row.recorded_at, conflicts: JSON.parse(row.details) }));
  }

  async resolution() {
    const row = await this.db.get('SELECT request_json FROM sync_resolutions ORDER BY created_at LIMIT 1');
    return row ? JSON.parse(row.request_json) : null;
  }

  async stageResolution(input) {
    return this.repository.transaction(async () => {
      const head = await this.db.get('SELECT operation_id FROM sync_outbox ORDER BY sequence LIMIT 1');
      const conflict = await this.db.get('SELECT 1 FROM sync_local_conflicts WHERE operation_id = ?', input.operationId);
      requireSync(head?.operation_id === input.operationId && conflict, 'CONFLICT_NOT_FOUND', '冲突已变化，请重新查看');
      requireSync(!(await this.resolution()), 'RESOLUTION_PENDING', '上一次处理正在等待云端确认，请先重试同步');
      await this.db.run('INSERT INTO sync_resolutions (operation_id, request_json, created_at) VALUES (?, ?, ?)',
        input.operationId, JSON.stringify(input), now());
    }, { source: 'remote' });
  }

  async cancelResolution(operationId) {
    return this.repository.transaction(() =>
      this.db.run('DELETE FROM sync_resolutions WHERE operation_id = ?', operationId), { source: 'remote' });
  }

  async acknowledge(operationId, records, checkpoint) {
    return this.repository.transaction(async () => {
      const row = await this.db.get('SELECT payload FROM sync_outbox WHERE operation_id = ?', operationId);
      if (!row) return false;
      const operation = JSON.parse(row.payload);
      requireSync(Array.isArray(records) && records.length === operation.changes.length,
        'INVALID_ACK', '云端确认未覆盖完整变更');
      if (checkpoint) {
        validateCheckpoint(checkpoint);
        requireSync(records.every((record) => record.version === checkpoint.revision),
          'INVALID_ACK', '云端确认记录与历史版本不一致');
        await this.saveHistoryCheckpoint(checkpoint);
      }
      const expected = new Set(operation.changes.map((change) => `${change.table}:${change.key}`));
      for (const record of records) {
        const key = `${record.table}:${record.key}`;
        requireSync(expected.delete(key), 'INVALID_ACK', '云端确认记录与本次操作不一致');
        await this.saveShadow(record);
        const change = operation.changes.find((item) => item.table === record.table && item.key === record.key);
        const shadow = await this.db.get('SELECT own_field_versions FROM sync_shadow WHERE table_name = ? AND entity_key = ?',
          record.table, record.key);
        const own = JSON.parse(shadow.own_field_versions);
        if (record.value && change.after) {
          for (const field of changedFields(change.before, change.after)) {
            if (record.value[field] === change.after[field]) own[field] = record.fieldVersions?.[field] || record.version;
          }
        }
        await this.db.run('UPDATE sync_shadow SET own_field_versions = ? WHERE table_name = ? AND entity_key = ?',
          JSON.stringify(own), record.table, record.key);
      }
      await this.db.run('DELETE FROM sync_outbox WHERE operation_id = ?', operationId);
      await this.db.run('DELETE FROM sync_local_conflicts WHERE operation_id = ?', operationId);
      await this.db.run('DELETE FROM sync_resolutions WHERE operation_id = ?', operationId);
      // A newly acknowledged edit can be newer than an interrupted download.
      // Start a fresh bounded download rather than applying that old snapshot.
      await this.downloads.clear();
      return true;
    }, { source: 'remote' });
  }

  validateRemote(record) {
    requireSync(Object.hasOwn(TABLES, record.table)
      && Number.isSafeInteger(record.version) && record.version > 0, 'INVALID_REMOTE', '云端记录版本无效');
    let key;
    try { key = JSON.parse(record.key); } catch {}
    requireSync(Array.isArray(key) && key.length === TABLES[record.table].keys.length
      && JSON.stringify(key) === record.key
      && key.every((item) => typeof item === 'string' && item.length > 0 && item.length <= 256),
    'INVALID_REMOTE_KEY', '云端记录标识无效');
    if (record.value !== null) {
      validateRow(record.table, record.value);
      requireSync(entityKey(record.table, record.value) === record.key, 'KEY_MISMATCH', '云端记录标识不一致');
    }
    return key;
  }

  async saveShadow(record) {
    this.validateRemote(record);
    const binding = await this.binding();
    requireSync(binding?.account_id, 'PROFILE_NOT_BOUND', '同步账号标识缺失，无法保存云端映射');
    await this.db.run(
      `INSERT INTO sync_shadow (table_name, entity_key, version, value_json, field_versions) VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(table_name, entity_key) DO UPDATE SET version = excluded.version, value_json = excluded.value_json,
         field_versions = excluded.field_versions
       WHERE excluded.version >= sync_shadow.version`,
      record.table, record.key, record.version, record.value === null ? null : JSON.stringify(record.value),
      JSON.stringify(record.fieldVersions || {}));
    const timestamp = now();
    const valueHash = crypto.createHash('sha256')
      .update(record.value === null ? 'null' : JSON.stringify(record.value))
      .digest('hex');
    await this.db.run(
      `INSERT INTO sync_entity_map
        (table_name, entity_key, account_id, local_table_name, local_entity_key,
         cloud_table_name, cloud_entity_key, first_seen_revision, last_seen_revision,
         value_hash, is_deleted, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(table_name, entity_key) DO UPDATE SET
         last_seen_revision = excluded.last_seen_revision,
         value_hash = excluded.value_hash,
         is_deleted = excluded.is_deleted,
         updated_at = excluded.updated_at
       WHERE excluded.last_seen_revision >= sync_entity_map.last_seen_revision`,
      record.table, record.key, binding.account_id,
      record.table, record.key, record.table, record.key,
      record.version, record.version, valueHash, record.value === null ? 1 : 0,
      timestamp, timestamp
    );
  }

  async applyRemote({ expectedCursor, cursor, records, snapshot = false }) {
    requireSync(Number.isSafeInteger(cursor) && cursor >= 0 && Array.isArray(records),
      'INVALID_DOWNLOAD', '云端同步批次无效');
    return this.repository.transaction(async () => {
      const binding = await this.binding();
      requireSync(binding && binding.cursor === expectedCursor && cursor >= expectedCursor,
        'CURSOR_MISMATCH', '同步进度已变化，请重新读取');
      const pending = await this.db.get('SELECT COUNT(*) AS count FROM sync_outbox');
      requireSync(pending.count === 0, 'LOCAL_CHANGES_PENDING', '请先上传或处理本地变更，再合并云端更新');
      await this.db.exec('PRAGMA defer_foreign_keys = ON');
      for (const record of records) {
        requireSync(snapshot ? record.version <= cursor : record.version === cursor,
          'INVALID_REMOTE_VERSION', '云端记录版本与当前批次不一致');
        const key = this.validateRemote(record);
        const schema = TABLES[record.table];
        const shadow = await this.db.get('SELECT version FROM sync_shadow WHERE table_name = ? AND entity_key = ?',
          record.table, record.key);
        if (shadow && shadow.version > record.version) continue;
        if (record.value === null) {
          await this.db.run(`DELETE FROM ${q(record.table)} WHERE ${schema.keys.map((column) => `${q(column)} = ?`).join(' AND ')}`, ...key);
        } else {
          const { columns, parameters } = projectionInsert(record.table, record.value);
          const writable = schema.columns.filter((column) => !schema.keys.includes(column));
          const conflictAction = writable.length
            ? `DO UPDATE SET ${writable.map((column) => `${q(column)} = excluded.${q(column)}`).join(', ')}`
            : 'DO NOTHING';
          await this.db.run(
            `INSERT INTO ${q(record.table)} (${columns.map(q).join(', ')}) VALUES (${columns.map(() => '?').join(', ')})
             ON CONFLICT (${schema.keys.map(q).join(', ')}) ${conflictAction}`,
            ...parameters);
        }
        await this.saveShadow(record);
      }
      validateGraph(await this.records());
      await this.db.run('UPDATE sync_binding SET cursor = ? WHERE id = 1', cursor);
    }, { source: 'remote' });
  }
}

module.exports = SqliteSyncStore;
