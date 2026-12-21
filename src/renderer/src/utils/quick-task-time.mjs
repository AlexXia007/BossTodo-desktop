const NUMBER = '[零〇一二两三四五六七八九十百\\d]{1,6}'
const PERIOD = '凌晨|清晨|早晨|早上|上午|中午|下午|傍晚|晚上|晚间|夜里'
const CLOCK = `(?:(?:${PERIOD})\\s*)?(?:\\d{1,2}[:：]\\d{2}|${NUMBER}[点时](?:钟|半|一刻|三刻|(?:过)?${NUMBER}分?)?)`
const WEEKDAY = '[一二三四五六日天1-7]'
const dayOffsets = { 今天: 0, 今日: 0, 明天: 1, 明日: 1, 后天: 2, 大后天: 3, 昨天: -1, 昨日: -1, 前天: -2 }
const periodHours = { 凌晨: 1, 清晨: 6, 早晨: 7, 早上: 9, 上午: 9, 中午: 12, 下午: 14, 傍晚: 18, 晚上: 20, 晚间: 20, 夜里: 22 }

export function chineseNumber(value) {
  if (/^\d+$/.test(value)) return Number(value)
  const digits = { 零: 0, 〇: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 }
  if (![...value].some((char) => char === '十' || char === '百')) {
    return Number([...value].map((char) => digits[char] ?? '').join(''))
  }
  let total = 0
  let digit = 0
  for (const char of value) {
    if (char === '十' || char === '百') {
      total += (digit || 1) * (char === '百' ? 100 : 10)
      digit = 0
    } else digit = digits[char]
  }
  return total + digit
}

function localDay(value) {
  const day = new Date(value)
  day.setHours(0, 0, 0, 0)
  return day
}

function calendarDate(year, month, day) {
  const result = new Date(year, month - 1, day)
  return result.getFullYear() === year && result.getMonth() === month - 1 && result.getDate() === day ? result : null
}

function readClock(text, inheritedPeriod = '') {
  const period = text.match(new RegExp(`^(${PERIOD})`))?.[1] || inheritedPeriod
  const raw = text.replace(new RegExp(`^(${PERIOD})\\s*`), '').trim()
  const parts = raw.match(new RegExp(`^(${NUMBER})(?:[:：](${NUMBER})|[点时](钟|半|一刻|三刻|(?:过)?${NUMBER}分?)?)$`))
  if (!parts) return null
  let hour = chineseNumber(parts[1])
  const tail = parts[3] || ''
  const minute = parts[2] ? chineseNumber(parts[2]) : tail === '半' ? 30 : tail === '一刻' ? 15 : tail === '三刻' ? 45 : !tail || tail === '钟' ? 0 : chineseNumber(tail.replace(/[过分]/g, ''))
  if (hour > 23 || minute > 59) return null
  if (['下午', '傍晚', '晚上', '晚间', '夜里'].includes(period) && hour < 12) hour += 12
  if (period === '中午' && hour < 11) hour += 12
  const nextDay = ['晚上', '晚间', '夜里'].includes(period) && hour === 12
  if ((period === '凌晨' || nextDay) && hour === 12) hour = 0
  return { hour, minute, period, nextDay }
}

export function defaultQuickReminders(schedule) {
  // A date-only item has no concrete task time, so quick add must not invent a
  // reminder time. Concrete points and ranges can safely receive a punctual
  // reminder anchored to the task start.
  if (!schedule?.dueAt && !schedule?.startAt) return []
  if (!['point', 'range'].includes(schedule.scheduleMode)) return []
  return [{ rule: { mode: 'relative', beforeMinutes: 0 } }]
}

export function stripTimeSpans(text, spans) {
  let result = text
  for (const span of [...spans].sort((a, b) => b.start - a.start)) {
    result = result.slice(0, span.start) + result.slice(span.end)
  }
  return result.replace(/^[\s,，、:：;；]+|[\s,，、:：;；]+$/g, '').replace(/\s{2,}/g, ' ').trim()
}

