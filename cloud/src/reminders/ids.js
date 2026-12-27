const crypto = require('node:crypto');

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object' && !(value instanceof Date)) {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

function digest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}

function stableOccurrenceId({ accountId, spaceId, reminderId }) {
  return `occ_${digest({ accountId, spaceId, reminderId }).slice(0, 48)}`;
}

function stableDeliveryId({ accountId, spaceId, occurrenceId, subscriptionId }) {
  return `delivery_${digest({ accountId, spaceId, occurrenceId, subscriptionId }).slice(0, 48)}`;
}

function stableDeliveryIdempotencyKey({ accountId, spaceId, occurrenceId, subscriptionId }) {
  return `push_${digest({ accountId, spaceId, occurrenceId, subscriptionId }).slice(0, 48)}`;
}

function stableReceiptId({ accountId, spaceId, kind, idempotencyKey }) {
  return `receipt_${digest({ accountId, spaceId, kind, idempotencyKey }).slice(0, 48)}`;
}

function parseJson(value, fallback) {
  if (value === null || value === undefined || value === '') return fallback;
  if (typeof value === 'object') return value;
  try { return JSON.parse(value); } catch { return fallback; }
}

function iso(value, fallback = null) {
  if (value === null || value === undefined) return fallback;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? fallback : date.toISOString();
}

function normalizeReminderRow(row) {
  return {
    id: String(row.id),
    task_id: String(row.task_id),
    remind_at: iso(row.remind_at),
    rule: parseJson(row.rule, {}),
    kind: String(row.kind || ''),
    message: String(row.message || ''),
    reason: String(row.reason || ''),
    next_action: String(row.next_action || ''),
    suggested_followups: parseJson(row.suggested_followups, []),
    status: String(row.status || 'scheduled'),
    resolved_at: iso(row.resolved_at),
    resolved_action: row.resolved_action === null || row.resolved_action === undefined
      ? null : String(row.resolved_action),
    resolution_note: String(row.resolution_note || ''),
    created_at: iso(row.created_at),
    updated_at: iso(row.updated_at)
  };
}

function reminderSyncRecord(row) {
  const value = normalizeReminderRow(row);
  return { table: 'task_reminders', key: JSON.stringify([value.id]), value };
}

function payloadHash(value) {
  return digest(value);
}

module.exports = {
  canonical,
  digest,
  iso,
  normalizeReminderRow,
  parseJson,
  payloadHash,
  reminderSyncRecord,
  stableDeliveryId,
  stableDeliveryIdempotencyKey,
  stableOccurrenceId,
  stableReceiptId
};
