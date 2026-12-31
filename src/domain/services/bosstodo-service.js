const BossTodoRepository = require('../../infrastructure/persistence/bosstodo-repository');
const crypto = require('crypto');
const { planRecurrenceCycle } = require('./recurrence-cycle');
const {
  hasRelativeRule,
  isFloatingLocalDateTime,
  isScheduleChanged,
  materializeReminders,
  normalizeReminderRule,
  normalizeScheduleFields,
  nextRepeatScheduleFields,
  normalizeRepeatRule,
  schedulePatchForDate,
  scheduleAnchor,
  shiftScheduleFieldsByDelta,
  shiftScheduleFields,
  isTaskOverdue,
  taskOverdueAt
} = require('./schedule-rules');

const TASK_STATUSES = new Set(['todo', 'doing', 'pending_review', 'done']);
const RESTORABLE_STATUSES = new Set(['todo', 'doing', 'pending_review']);
const ACTIVE_STATUSES = new Set(['todo', 'doing', 'pending_review']);
const REMINDER_KINDS = new Set(['do', 'follow_up', 'waiting_reply', 'review', 'risk', 'meeting']);

function iso(value) {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function normalizeReminder(reminder = {}) {
  const rule = normalizeReminderRule(reminder.rule);
  const remindAt = rule?.mode === 'relative-date' && isFloatingLocalDateTime(reminder.remindAt)
    ? reminder.remindAt
    : iso(reminder.remindAt);
  if (!remindAt) throw new Error('提醒时间无效');
  return {
    ...reminder,
    remindAt,
    rule,
    kind: REMINDER_KINDS.has(reminder.kind) ? reminder.kind : 'do',
    message: String(reminder.message || '').trim(),
    reason: String(reminder.reason || '').trim(),
    nextAction: String(reminder.nextAction || '').trim(),
    suggestedFollowups: (reminder.suggestedFollowups || [])
      .map((item) => ({ ...item, remindAt: iso(item.remindAt) }))
      .filter((item) => item.remindAt)
  };
}

function zhDateTime(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate());
  const dayDiff = Math.round((target - today) / 86_400_000);
  const day = dayDiff === 0 ? '今天' : dayDiff === 1 ? '明天' : `${date.getMonth() + 1}月${date.getDate()}日`;
  return `${day}${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`;
}

function defaultPreDueReminder(dueAt) {
  const due = new Date(dueAt);
  const now = Date.now();
  if (Number.isNaN(due.getTime()) || due.getTime() <= now) return null;
  const lead = due.getTime() - now > 36 * 60 * 60_000 ? 24 * 60 * 60_000 : 30 * 60_000;
  return new Date(Math.max(now + 5 * 60_000, due.getTime() - lead)).toISOString();
}

function normalizeParticipants(input = {}) {
  if (Array.isArray(input.participants)) return input.participants;
  if (!Array.isArray(input.participantIds)) return [];
  return input.participantIds.filter(Boolean).map((contactId) => ({ contactId, role: 'collaborator' }));
}

function hasContactEvidence(input = {}) {
  return (input.ownerType === 'contact' && Boolean(input.ownerContactId))
    || Boolean(input.ownerContactId)
    || normalizeParticipants(input).some((item) => item?.contactId);
}

function validateReminderKinds(reminders = [], task = {}) {
  if (!Array.isArray(reminders)) return;
  if (!hasContactEvidence(task) && reminders.some((item) => ['follow_up', 'waiting_reply'].includes(item?.kind))) {
    throw new Error(`事项「${task.title || '未命名事项'}」的跟进提醒必须关联联系人`);
  }
}

function scheduleDeltaMs(previousTask = {}, nextTask = {}) {
  const previousAnchor = scheduleAnchor(previousTask);
  const nextAnchor = scheduleAnchor(nextTask);
  if (!previousAnchor || !nextAnchor) return 0;
  return nextAnchor.getTime() - previousAnchor.getTime();
}

// Reminder popup "改期": a date keeps the task's existing time of day; a date with a time
// sets a concrete point (or a range that keeps the original duration).
function rescheduleReminderPatch(task = {}, schedule = {}) {
  const day = String(schedule.date || '').trim();
  const time = String(schedule.time || '').trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return {};
  if (!time) return schedulePatchForDate(task, new Date(`${day}T00:00:00`).toISOString());
  const match = /^(\d{2}):(\d{2})$/.exec(time);
  if (!match) return {};
  const start = new Date(`${day}T00:00:00`);
  start.setHours(Number(match[1]), Number(match[2]), 0, 0);
  if (Number.isNaN(start.getTime())) return {};
  const startAt = start.toISOString();
  if (task.scheduleMode === 'range' && task.startAt && task.endAt) {
    const duration = new Date(task.endAt).getTime() - new Date(task.startAt).getTime();
    return {
      scheduleMode: 'range', dueAt: startAt, startAt,
      endAt: new Date(start.getTime() + (duration > 0 ? duration : 60 * 60_000)).toISOString()
    };
  }
  return { scheduleMode: 'point', dueAt: startAt, startAt: null, endAt: null };
}

function shiftAbsoluteReminder(reminder = {}, deltaMs = 0) {
  const rule = normalizeReminderRule(reminder.rule);
  if (!deltaMs || rule?.mode !== 'absolute' || !reminder.remindAt) return reminder;
  const shifted = new Date(new Date(reminder.remindAt).getTime() + deltaMs);
  if (Number.isNaN(shifted.getTime())) return reminder;
  const remindAt = shifted.toISOString();
  return {
    ...reminder,
    remindAt,
    rule: { ...rule, remindAt }
  };
}

function stableValue(value) {
  if (Array.isArray(value)) return value.map(stableValue);
  if (!value || typeof value !== 'object') return value;
  return Object.keys(value)
    .filter((key) => value[key] !== undefined)
    .sort()
    .reduce((result, key) => {
      result[key] = stableValue(value[key]);
      return result;
    }, {});
}

function taskPlanHash(plan = {}) {
  const { confirmationId, ...payload } = plan;
  return crypto.createHash('sha256').update(JSON.stringify(stableValue(payload))).digest('hex');
}

function startOfToday() {
  const date = new Date();
  date.setHours(0, 0, 0, 0);
  return date;
}

function endOfDays(days) {
  const date = startOfToday();
  date.setDate(date.getDate() + days);
  date.setHours(23, 59, 59, 999);
  return date;
}

class BossTodoService {
  constructor(repository) {
    this.repository = repository;
  }

  async getAllTasks(options = {}) {
    return this.repository.listTasks(options);
  }

  buildTree(tasks) {
    const byId = new Map(tasks.map((task) => [task.id, { ...task, children: [] }]));
    const roots = [];
    for (const task of byId.values()) {
      const parent = task.parentTaskId ? byId.get(task.parentTaskId) : null;
      if (parent) parent.children.push(task);
      else roots.push(task);
    }
    const sort = (items) => {
      items.sort((a, b) => a.sortOrder - b.sortOrder || a.createdAt.localeCompare(b.createdAt));
      items.forEach((item) => sort(item.children));
    };
    sort(roots);
    return roots;
  }

  enrichLocks(tasks) {
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const lockCache = new Map();
    const resolveLock = (taskId, path = new Set()) => {
      if (lockCache.has(taskId)) return lockCache.get(taskId);
      const task = byId.get(taskId);
      if (!task || path.has(taskId)) {
        return { isLocked: false, blockingTasks: [], lockInherited: false, lockSourceId: null, lockSourceTitle: '' };
      }
      const directBlocking = (task.dependencyIds || [])
        .map((id) => byId.get(id))
        .filter((dependency) => dependency && !dependency.isDeleted && !dependency.isAbandoned && dependency.status !== 'done');
      if (directBlocking.length) {
        const result = {
          isLocked: true,
          blockingTasks: directBlocking.map((item) => ({ id: item.id, title: item.title, status: item.status })),
          lockInherited: false,
          lockSourceId: task.id,
          lockSourceTitle: task.title
        };
        lockCache.set(taskId, result);
        return result;
      }
      const parent = task.parentTaskId ? byId.get(task.parentTaskId) : null;
      if (parent) {
        const inherited = resolveLock(parent.id, new Set(path).add(taskId));
        if (inherited.isLocked) {
          const result = {
            isLocked: true,
            blockingTasks: inherited.blockingTasks,
            lockInherited: true,
            lockSourceId: inherited.lockSourceId,
            lockSourceTitle: inherited.lockSourceTitle
          };
          lockCache.set(taskId, result);
          return result;
        }
      }
      const result = { isLocked: false, blockingTasks: [], lockInherited: false, lockSourceId: null, lockSourceTitle: '' };
      lockCache.set(taskId, result);
      return result;
    };
    return tasks.map((task) => {
      const lock = resolveLock(task.id);
      return {
        ...task,
        ...lock
      };
    });
  }

