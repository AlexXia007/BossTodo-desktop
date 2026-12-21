const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;
const DEFAULT_DATE_REMINDER_TIME = '09:00';
const SCHEDULE_MODES = new Set(['none', 'date', 'point', 'range']);
const REPEAT_TYPES = new Set(['daily', 'weekly', 'monthly', 'yearly', 'workday', 'custom']);

function hasOwn(value, key) {
  return Object.prototype.hasOwnProperty.call(value || {}, key);
}

function validDate(value) {
  if (!value) return null;
  const date = value instanceof Date ? new Date(value.getTime()) : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function iso(value) {
  const date = validDate(value);
  return date ? date.toISOString() : null;
}

function clampInteger(value, fallback = 0) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(0, Math.round(number));
}

function normalizeTimeOfDay(value, fallback = DEFAULT_DATE_REMINDER_TIME) {
  const match = String(value || '').match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return fallback;
  const hour = Math.min(23, Math.max(0, Number(match[1])));
  const minute = Math.min(59, Math.max(0, Number(match[2])));
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

function setTimeOfDay(date, timeOfDay) {
  const [hour, minute] = normalizeTimeOfDay(timeOfDay).split(':').map(Number);
  date.setHours(hour, minute, 0, 0);
  return date;
}

function startOfLocalDay(value) {
  const date = validDate(value) || new Date();
  date.setHours(0, 0, 0, 0);
  return date;
}

function formatFloatingLocalDateTime(value) {
  const date = validDate(value);
  if (!date) return null;
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  const hour = String(date.getHours()).padStart(2, '0');
  const minute = String(date.getMinutes()).padStart(2, '0');
  const second = String(date.getSeconds()).padStart(2, '0');
  const millisecond = String(date.getMilliseconds()).padStart(3, '0');
  return `${year}-${month}-${day}T${hour}:${minute}:${second}.${millisecond}`;
}

function isFloatingLocalDateTime(value) {
  return typeof value === 'string'
    && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?$/.test(value);
}

function shiftLocalDate(value, { days = 0, minutes = 0 } = {}) {
  const date = validDate(value);
  if (!date) return null;
  if (days) date.setDate(date.getDate() + Number(days));
  if (minutes) date.setMinutes(date.getMinutes() + Number(minutes));
  return date;
}

function inferScheduleMode(task = {}) {
  if (SCHEDULE_MODES.has(task.scheduleMode)) return task.scheduleMode;
  if (task.startAt || task.endAt) return 'range';
  if (task.dueAt) return 'point';
  return 'none';
}

function normalizeScheduleFields(input = {}, fallback = {}) {
  const merged = { ...fallback, ...input };
  let mode = input.scheduleMode ?? fallback.scheduleMode ?? inferScheduleMode(merged);
  const explicitScheduleField = ['dueAt', 'startAt', 'endAt', 'scheduleMode']
    .some((key) => hasOwn(input, key));
  if (!SCHEDULE_MODES.has(mode)) mode = inferScheduleMode(merged);
  if (explicitScheduleField && !hasOwn(input, 'scheduleMode')
    && !merged.dueAt && !merged.startAt && !merged.endAt) {
    mode = 'none';
  }

  if (mode === 'none') {
    return { scheduleMode: 'none', dueAt: null, startAt: null, endAt: null };
  }

  if (mode === 'date') {
    const source = validDate(merged.dueAt || merged.startAt || merged.endAt);
    if (!source) return { scheduleMode: 'none', dueAt: null, startAt: null, endAt: null };
    return {
      scheduleMode: 'date',
      dueAt: formatFloatingLocalDateTime(startOfLocalDay(source)),
      startAt: null,
      endAt: null
    };
  }

  if (mode === 'range') {
    const start = validDate(merged.startAt || merged.dueAt);
    const end = validDate(merged.endAt);
    if (!start || !end || end <= start) {
      if (start) {
        const fallbackEnd = new Date(start.getTime() + 60 * MINUTE_MS);
        return {
          scheduleMode: 'range',
          dueAt: start.toISOString(),
          startAt: start.toISOString(),
          endAt: fallbackEnd.toISOString()
        };
      }
      return { scheduleMode: 'none', dueAt: null, startAt: null, endAt: null };
    }
    return {
      scheduleMode: 'range',
      dueAt: start.toISOString(),
      startAt: start.toISOString(),
      endAt: end.toISOString()
    };
  }

  const point = validDate(merged.dueAt || merged.startAt);
  if (!point) return { scheduleMode: 'none', dueAt: null, startAt: null, endAt: null };
  return {
    scheduleMode: 'point',
    dueAt: point.toISOString(),
    startAt: null,
    endAt: null
  };
}

function scheduleAnchor(task = {}, options = {}) {
  const mode = inferScheduleMode(task);
  if (mode === 'range') return validDate(task.startAt || task.dueAt);
  if (mode === 'point') return validDate(task.dueAt || task.startAt);
  if (mode === 'date') {
    const date = validDate(task.dueAt || task.startAt);
    return date ? setTimeOfDay(startOfLocalDay(date), options.dateReminderTime || DEFAULT_DATE_REMINDER_TIME) : null;
  }
  return null;
}

function taskOverdueAt(task = {}) {
  const mode = inferScheduleMode(task);
  if (mode === 'date') {
    const date = validDate(task.dueAt || task.startAt);
    if (!date) return null;
    const end = startOfLocalDay(date);
    end.setHours(23, 59, 59, 999);
    return end;
  }
  if (mode === 'range') return validDate(task.endAt || task.startAt || task.dueAt);
  if (mode === 'point') return validDate(task.dueAt || task.startAt);
  return null;
}

function isTaskOverdue(task = {}, now = new Date()) {
  const boundary = taskOverdueAt(task);
  const current = validDate(now);
  return Boolean(boundary && current && boundary.getTime() < current.getTime() && task.status !== 'done');
}

function normalizeReminderRule(rule = {}) {
  if (!rule || typeof rule !== 'object') return null;
  if (rule.mode === 'absolute') {
    return {
      mode: 'absolute',
      remindAt: iso(rule.remindAt)
    };
  }
  if (rule.mode === 'relative-date') {
    return {
      mode: 'relative-date',
      beforeDays: clampInteger(rule.beforeDays, 0),
      timeOfDay: normalizeTimeOfDay(rule.timeOfDay),
      continuous: Boolean(rule.continuous)
    };
  }
  if (rule.mode === 'relative') {
    return {
      mode: 'relative',
      beforeMinutes: clampInteger(rule.beforeMinutes, 0),
      anchor: rule.anchor === 'end' ? 'end' : 'start',
      continuous: Boolean(rule.continuous)
    };
  }
  return null;
}

function computeReminderAt(task, rule, options = {}) {
  const normalized = normalizeReminderRule(rule);
  if (!normalized) return null;
  if (normalized.mode === 'absolute') return normalized.remindAt;

  if (normalized.mode === 'relative-date') {
    const date = validDate(task?.dueAt || task?.startAt);
    if (!date) return null;
    const reminderDate = setTimeOfDay(startOfLocalDay(date), normalized.timeOfDay);
    reminderDate.setDate(reminderDate.getDate() - normalized.beforeDays);
    return formatFloatingLocalDateTime(reminderDate);
  }

  let anchor = scheduleAnchor(task, options);
  if (normalized.anchor === 'end' && inferScheduleMode(task) === 'range') {
    anchor = validDate(task.endAt) || anchor;
  }
  return anchor ? new Date(anchor.getTime() - normalized.beforeMinutes * MINUTE_MS).toISOString() : null;
}

function materializeReminder(task, reminder = {}, options = {}) {
  const rule = normalizeReminderRule(reminder.rule);
  if (reminder.rule && !rule) throw new Error('提醒规则类型无效');
  const remindAt = rule
    ? computeReminderAt(task, rule, options)
    : iso(reminder.remindAt);
  if (!remindAt) {
    throw new Error('提醒需要先关联有效的任务时间');
  }
  return {
    ...reminder,
    remindAt,
    rule,
    kind: reminder.kind || 'do'
  };
}

function materializeReminders(task, reminders = [], options = {}) {
  if (!Array.isArray(reminders)) return [];
  return reminders.map((reminder) => materializeReminder(task, reminder, options));
}

function hasRelativeRule(reminder = {}) {
  return Boolean(normalizeReminderRule(reminder.rule)
    && normalizeReminderRule(reminder.rule).mode !== 'absolute');
}

function formatReminderRule(rule, task = {}) {
  const normalized = normalizeReminderRule(rule);
  if (!normalized) return '';
  if (normalized.mode === 'relative-date') {
    if (!normalized.beforeDays) return `当天 ${normalized.timeOfDay}`;
    return `提前 ${normalized.beforeDays} 天 ${normalized.timeOfDay}`;
  }
  if (normalized.mode === 'absolute') return '';
  if (!normalized.beforeMinutes) return '准时';
  if (normalized.beforeMinutes % (7 * 24 * 60) === 0) return `提前 ${normalized.beforeMinutes / (7 * 24 * 60)} 周`;
  if (normalized.beforeMinutes % (24 * 60) === 0) return `提前 ${normalized.beforeMinutes / (24 * 60)} 天`;
  if (normalized.beforeMinutes % 60 === 0) return `提前 ${normalized.beforeMinutes / 60} 小时`;
  return `提前 ${normalized.beforeMinutes} 分钟`;
}

function isScheduleChanged(patch = {}) {
  return ['scheduleMode', 'dueAt', 'startAt', 'endAt'].some((key) => hasOwn(patch, key));
}

function schedulePatchForDate(task = {}, targetDate) {
  const mode = inferScheduleMode(task);
  const target = validDate(targetDate);
  if (!target) return normalizeScheduleFields(task);

  if (mode === 'none' || mode === 'date') {
    return {
      scheduleMode: 'date',
      dueAt: formatFloatingLocalDateTime(startOfLocalDay(target)),
      startAt: null,
      endAt: null
    };
  }

  const sourceStart = validDate(task.startAt || task.dueAt);
  if (!sourceStart) return schedulePatchForDate({ scheduleMode: 'date', dueAt: target.toISOString() }, target);

  const nextStart = new Date(target);
  nextStart.setHours(sourceStart.getHours(), sourceStart.getMinutes(), sourceStart.getSeconds(), sourceStart.getMilliseconds());

  if (mode === 'range') {
    const sourceEnd = validDate(task.endAt);
    const duration = sourceEnd && sourceEnd > sourceStart
      ? sourceEnd.getTime() - sourceStart.getTime()
      : 60 * MINUTE_MS;
    const nextEnd = new Date(nextStart.getTime() + duration);
    return {
      scheduleMode: 'range',
      dueAt: nextStart.toISOString(),
      startAt: nextStart.toISOString(),
      endAt: nextEnd.toISOString()
    };
  }

  return {
    scheduleMode: 'point',
    dueAt: nextStart.toISOString(),
    startAt: null,
    endAt: null
  };
}

function shiftScheduleFields(task = {}, options = {}) {
  const mode = inferScheduleMode(task);
  const days = Number(options.days || 0);
  const minutes = Number(options.minutes || 0);
  if (!days && !minutes) return normalizeScheduleFields(task);

  if (mode === 'none') {
    const target = shiftLocalDate(new Date(), { days });
    return schedulePatchForDate({ scheduleMode: 'date', dueAt: target.toISOString() }, target);
  }

  if (mode === 'date') {
    const source = validDate(task.dueAt || task.startAt);
    const shifted = shiftLocalDate(source, { days });
    return {
      scheduleMode: 'date',
      dueAt: formatFloatingLocalDateTime(startOfLocalDay(shifted)),
      startAt: null,
      endAt: null
    };
  }

  const sourceStart = validDate(task.startAt || task.dueAt);
  const nextStart = shiftLocalDate(sourceStart, { days, minutes });
  if (!nextStart) return normalizeScheduleFields(task);

  if (mode === 'range') {
    const sourceEnd = validDate(task.endAt);
    const duration = sourceEnd && sourceEnd > sourceStart
      ? sourceEnd.getTime() - sourceStart.getTime()
      : 60 * MINUTE_MS;
    const nextEnd = new Date(nextStart.getTime() + duration);
    return {
      scheduleMode: 'range',
      dueAt: nextStart.toISOString(),
      startAt: nextStart.toISOString(),
      endAt: nextEnd.toISOString()
    };
  }

  return {
    scheduleMode: 'point',
    dueAt: nextStart.toISOString(),
    startAt: null,
    endAt: null
  };
}

function shiftScheduleFieldsByDelta(task = {}, deltaMs = 0) {
  const mode = inferScheduleMode(task);
  const delta = Number(deltaMs);
  if (!Number.isFinite(delta) || delta === 0) return normalizeScheduleFields(task);

  if (mode === 'date') {
    const source = validDate(task.dueAt || task.startAt);
    if (!source) return normalizeScheduleFields(task);
    const shifted = new Date(source.getTime() + delta);
    const sourceDay = startOfLocalDay(source);
    const shiftedDay = startOfLocalDay(shifted);
    const days = Math.round((shiftedDay.getTime() - sourceDay.getTime()) / DAY_MS);
    return shiftScheduleFields(task, { days });
  }

  return shiftScheduleFields(task, { minutes: Math.round(delta / MINUTE_MS) });
}

function normalizeRepeatRule(rule = {}) {
  if (!rule || typeof rule !== 'object') return null;
  const type = String(rule.type || '').trim();
  if (!REPEAT_TYPES.has(type)) return null;
  const normalized = {
    type,
    interval: Math.max(1, clampInteger(rule.interval, 1))
  };
  if (type === 'weekly') {
    const weekdays = Array.isArray(rule.weekdays)
      ? [...new Set(rule.weekdays
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value >= 0 && value <= 6))]
        .sort((left, right) => left - right)
      : [];
    if (weekdays.length) normalized.weekdays = weekdays;
  }
  if (type === 'workday' && rule.calendar) normalized.calendar = String(rule.calendar);
  if (type === 'custom') {
    normalized.unit = ['day', 'week', 'month', 'year'].includes(rule.unit) ? rule.unit : 'day';
  }
  return normalized;
}

