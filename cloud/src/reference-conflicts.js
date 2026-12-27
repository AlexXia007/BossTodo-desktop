const { requireSync, changedFields, MAX_CHANGES, MAX_OPERATION_BYTES } = require('@bosstodo/sync-contract');

const id = (table, key) => JSON.stringify([table, key]);
const targetKey = (value) => JSON.stringify([value]);
const names = { tasks: '事项', contacts: '联系人', lists: '清单' };

function references(record) {
  const row = record.value;
  if (!row) return [];
  const fields = record.table === 'tasks'
    ? [['list_id', 'lists'], ['parent_task_id', 'tasks'], ['owner_contact_id', 'contacts']]
    : record.table === 'task_dependencies' ? [['task_id', 'tasks'], ['depends_on_task_id', 'tasks']]
      : record.table === 'task_participants' ? [['task_id', 'tasks'], ['contact_id', 'contacts']]
        : ['task_events', 'task_reminders'].includes(record.table) ? [['task_id', 'tasks']]
          : record.table === 'task_plan_confirmations' ? [['root_task_id', 'tasks']] : [];
  return fields.filter(([field]) => row[field]).map(([field, table]) => ({ field, table, key: targetKey(row[field]) }));
}

function missingReferences(entities) {
  const groups = new Map();
  for (const record of entities.values()) {
    for (const reference of references(record)) {
      const key = id(reference.table, reference.key);
      if (entities.get(key)?.value) continue;
      // Unknown identifiers are not a restoration invitation and may belong to another account.
      requireSync(entities.has(key), 'INVALID_REFERENCE', '关联资料不存在于当前账号，不能恢复未知记录');
      if (!groups.has(key)) groups.set(key, { table: reference.table, key: reference.key, references: [] });
      groups.get(key).references.push({ table: record.table, key: record.key, field: reference.field });
    }
  }
  return [...groups.values()];
}

function effect(reference, entities) {
  const row = entities.get(id(reference.table, reference.key)).value;
  const task = reference.table === 'tasks' ? row
    : entities.get(id('tasks', targetKey(row.task_id || row.root_task_id)))?.value;
  const title = task?.title || '已删除事项';
  if (reference.field === 'parent_task_id') return `“${title}”保留为独立事项`;
  if (reference.field === 'list_id') return `“${title}”转入收集箱`;
  if (reference.field === 'owner_contact_id') return `“${title}”改为我负责`;
  if (reference.table === 'task_dependencies') return `取消“${title}”的一条前置关系`;
  if (reference.table === 'task_participants') return `取消“${title}”的一条协作关系`;
  if (reference.table === 'task_reminders') return `不保留提醒：${row.message || row.remind_at}`;
  if (reference.table === 'task_events') return `不保留进展：${row.content}`;
  return '不保留已删除事项的安排确认记录';
}

async function prepareReferences(entities, loadRecord) {
  const groups = missingReferences(entities);
  const cache = new Map(), plans = new Map(), view = [];
  const load = async (table, key) => {
    const identity = id(table, key);
    if (!cache.has(identity)) cache.set(identity, await loadRecord(table, key));
    return cache.get(identity);
  };
  for (const group of groups) {
    const rootId = id(group.table, group.key);
    const original = await load(group.table, group.key);
    const restored = new Map();
    const queue = [{ table: group.table, key: group.key }];
    let reason = '';
    for (let index = 0; index < queue.length; index++) {
      const target = queue[index], key = id(target.table, target.key);
      if (entities.get(key)?.value || restored.has(key)) continue;
      if (!entities.has(key)) { reason = '关联资料不属于当前账号，无法自动恢复'; break; }
      const value = await load(target.table, target.key);
      if (!value) { reason = '没有可用的历史版本'; break; }
      restored.set(key, { ...target, value });
      if (restored.size > MAX_CHANGES) { reason = '关联资料过多，需要单独恢复'; break; }
      queue.push(...references({ ...target, value }));
    }
    if (!reason && Buffer.byteLength(JSON.stringify([...restored.values()]), 'utf8') > MAX_OPERATION_BYTES) {
      reason = '历史资料过大，需要单独恢复';
    }
    const canDetach = !group.references.some((reference) => reference.field === 'list_id')
      || Boolean(entities.get(id('lists', targetKey('inbox')))?.value);
    const plan = { ...group, restored, canRestore: !reason, canDetach };
    plans.set(rootId, plan);
    view.push({
      table: group.table, key: group.key, title: original?.title || original?.name || `已删除的${names[group.table]}`,
      typeName: names[group.table], canRestore: plan.canRestore, restoreReason: reason,
      canDetach, detachReason: canDetach ? '' : '收集箱也不可用，请先恢复清单',
      effects: group.references.map((reference) => effect(reference, entities)),
      restores: [...restored.values()].map((record) => ({
        table: record.table, key: record.key,
        title: record.value.title || record.value.name, typeName: names[record.table]
      }))
    });
  }
  return { plans, view: { code: 'MISSING_REFERENCES', groups: view } };
}

