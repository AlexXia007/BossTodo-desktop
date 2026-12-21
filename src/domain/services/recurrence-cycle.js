const { recurrenceIdentity, recurrenceReminderId } = require('../../shared/sync-contract');

function planRecurrenceCycle(task, nextSchedule) {
  const history = (task.events || []).filter((event) => event.eventType === 'recurrence_advanced');
  const sequence = Math.max(history.length, ...history.map((event) =>
    Number.isSafeInteger(event.data?.occurrenceSequence) ? event.data.occurrenceSequence : 0)) + 1;
  if (!Number.isSafeInteger(sequence)) throw new Error('重复事项次数超出范围，请检查事项记录');
  const consumed = new Set(history.flatMap((event) => event.data?.completedReminderIds || []));
  const current = (task.reminders || []).filter((item) => !consumed.has(item.id));
  const templates = new Map();
  for (const item of current) {
    if (!item.rule || item.rule.mode === 'absolute') continue;
    const template = {
      kind: item.kind,
      message: item.message,
      reason: item.reason,
      nextAction: item.nextAction,
      suggestedFollowups: item.suggestedFollowups,
      rule: item.rule
    };
    const key = recurrenceReminderId(task.id, sequence, template);
    if (!templates.has(key)) templates.set(key, template);
  }
  if (!templates.size && ['point', 'range'].includes(nextSchedule?.scheduleMode)) {
    const template = {
      kind: 'do',
      message: '按任务时间提醒您处理该事项',
      reason: '任务到点，需要您处理',
      nextAction: '处理或确认该事项',
      suggestedFollowups: [],
      rule: { mode: 'relative', anchor: 'start', beforeMinutes: 0 }
    };
    templates.set(recurrenceReminderId(task.id, sequence, template), template);
  }
  const identity = recurrenceIdentity(task.id, sequence);
  return {
    sequence,
    eventId: identity.eventId,
    updateEventId: identity.updateEventId,
    completedReminderIds: current.map((item) => item.id).sort(),
    reminders: [...templates].map(([key, template]) => ({
      ...template,
      id: key,
      status: 'scheduled'
    }))
  };
}

module.exports = { planRecurrenceCycle };