function shiftCalendarValue(value, { months = 0, years = 0 } = {}) {
  const source = validDate(value);
  if (!source) return null;
  const day = source.getDate();
  const next = new Date(source);
  next.setDate(1);
  if (years) next.setFullYear(next.getFullYear() + years);
  if (months) next.setMonth(next.getMonth() + months);
  const lastDay = new Date(next.getFullYear(), next.getMonth() + 1, 0).getDate();
  next.setDate(Math.min(day, lastDay));
  return next;
}

function shiftScheduleByCalendar(task = {}, options = {}) {
  const mode = inferScheduleMode(task);
  const sourceStart = validDate(task.startAt || task.dueAt);
  if (!sourceStart) return normalizeScheduleFields(task);

  const nextStart = shiftCalendarValue(sourceStart, options);
  if (!nextStart) return normalizeScheduleFields(task);

  if (mode === 'date') {
    return {
      scheduleMode: 'date',
      dueAt: formatFloatingLocalDateTime(startOfLocalDay(nextStart)),
      startAt: null,
      endAt: null
    };
  }

  if (mode === 'range') {
    const sourceEnd = validDate(task.endAt);
    const duration = sourceEnd && sourceEnd > sourceStart
      ? sourceEnd.getTime() - sourceStart.getTime()
      : 60 * MINUTE_MS;
    const nextEnd = new Date(nextStart.getTime() + duration);
    return {
      scheduleMode: 'range',
      dueAt: nextStart.toISOString(),
      startAt: nextStart.toISOString(),
      endAt: nextEnd.toISOString()
    };
  }

  return {
    scheduleMode: 'point',
    dueAt: nextStart.toISOString(),
    startAt: null,
    endAt: null
  };
}

