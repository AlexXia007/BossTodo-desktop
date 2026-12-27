const crypto = require('node:crypto');
const { CloudReminderStore } = require('./reminders/store');
const {
  iso,
  normalizeReminderRow,
  payloadHash,
  stableDeliveryId,
  stableDeliveryIdempotencyKey,
  stableOccurrenceId,
  stableReceiptId
} = require('./reminders/ids');

function asDate(value) {
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  if (Number.isNaN(date.getTime())) throw new Error('Invalid reminder worker date');
  return date;
}

function dateOrNow(value, now) {
  return value === null || value === undefined ? new Date(now.getTime()) : asDate(value);
}

function retryDelayMs(attempts, { retryBaseMs = 1000, retryMaxMs = 60 * 60 * 1000 } = {}) {
  const exponent = Math.min(Math.max(Number(attempts) - 1, 0), 20);
  return Math.min(retryMaxMs, retryBaseMs * (2 ** exponent));
}

function nextPollDelay(result) {
  return Number(result?.claimed || 0) > 0 ? 1_000 : 5_000;
}

function workerId(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9_.:-]{3,128}$/.test(value)
    ? value : `reminder-worker-${crypto.randomUUID()}`;
}

function sourcePayload(row) {
  return normalizeReminderRow(row);
}

function publicClaim(row) {
  const source = sourcePayload(row.source);
  return {
    accountId: row.account_id,
    spaceId: row.space_id,
    deliveryId: row.delivery_id,
    occurrenceId: row.occurrence_id,
    reminderId: row.reminder_id,
    subscriptionId: row.subscription_id,
    deviceId: row.device_id,
    channel: row.channel,
    targetKey: row.target_key,
    metadata: row.metadata || {},
    idempotencyKey: row.idempotency_key,
    attempts: Number(row.attempts),
    state: row.state,
    reminder: {
      id: source.id,
      taskId: source.task_id,
      remindAt: source.remind_at,
      rule: source.rule,
      kind: source.kind,
      message: source.message,
      reason: source.reason,
      nextAction: source.next_action,
      suggestedFollowups: source.suggested_followups
    }
  };
}

class ReminderWorker {
  constructor({ pool, sink, clock = () => new Date(), workerId: id, leaseMs = 30_000,
    retryBaseMs = 1_000, retryMaxMs = 60 * 60 * 1000, maxBatch = 100, store = null } = {}) {
    if (!pool) throw new Error('ReminderWorker requires a PostgreSQL pool');
    if (!sink || typeof sink.send !== 'function') throw new Error('ReminderWorker requires a push sink');
    this.pool = pool;
    this.sink = sink;
    this.clock = clock;
    this.id = workerId(id);
    this.leaseMs = leaseMs;
    this.retryBaseMs = retryBaseMs;
    this.retryMaxMs = retryMaxMs;
    this.maxBatch = maxBatch;
    this.store = store || new CloudReminderStore(pool, { clock });
  }

  now() {
    return asDate(this.clock());
  }

