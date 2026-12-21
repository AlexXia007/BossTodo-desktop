const crypto = require('node:crypto');

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]));
  }
  return value;
}

function digest(value) {
  return crypto.createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
}

function recurrenceIdentity(taskId, sequence) {
  const cycle = digest({ taskId, sequence });
  return { cycle, eventId: `event_recurrence_${cycle}`, updateEventId: `event_recurrence_update_${cycle}` };
}

function recurrenceReminderId(taskId, sequence, template) {
  return `reminder_recurrence_${digest({ cycle: recurrenceIdentity(taskId, sequence).cycle, key: digest(template) })}`;
}

function validateRecurrenceOperation(operation, requireSync) {
  for (const change of operation.changes) {
    if (change.table !== 'task_events' || change.before || change.after?.event_type !== 'recurrence_advanced') continue;
    const event = change.after;
    const task = operation.changes.find((item) => item.table === 'tasks' && item.after?.id === event.task_id);
    // An initial authorized import can contain older history. New advances must
    // identify the occurrence; otherwise independent device IDs create duplicates.
    if (!task?.before) continue;
    const data = JSON.parse(event.data);
    const ids = (values) => Array.isArray(values) && new Set(values).size === values.length
      && values.every((id) => typeof id === 'string' && id.length > 0 && id.length <= 256);
    requireSync(Number.isSafeInteger(data.occurrenceSequence) && data.occurrenceSequence > 0
      && ids(data.completedReminderIds) && ids(data.nextReminderIds),
    'RECURRENCE_IDENTITY_REQUIRED', '此客户端的重复事项同步方式已过期，请更新后继续，本地修改仍保留');
    const identity = recurrenceIdentity(event.task_id, data.occurrenceSequence);
    requireSync(event.id === identity.eventId
      && operation.changes.some((item) => item.table === 'task_events' && !item.before
        && item.after?.id === identity.updateEventId && item.after.task_id === event.task_id && item.after.event_type === 'updated'),
    'INVALID_RECURRENCE_IDENTITY', '重复事项的本次完成标识不一致，已停止同步');
    const reminders = operation.changes.filter((item) =>
      item.table === 'task_reminders' && !item.before && item.after?.task_id === event.task_id).map((item) => item.after);
    requireSync(JSON.stringify(reminders.map((item) => item.id).sort()) === JSON.stringify([...data.nextReminderIds].sort())
      && reminders.every((item) => item.status === 'scheduled'
        && item.id === recurrenceReminderId(event.task_id, data.occurrenceSequence, {
          kind: item.kind, message: item.message, reason: item.reason, nextAction: item.next_action,
          suggestedFollowups: JSON.parse(item.suggested_followups), rule: JSON.parse(item.rule)
        })),
    'INVALID_RECURRENCE_IDENTITY', '重复事项的下一次提醒与本次完成不一致，已停止同步');
  }
}

module.exports = { recurrenceIdentity, recurrenceReminderId, validateRecurrenceOperation };
