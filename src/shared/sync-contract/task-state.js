function parentStateReason(parent, child) {
  if (child.is_deleted) return null;
  if (parent.is_deleted) return 'deleted';
  if (child.is_abandoned) return null;
  if (parent.is_abandoned) return 'abandoned';
  if (child.is_required && child.status !== 'done') {
    if (parent.status === 'done') return 'done';
    if (parent.status === 'pending_review') return 'pending_review';
  }
  return null;
}

function taskStateGroups(records) {
  const tasks = new Map(records.filter((record) => record.table === 'tasks' && record.value)
    .map((record) => [record.value.id, record.value]));
  const groups = new Map();
  const labels = { deleted: '已删除', abandoned: '已放弃', done: '已完成', pending_review: '待验收' };
  for (const child of tasks.values()) {
    const parent = tasks.get(child.parent_task_id);
    if (!parent) continue;
    const reason = parentStateReason(parent, child);
    if (!reason) continue;
    if (!groups.has(parent.id)) groups.set(parent.id, {
      parentId: parent.id, title: parent.title, state: reason, stateLabel: labels[reason], children: []
    });
    groups.get(parent.id).children.push({ id: child.id, title: child.title });
  }
  return [...groups.values()];
}

module.exports = { parentStateReason, taskStateGroups };
