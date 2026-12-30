export function taskMap(tasks = []) {
  return new Map(tasks.map((task) => [task.id, task]))
}

// True when `fromId` already depends on `toId` (directly or through a chain).
export function dependsTransitively(byId, fromId, toId, seen = new Set()) {
  if (fromId === toId) return true
  if (seen.has(fromId)) return false
  seen.add(fromId)
  return (byId.get(fromId)?.dependencyIds || []).some((id) => dependsTransitively(byId, id, toId, seen))
}

export function successorsOf(tasks = [], taskId) {
  return tasks.filter((task) => (task.dependencyIds || []).includes(taskId))
}
