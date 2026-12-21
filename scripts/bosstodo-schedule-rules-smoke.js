const assert = require('node:assert/strict');
const {
  computeReminderAt,
  isTaskOverdue,
  materializeReminders,
  nextRepeatScheduleFields,
  normalizeScheduleFields,
  schedulePatchForDate,
  shiftScheduleFields,
  shiftScheduleFieldsByDelta
} = require('../src/domain/services/schedule-rules');

function localDate(year, month, day, hour = 0, minute = 0) {
  return new Date(year, month - 1, day, hour, minute, 0, 0);
}

function sameMinute(left, right) {
  return Math.abs(new Date(left).getTime() - new Date(right).getTime()) < 1000;
}

const dateTask = {
  scheduleMode: 'date',
  dueAt: localDate(2026, 9, 17).toISOString()
};
const pointTask = {
  scheduleMode: 'point',
  dueAt: localDate(2026, 9, 17, 14, 0).toISOString()
};
const rangeTask = {
  scheduleMode: 'range',
  dueAt: localDate(2026, 9, 17, 12, 0).toISOString(),
  startAt: localDate(2026, 9, 17, 12, 0).toISOString(),
  endAt: localDate(2026, 9, 17, 13, 0).toISOString()
};

assert.equal(
  sameMinute(
    computeReminderAt(dateTask, { mode: 'relative-date', beforeDays: 0, timeOfDay: '09:00' }),
    localDate(2026, 9, 17, 9, 0)
  ),
  true,
  '仅日期任务应按日期和提醒时刻倒推'
);
assert.equal(
  sameMinute(
    computeReminderAt(pointTask, { mode: 'relative', beforeMinutes: 0 }),
    localDate(2026, 9, 17, 14, 0)
  ),
  true,
  '具体时间任务的准时提醒应等于任务时间'
);
assert.equal(
  sameMinute(
    computeReminderAt(rangeTask, { mode: 'relative', beforeMinutes: 30 }),
    localDate(2026, 9, 17, 11, 30)
  ),
  true,
  '时间段任务应按开始时间倒推提醒'
);

const shiftedDate = shiftScheduleFields(dateTask, { days: 1 });
assert.equal(shiftedDate.scheduleMode, 'date');
assert.equal(new Date(shiftedDate.dueAt).getDate(), 18);

const shiftedRange = shiftScheduleFields(rangeTask, { days: 1 });
assert.equal(shiftedRange.scheduleMode, 'range');
assert.equal(new Date(shiftedRange.startAt).getDate(), 18);
assert.equal(
  new Date(shiftedRange.endAt).getTime() - new Date(shiftedRange.startAt).getTime(),
  60 * 60 * 1000,
  '时间段顺延不能改变持续时长'
);

const shiftedByDelta = shiftScheduleFieldsByDelta(rangeTask, 24 * 60 * 60 * 1000);
assert.equal(new Date(shiftedByDelta.startAt).getDate(), 18);
assert.equal(new Date(shiftedByDelta.startAt).getHours(), 12);
assert.equal(new Date(shiftedByDelta.endAt).getHours(), 13);
assert.equal(
  new Date(shiftedByDelta.endAt).getTime() - new Date(shiftedByDelta.startAt).getTime(),
  60 * 60 * 1000,
  '按时间差顺延时间段应保持原有长度'
);

const shiftedReminder = materializeReminders(shiftedByDelta, [
  { rule: { mode: 'relative', beforeMinutes: 30 }, kind: 'do' },
  { rule: { mode: 'relative', beforeMinutes: 0 }, kind: 'do' }
]);
assert.equal(new Date(shiftedReminder[0].remindAt).getHours(), 11);
assert.equal(new Date(shiftedReminder[0].remindAt).getDate(), 18);
assert.equal(new Date(shiftedReminder[1].remindAt).getHours(), 12);

const movedPoint = schedulePatchForDate(pointTask, localDate(2026, 9, 19));
assert.equal(new Date(movedPoint.dueAt).getDate(), 19);
assert.equal(new Date(movedPoint.dueAt).getHours(), 14);

const inboxMove = schedulePatchForDate({ scheduleMode: 'none' }, localDate(2026, 9, 19));
assert.equal(inboxMove.scheduleMode, 'date');
assert.equal(new Date(inboxMove.dueAt).getHours(), 0);