  async reconcile() {
    const now = this.now();
    return this.store.withWorker(async (db) => {
      const reminders = await db.query(
        `SELECT account_id, space_id, id, task_id, remind_at, rule, kind, message,
                reason, next_action, suggested_followups, status, resolved_at,
                resolved_action, resolution_note, created_at, updated_at
         FROM task_reminders
         WHERE status IN ('scheduled', 'resolved') AND EXISTS (
           SELECT 1 FROM tasks t JOIN accounts a ON a.account_id=t.account_id
           WHERE t.account_id=task_reminders.account_id AND t.space_id=task_reminders.space_id
           AND t.id=task_reminders.task_id AND t.is_deleted=0 AND t.is_abandoned=0
           AND t.status <> 'done' AND a.status='active'
           AND (a.notification_resume_after IS NULL OR task_reminders.remind_at::timestamptz>a.notification_resume_after))`
      );
      const activeSubscriptions = await db.query(
        `SELECT account_id, space_id, subscription_id, device_id, channel
         FROM cloud_reminder_subscriptions
         WHERE status = 'active' AND EXISTS (
           SELECT 1 FROM devices d JOIN spaces s ON s.account_id=d.account_id AND s.id=d.space_id
           WHERE d.account_id=cloud_reminder_subscriptions.account_id AND d.id=cloud_reminder_subscriptions.device_id
           AND d.revoked_at IS NULL AND (s.reminder_mode='all' OR s.reminder_device_id=d.id))`
      );
      let projected = 0;
      let scheduled = 0;
      let resolved = 0;
      for (const row of reminders.rows) {
        const source = sourcePayload(row);
        const occurrenceId = stableOccurrenceId({
          accountId: row.account_id, spaceId: row.space_id, reminderId: row.id
        });
        const sourceStatus = row.status === 'resolved' ? 'resolved' : 'scheduled';
        const sourceUpdatedAt = dateOrNow(row.updated_at, now);
        const occurrence = await db.query(
          `INSERT INTO cloud_reminder_occurrences
            (account_id, space_id, occurrence_id, reminder_id, task_id, remind_at,
             source_status, source_updated_at, source, state)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
           ON CONFLICT (account_id, space_id, occurrence_id) DO UPDATE SET
             reminder_id = excluded.reminder_id,
             task_id = excluded.task_id,
             remind_at = excluded.remind_at,
             source_status = excluded.source_status,
             source_updated_at = excluded.source_updated_at,
             source = excluded.source,
             state = CASE
               WHEN excluded.source_status = 'resolved' THEN 'resolved'
               WHEN cloud_reminder_occurrences.state = 'resolved' THEN 'resolved'
               ELSE cloud_reminder_occurrences.state
             END,
             updated_at = now()
           RETURNING state`,
          [row.account_id, row.space_id, occurrenceId, row.id, row.task_id,
            asDate(row.remind_at), sourceStatus, sourceUpdatedAt, JSON.stringify(source), sourceStatus]
        );
        projected++;
        if (sourceStatus === 'resolved') {
          resolved++;
          await db.query(
            `UPDATE cloud_reminder_deliveries
             SET state = CASE WHEN state = 'cancelled' THEN state ELSE 'resolved' END,
                 resolved_at = COALESCE(resolved_at, $4),
                 lease_owner = NULL, lease_expires_at = NULL, snoozed_until = NULL, updated_at = $4
             WHERE account_id = $1 AND space_id = $2 AND occurrence_id = $3
               AND state NOT IN ('resolved', 'cancelled')`,
            [row.account_id, row.space_id, occurrenceId, now]
          );
          continue;
        }
        scheduled++;
        const occurrenceState = occurrence.rows[0]?.state || 'scheduled';
        if (occurrenceState === 'resolved') continue;
        const subscriptions = activeSubscriptions.rows.filter((item) =>
          item.account_id === row.account_id && item.space_id === row.space_id);
        for (const subscription of subscriptions) {
          const deliveryId = stableDeliveryId({
            accountId: row.account_id, spaceId: row.space_id,
            occurrenceId, subscriptionId: subscription.subscription_id
          });
          const idempotencyKey = stableDeliveryIdempotencyKey({
            accountId: row.account_id, spaceId: row.space_id,
            occurrenceId: `${occurrenceId}:${iso(row.remind_at)}`, subscriptionId: subscription.subscription_id
          });
          await db.query(
            `INSERT INTO cloud_reminder_deliveries
              (account_id, space_id, delivery_id, occurrence_id, subscription_id,
               idempotency_key, state, next_attempt_at)
             VALUES ($1, $2, $3, $4, $5, $6, 'scheduled', $7)
             ON CONFLICT (account_id, space_id, occurrence_id, subscription_id) DO UPDATE SET
               idempotency_key = excluded.idempotency_key,
               state = CASE
                 WHEN cloud_reminder_deliveries.idempotency_key <> excluded.idempotency_key THEN 'scheduled'
                 WHEN cloud_reminder_deliveries.state = 'cancelled' THEN 'scheduled'
                 ELSE cloud_reminder_deliveries.state
               END,
               next_attempt_at = CASE
                 WHEN cloud_reminder_deliveries.idempotency_key <> excluded.idempotency_key THEN excluded.next_attempt_at
                 WHEN cloud_reminder_deliveries.state IN ('scheduled', 'cancelled')
                   THEN GREATEST(cloud_reminder_deliveries.next_attempt_at, excluded.next_attempt_at)
                 ELSE cloud_reminder_deliveries.next_attempt_at
               END,
               updated_at = now()`,
            [row.account_id, row.space_id, deliveryId, occurrenceId,
              subscription.subscription_id, idempotencyKey, asDate(row.remind_at)]
          );
        }
      }
      await db.query(
        `UPDATE cloud_reminder_deliveries d SET state='cancelled',lease_owner=NULL,lease_expires_at=NULL,updated_at=$1
         WHERE d.state IN ('scheduled','dispatching','snoozed') AND NOT EXISTS (
           SELECT 1 FROM cloud_reminder_occurrences o JOIN task_reminders r
           ON r.account_id=o.account_id AND r.space_id=o.space_id AND r.id=o.reminder_id
           JOIN tasks t ON t.account_id=r.account_id AND t.space_id=r.space_id AND t.id=r.task_id
           JOIN accounts a ON a.account_id=t.account_id
           JOIN cloud_reminder_subscriptions sub ON sub.account_id=d.account_id AND sub.space_id=d.space_id AND sub.subscription_id=d.subscription_id
           JOIN devices dev ON dev.account_id=sub.account_id AND dev.id=sub.device_id
           JOIN spaces sp ON sp.account_id=sub.account_id AND sp.id=sub.space_id
           WHERE o.account_id=d.account_id AND o.space_id=d.space_id AND o.occurrence_id=d.occurrence_id
           AND r.status='scheduled' AND t.is_deleted=0 AND t.is_abandoned=0 AND t.status<>'done' AND a.status='active'
           AND sub.status='active' AND dev.revoked_at IS NULL AND (sp.reminder_mode='all' OR sp.reminder_device_id=dev.id))`, [now]);
      await db.query(
        `UPDATE cloud_reminder_deliveries d
         SET state = 'cancelled', lease_owner = NULL, lease_expires_at = NULL, updated_at = $1
         FROM cloud_reminder_subscriptions s
         WHERE d.account_id = s.account_id AND d.space_id = s.space_id
           AND d.subscription_id = s.subscription_id
           AND s.status <> 'active'
           AND d.state IN ('scheduled', 'dispatching', 'snoozed')`,
        [now]
      );
      return { projected, scheduled, resolved, at: now.toISOString() };
    });
  }

