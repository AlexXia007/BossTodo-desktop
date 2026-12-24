export function customTimeFilterRange(filter, now = new Date()) {
  const dayMatch = /^day:(-?\d+)$/.exec(filter)
  if (dayMatch) {
    const offset = Number(dayMatch[1])
    if (!Number.isSafeInteger(offset) || offset < -365 || offset > 365) return null
    const start = new Date(now)
    start.setHours(0, 0, 0, 0)
    start.setDate(start.getDate() + offset)
    const end = new Date(start)
    end.setHours(23, 59, 59, 999)
    return { start, end }
  }
  const nextMatch = /^next:(\d+)$/.exec(filter)
  if (nextMatch) {
    const days = Number(nextMatch[1])
    if (!Number.isSafeInteger(days) || days < 1 || days > 90) return null
    const start = new Date(now)
    start.setHours(0, 0, 0, 0)
    const end = new Date(start)
    end.setDate(end.getDate() + days - 1)
    end.setHours(23, 59, 59, 999)
    return { start, end }
  }
  return null
}

export function isDateGroupedFilter(filter) {
  return ['today', 'tomorrow', 'recent7'].includes(filter) || Boolean(customTimeFilterRange(filter))
}

export function customTimeFilterLabel(filter) {
  if (filter === 'day:-1') return '昨天'
  if (filter === 'day:2') return '后天'
  const match = /^next:(\d+)$/.exec(filter)
  return match && customTimeFilterRange(filter) ? `${Number(match[1])} 天内` : ''
}
