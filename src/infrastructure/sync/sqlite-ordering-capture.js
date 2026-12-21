const { TABLES, entityKey, changedFields } = require('../../shared/sync-contract');

const scope = (row) => JSON.stringify([row.parent_task_id, row.list_id]);

// Run inside the business transaction. Untouched siblings and edges are part
// of the user's ordering intent, not guesses reconstructed from cloud rows.
async function captureOrdering(db, grouped) {
  const candidates = new Map();
  for (const change of grouped.values()) {
    if (change.table !== 'tasks' || !change.before || !change.after
      || change.before.is_deleted || change.after.is_deleted
      || scope(change.before) !== scope(change.after) || change.before.sort_order === change.after.sort_order) continue;
    candidates.set(scope(change.after), { parentId: change.after.parent_task_id, listId: change.after.list_id });
  }
  const changedEdgeSources = new Set([...grouped.values()].filter((change) =>
    change.table === 'task_events' && ['chain_reordered', 'chain_item_inserted'].includes(change.after?.event_type))
    .map((change) => change.after.task_id));
  for (const change of grouped.values()) {
    if (change.table !== 'tasks' || !change.after || !changedEdgeSources.has(change.after.id)) continue;
    const id = scope(change.after);
    const touchedSiblings = [...grouped.values()].filter((item) => item.table === 'tasks'
      && item.after && scope(item.after) === id);
    if (touchedSiblings.length > 1) candidates.set(id, {
      parentId: change.after.parent_task_id, listId: change.after.list_id
    });
  }
  const groups = [];
  const included = new Set();
  for (const [id, group] of candidates) {
    const taskChanges = [...grouped.values()].filter((change) => change.table === 'tasks'
      && [change.before, change.after].some((row) => row && scope(row) === id));
    // Cross-scope moves and deletions keep their existing explicit conflict path.
    if (taskChanges.some((change) => !change.before || !change.after
      || change.before.is_deleted !== change.after.is_deleted || scope(change.before) !== scope(change.after))) continue;
    const rows = await db.all(`SELECT ${TABLES.tasks.columns.join(', ')} FROM tasks
      WHERE parent_task_id IS ? AND list_id = ? AND is_deleted = 0`, group.parentId, group.listId);
    if (rows.length < 2) continue;
    group.memberIds = rows.map((row) => row.id).sort();
    const members = new Set(group.memberIds);
    group.includeDependencies = [...grouped.values()].some((change) => change.table === 'task_dependencies'
      && members.has((change.after || change.before)?.task_id) && (!change.before || !change.after));
    for (const row of rows) {
      const key = entityKey('tasks', row), id = `tasks:${key}`;
      if (!grouped.has(id)) grouped.set(id, { table: 'tasks', key, before: row, after: row });
      included.add(id);
    }
    if (group.includeDependencies) {
      const dependencies = await db.all(`SELECT ${TABLES.task_dependencies.columns.join(', ')} FROM task_dependencies`);
      for (const row of dependencies.filter((row) => members.has(row.task_id))) {
        const key = entityKey('task_dependencies', row), id = `task_dependencies:${key}`;
        if (!grouped.has(id)) grouped.set(id, { table: 'task_dependencies', key, before: row, after: row });
        included.add(id);
      }
      for (const [id, change] of grouped) {
        if (change.table === 'task_dependencies' && members.has((change.after || change.before)?.task_id)) included.add(id);
      }
    }
    groups.push(group);
  }
  return { groups, changes: [...grouped].filter(([id, change]) =>
    included.has(id) || changedFields(change.before, change.after).length).map(([, change]) => change) };
}

module.exports = captureOrdering;