function applyReferenceChoices(entities, records, selections, prepared, version) {
  requireSync(Array.isArray(selections) && selections.length === prepared.plans.size,
    'INVALID_REFERENCE_CHOICE', '请为每组失效关联选择一个处理方式');
  const selected = new Map();
  for (const choice of selections) {
    requireSync(choice && typeof choice.table === 'string' && typeof choice.key === 'string'
      && ['restore', 'detach'].includes(choice.action), 'INVALID_REFERENCE_CHOICE', '关联处理选择无效');
    const key = id(choice.table, choice.key), plan = prepared.plans.get(key);
    requireSync(plan && !selected.has(key) && (choice.action === 'restore' ? plan.canRestore : plan.canDetach),
      'INVALID_REFERENCE_CHOICE', '这组关联已变化或无法按所选方式处理，请重新查看');
    selected.set(key, choice.action);
  }
  const write = (table, key, value) => {
    const previous = entities.get(id(table, key));
    const record = {
      table, key, value, version,
      fieldVersions: { ...previous?.fieldVersions,
        ...Object.fromEntries(changedFields(previous?.value || null, value).map((field) => [field, version])) }
    };
    entities.set(id(table, key), record);
    const index = records.findIndex((item) => item.table === table && item.key === key);
    if (index < 0) records.push(record);
    else records[index] = record;
  };
  const restoredIds = new Set();
  for (const [key, action] of selected) {
    if (action !== 'restore') continue;
    for (const [restoreId, record] of prepared.plans.get(key).restored) {
      requireSync(selected.get(restoreId) !== 'detach', 'INVALID_REFERENCE_CHOICE',
        '恢复所需资料与保持删除的选择冲突，请重新核对');
      write(record.table, record.key, record.value);
      restoredIds.add(restoreId);
    }
  }
  for (const [key, action] of selected) {
    if (action !== 'detach') continue;
    for (const reference of prepared.plans.get(key).references) {
      const current = entities.get(id(reference.table, reference.key));
      if (!current?.value) continue;
      let value = null;
      if (reference.table === 'tasks') {
        value = { ...current.value, updated_at: new Date().toISOString() };
        if (reference.field === 'list_id') value.list_id = 'inbox';
        if (reference.field === 'parent_task_id') value.parent_task_id = null;
        if (reference.field === 'owner_contact_id') { value.owner_contact_id = null; value.owner_type = 'boss'; }
      }
      write(reference.table, reference.key, value);
    }
  }
  requireSync(records.length <= MAX_CHANGES
    && Buffer.byteLength(JSON.stringify(records), 'utf8') <= MAX_OPERATION_BYTES,
  'REFERENCE_REPAIR_TOO_LARGE', '这组恢复过大，不能分开覆盖现有资料，请先单独恢复关联资料');
  return restoredIds;
}

module.exports = { missingReferences, prepareReferences, applyReferenceChoices };