  async getSnapshot({ includeDeleted = false } = {}) {
    const [rawTasks, lists, contacts, contactRelationTags] = await Promise.all([
      this.repository.listTasks({ includeDeleted }),
      this.repository.listLists(),
      this.repository.listContacts(),
      this.repository.listContactRelationTags()
    ]);
    const tasks = this.enrichLocks(rawTasks);
    const currentActor = await this.repository.currentActor();
    return {
      tasks,
      tree: this.buildTree(tasks.filter((task) => !task.isDeleted)),
      lists,
      contacts,
      contactRelationTags,
      currentActor,
      counts: this.buildCounts(tasks)
    };
  }

  buildCounts(tasks) {
    const todayStart = startOfToday();
    const todayEnd = endOfDays(0);
    const tomorrowStart = startOfToday();
    tomorrowStart.setDate(tomorrowStart.getDate() + 1);
    const tomorrowEnd = endOfDays(1);
    const weekEnd = endOfDays(6);
    const active = tasks.filter((task) => !task.isDeleted && !task.isAbandoned && ACTIVE_STATUSES.has(task.status));
    const due = (task) => task.dueAt ? new Date(task.dueAt) : null;
    return {
      inbox: active.filter((task) => !task.dueAt).length,
      today: active.filter((task) => due(task) && due(task) >= todayStart && due(task) <= todayEnd).length,
      tomorrow: active.filter((task) => due(task) && due(task) >= tomorrowStart && due(task) <= tomorrowEnd).length,
      week: active.filter((task) => due(task) && due(task) >= todayStart && due(task) <= weekEnd).length,
      all: active.length,
      planned: active.filter((task) => task.status === 'todo').length,
      doing: active.filter((task) => task.status === 'doing').length,
      completed: tasks.filter((task) => !task.isDeleted && task.status === 'done').length,
      abandoned: tasks.filter((task) => !task.isDeleted && task.isAbandoned).length,
      trash: tasks.filter((task) => task.isDeleted).length
    };
  }

  async getTask(id) {
    const task = await this.repository.getTask(id, { includeDeleted: true });
    if (!task) throw new Error('事项不存在');
    const events = await this.repository.listEvents(id);
    const all = this.enrichLocks(await this.repository.listTasks({ includeDeleted: true }));
    const enriched = all.find((item) => item.id === id);
    return {
      ...enriched,
      children: all.filter((item) => item.parentTaskId === id).sort((a, b) => a.sortOrder - b.sortOrder),
      events
    };
  }

  async createTask(input = {}) {
    if (!String(input.title || '').trim()) throw new Error('事项标题不能为空');
    if (input.status !== undefined && !TASK_STATUSES.has(input.status)) throw new Error('事项状态无效');
    if (input.statusBeforeDone != null && !RESTORABLE_STATUSES.has(input.statusBeforeDone)) throw new Error('恢复事项状态无效');
    if (input.ownerType === 'contact' && !input.ownerContactId) {
      throw new Error('已委派事项必须选择负责人');
    }
    validateReminderKinds(input.reminders, input);
    const taskInput = input;
    const prepared = this.prepareTaskInput(taskInput);
    const task = await this.repository.insertTask({
      ...prepared,
      participants: normalizeParticipants(taskInput),
      reminders: prepared.reminders
    });
    if (task.parentTaskId) {
      await this.repository.updateTask(task.parentTaskId, { acceptanceRequired: true });
      await this.repository.appendEvent(task.parentTaskId, 'child_added', `新增子任务：${task.title}`, { childTaskId: task.id });
    }
    return task;
  }

  prepareTaskInput(input = {}, fallback = {}) {
    const schedule = normalizeScheduleFields(input, fallback);
    const task = { ...fallback, ...input, ...schedule };
    const reminders = input.reminders ?? fallback.reminders ?? [];
    return {
      ...input,
      ...schedule,
      reminders: materializeReminders(task, reminders).map(normalizeReminder)
    };
  }

  async createTaskPlan(plan = {}) {
    if (!plan.confirmationId) throw new Error('confirmationId 是确认写入的必要凭证');
    if (Array.isArray(plan.reminders) && plan.reminders.length) {
      throw new Error('计划顶层不接受 reminders；请把提醒放到 mainTask.reminders 或对应子任务的 reminders');
    }
    const payloadHash = taskPlanHash(plan);
    const existing = await this.repository.getConfirmation(plan.confirmationId);
    if (existing) {
      if (!existing.payloadHash || existing.payloadHash !== payloadHash) {
        throw new Error('confirmationId 已绑定其他版本的安排，请重新确认后生成新的确认凭证');
      }
      return { idempotent: true, rootTaskId: existing.rootTaskId, task: await this.getTask(existing.rootTaskId) };
    }
    if (!plan.mainTask?.title) throw new Error('主事项标题不能为空');
    const validateOwner = (item) => {
      if (item?.status !== undefined && !TASK_STATUSES.has(item.status)) {
        throw new Error(`事项「${item.title || '未命名事项'}」的状态无效`);
      }
      if (item?.statusBeforeDone != null && !RESTORABLE_STATUSES.has(item.statusBeforeDone)) {
        throw new Error(`事项「${item.title || '未命名事项'}」的恢复状态无效`);
      }
      if (item?.ownerType === 'contact' && !item.ownerContactId) {
        throw new Error(`委派事项「${item.title || '未命名事项'}」必须选择负责人`);
      }
      validateReminderKinds(item?.reminders, item);
      (item?.children || []).forEach(validateOwner);
    };
    validateOwner(plan.mainTask);
    (plan.subtasks || []).forEach(validateOwner);

    const referenceMap = new Map();
    let rootTask = null;
    await this.repository.transaction(async () => {
      const preparedMain = this.prepareTaskInput(plan.mainTask);
      rootTask = await this.repository.insertTask({
        ...preparedMain,
        participants: normalizeParticipants(plan.mainTask),
        parentTaskId: null,
        reminders: preparedMain.reminders,
        acceptanceRequired: plan.mainTask.acceptanceRequired ?? Boolean((plan.subtasks || plan.mainTask.children || []).length),
        source: plan.source || 'codex'
      });
      referenceMap.set(plan.mainTask.ref || plan.mainTask.tempId || 'root', rootTask.id);

      const pendingDependencies = [];
      const createChildren = async (children, parentTask) => {
        for (const child of children || []) {
          const childInput = child;
          const preparedChild = this.prepareTaskInput(childInput);
          const created = await this.repository.insertTask({
            ...preparedChild,
            participants: normalizeParticipants(childInput),
            parentTaskId: parentTask.id,
            listId: child.listId || parentTask.listId,
            reminders: preparedChild.reminders,
            dependencyIds: [],
            source: plan.source || 'codex'
          });
          referenceMap.set(child.ref || child.tempId || created.id, created.id);
          pendingDependencies.push({ taskId: created.id, refs: child.dependsOn || child.dependencyIds || [] });
          await createChildren(child.children || [], created);
        }
      };
      await createChildren(plan.subtasks || plan.mainTask.children || [], rootTask);

      for (const item of pendingDependencies) {
        const dependencyIds = item.refs.map((ref) => referenceMap.get(ref) || ref).filter(Boolean);
        await this.repository.replaceDependencies(item.taskId, dependencyIds);
      }
      await this.repository.saveConfirmation(plan.confirmationId, rootTask.id, payloadHash);
      await this.repository.appendEvent(rootTask.id, 'plan_confirmed', '老板已确认整套安排', {
        confirmationId: plan.confirmationId,
        createdTaskCount: referenceMap.size
      });
    });
    return { idempotent: false, rootTaskId: rootTask.id, task: await this.getTask(rootTask.id) };
  }

