const { requireSync, mergeChange, changedFields, MAX_CHANGES, MAX_OPERATION_BYTES } = require('@bosstodo/sync-contract');

const recordId = (record) => JSON.stringify([record.table, record.key]);
const taskKey = (id) => recordId({ table: 'tasks', key: JSON.stringify([id]) });
const groupId = (group) => JSON.stringify([group.parentId, group.listId]);
const inScope = (row, group) => row && !row.is_deleted
  && row.parent_task_id === group.parentId && row.list_id === group.listId;
const ordered = (rows) => [...rows].sort((a, b) => a.sort_order - b.sort_order || a.id.localeCompare(b.id)).map((row) => row.id);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function groupFor(change, operation) {
  return (operation.orderingGroups || []).find((group) => change.table === 'tasks'
    ? group.memberIds.includes((change.after || change.before)?.id)
    : change.table === 'task_dependencies' && group.includeDependencies
      && group.memberIds.includes((change.after || change.before)?.task_id));
}

function mergeOrderedChange(change, current, operation) {
  // A fresh desktop seeds Inbox before signing in. It is not a user edit;
  // retain the existing cloud Inbox (including any customization), never a tombstone.
  if (change.table==='lists' && !change.before && change.baseVersion===0
    && change.after?.id==='inbox' && change.after.name==='收集箱'
    && change.after.color==='#4F7DF3' && change.after.sort_order===0
    && change.after.created_at===change.after.updated_at && current?.value?.id==='inbox') {
    return {ok:true,value:current.value,fields:[]};
  }
  const group = groupFor(change, operation);
  if (!group) return mergeChange(change, current);
  if (change.table === 'task_dependencies') {
    // The entire declared graph is reviewed together, including edge removals.
    return { ok: true, value: change.after, fields: changedFields(current?.value || null, change.after) };
  }
  if (!current?.value || !change.before || !change.after
    || !inScope(change.before, group) || !inScope(change.after, group)) return mergeChange(change, current);
  const neutral = {
    ...change,
    before: { ...change.before, sort_order: current.value.sort_order },
    after: { ...change.after, sort_order: current.value.sort_order },
    fieldBaseVersions: { ...change.fieldBaseVersions, sort_order: current.version }
  };
  const result = mergeChange(neutral, current);
  if (!result.ok || !inScope(current.value, group)) return result;
  const value = { ...result.value, sort_order: change.after.sort_order };
  return { ...result, value, fields: changedFields(current.value, value) };
}

function dependencyRows(entities, members) {
  return [...entities.values()].filter((record) => record.table === 'task_dependencies'
    && record.value && members.has(record.value.task_id)).map((record) => record.value);
}

const edgeIds = (rows) => rows.map((row) => JSON.stringify([row.task_id, row.depends_on_task_id])).sort();

