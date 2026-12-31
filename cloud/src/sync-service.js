const crypto = require('node:crypto');
const {
  PROTOCOL_VERSION, TABLES, requireSync, validateOperation, changedFields, validateGraph
} = require('@bosstodo/sync-contract');
const { structureIssue, removeRelations, receiptRecords, conflictPreview } = require('./structure-conflicts');
const { prepareReferences, applyReferenceChoices } = require('./reference-conflicts');
const { applyTaskStateChoices } = require('./task-state-conflicts');
const { applyOrderingChoices, mergeOrderedChange } = require('./ordering-conflicts');
const { checkpoint, assertHistory, appendHistory } = require('./sync-history');
const { readRecoveryPage } = require('./recovery-snapshot');

const recordId = (record) => JSON.stringify([record.table, record.key]);
const toRecord = (row) => ({
  table: row.table_name, key: row.entity_key, value: row.value,
  version: Number(row.version), fieldVersions: row.field_versions
});
const projectionTables = Object.freeze(Object.fromEntries(
  Object.entries(TABLES).map(([name, schema]) => [name, {
    columns: schema.columns, keys: schema.keys
  }])
));
const quoteIdentifier = (value) => `"${String(value).replace(/"/g, '""')}"`;

class CloudSyncService {
  constructor(pool, { identity = null } = {}) {
    this.pool = pool;
    this.identity = identity;
  }

  async assertSafeRole() {
    const result = await this.pool.query(
      `SELECT r.rolsuper, r.rolbypassrls,
        EXISTS (SELECT 1 FROM pg_tables WHERE schemaname = current_schema() AND tableowner = current_user) AS owns_tables
       FROM pg_roles r WHERE rolname = current_user`);
    requireSync(result.rows.length === 1 && !result.rows[0].rolsuper && !result.rows[0].rolbypassrls && !result.rows[0].owns_tables,
      'UNSAFE_DATABASE_ROLE', '云服务必须使用非所有者、无超级权限的数据库账号');
  }

  async projectRecord(db, accountId, spaceId, record, revision) {
    const schema = projectionTables[record.table];
    requireSync(schema, 'INVALID_TABLE', '同步记录不属于可查询的业务表');
    const table = quoteIdentifier(record.table);
    const key = JSON.parse(record.key);
    requireSync(Array.isArray(key) && key.length === schema.keys.length,
      'INVALID_ENTITY_KEY', '同步实体标识与业务表结构不一致');

    if (record.value === null) {
      const predicates = schema.keys.map((column, index) => `${quoteIdentifier(column)} = $${index + 3}`);
      await db.query(
        `DELETE FROM ${table}
         WHERE account_id = $1 AND space_id = $2 AND ${predicates.join(' AND ')}`,
        [accountId, spaceId, ...key]
      );
    } else {
      const columns = schema.columns;
      const fields = ['account_id', 'space_id', ...columns];
      const placeholders = fields.map((_, index) => `$${index + 1}`);
      const conflictFields = ['account_id', 'space_id', ...schema.keys];
      const updates = columns
        .filter((column) => !schema.keys.includes(column))
        .map((column) => `${quoteIdentifier(column)} = EXCLUDED.${quoteIdentifier(column)}`);
      await db.query(
        `INSERT INTO ${table} (${fields.map(quoteIdentifier).join(', ')})
         VALUES (${placeholders.join(', ')})
         ON CONFLICT (${conflictFields.map(quoteIdentifier).join(', ')})
         DO UPDATE SET ${updates.length ? updates.join(', ') : `${quoteIdentifier(schema.keys[0])} = EXCLUDED.${quoteIdentifier(schema.keys[0])}`}`,
        [accountId, spaceId, ...columns.map((column) => record.value[column])]
      );
    }

    const valueHash = crypto.createHash('sha256')
      .update(record.value === null ? 'null' : JSON.stringify(record.value))
      .digest('hex');
    await db.query(
      `INSERT INTO sync_entity_map
        (account_id, space_id, table_name, entity_key, local_table_name, local_entity_key,
         cloud_table_name, cloud_entity_key, first_seen_revision, last_seen_revision,
         value_hash, is_deleted, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $3, $4, $3, $4, $5, $5, $6, $7, now(), now())
       ON CONFLICT (account_id, space_id, table_name, entity_key)
       DO UPDATE SET last_seen_revision = EXCLUDED.last_seen_revision,
         value_hash = EXCLUDED.value_hash, is_deleted = EXCLUDED.is_deleted,
         updated_at = now()`,
      [accountId, spaceId, record.table, record.key, revision, valueHash, record.value === null ? 1 : 0]
    );
  }

  async projectRecords(db, accountId, spaceId, records, revision) {
    for (const record of records) {
      await this.projectRecord(db, accountId, spaceId, record, revision);
    }
  }

  async ensureProjection(db, principal, space) {
    const targetRevision = Number(space.revision);
    if (Number(space.projection_revision || 0) >= targetRevision) return;
    const result = await db.query(
      `SELECT table_name, entity_key, value, version, field_versions
       FROM sync_entities WHERE account_id = $1 AND space_id = $2
       ORDER BY table_name, entity_key`,
      [principal.accountId, space.id]
    );
    await this.projectRecords(db, principal.accountId, space.id, result.rows.map(toRecord), targetRevision);
    await db.query(
      'UPDATE spaces SET projection_revision = $3 WHERE account_id = $1 AND id = $2',
      [principal.accountId, space.id, targetRevision]
    );
  }