  async recoverExpiredLeases(db, now) {
    const result = await db.query(
      `UPDATE cloud_reminder_deliveries
       SET state = 'scheduled', lease_owner = NULL, lease_expires_at = NULL,
           next_attempt_at = LEAST(next_attempt_at, $1), updated_at = $1
       WHERE state = 'dispatching' AND lease_expires_at IS NOT NULL AND lease_expires_at <= $1
       RETURNING delivery_id`,
      [now]
    );
    return result.rowCount;
  }

  async claim({ limit = this.maxBatch, workerId: id = this.id } = {}) {
    const now = this.now();
    const leaseExpires = new Date(now.getTime() + this.leaseMs);
    const boundedLimit = Number.isSafeInteger(limit) ? Math.min(Math.max(limit, 1), 500) : this.maxBatch;
    return this.store.withWorker(async (db) => {
      const recovered = await this.recoverExpiredLeases(db, now);
      const result = await db.query(
        `WITH candidates AS (
           SELECT d.account_id, d.space_id, d.delivery_id
           FROM cloud_reminder_deliveries d
           JOIN cloud_reminder_occurrences o
             ON o.account_id = d.account_id AND o.space_id = d.space_id
            AND o.occurrence_id = d.occurrence_id
           JOIN cloud_reminder_subscriptions s
             ON s.account_id = d.account_id AND s.space_id = d.space_id
            AND s.subscription_id = d.subscription_id
           JOIN accounts a ON a.account_id=d.account_id
           WHERE d.state IN ('scheduled', 'snoozed')
             AND d.next_attempt_at <= $1
             AND o.state = 'scheduled'
             AND a.status = 'active'
             AND (a.notification_resume_after IS NULL OR o.remind_at > a.notification_resume_after)
             AND s.status = 'active'
           ORDER BY d.next_attempt_at, d.created_at
           FOR UPDATE OF d SKIP LOCKED
           LIMIT $2
         )
         UPDATE cloud_reminder_deliveries d
         SET state = 'dispatching', attempts = d.attempts + 1,
             lease_owner = $3, lease_expires_at = $4, updated_at = $1
         FROM candidates c
         WHERE d.account_id = c.account_id AND d.space_id = c.space_id
           AND d.delivery_id = c.delivery_id
         RETURNING d.*`,
        [now, boundedLimit, id, leaseExpires]
      );
      if (!result.rowCount) return { recovered, deliveries: [] };
      const full = await db.query(
        `SELECT d.*, o.reminder_id, o.source, s.device_id, s.channel, s.target_key, s.metadata
         FROM cloud_reminder_deliveries d
         JOIN cloud_reminder_occurrences o
           ON o.account_id = d.account_id AND o.space_id = d.space_id AND o.occurrence_id = d.occurrence_id
         JOIN cloud_reminder_subscriptions s
           ON s.account_id = d.account_id AND s.space_id = d.space_id AND s.subscription_id = d.subscription_id
         WHERE d.lease_owner = $1 AND d.state = 'dispatching'
           AND d.delivery_id = ANY($2::text[])`,
        [id, result.rows.map((row) => row.delivery_id)]
      );
      return { recovered, deliveries: full.rows.map(publicClaim) };
    });
  }

