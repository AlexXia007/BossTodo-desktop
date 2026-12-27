const { requireSync, changedFields, validateGraph } = require('@bosstodo/sync-contract');
const { missingReferences } = require('./reference-conflicts');
const { prepareTaskStates } = require('./task-state-conflicts');
const { orderingIssue, mergeOrderedChange } = require('./ordering-conflicts');

const recordId = (record) => JSON.stringify([record.table, record.key]);

function cyclicRelations(entities) {
  const tasks = new Map([...entities.values()].filter((item) => item.table === 'tasks' && item.value)
    .map((item) => [item.value.id, item.value]));
  const relations = [];
  for (const record of entities.values()) {
    const row = record.value;
    if (!row) continue;
    if (record.table === 'tasks' && row.parent_task_id) {
      relations.push({ table: record.table, key: record.key, taskId: row.id, targetId: row.parent_task_id });
    } else if (record.table === 'task_dependencies') {
      relations.push({ table: record.table, key: record.key, taskId: row.task_id, targetId: row.depends_on_task_id });
    }
  }
  const forward = new Map([...tasks.keys()].map((id) => [id, []]));
  const backward = new Map([...tasks.keys()].map((id) => [id, []]));
  for (const edge of relations) {
    if (!tasks.has(edge.taskId) || !tasks.has(edge.targetId)) continue;
    forward.get(edge.taskId).push(edge.targetId);
    backward.get(edge.targetId).push(edge.taskId);
  }
  // Iterative strongly connected components avoid call-stack limits on deep task trees.
  const visited = new Set(), order = [];
  for (const root of tasks.keys()) {
    const stack = [[root, false]];
    while (stack.length) {
      const [id, exiting] = stack.pop();
      if (exiting) { order.push(id); continue; }
      if (visited.has(id)) continue;
      visited.add(id);
      stack.push([id, true]);
      for (const next of forward.get(id)) if (!visited.has(next)) stack.push([next, false]);
    }
  }
  const components = new Map(), sizes = new Map();
  for (const root of order.reverse()) {
    if (components.has(root)) continue;
    const stack = [root];
    let count = 0;
    while (stack.length) {
      const id = stack.pop();
      if (components.has(id)) continue;
      components.set(id, root);
      count++;
      for (const next of backward.get(id)) if (!components.has(next)) stack.push(next);
    }
    sizes.set(root, count);
  }
  return relations.filter((edge) => components.has(edge.taskId)
    && components.get(edge.taskId) === components.get(edge.targetId)
    && (edge.taskId === edge.targetId || sizes.get(components.get(edge.taskId)) > 1))
    .sort((a, b) => recordId(a).localeCompare(recordId(b)))
    .map((edge) => ({ ...edge, title: tasks.get(edge.taskId).title, targetTitle: tasks.get(edge.targetId).title }));
}

function structureIssue(entities, operation, restoredIds = new Set(), baseEntities = new Map(), orderingResolved = false) {
  const changes = operation.changes;
  let graphError = null;
  try { validateGraph([...entities.values()]); } catch (error) {
    if (error.code === 'INVALID_REFERENCE') {
      const groups = missingReferences(entities);
      if (groups.length) return { code: 'MISSING_REFERENCES', groups };
    }
    if (error.code === 'TASK_STATE_CONFLICT') return prepareTaskStates(entities).view;
    if (error.code !== 'DEPENDENCY_CYCLE') throw error;
    graphError = error;
  }
  const ordering = !orderingResolved && orderingIssue(entities, operation, baseEntities);
  if (ordering) return ordering;
  if (!graphError) return null;
  const changedRelations = new Map(changes.filter((change) => change.table === 'task_dependencies'
    || (change.table === 'tasks' && change.before?.parent_task_id !== change.after?.parent_task_id))
    .map((change) => [recordId(change), change]));
  return {
    code: 'DEPENDENCY_CYCLE',
    relations: cyclicRelations(entities).map((edge) => {
      const change = changedRelations.get(recordId(edge));
      const local = change?.after && (edge.table === 'task_dependencies'
        || change.after.parent_task_id === edge.targetId);
      return { ...edge, source: restoredIds.has(recordId(edge)) ? 'restored' : local ? 'local' : 'remote' };
    })
  };
}

function removeRelations(entities, records, selections, version) {
  requireSync(Array.isArray(selections), 'INVALID_STRUCTURE_CHOICE', '关系调整格式无效，请重新核对');
  if (!selections.length) return;
  const allowed = new Map(cyclicRelations(entities).map((edge) => [recordId(edge), edge]));
  const seen = new Set();
  for (const choice of selections) {
    requireSync(choice && ['tasks', 'task_dependencies'].includes(choice.table)
      && typeof choice.key === 'string' && typeof choice.targetId === 'string',
    'INVALID_STRUCTURE_CHOICE', '关系调整格式无效，请重新核对');
    const id = recordId(choice);
    const edge = allowed.get(id);
    requireSync(edge && choice.targetId === edge.targetId && !seen.has(id),
      'INVALID_STRUCTURE_CHOICE', '这条关系不属于当前循环，请刷新后重新选择');
    seen.add(id);
    const previous = entities.get(id);
    const value = edge.table === 'tasks'
      ? { ...previous.value, parent_task_id: null, updated_at: new Date().toISOString() } : null;
    const updated = {
      ...previous, value, version,
      fieldVersions: { ...previous.fieldVersions,
        ...Object.fromEntries(changedFields(previous.value, value).map((field) => [field, version])) }
    };
    entities.set(id, updated);
    const index = records.findIndex((item) => recordId(item) === id);
    if (index === -1) records.push(updated);
    else records[index] = updated;
  }
}

// Receipts cover the original operation. Additional, explicitly selected repairs
// are delivered in the same revision through the normal bounded download.
function receiptRecords(records, operation) {
  const ids = new Set(operation.changes.map(recordId));
  return records.filter((record) => ids.has(recordId(record)));
}

function conflictPreview(operation, entities, revision) {
  const changes = operation.changes.map((change) => {
    const current = entities.get(recordId(change));
    const merged = mergeOrderedChange(change, current, operation);
    return { ...change, remote: current?.value || null, conflicts: merged.ok ? [] : merged.conflict.fields };
  });
  const labels = {};
  for (const record of entities.values()) {
    if (record.value && ['tasks', 'contacts', 'lists'].includes(record.table)) {
      labels[`${record.table}:${record.value.id}`] = record.table === 'tasks' ? record.value.title : record.value.name;
    }
  }
  return { operationId: operation.operationId, revision, changes, labels };
}

module.exports = { structureIssue, removeRelations, receiptRecords, conflictPreview };
