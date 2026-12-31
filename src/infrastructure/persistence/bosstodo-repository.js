const sqlite3 = require('sqlite3').verbose();
const { open } = require('sqlite');
const crypto = require('crypto');
const fs = require('fs').promises;
const path = require('path');
const { AsyncLocalStorage } = require('node:async_hooks');
const SqliteSyncStore = require('../sync/sqlite-sync-store');
const DEFAULT_LIST_ID = 'inbox';

function nowIso() {
  return new Date().toISOString();
}

function newId(prefix) {
  return `${prefix}_${crypto.randomUUID()}`;
}

function bool(value) {
  return value ? 1 : 0;
}

function parseJson(value, fallback) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

function defaultTimeReminder(task = {}) {
  const mode = task.scheduleMode;
  const anchor = mode === 'range'
    ? task.startAt
    : task.dueAt;
  if (!['point', 'range'].includes(mode) || !anchor) return null;
  return {
    remindAt: anchor,
    rule: { mode: 'relative', anchor: 'start', beforeMinutes: 0 },
    kind: 'do',
    message: '按任务时间提醒您处理该事项',
    reason: '任务到点，需要您处理',
    nextAction: '处理或确认该事项',
    status: 'scheduled'
  };
}

class BossTodoRepository {
  constructor(dbPath) {
    this.dbPath = dbPath;
    this.db = null;
    this.transactionContext = new AsyncLocalStorage();
    this.transactionTail = Promise.resolve();
    this.sync = new SqliteSyncStore(this);
  }

  async initialize() {
    await fs.mkdir(path.dirname(this.dbPath), { recursive: true });
    this.db = await open({ filename: this.dbPath, driver: sqlite3.Database });
    await this.db.exec('PRAGMA foreign_keys = ON');
    await this.db.exec('PRAGMA journal_mode = WAL');
    await this.db.exec('PRAGMA busy_timeout = 5000');
    await this.createSchema();
    await this.sync.initialize();
    const legacyPaused = await this.db.get("SELECT 1 AS found FROM tasks WHERE status = 'paused' OR status_before_done = 'paused' LIMIT 1");
    if (legacyPaused) {
      await this.transaction(async () => {
        await this.db.run("UPDATE tasks SET status = 'todo' WHERE status = 'paused'");
        await this.db.run("UPDATE tasks SET status_before_done = 'todo' WHERE status_before_done = 'paused'");
      });
    }
    await this.ensureDefaults();
  }

