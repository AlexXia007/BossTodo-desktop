function fail(code, message) {
  return Object.assign(new Error(message), { code, publicMessage: message, statusCode: 409 });
}

function changeReminder(before, action, { now, followupAt, note = '' } = {}) {
  if (!['resolve', 'snooze', 'acknowledge'].includes(action)) throw fail('INVALID_ACTION', '请选择已处理、稍后提醒或已知晓');
  if (before.status !== 'scheduled') throw fail('REMINDER_ALREADY_RESOLVED', '提醒已经处理，请刷新后重试');
  const timestamp = new Date(now).toISOString();
  const after = { ...before, updated_at: timestamp, resolution_note: note, resolved_action: action };
  if (action === 'snooze') {
    if (!Number.isFinite(Date.parse(followupAt)) || Date.parse(followupAt) <= Date.parse(timestamp)) {
      throw fail('INVALID_FOLLOWUP', '稍后提醒需要未来的明确时刻');
    }
    Object.assign(after, { status: 'scheduled', resolved_at: null,
      remind_at: new Date(followupAt).toISOString(), rule: JSON.stringify({ mode: 'absolute' }) });
  } else if (action === 'resolve') {
    Object.assign(after, { status: 'resolved', resolved_at: timestamp });
  }
  // Receiving a reminder does not complete it or the underlying task.
  return after;
}

module.exports = { changeReminder };
