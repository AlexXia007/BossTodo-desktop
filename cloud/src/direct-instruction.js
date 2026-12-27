const timeContext = require('./time-context');
const { fail } = require('./agent-plan');

const NUMBER = '[零〇一二两三四五六七八九十百\\d]+';
const PERIOD = '凌晨|午夜|半夜|早晨|早上|上午|中午|下午|傍晚|晚上|晚间|夜里';
const wording = value => String(value || '').normalize('NFKC').trim().replace(/\s+/gu, ' ');
const normalize = value => wording(value).toLocaleLowerCase();

function number(value) {
  if (/^\d+$/.test(value)) return Number(value);
  const digits = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
  let result = 0, current = 0;
  for (const char of value) {
    if (char === '十' || char === '百') { result += (current || 1) * (char === '十' ? 10 : 100); current = 0; }
    else current = digits[char];
  }
  return result + current;
}

function reject(reason) {
  throw fail('DIRECT_INSTRUCTION_NOT_ELIGIBLE', '这份安排需要先展示并确认，不能按简单事项直接提交', { reason });
}

function addDays(date, days) {
  const value = new Date(`${date}T00:00:00Z`);
  value.setUTCDate(value.getUTCDate() + days);
  return value.toISOString().slice(0, 10);
}

function removeSpans(text, spans) {
  for (const { index, length } of [...spans].sort((a, b) => b.index - a.index)) text = text.slice(0, index) + text.slice(index + length);
  return text;
}

function assertActionWording(task, instruction, spans, hasAdvanceCommand) {
  const remainder = wording(removeSpans(instruction, spans)).replace(/^[,;。!]+|[,;。!]+$/gu, '').trim();
  const title = wording(task.title);
  const commands = ['提醒我', '提醒', '叫我', '安排一下', '安排', '添加任务', '添加事项', '添加', '新建任务', '新建', '记下', '记一下', '记录', '设置提醒'];
  const prefixes = ['', '请', '请你', '帮我', '给我', '替我', '请帮我', '麻烦', '麻烦你', '麻烦帮我'];
  const endings = ['', '吧', '一下', '就行'];
  const allowed = new Set(hasAdvanceCommand ? endings.map(ending => title + ending) : []);
  for (const prefix of prefixes) for (const command of commands) for (const ending of endings) allowed.add(prefix + command + title + ending);
  if (!allowed.has(remainder)) reject('original_action_mismatch');
}

function assertUniqueLocalTime(instant, timezone) {
  const local = timeContext(instant, timezone);
  for (const minutes of [-120, -90, -60, -30, 30, 60, 90, 120]) {
    const other = timeContext(new Date(Date.parse(instant) + minutes * 60000).toISOString(), timezone);
    if (other.localDate === local.localDate && other.localTime === local.localTime) reject('ambiguous_daylight_saving_time');
  }
}

