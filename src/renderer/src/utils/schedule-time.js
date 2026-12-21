export function scheduleModeForTask(task = {}) {
  return task.scheduleMode
    || (task.startAt || task.endAt ? 'range' : task.dueAt ? 'point' : 'none')
}

export function taskOverdueBoundary(task = {}) {
  const mode = scheduleModeForTask(task)
  if (mode === 'date') {
    const value = task.dueAt || task.startAt
    if (!value) return null
    const date = new Date(value)
    if (Number.isNaN(date.getTime())) return null
    date.setHours(23, 59, 59, 999)
    return date
  }
  if (mode === 'range') return task.endAt || task.startAt || task.dueAt
  if (mode === 'point') return task.dueAt || task.startAt
  return null
}

export function isTaskOverdue(task = {}, now = new Date()) {
  if (task.status === 'done') return false
  const boundary = taskOverdueBoundary(task)
  if (!boundary) return false
  const date = new Date(boundary)
  return !Number.isNaN(date.getTime()) && date.getTime() < now.getTime()
}

export function taskScheduleDate(task = {}) {
  const boundary = taskOverdueBoundary(task)
  if (!boundary) return null
  const date = new Date(boundary)
  return Number.isNaN(date.getTime()) ? null : date
}

export function taskLocalDateKey(task = {}) {
  const date = taskScheduleDate(task)
  if (!date) return ''
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

export function isTaskBeforeToday(task = {}, now = new Date()) {
  const taskKey = taskLocalDateKey(task)
  if (!taskKey) return false
  const todayKey = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, '0')}-${String(now.getDate()).padStart(2, '0')}`
  return taskKey < todayKey
}
