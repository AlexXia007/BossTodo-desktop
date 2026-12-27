const crypto = require('node:crypto');
const CloudSyncService = require('../sync-service');
const { checkpoint } = require('../sync-history');
const { PROTOCOL_VERSION, requireSync } = require('@bosstodo/sync-contract');
const { changeReminder } = require('./action');
const {
  iso,
  normalizeReminderRow,
  payloadHash,
  stableReceiptId
} = require('./ids');

function fail(code, message, statusCode = 400) {
  return Object.assign(new Error(message), { code, statusCode });
}

function assertString(value, code, message, { min = 1, max = 256, pattern } = {}) {
  if (typeof value !== 'string' || value.length < min || value.length > max
    || (pattern && !pattern.test(value))) throw fail(code, message);
  return value;
}

function jsonValue(value, code, message, maxBytes = 32 * 1024) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw fail(code, message);
  let encoded;
  try { encoded = JSON.stringify(value); } catch { throw fail(code, message); }
  if (Buffer.byteLength(encoded, 'utf8') > maxBytes) throw fail(code, message);
  return value;
}

function asDate(value, code, message) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) throw fail(code, message);
  return date;
}

function nowFrom(clock) {
  return asDate(clock(), 'CLOCK_INVALID', '提醒时钟无效');
}

function clone(value) {
  return value === undefined ? value : structuredClone(value);
}

function publicSubscription(row) {
  return {
    accountId: row.account_id,
    spaceId: row.space_id,
    subscriptionId: row.subscription_id,
    deviceId: row.device_id,
    channel: row.channel,
    metadata: clone(row.metadata || {}),
    status: row.status,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    revokedAt: iso(row.revoked_at)
  };
}

function publicDelivery(row) {
  const source = row.source ? normalizeReminderRow(row.source) : null;
  return {
    accountId: row.account_id,
    spaceId: row.space_id,
    deliveryId: row.delivery_id,
    occurrenceId: row.occurrence_id,
    reminderId: row.reminder_id,
    subscriptionId: row.subscription_id,
    deviceId: row.device_id,
    channel: row.channel,
    state: row.state,
    attempts: Number(row.attempts),
    nextAttemptAt: iso(row.next_attempt_at),
    snoozedUntil: iso(row.snoozed_until),
    deliveredAt: iso(row.delivered_at),
    acknowledgedAt: iso(row.acknowledged_at),
    resolvedAt: iso(row.resolved_at),
    lastError: row.last_error || '',
    providerReceipt: clone(row.provider_receipt),
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
    reminder: source ? {
      id: source.id,
      taskId: source.task_id,
      remindAt: source.remind_at,
      rule: source.rule,
      kind: source.kind,
      message: source.message,
      reason: source.reason,
      nextAction: source.next_action,
      suggestedFollowups: source.suggested_followups,
      status: source.status,
      resolvedAt: source.resolved_at,
      resolvedAction: source.resolved_action,
      resolutionNote: source.resolution_note
    } : null
  };
}

class CloudReminderStore {
  static async assertAgentAcknowledgement(db, principal, spaceId, reminderId) {
    const result = await db.query(`SELECT 1 FROM cloud_reminder_deliveries d JOIN cloud_reminder_occurrences o
      ON o.account_id=d.account_id AND o.space_id=d.space_id AND o.occurrence_id=d.occurrence_id
      WHERE d.account_id=$1 AND d.space_id=$2 AND o.reminder_id=$3 AND d.state IN ('delivered','acknowledged')`,
    [principal.accountId,spaceId,reminderId]);
    if (!result.rowCount) throw fail('REMINDER_NOT_DELIVERED', '提醒尚未送达，不能确认收悉', 409);
  }