  async scoped(principal, callback, { allowInactiveAccount = false } = {}) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('bosstodo.account_id', $1, true)", [principal.accountId]);
      await client.query("SET LOCAL statement_timeout = '15s'");
      const revoked = await client.query(
        'SELECT 1 FROM revoked_sessions WHERE account_id = $1 AND session_id = $2', [principal.accountId, principal.sessionId]);
      requireSync(!revoked.rowCount, 'SESSION_REVOKED', '此设备会话已撤销，请重新登录');
      const account = await client.query(
        'SELECT status FROM accounts WHERE account_id = $1', [principal.accountId]);
      if (account.rowCount && !allowInactiveAccount) {
        requireSync(account.rows[0].status === 'active', 'ACCOUNT_FROZEN', '账号当前不可进行此操作');
      }
      const result = await callback(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK');
      throw error;
    } finally {
      client.release();
    }
  }

  async account(principal) {
    return this.scoped(principal, async (db) => {
      await db.query(
        `INSERT INTO accounts (account_id, issuer, subject, email) VALUES ($1, $2, $3, $4)
         ON CONFLICT (account_id) DO UPDATE SET issuer = accounts.issuer, subject = accounts.subject`,
        [principal.accountId, principal.issuer, principal.subject, principal.email]);
      const existing = await db.query('SELECT status FROM accounts WHERE account_id = $1', [principal.accountId]);
      requireSync(existing.rowCount === 1 && existing.rows[0].status === 'active',
        'ACCOUNT_FROZEN', '账号当前不可进行此操作');
      const claimedProfile = {
        username: principal.username || '',
        displayName: principal.displayName || principal.username || '',
        avatarUrl: principal.avatarUrl || '',
        phone: principal.phone || '',
        email: principal.email || '',
        timezone: principal.timezone || 'Asia/Shanghai'
      };
      await db.query(
        `INSERT INTO account_profiles
          (account_id, username, display_name, avatar_url, phone, email,
           timezone, email_verified_at, phone_verified_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
         ON CONFLICT (account_id) DO UPDATE SET
           username = CASE WHEN account_profiles.username = '' THEN excluded.username ELSE account_profiles.username END,
           display_name = CASE WHEN account_profiles.display_name = '' THEN excluded.display_name ELSE account_profiles.display_name END,
           avatar_url = CASE WHEN account_profiles.avatar_url = '' THEN excluded.avatar_url ELSE account_profiles.avatar_url END,
           phone = CASE WHEN account_profiles.phone = '' THEN excluded.phone ELSE account_profiles.phone END,
           email = CASE WHEN account_profiles.email = '' THEN excluded.email ELSE account_profiles.email END,
           timezone = CASE WHEN account_profiles.timezone = '' THEN excluded.timezone ELSE account_profiles.timezone END,
           email_verified_at = COALESCE(excluded.email_verified_at, account_profiles.email_verified_at),
           phone_verified_at = COALESCE(excluded.phone_verified_at, account_profiles.phone_verified_at),
           updated_at = now()
         WHERE account_profiles.identity_managed_at IS NULL`,
        [principal.accountId, claimedProfile.username, claimedProfile.displayName, claimedProfile.avatarUrl, claimedProfile.phone,
          claimedProfile.email, claimedProfile.timezone,
          principal.emailVerified ? new Date() : null,
          principal.phoneVerified ? new Date() : null]);
      const storedProfileResult = await db.query(
        `SELECT username, display_name AS "displayName", avatar_url AS "avatarUrl", phone, email, timezone,
                email_verified_at AS "emailVerifiedAt", phone_verified_at AS "phoneVerifiedAt"
         FROM account_profiles WHERE account_id = $1`,
        [principal.accountId]);
      requireSync(storedProfileResult.rowCount === 1, 'ACCOUNT_NOT_FOUND', '账号资料不存在');
      const profile = storedProfileResult.rows[0];
      const identifiers = [
        ['username', profile.username, profile.username, null],
        ['email', profile.email.toLowerCase(), profile.email, profile.emailVerifiedAt],
        ['phone', profile.phone.replace(/[^\d+]/g, ''), profile.phone, profile.phoneVerifiedAt]
      ].filter(([, value]) => value);
      for (const [kind, normalized, display, verifiedAt] of identifiers) {
        await db.query(
          `INSERT INTO account_login_identifiers
            (account_id, kind, value_normalized, value_display, verified_at, is_primary)
           VALUES ($1, $2, $3, $4, $5, 1)
           ON CONFLICT (account_id, kind) DO UPDATE SET
             value_normalized = excluded.value_normalized,
             value_display = excluded.value_display,
             verified_at = COALESCE(excluded.verified_at, account_login_identifiers.verified_at),
             is_primary = 1,
             updated_at = now()`,
          [principal.accountId, kind, normalized, display, verifiedAt]);
      }
      await db.query('INSERT INTO spaces (account_id, id) VALUES ($1, $2) ON CONFLICT (account_id) DO NOTHING',
        [principal.accountId, crypto.randomUUID()]);
      const result = await db.query(
        'SELECT id, revision, restore_generation, projection_revision FROM spaces WHERE account_id = $1',
        [principal.accountId]);
      await this.ensureProjection(db, principal, result.rows[0]);
      return {
        accountId: principal.accountId, email: profile.email, profile, spaceId: result.rows[0].id,
        issuer: principal.issuer, subject: principal.subject, sessionId: principal.sessionId,
        revision: Number(result.rows[0].revision),
        restoreGeneration: Number(result.rows[0].restore_generation),
        protocolVersion: PROTOCOL_VERSION
      };
    }, { allowInactiveAccount: true });
  }

  async accountProfile(principal) {
    return this.scoped(principal, async (db) => {
      const result = await db.query(
        `SELECT account_id, username, display_name, avatar_url, phone, email, timezone,
                email_verified_at, phone_verified_at, created_at, updated_at
         FROM account_profiles WHERE account_id = $1`,
        [principal.accountId]);
      requireSync(result.rowCount === 1, 'ACCOUNT_NOT_FOUND', '账号资料不存在');
      return result.rows[0];
    });
  }

  async updateAccountProfile(principal, input = {}, authorization = '') {
    requireSync(input && typeof input === 'object' && !Array.isArray(input),
      'INVALID_PROFILE', '账号资料格式无效');
    const fields = {
      displayName: ['display_name', 120],
      avatarUrl: ['avatar_url', 2048],
      timezone: ['timezone', 80],
      phone: ['phone', 32]
    };
    const updates = [];
    const values = [principal.accountId];
    for (const [name, [column, maxLength]] of Object.entries(fields)) {
      if (input[name] === undefined) continue;
      requireSync(typeof input[name] === 'string' && input[name].length <= maxLength,
        'INVALID_PROFILE', '账号资料内容无效');
      values.push(input[name].trim());
      updates.push(`${quoteIdentifier(column)} = $${values.length}`);
    }
    const email = input.email === undefined ? undefined : String(input.email).trim();
    requireSync(email === undefined || email.length <= 254, 'INVALID_PROFILE', '邮箱地址过长');
    if (email !== undefined && email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      throw Object.assign(new Error('请输入有效的邮箱地址'), { code: 'INVALID_PROFILE', statusCode: 400 });
    }
    const current = await this.accountProfile(principal);
    if (email !== undefined && email !== current.email) {
      requireSync(this.identity, 'IDENTITY_MANAGEMENT_UNAVAILABLE', '当前云服务尚未配置身份资料管理');
      await this.identity.updateEmail(principal, authorization, email, String(input.currentPassword || ''));
      values.push(email);
      updates.push(`email = $${values.length}`);
    }
    requireSync(updates.length > 0, 'PROFILE_NOT_CHANGED', '没有需要修改的账号资料');
    return this.scoped(principal, async (db) => {
      const result = await db.query(
        `UPDATE account_profiles SET ${updates.join(', ')}, updated_at = now()
         WHERE account_id = $1
         RETURNING account_id, username, display_name, avatar_url, phone, email, timezone,
                   email_verified_at, phone_verified_at, created_at, updated_at`,
        values);
      requireSync(result.rowCount === 1, 'ACCOUNT_NOT_FOUND', '账号资料不存在');
      const phoneValue = input.phone === undefined ? current.phone : String(input.phone).trim();
      if (input.phone !== undefined) {
        await db.query('DELETE FROM account_login_identifiers WHERE account_id = $1 AND kind = \'phone\'', [principal.accountId]);
        if (phoneValue) {
          await db.query(
            `INSERT INTO account_login_identifiers
              (account_id, kind, value_normalized, value_display, verified_at, is_primary)
             VALUES ($1, 'phone', $2, $3, NULL, 1)`,
            [principal.accountId, phoneValue.replace(/[^\d+]/g, ''), phoneValue]);
        }
      }
      if (email !== undefined && email !== current.email) {
        await db.query('UPDATE accounts SET email = $2 WHERE account_id = $1', [principal.accountId, email]);
        await db.query(
          `INSERT INTO account_login_identifiers
            (account_id, kind, value_normalized, value_display, verified_at, is_primary)
           VALUES ($1, 'email', $2, $3, NULL, 1)
           ON CONFLICT (account_id, kind) DO UPDATE SET value_normalized = EXCLUDED.value_normalized,
             value_display = EXCLUDED.value_display, verified_at = NULL, updated_at = now()`,
          [principal.accountId, email.toLowerCase(), email]);
      }
      return result.rows[0];
    });
  }

  async updateAccountPassword(principal, input = {}, authorization = '') {
    requireSync(this.identity, 'IDENTITY_MANAGEMENT_UNAVAILABLE', '当前云服务尚未配置身份资料管理');
    requireSync(input && typeof input.currentPassword === 'string'
      && typeof input.newPassword === 'string' && input.newPassword === input.confirmation,
    'INVALID_PASSWORD', '密码输入不完整或两次输入不一致');
    await this.identity.updatePassword(principal, authorization, input);
    return { updated: true, reauthenticate: true };
  }

  async deletionStatus(principal) {
    return this.scoped(principal, async (db) => {
      const result = await db.query(
        `SELECT status, deletion_requested_at, deletion_scheduled_at, deletion_request_id, deleted_at
         FROM accounts WHERE account_id = $1`, [principal.accountId]);
      requireSync(result.rowCount === 1, 'ACCOUNT_NOT_FOUND', '账号不存在');
      return {
        status: result.rows[0].status,
        requestedAt: result.rows[0].deletion_requested_at,
        scheduledAt: result.rows[0].deletion_scheduled_at,
        requestId: result.rows[0].deletion_request_id,
        deletedAt: result.rows[0].deleted_at
      };
    }, { allowInactiveAccount: true });
  }

  async requestDeletion(principal, input) {
    requireSync(input && typeof input.requestId === 'string'
      && /^[a-zA-Z0-9_-]{16,100}$/.test(input.requestId)
      && input.confirmation === '注销我的 BossTodo 账号',
    'ACCOUNT_DELETION_CONFIRMATION_REQUIRED', '请输入“注销我的 BossTodo 账号”以确认注销');
    const payloadHash = crypto.createHash('sha256')
      .update(JSON.stringify({ requestId: input.requestId, confirmation: input.confirmation })).digest('hex');
    return this.scoped(principal, async (db) => {
      const existing = await db.query(
        'SELECT * FROM account_deletion_requests WHERE account_id = $1 AND request_id = $2',
        [principal.accountId, input.requestId]);
      if (existing.rowCount) {
        requireSync(existing.rows[0].payload_hash === payloadHash,
          'ACCOUNT_DELETION_REQUEST_REUSED', '注销编号已用于其他内容');
        return { status: existing.rows[0].status, requestId: input.requestId,
          scheduledAt: existing.rows[0].scheduled_at, replayed: true };
      }
      const account = await db.query(
        'SELECT status FROM accounts WHERE account_id = $1 FOR UPDATE', [principal.accountId]);
      requireSync(account.rowCount === 1, 'ACCOUNT_NOT_FOUND', '账号不存在');
      requireSync(account.rows[0].status === 'active', 'ACCOUNT_DELETION_PENDING', '账号已进入注销流程');
      const scheduledAt = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000);
      await db.query(
        `INSERT INTO account_deletion_requests
          (account_id, request_id, payload_hash, scheduled_at)
         VALUES ($1, $2, $3, $4)`,
        [principal.accountId, input.requestId, payloadHash, scheduledAt]);
      await db.query(
        `UPDATE accounts SET status = 'deletion_pending', deletion_requested_at = now(),
          deletion_scheduled_at = $2, deletion_request_id = $3
         WHERE account_id = $1`,
        [principal.accountId, scheduledAt, input.requestId]);
      await db.query(
        `UPDATE spaces SET reminder_policy_version = reminder_policy_version + 1
         WHERE account_id = $1`, [principal.accountId]);
      const sessions = await db.query(
        'SELECT session_id FROM devices WHERE account_id = $1 UNION SELECT session_id FROM revoked_sessions WHERE account_id = $1',
        [principal.accountId]);
      for (const row of sessions.rows) {
        await db.query(
          'INSERT INTO revoked_sessions (account_id, session_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
          [principal.accountId, row.session_id]);
      }
      await db.query('UPDATE devices SET revoked_at = now() WHERE account_id = $1 AND revoked_at IS NULL',
        [principal.accountId]);
      return { status: 'deletion_pending', requestId: input.requestId, scheduledAt, replayed: false };
    }, { allowInactiveAccount: true });
  }

  async cancelDeletion(principal, input) {
    requireSync(input?.confirmation === '取消注销我的 BossTodo 账号',
      'ACCOUNT_DELETION_CANCEL_CONFIRMATION_REQUIRED',
      '请输入“取消注销我的 BossTodo 账号”以确认取消注销');
    return this.scoped(principal, async (db) => {
      const account = await db.query(
        'SELECT status, deletion_request_id FROM accounts WHERE account_id = $1 FOR UPDATE',
        [principal.accountId]);
      requireSync(account.rowCount === 1, 'ACCOUNT_NOT_FOUND', '账号不存在');
      requireSync(account.rows[0].status === 'deletion_pending',
        'ACCOUNT_DELETION_NOT_PENDING', '当前账号没有等待中的注销申请');
      const requestId = account.rows[0].deletion_request_id;
      const request = await db.query(
        `SELECT status FROM account_deletion_requests
         WHERE account_id = $1 AND request_id = $2 FOR UPDATE`,
        [principal.accountId, requestId]);
      requireSync(request.rowCount === 1 && request.rows[0].status === 'pending',
        'ACCOUNT_DELETION_NOT_PENDING', '当前注销申请已经处理，不能重复取消');
      await db.query(
        `UPDATE account_deletion_requests
         SET status = 'cancelled', cancelled_at = now()
         WHERE account_id = $1 AND request_id = $2`,
        [principal.accountId, requestId]);
      await db.query(
        `UPDATE accounts
         SET status = 'active', deletion_requested_at = NULL,
             deletion_scheduled_at = NULL, deletion_request_id = NULL
         WHERE account_id = $1`,
        [principal.accountId]);
      await db.query(
        `UPDATE revoked_sessions
         SET revoked_at = COALESCE(revoked_at, now())
         WHERE account_id = $1 AND session_id <> $2`,
        [principal.accountId, principal.sessionId]);
      return { status: 'active', requestId, cancelled: true };
    }, { allowInactiveAccount: true });
  }

  async space(db, principal, spaceId, lock = false) {
    const result = await db.query(`SELECT * FROM spaces WHERE account_id = $1 AND id = $2${lock ? ' FOR UPDATE' : ''}`,
      [principal.accountId, spaceId]);
    requireSync(result.rowCount === 1, 'SPACE_NOT_FOUND', '资料空间不存在或无权访问');
    return result.rows[0];
  }

  assertRestoreGeneration(space, expected) {
    requireSync(Number.isSafeInteger(expected) && expected >= 0,
      'RESTORE_GENERATION_REQUIRED', '同步世代信息缺失，请更新客户端后重新连接');
    requireSync(Number(space.restore_generation) === expected,
      'RECOVERY_GENERATION_CHANGED', '云端恢复世代已变化，请重新核对本机资料');
  }

  async registerDevice(principal, spaceId, { id, name, reauthorize = false }) {
    requireSync(typeof id === 'string' && /^[a-zA-Z0-9_-]{8,100}$/.test(id)
      && typeof name === 'string' && name.trim().length > 0 && name.length <= 80,
    'INVALID_DEVICE', '设备信息无效');
    return this.scoped(principal, async (db) => {
      await this.space(db, principal, spaceId, true);
      const previous = await db.query('SELECT * FROM devices WHERE account_id = $1 AND id = $2', [principal.accountId, id]);
      const freshAuthorization = reauthorize === true && previous.rows[0]?.session_id !== principal.sessionId;
      requireSync(!previous.rows[0]?.revoked_at || freshAuthorization, 'DEVICE_REVOKED', '这个设备已被撤销，请在设备管理中重新授权');
      requireSync(!previous.rowCount || previous.rows[0].session_id === principal.sessionId || freshAuthorization,
        'DEVICE_SESSION_MISMATCH', '设备已绑定其他登录会话，请重新授权');
      await db.query(
        `INSERT INTO devices (account_id, space_id, id, session_id, name) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (account_id, id) DO UPDATE SET name = excluded.name, session_id = excluded.session_id,
           revoked_at = NULL, last_seen_at = now()`,
        [principal.accountId, spaceId, id, principal.sessionId, name.trim()]);
      await db.query(
        `UPDATE spaces SET reminder_device_id = $3, reminder_policy_version = 1
         WHERE account_id = $1 AND id = $2 AND reminder_policy_version = 0`,
        [principal.accountId, spaceId, id]);
      if (previous.rows[0]?.revoked_at) {
        await db.query(
          `UPDATE spaces SET reminder_policy_version = reminder_policy_version + 1
           WHERE account_id = $1 AND id = $2 AND reminder_device_id = $3`,
          [principal.accountId, spaceId, id]);
      }
      return { id, name: name.trim() };
    });
  }

  async assertDevice(db, principal, spaceId, deviceId) {
    const result = await db.query(
      `SELECT 1 FROM devices WHERE account_id = $1 AND space_id = $2 AND id = $3 AND session_id = $4 AND revoked_at IS NULL`,
      [principal.accountId, spaceId, deviceId, principal.sessionId]);
    requireSync(result.rowCount === 1, 'DEVICE_UNAUTHORIZED', '设备未授权或已被撤销');
  }

  async checkHistory(principal, spaceId, deviceId, proof, restoreGeneration = 0) {
    return this.scoped(principal, async (db) => {
      const space = await this.space(db, principal, spaceId, true);
      await this.assertDevice(db, principal, spaceId, deviceId);
      this.assertRestoreGeneration(space, restoreGeneration);
      await assertHistory(db, principal, space, proof);
      return { ok: true, restoreGeneration: Number(space.restore_generation) };
    });
  }

  async recoverySnapshot(principal, spaceId, deviceId, input, restoreGeneration = 0) {
    return this.scoped(principal, async (db) => {
      const space = await this.space(db, principal, spaceId, true);
      await this.assertDevice(db, principal, spaceId, deviceId);
      this.assertRestoreGeneration(space, restoreGeneration);
      return readRecoveryPage(db, principal, space, input);
    });
  }

  async recoveryCommit(principal, spaceId, deviceId, input) {
    requireSync(input?.confirmed === true,
      'RECOVERY_CONFIRMATION_REQUIRED', '请先确认恢复方案');
    requireSync(input && input.protocolVersion === PROTOCOL_VERSION
      && typeof input.recoveryId === 'string' && /^[a-zA-Z0-9_-]{16,100}$/.test(input.recoveryId)
      && Array.isArray(input.changes) && input.changes.length <= 100000,
    'INVALID_RECOVERY_COMMIT', '恢复提交内容无效，请重新核对资料');
    const sourceCheckpoint = input.sourceCheckpoint;
    const expectedCheckpoint = input.expectedCheckpoint;
    requireSync(Number.isSafeInteger(input.expectedRestoreGeneration) && input.expectedRestoreGeneration >= 0,
      'RESTORE_GENERATION_REQUIRED', '恢复世代信息缺失，请重新读取恢复快照');
    const { validateCheckpoint } = require('./sync-history');
    validateCheckpoint(sourceCheckpoint);
    validateCheckpoint(expectedCheckpoint);
    const canonical = JSON.stringify({
      protocolVersion: input.protocolVersion, recoveryId: input.recoveryId,
      confirmed: input.confirmed, sourceCheckpoint, expectedCheckpoint,
      expectedRestoreGeneration: input.expectedRestoreGeneration,
      changes: input.changes
    });
    const payloadHash = crypto.createHash('sha256').update(canonical).digest('hex');
    const keyOf = (record) => `${record.table}\u0000${record.key}`;
    const validChange = (change) => change && typeof change.table === 'string'
      && typeof change.key === 'string' && Object.hasOwn(change, 'value')
      && Number.isSafeInteger(change.version) && change.version >= 0
      && change.fieldVersions && typeof change.fieldVersions === 'object';
    for (const change of input.changes) {
      requireSync(validChange(change), 'INVALID_RECOVERY_COMMIT', '恢复记录格式无效，请重新读取恢复资料');
    }
    const duplicateKeys = new Set();
    for (const change of input.changes) {
      const key = keyOf(change);
      requireSync(!duplicateKeys.has(key), 'DUPLICATE_RECORD', '恢复提交中包含重复记录，请重新核对');
      duplicateKeys.add(key);
    }
    return this.scoped(principal, async (db) => {
      const space = await this.space(db, principal, spaceId, true);
      await this.assertDevice(db, principal, spaceId, deviceId);
      const previous = await db.query(
        `SELECT * FROM sync_operations
         WHERE account_id = $1 AND space_id = $2
           AND recovery_metadata->>'recoveryId' = $3`,
        [principal.accountId, spaceId, input.recoveryId]);
      if (previous.rowCount) {
        const row = previous.rows[0];
        requireSync(row.payload_hash === payloadHash && row.device_id === deviceId,
          'RECOVERY_OPERATION_REUSED', '这笔恢复编号已经用于其他内容或设备');
        return {
          ok: true, recoveryId: input.recoveryId, revision: Number(row.revision),
          restoreGeneration: Number(space.restore_generation),
          checkpoint: await checkpoint(db, principal.accountId, spaceId, Number(row.revision)),
          records: row.records, replayed: true
        };
      }
      this.assertRestoreGeneration(space, input.expectedRestoreGeneration);
      const currentCheckpoint = await checkpoint(db, principal.accountId, spaceId, Number(space.revision));
      requireSync(currentCheckpoint.revision === expectedCheckpoint.revision
        && currentCheckpoint.hash === expectedCheckpoint.hash,
      'RECOVERY_SNAPSHOT_CHANGED', '云端资料已变化，请重新读取恢复快照');
      const currentRows = await db.query(
        'SELECT * FROM sync_entities WHERE account_id = $1 AND space_id = $2',
        [principal.accountId, spaceId]);
      const current = new Map(currentRows.rows.map((row) => [keyOf({
        table: row.table_name, key: row.entity_key
      }), toRecord(row)]));
      const entities = new Map(current);
      const revision = Number(space.revision) + 1;
      requireSync(Number.isSafeInteger(revision), 'REVISION_LIMIT', '恢复版本超出当前协议范围');
      const records = [];
      for (const change of input.changes) {
        const existing = entities.get(keyOf(change));
        const value = change.value === null ? null : change.value;
        const fields = value && existing?.value && typeof value === 'object'
          ? Object.keys(value).filter((field) => JSON.stringify(value[field]) !== JSON.stringify(existing.value[field]))
          : ['__record__'];
        const record = {
          table: change.table, key: change.key, value, version: revision,
          fieldVersions: { ...(existing?.fieldVersions || {}),
            ...Object.fromEntries(fields.map((field) => [field, revision])) }
        };
        entities.set(keyOf(record), record);
        records.push(record);
      }
      try {
        validateGraph([...entities.values()]);
      } catch (error) {
        throw error;
      }
      for (const record of records) {
        await db.query(
          `INSERT INTO sync_entities (account_id, space_id, table_name, entity_key, version, value, field_versions)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)
           ON CONFLICT (account_id, space_id, table_name, entity_key)
           DO UPDATE SET version = excluded.version, value = excluded.value, field_versions = excluded.field_versions`,
          [principal.accountId, spaceId, record.table, record.key, revision,
            record.value === null ? null : JSON.stringify(record.value), JSON.stringify(record.fieldVersions)]);
      }
      const restoreGeneration = Number(space.restore_generation) + 1;
      requireSync(Number.isSafeInteger(restoreGeneration), 'REVISION_LIMIT', '恢复世代超出当前协议范围');
      await this.projectRecords(db, principal.accountId, spaceId, records, revision);
      await db.query('UPDATE spaces SET revision = $3, projection_revision = $3, restore_generation = $4 WHERE account_id = $1 AND id = $2',
        [principal.accountId, spaceId, revision, restoreGeneration]);
      await db.query(
        `INSERT INTO sync_operations
          (account_id, space_id, operation_id, device_id, payload_hash, revision, records, recovery_metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb)`,
        [principal.accountId, spaceId, `recovery:${input.recoveryId}`, deviceId, payloadHash,
          revision, JSON.stringify(records), JSON.stringify({
            kind: 'recovery_commit', recoveryId: input.recoveryId,
            sourceCheckpoint, expectedCheckpoint, restoreGeneration
          })]);
      const proof = await appendHistory(db, principal.accountId, spaceId, revision,
        `recovery:${input.recoveryId}`, records);
      return { ok: true, recoveryId: input.recoveryId, revision, restoreGeneration, checkpoint: proof,
        records, replayed: false };
    });
  }

  async devices(principal, spaceId) {
    return this.scoped(principal, async (db) => {
      await this.space(db, principal, spaceId);
      const result = await db.query(
        'SELECT id, name, last_seen_at, revoked_at FROM devices WHERE account_id = $1 AND space_id = $2 ORDER BY last_seen_at DESC',
        [principal.accountId, spaceId]);
      return result.rows;
    });
  }

  async policyFor(db, principal, spaceId) {
    const space = await this.space(db, principal, spaceId);
    const selected = space.reminder_device_id ? await db.query(
      'SELECT name, revoked_at FROM devices WHERE account_id = $1 AND space_id = $2 AND id = $3',
      [principal.accountId, spaceId, space.reminder_device_id]) : { rows: [] };
    return {
      version: Number(space.reminder_policy_version), mode: space.reminder_mode,
      deviceId: space.reminder_device_id, deviceName: selected.rows[0]?.name || '',
      deviceAvailable: Boolean(selected.rows[0] && !selected.rows[0].revoked_at)
    };
  }

  async reminderPolicy(principal, spaceId, deviceId) {
    return this.scoped(principal, async (db) => {
      await this.space(db, principal, spaceId, true);
      await this.assertDevice(db, principal, spaceId, deviceId);
      return this.policyFor(db, principal, spaceId);
    });
  }

  async setReminderPolicy(principal, spaceId, deviceId, input) {
    requireSync(input && ['single', 'all'].includes(input.mode)
      && Number.isSafeInteger(input.expectedVersion) && input.expectedVersion >= 0
      && typeof input.operationId === 'string' && /^[a-zA-Z0-9_-]{16,100}$/.test(input.operationId)
      && (input.mode === 'all' ? input.deviceId === null : typeof input.deviceId === 'string'),
    'INVALID_REMINDER_POLICY', '请选择有效的提醒方式和设备');
    const hash = crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex');
    return this.scoped(principal, async (db) => {
      const space = await this.space(db, principal, spaceId, true);
      await this.assertDevice(db, principal, spaceId, deviceId);
      const previous = await db.query(
        'SELECT payload_hash FROM reminder_policy_operations WHERE account_id = $1 AND space_id = $2 AND operation_id = $3',
        [principal.accountId, spaceId, input.operationId]);
      if (previous.rowCount) {
        requireSync(previous.rows[0].payload_hash === hash, 'OPERATION_REUSED', '这个设置编号已用于其他内容');
        return { policy: await this.policyFor(db, principal, spaceId), replayed: true };
      }
      requireSync(Number(space.reminder_policy_version) === input.expectedVersion,
        'REMINDER_POLICY_CHANGED', '提醒设备设置已被其他设备修改，请刷新后重新选择');
      if (input.mode === 'single') {
        const target = await db.query(
          'SELECT 1 FROM devices WHERE account_id = $1 AND space_id = $2 AND id = $3 AND revoked_at IS NULL',
          [principal.accountId, spaceId, input.deviceId]);
        requireSync(target.rowCount === 1, 'REMINDER_DEVICE_UNAVAILABLE', '所选设备不可用或已撤销，请选择其他设备');
      }
      const version = Number(space.reminder_policy_version) + 1;
      requireSync(Number.isSafeInteger(version), 'REVISION_LIMIT', '设置版本超出当前协议范围');
      await db.query(
        `UPDATE spaces SET reminder_mode = $3, reminder_device_id = $4, reminder_policy_version = $5
         WHERE account_id = $1 AND id = $2`,
        [principal.accountId, spaceId, input.mode, input.deviceId, version]);
      const policy = await this.policyFor(db, principal, spaceId);
      await db.query(
        `INSERT INTO reminder_policy_operations (account_id, space_id, operation_id, payload_hash, policy)
         VALUES ($1, $2, $3, $4, $5::jsonb)`,
        [principal.accountId, spaceId, input.operationId, hash, JSON.stringify(policy)]);
      return { policy, replayed: false };
    });
  }

  async revokeDevice(principal, spaceId, deviceId) {
    return this.scoped(principal, async (db) => {
      await this.space(db, principal, spaceId, true);
      const result = await db.query(
        'UPDATE devices SET revoked_at = now() WHERE account_id = $1 AND space_id = $2 AND id = $3 RETURNING session_id',
        [principal.accountId, spaceId, deviceId]);
      requireSync(result.rowCount === 1, 'DEVICE_NOT_FOUND', '设备不存在或无权访问');
      await db.query(
        'INSERT INTO revoked_sessions (account_id, session_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [principal.accountId, result.rows[0].session_id]);
      await db.query(
        `UPDATE spaces SET reminder_policy_version = reminder_policy_version + 1
         WHERE account_id = $1 AND id = $2 AND reminder_device_id = $3`,
        [principal.accountId, spaceId, deviceId]);
      return { revoked: true };
    });
  }

  async logout(principal) {
    return this.scoped(principal, async (db) => {
      await db.query(
        `UPDATE spaces SET reminder_policy_version = reminder_policy_version + 1
         WHERE account_id = $1 AND reminder_device_id IN
         (SELECT id FROM devices WHERE account_id = $1 AND session_id = $2)`,
        [principal.accountId, principal.sessionId]);
      await db.query('INSERT INTO revoked_sessions (account_id, session_id) VALUES ($1, $2) ON CONFLICT DO NOTHING',
        [principal.accountId, principal.sessionId]);
      await db.query('UPDATE devices SET revoked_at = now() WHERE account_id = $1 AND session_id = $2',
        [principal.accountId, principal.sessionId]);
      return { revoked: true };
    });
  }

  async exportAccount(principal) {
    return this.scoped(principal, async (db) => {
      const account = await db.query(
        'SELECT account_id, issuer, subject, email, created_at FROM accounts WHERE account_id = $1',
        [principal.accountId]);
      requireSync(account.rowCount === 1, 'ACCOUNT_NOT_FOUND', '账号不存在');
      const profile = await db.query(
        `SELECT account_id, username, display_name, avatar_url, phone, email, timezone,
                email_verified_at, phone_verified_at, created_at, updated_at
         FROM account_profiles WHERE account_id = $1`,
        [principal.accountId]);
      const space = await db.query(
        'SELECT id, revision, created_at FROM spaces WHERE account_id = $1 ORDER BY created_at LIMIT 1',
        [principal.accountId]);
      requireSync(space.rowCount === 1, 'SPACE_NOT_FOUND', '资料空间不存在');
      const wechat = await db.query(
        `SELECT id, provider, wx_user_id, wx_openid, wx_unionid, wx_nickname, wx_avatar_url,
                created_at, updated_at
         FROM wechat_identities WHERE account_id = $1 ORDER BY created_at`,
        [principal.accountId]);
      const entities = await db.query(
        `SELECT table_name, entity_key, version, value, field_versions
         FROM sync_entities WHERE account_id = $1 AND space_id = $2
         ORDER BY table_name, entity_key`,
        [principal.accountId, space.rows[0].id]);
      return {
        format: 'bosstodo-account-export-v1',
        exportedAt: new Date().toISOString(),
        account: {
          accountId: account.rows[0].account_id,
          issuer: account.rows[0].issuer,
          subject: account.rows[0].subject,
          email: account.rows[0].email,
          createdAt: account.rows[0].created_at,
          spaceId: space.rows[0].id,
          revision: Number(space.rows[0].revision)
        },
        profile: profile.rows[0] || null,
        wechatIdentities: wechat.rows,
        records: entities.rows.map((row) => ({
          table: row.table_name,
          key: row.entity_key,
          version: Number(row.version),
          value: row.value,
          fieldVersions: row.field_versions
        }))
      };
    });
  }

  async referencePlans(db, principal, spaceId, entities, current) {
    return prepareReferences(entities, async (table, key) => {
      const value = current.get(recordId({ table, key }))?.value;
      if (value) return value;
      const history = await db.query(
        `SELECT record->'value' AS value
         FROM sync_operations, LATERAL jsonb_array_elements(records) AS record
         WHERE account_id = $1 AND space_id = $2
           AND record->>'table' = $3 AND record->>'key' = $4
           AND record->'value' <> 'null'::jsonb
         ORDER BY revision DESC LIMIT 1`,
        [principal.accountId, spaceId, table, key]);
      return history.rows[0]?.value || null;
    });
  }

  async push(principal, spaceId, deviceId, operation, proof, restoreGeneration = 0) {
    return this.scoped(principal, (db) =>
      this.pushInTransaction(db, principal, spaceId, deviceId, operation, proof, restoreGeneration));
  }

  // MCP writes share exactly the same validation, projection and history transaction.
  async pushInTransaction(db, principal, spaceId, deviceId, operation, proof, restoreGeneration = 0) {
    validateOperation(operation);
    requireSync(!operation.changes.some((change) => change.table === 'tasks'
      && change.after !== null && (change.after?.status === 'paused' || change.after?.status_before_done === 'paused')),
    'INVALID_TASK_STATE', '事项状态无效');
    const hash = crypto.createHash('sha256').update(JSON.stringify(operation)).digest('hex');
      const space = await this.space(db, principal, spaceId, true);
      await this.assertDevice(db, principal, spaceId, deviceId);
      this.assertRestoreGeneration(space, restoreGeneration);
      await assertHistory(db, principal, space, proof);
      const previous = await db.query(
        'SELECT * FROM sync_operations WHERE account_id = $1 AND space_id = $2 AND operation_id = $3',
        [principal.accountId, spaceId, operation.operationId]);
      if (previous.rowCount) {
        requireSync(previous.rows[0].payload_hash === hash, 'OPERATION_REUSED', '这个操作编号已用于不同内容，请重新生成变更');
        return { ok: true, revision: Number(previous.rows[0].revision),
          checkpoint: await checkpoint(db, principal.accountId, spaceId, Number(previous.rows[0].revision)),
          restoreGeneration: Number(space.restore_generation),
          records: receiptRecords(previous.rows[0].records, operation), replayed: true };
      }
      const storedConflict = await db.query(
        'SELECT operation_hash, device_id FROM sync_conflicts WHERE account_id = $1 AND space_id = $2 AND operation_id = $3',
        [principal.accountId, spaceId, operation.operationId]);
      requireSync(!storedConflict.rowCount || (storedConflict.rows[0].operation_hash === hash
        && storedConflict.rows[0].device_id === deviceId), 'OPERATION_REUSED', '冲突操作编号不能用于其他内容或设备');
      const current = await db.query('SELECT * FROM sync_entities WHERE account_id = $1 AND space_id = $2',
        [principal.accountId, spaceId]);
      const baseEntities = new Map(current.rows.map((row) => {
        const record = toRecord(row);
        return [recordId(record), record];
      }));
      const entities = new Map(baseEntities);
      const version = Number(space.revision) + 1;
      requireSync(Number.isSafeInteger(version), 'REVISION_LIMIT', '同步版本超出当前协议范围');
      const mergedRecords = [];
      const conflicts = [];
      for (const change of operation.changes) {
        const record = entities.get(recordId(change));
        requireSync(change.baseVersion <= Number(space.revision), 'FUTURE_VERSION', '客户端版本超出云端进度');
        requireSync(Object.values(change.fieldBaseVersions || {}).every((version) => version <= Number(space.revision)),
          'FUTURE_VERSION', '客户端字段版本超出云端进度');
        const result = mergeOrderedChange(change, record, operation);
        if (!result.ok) { conflicts.push(result.conflict); continue; }
        const merged = {
          table: change.table, key: change.key, value: result.value, version,
          fieldVersions: { ...record?.fieldVersions, ...Object.fromEntries(result.fields.map((field) => [field, version])) }
        };
        entities.set(recordId(change), merged);
        mergedRecords.push(merged);
      }
      if (!conflicts.length) {
        const issue = structureIssue(entities, operation, new Set(), baseEntities);
        if (issue) {
          const anchor = issue.code !== 'DEPENDENCY_CYCLE' ? operation.changes[0]
            : operation.changes.find((change) => change.table === 'task_dependencies'
              || (change.table === 'tasks' && change.before?.parent_task_id !== change.after?.parent_task_id));
          requireSync(anchor, 'DEPENDENCY_CYCLE', '任务关系形成循环，请核对事项层级和前置关系');
          conflicts.push({ table: anchor.table, key: anchor.key, fields: ['__structure__'], code: issue.code });
        }
      }
      if (conflicts.length) {
        await db.query(
          `INSERT INTO sync_conflicts (account_id, space_id, operation_id, details, operation_payload, device_id, operation_hash)
           VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6, $7)
           ON CONFLICT (account_id, space_id, operation_id) DO UPDATE SET details = excluded.details
           WHERE sync_conflicts.operation_payload = excluded.operation_payload
             AND sync_conflicts.device_id = excluded.device_id`,
          [principal.accountId, spaceId, operation.operationId, JSON.stringify(conflicts), JSON.stringify(operation), deviceId, hash]);
        return { ok: false, code: 'SYNC_CONFLICT', conflicts };
      }
      for (const record of mergedRecords) {
        await db.query(
          `INSERT INTO sync_entities (account_id, space_id, table_name, entity_key, version, value, field_versions)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)
           ON CONFLICT (account_id, space_id, table_name, entity_key)
           DO UPDATE SET version = excluded.version, value = excluded.value, field_versions = excluded.field_versions`,
          [principal.accountId, spaceId, record.table, record.key, version,
            record.value === null ? null : JSON.stringify(record.value), JSON.stringify(record.fieldVersions)]);
      }
      await this.projectRecords(db, principal.accountId, spaceId, mergedRecords, version);
      await db.query(
        'UPDATE spaces SET revision = $3, projection_revision = $3 WHERE account_id = $1 AND id = $2',
        [principal.accountId, spaceId, version]);
      await db.query(
        `INSERT INTO sync_operations (account_id, space_id, operation_id, device_id, payload_hash, revision, records)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
        [principal.accountId, spaceId, operation.operationId, deviceId, hash, version, JSON.stringify(mergedRecords)]);
      const proofResult = await appendHistory(db, principal.accountId, spaceId, version, operation.operationId, mergedRecords);
      return { ok: true, revision: version, restoreGeneration: Number(space.restore_generation),
        checkpoint: proofResult, records: mergedRecords, replayed: false };
  }

  async conflictOperation(db, principal, spaceId, deviceId, operationId) {
    const result = await db.query(
      'SELECT * FROM sync_conflicts WHERE account_id = $1 AND space_id = $2 AND operation_id = $3',
      [principal.accountId, spaceId, operationId]);
    const row = result.rows[0];
    requireSync(row?.operation_payload && row.device_id === deviceId,
      'CONFLICT_NOT_FOUND', '这项冲突不存在或不属于当前设备，请重新同步');
    return row;
  }

  async previewConflict(principal, spaceId, deviceId, operationId, proof, restoreGeneration = 0) {
    return this.scoped(principal, async (db) => {
      const space = await this.space(db, principal, spaceId, true);
      await this.assertDevice(db, principal, spaceId, deviceId);
      this.assertRestoreGeneration(space, restoreGeneration);
      await assertHistory(db, principal, space, proof);
      const row = await this.conflictOperation(db, principal, spaceId, deviceId, operationId);
      requireSync(!row.resolved_at, 'CONFLICT_RESOLVED', '这项冲突已处理，请重新同步');
      const result = await db.query('SELECT * FROM sync_entities WHERE account_id = $1 AND space_id = $2',
        [principal.accountId, spaceId]);
      const entities = new Map(result.rows.map((item) => {
        const record = toRecord(item);
        return [recordId(record), record];
      }));
      const preview = conflictPreview(row.operation_payload, entities, Number(space.revision));
      let structure = null;
      if (preview.changes.every((change) => !change.conflicts.length)) {
        const candidate = new Map(entities);
        for (const change of row.operation_payload.changes) {
          candidate.set(recordId(change), { table: change.table, key: change.key,
            value: mergeOrderedChange(change, entities.get(recordId(change)), row.operation_payload).value });
        }
        structure = structureIssue(candidate, row.operation_payload, new Set(), entities);
        if (structure?.code === 'MISSING_REFERENCES') {
          structure = (await this.referencePlans(db, principal, spaceId, candidate, entities)).view;
        }
      }
      return { ...preview, structure };
    });
  }

  async resolveConflict(principal, spaceId, deviceId, input, proof, restoreGeneration = 0) {
    requireSync(input && typeof input.operationId === 'string'
      && typeof input.resolutionId === 'string' && /^[a-zA-Z0-9_-]{16,100}$/.test(input.resolutionId)
      && Number.isSafeInteger(input.revision) && input.revision >= 0 && Array.isArray(input.choices),
    'INVALID_RESOLUTION', '冲突处理内容无效，请重新查看差异');
    const hash = crypto.createHash('sha256').update(JSON.stringify(input)).digest('hex');
    return this.scoped(principal, async (db) => {
      const space = await this.space(db, principal, spaceId, true);
      await this.assertDevice(db, principal, spaceId, deviceId);
      this.assertRestoreGeneration(space, restoreGeneration);
      await assertHistory(db, principal, space, proof);
      const row = await this.conflictOperation(db, principal, spaceId, deviceId, input.operationId);
      const operation = row.operation_payload;
      const previous = await db.query(
        'SELECT * FROM sync_operations WHERE account_id = $1 AND space_id = $2 AND operation_id = $3',
        [principal.accountId, spaceId, input.operationId]);
      if (previous.rowCount) {
        requireSync(row.resolution_id === input.resolutionId && row.resolution_hash === hash,
          'RESOLUTION_REUSED', '这项冲突已经按另一份选择处理，请重新同步');
        return { ok: true, records: receiptRecords(previous.rows[0].records, operation),
          checkpoint: await checkpoint(db, principal.accountId, spaceId, Number(previous.rows[0].revision)),
          revision: Number(previous.rows[0].revision), replayed: true };
      }
      requireSync(Number(space.revision) === input.revision,
        'CONFLICT_PREVIEW_CHANGED', '云端资料又有更新，请刷新差异后重新选择');
      const current = await db.query('SELECT * FROM sync_entities WHERE account_id = $1 AND space_id = $2',
        [principal.accountId, spaceId]);
      const entities = new Map(current.rows.map((item) => {
        const record = toRecord(item);
        return [recordId(record), record];
      }));
      const preview = conflictPreview(operation, entities, Number(space.revision));
      const beforeResolution = new Map(entities);
      const choices = new Map();
      for (const choice of input.choices) {
        requireSync(choice && typeof choice.table === 'string' && typeof choice.key === 'string'
          && ['local', 'remote'].includes(choice.side) && !choices.has(recordId(choice)),
        'INVALID_RESOLUTION', '每项冲突需要且只能选择一个保留方案');
        choices.set(recordId(choice), choice.side);
      }
      const version = Number(space.revision) + 1;
      requireSync(Number.isSafeInteger(version), 'REVISION_LIMIT', '同步版本超出当前协议范围');
      const records = [];
      for (const change of operation.changes) {
        const id = recordId(change);
        const currentRecord = entities.get(id);
        const merged = mergeOrderedChange(change, currentRecord, operation);
        let value = merged.value;
        if (!merged.ok) {
          const side = choices.get(id);
          requireSync(side, 'INCOMPLETE_RESOLUTION', '请为每项冲突选择保留内容');
          choices.delete(id);
          if (merged.conflict.fields.includes('__record__')) {
            value = side === 'local' ? change.after : currentRecord?.value || null;
          } else {
            value = { ...currentRecord.value };
            for (const field of changedFields(change.before, change.after)) {
              if (side === 'local' || !merged.conflict.fields.includes(field)) value[field] = change.after[field];
            }
            if (side === 'local') {
              for (const field of merged.conflict.fields) value[field] = change.after[field];
            }
            if (Object.hasOwn(value, 'updated_at')) value.updated_at = new Date().toISOString();
          }
        }
        const fields = changedFields(currentRecord?.value || null, value);
        const record = {
          table: change.table, key: change.key, value, version,
          fieldVersions: { ...currentRecord?.fieldVersions, ...Object.fromEntries(fields.map((field) => [field, version])) }
        };
        entities.set(id, record);
        records.push(record);
      }
      requireSync(choices.size === 0, 'INVALID_RESOLUTION', '选择中包含不属于当前预览的冲突');
      let restoredIds = new Set();
      if (input.referenceChoices?.length) {
        const prepared = await this.referencePlans(db, principal, spaceId, entities, beforeResolution);
        restoredIds = applyReferenceChoices(entities, records, input.referenceChoices, prepared, version);
      }
      if (input.orderingChoices?.length) {
        applyOrderingChoices(entities, records, input.orderingChoices, operation, beforeResolution, version);
      }
      removeRelations(entities, records, input.removeRelations || [], version);
      if (input.stateChoices?.length) applyTaskStateChoices(entities, records, input.stateChoices, version);
      {
        let structure = structureIssue(entities, operation, restoredIds, beforeResolution, Boolean(input.orderingChoices?.length));
        if (structure) {
          requireSync(input.choices.length || input.referenceChoices?.length || input.removeRelations?.length
            || input.stateChoices?.length || input.orderingChoices?.length,
          structure.code, '请先核对并选择整组事项的处理方案');
          requireSync(!(structure.code === 'DEPENDENCY_CYCLE' && input.removeRelations?.length),
            'DEPENDENCY_CYCLE', '所选关系尚未解除全部循环，请重新核对');
          requireSync(!(structure.code === 'TASK_STATE_CONFLICT' && input.stateChoices?.length),
            'TASK_STATE_CONFLICT', '所选方案尚未解决所有主事项与子事项的状态差异');
          if (structure.code === 'MISSING_REFERENCES') {
            structure = (await this.referencePlans(db, principal, spaceId, entities, beforeResolution)).view;
          }
          return { ok: false, code: 'STRUCTURE_REVIEW_REQUIRED',
            review: { ...preview, structure, selectedChoices: input.choices, selectedReferenceChoices: input.referenceChoices || [],
              selectedRemoveRelations: input.removeRelations || [], selectedStateChoices: input.stateChoices || [],
              selectedOrderingChoices: input.orderingChoices || [] } };
        }
      }
      // All related records still commit as one operation; invalid mixed choices roll back.
      validateGraph([...entities.values()]);
      for (const record of records) {
        await db.query(
          `INSERT INTO sync_entities (account_id, space_id, table_name, entity_key, version, value, field_versions)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7::jsonb)
           ON CONFLICT (account_id, space_id, table_name, entity_key) DO UPDATE
           SET version = excluded.version, value = excluded.value, field_versions = excluded.field_versions`,
          [principal.accountId, spaceId, record.table, record.key, version,
            record.value === null ? null : JSON.stringify(record.value), JSON.stringify(record.fieldVersions)]);
      }
      await this.projectRecords(db, principal.accountId, spaceId, records, version);
      await db.query(
        'UPDATE spaces SET revision = $3, projection_revision = $3 WHERE account_id = $1 AND id = $2',
        [principal.accountId, spaceId, version]);
      await db.query(
        `INSERT INTO sync_operations (account_id, space_id, operation_id, device_id, payload_hash, revision, records)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)`,
        [principal.accountId, spaceId, operation.operationId, deviceId, row.operation_hash, version, JSON.stringify(records)]);
      await db.query(
        `UPDATE sync_conflicts SET resolved_at = now(), resolution_id = $4, resolution_hash = $5
         WHERE account_id = $1 AND space_id = $2 AND operation_id = $3`,
        [principal.accountId, spaceId, operation.operationId, input.resolutionId, hash]);
      const proofResult = await appendHistory(db, principal.accountId, spaceId, version, operation.operationId, records);
      return { ok: true, records: receiptRecords(records, operation), checkpoint: proofResult, revision: version, replayed: false };
    });
  }

  async pull(principal, spaceId, deviceId, cursor, through, proof, restoreGeneration = 0) {
    requireSync(Number.isSafeInteger(cursor) && cursor >= 0, 'INVALID_CURSOR', '同步游标无效');
    return this.scoped(principal, async (db) => {
      const space = await this.space(db, principal, spaceId, true);
      await this.assertDevice(db, principal, spaceId, deviceId);
      this.assertRestoreGeneration(space, restoreGeneration);
      await assertHistory(db, principal, space, proof);
      requireSync(cursor <= Number(space.revision), 'CURSOR_AHEAD', '本机同步进度超过服务器，需要恢复核验');
      const targetRevision = through ?? Number(space.revision);
      requireSync(Number.isSafeInteger(targetRevision) && targetRevision >= cursor && targetRevision <= Number(space.revision),
        'INVALID_CURSOR', '下载目标版本无效');
      const result = await db.query(
        `SELECT revision, records FROM sync_operations WHERE account_id = $1 AND space_id = $2 AND revision > $3 AND revision <= $4
         ORDER BY revision LIMIT 50`, [principal.accountId, spaceId, cursor, targetRevision]);
      const nextCursor = result.rowCount ? Number(result.rows.at(-1).revision) : cursor;
      return {
        protocolVersion: PROTOCOL_VERSION, cursor: nextCursor, targetRevision,
        restoreGeneration: Number(space.restore_generation),
        checkpoint: await checkpoint(db, principal.accountId, spaceId, nextCursor),
        hasMore: nextCursor < targetRevision,
        batches: result.rows.map((row) => ({ revision: Number(row.revision), records: row.records }))
      };
    });
  }
}

module.exports = CloudSyncService;