  async createSchema() {
    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS lists (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        color TEXT NOT NULL DEFAULT '#4F7DF3',
        sort_order INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS account_profiles (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        account_id TEXT,
        username TEXT NOT NULL DEFAULT '',
        display_name TEXT NOT NULL DEFAULT '',
        avatar_url TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        timezone TEXT NOT NULL DEFAULT 'Asia/Shanghai',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS wechat_identities (
        id TEXT PRIMARY KEY,
        account_id TEXT,
        provider TEXT NOT NULL DEFAULT 'wechat',
        wx_user_id TEXT NOT NULL DEFAULT '',
        wx_openid TEXT NOT NULL,
        wx_unionid TEXT NOT NULL DEFAULT '',
        wx_nickname TEXT NOT NULL DEFAULT '',
        wx_avatar_url TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        UNIQUE(provider, wx_openid)
      );

      CREATE TABLE IF NOT EXISTS contacts (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        user_id TEXT,
        nickname TEXT NOT NULL DEFAULT '',
        aliases TEXT NOT NULL DEFAULT '[]',
        relation_type TEXT NOT NULL DEFAULT 'external',
        relation_tags TEXT NOT NULL DEFAULT '[]',
        organization TEXT NOT NULL DEFAULT '',
        department TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL DEFAULT '',
        responsibilities TEXT NOT NULL DEFAULT '',
        common_tasks TEXT NOT NULL DEFAULT '',
        phone TEXT NOT NULL DEFAULT '',
        email TEXT NOT NULL DEFAULT '',
        wechat TEXT NOT NULL DEFAULT '',
        notes TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS contact_relation_tags (
        name TEXT PRIMARY KEY COLLATE NOCASE,
        created_at TEXT NOT NULL
      );

      CREATE TABLE IF NOT EXISTS tasks (
        id TEXT PRIMARY KEY,
        title TEXT NOT NULL,
        detail TEXT NOT NULL DEFAULT '',
        detail_mode TEXT NOT NULL DEFAULT 'text',
        detail_items TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'todo',
        status_before_done TEXT,
        parent_task_id TEXT,
        list_id TEXT NOT NULL DEFAULT '${DEFAULT_LIST_ID}',
        sort_order INTEGER NOT NULL DEFAULT 0,
        schedule_mode TEXT NOT NULL DEFAULT 'none',
        repeat_rule TEXT NOT NULL DEFAULT '{}',
        due_at TEXT,
        start_at TEXT,
        end_at TEXT,
        expected_result TEXT NOT NULL DEFAULT '',
        owner_type TEXT NOT NULL DEFAULT 'boss' CHECK (owner_type IN ('boss', 'contact')),
        owner_contact_id TEXT,
        is_required INTEGER NOT NULL DEFAULT 1,
        acceptance_required INTEGER NOT NULL DEFAULT 0,
        acceptance_status TEXT NOT NULL DEFAULT 'none',
        needs_codex_attention INTEGER NOT NULL DEFAULT 0,
        codex_attention_reason TEXT NOT NULL DEFAULT '',
        is_pinned INTEGER NOT NULL DEFAULT 0,
        is_abandoned INTEGER NOT NULL DEFAULT 0,
        is_deleted INTEGER NOT NULL DEFAULT 0,
        completed_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(parent_task_id) REFERENCES tasks(id) ON DELETE CASCADE,
        FOREIGN KEY(list_id) REFERENCES lists(id),
        FOREIGN KEY(owner_contact_id) REFERENCES contacts(id) ON DELETE SET NULL
      );

      CREATE TABLE IF NOT EXISTS task_dependencies (
        task_id TEXT NOT NULL,
        depends_on_task_id TEXT NOT NULL,
        created_at TEXT NOT NULL,
        PRIMARY KEY(task_id, depends_on_task_id),
        FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE,
        FOREIGN KEY(depends_on_task_id) REFERENCES tasks(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS task_participants (
        task_id TEXT NOT NULL,
        contact_id TEXT NOT NULL,
        role TEXT NOT NULL DEFAULT 'collaborator',
        created_at TEXT NOT NULL,
        PRIMARY KEY(task_id, contact_id, role),
        FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE,
        FOREIGN KEY(contact_id) REFERENCES contacts(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS task_reminders (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        remind_at TEXT NOT NULL,
        rule TEXT NOT NULL DEFAULT '{}',
        kind TEXT NOT NULL DEFAULT 'do',
        message TEXT NOT NULL DEFAULT '',
        reason TEXT NOT NULL DEFAULT '',
        next_action TEXT NOT NULL DEFAULT '',
        suggested_followups TEXT NOT NULL DEFAULT '[]',
        status TEXT NOT NULL DEFAULT 'scheduled',
        fired_at TEXT,
        resolved_at TEXT,
        resolved_action TEXT,
        resolution_note TEXT NOT NULL DEFAULT '',
        interaction_state TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS task_events (
        id TEXT PRIMARY KEY,
        task_id TEXT NOT NULL,
        event_type TEXT NOT NULL,
        content TEXT NOT NULL DEFAULT '',
        data TEXT NOT NULL DEFAULT '{}',
        created_at TEXT NOT NULL,
        FOREIGN KEY(task_id) REFERENCES tasks(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS reminder_deliveries (
        reminder_id TEXT NOT NULL,
        occurrence_at TEXT NOT NULL,
        fired_at TEXT NOT NULL,
        PRIMARY KEY (reminder_id, occurrence_at),
        FOREIGN KEY(reminder_id) REFERENCES task_reminders(id) ON DELETE CASCADE
      );

      CREATE TABLE IF NOT EXISTS task_plan_confirmations (
        confirmation_id TEXT PRIMARY KEY,
        root_task_id TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        created_at TEXT NOT NULL,
        FOREIGN KEY(root_task_id) REFERENCES tasks(id) ON DELETE CASCADE
      );

      CREATE INDEX IF NOT EXISTS idx_tasks_parent ON tasks(parent_task_id, sort_order);
      CREATE INDEX IF NOT EXISTS idx_tasks_list ON tasks(list_id, sort_order);
      CREATE INDEX IF NOT EXISTS idx_tasks_due ON tasks(due_at);
      CREATE INDEX IF NOT EXISTS idx_reminders_due ON task_reminders(status, remind_at);
      CREATE INDEX IF NOT EXISTS idx_events_task ON task_events(task_id, created_at DESC);
      CREATE TABLE IF NOT EXISTS local_actor_identity (
        id INTEGER PRIMARY KEY CHECK (id = 1), actor_id TEXT NOT NULL
      );
    `);
    await this.db.run('INSERT OR IGNORE INTO local_actor_identity (id, actor_id) VALUES (1, ?)', `local:${crypto.randomUUID()}`);
  }

  async ensureDefaults() {
    const timestamp = nowIso();
    await this.db.run(
      `INSERT OR IGNORE INTO lists (id, name, color, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?)`,
      DEFAULT_LIST_ID,
      '收集箱',
      '#4F7DF3',
      0,
      timestamp,
      timestamp
    );
  }

  async close() {
    await this.transactionTail;
    if (this.db) await this.db.close();
    this.db = null;
  }

  async transaction(callback, options = {}) {
    const parent = this.transactionContext.getStore();
    if (parent) {
      if (options.source && options.source !== parent.source) throw new Error('不能混合同步下载与本地修改事务');
      const name = `nested_${++parent.sequence}`;
      await this.db.exec(`SAVEPOINT ${name}`);
      try {
        const result = await callback();
        await this.db.exec(`RELEASE SAVEPOINT ${name}`);
        return result;
      } catch (error) {
        await this.db.exec(`ROLLBACK TO SAVEPOINT ${name}`);
        await this.db.exec(`RELEASE SAVEPOINT ${name}`);
        throw error;
      }
    }
    const run = () => this.transactionContext.run({
      source: options.source || 'local', sequence: 0
    }, async () => {
      const batchId = crypto.randomUUID();
      await this.db.exec('BEGIN IMMEDIATE');
      try {
        await this.sync.begin(batchId, options.source || 'local');
        const result = await callback();
        await this.sync.finish(batchId);
        await this.db.exec('COMMIT');
        return result;
      } catch (error) {
        await this.db.exec('ROLLBACK');
        throw error;
      }
    });
    const result = this.transactionTail.then(run);
    this.transactionTail = result.catch(() => {});
    return result;
  }

  normalizeTask(row) {
    if (!row) return null;
    const parsedRepeatRule = parseJson(row.repeat_rule, null);
    return {
      id: row.id,
      title: row.title,
      detail: row.detail,
      detailMode: row.detail_mode,
      detailItems: parseJson(row.detail_items, []),
      status: row.status,
      statusBeforeDone: row.status_before_done || null,
      parentTaskId: row.parent_task_id,
      listId: row.list_id,
      sortOrder: row.sort_order,
      scheduleMode: row.schedule_mode,
      repeatRule: parsedRepeatRule && typeof parsedRepeatRule === 'object'
        && Object.keys(parsedRepeatRule).length
        ? parsedRepeatRule
        : null,
      dueAt: row.due_at,
      startAt: row.start_at || null,
      endAt: row.end_at || null,
      expectedResult: row.expected_result,
      ownerType: row.owner_type,
      ownerContactId: row.owner_contact_id,
      ownerName: row.owner_name || (row.owner_type === 'boss' ? '老板' : ''),
      isRequired: Boolean(row.is_required),
      acceptanceRequired: Boolean(row.acceptance_required),
      acceptanceStatus: row.acceptance_status,
      needsCodexAttention: Boolean(row.needs_codex_attention),
      codexAttentionReason: row.codex_attention_reason || '',
      isAbandoned: Boolean(row.is_abandoned),
      isPinned: Boolean(row.is_pinned),
      isDeleted: Boolean(row.is_deleted),
      completedAt: row.completed_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  async currentActor() {
    const binding = await this.db.get('SELECT account_id FROM sync_binding WHERE id = 1');
    const profile = await this.db.get('SELECT account_id FROM account_profiles WHERE id = 1');
    const local = await this.db.get('SELECT actor_id FROM local_actor_identity WHERE id = 1');
    const userId = binding?.account_id || profile?.account_id || null;
    return { userId, actorId: userId ? 'user:' + userId : local.actor_id };
  }

  async assignmentIdentity(input, actor) {
    const ownerType = input.ownerType || 'boss';
    const contact = ownerType === 'contact' ? await this.getContact(input.ownerContactId) : null;
    return {
      ownerType, ownerContactId: ownerType === 'contact' ? input.ownerContactId || null : null,
      ownerUserId: ownerType === 'boss' ? actor.userId : (contact?.userId || input.ownerUserId || null),
      ownerActorId: ownerType === 'boss' ? actor.actorId : null,
      assignedByUserId: actor.userId,
      assignedByActorId: actor.actorId
    };
  }

  normalizeReminder(row) {
    if (!row) return null;
    const parsedRule = parseJson(row.rule, null);
    // Older cloud writes stored only mode:absolute and kept the timestamp in
    // remind_at. Rehydrate the rule so the editor can display and preserve it.
    const rule = parsedRule?.mode === 'absolute' && !parsedRule.remindAt && row.remind_at
      ? { ...parsedRule, remindAt: row.remind_at }
      : parsedRule;
    return {
      id: row.id,
      taskId: row.task_id,
      remindAt: row.remind_at,
      rule,
      kind: row.kind || 'do',
      message: row.message || '',
      reason: row.reason || '',
      nextAction: row.next_action || '',
      suggestedFollowups: parseJson(row.suggested_followups, []),
      status: row.status === 'scheduled' && row.delivery_fired_at ? 'fired' : row.status,
      firedAt: row.delivery_fired_at || row.fired_at,
      resolvedAt: row.resolved_at,
      resolvedAction: row.resolved_action || null,
      resolutionNote: row.resolution_note || '',
      interactionState: parseJson(row.interaction_state, {}),
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  async listTasks({ includeDeleted = false } = {}) {
    const rows = await this.db.all(
      `SELECT t.*, c.name AS owner_name
       FROM tasks t
       LEFT JOIN contacts c ON c.id = t.owner_contact_id
       ${includeDeleted ? '' : 'WHERE t.is_deleted = 0'}
       ORDER BY t.parent_task_id IS NOT NULL, t.parent_task_id, t.is_pinned DESC, t.sort_order, t.created_at`
    );
    const tasks = rows.map((row) => this.normalizeTask(row));
    if (!tasks.length) return tasks;

    const [dependencies, participants, reminders] = await Promise.all([
      this.db.all('SELECT task_id, depends_on_task_id FROM task_dependencies'),
      this.db.all(`SELECT p.task_id, p.contact_id, p.role, c.name
                   FROM task_participants p JOIN contacts c ON c.id = p.contact_id`),
      this.db.all(`SELECT r.*, d.fired_at AS delivery_fired_at FROM task_reminders r
        LEFT JOIN reminder_deliveries d ON d.reminder_id = r.id AND d.occurrence_at = r.remind_at
        ORDER BY r.remind_at`)
    ]);

    const byId = new Map(tasks.map((task) => [task.id, task]));
    tasks.forEach((task) => {
      task.dependencyIds = [];
      task.participants = [];
      task.reminders = [];
    });
    dependencies.forEach((item) => byId.get(item.task_id)?.dependencyIds.push(item.depends_on_task_id));
    participants.forEach((item) => byId.get(item.task_id)?.participants.push({
      contactId: item.contact_id,
      name: item.name,
      role: item.role
    }));
    reminders.forEach((item) => byId.get(item.task_id)?.reminders.push(this.normalizeReminder(item)));
    // Identity travels in the existing event data contract, including restore and older cloud services.
    const identityEvents = await this.db.all(
      "SELECT task_id, event_type, data FROM task_events WHERE event_type IN ('created', 'responsibility_changed') ORDER BY created_at, rowid");
    tasks.forEach(task => Object.assign(task, { creatorUserId: null, creatorActorId: null, ownerUserId: null, ownerActorId: null, assignedByUserId: null, assignedByActorId: null }));
    for (const event of identityEvents) {
      const task = byId.get(event.task_id);
      const identity = parseJson(event.data, {}).identity;
      if (!task || !identity || identity.version !== 1) continue;
      if (event.event_type === 'created') {
        task.creatorUserId = identity.creatorUserId || null;
        task.creatorActorId = identity.creatorActorId || null;
      }
      if (identity.ownerType === task.ownerType && (identity.ownerContactId || null) === (task.ownerContactId || null)) {
        for (const key of ['ownerUserId', 'ownerActorId', 'assignedByUserId', 'assignedByActorId']) task[key] = identity[key] || null;
      } else {
        for (const key of ['ownerUserId', 'ownerActorId', 'assignedByUserId', 'assignedByActorId']) task[key] = null;
      }
    }
    return tasks;
  }

  async getTask(id, options = {}) {
    const tasks = await this.listTasks({ includeDeleted: options.includeDeleted });
    return tasks.find((task) => task.id === id) || null;
  }

  async nextSortOrder(parentTaskId, listId = DEFAULT_LIST_ID) {
    const row = parentTaskId
      ? await this.db.get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS value FROM tasks WHERE parent_task_id = ? AND is_deleted = 0', parentTaskId)
      : await this.db.get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS value FROM tasks WHERE parent_task_id IS NULL AND list_id = ? AND is_deleted = 0', listId);
    return row.value;
  }

  async insertTask(input = {}) {
    const ownerType = input.ownerType || 'boss';
    if (!['boss', 'contact'].includes(ownerType)) throw new Error('负责人类型无效');
    if (ownerType === 'contact' && !input.ownerContactId) throw new Error('已委派事项必须选择负责人');
    const id = input.id || newId('task');
    const timestamp = nowIso();
    const listId = input.listId || DEFAULT_LIST_ID;
    const parentTaskId = input.parentTaskId || null;
    let sortOrder = input.sortOrder;
    if (!Number.isInteger(sortOrder) && input.insertAfterTaskId) {
      const anchor = await this.db.get(
        'SELECT sort_order AS sortOrder FROM tasks WHERE id = ? AND list_id = ? AND parent_task_id IS ? AND is_deleted = 0',
        input.insertAfterTaskId, listId, parentTaskId
      );
      if (anchor) {
        sortOrder = anchor.sortOrder + 1;
        await this.db.run(
          'UPDATE tasks SET sort_order = sort_order + 1, updated_at = ? WHERE list_id = ? AND parent_task_id IS ? AND is_deleted = 0 AND sort_order >= ?',
          timestamp, listId, parentTaskId, sortOrder
        );
      }
    }
    if (!Number.isInteger(sortOrder)) sortOrder = await this.nextSortOrder(parentTaskId, listId);
    const scheduleMode = input.scheduleMode || (input.startAt || input.endAt ? 'range' : input.dueAt ? 'point' : 'none');
    await this.db.run(
      `INSERT INTO tasks (
        id, title, detail, detail_mode, detail_items, status, status_before_done, parent_task_id, list_id,
        sort_order, schedule_mode, repeat_rule, due_at, start_at, end_at, expected_result, owner_type, owner_contact_id, is_required,
        acceptance_required, acceptance_status, needs_codex_attention, codex_attention_reason,
        is_abandoned, is_deleted, completed_at, created_at, updated_at
      ) VALUES (
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?,
        ?, ?, ?, ?
      )`,
      id,
      String(input.title || '').trim(),
      input.detail || '',
      input.detailMode === 'checklist' ? 'checklist' : 'text',
      JSON.stringify(input.detailItems || []),
      input.status || 'todo',
      input.statusBeforeDone || null,
      parentTaskId,
      listId,
      sortOrder,
      scheduleMode,
      JSON.stringify(input.repeatRule || {}),
      input.dueAt || null,
      input.startAt || null,
      input.endAt || null,
      input.expectedResult || '',
      ownerType,
      ownerType === 'contact' ? input.ownerContactId : null,
      bool(input.isRequired !== false),
      bool(input.acceptanceRequired),
      input.acceptanceStatus || 'none',
      bool(input.needsCodexAttention),
      input.codexAttentionReason || '',
      bool(input.isAbandoned),
      bool(input.isDeleted),
      input.completedAt || null,
      timestamp,
      timestamp
    );
    await this.replaceDependencies(id, input.dependencyIds || []);
    await this.replaceParticipants(id, input.participants || []);
    const requestedReminders = Array.isArray(input.reminders) ? input.reminders : [];
    const fallback = defaultTimeReminder({ scheduleMode, dueAt: input.dueAt, startAt: input.startAt });
    const reminders = requestedReminders.length ? requestedReminders : (fallback ? [fallback] : []);
    for (const reminder of reminders) {
      await this.insertReminder(id, reminder);
    }
    const actor = await this.currentActor();
    await this.appendEvent(id, 'created', '创建事项', { source: input.source || 'app', identity: {
      version: 1, creatorUserId: actor.userId, creatorActorId: actor.actorId,
      ...await this.assignmentIdentity(input, actor)
    } });
    return this.getTask(id);
  }

  async updateTask(id, patch = {}, { rescheduleProcessedReminders = false, updateDeliveredReminderSchedule = false } = {}) {
    const current = await this.getTask(id, { includeDeleted: true });
    if (!current) throw new Error('事项不存在');
    const ownerType = patch.ownerType ?? current.ownerType;
    const ownerContactId = ownerType === 'contact'
      ? (Object.hasOwn(patch, 'ownerContactId') ? patch.ownerContactId : current.ownerContactId) : null;
    if (!['boss', 'contact'].includes(ownerType)) throw new Error('负责人类型无效');
    if (ownerType === 'contact' && !ownerContactId) throw new Error('已委派事项必须选择负责人');
    const fields = {
      title: patch.title ?? current.title,
      detail: patch.detail ?? current.detail,
      detail_mode: patch.detailMode ?? current.detailMode,
      detail_items: JSON.stringify(patch.detailItems ?? current.detailItems),
      status: patch.status ?? current.status,
      status_before_done: Object.prototype.hasOwnProperty.call(patch, 'statusBeforeDone') ? patch.statusBeforeDone : current.statusBeforeDone,
      parent_task_id: Object.prototype.hasOwnProperty.call(patch, 'parentTaskId') ? patch.parentTaskId : current.parentTaskId,
      list_id: patch.listId ?? current.listId,
      sort_order: Number.isInteger(patch.sortOrder) ? patch.sortOrder : current.sortOrder,
      schedule_mode: patch.scheduleMode ?? current.scheduleMode,
      repeat_rule: Object.prototype.hasOwnProperty.call(patch, 'repeatRule')
        ? JSON.stringify(patch.repeatRule || {})
        : JSON.stringify(current.repeatRule || {}),
      due_at: Object.prototype.hasOwnProperty.call(patch, 'dueAt') ? patch.dueAt : current.dueAt,
      start_at: Object.prototype.hasOwnProperty.call(patch, 'startAt') ? patch.startAt : current.startAt,
      end_at: Object.prototype.hasOwnProperty.call(patch, 'endAt') ? patch.endAt : current.endAt,
      expected_result: patch.expectedResult ?? current.expectedResult,
      owner_type: ownerType,
      owner_contact_id: ownerContactId,
      is_required: bool(patch.isRequired ?? current.isRequired),
      acceptance_required: bool(patch.acceptanceRequired ?? current.acceptanceRequired),
      acceptance_status: patch.acceptanceStatus ?? current.acceptanceStatus,
      needs_codex_attention: bool(patch.needsCodexAttention ?? current.needsCodexAttention),
      codex_attention_reason: patch.codexAttentionReason ?? current.codexAttentionReason,
      is_abandoned: bool(patch.isAbandoned ?? current.isAbandoned),
      is_pinned: bool(Object.prototype.hasOwnProperty.call(patch, 'isPinned') ? patch.isPinned : current.isPinned),
      is_deleted: bool(patch.isDeleted ?? current.isDeleted),
      completed_at: Object.prototype.hasOwnProperty.call(patch, 'completedAt') ? patch.completedAt : current.completedAt
    };
    await this.db.run(
      `UPDATE tasks SET title = ?, detail = ?, detail_mode = ?, detail_items = ?, status = ?, status_before_done = ?,
       parent_task_id = ?, list_id = ?, sort_order = ?, schedule_mode = ?, repeat_rule = ?, due_at = ?, start_at = ?, end_at = ?, expected_result = ?,
       owner_type = ?, owner_contact_id = ?, is_required = ?, acceptance_required = ?,
       acceptance_status = ?, needs_codex_attention = ?, codex_attention_reason = ?,
       is_abandoned = ?, is_pinned = ?, is_deleted = ?, completed_at = ?, updated_at = ?
       WHERE id = ?`,
      fields.title, fields.detail, fields.detail_mode, fields.detail_items, fields.status, fields.status_before_done,
      fields.parent_task_id, fields.list_id, fields.sort_order, fields.schedule_mode, fields.repeat_rule, fields.due_at, fields.start_at, fields.end_at, fields.expected_result,
      fields.owner_type, fields.owner_contact_id, fields.is_required, fields.acceptance_required,
      fields.acceptance_status, fields.needs_codex_attention, fields.codex_attention_reason,
      fields.is_abandoned, fields.is_pinned, fields.is_deleted, fields.completed_at, nowIso(), id
    );
    const ownerChanged = fields.owner_type !== current.ownerType || fields.owner_contact_id !== current.ownerContactId
      || (Object.hasOwn(patch, 'ownerUserId') && patch.ownerUserId !== current.ownerUserId);
    if (ownerChanged) {
      const actor = await this.currentActor();
      await this.appendEvent(id, 'responsibility_changed', '变更负责人', { identity: {
        version: 1, ...await this.assignmentIdentity({ ownerType: fields.owner_type, ownerContactId: fields.owner_contact_id, ownerUserId: patch.ownerUserId }, actor)
      } });
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'dependencyIds')) {
      await this.replaceDependencies(id, patch.dependencyIds || []);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'participants')) {
      await this.replaceParticipants(id, patch.participants || []);
    }
    if (Object.prototype.hasOwnProperty.call(patch, 'reminders')) {
      const requestedReminders = Array.isArray(patch.reminders) ? patch.reminders : [];
      const fallback = defaultTimeReminder({
        scheduleMode: fields.schedule_mode,
        dueAt: fields.due_at,
        startAt: fields.start_at
      });
      await this.replaceReminders(
        id,
        requestedReminders.length || !fallback ? requestedReminders : [fallback],
        { rescheduleProcessedReminders, updateDeliveredReminderSchedule }
      );
    } else if (!(current.reminders || []).length) {
      const fallback = defaultTimeReminder({
        scheduleMode: fields.schedule_mode,
        dueAt: fields.due_at,
        startAt: fields.start_at
      });
      if (fallback) await this.insertReminder(id, fallback);
    }
    return this.getTask(id, { includeDeleted: true });
  }

  async reorderSiblings(parentTaskId, listId, orderedIds) {
    await this.transaction(async () => {
      for (let index = 0; index < orderedIds.length; index += 1) {
        await this.db.run(
          'UPDATE tasks SET parent_task_id = ?, list_id = ?, sort_order = ?, updated_at = ? WHERE id = ?',
          parentTaskId || null,
          listId || DEFAULT_LIST_ID,
          index,
          nowIso(),
          orderedIds[index]
        );
      }
    });
  }

  async reorderDependencyChain({ orderedIds, parentTaskId, listId, siblingOrder }) {
    await this.transaction(async () => {
      const placeholders = orderedIds.map(() => '?').join(', ');
      await this.db.run(
        `DELETE FROM task_dependencies WHERE task_id IN (${placeholders})`,
        ...orderedIds
      );
      for (let index = 1; index < orderedIds.length; index += 1) {
        await this.db.run(
          'INSERT INTO task_dependencies (task_id, depends_on_task_id, created_at) VALUES (?, ?, ?)',
          orderedIds[index],
          orderedIds[index - 1],
          nowIso()
        );
      }
      for (let index = 0; index < siblingOrder.length; index += 1) {
        await this.db.run(
          'UPDATE tasks SET parent_task_id = ?, list_id = ?, sort_order = ?, updated_at = ? WHERE id = ?',
          parentTaskId || null,
          listId || DEFAULT_LIST_ID,
          index,
          nowIso(),
          siblingOrder[index]
        );
      }
    });
  }

  async insertIntoDependencyChain({ taskId, orderedIds, parentTaskId, listId, siblingOrder, descendantIds = [] }) {
    await this.transaction(async () => {
      const timestamp = nowIso();
      await this.db.run(
        'UPDATE tasks SET parent_task_id = ?, list_id = ?, updated_at = ? WHERE id = ?',
        parentTaskId || null,
        listId || DEFAULT_LIST_ID,
        timestamp,
        taskId
      );
      for (const descendantId of descendantIds) {
        await this.db.run(
          'UPDATE tasks SET list_id = ?, updated_at = ? WHERE id = ?',
          listId || DEFAULT_LIST_ID,
          timestamp,
          descendantId
        );
      }
      const placeholders = orderedIds.map(() => '?').join(', ');
      await this.db.run(
        `DELETE FROM task_dependencies WHERE task_id IN (${placeholders})`,
        ...orderedIds
      );
      for (let index = 1; index < orderedIds.length; index += 1) {
        await this.db.run(
          'INSERT INTO task_dependencies (task_id, depends_on_task_id, created_at) VALUES (?, ?, ?)',
          orderedIds[index],
          orderedIds[index - 1],
          timestamp
        );
      }
      for (let index = 0; index < siblingOrder.length; index += 1) {
        await this.db.run(
          'UPDATE tasks SET parent_task_id = ?, list_id = ?, sort_order = ?, updated_at = ? WHERE id = ?',
          parentTaskId || null,
          listId || DEFAULT_LIST_ID,
          index,
          timestamp,
          siblingOrder[index]
        );
      }
    });
  }

  async replaceDependencies(taskId, dependencyIds) {
    await this.db.run('DELETE FROM task_dependencies WHERE task_id = ?', taskId);
    for (const dependencyId of [...new Set(dependencyIds.filter(Boolean))]) {
      if (dependencyId === taskId) throw new Error('事项不能依赖自己');
      await this.db.run(
        'INSERT INTO task_dependencies (task_id, depends_on_task_id, created_at) VALUES (?, ?, ?)',
        taskId,
        dependencyId,
        nowIso()
      );
    }
  }

  async replaceParticipants(taskId, participants) {
    await this.db.run('DELETE FROM task_participants WHERE task_id = ?', taskId);
    for (const participant of participants) {
      if (!participant.contactId) continue;
      await this.db.run(
        'INSERT INTO task_participants (task_id, contact_id, role, created_at) VALUES (?, ?, ?, ?)',
        taskId,
        participant.contactId,
        participant.role || 'collaborator',
        nowIso()
      );
    }
  }

  async replaceReminders(taskId, reminders, { rescheduleProcessedReminders = false, updateDeliveredReminderSchedule = false } = {}) {
    const existing = await this.db.all(
      `SELECT r.id, CASE WHEN r.status = 'scheduled' AND d.fired_at IS NOT NULL
          THEN 'fired' ELSE r.status END AS status, COALESCE(d.fired_at, r.fired_at) AS fired_at
       FROM task_reminders r LEFT JOIN reminder_deliveries d
         ON d.reminder_id = r.id AND d.occurrence_at = r.remind_at WHERE r.task_id = ?`,
      taskId
    );
    const existingById = new Map(existing.map((item) => [item.id, item]));
    const incomingIds = new Set(reminders.map((item) => item.id).filter(Boolean));

    for (const item of existing) {
      if (item.status === 'scheduled' && !incomingIds.has(item.id)) {
        await this.db.run('DELETE FROM task_reminders WHERE id = ?', item.id);
      }
    }

    for (const reminder of reminders) {
      const current = reminder.id ? existingById.get(reminder.id) : null;
      if (!current) {
        await this.insertReminder(taskId, reminder);
        continue;
      }
      if (current.status !== 'scheduled' && !rescheduleProcessedReminders) {
        // A stale detail form must never turn a fired or resolved reminder back into a new alert.
        if (current.status === 'fired' && updateDeliveredReminderSchedule) {
          // Keep the local delivery marker on the new occurrence so a date edit cannot replay it.
          await this.db.run(
            'INSERT OR IGNORE INTO reminder_deliveries (reminder_id, occurrence_at, fired_at) VALUES (?, ?, ?)',
            reminder.id, reminder.remindAt, current.fired_at || nowIso()
          );
          await this.updateReminder(reminder.id, { remindAt: reminder.remindAt, rule: reminder.rule });
        }
        continue;
      }
      if (rescheduleProcessedReminders) {
        await this.relocateReminderDelivery(reminder.id, current.status, reminder.remindAt);
      }
      await this.updateReminder(reminder.id, {
        remindAt: reminder.remindAt,
        rule: reminder.rule,
        kind: reminder.kind,
        message: reminder.message,
        reason: reminder.reason,
        nextAction: reminder.nextAction,
        suggestedFollowups: reminder.suggestedFollowups,
        status: current.status === 'resolved' ? 'resolved' : 'scheduled',
        firedAt: current.status === 'resolved' ? undefined : null,
        resolvedAt: current.status === 'resolved' ? undefined : null,
        resolvedAction: current.status === 'resolved' ? undefined : null,
        resolutionNote: current.status === 'resolved' ? undefined : ''
      });
    }
  }

  async relocateReminderDelivery(reminderId, currentStatus, nextRemindAt) {
    const deliveries = await this.db.all(
      'SELECT occurrence_at, fired_at FROM reminder_deliveries WHERE reminder_id = ?',
      reminderId
    );
    if (!deliveries.length) return;

    if (currentStatus === 'resolved') {
      const latest = deliveries[deliveries.length - 1];
      await this.db.run('DELETE FROM reminder_deliveries WHERE reminder_id = ?', reminderId);
      await this.db.run(
        'INSERT OR IGNORE INTO reminder_deliveries (reminder_id, occurrence_at, fired_at) VALUES (?, ?, ?)',
        reminderId,
        nextRemindAt,
        latest.fired_at
      );
      return;
    }

    await this.db.run('DELETE FROM reminder_deliveries WHERE reminder_id = ?', reminderId);
  }

  async insertReminder(taskId, reminder) {
    const id = reminder.id || newId('reminder');
    const timestamp = nowIso();
    await this.db.run(
      `INSERT INTO task_reminders (
        id, task_id, remind_at, rule, kind, message, reason, next_action, suggested_followups,
        status, fired_at, resolved_at, resolved_action, resolution_note, interaction_state,
        created_at, updated_at
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      taskId,
      reminder.remindAt,
      JSON.stringify(reminder.rule || {}),
      reminder.kind || 'do',
      reminder.message || '',
      reminder.reason || '',
      reminder.nextAction || '',
      JSON.stringify(reminder.suggestedFollowups || []),
      reminder.status === 'fired' ? 'scheduled' : reminder.status || 'scheduled',
      null,
      reminder.resolvedAt || null,
      reminder.resolvedAction || null,
      reminder.resolutionNote || '',
      JSON.stringify(reminder.interactionState || {}),
      timestamp,
      timestamp
    );
    if (reminder.status === 'fired') {
      await this.db.run('INSERT OR IGNORE INTO reminder_deliveries (reminder_id, occurrence_at, fired_at) VALUES (?, ?, ?)',
        id, reminder.remindAt, reminder.firedAt || timestamp);
    }
    return id;
  }

  async updateReminder(id, patch = {}) {
    const current = await this.db.get('SELECT * FROM task_reminders WHERE id = ?', id);
    if (!current) throw new Error('提醒不存在');
    if (patch.status === 'fired') {
      if (current.status !== 'scheduled') return this.getReminder(id);
      await this.db.run('INSERT OR IGNORE INTO reminder_deliveries (reminder_id, occurrence_at, fired_at) VALUES (?, ?, ?)',
        id, current.remind_at, patch.firedAt || nowIso());
      return this.getReminder(id);
    }
    if (patch.status === 'scheduled' && patch.remindAt && patch.remindAt !== current.remind_at) {
      await this.db.run('DELETE FROM reminder_deliveries WHERE reminder_id = ?', id);
    }
    await this.db.run(
      `UPDATE task_reminders SET remind_at = ?, rule = ?, kind = ?, message = ?, reason = ?, next_action = ?,
       suggested_followups = ?, status = ?, fired_at = ?, resolved_at = ?, resolved_action = ?,
       resolution_note = ?, interaction_state = ?, updated_at = ? WHERE id = ?`,
      patch.remindAt ?? current.remind_at,
      JSON.stringify(patch.rule ?? parseJson(current.rule, {})),
      patch.kind ?? current.kind,
      patch.message ?? current.message,
      patch.reason ?? current.reason,
      patch.nextAction ?? current.next_action,
      JSON.stringify(patch.suggestedFollowups ?? parseJson(current.suggested_followups, [])),
      patch.status ?? current.status,
      Object.prototype.hasOwnProperty.call(patch, 'firedAt') ? patch.firedAt : current.fired_at,
      Object.prototype.hasOwnProperty.call(patch, 'resolvedAt') ? patch.resolvedAt : current.resolved_at,
      Object.prototype.hasOwnProperty.call(patch, 'resolvedAction') ? patch.resolvedAction : current.resolved_action,
      patch.resolutionNote ?? current.resolution_note,
      JSON.stringify(patch.interactionState ?? parseJson(current.interaction_state, {})),
      nowIso(),
      id
    );
    return this.getReminder(id);
  }

  async getReminder(id) {
    return this.normalizeReminder(await this.db.get(
      `SELECT r.*, d.fired_at AS delivery_fired_at FROM task_reminders r
       LEFT JOIN reminder_deliveries d ON d.reminder_id = r.id AND d.occurrence_at = r.remind_at WHERE r.id = ?`, id));
  }

  async closeOpenRemindersForTask(taskId, action = 'task_closed', note = '') {
    const timestamp = nowIso();
    await this.db.run(
      `UPDATE task_reminders
       SET status = 'resolved', resolved_at = ?, resolved_action = ?, resolution_note = ?,
           interaction_state = '{}', updated_at = ?
       WHERE task_id = ? AND status IN ('scheduled', 'fired')`,
      timestamp,
      action,
      note,
      timestamp,
      taskId
    );
  }

  async listScheduledReminders() {
    return this.db.all(
      `SELECT r.*, t.title, t.status AS task_status, t.owner_type, t.owner_contact_id,
              c.name AS owner_name, t.expected_result
       FROM task_reminders r
       JOIN tasks t ON t.id = r.task_id
       LEFT JOIN contacts c ON c.id = t.owner_contact_id
       WHERE r.status = 'scheduled' AND t.is_deleted = 0 AND t.is_abandoned = 0
       AND NOT EXISTS (SELECT 1 FROM reminder_deliveries d WHERE d.reminder_id = r.id AND d.occurrence_at = r.remind_at)
       ORDER BY r.remind_at`
    );
  }

  async listFiredReminders() {
    return this.db.all(
      `SELECT r.*, t.title, t.status AS task_status, t.owner_type, t.owner_contact_id,
              c.name AS owner_name, t.expected_result
       FROM task_reminders r
       JOIN tasks t ON t.id = r.task_id
       LEFT JOIN contacts c ON c.id = t.owner_contact_id
       WHERE r.status = 'scheduled' AND t.is_deleted = 0 AND t.is_abandoned = 0
       AND EXISTS (SELECT 1 FROM reminder_deliveries d WHERE d.reminder_id = r.id AND d.occurrence_at = r.remind_at)
       ORDER BY r.remind_at`
    );
  }

  async appendEvent(taskId, eventType, content = '', data = {}, options = {}) {
    const id = options.id || newId('event');
    await this.db.run(
      'INSERT INTO task_events (id, task_id, event_type, content, data, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      id,
      taskId,
      eventType,
      content,
      JSON.stringify(data || {}),
      nowIso()
    );
    return id;
  }

  async listEvents(taskId) {
    const rows = await this.db.all('SELECT * FROM task_events WHERE task_id = ? ORDER BY created_at DESC', taskId);
    return rows.map((row) => ({
      id: row.id,
      taskId: row.task_id,
      eventType: row.event_type,
      content: row.content,
      data: parseJson(row.data, {}),
      createdAt: row.created_at
    }));
  }

  async listLists() {
    return this.db.all('SELECT id, name, color, sort_order AS sortOrder, created_at AS createdAt, updated_at AS updatedAt FROM lists ORDER BY sort_order, created_at');
  }

  async saveList(input = {}) {
    const id = input.id || newId('list');
    const current = input.id ? await this.db.get('SELECT * FROM lists WHERE id = ?', input.id) : null;
    const timestamp = nowIso();
    if (current) {
      await this.db.run('UPDATE lists SET name = ?, color = ?, sort_order = ?, updated_at = ? WHERE id = ?',
        input.name ?? current.name,
        input.color ?? current.color,
        Number.isInteger(input.sortOrder) ? input.sortOrder : current.sort_order,
        timestamp,
        id);
    } else {
      const row = await this.db.get('SELECT COALESCE(MAX(sort_order), -1) + 1 AS value FROM lists');
      await this.db.run('INSERT INTO lists (id, name, color, sort_order, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?)',
        id, input.name, input.color || '#4F7DF3', row.value, timestamp, timestamp);
    }
    return this.db.get('SELECT id, name, color, sort_order AS sortOrder FROM lists WHERE id = ?', id);
  }

  async deleteList(id) {
    if (id === DEFAULT_LIST_ID) throw new Error('收集箱不能删除');
    await this.transaction(async () => {
      await this.db.run('UPDATE tasks SET list_id = ?, updated_at = ? WHERE list_id = ?', DEFAULT_LIST_ID, nowIso(), id);
      await this.db.run('DELETE FROM lists WHERE id = ?', id);
    });
  }

  async reorderLists(orderedIds = []) {
    const ids = [...new Set(orderedIds.filter(Boolean))];
    if (!ids.length) return this.listLists();
    const known = new Set((await this.listLists()).map((list) => list.id));
    let order = 0;
    for (const id of ids) {
      if (!known.has(id)) continue;
      await this.db.run('UPDATE lists SET sort_order = ?, updated_at = ? WHERE id = ?', order++, nowIso(), id);
    }
    // Lists the caller did not mention keep a stable position after the ordered ones.
    for (const list of await this.listLists()) {
      if (!ids.includes(list.id)) await this.db.run('UPDATE lists SET sort_order = ?, updated_at = ? WHERE id = ?', order++, nowIso(), list.id);
    }
    return this.listLists();
  }

  normalizeContact(row) {
    if (!row) return null;
    return {
      id: row.id,
      name: row.name,
      userId: row.user_id || null,
      nickname: row.nickname,
      aliases: parseJson(row.aliases, []),
      relationType: row.relation_type,
      relationTags: parseJson(row.relation_tags, []),
      organization: row.organization,
      department: row.department,
      title: row.title,
      responsibilities: row.responsibilities,
      commonTasks: row.common_tasks,
      phone: row.phone,
      email: row.email,
      wechat: row.wechat,
      notes: row.notes,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  async listContacts() {
    const rows = await this.db.all('SELECT * FROM contacts ORDER BY relation_type, name');
    return rows.map((row) => this.normalizeContact(row));
  }

  async getContact(id) {
    return this.normalizeContact(await this.db.get('SELECT * FROM contacts WHERE id = ?', id));
  }

  async listContactRelationTags() {
    const rows = await this.db.all('SELECT name FROM contact_relation_tags ORDER BY name COLLATE NOCASE');
    return rows.map((row) => row.name);
  }

  async saveContact(input = {}) {
    const id = input.id || newId('contact');
    const current = input.id ? await this.db.get('SELECT * FROM contacts WHERE id = ?', input.id) : null;
    const timestamp = nowIso();
    const values = {
      name: String(input.name || current?.name || '').trim(),
      nickname: input.nickname ?? current?.nickname ?? '',
      aliases: JSON.stringify(input.aliases || parseJson(current?.aliases, [])),
      relationType: input.relationType || current?.relation_type || 'external',
      organization: input.organization ?? current?.organization ?? '',
      department: input.department ?? current?.department ?? '',
      title: input.title ?? current?.title ?? '',
      responsibilities: input.responsibilities ?? current?.responsibilities ?? '',
      commonTasks: input.commonTasks ?? current?.common_tasks ?? '',
      phone: input.phone ?? current?.phone ?? '',
      email: input.email ?? current?.email ?? '',
      wechat: input.wechat ?? current?.wechat ?? '',
      notes: input.notes ?? current?.notes ?? ''
    };
    if (!values.name) throw new Error('联系人姓名不能为空');
    const userId = input.userId === undefined ? current?.user_id || null : input.userId;
    if (userId !== null && (typeof userId !== 'string' || !userId.trim() || userId.length > 256)) throw new Error('系统用户 ID 无效');
    const rawTags = input.relationTags === undefined ? parseJson(current?.relation_tags, []) : input.relationTags;
    if (!Array.isArray(rawTags) || rawTags.some((tag) => typeof tag !== 'string')) {
      throw new Error('关系标签必须是文字列表');
    }
    const tags = [...new Map(rawTags.map((tag) => tag.trim()).filter(Boolean).map((tag) => [tag.toLowerCase(), tag])).values()];
    if (tags.length > 20) throw new Error('每位联系人最多添加 20 个关系标签');
    if (tags.some((tag) => tag.length > 30 || /[\r\n\u0000]/.test(tag))) throw new Error('关系标签需为 1 至 30 个字的单行文字');
    await this.transaction(async () => {
      const canonicalTags = [];
      for (const tag of tags) {
        await this.db.run('INSERT OR IGNORE INTO contact_relation_tags (name, created_at) VALUES (?, ?)', tag, timestamp);
        const existing = await this.db.get('SELECT name FROM contact_relation_tags WHERE name = ?', tag);
        canonicalTags.push(existing.name);
      }
      const relationTags = JSON.stringify(canonicalTags);
      if (current) {
        await this.db.run(
          `UPDATE contacts SET name = ?, nickname = ?, aliases = ?, relation_type = ?, organization = ?, department = ?,
           title = ?, responsibilities = ?, common_tasks = ?, phone = ?, email = ?, wechat = ?, notes = ?, relation_tags = ?, updated_at = ? WHERE id = ?`,
          values.name, values.nickname, values.aliases, values.relationType, values.organization, values.department,
          values.title, values.responsibilities, values.commonTasks, values.phone, values.email,
          values.wechat, values.notes, relationTags, timestamp, id
        );
      } else {
        await this.db.run(
          `INSERT INTO contacts (id, name, nickname, aliases, relation_type, organization, department, title,
           responsibilities, common_tasks, phone, email, wechat, notes, relation_tags, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          id, values.name, values.nickname, values.aliases, values.relationType, values.organization, values.department,
          values.title, values.responsibilities, values.commonTasks, values.phone, values.email,
          values.wechat, values.notes, relationTags, timestamp, timestamp
        );
      }
      await this.db.run('UPDATE contacts SET user_id = ? WHERE id = ?', userId, id);
    });
    return this.getContact(id);
  }

  async deleteContact(id) {
    const tasks = await this.db.all('SELECT id FROM tasks WHERE owner_contact_id = ?', id);
    for (const task of tasks) await this.updateTask(task.id, { ownerType: 'boss', ownerContactId: null });
    await this.db.run('DELETE FROM contacts WHERE id = ?', id);
  }

  async permanentlyDeleteTasks(ids = []) {
    const unique = [...new Set(ids.filter(Boolean))];
    if (!unique.length) return 0;
    // Foreign keys cascade to reminders, events, participants, dependencies and plan confirmations.
    await this.db.run(`DELETE FROM tasks WHERE id IN (${unique.map(() => '?').join(', ')})`, ...unique);
    return unique.length;
  }

  async reopenRemindersClosedByDeletion(taskIds = []) {
    const unique = [...new Set(taskIds.filter(Boolean))];
    if (!unique.length) return 0;
    const result = await this.db.run(
      `UPDATE task_reminders
       SET status = 'scheduled', resolved_at = NULL, resolved_action = NULL, resolution_note = '',
           interaction_state = '{}', updated_at = ?
       WHERE resolved_action = 'task_deleted' AND task_id IN (${unique.map(() => '?').join(', ')})`,
      nowIso(), ...unique
    );
    return result?.changes || 0;
  }

  async getConfirmation(confirmationId) {
    if (!confirmationId) return null;
    return this.db.get('SELECT confirmation_id AS confirmationId, root_task_id AS rootTaskId, payload_hash AS payloadHash, created_at AS createdAt FROM task_plan_confirmations WHERE confirmation_id = ?', confirmationId);
  }

  async saveConfirmation(confirmationId, rootTaskId, payloadHash) {
    await this.db.run(
      'INSERT INTO task_plan_confirmations (confirmation_id, root_task_id, payload_hash, created_at) VALUES (?, ?, ?, ?)',
      confirmationId,
      rootTaskId,
      payloadHash,
      nowIso()
    );
  }

  async clearAllData() {
    await this.transaction(async () => {
      await this.db.exec(`
        DELETE FROM task_plan_confirmations;
        DELETE FROM task_events;
        DELETE FROM task_reminders;
        DELETE FROM task_participants;
        DELETE FROM task_dependencies;
        DELETE FROM tasks;
        DELETE FROM contacts;
        DELETE FROM contact_relation_tags;
        DELETE FROM lists;
      `);
    });
    await this.ensureDefaults();
  }
}

// Each public write is atomic even when invoked outside the desktop's IPC mutation queue.
for (const name of [
  'ensureDefaults', 'insertTask', 'updateTask', 'reorderSiblings', 'reorderDependencyChain', 'insertIntoDependencyChain',
  'replaceDependencies', 'replaceParticipants', 'replaceReminders', 'insertReminder', 'updateReminder',
  'closeOpenRemindersForTask', 'appendEvent', 'saveList', 'deleteList', 'saveContact', 'deleteContact',
  'saveConfirmation', 'clearAllData', 'permanentlyDeleteTasks', 'reopenRemindersClosedByDeletion', 'reorderLists'
]) {
  const original = BossTodoRepository.prototype[name];
  BossTodoRepository.prototype[name] = function (...args) {
    return this.transaction(() => original.apply(this, args));
  };
}

BossTodoRepository.DEFAULT_LIST_ID = DEFAULT_LIST_ID;
BossTodoRepository.newId = newId;

module.exports = BossTodoRepository;