  async updateTask(id, patch = {}, { eventId, rescheduleProcessedReminders = false } = {}) {
    const current = await this.repository.getTask(id, { includeDeleted: true });
    if (!current) throw new Error('事项不存在');
    if (patch.status !== undefined && !TASK_STATUSES.has(patch.status)) throw new Error('事项状态无效');
    if (patch.statusBeforeDone !== undefined && patch.statusBeforeDone !== null
      && !RESTORABLE_STATUSES.has(patch.statusBeforeDone)) throw new Error('恢复事项状态无效');
    const nextOwnerType = patch.ownerType ?? current.ownerType;
    const nextOwnerContactId = Object.prototype.hasOwnProperty.call(patch, 'ownerContactId')
      ? patch.ownerContactId
      : current.ownerContactId;
    if (nextOwnerType === 'contact' && !nextOwnerContactId) {
      throw new Error('已委派事项必须选择负责人');
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'participantIds') && !Object.prototype.hasOwnProperty.call(patch, 'participants')) {
      patch.participants = normalizeParticipants(patch);
    }
    const scheduleChanged = isScheduleChanged(patch);
    if (scheduleChanged) {
      const schedule = normalizeScheduleFields(patch, current);
      patch = { ...patch, ...schedule };
    }
    if (patch.reminders || scheduleChanged) {
      const nextTask = { ...current, ...patch };
      const incomingReminders = Object.prototype.hasOwnProperty.call(patch, 'reminders')
        ? patch.reminders
        : current.reminders;
      const linkedReminders = scheduleChanged
        ? incomingReminders.map((reminder) => shiftAbsoluteReminder(reminder, scheduleDeltaMs(current, nextTask)))
        : incomingReminders;
      validateReminderKinds(linkedReminders, nextTask);
      if (nextTask.scheduleMode === 'none') {
        patch.reminders = linkedReminders.filter((item) => item.status !== 'scheduled');
      } else {
        patch.reminders = materializeReminders(nextTask, linkedReminders).map(normalizeReminder);
      }
    }
    if (nextOwnerType !== 'contact' && !Object.prototype.hasOwnProperty.call(patch, 'ownerContactId')) {
      patch = { ...patch, ownerContactId: null };
    }
    if (patch.dependencyIds) await this.assertNoDependencyCycle(id, patch.dependencyIds);
    const updateDeliveredReminderSchedule = scheduleChanged && ['scheduleMode', 'dueAt', 'startAt', 'endAt']
      .some((field) => patch[field] !== current[field]);
    const result = await this.repository.updateTask(id, patch, {
      rescheduleProcessedReminders, updateDeliveredReminderSchedule
    });
    await this.repository.appendEvent(id, 'updated', '更新事项', { fields: Object.keys(patch) }, { id: eventId });
    return result;
  }

  async assertNoDependencyCycle(taskId, dependencyIds) {
    const tasks = await this.repository.listTasks({ includeDeleted: true });
    const graph = new Map(tasks.map((task) => [task.id, task.dependencyIds]));
    graph.set(taskId, dependencyIds);
    const visit = (node, path = new Set()) => {
      if (path.has(node)) return true;
      const nextPath = new Set(path).add(node);
      return (graph.get(node) || []).some((dependency) => visit(dependency, nextPath));
    };
    if (visit(taskId)) throw new Error('前置事项形成了循环依赖');
  }

  async moveTask({ taskId, parentTaskId = null, listId, orderedIds }) {
    const tasks = await this.repository.listTasks({ includeDeleted: true });
    const task = tasks.find((item) => item.id === taskId);
    if (!task) throw new Error('事项不存在');
    if (parentTaskId === taskId) throw new Error('事项不能成为自己的子任务');
    const descendants = new Set();
    const collect = (parentId) => {
      tasks.filter((item) => item.parentTaskId === parentId).forEach((child) => {
        descendants.add(child.id);
        collect(child.id);
      });
    };
    collect(taskId);
    if (parentTaskId && descendants.has(parentTaskId)) throw new Error('不能把事项拖入自己的下级');
    const targetListId = listId || (parentTaskId
      ? tasks.find((item) => item.id === parentTaskId)?.listId
      : task.listId) || BossTodoRepository.DEFAULT_LIST_ID;
    const siblings = orderedIds?.length
      ? orderedIds
      : tasks
        .filter((item) => item.id !== taskId && item.parentTaskId === parentTaskId && item.listId === targetListId && !item.isDeleted)
        .sort((a, b) => a.sortOrder - b.sortOrder)
        .map((item) => item.id)
        .concat(taskId);
    await this.repository.reorderSiblings(parentTaskId, targetListId, siblings);
    for (const descendantId of descendants) {
      await this.repository.updateTask(descendantId, { listId: targetListId });
    }
    await this.repository.appendEvent(taskId, 'moved', parentTaskId ? '调整为子任务' : '调整事项层级', { parentTaskId, listId: targetListId });
    return this.getSnapshot();
  }

  dependencyComponent(tasks, startId) {
    const byId = new Map(tasks.filter((task) => !task.isDeleted).map((task) => [task.id, task]));
    if (!byId.has(startId)) return new Set();
    const neighbours = new Map([...byId.keys()].map((id) => [id, new Set()]));
    for (const task of byId.values()) {
      for (const dependencyId of task.dependencyIds || []) {
        if (!byId.has(dependencyId)) continue;
        neighbours.get(task.id).add(dependencyId);
        neighbours.get(dependencyId).add(task.id);
      }
    }
    const component = new Set([startId]);
    const queue = [startId];
    while (queue.length) {
      const currentId = queue.shift();
      for (const neighbourId of neighbours.get(currentId) || []) {
        if (component.has(neighbourId)) continue;
        component.add(neighbourId);
        queue.push(neighbourId);
      }
    }
    return component;
  }

  linearDependencyChain(tasks, startId) {
    const byId = new Map(tasks.filter((task) => !task.isDeleted).map((task) => [task.id, task]));
    const component = this.dependencyComponent(tasks, startId);
    if (component.size < 2) return new Set();

    const first = byId.get(startId);
    if (!first) return new Set();
    const sameContext = [...component].every((id) => {
      const task = byId.get(id);
      return task
        && task.parentTaskId === first.parentTaskId
        && task.listId === first.listId;
    });
    if (!sameContext) return new Set();

    const predecessors = new Map([...component].map((id) => [
      id,
      (byId.get(id)?.dependencyIds || []).filter((dependencyId) => component.has(dependencyId))
    ]));
    const successors = new Map([...component].map((id) => [id, []]));
    for (const [id, dependencyIds] of predecessors) {
      dependencyIds.forEach((dependencyId) => successors.get(dependencyId).push(id));
    }

    const hasBranch = [...component].some((id) =>
      predecessors.get(id).length > 1 || successors.get(id).length > 1
    );
    if (hasBranch) return new Set();

    const roots = [...component].filter((id) => predecessors.get(id).length === 0);
    const leaves = [...component].filter((id) => successors.get(id).length === 0);
    if (roots.length !== 1 || leaves.length !== 1) return new Set();
    return component;
  }

  async moveTaskGroup({ taskIds, parentTaskId = null, listId, orderedIds }) {
    const ids = [...new Set(taskIds || [])];
    if (ids.length < 2 || ids.length !== (taskIds || []).length) throw new Error('任务链成员无效');
    const tasks = await this.repository.listTasks({ includeDeleted: true });
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const groupTasks = ids.map((id) => byId.get(id));
    if (groupTasks.some((task) => !task || task.isDeleted)) throw new Error('任务链包含不存在的事项');
    const first = groupTasks[0];
    if (!groupTasks.every((task) => task.parentTaskId === first.parentTaskId && task.listId === first.listId)) {
      throw new Error('跨层级任务链不能整组移动');
    }
    const component = this.linearDependencyChain(tasks, first.id);
    if (component.size !== ids.length || ids.some((id) => !component.has(id))) throw new Error('必须提交完整任务链');
    const targetListId = listId || first.listId || BossTodoRepository.DEFAULT_LIST_ID;
    const descendants = new Set();
    const collect = (rootId) => {
      tasks.filter((item) => item.parentTaskId === rootId).forEach((child) => {
        descendants.add(child.id);
        collect(child.id);
      });
    };
    ids.forEach(collect);
    if (parentTaskId && (ids.includes(parentTaskId) || descendants.has(parentTaskId))) {
      throw new Error('不能把任务链拖入自己的下级');
    }
    const targetSiblings = tasks
      .filter((task) => !task.isDeleted && task.parentTaskId === parentTaskId && task.listId === targetListId)
      .map((task) => task.id);
    const expected = new Set([...targetSiblings.filter((id) => !ids.includes(id)), ...ids]);
    if (!Array.isArray(orderedIds)
      || orderedIds.length !== expected.size
      || orderedIds.some((id) => !expected.has(id))
      || new Set(orderedIds).size !== orderedIds.length) {
      throw new Error('任务链移动顺序无效');
    }
    await this.repository.reorderSiblings(parentTaskId, targetListId, orderedIds);
    for (const descendantId of descendants) {
      if (!ids.includes(descendantId)) await this.repository.updateTask(descendantId, { listId: targetListId });
    }
    await this.repository.appendEvent(first.id, 'group_moved', '整组调整任务链位置', { taskIds: ids, parentTaskId, listId: targetListId });
    return this.getSnapshot();
  }

  async reorderDependencyChain({ orderedIds }) {
    const ids = [...new Set(orderedIds || [])];
    if (ids.length < 2 || ids.length !== (orderedIds || []).length) throw new Error('任务链顺序无效');
    const tasks = await this.repository.listTasks({ includeDeleted: true });
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const chainTasks = ids.map((id) => byId.get(id));
    if (chainTasks.some((task) => !task || task.isDeleted)) throw new Error('任务链包含不存在的事项');
    const first = chainTasks[0];
    if (!chainTasks.every((task) => task.parentTaskId === first.parentTaskId && task.listId === first.listId)) {
      throw new Error('跨层级任务链不能调整先后顺序');
    }
    const component = this.linearDependencyChain(tasks, first.id);
    if (component.size !== ids.length || ids.some((id) => !component.has(id))) throw new Error('必须提交完整任务链');
    const siblingTasks = tasks
      .filter((task) => !task.isDeleted && task.parentTaskId === first.parentTaskId && task.listId === first.listId)
      .sort((left, right) => left.sortOrder - right.sortOrder);
    const chainSet = new Set(ids);
    const firstChainIndex = siblingTasks.findIndex((task) => chainSet.has(task.id));
    const insertionIndex = siblingTasks.slice(0, firstChainIndex).filter((task) => !chainSet.has(task.id)).length;
    const siblingOrder = siblingTasks.filter((task) => !chainSet.has(task.id)).map((task) => task.id);
    siblingOrder.splice(insertionIndex, 0, ...ids);
    await this.repository.reorderDependencyChain({
      orderedIds: ids,
      parentTaskId: first.parentTaskId,
      listId: first.listId,
      siblingOrder
    });
    await this.repository.appendEvent(first.id, 'chain_reordered', '调整任务链先后顺序', { orderedIds: ids });
    return this.getSnapshot();
  }

  async insertTaskIntoDependencyChain({ taskId, chainIds, orderedIds }) {
    const submittedChainIds = [...new Set(chainIds || [])];
    const finalIds = [...new Set(orderedIds || [])];
    if (!taskId || submittedChainIds.length < 2 || submittedChainIds.length !== (chainIds || []).length) {
      throw new Error('任务链成员无效');
    }
    if (submittedChainIds.includes(taskId)) throw new Error('该事项已经属于任务链');
    const expectedIds = new Set([...submittedChainIds, taskId]);
    if (finalIds.length !== expectedIds.size
      || finalIds.length !== (orderedIds || []).length
      || finalIds.some((id) => !expectedIds.has(id))) {
      throw new Error('插入任务链的顺序无效');
    }

    const tasks = await this.repository.listTasks({ includeDeleted: true });
    const byId = new Map(tasks.map((task) => [task.id, task]));
    const source = byId.get(taskId);
    const chainTasks = submittedChainIds.map((id) => byId.get(id));
    if (!source || source.isDeleted) throw new Error('要插入的事项不存在');
    if (chainTasks.some((task) => !task || task.isDeleted)) throw new Error('任务链包含不存在的事项');
    if (this.dependencyComponent(tasks, taskId).size > 1) throw new Error('该事项已经属于其他任务链');

    const first = chainTasks[0];
    if (!chainTasks.every((task) => task.parentTaskId === first.parentTaskId && task.listId === first.listId)) {
      throw new Error('跨层级任务链不能插入事项');
    }
    const component = this.linearDependencyChain(tasks, first.id);
    if (component.size !== submittedChainIds.length || submittedChainIds.some((id) => !component.has(id))) {
      throw new Error('必须提交完整任务链');
    }

    const descendants = new Set();
    const collect = (parentId) => {
      tasks.filter((item) => item.parentTaskId === parentId).forEach((child) => {
        descendants.add(child.id);
        collect(child.id);
      });
    };
    collect(taskId);
    if (first.parentTaskId && (first.parentTaskId === taskId || descendants.has(first.parentTaskId))) {
      throw new Error('不能把事项拖入自己的下级');
    }

    const chainSet = new Set(submittedChainIds);
    const targetSiblings = tasks
      .filter((task) => !task.isDeleted && task.parentTaskId === first.parentTaskId && task.listId === first.listId)
      .sort((left, right) => left.sortOrder - right.sortOrder);
    const firstChainIndex = targetSiblings.findIndex((task) => chainSet.has(task.id));
    const insertionIndex = targetSiblings
      .slice(0, firstChainIndex)
      .filter((task) => !chainSet.has(task.id) && task.id !== taskId).length;
    const siblingOrder = targetSiblings
      .filter((task) => !chainSet.has(task.id) && task.id !== taskId)
      .map((task) => task.id);
    siblingOrder.splice(insertionIndex, 0, ...finalIds);

    await this.repository.insertIntoDependencyChain({
      taskId,
      orderedIds: finalIds,
      parentTaskId: first.parentTaskId,
      listId: first.listId,
      siblingOrder,
      descendantIds: [...descendants]
    });
    await this.repository.appendEvent(taskId, 'chain_item_inserted', '加入任务链', { orderedIds: finalIds });
    return this.getSnapshot();
  }

  async startTask(id) {
    const task = await this.getTask(id);
    if (task.isLocked) throw new Error(this.lockMessage(task));
    const patch = { status: 'doing', acceptanceStatus: 'none' };
    if (!task.dueAt || task.scheduleMode === 'date') {
      patch.scheduleMode = 'point';
      patch.dueAt = nowIso();
      patch.startAt = null;
      patch.endAt = null;
      // A date-only reminder such as "提前 1 天 09:00" no longer describes
      // an active task that has just started. Do not carry those stale rules
      // into the new point-time schedule.
      patch.reminders = (task.reminders || [])
        .filter((item) => item.status !== 'scheduled' || item.rule?.mode !== 'relative-date')
        .map((item) => item.status === 'scheduled'
          ? {
              ...item,
              rule: item.rule?.mode === 'relative'
                ? item.rule
                : { mode: 'relative', beforeMinutes: 0 }
            }
          : item);
    }
    const updated = await this.updateTask(id, patch);
    await this.repository.appendEvent(id, 'started', '开始处理');
    return updated;
  }

  async shiftTaskSchedule(id, options = {}) {
    const task = await this.getTask(id);
    if (task.isDeleted || task.isAbandoned) throw new Error('已归档事项不能调整时间');
    const patch = options.targetDate
      ? schedulePatchForDate(task, options.targetDate)
      : shiftScheduleFields(task, options);
    const previousAnchor = scheduleAnchor(task);
    const nextAnchor = scheduleAnchor({ ...task, ...patch });
    const deltaMs = previousAnchor && nextAnchor
      ? nextAnchor.getTime() - previousAnchor.getTime()
      : 0;
    const allTasks = await this.repository.listTasks({ includeDeleted: true });
    const chainIds = [...this.linearDependencyChain(allTasks, id)]
      .filter((taskId) => taskId !== id);

    if (!chainIds.length || !deltaMs) {
      const updated = await this.updateTask(id, patch);
      await this.repository.appendEvent(id, 'schedule_shifted', '调整事项时间', {
        days: Number(options.days || 0),
        minutes: Number(options.minutes || 0),
        targetDate: options.targetDate || null,
        shiftedChain: false
      });
      return updated;
    }

    const byId = new Map(allTasks.map((item) => [item.id, item]));
    const updates = [
      { task, patch },
      ...chainIds
        .map((taskId) => byId.get(taskId))
        .filter((item) => item && !item.isDeleted && !item.isAbandoned)
        .map((item) => ({ task: item, patch: shiftScheduleFieldsByDelta(item, deltaMs) }))
    ];

    for (const item of updates) {
      if (item.patch.scheduleMode === 'none' && item.task.scheduleMode === 'none') continue;
      await this.updateTask(item.task.id, item.patch);
      await this.repository.appendEvent(item.task.id, 'schedule_shifted', '随任务链整体调整时间', {
        days: Number(options.days || 0),
        minutes: Number(options.minutes || 0),
        targetDate: options.targetDate || null,
        shiftedChain: true,
        sourceTaskId: id
      });
    }
    return this.getTask(id);
  }

  async rescheduleOverdueTasksToToday(taskIds = []) {
    const now = new Date();
    const targetDate = new Date(now);
    targetDate.setHours(0, 0, 0, 0);
      if (!Array.isArray(taskIds) || taskIds.length === 0) {
        return { count: 0, taskIds: [], targetDate: targetDate.toISOString() };
      }
      const requestedIds = new Set(taskIds.filter(Boolean));
      if (!requestedIds.size) {
        return { count: 0, taskIds: [], targetDate: targetDate.toISOString() };
      }
    const tasks = await this.repository.listTasks({ includeDeleted: true });
    const overdueTasks = tasks.filter((task) => !task.isDeleted
      && !task.isAbandoned
      && task.status !== 'done'
        && requestedIds.has(task.id)
      && isTaskOverdue(task, now));

    for (const task of overdueTasks) {
      // This intentionally updates each item directly. Moving one item through
      // shiftTaskSchedule would also move its dependency chain.
      const patch = schedulePatchForDate(task, targetDate);
      await this.updateTask(task.id, patch, { rescheduleProcessedReminders: true });
      await this.repository.appendEvent(task.id, 'schedule_rescheduled', '过期事项顺延至今天', {
        targetDate: targetDate.toISOString(),
        preserveScheduleShape: true,
        shiftedDependencyChain: false
      });
    }

    return {
      count: overdueTasks.length,
      taskIds: overdueTasks.map((task) => task.id),
      targetDate: targetDate.toISOString()
    };
  }

  async pauseTask(id) {
    const updated = await this.repository.updateTask(id, { status: 'todo' });
    await this.repository.appendEvent(id, 'paused', '暂停处理');
    return updated;
  }

  async advanceRecurringTask(task, note = '') {
    const repeatRule = normalizeRepeatRule(task.repeatRule);
    const nextSchedule = nextRepeatScheduleFields(task, repeatRule);
    if (!repeatRule || !nextSchedule || nextSchedule.scheduleMode === 'none') return null;

    const cycle = planRecurrenceCycle(task, nextSchedule);
    // Finish the previous occurrence before creating the next one, including
    // reminders already shown locally. Its rules remain available in history.
    await this.repository.closeOpenRemindersForTask(task.id, 'recurrence_advanced', note || '本次已完成');

    const updated = await this.updateTask(task.id, {
      ...nextSchedule,
      status: 'todo',
      statusBeforeDone: null,
      acceptanceStatus: 'none',
      completedAt: null,
      reminders: cycle.reminders
    }, { eventId: cycle.updateEventId });
    await this.repository.appendEvent(task.id, 'recurrence_advanced', note || '本次已完成，已安排下一次', {
      occurrenceSequence: cycle.sequence,
      completedReminderIds: cycle.completedReminderIds,
      nextReminderIds: cycle.reminders.map((item) => item.id)
    }, { id: cycle.eventId });
    return updated;
  }

  async completeTask(id, note = '') {
    const task = await this.getTask(id);
    if (task.status === 'done') return task;
    if (task.isLocked) throw new Error(this.lockMessage(task));
    const requiredChildren = task.children.filter((child) => child.isRequired && !child.isDeleted && !child.isAbandoned);
    const incompleteChildren = requiredChildren.filter((child) => child.status !== 'done');
    if (incompleteChildren.length) throw new Error(`还有 ${incompleteChildren.length} 个必要子任务未完成`);
    const needsReview = task.acceptanceRequired && requiredChildren.length > 0;
    if (!needsReview && normalizeRepeatRule(task.repeatRule)) {
      return this.advanceRecurringTask(task, note || '本次已完成，已安排下一次');
    }
    const updated = await this.repository.updateTask(id, {
      status: needsReview ? 'pending_review' : 'done',
        statusBeforeDone: needsReview ? (ACTIVE_STATUSES.has(task.status) ? task.status : task.statusBeforeDone) : task.status,
      acceptanceStatus: needsReview ? 'pending' : 'none',
      completedAt: needsReview ? null : nowIso()
    });
    await this.repository.appendEvent(id, needsReview ? 'submitted_for_review' : 'completed', note || (needsReview ? '提交老板验收' : '完成事项'));
    if (!needsReview) await this.repository.closeOpenRemindersForTask(id, 'task_completed', note || '事项已完成');
    await this.refreshParentReviewState(task.parentTaskId);
    return updated;
  }

  lockMessage(task) {
    const blockers = task.blockingTasks.map((item) => item.title).join('、');
    if (task.lockInherited && task.lockSourceTitle) {
      return `请先完成上级事项「${task.lockSourceTitle}」的前置事项：${blockers}`;
    }
    return `请先完成前置事项：${blockers}`;
  }

  async refreshParentReviewState(parentTaskId) {
    if (!parentTaskId) return;
    const parent = await this.getTask(parentTaskId);
    const required = parent.children.filter((child) => child.isRequired && !child.isDeleted && !child.isAbandoned);
    if (required.length && required.every((child) => child.status === 'done')) {
      const nextStatus = parent.acceptanceRequired ? 'pending_review' : 'done';
      const wasAlreadyInReview = parent.status === 'pending_review';
      await this.repository.updateTask(parentTaskId, {
        status: nextStatus,
        statusBeforeDone: parent.acceptanceRequired ? parent.statusBeforeDone : parent.status,
        acceptanceStatus: parent.acceptanceRequired ? 'pending' : 'none',
        completedAt: parent.acceptanceRequired ? null : nowIso()
      });
      if (!wasAlreadyInReview) {
        if (nextStatus === 'pending_review') {
          await this.repository.closeOpenRemindersForTask(parentTaskId, 'submitted_for_review', '事项已进入验收');
        }
        await this.repository.appendEvent(parentTaskId, nextStatus === 'pending_review' ? 'submitted_for_review' : 'completed', nextStatus === 'pending_review' ? '必要子任务已完成，等待老板验收' : '必要子任务已全部完成');
      }
      return;
    }
    const incomplete = required.some((child) => child.status !== 'done');
    if (incomplete && ['done', 'pending_review'].includes(parent.status)) {
      const restoredStatus = ACTIVE_STATUSES.has(parent.statusBeforeDone) && parent.statusBeforeDone !== 'pending_review'
        ? parent.statusBeforeDone
        : 'doing';
      await this.repository.updateTask(parentTaskId, {
        status: restoredStatus,
        statusBeforeDone: null,
        acceptanceStatus: 'none',
        completedAt: null
      });
      await this.repository.appendEvent(parentTaskId, 'reopened_by_child', '子任务恢复未完成，主事项回到进行中');
    }
    await this.refreshParentReviewState(parent.parentTaskId);
  }

  async reviewTask(id, { accepted, note = '', rework: reworkInput = {} } = {}) {
    const task = await this.getTask(id);
    if (task.status !== 'pending_review') throw new Error('当前事项不在待验收状态');
    if (accepted) {
      if (normalizeRepeatRule(task.repeatRule)) {
        return this.advanceRecurringTask(task, note || '验收通过，已安排下一次');
      }
      const updated = await this.repository.updateTask(id, {
        status: 'done',
        statusBeforeDone: task.status,
        acceptanceStatus: 'accepted',
        completedAt: nowIso()
      });
      await this.repository.appendEvent(id, 'review_accepted', note || '老板验收通过');
      await this.repository.closeOpenRemindersForTask(id, 'review_accepted', note || '老板验收通过');
      await this.refreshParentReviewState(task.parentTaskId);
      return updated;
    }

    if (!String(note || '').trim()) throw new Error('退回修改时请写明验收意见');
    const reworkDueAt = iso(reworkInput.dueAt);
    if (!reworkDueAt) throw new Error('退回修改时请确定返工交付时间');
    if (reworkInput.ownerType === 'contact' && !reworkInput.ownerContactId) {
      throw new Error('退回修改时请确定返工负责人');
    }
    const reworkReminders = (reworkInput.reminders || []).map(normalizeReminder);
    // 退回返工后，交付时间本身不足以形成闭环；默认留一条交付前进度提醒。
    // 老板明确提供提醒时，仍完全尊重原安排，不额外增加第二条。
    if (!reworkReminders.length) {
      const defaultReminderAt = new Date(new Date(reworkDueAt).getTime() - 60 * 60_000);
      const due = new Date(reworkDueAt);
      const remindAt = defaultReminderAt < new Date() ? due.toISOString() : defaultReminderAt.toISOString();
      reworkReminders.push(normalizeReminder({
        remindAt,
        kind: 'follow_up',
        message: `该看「${reworkInput.title || task.title}」的返工进度了。`,
        reason: `您已退回修改，返工需要在${zhDateTime(reworkDueAt)}前交付。`,
        nextAction: reworkInput.expectedResult || note
      }));
    }

    const delegatedChildren = task.children
      .filter((child) => !child.isDeleted && !child.isAbandoned && child.ownerType === 'contact');
    const deliverers = [...new Map(delegatedChildren
      .filter((child) => child.ownerContactId)
      .map((child) => [child.ownerContactId, child])).values()];
    // 只有一个明确的交付人时才给出建议；多人参与时不能静默把返工派错人。
    const inferredDeliverer = deliverers.length === 1 ? deliverers[0] : null;
    const reworkOwnerType = reworkInput.ownerType || inferredDeliverer?.ownerType || 'boss';
    const reworkOwnerContactId = reworkOwnerType === 'contact'
      ? (reworkInput.ownerContactId || inferredDeliverer?.ownerContactId) : null;
    const reworkHasResolvedContact = Boolean(reworkOwnerContactId);
    const safeReworkReminders = reworkReminders.map((item) => (
      !reworkHasResolvedContact && ['follow_up', 'waiting_reply'].includes(item.kind)
        ? { ...item, kind: 'do' }
        : item
    ));
    const hasExplicitOwner = Object.prototype.hasOwnProperty.call(reworkInput, 'ownerType')
      || Object.prototype.hasOwnProperty.call(reworkInput, 'ownerContactId');
    const rework = await this.repository.insertTask({
      ...reworkInput,
      title: reworkInput.title || (note ? `按审核意见修改：${note}` : '按审核意见修改'),
      parentTaskId: id,
      listId: task.listId,
      ownerType: reworkOwnerType,
      ownerContactId: reworkOwnerContactId,
      participants: normalizeParticipants(reworkInput),
      dueAt: reworkDueAt,
      reminders: safeReworkReminders,
      expectedResult: reworkInput.expectedResult || note,
      isRequired: true,
      source: 'review',
      needsCodexAttention: !hasExplicitOwner && deliverers.length > 1,
      codexAttentionReason: !hasExplicitOwner && deliverers.length > 1
        ? '返工涉及多位交付人，请老板确认由谁负责。'
        : ''
    });
    await this.repository.updateTask(id, { status: 'doing', acceptanceStatus: 'rejected' });
    await this.repository.appendEvent(id, 'review_rejected', note || '老板退回修改', { reworkTaskId: rework.id });
    return { task: await this.getTask(id), reworkTask: rework };
  }

  async reopenTask(id) {
    const task = await this.getTask(id);
    if (task.status !== 'done') return task;
    const restoredStatus = ACTIVE_STATUSES.has(task.statusBeforeDone) ? task.statusBeforeDone : 'todo';
    const updated = await this.repository.updateTask(id, {
      status: restoredStatus,
      statusBeforeDone: null,
      completedAt: null,
      acceptanceStatus: restoredStatus === 'pending_review' ? 'pending' : 'none'
    });
    await this.repository.appendEvent(id, 'reopened', '恢复为未完成', { restoredStatus });
    await this.refreshParentReviewState(task.parentTaskId);
    return updated;
  }

  async abandonTask(id, note = '') {
    const tasks = await this.repository.listTasks({ includeDeleted: true });
    const ids = this.subtreeIds(tasks, id);
    for (const taskId of ids) {
      await this.repository.updateTask(taskId, { isAbandoned: true, status: 'todo' });
      await this.repository.closeOpenRemindersForTask(taskId, 'task_abandoned', note || '事项已放弃');
    }
    await this.repository.appendEvent(id, 'abandoned', note || '放弃事项');
    return this.getSnapshot();
  }

  async deleteTask(id) {
    const tasks = await this.repository.listTasks({ includeDeleted: true });
    for (const taskId of this.subtreeIds(tasks, id)) {
      await this.repository.updateTask(taskId, { isDeleted: true });
      await this.repository.closeOpenRemindersForTask(taskId, 'task_deleted', '事项已删除');
    }
    await this.repository.appendEvent(id, 'deleted', '移入垃圾箱');
    return this.getSnapshot({ includeDeleted: true });
  }

  async restoreTask(id) {
    const tasks = await this.repository.listTasks({ includeDeleted: true });
    if (!tasks.some((task) => task.id === id)) throw new Error('事项不存在');
    if (!tasks.find((task) => task.id === id).isDeleted) return this.getSnapshot();
    // Restoring a parent brings its whole subtree back; a child can also be restored on its own.
    const ids = this.subtreeIds(tasks, id);
    for (const taskId of ids) await this.repository.updateTask(taskId, { isDeleted: false });
    await this.repository.reopenRemindersClosedByDeletion(ids);
    await this.repository.appendEvent(id, 'restored', '从垃圾箱恢复');
    return this.getSnapshot();
  }

  async permanentlyDeleteTask(id) {
    const tasks = await this.repository.listTasks({ includeDeleted: true });
    const target = tasks.find((task) => task.id === id);
    if (!target) throw new Error('事项不存在');
    if (!target.isDeleted) throw new Error('请先把事项移入垃圾箱，再永久删除');
    await this.repository.permanentlyDeleteTasks(this.subtreeIds(tasks, id));
    return this.getSnapshot({ includeDeleted: true });
  }

  subtreeIds(tasks, rootId) {
    const result = [rootId];
    for (let index = 0; index < result.length; index += 1) {
      tasks.filter((task) => task.parentTaskId === result[index]).forEach((child) => result.push(child.id));
    }
    return result;
  }

  async addProgress(id, { content, eventType = 'progress', data = {} } = {}) {
    if (!String(content || '').trim()) throw new Error('进展内容不能为空');
    await this.repository.appendEvent(id, eventType, content.trim(), data);
    return this.repository.listEvents(id);
  }

  async saveReminderDraft(reminderId, interactionState = {}) {
    const reminder = await this.repository.getReminder(reminderId);
    if (!reminder) throw new Error('提醒不存在');
    if (!['scheduled', 'fired'].includes(reminder.status)) throw new Error('这个提醒已经处理完了');
    return this.repository.updateReminder(reminderId, { interactionState });
  }

  async resolveReminder(reminderId, action, options = {}) {
    const reminder = await this.repository.getReminder(reminderId);
    if (!reminder) throw new Error('提醒不存在');
    if (!['scheduled', 'fired'].includes(reminder.status)) throw new Error('这个提醒已经处理过了');
    const task = await this.getTask(reminder.taskId);
    const timestamp = nowIso();
    const supportedActions = new Set([
      'snooze', 'defer', 'asked_waiting', 'continue_waiting', 'skip_without_followup',
      'complete', 'result_received', 'reply_received', 'record_feedback', 'meeting_ready',
      'start', 'open_task', 'abandon', 'accept', 'reject', 'not_followed', 'not_handled', 'reschedule'
    ]);
    if (!supportedActions.has(action)) throw new Error(`未知提醒动作：${action}`);
    if (action === 'reschedule') {
      options.schedulePatch = rescheduleReminderPatch(task, options.schedule);
      if (!iso(options.schedulePatch.dueAt || options.schedulePatch.startAt)) throw new Error('请先选择新的时间');
    }

    if (action === 'open_task') {
      return { ok: true, resolved: false, action, taskId: task.id, receipt: `已打开「${task.title}」，这条提醒仍为待处理。` };
    }

    if (action === 'start' && task.isLocked) throw new Error(this.lockMessage(task));

    const followupActions = new Set(['defer', 'asked_waiting', 'continue_waiting', 'snooze']);
    const requestedFollowupAt = followupActions.has(action) ? iso(options.followupAt || options.remindAt) : null;
    const existingFollowupReminder = ['asked_waiting', 'continue_waiting'].includes(action)
      ? (task.reminders || [])
        .filter((item) => item.id !== reminderId && item.status === 'scheduled' && item.remindAt)
        .sort((left, right) => new Date(left.remindAt).getTime() - new Date(right.remindAt).getTime())[0]
      : null;
    const followupAt = requestedFollowupAt || iso(existingFollowupReminder?.remindAt);
    const reusesExistingFollowup = Boolean(existingFollowupReminder && !requestedFollowupAt);
    if (followupActions.has(action) && !followupAt) throw new Error('请先选择下一次提醒时间');
    if (action === 'skip_without_followup' && options.confirmSkip !== true) throw new Error('请再次确认这次不再设置后续提醒');
    if (action === 'reply_received' && !String(options.note || '').trim()) throw new Error('请先记录对方回复的结果');
    if (action === 'reply_received' && typeof options.resultFinal !== 'boolean') throw new Error('请确认这个回复是否已经形成最终结果');
    if (action === 'record_feedback' && !String(options.note || '').trim()) throw new Error('请先写下需要秘书重新判断的反馈');
    if (action === 'reject') {
      if (!String(options.note || '').trim()) throw new Error('请先写明退回修改的意见');
      if (!iso(options.reworkDueAt || options.dueAt)) throw new Error('请先确定返工交付时间');
    }

    let nextReminderId = null;
    let nextReminderAt = null;
    let receipt = '已经记下。';
    await this.repository.transaction(async () => {
      if (action === 'reschedule') {
        // Move the task first so relative reminders follow the new time, then let this
        // reminder fire again at its new occurrence instead of staying delivered.
        const updated = await this.updateTask(task.id, options.schedulePatch);
        const moved = materializeReminders(updated, [reminder])[0];
        const nextRemindAt = iso(moved?.remindAt || options.schedulePatch.dueAt || options.schedulePatch.startAt);
        await this.repository.updateReminder(reminderId, {
          remindAt: nextRemindAt, status: 'scheduled', firedAt: null, resolvedAt: null,
          resolvedAction: null, resolutionNote: '', interactionState: {}
        });
        await this.repository.relocateReminderDelivery(reminderId, 'fired', nextRemindAt);
        await this.repository.appendEvent(task.id, 'reminder_rescheduled', `改期到${zhDateTime(nextRemindAt)}`, { reminderId, nextRemindAt });
        nextReminderId = reminderId;
        nextReminderAt = nextRemindAt;
        receipt = `已改到${zhDateTime(nextRemindAt)}，到时提醒您。`;
        return;
      }

      if (action === 'snooze' || action === 'defer') {
        await this.repository.updateReminder(reminderId, {
          remindAt: followupAt,
          status: 'scheduled',
          firedAt: null,
          resolvedAt: null,
          resolvedAction: action,
          resolutionNote: options.note || '',
          interactionState: {}
        });
        await this.repository.appendEvent(task.id, 'reminder_deferred', options.note || `延后到${zhDateTime(followupAt)}`, { reminderId, followupAt });
        receipt = `好，${zhDateTime(followupAt)}我再提醒您。`;
        return;
      }

      if (action === 'start') {
        const patch = { status: 'doing', acceptanceStatus: 'none' };
        if (!task.dueAt) patch.dueAt = timestamp;
        await this.repository.updateTask(task.id, patch);
        await this.repository.appendEvent(task.id, 'started', '开始处理');
        receipt = `好，已开始处理「${task.title}」，这条事项还没有完成。`;
      }

      await this.repository.updateReminder(reminderId, {
        status: 'resolved',
        resolvedAt: timestamp,
        resolvedAction: action,
        resolutionNote: options.note || '',
        interactionState: {}
      });

      if (action === 'start') {
        return;
      } else if (action === 'asked_waiting' || action === 'continue_waiting') {
        const owner = task.ownerName && task.ownerName !== '老板' ? task.ownerName : '对方';
        const eventType = action === 'asked_waiting' ? 'asked_waiting' : 'continue_waiting';
        const content = String(options.note || (action === 'asked_waiting' ? `已询问${owner}，等待回复` : `继续等待${owner}回复`)).trim();
        await this.repository.appendEvent(task.id, eventType, content, { reminderId, followupAt });
        if (reusesExistingFollowup) {
          nextReminderId = existingFollowupReminder.id;
          receipt = `已记下：${content}。我保留原定的${zhDateTime(followupAt)}提醒，届时再看回复。`;
        } else {
          nextReminderId = await this.repository.insertReminder(task.id, normalizeReminder({
            remindAt: followupAt,
            kind: 'waiting_reply',
            message: options.message || `该看看${owner}有没有回复了。`,
            reason: options.reason || `您已经跟进过，需要确认有没有拿到「${task.expectedResult || task.title}」。`,
            nextAction: options.nextAction || task.expectedResult || '确认对方回复和下一步',
            suggestedFollowups: options.suggestedFollowups || reminder.suggestedFollowups
          }));
          receipt = `已记下：${content}。${zhDateTime(followupAt)}我再提醒您看回复。`;
        }
      } else if (action === 'skip_without_followup') {
        await this.repository.appendEvent(task.id, 'followup_skipped', options.note || '本次不再设置后续提醒', { reminderId });
        receipt = '已记下：这次不再设置后续提醒，事项本身仍然保留。';
      } else if (action === 'complete' || action === 'result_received') {
        await this.completeTask(task.id, options.note || (action === 'result_received' ? '结果已收到' : '事项已完成'));
        receipt = action === 'result_received' ? `已记录结果，并把「${task.title}」转入完成或验收。` : `已完成「${task.title}」。`;
      } else if (action === 'reply_received') {
        await this.repository.appendEvent(task.id, 'reply_received', options.note.trim(), { reminderId, resultFinal: options.resultFinal });
        if (options.resultFinal) {
          await this.completeTask(task.id, options.note.trim());
          receipt = '已记录回复，这个结果已经闭环。';
        } else {
          await this.repository.updateTask(task.id, {
            needsCodexAttention: true,
            codexAttentionReason: options.note.trim()
          });
          receipt = '回复已记到原事项，并标记给 Codex 重新判断下一步。';
        }
      } else if (action === 'record_feedback') {
        await this.repository.appendEvent(task.id, 'feedback_for_codex', options.note.trim(), { reminderId });
        await this.repository.updateTask(task.id, {
          needsCodexAttention: true,
          codexAttentionReason: options.note.trim()
        });
        receipt = '反馈已记到原事项，并标记为“待秘书重新安排”。';
      } else if (action === 'meeting_ready') {
        await this.repository.appendEvent(task.id, 'meeting_ready', options.note || '会前准备已确认', { reminderId });
        receipt = '会前准备已记下，会议事项没有被提前完成。';
      } else if (action === 'abandon') {
        await this.abandonTask(task.id, options.note || '通过秘书提醒放弃');
        receipt = `已放弃「${task.title}」。`;
      } else if (action === 'accept') {
        await this.reviewTask(task.id, { accepted: true, note: options.note });
        receipt = `已验收通过「${task.title}」。`;
      } else if (action === 'reject') {
        const reworkDueAt = iso(options.reworkDueAt || options.dueAt);
        const reworkReminderAt = iso(options.reworkReminderAt);
        const rework = {
          title: options.reworkTitle || `按审核意见修改：${task.title}`,
          dueAt: reworkDueAt,
          expectedResult: options.expectedResult || options.note.trim(),
          reminders: reworkReminderAt ? [{
            remindAt: reworkReminderAt,
            kind: 'follow_up',
            message: options.reworkMessage || `该确认「${task.title}」的返工进度了。`,
            reason: `您已退回修改，返工需在${zhDateTime(reworkDueAt)}前交付。`,
            nextAction: options.expectedResult || options.note.trim()
          }] : []
        };
        await this.reviewTask(task.id, { accepted: false, note: options.note.trim(), rework });
        receipt = `已退回修改，交付时间是${zhDateTime(reworkDueAt)}${reworkReminderAt ? `，${zhDateTime(reworkReminderAt)}提醒您看进度` : ''}。`;
      } else if (action === 'not_followed' || action === 'not_handled') {
        await this.repository.appendEvent(task.id, action, options.note || (action === 'not_followed' ? '本次未跟进' : '本次还未处理'), { reminderId });
        receipt = '已记录本次未处理；如需继续，请重新设置提醒。';
      }
    });
    return {
      ok: true, resolved: !['snooze', 'defer', 'reschedule'].includes(action), action,
      taskId: task.id, nextReminderId, nextReminderAt, receipt
    };
  }

  async getWorkbench() {
    const tasks = this.enrichLocks(await this.repository.listTasks());
    const active = tasks.filter((task) => !task.isDeleted && !task.isAbandoned && ACTIVE_STATUSES.has(task.status));
    const now = new Date();
    const nearDeadline = new Date(now.getTime() + 24 * 60 * 60_000);
    const activeByParent = new Map();
    active.forEach((task) => {
      if (!task.parentTaskId) return;
      if (!activeByParent.has(task.parentTaskId)) activeByParent.set(task.parentTaskId, []);
      activeByParent.get(task.parentTaskId).push(task);
    });
    const hasActiveChildren = (task) => (activeByParent.get(task.id) || []).length > 0;
    const rootOf = (task) => {
      let current = task;
      while (current.parentTaskId) current = tasks.find((item) => item.id === current.parentTaskId) || current;
      return current;
    };
    const hasDelegatedDescendant = (task) => {
      const queue = [...(activeByParent.get(task.id) || [])];
      const seen = new Set();
      while (queue.length) {
        const child = queue.shift();
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        if (child.ownerType === 'contact') return true;
        queue.push(...(activeByParent.get(child.id) || []));
      }
      return false;
    };
    const rootTitle = (task) => {
      return rootOf(task).title;
    };
    const delegatedNames = (task) => {
      const queue = [...(activeByParent.get(task.id) || [])];
      const seen = new Set();
      const names = new Set();
      while (queue.length) {
        const child = queue.shift();
        if (seen.has(child.id)) continue;
        seen.add(child.id);
        if (child.ownerType === 'contact') names.add(child.ownerName || '指定负责人');
        queue.push(...(activeByParent.get(child.id) || []));
      }
      return [...names];
    };
    const normalize = (task) => {
      const scheduledReminders = task.reminders
        .filter((item) => item.status === 'scheduled' && item.remindAt)
        .sort((a, b) => new Date(a.remindAt) - new Date(b.remindAt));
      const nextReminder = scheduledReminders[0] || null;
      const overdue = isTaskOverdue(task, now);
      const dueBoundary = taskOverdueAt(task);
      const nearDue = Boolean(dueBoundary && dueBoundary >= now && dueBoundary <= nearDeadline);
      const riskReason = task.needsCodexAttention
        ? '情况有变化，等待秘书重新安排'
        : task.isLocked
          ? '前置事项未完成，当前无法推进'
          : overdue
            ? '已超过事项时间'
            : nearDue
              ? '事项时间临近'
              : '';
      return {
        ...task,
        rootTitle: rootTitle(task),
        rootTaskId: rootOf(task).id,
        isRootEntry: rootOf(task).id === task.id,
        nextReminderAt: nextReminder?.remindAt || null,
        nextReminderId: nextReminder?.id || null,
        nextReminderKind: nextReminder?.kind || null,
        secretaryMessage: nextReminder?.message || '',
        nextAction: nextReminder?.nextAction || task.expectedResult || '',
        hasFollowupReminder: scheduledReminders.some((item) => ['follow_up', 'waiting_reply'].includes(item.kind)),
        riskReason,
        taskTimeAt: task.dueAt || null,
        reminderTimeAt: nextReminder?.remindAt || null,
        activeChildCount: (activeByParent.get(task.id) || []).length,
        delegatedChildNames: delegatedNames(task)
      };
    };
    const isDelegated = (task) => task.ownerType === 'contact' && task.status !== 'pending_review';
    const needsFollowup = (task) => isDelegated(task) && task.reminders.some((item) => {
      if (item.status !== 'scheduled' || !item.remindAt || new Date(item.remindAt) > nearDeadline) return false;
      return item.kind !== 'meeting';
    });
    const sortRows = (rows) => rows.sort((left, right) => {
      const leftTime = new Date(left.nextReminderAt || left.dueAt || '9999-12-31').getTime();
      const rightTime = new Date(right.nextReminderAt || right.dueAt || '9999-12-31').getTime();
      return leftTime - rightTime || left.title.localeCompare(right.title, 'zh-CN');
    });
    return {
      mine: sortRows(active.filter((task) => task.ownerType === 'boss'
        && task.status !== 'pending_review'
        && !task.isLocked
        && !hasDelegatedDescendant(task)).map(normalize)),
      followup: sortRows(active.filter(needsFollowup).map(normalize)),
      // 委派主事项也必须保留入口；子事项继续提供负责人和具体进展，详情页可回到同一棵事项树。
      delegated: sortRows(active.filter((task) => {
        const root = rootOf(task);
        const isRootEntry = root.id === task.id;
        return isRootEntry
          && (isDelegated(task) || (task.ownerType === 'boss' && task.status !== 'pending_review' && hasDelegatedDescendant(task)))
          && !needsFollowup(task);
      }).map(normalize)),
      review: sortRows(active.filter((task) => task.status === 'pending_review').map(normalize)),
      risk: sortRows(active.filter((task) => task.needsCodexAttention || task.isLocked || (task.dueAt && new Date(task.dueAt) <= nearDeadline)).map(normalize))
    };
  }

  async saveContact(input) {
    return this.repository.saveContact(input);
  }

  async deleteContact(id) {
    return this.repository.deleteContact(id);
  }
}

function nowIso() {
  return new Date().toISOString();
}

// A business action and all of its relational writes form one sync operation.
for (const name of [
  'createTask', 'createTaskPlan', 'updateTask', 'moveTask', 'moveTaskGroup',
  'reorderDependencyChain', 'insertTaskIntoDependencyChain', 'startTask', 'shiftTaskSchedule',
  'rescheduleOverdueTasksToToday',
  'pauseTask', 'advanceRecurringTask', 'completeTask', 'refreshParentReviewState', 'reviewTask',
  'reopenTask', 'abandonTask', 'deleteTask', 'addProgress', 'saveReminderDraft', 'resolveReminder',
  'saveContact', 'deleteContact', 'restoreTask', 'permanentlyDeleteTask'
]) {
  const original = BossTodoService.prototype[name];
  BossTodoService.prototype[name] = function (...args) {
    return this.repository.transaction(() => original.apply(this, args));
  };
}

module.exports = BossTodoService;
