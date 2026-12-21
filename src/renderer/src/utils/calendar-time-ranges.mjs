export function calendarTimeRanges(currentMinute, overrides = {}, pxPerMinute = 1.15) {
  const defaults = { before: currentMinute < 6 * 60, after: currentMinute >= 18 * 60 }
  return [
    { id: 'before', start: 0, end: 6 * 60 },
    { id: 'current', start: 6 * 60, end: 22 * 60 },
    { id: 'after', start: 22 * 60, end: 24 * 60 }
  ].map((range) => {
    const expanded = range.id === 'current' || (overrides[range.id] ?? defaults[range.id])
    return { ...range, expanded, scale: expanded ? pxPerMinute : 32 / (range.end - range.start) }
  })
}

export function expandedCalendarInterval(start, end, ranges) {
  const visible = ranges.filter((range) => range.expanded && range.start < end && range.end > start)
  if (!visible.length) return null
  return { start: Math.max(start, visible[0].start), end: Math.min(end, visible[visible.length - 1].end) }
}
