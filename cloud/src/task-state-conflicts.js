const { requireSync, changedFields, taskStateGroups, parentStateReason, MAX_CHANGES, MAX_OPERATION_BYTES } = require('@bosstodo/sync-contract');

const recordId = (record) => JSON.stringify([record.table, record.key]);
const taskId = (id) => recordId({ table: 'tasks', key: JSON.stringify([id]) });
const activated = (row) => ({
  ...row, is_deleted: 0, is_abandoned: 0,
  status: ['done', 'pending_review'].includes(row.status)
    ? ['todo', 'doing', 'paused'].includes(row.status_before_done) ? row.status_before_done : 'todo'
    : row.status,
  status_before_done: null, completed_at: null, acceptance_status: 'none'
});
const statusNames = { todo: '计划中', doing: '进行中', paused: '已暂停' };

function prepareTaskStates(entities) {
  const plans = new Map();
  const groups = taskStateGroups([...entities.values()]).map((group) => {
    const reopen = new Map();
    let row = entities.get(taskId(group.parentId)).value;
    while (row) {
      requireSync(!reopen.has(row.id), 'DEPENDENCY_CYCLE', '父子事项关系形成循环，请先核对关系');
      const next = activated(row);
      reopen.set(row.id, next);
      const parent = entities.get(taskId(next.parent_task_id))?.value;
      row = parent && parentStateReason(parent, next) ? parent : null;
    }
    const canReopen = reopen.size <= MAX_CHANGES
      && Buffer.byteLength(JSON.stringify([...reopen.values()]), 'utf8') <= MAX_OPERATION_BYTES;
    plans.set(group.parentId, { ...group, reopen, canReopen });
    return {
      ...group, canReopen,
      reopenReason: canReopen ? '' : '关联层级过多，需要先单独处理上级事项',
      reopens: [...reopen.values()].map((item) => ({ id: item.id, title: item.title, statusLabel: statusNames[item.status] }))
    };
  });
  return { plans, view: { code: 'TASK_STATE_CONFLICT', groups } };
}

function applyTaskStateChoices(entities, records, selections, version) {
  const { plans } = prepareTaskStates(entities);
  requireSync(Array.isArray(selections) && selections.length === plans.size,
    'INVALID_TASK_STATE_CHOICE', '请为每组状态冲突选择一种处理方式');
  const selected = new Map();
  for (const choice of selections) {
    const plan = choice && plans.get(choice.parentId);
    requireSync(plan && ['detach', 'reopen'].includes(choice.action) && !selected.has(choice.parentId)
      && (choice.action !== 'reopen' || plan.canReopen),
    'INVALID_TASK_STATE_CHOICE', '事项状态选择已变化或不属于当前预览，请重新核对');
    selected.set(choice.parentId, choice.action);
  }
  const write = (row) => {
    const key = taskId(row.id), previous = entities.get(key);
    const value = { ...row, updated_at: new Date().toISOString() };
    const record = { ...previous, value, version,
      fieldVersions: { ...previous.fieldVersions,
        ...Object.fromEntries(changedFields(previous.value, value).map((field) => [field, version])) } };
    entities.set(key, record);
    const index = records.findIndex((item) => recordId(item) === key);
    if (index === -1) records.push(record);
    else records[index] = record;
  };
  for (const [parentId, action] of selected) {
    if (action !== 'reopen') continue;
    for (const [id] of plans.get(parentId).reopen) {
      requireSync(selected.get(id) !== 'detach', 'INVALID_TASK_STATE_CHOICE',
        '重新打开上级事项与保留其状态的选择冲突，请重新核对');
      write(activated(entities.get(taskId(id)).value));
    }
  }
  for (const [parentId, action] of selected) {
    if (action !== 'detach') continue;
    for (const child of plans.get(parentId).children) {
      write({ ...entities.get(taskId(child.id)).value, parent_task_id: null });
    }
  }
  requireSync(records.length <= MAX_CHANGES
    && Buffer.byteLength(JSON.stringify(records), 'utf8') <= MAX_OPERATION_BYTES,
  'TASK_STATE_REPAIR_TOO_LARGE', '这组状态调整过大，本机修改已保留，请先单独处理相关事项');
}

module.exports = { prepareTaskStates, applyTaskStateChoices };
