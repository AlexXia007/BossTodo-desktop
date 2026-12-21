export function matchesResponsibility(task, category, actor = {}) {
  const isMe = (userId, actorId) => Boolean((actor.userId && userId === actor.userId) || (actor.actorId && actorId === actor.actorId))
  if (category === 'responsibility:all') return true
  if (category === 'responsibility:mine') {
    if (task.ownerUserId || task.ownerActorId) return isMe(task.ownerUserId, task.ownerActorId)
    return task.ownerType === 'boss'
  }
  if (category === 'responsibility:assigned') return task.ownerType === 'contact'
    && !isMe(task.ownerUserId, task.ownerActorId) && isMe(task.assignedByUserId, task.assignedByActorId)
  if (category === 'responsibility:created') return isMe(task.creatorUserId, task.creatorActorId)
  if (category === 'responsibility:unassigned') return task.ownerType === 'unassigned' || !task.ownerType
  return false
}