const materialized = materializeReminders(pointTask, [
  { rule: { mode: 'relative', beforeMinutes: 0 }, kind: 'do' },
  { rule: { mode: 'relative', beforeMinutes: 30 }, kind: 'do' }
]);
assert.equal(materialized.length, 2);
assert.equal(new Date(materialized[1].remindAt).getHours(), 13);

const dateTimeReminder = materializeReminders(dateTask, [
  { rule: { mode: 'relative-date', beforeDays: 2, timeOfDay: '09:30' }, kind: 'do' }
]);
assert.equal(new Date(dateTimeReminder[0].remindAt).getDate(), 15);
assert.equal(new Date(dateTimeReminder[0].remindAt).getHours(), 9);
assert.equal(new Date(dateTimeReminder[0].remindAt).getMinutes(), 30, '日期提醒的自定义分钟不能被截断');

const cleared = normalizeScheduleFields({ scheduleMode: 'none' }, pointTask);
assert.equal(cleared.scheduleMode, 'none');
assert.equal(cleared.dueAt, null);
assert.equal(cleared.startAt, null);
assert.equal(cleared.endAt, null);

const monthly = nextRepeatScheduleFields({
  scheduleMode: 'point',
  dueAt: localDate(2026, 1, 31, 14, 0).toISOString()
}, { type: 'monthly' });
assert.equal(new Date(monthly.dueAt).getMonth(), 1, '每月重复应进入下个月');
assert.equal(new Date(monthly.dueAt).getDate(), 28, '月底重复应落在目标月最后一天');

const workday = nextRepeatScheduleFields({
  scheduleMode: 'point',
  dueAt: localDate(2026, 9, 11, 14, 0).toISOString()
}, { type: 'workday' });
assert.equal(new Date(workday.dueAt).getDay(), 1, '工作日重复不能落在周末');

const customFortnight = nextRepeatScheduleFields({
  scheduleMode: 'point',
  dueAt: localDate(2026, 9, 14, 14, 0).toISOString()
}, { type: 'custom', interval: 2, unit: 'week' });
assert.equal(new Date(customFortnight.dueAt).getDate(), 28, '自定义每两周应按周期顺延');

const repeatedRange = nextRepeatScheduleFields(rangeTask, { type: 'weekly' });
assert.equal(
  new Date(repeatedRange.endAt).getTime() - new Date(repeatedRange.startAt).getTime(),
  60 * 60 * 1000,
  '重复时间段应保留持续时长'
);

assert.equal(
  isTaskOverdue(
    { ...dateTask, status: 'todo' },
    localDate(2026, 9, 17, 18, 0)
  ),
  false,
  '仅日期任务在当天结束前不能判定逾期'
);
assert.equal(
  isTaskOverdue(
    { ...dateTask, status: 'todo' },
    localDate(2026, 9, 18, 0, 1)
  ),
  true,
  '仅日期任务应在日期结束后判定逾期'
);

const weeklyThursday = nextRepeatScheduleFields({
  scheduleMode: 'point',
  dueAt: localDate(2026, 9, 14, 14, 0).toISOString()
}, { type: 'weekly', weekdays: [4] });
assert.equal(new Date(weeklyThursday.dueAt).getDay(), 4, '每周重复应支持指定星期');

console.log(JSON.stringify({
  passed: 18,
  checks: [
    '仅日期提醒按日期和时刻倒推',
    '具体时间准时提醒与任务时间一致',
    '时间段提醒按开始时间倒推',
    '日期延期保持仅日期模式',
    '时间段整体顺延且时长不变',
    '按时间差顺延保持时间段起止时间和长度',
    '延期后多提醒按新的任务开始时间重新计算',
    '指定日期保持原有时分',
    '多条提醒分别物化',
    '日期提醒自定义时间保留分钟',
    '清除时间会清空任务时间',
    '每月重复正确处理月底日期',
    '工作日重复跳过周末',
    '自定义重复支持按周设置间隔',
    '重复时间段保持持续时长',
    '仅日期任务在当天结束前不逾期',
    '仅日期任务跨日后正确逾期',
    '每周重复支持指定星期'
  ]
}, null, 2));
