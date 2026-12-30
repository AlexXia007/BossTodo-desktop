// Owner fields follow one rule: no assignee means "I am responsible" (ownerType boss).
export function ownerPatch(ownerId) {
  return ownerId === 'boss' || !ownerId
    ? { ownerType: 'boss', ownerContactId: null }
    : { ownerType: 'contact', ownerContactId: ownerId }
}

export function ownerFields(task = {}) {
  return ownerPatch(task.ownerType === 'contact' && task.ownerContactId ? task.ownerContactId : 'boss')
}
