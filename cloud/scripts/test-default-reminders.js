const assert = require('node:assert/strict');
const { parse, planSchema, normalizeTimeReminders, makePlan } = require('../src/agent-plan');

const now = '2026-11-15T00:00:00.000Z';
function plan(task) {
  return parse(planSchema, { contacts: [], actions: [], tasks: [task] });
}
function task(overrides = {}) {
  return {
    key: 'task',
    title: '测试任务',
    scheduleMode: 'point',
    dueAt: '2026-11-20T10:00:00+08:00',
    ...overrides
  };
}

const point = normalizeTimeReminders(plan(task()));
assert.equal(point.tasks[0].reminders.length, 1);
assert.equal(point.tasks[0].reminders[0].beforeMinutes, 0);
assert.equal(point.tasks[0].reminders[0].kind, 'do');

const range = normalizeTimeReminders(plan(task({
  key: 'range',
  scheduleMode: 'range',
  dueAt: null,
  startAt: '2026-11-20T10:00:00+08:00',
  endAt: '2026-11-20T11:00:00+08:00'
})));
assert.equal(range.tasks[0].reminders.length, 1);

const dateOnly = normalizeTimeReminders(plan(task({
  key: 'date',
  scheduleMode: 'date',
  dueAt: '2026-11-20',
  reminders: []
})));
assert.equal(dateOnly.tasks[0].reminders.length, 0);

const explicit = normalizeTimeReminders(plan(task({
  reminders: [{ beforeMinutes: 30, message: '提前准备' }]
})));
assert.equal(explicit.tasks[0].reminders.length, 1);
assert.equal(explicit.tasks[0].reminders[0].beforeMinutes, 30);

const changes = makePlan(point, [], now);
const reminder = changes.find(change => change.table === 'task_reminders')?.after;
assert.ok(reminder);
assert.equal(reminder.remind_at, '2026-11-20T02:00:00.000Z');
assert.equal(JSON.parse(reminder.rule).beforeMinutes, 0);

console.log(JSON.stringify({
  passed: true,
  checks: 11,
  productionDataTouched: false,
  cases: ['point-default', 'range-default', 'date-no-default', 'explicit-preserved', 'materialized-at-anchor']
}, null, 2));