function orderingIssue(entities, operation, baseEntities = new Map()) {
  const groups = [];
  const taskChanges = new Map(operation.changes.filter((item) => item.table === 'tasks')
    .map((item) => [(item.after || item.before).id, item]));
  for (const group of operation.orderingGroups || []) {
    const memberSet = new Set(group.memberIds);
    const live = [...entities.values()].filter((record) => record.table === 'tasks' && inScope(record.value, group))
      .map((record) => record.value);
    const active = new Set(live.filter((row) => memberSet.has(row.id)).map((row) => row.id));
    const retained = group.memberIds.filter((id) => active.has(id) && inScope(baseEntities.get(taskKey(id))?.value, group));
    const beforeOrder = ordered(retained.map((id) => taskChanges.get(id).before));
    const currentOrder = ordered(retained.map((id) => baseEntities.get(taskKey(id)).value));
    const localCore = ordered(live.filter((row) => active.has(row.id)).map((row) => taskChanges.get(row.id).after));
    const localOrder = [...localCore, ...ordered(live.filter((row) => !memberSet.has(row.id)))];
    const remoteCore = ordered(live.filter((row) => inScope(baseEntities.get(taskKey(row.id))?.value, group))
      .map((row) => baseEntities.get(taskKey(row.id)).value));
    const remoteOrder = [...remoteCore, ...localOrder.filter((id) => !remoteCore.includes(id))];
    let localDependencies = [], remoteDependencies = [];
    let remoteEdgesChanged = false, edgesDiffer = false;
    if (group.includeDependencies) {
      const edges = operation.changes.filter((change) => change.table === 'task_dependencies'
        && active.has((change.after || change.before)?.task_id));
      const beforeDependencies = edges.map((change) => change.before).filter(Boolean);
      localDependencies = edges.map((change) => change.after).filter(Boolean);
      remoteDependencies = dependencyRows(baseEntities, active);
      remoteEdgesChanged = !same(edgeIds(beforeDependencies), edgeIds(remoteDependencies));
      edgesDiffer = !same(edgeIds(localDependencies), edgeIds(remoteDependencies));
    }
    if (!((!same(beforeOrder, currentOrder) && !same(localOrder, remoteOrder))
      || (remoteEdgesChanged && (edgesDiffer || !same(localOrder, remoteOrder))))) continue;
    const title = (id) => entities.get(taskKey(id))?.value?.title || baseEntities.get(taskKey(id))?.value?.title || '未命名事项';
    const edgesForUi = (rows, order) => rows.map((row) => ({
      taskId: row.task_id, targetId: row.depends_on_task_id, title: title(row.task_id), targetTitle: title(row.depends_on_task_id)
    })).sort((a, b) => order.indexOf(a.targetId) - order.indexOf(b.targetId)
      || order.indexOf(a.taskId) - order.indexOf(b.taskId) || a.targetId.localeCompare(b.targetId));
    const list = entities.get(recordId({ table: 'lists', key: JSON.stringify([group.listId]) }))?.value;
    groups.push({
      groupId: groupId(group), parentId: group.parentId, listId: group.listId,
      title: group.parentId ? `${title(group.parentId)} · 子事项` : list?.name || '同一清单',
      localOrder, remoteOrder,
      localItems: localOrder.map((id) => ({ id, title: title(id) })),
      remoteItems: remoteOrder.map((id) => ({ id, title: title(id) })),
      includeDependencies: group.includeDependencies,
      localDependencies, remoteDependencies,
      localRelations: edgesForUi(localDependencies, localOrder), remoteRelations: edgesForUi(remoteDependencies, remoteOrder),
      dependencyTaskIds: [...active]
    });
  }
  return groups.length ? { code: 'ORDERING_CONFLICT', groups } : null;
}

function applyOrderingChoices(entities, records, selections, operation, baseEntities, version) {
  const issue = orderingIssue(entities, operation, baseEntities);
  requireSync(issue, 'INVALID_ORDERING_CHOICE', '任务顺序已变化，请刷新后重新核对');
  requireSync(Array.isArray(selections) && selections.length === issue.groups.length,
    'INVALID_ORDERING_CHOICE', '请为每组任务顺序选择一种保留方案');
  const selected = new Map();
  for (const choice of selections) {
    requireSync(issue.groups.some((item) => item.groupId === choice?.groupId)
      && ['local', 'remote'].includes(choice.side) && !selected.has(choice.groupId),
    'INVALID_ORDERING_CHOICE', '任务顺序选择已变化，请刷新后重新核对');
    selected.set(choice.groupId, choice.side);
  }
  const write = (table, key, value) => {
    const id = recordId({ table, key }), previous = entities.get(id);
    const fields = changedFields(previous?.value || null, value);
    const record = { table, key, value, version, fieldVersions: {
      ...previous?.fieldVersions, ...Object.fromEntries(fields.map((field) => [field, version]))
    } };
    entities.set(id, record);
    const index = records.findIndex((item) => recordId(item) === id);
    if (index === -1) records.push(record);
    else records[index] = record;
  };
  for (const group of issue.groups) {
    const side = selected.get(group.groupId);
    const order = side === 'local' ? group.localOrder : group.remoteOrder;
    order.forEach((id, index) => {
      const previous = entities.get(taskKey(id));
      requireSync(inScope(previous?.value, group), 'INVALID_ORDERING_CHOICE', '事项所属位置已变化，请重新核对');
      write('tasks', previous.key, { ...previous.value, sort_order: index, updated_at: new Date().toISOString() });
    });
    if (group.includeDependencies) {
      const intended = side === 'local' ? group.localDependencies : group.remoteDependencies;
      const chosen = new Map(intended.map((row) => [JSON.stringify([row.task_id, row.depends_on_task_id]), row]));
      for (const row of dependencyRows(entities, new Set(group.dependencyTaskIds))) {
        const key = JSON.stringify([row.task_id, row.depends_on_task_id]);
        if (!chosen.has(key)) write('task_dependencies', key, null);
      }
      for (const [key, row] of chosen) write('task_dependencies', key, row);
    }
  }
  requireSync(records.length <= MAX_CHANGES
    && Buffer.byteLength(JSON.stringify(records), 'utf8') <= MAX_OPERATION_BYTES,
  'ORDERING_REPAIR_TOO_LARGE', '任务顺序调整涉及的资料过多，请先拆分操作');
}

module.exports = { mergeOrderedChange, orderingIssue, applyOrderingChoices };
