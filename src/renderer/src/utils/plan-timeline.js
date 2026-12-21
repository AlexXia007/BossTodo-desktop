import { scheduleModeForTask } from './schedule-time.js'

export function startOfLocalDay(value) {
  const date = new Date(value)
  date.setHours(0, 0, 0, 0)
  return date
}

export function nextLocalDay(value) {
  const date = startOfLocalDay(value)
  date.setDate(date.getDate() + 1)
  return date
}

function validDate(value) {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

export function scheduledPlanSpan(task) {
  const mode = scheduleModeForTask(task)
  const start = validDate(task.startAt || task.dueAt)
  if (!start || mode === 'none') return null
  if (mode === 'date') return { start: startOfLocalDay(start), end: nextLocalDay(start), kind: 'date' }
  const end = mode === 'range' ? validDate(task.endAt) || start : start
  return { start, end: end < start ? start : end, kind: mode === 'range' && end > start ? 'range' : 'point' }
}

// Calendar columns retain equal widths even across daylight-saving transitions.
export function dayOffset(value, origin) {
  const date = new Date(value)
  const day = startOfLocalDay(date)
  const dayNumber = (item) => Date.UTC(item.getFullYear(), item.getMonth(), item.getDate()) / 86400000
  return dayNumber(day) - dayNumber(new Date(origin))
    + (date.getTime() - day.getTime()) / (nextLocalDay(day).getTime() - day.getTime())
}

export function planPlacement(span, origin, dayCount) {
  if (!span || !dayCount) return null
  const start = dayOffset(span.start, origin)
  const end = dayOffset(span.end, origin)
  if (start >= dayCount || end < 0 || (end === 0 && start < 0)) return null
  const left = Math.max(0, start)
  const right = Math.min(dayCount, end)
  return { left: left / dayCount * 100, width: Math.max(0, right - left) / dayCount * 100, kind: span.kind }
}
