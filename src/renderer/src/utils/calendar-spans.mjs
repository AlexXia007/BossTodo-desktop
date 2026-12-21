const sameLocalDay = (a, b) => a.getFullYear() === b.getFullYear()
  && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()

export function shiftCalendarSpan(event, edge, days) {
  const start = new Date(event.start)
  const end = new Date(event.end)
  if (edge !== 'end') start.setDate(start.getDate() + days)
  if (edge !== 'start') end.setDate(end.getDate() + days)
  if (start >= end) {
    const moving = edge === 'start' ? start : end
    const fixed = edge === 'start' ? end : start
    moving.setFullYear(fixed.getFullYear(), fixed.getMonth(), fixed.getDate())
    if (start >= end) moving.setDate(moving.getDate() + (edge === 'start' ? -1 : 1))
  }
  return { start, end }
}

export function isCalendarSpan(startValue, endValue) {
  if (!startValue || !endValue) return false
  const start = new Date(startValue)
  const end = new Date(endValue)
  // An exclusive midnight endpoint still belongs to the preceding calendar day.
  return end > start && !sameLocalDay(start, new Date(end.getTime() - 1))
}

export function layoutCalendarSpans(events, days) {
  if (!days.length) return { events: [], trackCount: 0 }
  const boundaries = days.map((day) => {
    const start = new Date(day.date)
    start.setHours(0, 0, 0, 0)
    const end = new Date(start)
    end.setDate(end.getDate() + 1)
    return { start, end }
  })
  const rangeStart = boundaries[0].start
  const rangeEnd = boundaries[boundaries.length - 1].end
  const visible = events.flatMap((event) => {
    if (!isCalendarSpan(event.start, event.end)) return []
    const start = new Date(event.start)
    const end = new Date(event.end)
    const columns = boundaries.flatMap((day, index) => end > day.start && start < day.end ? [index] : [])
    if (!columns.length) return []
    return [{
      ...event, start, end,
      startColumn: columns[0],
      endColumn: columns[columns.length - 1] + 1,
      continuesBefore: start < rangeStart,
      continuesAfter: end > rangeEnd
    }]
  }).sort((a, b) => a.startColumn - b.startColumn || b.endColumn - a.endColumn
    || a.start - b.start || String(a.task.id).localeCompare(String(b.task.id)))

  const trackEnds = []
  return {
    events: visible.map((event) => {
      let track = trackEnds.findIndex((endColumn) => endColumn <= event.startColumn)
      if (track < 0) track = trackEnds.length
      trackEnds[track] = event.endColumn
      return { ...event, track }
    }),
    trackCount: trackEnds.length
  }
}