function nextRepeatScheduleFields(task = {}, repeatRule = {}) {
  const rule = normalizeRepeatRule(repeatRule);
  if (!rule) return null;
  if (rule.type === 'daily') return shiftScheduleFields(task, { days: rule.interval });
  if (rule.type === 'weekly') {
    const source = validDate(task.startAt || task.dueAt);
    if (!source || !rule.weekdays?.length) return shiftScheduleFields(task, { days: 7 * rule.interval });
    const currentWeekday = source.getDay();
    const sameWeekNext = rule.weekdays.find((weekday) => weekday > currentWeekday);
    const days = rule.interval === 1 && sameWeekNext != null
      ? sameWeekNext - currentWeekday
      : (7 * rule.interval) + rule.weekdays[0] - currentWeekday;
    return shiftScheduleFields(task, { days: days > 0 ? days : 7 });
  }
  if (rule.type === 'workday') {
    const source = validDate(task.startAt || task.dueAt);
    if (!source) return normalizeScheduleFields(task);
    const next = new Date(source);
    let remaining = rule.interval;
    while (remaining > 0) {
      next.setDate(next.getDate() + 1);
      const day = next.getDay();
      if (day !== 0 && day !== 6) remaining -= 1;
    }
    const deltaMinutes = Math.round((next.getTime() - source.getTime()) / MINUTE_MS);
    return shiftScheduleFields(task, { minutes: deltaMinutes });
  }
  if (rule.type === 'monthly') return shiftScheduleByCalendar(task, { months: rule.interval });
  if (rule.type === 'yearly') return shiftScheduleByCalendar(task, { years: rule.interval });
  if (rule.type === 'custom') {
    if (rule.unit === 'week') return shiftScheduleFields(task, { days: 7 * rule.interval });
    if (rule.unit === 'month') return shiftScheduleByCalendar(task, { months: rule.interval });
    if (rule.unit === 'year') return shiftScheduleByCalendar(task, { years: rule.interval });
    return shiftScheduleFields(task, { days: rule.interval });
  }
  return null;
}

module.exports = {
  DAY_MS,
  DEFAULT_DATE_REMINDER_TIME,
  REPEAT_TYPES,
  SCHEDULE_MODES,
  computeReminderAt,
  formatFloatingLocalDateTime,
  formatReminderRule,
  hasRelativeRule,
  inferScheduleMode,
  isScheduleChanged,
  isFloatingLocalDateTime,
  materializeReminder,
  materializeReminders,
  normalizeReminderRule,
  normalizeRepeatRule,
  normalizeScheduleFields,
  nextRepeatScheduleFields,
  schedulePatchForDate,
  scheduleAnchor,
  taskOverdueAt,
  isTaskOverdue,
  shiftScheduleByCalendar,
  shiftLocalDate,
  shiftScheduleFields,
  shiftScheduleFieldsByDelta,
  startOfLocalDay
};