// This grammar only extracts time. It never infers people, ownership or task intent.
export function parseQuickTaskTime(input, { now = new Date(), baseDate = null, dateReminderTime = '09:00' } = {}) {
  const text = String(input || '')
  const reference = new Date(now)
  const today = localDay(reference)
  const base = baseDate ? localDay(baseDate) : today
  const tokens = []
  const protectedRanges = [...text.matchAll(/《[^》]*》|「[^」]*」|“[^”]*”|"[^"]*"|https?:\/\/\S+/g)]
    .map((match) => [match.index, match.index + match[0].length])
  const overlaps = (start, end) => tokens.some((token) => start < token.end && end > token.start)
    || protectedRanges.some(([left, right]) => start < right && end > left)
  function scan(pattern, build, flags = 'g') {
    let available = text
    for (const [left, right] of [...tokens.map((token) => [token.start, token.end]), ...protectedRanges]) {
      available = available.slice(0, left) + ' '.repeat(right - left) + available.slice(right)
    }
    for (const match of available.matchAll(new RegExp(pattern, flags))) {
      const start = match.index
      const end = start + match[0].length
      if (overlaps(start, end)) continue
      const value = build(match)
      if (value) tokens.push({ start, end, text: match[0], ...value })
    }
  }
  const dateToken = (date, extra = {}) => date ? { kind: 'date', date, ...extra } : { kind: 'invalid', issue: '日期不存在，请重新选择日期' }
  const withDayOffset = (days) => {
    const date = new Date(today)
    date.setDate(date.getDate() + days)
    return date
  }

  scan(`每(?:隔)?(?:${NUMBER})?(?:个)?(?:工作日|天|日|周|星期|礼拜|月|年)(?:${WEEKDAY})?`, () => ({ kind: 'invalid', issue: '请在日期面板确认重复周期和首次时间' }))
  scan(`提前\\s*(${NUMBER}|半)(?:个)?(分钟|小时|天|周)(?:提醒(?:我)?)?`, (m) => ({
    kind: 'reminder',
    amount: m[1] === '半' ? .5 : chineseNumber(m[1]),
    unit: m[2]
  }))
  scan('不提醒|无需提醒', () => ({ kind: 'no-reminder' }))
  scan(`(?:(?:稍后|稍稍后|过|再过)\\s*)?(${NUMBER})(?:个)?小时(?:零)?(${NUMBER})分钟(?:以后|之后|后)`, (m) => ({
    kind: 'relative', date: new Date(reference.getTime() + (chineseNumber(m[1]) * 60 + chineseNumber(m[2])) * 60000)
  }))
  // Parse relative offsets before day/month tokens so "三天后" stays atomic.
  scan(`(?:(?:稍后|稍稍后|过|再过|再等)\\s*)?(${NUMBER}个?半|半|${NUMBER}(?:\\.\\d+)?)(?:个)?(小时|钟头|分钟|分|刻钟|天|周|星期|个月|月|年)(?:\\s*(?:以后|之后|后))`, (m) => {
    const amount = m[1] === '半' ? .5 : m[1].endsWith('半') ? chineseNumber(m[1].replace(/个?半$/, '')) + .5 : /^\d+\.\d+$/.test(m[1]) ? Number(m[1]) : chineseNumber(m[1])
    if (!Number.isFinite(amount) || amount < 0 || amount > 10000) return { kind: 'invalid', issue: '时间间隔过大，请手动选择' }
    const unit = m[2]
    if (['小时', '钟头', '分钟', '分', '刻钟'].includes(unit)) {
      const minutes = amount * (['小时', '钟头'].includes(unit) ? 60 : unit === '刻钟' ? 15 : 1)
      return { kind: 'relative', date: new Date(reference.getTime() + minutes * 60000), precise: true }
    }
    const date = new Date(today)
    if (unit === '年' || unit.includes('月')) {
      if (!Number.isInteger(amount)) return { kind: 'invalid', issue: '请为这个时间间隔选择具体日期' }
      const month = new Date(date.getFullYear() + (unit === '年' ? amount : 0), date.getMonth() + (unit === '年' ? 0 : amount), 1)
      return dateToken(calendarDate(month.getFullYear(), month.getMonth() + 1, date.getDate()))
    }
    if (!Number.isInteger(amount)) return { kind: 'invalid', issue: '请为这个时间间隔选择具体时间' }
    date.setDate(date.getDate() + amount * (unit === '周' || unit === '星期' ? 7 : 1))
    return dateToken(date)
  })
  scan(`(?:稍后|稍稍后|过|再过)\\s*(${NUMBER}个?半|${NUMBER}|半)(?:个)?(小时|钟头|分钟|刻钟)`, (m) => {
    const amount = m[1] === '半' ? .5 : m[1].endsWith('半') ? chineseNumber(m[1].replace(/个?半$/, '')) + .5 : chineseNumber(m[1])
    if (amount > 10000) return { kind: 'invalid', issue: '时间间隔过大，请手动选择' }
    return { kind: 'relative', date: new Date(reference.getTime() + amount * (m[2] === '分钟' ? 1 : m[2] === '刻钟' ? 15 : 60) * 60000), precise: true }
  })

  scan(`(${NUMBER}|今年|明年|后年)年?(${NUMBER})月(${NUMBER})[日号]?`, (m) => {
    const year = { 今年: today.getFullYear(), 明年: today.getFullYear() + 1, 后年: today.getFullYear() + 2 }[m[1]] ?? chineseNumber(m[1])
    return dateToken(calendarDate(year, chineseNumber(m[2]), chineseNumber(m[3])))
  })
  scan('(?<!\\d)(\\d{4})[-/.](\\d{1,2})[-/.](\\d{1,2})(?!\\d)', (m) => dateToken(calendarDate(+m[1], +m[2], +m[3])))
  scan(`(本月|这个月|下个月|下月|下下个月)\\s*(${NUMBER})[日号]`, (m) => {
    const month = new Date(today.getFullYear(), today.getMonth() + (m[1].startsWith('下下') ? 2 : m[1].startsWith('下') ? 1 : 0), 1)
    return dateToken(calendarDate(month.getFullYear(), month.getMonth() + 1, chineseNumber(m[2])))
  })
  scan(`(${NUMBER})月(${NUMBER})[日号]?`, (m) => {
    let date = calendarDate(today.getFullYear(), chineseNumber(m[1]), chineseNumber(m[2]))
    if (date && date < today) date = calendarDate(today.getFullYear() + 1, chineseNumber(m[1]), chineseNumber(m[2]))
    return dateToken(date)
  })
  scan('(?<![\\d/.\\-])(\\d{1,2})[/-](\\d{1,2})(?![\\d/.\\-点时:：])', (m) => {
    let date = calendarDate(today.getFullYear(), +m[1], +m[2])
    if (date && date < today) date = calendarDate(today.getFullYear() + 1, +m[1], +m[2])
    return dateToken(date)
  })
  scan('大后天|后天|今天|今日|明天|明日|昨天|昨日|前天', (m) => dateToken(withDayOffset(dayOffsets[m[0]])))
  scan('今晚|今早|今晨|明早|明晚', (m) => dateToken(withDayOffset(m[0].startsWith('明') ? 1 : 0), { period: m[0].endsWith('晚') ? '晚上' : '早上' }))
  scan(`(下下|下|本|这)?(?:周|星期|礼拜)(${WEEKDAY}|末)`, (m) => {
    const weekday = m[2] === '末' ? 6 : /[日天]/.test(m[2]) ? 7 : chineseNumber(m[2])
    const offset = weekday - (today.getDay() || 7)
    const weeks = m[1] === '下下' ? 2 : m[1] === '下' ? 1 : !m[1] && offset < 0 ? 1 : 0
    return dateToken(withDayOffset(offset + weeks * 7))
  })
  scan('下下周|下周|下星期|下礼拜', (m) => dateToken(withDayOffset(1 - (today.getDay() || 7) + (m[0] === '下下周' ? 14 : 7))))
  scan('月底|月末|年底|年末', (m) => dateToken(m[0].startsWith('年') ? new Date(today.getFullYear(), 11, 31) : new Date(today.getFullYear(), today.getMonth() + 1, 0)))
  scan(`(?<![\\d月])(${NUMBER})[日号](?!线|楼|房|仓)`, (m) => {
    const day = chineseNumber(m[1])
    const month = new Date(today.getFullYear(), today.getMonth() + (day < today.getDate() ? 1 : 0), 1)
    return dateToken(calendarDate(month.getFullYear(), month.getMonth() + 1, day))
  })

  scan(`(${CLOCK})\\s*(?:到|至|[-~～—])\\s*(${CLOCK})`, (m) => {
    const start = readClock(m[1].trim())
    const end = readClock(m[2].trim(), start?.nextDay ? '凌晨' : start?.period)
    return start && end ? { kind: 'range', startClock: start, endClock: end } : { kind: 'invalid', issue: '时间段格式不正确，请重新选择' }
  })
  scan(`((?:${PERIOD})\\s*)?(${NUMBER})\\s*(?:到|至|[-~～])\\s*(${CLOCK})`, (m) => {
    const start = readClock(`${m[1] || ''}${m[2]}点`)
    const end = readClock(m[3].trim(), start?.nextDay ? '凌晨' : start?.period)
    return start && end ? { kind: 'range', startClock: start, endClock: end } : { kind: 'invalid', issue: '时间段格式不正确，请重新选择' }
  })
  scan(CLOCK, (m) => {
    // Numbers in item counts, versions and prose are not task times.
    if ((/[\d.]/.test(text[m.index - 1] || '') && !tokens.some((token) => token.end === m.index)) || /^(?:建议|要求|意见|问题|内容|几|多|左右)/.test(text.slice(m.index + m[0].length))) return null
    if (/^(?:[:：]\d|秒)/.test(text.slice(m.index + m[0].length))) return { kind: 'invalid', issue: '请在日期面板确认时分，不支持秒级输入' }
    const clock = readClock(m[0].trim())
    return clock ? { kind: 'clock', clock } : { kind: 'invalid', issue: '时间超出 00:00–23:59，请重新选择' }
  })
  scan(PERIOD, (m) => ({ kind: 'period', period: m[0] }))
  scan(`(?:今年|明年|后年)(?:${NUMBER}月)?|(?:本月|下月|下个月)|${NUMBER}年(?:${NUMBER}月)?(?!度)`, () => ({ kind: 'invalid', issue: '已识别年或月份，请补选具体日期' }))
  scan('一会儿?|待会儿?|稍后|稍稍后|过会儿?|晚点', () => ({ kind: 'invalid', issue: '还没有具体时间，请选择几点提醒' }))
  scan('每天|每日|每周|每月|每年|每个工作日|工作日', () => ({ kind: 'invalid', issue: '请在日期面板确认重复周期和首次时间' }))

  tokens.sort((a, b) => a.start - b.start)
  const spans = []
  for (const token of tokens) {
    const previous = spans[spans.length - 1]
    if (previous && !text.slice(previous.end, token.start).trim()) {
      previous.end = token.end
      previous.text = text.slice(previous.start, previous.end)
    } else spans.push({ start: token.start, end: token.end, text: token.text })
  }
  const dates = tokens.filter((token) => token.kind === 'date')
  const clocks = tokens.filter((token) => ['clock', 'range', 'relative'].includes(token.kind))
  const periods = tokens.filter((token) => token.kind === 'period')
  const reminderTokens = tokens.filter((token) => token.kind === 'reminder')
  const noReminder = tokens.some((token) => token.kind === 'no-reminder')
  let issue = tokens.find((token) => token.issue)?.issue || ''
  if (dates.length > 1 || clocks.length > 1 || periods.length > 1 || (clocks[0]?.kind === 'relative' && (dates.length || periods.length))) issue = '识别到多个时间，请选择这件事的任务时间'
  if ((reminderTokens.length || noReminder) && !dates.length && !clocks.length && !periods.length) issue = '请先选择任务时间，再设置提前提醒'
  if (reminderTokens.length && noReminder) issue = '提醒要求有冲突，请确认是否需要提醒'
  const recognized = tokens.length > 0
  if (!recognized || issue) return { title: text.trim(), spans, schedule: null, issue, notice: '', recognized }

  const date = new Date(dates[0]?.date || base)
  const period = periods[0]?.period || dates[0]?.period
  const time = clocks[0]
  let scheduleMode = 'date'
  let endAt = null
  let notice = ''
  if (time?.kind === 'relative') {
    date.setTime(time.date.getTime())
    scheduleMode = 'point'
  } else if (time || period) {
    const clock = time?.clock || time?.startClock || { hour: periodHours[period], minute: 0 }
    if (period && time?.kind === 'clock' && !time.clock.period) {
      Object.assign(clock, readClock(`${period}${time.text.trim()}`))
    }
    date.setHours(clock.hour, clock.minute, 0, 0)
    if (clock.nextDay) date.setDate(date.getDate() + 1)
    scheduleMode = time?.kind === 'range' ? 'range' : 'point'
    if (time?.kind === 'range') {
      if (period && !time.startClock.period) {
        const start = readClock(`${period}${time.startClock.hour}点${time.startClock.minute}分`)
        date.setHours(start.hour, start.minute, 0, 0)
        if (start.nextDay) date.setDate(date.getDate() + 1)
        if (!time.endClock.period) time.endClock = readClock(`${start.nextDay ? '凌晨' : period}${time.endClock.hour}点${time.endClock.minute}分`)
      }
      const end = new Date(date)
      end.setHours(time.endClock.hour, time.endClock.minute, 0, 0)
      if (end <= date) end.setDate(end.getDate() + 1)
      endAt = end.toISOString()
    }
    if (!time) notice = `${period}暂按 ${String(clock.hour).padStart(2, '0')}:00`
  }
  if (scheduleMode !== 'date' && date < reference) notice = [notice, '时间已过，请核对'].filter(Boolean).join(' · ')
  const schedule = { scheduleMode, dueAt: date.toISOString(), startAt: scheduleMode === 'range' ? date.toISOString() : null, endAt, repeatRule: null }
  schedule.reminders = defaultQuickReminders(schedule)
  for (const token of reminderTokens) {
    const beforeMinutes = token.amount * { 分钟: 1, 小时: 60, 天: 1440, 周: 10080 }[token.unit]
    if (scheduleMode === 'date' && beforeMinutes % 1440) {
      return { title: text.trim(), spans, schedule: null, issue: '提前几分钟或几小时提醒，需要先选具体任务时间', notice: '', recognized }
    }
    const rule = scheduleMode === 'date'
      ? { mode: 'relative-date', beforeDays: beforeMinutes / 1440, timeOfDay: dateReminderTime }
      : { mode: 'relative', beforeMinutes }
    if (!schedule.reminders.some((item) => JSON.stringify(item.rule) === JSON.stringify(rule))) schedule.reminders.push({ rule })
  }
  if (noReminder) schedule.reminders = []
  return { title: stripTimeSpans(text, spans), spans, schedule, issue: '', notice, recognized }
}

export function quickScheduleLabel(schedule) {
  if (!schedule?.dueAt) return '未设置时间'
  const date = new Date(schedule.dueAt)
  const day = `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()}`
  const time = (value) => `${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}`
  if (schedule.scheduleMode === 'date') return day
  return `${day} ${time(date)}${schedule.endAt ? `–${quickScheduleEnd(schedule.endAt, day, time)}` : ''}`
}

function quickScheduleEnd(value, startDay, time) {
  const end = new Date(value)
  const day = `${end.getFullYear()}/${end.getMonth() + 1}/${end.getDate()}`
  return `${startDay === day ? '' : `${day} `}${time(end)}`
}