  static async recordAgentAction(db, principal, spaceId, input) {
    const { reminderId, action, followupAt, note, idempotencyKey, deviceId, now } = input;
    const state = { resolve:'resolved', snooze:'snoozed', acknowledge:'acknowledged' }[action];
    const selected = (await db.query(`SELECT d.delivery_id,d.occurrence_id FROM cloud_reminder_deliveries d
      JOIN cloud_reminder_occurrences o ON o.account_id=d.account_id AND o.space_id=d.space_id AND o.occurrence_id=d.occurrence_id
      WHERE d.account_id=$1 AND d.space_id=$2 AND o.reminder_id=$3
        AND d.state IN ('scheduled','dispatching','delivered','acknowledged','snoozed')
        AND ($4 <> 'acknowledge' OR d.state IN ('delivered','acknowledged')) FOR UPDATE OF d,o`,
    [principal.accountId,spaceId,reminderId,action])).rows;
    const receiptIds = [];
    for (const delivery of selected) {
      await db.query(`UPDATE cloud_reminder_deliveries SET state=$4,lease_owner=NULL,lease_expires_at=NULL,
        acknowledged_at=CASE WHEN $4='acknowledged' THEN COALESCE(acknowledged_at,$5) ELSE acknowledged_at END,
        resolved_at=CASE WHEN $4='resolved' THEN COALESCE(resolved_at,$5) ELSE resolved_at END,
        snoozed_until=CASE WHEN $4='snoozed' THEN $6::timestamptz ELSE NULL END,
        next_attempt_at=CASE WHEN $4='snoozed' THEN $6::timestamptz ELSE next_attempt_at END,updated_at=$5
        WHERE account_id=$1 AND space_id=$2 AND delivery_id=$3`,
      [principal.accountId,spaceId,delivery.delivery_id,state,now,followupAt || null]);
      if (action === 'resolve') await db.query(`UPDATE cloud_reminder_occurrences SET state='resolved',updated_at=$4
        WHERE account_id=$1 AND space_id=$2 AND occurrence_id=$3`,[principal.accountId,spaceId,delivery.occurrence_id,now]);
      const key = `agent_${payloadHash([idempotencyKey,delivery.delivery_id])}`;
      const receiptId = stableReceiptId({ accountId:principal.accountId,spaceId,kind:'action',idempotencyKey:key });
      const result = { reminderId,deliveryId:delivery.delivery_id,action,state };
      await db.query(`INSERT INTO cloud_reminder_receipts(receipt_id,account_id,space_id,delivery_id,kind,idempotency_key,payload_hash,action,payload,result)
        VALUES($1,$2,$3,$4,'action',$5,$6,$7,$8::jsonb,$9::jsonb)`,
      [receiptId,principal.accountId,spaceId,delivery.delivery_id,key,payloadHash(input),action,JSON.stringify({deviceId,note,followupAt}),JSON.stringify(result)]);
      receiptIds.push(receiptId);
    }
    return { action,state,receiptIds };
  }

  constructor(pool, { clock = () => new Date() } = {}) {
    this.pool = pool;
    this.clock = clock;
    this.sync = new CloudSyncService(pool);
  }

