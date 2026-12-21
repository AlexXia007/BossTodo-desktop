// Each connected group shares a width. Endpoints that merely touch can reuse a column.
export function layoutCalendarColumns(events) {
  const sorted = [...events].sort((a, b) => a.startMinute - b.startMinute
    || b.endMinute - a.endMinute || String(a.task.id).localeCompare(String(b.task.id)))
  const result = []
  let group = []
  let columnEnds = []
  let groupEnd = -Infinity
  function finishGroup() {
    for (const event of group) result.push({ ...event, columns: columnEnds.length })
    group = []
    columnEnds = []
  }
  for (const event of sorted) {
    if (event.startMinute >= groupEnd) finishGroup()
    const free = columnEnds.findIndex(end => end <= event.startMinute)
    const column = free === -1 ? columnEnds.length : free
    columnEnds[column] = event.endMinute
    groupEnd = Math.max(groupEnd, event.endMinute)
    group.push({ ...event, column })
  }
  finishGroup()
  return result
}