  async markDelivered(delivery, message, providerReceipt) {
    const now = this.now();
    const receiptPayload = providerReceipt && typeof providerReceipt === 'object'
      ? providerReceipt : { value: providerReceipt };
    const hash = payloadHash({deliveryId:delivery.deliveryId,idempotencyKey:delivery.idempotencyKey,reminder:delivery.reminder});
    return this.store.withWorker(async (db) => {
      const existing = await db.query(
        `SELECT receipt_id, payload_hash, result
         FROM cloud_reminder_receipts
         WHERE account_id = $1 AND space_id = $2 AND kind = 'push' AND idempotency_key = $3`,
        [delivery.accountId, delivery.spaceId, delivery.idempotencyKey]
      );
      if (existing.rowCount && existing.rows[0].payload_hash !== hash) {
        throw new Error('Reminder push idempotency payload mismatch');
      }
      const receiptId = stableReceiptId({
        accountId: delivery.accountId, spaceId: delivery.spaceId,
        kind: 'push', idempotencyKey: delivery.idempotencyKey
      });
      const result = existing.rows[0]?.result || {
        ok: true, receiptId, deliveryId: delivery.deliveryId,
        idempotencyKey: delivery.idempotencyKey, providerReceipt: receiptPayload
      };
      if (!existing.rowCount) {
        await db.query(
          `INSERT INTO cloud_reminder_receipts
            (receipt_id, account_id, space_id, delivery_id, kind, idempotency_key,
             payload_hash, payload, result)
           VALUES ($1, $2, $3, $4, 'push', $5, $6, $7::jsonb, $8::jsonb)
           ON CONFLICT (account_id, space_id, kind, idempotency_key) DO NOTHING`,
          [receiptId, delivery.accountId, delivery.spaceId, delivery.deliveryId,
            delivery.idempotencyKey, hash, JSON.stringify(message), JSON.stringify(result)]
        );
      }
      const updated = await db.query(
        `UPDATE cloud_reminder_deliveries
         SET state = CASE WHEN state = 'dispatching' THEN 'delivered' ELSE state END,
             delivered_at = COALESCE(delivered_at, $5),
             lease_owner = NULL, lease_expires_at = NULL,
             provider_receipt = $4::jsonb, last_error = '', updated_at = $5
         WHERE account_id = $1 AND space_id = $2 AND delivery_id = $3
           AND idempotency_key = $6 AND lease_owner = $7 AND state = 'dispatching'
         RETURNING *`,
        [delivery.accountId, delivery.spaceId, delivery.deliveryId,
          JSON.stringify(receiptPayload), now, delivery.idempotencyKey, this.id]
      );
      return { receiptId, result, deliveryState: updated.rows[0]?.state || 'delivered' };
    });
  }

  async markFailed(delivery, error) {
    const now = this.now();
    const delay = retryDelayMs(delivery.attempts, {
      retryBaseMs: this.retryBaseMs, retryMaxMs: this.retryMaxMs
    });
    const next = new Date(now.getTime() + delay);
    const message = String(error?.message || error || 'push sink failed').slice(0, 1000);
    return this.store.withWorker(async (db) => {
      const result = await db.query(
        `UPDATE cloud_reminder_deliveries
         SET state = 'scheduled', next_attempt_at = $5,
             lease_owner = NULL, lease_expires_at = NULL, last_error = $4, updated_at = $6
         WHERE account_id = $1 AND space_id = $2 AND delivery_id = $3
           AND state = 'dispatching' AND lease_owner = $7
         RETURNING attempts, next_attempt_at`,
        [delivery.accountId, delivery.spaceId, delivery.deliveryId, message, next, now, this.id]
      );
      return {
        updated: Boolean(result.rowCount), attempts: Number(result.rows[0]?.attempts || delivery.attempts),
        nextAttemptAt: iso(result.rows[0]?.next_attempt_at || next), error: message
      };
    });
  }

  async runOnce({ limit = this.maxBatch } = {}) {
    const reconciliation = await this.reconcile();
    const claimed = await this.claim({ limit });
    const sent = [];
    const failed = [];
    for (const delivery of claimed.deliveries) {
      const message = {
        ...delivery,
        sentAt: this.now().toISOString()
      };
      try {
        const providerReceipt = await this.sink.send(message);
        const result = await this.markDelivered(delivery, message, providerReceipt);
        sent.push({ deliveryId: delivery.deliveryId, ...result });
      } catch (error) {
        const retry = await this.markFailed(delivery, error);
        failed.push({ deliveryId: delivery.deliveryId, ...retry });
      }
    }
    return {
      workerId: this.id,
      reconciliation,
      recovered: claimed.recovered,
      claimed: claimed.deliveries.length,
      sent,
      failed,
      at: this.now().toISOString()
    };
  }
}

module.exports = { ReminderWorker, retryDelayMs, nextPollDelay };