  async withAccount(principal, callback, { allowInactiveAccount = false } = {}) {
    if (!principal || typeof principal.accountId !== 'string' || typeof principal.sessionId !== 'string') {
      throw fail('AUTH_REQUIRED', '需要有效的账号会话', 401);
    }
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('bosstodo.account_id', $1, true)", [principal.accountId]);
      await client.query("SET LOCAL statement_timeout = '15s'");
      const revoked = await client.query(
        'SELECT 1 FROM revoked_sessions WHERE account_id = $1 AND session_id = $2',
        [principal.accountId, principal.sessionId]
      );
      if (revoked.rowCount) throw fail('SESSION_REVOKED', '此设备会话已撤销，请重新登录', 401);
      const account = await client.query('SELECT status FROM accounts WHERE account_id = $1', [principal.accountId]);
      if (account.rowCount && !allowInactiveAccount && account.rows[0].status !== 'active') {
        throw fail('ACCOUNT_FROZEN', '账号当前不可进行此操作', 403);
      }
      const result = await callback(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async withWorker(callback) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query("SELECT set_config('bosstodo.account_id', '', true)");
      await client.query("SELECT set_config('bosstodo.worker', 'true', true)");
      await client.query("SET LOCAL statement_timeout = '15s'");
      const result = await callback(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  async space(db, accountId, spaceId, lock = false) {
    const result = await db.query(
      `SELECT * FROM spaces WHERE account_id = $1 AND id = $2${lock ? ' FOR UPDATE' : ''}`,
      [accountId, spaceId]
    );
    if (!result.rowCount) throw fail('SPACE_NOT_FOUND', '资料空间不存在或无权访问', 404);
    return result.rows[0];
  }

  async assertDevice(db, principal, spaceId, deviceId) {
    assertString(deviceId, 'INVALID_DEVICE', '设备标识无效', { min: 8, max: 100, pattern: /^[a-zA-Z0-9_-]+$/ });
    await this.space(db, principal.accountId, spaceId);
    const result = await db.query(
      `SELECT id FROM devices
       WHERE account_id = $1 AND space_id = $2 AND id = $3
         AND session_id = $4 AND revoked_at IS NULL`,
      [principal.accountId, spaceId, deviceId, principal.sessionId]
    );
    if (!result.rowCount) throw fail('DEVICE_UNAUTHORIZED', '设备未授权或已被撤销', 403);
  }

  async subscribe(principal, spaceId, input = {}) {
    const deviceId = assertString(input.deviceId, 'INVALID_SUBSCRIPTION', '提醒设备无效', {
      min: 8, max: 100, pattern: /^[a-zA-Z0-9_-]+$/
    });
    const channel = assertString(input.channel || 'push-test', 'INVALID_SUBSCRIPTION', '提醒通道无效', {
      min: 1, max: 40, pattern: /^[a-zA-Z0-9_-]+$/
    });
    const targetKey = assertString(input.targetKey, 'INVALID_SUBSCRIPTION', '提醒目标无效', { max: 512 });
    const metadata = jsonValue(input.metadata || {}, 'INVALID_SUBSCRIPTION', '提醒订阅附加信息无效');
    const subscriptionId = input.subscriptionId === undefined
      ? crypto.randomUUID()
      : assertString(input.subscriptionId, 'INVALID_SUBSCRIPTION', '提醒订阅编号无效', {
        min: 8, max: 128, pattern: /^[a-zA-Z0-9_-]+$/
      });
    return this.withAccount(principal, async (db) => {
      await this.assertDevice(db, principal, spaceId, deviceId);
      let existing = await db.query(
        `SELECT * FROM cloud_reminder_subscriptions
         WHERE account_id = $1 AND space_id = $2 AND subscription_id = $3
         FOR UPDATE`,
        [principal.accountId, spaceId, subscriptionId]
      );
      if (existing.rowCount && existing.rows[0].device_id !== deviceId) {
        throw fail('SUBSCRIPTION_SCOPE_MISMATCH', '提醒订阅不属于当前设备', 403);
      }
      if (!existing.rowCount) {
        existing = await db.query(
          `SELECT * FROM cloud_reminder_subscriptions
           WHERE account_id = $1 AND space_id = $2 AND device_id = $3
             AND channel = $4 AND target_key = $5
           FOR UPDATE`,
          [principal.accountId, spaceId, deviceId, channel, targetKey]
        );
      }
      if (existing.rowCount) {
        const row = await db.query(
          `UPDATE cloud_reminder_subscriptions
           SET channel = $4, target_key = $5, metadata = $6::jsonb,
               status = 'active', revoked_at = NULL, updated_at = now()
           WHERE account_id = $1 AND space_id = $2 AND subscription_id = $3
           RETURNING *`,
          [principal.accountId, spaceId, existing.rows[0].subscription_id, channel, targetKey, JSON.stringify(metadata)]
        );
        return { subscription: publicSubscription(row.rows[0]), replayed: true };
      }
      const result = await db.query(
        `INSERT INTO cloud_reminder_subscriptions
          (account_id, space_id, subscription_id, device_id, channel, target_key, metadata)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         RETURNING *`,
        [principal.accountId, spaceId, subscriptionId, deviceId, channel, targetKey, JSON.stringify(metadata)]
      );
      return { subscription: publicSubscription(result.rows[0]), replayed: false };
    });
  }

  async subscriptions(principal, spaceId, deviceId) {
    return this.withAccount(principal, async (db) => {
      if (deviceId) await this.assertDevice(db, principal, spaceId, deviceId);
      const result = await db.query(
        `SELECT * FROM cloud_reminder_subscriptions
         WHERE account_id = $1 AND space_id = $2
           AND ($3::text IS NULL OR device_id = $3)
         ORDER BY created_at DESC`,
        [principal.accountId, spaceId, deviceId || null]
      );
      return { subscriptions: result.rows.map(publicSubscription) };
    });
  }

  async revokeSubscription(principal, spaceId, subscriptionId, deviceId) {
    assertString(subscriptionId, 'INVALID_SUBSCRIPTION', '提醒订阅编号无效', {
      min: 8, max: 128, pattern: /^[a-zA-Z0-9_-]+$/
    });
    return this.withAccount(principal, async (db) => {
      await this.assertDevice(db, principal, spaceId, deviceId);
      const result = await db.query(
        `UPDATE cloud_reminder_subscriptions
         SET status = 'revoked', revoked_at = COALESCE(revoked_at, now()), updated_at = now()
         WHERE account_id = $1 AND space_id = $2 AND subscription_id = $3 AND device_id = $4
         RETURNING *`,
        [principal.accountId, spaceId, subscriptionId, deviceId]
      );
      if (!result.rowCount) throw fail('SUBSCRIPTION_NOT_FOUND', '提醒订阅不存在或不属于当前设备', 404);
      return { subscription: publicSubscription(result.rows[0]), revoked: true };
    });
  }

  async deliveries(principal, spaceId, deviceId, { state, limit = 50 } = {}) {
    const boundedLimit = Number.isSafeInteger(limit) ? Math.min(Math.max(limit, 1), 200) : 50;
    return this.withAccount(principal, async (db) => {
      await this.assertDevice(db, principal, spaceId, deviceId);
      const result = await db.query(
        `SELECT d.*, o.reminder_id, o.source, s.device_id, s.channel
         FROM cloud_reminder_deliveries d
         JOIN cloud_reminder_occurrences o
           ON o.account_id = d.account_id AND o.space_id = d.space_id AND o.occurrence_id = d.occurrence_id
         JOIN cloud_reminder_subscriptions s
           ON s.account_id = d.account_id AND s.space_id = d.space_id AND s.subscription_id = d.subscription_id
         WHERE d.account_id = $1 AND d.space_id = $2 AND s.device_id = $3
           AND ($4::text IS NULL OR d.state = $4)
         ORDER BY d.next_attempt_at, d.created_at
         LIMIT $5`,
        [principal.accountId, spaceId, deviceId, state || null, boundedLimit]
      );
      return { deliveries: result.rows.map(publicDelivery) };
    });
  }

  async delivery(principal, spaceId, deliveryId, deviceId) {
    assertString(deliveryId, 'INVALID_DELIVERY', '提醒投递编号无效', {
      min: 8, max: 128, pattern: /^[a-zA-Z0-9_-]+$/
    });
    return this.withAccount(principal, async (db) => {
      await this.assertDevice(db, principal, spaceId, deviceId);
      const result = await db.query(
        `SELECT d.*, o.reminder_id, o.source, s.device_id, s.channel
         FROM cloud_reminder_deliveries d
         JOIN cloud_reminder_occurrences o
           ON o.account_id = d.account_id AND o.space_id = d.space_id AND o.occurrence_id = d.occurrence_id
         JOIN cloud_reminder_subscriptions s
           ON s.account_id = d.account_id AND s.space_id = d.space_id AND s.subscription_id = d.subscription_id
         WHERE d.account_id = $1 AND d.space_id = $2 AND d.delivery_id = $3 AND s.device_id = $4`,
        [principal.accountId, spaceId, deliveryId, deviceId]
      );
      if (!result.rowCount) throw fail('DELIVERY_NOT_FOUND', '提醒投递不存在或不属于当前设备', 404);
      return { delivery: publicDelivery(result.rows[0]) };
    });
  }

  async action(principal, spaceId, deliveryId, input = {}) {
    const action = assertString(input.action, 'INVALID_REMINDER_ACTION', '提醒动作无效', {
      min: 1, max: 20, pattern: /^(acknowledge|snooze|resolve)$/
    });
    const deviceId = assertString(input.deviceId, 'INVALID_REMINDER_ACTION', '提醒设备无效', {
      min: 8, max: 100, pattern: /^[a-zA-Z0-9_-]+$/
    });
    const idempotencyKey = assertString(input.idempotencyKey, 'INVALID_REMINDER_ACTION', '提醒动作编号无效', {
      min: 8, max: 160, pattern: /^[a-zA-Z0-9_-]+$/
    });
    const note = input.note === undefined ? '' : assertString(input.note, 'INVALID_REMINDER_ACTION', '提醒备注无效', { max: 2000, min: 0 });
    const snoozeUntil = input.snoozeUntil === undefined || input.snoozeUntil === null
      ? null : asDate(input.snoozeUntil, 'INVALID_REMINDER_ACTION', '稍后提醒时间无效');
    const requestHash = payloadHash({ deliveryId, action, deviceId, snoozeUntil: iso(snoozeUntil), note });
    return this.withAccount(principal, async (db) => {
      const space = await this.space(db, principal.accountId, spaceId, true);
      await this.assertDevice(db, principal, spaceId, deviceId);
      const existingReceipt = await db.query(
        `SELECT payload_hash, result FROM cloud_reminder_receipts
         WHERE account_id = $1 AND space_id = $2 AND kind = 'action' AND idempotency_key = $3`,
        [principal.accountId, spaceId, idempotencyKey]
      );
      if (existingReceipt.rowCount) {
        if (existingReceipt.rows[0].payload_hash !== requestHash) {
          throw fail('REMINDER_ACTION_REUSED', '提醒动作编号已用于其他内容', 409);
        }
        return { ...clone(existingReceipt.rows[0].result), replayed: true };
      }
      const selected = await db.query(
        `SELECT d.*, o.reminder_id, o.source, o.state AS occurrence_state, s.device_id, s.channel
         FROM cloud_reminder_deliveries d
         JOIN cloud_reminder_occurrences o
           ON o.account_id = d.account_id AND o.space_id = d.space_id AND o.occurrence_id = d.occurrence_id
         JOIN cloud_reminder_subscriptions s
           ON s.account_id = d.account_id AND s.space_id = d.space_id AND s.subscription_id = d.subscription_id
         WHERE d.account_id = $1 AND d.space_id = $2 AND d.delivery_id = $3 AND s.device_id = $4
         FOR UPDATE OF d, o`,
        [principal.accountId, spaceId, deliveryId, deviceId]
      );
      if (!selected.rowCount) throw fail('DELIVERY_NOT_FOUND', '提醒投递不存在或不属于当前设备', 404);
      const row = selected.rows[0];
      const now = nowFrom(this.clock);
      if (action === 'snooze') {
        if (!snoozeUntil || snoozeUntil <= now) throw fail('INVALID_REMINDER_ACTION', '稍后提醒时间必须晚于当前时间');
      } else if (snoozeUntil) {
        throw fail('INVALID_REMINDER_ACTION', '此提醒动作不接受稍后提醒时间');
      }
      const activeStates = new Set(['scheduled', 'dispatching', 'delivered', 'acknowledged', 'snoozed']);
      if (!activeStates.has(row.state)) throw fail('REMINDER_ALREADY_RESOLVED', '提醒已经处理过，不能重复操作', 409);
      let nextState = row.state;
      if (action === 'acknowledge') {
        if (!['delivered', 'acknowledged'].includes(row.state)) {
          throw fail('REMINDER_NOT_DELIVERED', '提醒尚未送达，不能确认收悉', 409);
        }
        nextState = 'acknowledged';
      } else if (action === 'snooze') {
        if (!['delivered', 'acknowledged', 'snoozed'].includes(row.state)) {
          throw fail('REMINDER_NOT_DELIVERED', '提醒尚未送达，不能稍后提醒', 409);
        }
        nextState = 'snoozed';
      } else {
        nextState = 'resolved';
      }

      if (action === 'resolve') {
        await db.query(
          `UPDATE cloud_reminder_deliveries
           SET state = 'resolved', resolved_at = COALESCE(resolved_at, $4),
               lease_owner = NULL, lease_expires_at = NULL, snoozed_until = NULL, updated_at = $4
           WHERE account_id = $1 AND space_id = $2 AND occurrence_id = $3
             AND state <> 'cancelled'`,
          [principal.accountId, spaceId, row.occurrence_id, now]
        );
        await db.query(
          `UPDATE cloud_reminder_occurrences
           SET state = 'resolved', updated_at = $4
           WHERE account_id = $1 AND space_id = $2 AND occurrence_id = $3`,
          [principal.accountId, spaceId, row.occurrence_id, now]
        );
      } else if (action === 'snooze') {
        await db.query(
          `UPDATE cloud_reminder_deliveries
           SET state = 'snoozed', snoozed_until = $4, next_attempt_at = $4,
               lease_owner = NULL, lease_expires_at = NULL, updated_at = $5
           WHERE account_id = $1 AND space_id = $2 AND delivery_id = $3`,
          [principal.accountId, spaceId, deliveryId, snoozeUntil, now]
        );
      } else {
        await db.query(
          `UPDATE cloud_reminder_deliveries
           SET state = 'acknowledged', acknowledged_at = COALESCE(acknowledged_at, $4),
               lease_owner = NULL, lease_expires_at = NULL, updated_at = $4
           WHERE account_id = $1 AND space_id = $2 AND delivery_id = $3`,
          [principal.accountId, spaceId, deliveryId, now]
        );
      }

      let syncRecord = null;
      let syncChange = null;
      if (action === 'resolve' || action === 'snooze') {
        const entity = (await db.query(`SELECT value,version FROM sync_entities WHERE account_id=$1 AND space_id=$2
          AND table_name='task_reminders' AND entity_key=$3`, [principal.accountId,spaceId,JSON.stringify([row.reminder_id])])).rows[0];
        if (!entity?.value || entity.value.status !== 'scheduled'
          || Date.parse(entity.value.remind_at) !== Date.parse(row.source.remind_at)) throw fail('REMINDER_CHANGED','提醒已改期或处理，请刷新后重试',409);
        const before = entity.value;
        const after = changeReminder(before,action,{now,followupAt:iso(snoozeUntil),note});
        const key = JSON.stringify([before.id]);
        const baseVersion = Number(entity.version);
        syncRecord = { table: 'task_reminders', key, value: after };
        syncChange = { table: 'task_reminders', key, before, after, baseVersion };
      }
      let syncResult = null;
      if (syncChange) {
        syncResult = await this.sync.pushInTransaction(db,principal,spaceId,deviceId,
          {protocolVersion:PROTOCOL_VERSION,operationId:crypto.randomUUID(),changes:[syncChange]},
          await checkpoint(db,principal.accountId,spaceId,Number(space.revision)),Number(space.restore_generation));
        if (!syncResult.ok) throw fail('SYNC_CONFLICT','提醒处理与其他设备修改冲突',409);
      }
      const receiptId = stableReceiptId({
        accountId: principal.accountId, spaceId, kind: 'action', idempotencyKey
      });
      const result = {
        ok: true,
        receiptId,
        deliveryId,
        occurrenceId: row.occurrence_id,
        reminderId: row.reminder_id,
        action,
        state: nextState,
        snoozedUntil: iso(snoozeUntil),
        syncRecord,
        syncChange,
        revision: syncResult?.revision,
        replayed: false
      };
      await db.query(
        `INSERT INTO cloud_reminder_receipts
          (receipt_id, account_id, space_id, delivery_id, kind, idempotency_key, payload_hash, action, payload, result)
         VALUES ($1, $2, $3, $4, 'action', $5, $6, $7, $8::jsonb, $9::jsonb)`,
        [receiptId, principal.accountId, spaceId, deliveryId, idempotencyKey, requestHash, action,
          JSON.stringify({ deviceId, snoozeUntil: iso(snoozeUntil), note }), JSON.stringify(result)]
      );
      return result;
    });
  }

  async receipt(principal, spaceId, receiptId) {
    assertString(receiptId, 'INVALID_RECEIPT', '提醒回执编号无效', {
      min: 8, max: 128, pattern: /^[a-zA-Z0-9_-]+$/
    });
    return this.withAccount(principal, async (db) => {
      const result = await db.query(
        `SELECT receipt_id, delivery_id, kind, action, result, created_at
         FROM cloud_reminder_receipts
         WHERE account_id = $1 AND space_id = $2 AND receipt_id = $3`,
        [principal.accountId, spaceId, receiptId]
      );
      if (!result.rowCount) throw fail('RECEIPT_NOT_FOUND', '提醒回执不存在', 404);
      return {
        receiptId: result.rows[0].receipt_id,
        deliveryId: result.rows[0].delivery_id,
        kind: result.rows[0].kind,
        action: result.rows[0].action,
        result: clone(result.rows[0].result),
        createdAt: iso(result.rows[0].created_at)
      };
    });
  }
}

module.exports = { CloudReminderStore, fail, publicDelivery, publicSubscription };