// This is a conservative authorization check, not a second scheduling engine.
// Unsupported or ambiguous language keeps the ordinary preview/confirmation path.
function assertExplicitSchedule(task, instruction, now, timezone) {
  const anchor = task.scheduleMode === 'range' ? task.startAt : task.dueAt;
  if (!['point', 'range'].includes(task.scheduleMode) || Date.parse(anchor) <= Date.parse(now)) reject('explicit_future_time_required');
  const zones = [...instruction.matchAll(/\b(?:UTC|GMT)\b/gi)];
  if (zones.length > 1 || (zones.length && !/\d{4}(?:-|年)/.test(instruction))) reject('explicit_timezone_date_required');
  const scheduleTimezone = zones.length ? 'UTC' : timezone;
  const localNow = timeContext(now, scheduleTimezone), localStart = timeContext(anchor, scheduleTimezone);
  const relative = [...instruction.matchAll(new RegExp(`(${NUMBER})\\s*(分钟|小时|秒钟|秒)(?:之)?后`, 'g'))];
  if (relative.length) {
    if (relative.length !== 1 || task.scheduleMode !== 'point' || /今天|明天|后天|下周|月|[点:]|每天|再过/.test(instruction)) reject('ambiguous_relative_time');
    const [, amount, unit] = relative[0];
    const expected = Date.parse(now) + number(amount) * ({ 分钟: 60000, 小时: 3600000, 秒钟: 1000, 秒: 1000 }[unit]);
    if (Math.abs(Date.parse(anchor) - expected) > 30000) reject('instruction_time_mismatch');
    return { anchor, spans: [{ index: relative[0].index, length: relative[0][0].length }] };
  }

  let date = localNow.localDate;
  const absolutes = [...instruction.matchAll(new RegExp(`(?:(\\d{4})年)?(${NUMBER})月(${NUMBER})[日号]|(\\d{4})-(\\d{2})-(\\d{2})(?!\\d)`, 'g'))];
  if (absolutes.length > 1) reject('multiple_task_dates');
  const absolute = absolutes[0];
  const relativeDays = [...instruction.matchAll(/大后天|后天|明天|明日|今天|今日/g)];
  if (relativeDays.length > 1) reject('multiple_task_dates');
  const relativeDay = relativeDays[0];
  const weekdays = [...instruction.matchAll(/(下下|下|本|这)?(?:周|星期|礼拜)([一二三四五六日天1-7])/g)];
  if (weekdays.length > 1) reject('multiple_task_dates');
  const weekday = weekdays[0];
  if ([absolute, relativeDay, weekday].filter(Boolean).length > 1) reject('multiple_task_dates');
  if (absolute) date = `${absolute[1] || absolute[4] || date.slice(0, 4)}-${String(number(absolute[2] || absolute[5])).padStart(2, '0')}-${String(number(absolute[3] || absolute[6])).padStart(2, '0')}`;
  else if (relativeDay) date = addDays(date, ({ 今天: 0, 今日: 0, 明天: 1, 明日: 1, 后天: 2, 大后天: 3 })[relativeDay[0]]);
  else if (weekday) {
    const day = '一二三四五六日'.indexOf(weekday[2]) + 1 || Number(weekday[2]) || 7;
    const today = new Date(`${date}T00:00:00Z`).getUTCDay() || 7;
    let offset = day - today + ({ 下下: 14, 下: 7, 本: 0, 这: 0 }[weekday[1]] || 0);
    if (!weekday[1] && offset < 0) offset += 7;
    date = addDays(date, offset);
  }
  const clocks = [...instruction.matchAll(new RegExp(`(${PERIOD})?\\s*(${NUMBER})(?:[:：](\\d{2})|[点时](半|一刻|三刻|${NUMBER}分)?)`, 'g'))];
  if (clocks.length !== (task.scheduleMode === 'range' ? 2 : 1)) reject('explicit_clock_required');
  let inheritedPeriod = '';
  const times = clocks.map(match => {
    const period = match[1] || inheritedPeriod;
    inheritedPeriod = period;
    let hour = number(match[2]);
    const suffix = match[4] || '';
    const minute = match[3] ? Number(match[3]) : ({ 半: 30, 一刻: 15, 三刻: 45 })[suffix] ?? (suffix ? number(suffix.slice(0, -1)) : 0);
    if (hour > 23 || minute > 59) reject('invalid_clock');
    if (/下午|傍晚|晚上|晚间|夜里/.test(period) && hour < 12) hour += 12;
    if (period === '中午' && hour < 11) hour += 12;
    if (/凌晨|午夜|半夜/.test(period) && hour === 12) hour = 0;
    return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}:00`;
  });
  if (task.scheduleMode === 'range' && clocks[0][1] && !clocks[1][1] && times[1] <= times[0]) reject('ambiguous_range_period');
  if (localStart.localDate !== date || localStart.localTime !== times[0]) reject('instruction_time_mismatch');
  assertUniqueLocalTime(anchor, scheduleTimezone);
  const spans = [...clocks, absolute, relativeDay, weekday, ...zones].filter(Boolean).map(match => ({ index: match.index, length: match[0].length }));
  if (task.scheduleMode === 'range') {
    const separatorStart = clocks[0].index + clocks[0][0].length;
    const separator = instruction.slice(separatorStart, clocks[1].index);
    if (!/^\s*(?:到|至|[-~～—])\s*$/.test(separator)) reject('explicit_range_required');
    spans.push({ index: separatorStart, length: separator.length });
    const end = timeContext(task.endAt, scheduleTimezone);
    const endDate = times[1] <= times[0] ? addDays(date, 1) : date;
    if (end.localDate !== endDate || end.localTime !== times[1]) reject('instruction_time_mismatch');
    assertUniqueLocalTime(task.endAt, scheduleTimezone);
  }
  return { anchor, spans };
}

function assertDirectInstruction(plan, userInstruction, { now, timezone, records }) {
  if (typeof userInstruction !== 'string' || !userInstruction.trim() || userInstruction.length > 4000) reject('original_instruction_required');
  const instruction = userInstruction.normalize('NFKC');
  if (!/提醒|叫我|安排|添加|新建|记下|记一下|记入|记录|设置/.test(instruction)
    || /[“”「」『』"'?？]|他说|她说|别人说|写着|写道|记载|原文|示例|引用|转述|或者|还是|大概|左右|可能|尽量|待定|打算/.test(instruction)) reject('explicit_direct_request_required');
  if (/先.{0,6}(?:看|预览|确认)|先别|暂不|暂时不|不要|别建|不创建|不保存|不写入|确认后|确认一下|是否|能否|能不能|建议|假设|比如|例如|如果|每天|每周|每月|每年|工作日|重复|取消|撤销/.test(instruction)) reject('not_an_unconditional_once_only_instruction');
  if (/委派|指派|交给|让.{1,20}(?:做|完成|负责)|联系|通知|发给|发送|微信|致电|打电话|等.{0,12}回复|验收|审批|审核|签约|付款|转账|支付|下单|预订|会议|赴约/.test(instruction)) reject('contact_or_external_action');
  if (plan.contacts.length || plan.actions.length || plan.tasks.length !== 1) reject('single_new_task_only');
  const task = plan.tasks[0];
  if (task.ownerType !== 'boss' || task.ownerContactId || task.parentKey || task.dependsOn.length
    || task.participantIds.length || task.acceptanceRequired || Object.keys(task.repeatRule).length
    || task.detailMode !== 'text' || task.detailItems.length || task.reminders.length > 3) reject('simple_self_owned_task_only');
  const source = normalize(instruction);
  if (![task.detail, task.expectedResult].every(value => !value || wording(value) === wording(task.title))) reject('additional_task_content');
  for (const record of records.filter(record => record.table === 'contacts' && record.value && !record.value.is_deleted)) {
    let aliases = record.value.aliases || [];
    if (typeof aliases === 'string') { try { aliases = JSON.parse(aliases); } catch { aliases = []; } }
    const names = [record.value.name, record.value.nickname, ...(Array.isArray(aliases) ? aliases : [])];
    if (names.some(name => normalize(name).length >= 1 && source.includes(normalize(name)))) reject('contact_in_original_instruction');
  }
  const { anchor, spans } = assertExplicitSchedule(task, instruction, now, timezone);
  const leadingScheduleIndex = Math.min(...spans.map(span => span.index));
  const scheduleLeadsRequest = /^(?:请|请你|帮我|给我|替我|请帮我|麻烦|麻烦你|麻烦帮我)?$/.test(wording(instruction.slice(0, leadingScheduleIndex)));
  const allowedOffsets = new Set([0]);
  let hasAdvanceCommand = false, onlyAdvance = false, once = false;
  for (const match of instruction.matchAll(new RegExp(`(?:再|并|也)?(只)?提前\\s*(${NUMBER}|半)\\s*(分钟|小时|天)(?:提醒(?:我)?(一次)?)?`, 'g'))) {
    const [, only, amount, unit, single] = match;
    hasAdvanceCommand ||= /提醒/.test(match[0]);
    onlyAdvance ||= Boolean(only || single);
    once ||= Boolean(single);
    allowedOffsets.add((amount === '半' ? 0.5 : number(amount)) * ({ 分钟: 1, 小时: 60, 天: 1440 })[unit]);
    spans.push({ index: match.index, length: match[0].length });
  }
  if (onlyAdvance) allowedOffsets.delete(0);
  if (once && allowedOffsets.size !== 1) reject('ambiguous_reminder_count');
  assertActionWording(task, instruction, spans, hasAdvanceCommand && scheduleLeadsRequest);
  const seen = new Set();
  for (const reminder of task.reminders) {
    const offset = reminder.beforeMinutes ?? (reminder.remindAt ? (Date.parse(anchor) - Date.parse(reminder.remindAt)) / 60000 : NaN);
    if (reminder.kind !== 'do' || !allowedOffsets.has(offset) || seen.has(offset)
      || (reminder.beforeMinutes !== undefined && reminder.remindAt)
      || Date.parse(anchor) - offset * 60000 <= Date.parse(now)) reject('reminder_not_in_original_instruction');
    const allowedText = new Set(['', task.title, `提醒您${task.title}`, `请${task.title}`, `请您${task.title}`].map(wording));
    if (![reminder.message, reminder.nextAction].every(value => allowedText.has(wording(value)))) reject('additional_reminder_action');
    if (!new Set(['', '准时提醒', '按您的安排提醒', `提前${offset}分钟提醒`].map(wording)).has(wording(reminder.reason))) reject('additional_reminder_reason');
    seen.add(offset);
  }
  if ([...allowedOffsets].some(offset => !seen.has(offset))) reject('requested_reminder_missing');
  const duplicate = records.find(record => record.table === 'tasks' && record.value && !record.value.is_deleted
    && !record.value.is_abandoned && record.value.status !== 'done'
    && normalize(record.value.title) === normalize(task.title)
    && record.value.schedule_mode === task.scheduleMode
    && Date.parse(record.value.start_at || record.value.due_at) === Date.parse(anchor)
    && (task.scheduleMode !== 'range' || Date.parse(record.value.end_at) === Date.parse(task.endAt)));
  if (duplicate) throw fail('DUPLICATE_TASK', '这件事已在同一时间安排，请先查看已有事项', { taskId: duplicate.value.id });
}

module.exports = { assertDirectInstruction };
