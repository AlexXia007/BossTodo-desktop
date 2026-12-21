const crypto = require('node:crypto');
const { TABLES, requireSync, validateGraph } = require('../../shared/sync-contract');
const { validateCheckpoint } = require('./history-checkpoint');
const projectionInsert = require('./sqlite-projection-insert');

const MAX_ITEMS = 100000;
const MAX_BYTES = 64 * 1024 * 1024;
const PAGE_BYTES = 4 * 1024 * 1024;
const stable = (value) => JSON.stringify(value, (_key, item) => {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return item;
  return Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]));
});
const hash = (value) => crypto.createHash('sha256').update(stable(value)).digest('hex');
const idOf = (record) => JSON.stringify([record.table, record.key]);
const order = (a, b) => {
  const tables = ['tasks', 'contacts', 'lists', 'task_reminders', 'task_dependencies',
    'task_participants', 'contact_relation_tags', 'task_events', 'task_plan_confirmations'];
  return tables.indexOf(a.table) - tables.indexOf(b.table)
    || Buffer.compare(Buffer.from(idOf(a)), Buffer.from(idOf(b)));
};
const stateOf = (record) => !record ? { state: 'absent' } : record.value === null
  ? { state: 'deleted' } : { state: 'present', value: record.value };
const equal = (a, b) => stable(a) === stable(b);

// This produces evidence, not a merge. Old shadow is NOT a common ancestor
// after a fork, and a shadow ahead of the business row is not a local edit.
class SqliteRecoveryReview {
  constructor(recovery) { this.recovery = recovery; }
  get sync() { return this.recovery.sync; }
  get db() { return this.sync.db; }

  async initialize() {
    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS sync_recovery_reviews (
        id TEXT PRIMARY KEY, scope_json TEXT NOT NULL, snapshot_id TEXT NOT NULL,
        download_id TEXT NOT NULL, local_fingerprint TEXT NOT NULL,
        checkpoint_json TEXT NOT NULL, summary_json TEXT NOT NULL, created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sync_recovery_review_items (
        review_id TEXT NOT NULL REFERENCES sync_recovery_reviews(id),
        position INTEGER NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY (review_id, position)
      );
      CREATE TABLE IF NOT EXISTS sync_recovery_choices (
        review_id TEXT NOT NULL REFERENCES sync_recovery_reviews(id),
        position INTEGER NOT NULL, side TEXT NOT NULL,
        PRIMARY KEY (review_id, position)
      );
      CREATE TABLE IF NOT EXISTS sync_recovery_commits (
        review_id TEXT PRIMARY KEY REFERENCES sync_recovery_reviews(id),
        recovery_id TEXT NOT NULL UNIQUE,
        payload_json TEXT NOT NULL,
        payload_hash TEXT NOT NULL,
        receipt_json TEXT,
        created_at TEXT NOT NULL,
        applied_at TEXT,
        committed_at TEXT
      );
    `);
  }

  async boundedRows(table, columns = '*', where = '', params = [], read = true) {
    const size = await this.db.get(`SELECT COUNT(*) AS count,
      COALESCE(SUM(length(CAST(json_object(${(columns === '*'
        ? (await this.db.all(`PRAGMA table_info("${table}")`)).map((column) => column.name)
        : columns.split(',').map((column) => column.trim()))
        .map((column) => `'${column}', "${column}"`).join(', ')} ) AS BLOB))), 0) AS bytes
      FROM "${table}" ${where}`, ...params);
    this.readCount += size.count;
    this.readBytes += size.bytes;
    requireSync(this.readCount <= MAX_ITEMS && this.readBytes <= MAX_BYTES,
      'RECOVERY_REVIEW_TOO_LARGE', '恢复核对资料过大，请保留原资料并分阶段处理');
    return read ? this.db.all(`SELECT ${columns} FROM "${table}" ${where} ORDER BY rowid`, ...params) : null;
  }

  async live() {
    this.readCount = 0;
    this.readBytes = 0;
    const binding = await this.sync.binding();
    requireSync(binding, 'LOCAL_ONLY', '请先登录账号，再核对同步恢复资料');
    const business = [];
    for (const [table, schema] of Object.entries(TABLES)) {
      const rows = await this.boundedRows(table, schema.columns.join(','),
        table === 'task_events' ? "WHERE event_type <> 'reminder_fired'" : '');
      business.push(...rows.map((value) => ({
        table, key: JSON.stringify(schema.keys.map((key) => value[key])), value
      })));
    }
    business.sort(order);
    const evidence = {};
    for (const [key, table] of Object.entries({
      shadow: 'sync_shadow', outbox: 'sync_outbox', conflicts: 'sync_local_conflicts',
      resolutions: 'sync_resolutions', download: 'sync_download', downloadRecords: 'sync_download_records'
    })) evidence[key] = await this.boundedRows(table);
    const data = { binding, business, ...evidence };
    return { ...data, fingerprint: hash(data) };
  }

  async header(id) {
    const row = await this.db.get('SELECT * FROM sync_recovery_reviews WHERE id = ?', id);
    requireSync(row, 'RECOVERY_REVIEW_NOT_FOUND', '恢复核对记录不存在');
    const binding = await this.sync.binding();
    requireSync(binding && row.scope_json === this.recovery.scope(binding),
      'RECOVERY_SCOPE_MISMATCH', '恢复核对不属于当前账号、空间或设备');
    return row;
  }

  async build({ snapshotId, downloadId }) {
    return this.sync.repository.transaction(async () => {
      const live = await this.live();
      // Bound evidence reads before decoding the immutable snapshot.
      await this.boundedRows('sync_recovery_items', 'category,item_key,payload',
        'WHERE snapshot_id = ?', [snapshotId], false);
      const original = await this.recovery.read(snapshotId);
      const download = await this.recovery.downloads.state(downloadId);
      requireSync(download?.status === 'ready', 'RECOVERY_DOWNLOAD_INCOMPLETE', '恢复资料尚未读完');
      await this.boundedRows('sync_recovery_remote_records', 'record_json', 'WHERE download_id = ?', [downloadId], false);
      const cloud = await this.recovery.cloudRecords(downloadId);
      const toShadow = (rows) => rows.map((row) => ({
        table: row.table_name, key: row.entity_key, version: row.version,
        value: JSON.parse(row.value_json), fieldVersions: JSON.parse(row.field_versions),
        ownFieldVersions: JSON.parse(row.own_field_versions)
      }));
      const sources = {
        local: live.business, known: toShadow(live.shadow), cloud,
        originalLocal: original.business, originalKnown: toShadow(original.shadow)
      };
      const entries = new Map();
      const ensure = (record) => {
        const key = idOf(record);
        if (!entries.has(key)) entries.set(key, { table: record.table, key: record.key, pending: [],
          originalPending: [], staged: [], originalStaged: [] });
        return entries.get(key);
      };
      for (const [name, records] of Object.entries(sources)) {
        for (const record of records) ensure(record)[name] = record;
      }
      for (const [name, rows] of [['pending', live.outbox], ['originalPending', original.outbox]]) {
        for (const row of rows) {
          const operation = JSON.parse(row.payload);
          const request = row.request_payload ? JSON.parse(row.request_payload) : null;
          for (const change of operation.changes) ensure(change)[name].push({
            operationId: operation.operationId, sequence: row.sequence, change,
            request: request?.changes.find((item) => item.table === change.table && item.key === change.key) || null
          });
        }
      }
      for (const [name, rows] of [['staged', live.downloadRecords], ['originalStaged', original.downloadRecords]]) {
        for (const row of rows) {
          const record = JSON.parse(row.record_json);
          ensure(record)[name].push(record);
        }
      }
      requireSync(entries.size <= MAX_ITEMS, 'RECOVERY_REVIEW_TOO_LARGE', '恢复核对记录过多');
      const labelFor = (table, key) => {
        const entry = entries.get(JSON.stringify([table, key]));
        for (const source of ['local', 'known', 'cloud', 'originalLocal', 'originalKnown']) {
          const value = entry?.[source]?.value;
          const label = table === 'tasks' ? value?.title : value?.name;
          if (label) return label;
        }
        return null;
      };
      const id = crypto.randomUUID();
      const summary = { totalCount: entries.size, differences: 0, categories: {}, requiresConfirmation: true,
        unresolvedConflictCount: live.conflicts.length, pendingResolutionCount: live.resolutions.length };
      await this.db.run(`INSERT INTO sync_recovery_reviews
        (id, scope_json, snapshot_id, download_id, local_fingerprint, checkpoint_json, summary_json, created_at)
        VALUES (?, ?, ?, ?, ?, ?, '{}', ?)`, id, this.recovery.scope(live.binding), snapshotId,
      downloadId, live.fingerprint, JSON.stringify(download.checkpoint), new Date().toISOString());
      let bytes = 0;
      let position = 0;
      for (const entry of [...entries.values()].sort(order)) {
        const known = entry.known;
        const cloudRecord = entry.cloud;
        const states = Object.fromEntries(Object.keys(sources).map((name) => [name, stateOf(entry[name])]));
        // SQL business tables contain no tombstones. Infer a local deletion
        // only from its explicit queue or known deletion, never from absence alone.
        for (const [localName, knownName, queueName] of [
          ['local', 'known', 'pending'], ['originalLocal', 'originalKnown', 'originalPending']
        ]) {
          const queue = entry[queueName];
          if (states[localName].state === 'absent' && (queue.length
            ? queue[queue.length - 1].change.after === null : states[knownName].state === 'deleted')) {
            states[localName] = { state: 'deleted' };
          }
        }
        const warnings = [];
        if (!equal(states.local, states.known) && !entry.pending.length) warnings.push('LOCAL_DIFFERS_WITHOUT_PENDING_EVIDENCE');
        if (entry.staged.length || entry.originalStaged.length) warnings.push('UNAPPLIED_DOWNLOAD_EVIDENCE');
        const agrees = equal(states.local, states.known) && equal(states.local, states.cloud);
        const deletion = [states.local, states.known, states.cloud].some((value) => value.state === 'deleted'
          || (entry.table === 'tasks' && value.value?.is_deleted === 1))
          || entry.pending.some((item) => item.change.after === null);
        const classification = agrees && !entry.pending.length && !warnings.length ? 'matching'
          : deletion ? 'deletion_review' : entry.pending.length ? 'pending_local' : 'history_divergence';
        const labels = {};
        for (const state of Object.values(states)) {
          for (const [field, value] of Object.entries(state.value || {})) {
            const table = ['owner_contact_id', 'contact_id'].includes(field) ? 'contacts'
              : field === 'list_id' ? 'lists'
                : ['task_id', 'root_task_id', 'parent_task_id', 'depends_on_task_id'].includes(field) ? 'tasks' : null;
            if (table && value) labels[`${table}:${value}`] = labelFor(table, JSON.stringify([value])) || '关联记录';
          }
        }
        const item = { table: entry.table, key: entry.key, ...states, classification, warnings, labels,
          title: labelFor(entry.table, entry.key)
            || Object.values(states).map((state) => state.value?.task_id || state.value?.root_task_id)
              .filter(Boolean).map((id) => labelFor('tasks', JSON.stringify([id]))).find(Boolean) || null,
          // This proves only a prior own-field acknowledgment, NOT why the restored cloud differs.
          acknowledgedFields: known?.value ? Object.keys(known.ownFieldVersions).filter((field) =>
            known.ownFieldVersions[field] === (known.fieldVersions[field] || known.version)).sort() : [],
          knownVersion: known?.version ?? null, cloudVersion: cloudRecord?.version ?? null,
          pending: entry.pending, originalPending: entry.originalPending,
          staged: entry.staged, originalStaged: entry.originalStaged };
        const payload = JSON.stringify(item);
        bytes += Buffer.byteLength(payload);
        requireSync(Buffer.byteLength(payload) <= PAGE_BYTES && bytes <= MAX_BYTES,
          'RECOVERY_REVIEW_TOO_LARGE', '恢复核对内容超出容量，原资料保持不变');
        await this.db.run('INSERT INTO sync_recovery_review_items (review_id, position, payload) VALUES (?, ?, ?)',
          id, position++, payload);
        summary.categories[classification] = (summary.categories[classification] || 0) + 1;
        if (classification !== 'matching') summary.differences++;
      }
      await this.db.run('UPDATE sync_recovery_reviews SET summary_json = ? WHERE id = ?', JSON.stringify(summary), id);
      return { id, snapshotId, downloadId, localFingerprint: live.fingerprint,
        cloudCheckpoint: download.checkpoint, ...summary };
    }, { source: 'remote' });
  }

  async page(id, { offset = 0, limit = 50, differencesOnly = false } = {}) {
    requireSync(Number.isSafeInteger(offset) && offset >= 0 && Number.isSafeInteger(limit) && limit > 0 && limit <= 100,
      'INVALID_RECOVERY_PAGE', '恢复核对分页参数无效');
    requireSync(typeof differencesOnly === 'boolean', 'INVALID_RECOVERY_PAGE', '恢复筛选参数无效');
    return this.sync.repository.transaction(async () => {
      const header = await this.header(id);
      const summary = JSON.parse(header.summary_json);
      const totalCount = differencesOnly ? summary.differences : summary.totalCount;
      requireSync(offset <= totalCount, 'INVALID_RECOVERY_PAGE', '恢复核对页超出范围');
      // SQL byte limit prevents materializing 100 maximum-sized items in Node.
      const rows = await this.db.all(`SELECT position, payload FROM (
        SELECT position, payload, SUM(length(CAST(payload AS BLOB))) OVER (ORDER BY position) AS bytes FROM (
          SELECT position, payload FROM sync_recovery_review_items WHERE review_id = ?
          ${differencesOnly ? "AND json_extract(payload, '$.classification') <> 'matching'" : ''}
          ORDER BY position LIMIT ? OFFSET ?
        )
      ) WHERE bytes <= ? ORDER BY position`, id, limit, offset, PAGE_BYTES);
      const choices = await this.db.all('SELECT position, side FROM sync_recovery_choices WHERE review_id = ?', id);
      const selected = new Map(choices.map((item) => [item.position, item.side]));
      return { id, ...summary, totalCount, allCount: summary.totalCount, offset, nextOffset: offset + rows.length, selectedCount: choices.length,
        hasMore: offset + rows.length < totalCount,
        staleLocal: (await this.live()).fingerprint !== header.local_fingerprint,
        items: rows.map((row) => ({ ...JSON.parse(row.payload), selectedSide: selected.get(row.position) || null })) };
    }, { source: 'remote' });
  }

  async choose(id, input) {
    return this.sync.repository.transaction(async () => {
      const header = await this.header(id);
      await this.assertCurrent(id, JSON.parse(header.checkpoint_json));
      requireSync(input && ['local', 'cloud', 'known', 'originalLocal', 'originalKnown'].includes(input.side),
        'INVALID_RECOVERY_CHOICE', '请选择核对记录中已有的内容');
      const row = await this.db.get(`SELECT position, payload FROM sync_recovery_review_items
        WHERE review_id = ? AND json_extract(payload, '$.table') = ? AND json_extract(payload, '$.key') = ?`,
      id, input.table, input.key);
      requireSync(row && JSON.parse(row.payload).classification !== 'matching',
        'INVALID_RECOVERY_CHOICE', '该项不属于需要处理的恢复差异');
      await this.db.run(`INSERT INTO sync_recovery_choices (review_id, position, side) VALUES (?, ?, ?)
        ON CONFLICT(review_id, position) DO UPDATE SET side = excluded.side`, id, row.position, input.side);
      return { saved: true, committed: false };
    }, { source: 'remote' });
  }

  async validateSelection(id) {
    return this.sync.repository.transaction(async () => {
      const header = await this.header(id);
      await this.assertCurrent(id, JSON.parse(header.checkpoint_json));
      const rows = await this.db.all(`SELECT i.payload, c.side FROM sync_recovery_review_items i
        LEFT JOIN sync_recovery_choices c ON c.review_id = i.review_id AND c.position = i.position
        WHERE i.review_id = ? ORDER BY i.position`, id);
      const records = [];
      let remaining = 0;
      for (const row of rows) {
        const item = JSON.parse(row.payload);
        if (item.classification !== 'matching' && !row.side) { remaining++; continue; }
        const state = item[row.side || 'local'];
        if (state.state === 'present') records.push({ table: item.table, key: item.key, value: state.value });
      }
      requireSync(remaining === 0, 'RECOVERY_CHOICES_INCOMPLETE', '请先为每项差异选择要保留的内容');
      try {
        validateGraph(records);
      } catch (error) {
        if (error.name !== 'SyncError') throw error;
        const details = [];
        if (error.code === 'INVALID_REFERENCE') {
          const present = new Set(records.map(idOf));
          const evidence = new Map(rows.map((row) => {
            const item = JSON.parse(row.payload); return [idOf(item), item];
          }));
          const refs = {
            tasks: { list_id: ['lists', '所属清单'], parent_task_id: ['tasks', '所属事项'], owner_contact_id: ['contacts', '负责人'] },
            task_dependencies: { task_id: ['tasks', '事项'], depends_on_task_id: ['tasks', '前置事项'] },
            task_participants: { task_id: ['tasks', '事项'], contact_id: ['contacts', '协作人'] },
            task_reminders: { task_id: ['tasks', '事项'] }, task_events: { task_id: ['tasks', '事项'] },
            task_plan_confirmations: { root_task_id: ['tasks', '主事项'] }
          };
          for (const record of records) {
            for (const [field, [table, label]] of Object.entries(refs[record.table] || {})) {
              const value = record.value[field];
              const referenceId = idOf({ table, key: JSON.stringify([value]) });
              if (!value || present.has(referenceId) || details.length >= 20) continue;
              details.push({ title: evidence.get(idOf(record))?.title || '关联资料',
                message: `所选内容需要${label}「${evidence.get(referenceId)?.title || '关联记录'}」，但该记录未被保留。请一起核对。` });
            }
          }
        }
        return { valid: false, committed: false, remaining, issue: { code: error.code, message: error.message, details } };
      }
      return { valid: true, committed: false, remaining, recordCount: records.length,
        selectionFingerprint: hash(records), localFingerprint: header.local_fingerprint,
        cloudCheckpoint: JSON.parse(header.checkpoint_json) };
    }, { source: 'remote' });
  }

  async commitPayload(id) {
    return this.sync.repository.transaction(async () => {
      const header = await this.header(id);
      const existing = await this.db.get(
        'SELECT recovery_id, payload_json, payload_hash, receipt_json, committed_at FROM sync_recovery_commits WHERE review_id = ?',
        id
      );
      if (existing) {
        return {
          payload: JSON.parse(existing.payload_json),
          payloadHash: existing.payload_hash,
          receipt: existing.receipt_json ? JSON.parse(existing.receipt_json) : null,
          committedAt: existing.committed_at
        };
      }
      await this.assertCurrent(id, JSON.parse(header.checkpoint_json));
      const rows = await this.db.all(`SELECT i.position, i.payload, c.side
        FROM sync_recovery_review_items i
        LEFT JOIN sync_recovery_choices c ON c.review_id = i.review_id AND c.position = i.position
        WHERE i.review_id = ? ORDER BY i.position`, id);
      const records = [];
      let remaining = 0;
      for (const row of rows) {
        const item = JSON.parse(row.payload);
        if (item.classification !== 'matching' && !row.side) {
          remaining++;
          continue;
        }
        const side = row.side || 'local';
        const state = item[side];
        const source = item[side];
        records.push(state.state === 'present'
          ? {
            table: item.table, key: item.key, value: state.value,
            version: source.version || 0, fieldVersions: source.fieldVersions || {}
          }
          : { table: item.table, key: item.key, value: null, version: 0, fieldVersions: {} });
      }
      requireSync(remaining === 0, 'RECOVERY_CHOICES_INCOMPLETE', '请先为每项差异选择要保留的内容');
      validateGraph(records);
      const payload = {
        protocolVersion: require('../../shared/sync-contract').PROTOCOL_VERSION,
        recoveryId: crypto.randomUUID(),
        confirmed: true,
        sourceCheckpoint: JSON.parse(header.checkpoint_json),
        expectedCheckpoint: JSON.parse(header.checkpoint_json),
        changes: records
      };
      const payloadHash = hash(payload);
      await this.db.run(`INSERT INTO sync_recovery_commits
        (review_id, recovery_id, payload_json, payload_hash, created_at)
        VALUES (?, ?, ?, ?, ?)`,
      id, payload.recoveryId, JSON.stringify(payload), payloadHash, new Date().toISOString());
      return { payload, payloadHash, receipt: null, committedAt: null };
    }, { source: 'remote' });
  }

  async saveCommitReceipt(id, receipt) {
    return this.sync.repository.transaction(async () => {
      await this.header(id);
      requireSync(receipt && receipt.ok === true && typeof receipt.recoveryId === 'string',
        'INVALID_RECOVERY_RECEIPT', '云端恢复回执无效，本机资料未修改');
      const row = await this.db.get('SELECT recovery_id FROM sync_recovery_commits WHERE review_id = ?', id);
      requireSync(row && row.recovery_id === receipt.recoveryId,
        'INVALID_RECOVERY_RECEIPT', '云端恢复回执与本次核对不一致');
      await this.db.run(`UPDATE sync_recovery_commits
        SET receipt_json = ?, committed_at = ?
        WHERE review_id = ?`, JSON.stringify(receipt), new Date().toISOString(), id);
      return { saved: true };
    }, { source: 'remote' });
  }

  async applyCommitted(id, receipt) {
    return this.sync.repository.transaction(async () => {
      const header = await this.header(id);
      const row = await this.db.get(
        'SELECT * FROM sync_recovery_commits WHERE review_id = ?', id);
      requireSync(row && row.recovery_id === receipt?.recoveryId,
        'INVALID_RECOVERY_RECEIPT', '云端恢复回执与本次核对不一致');
      if (row.applied_at) return { applied: true, replayed: true };
      const stored = row.receipt_json ? JSON.parse(row.receipt_json) : receipt;
      requireSync(stored?.ok === true && stored.recoveryId === row.recovery_id
        && Number.isSafeInteger(stored.restoreGeneration)
        && stored.checkpoint, 'INVALID_RECOVERY_RECEIPT',
      '云端没有返回完整的恢复回执，本机资料未修改');
      const checkpoint = validateCheckpoint(stored.checkpoint);
      const payload = JSON.parse(row.payload_json);
      requireSync(Array.isArray(stored.records) && stored.records.length === payload.changes.length,
        'INVALID_RECOVERY_RECEIPT', '云端恢复回执没有覆盖完整资料，本机资料未修改');

      const expected = new Set(payload.changes.map((change) => `${change.table}:${change.key}`));
      for (const record of stored.records) {
        this.sync.validateRemote(record);
        requireSync(expected.delete(`${record.table}:${record.key}`),
          'INVALID_RECOVERY_RECEIPT', '云端恢复回执包含未核对的资料，本机资料未修改');
      }
      requireSync(expected.size === 0, 'INVALID_RECOVERY_RECEIPT',
        '云端恢复回执缺少已核对的资料，本机资料未修改');
      const records = stored.records;
      const present = records.filter((record) => record.value !== null);
      validateGraph(records);

      // Recovery is a replacement of the selected snapshot, not an ordinary
      // patch. Defer foreign keys while rebuilding the graph in one transaction.
      await this.db.exec('PRAGMA defer_foreign_keys = ON');
      const deleteOrder = [
        'task_reminders', 'task_events', 'task_participants', 'task_dependencies',
        'tasks', 'task_plan_confirmations', 'contact_relation_tags', 'contacts', 'lists'
      ];
      for (const table of deleteOrder) await this.db.run(`DELETE FROM "${table}"`);
      for (const [table, schema] of Object.entries(TABLES)) {
        const rows = present.filter((record) => record.table === table);
        if (!rows.length) continue;
        for (const record of rows) {
          const { columns, parameters } = projectionInsert(table, record.value);
          await this.db.run(
            `INSERT INTO "${table}" (${columns.map((column) => `"${column}"`).join(', ')})
             VALUES (${columns.map(() => '?').join(', ')})`,
            ...parameters);
        }
      }
      await this.db.run('DELETE FROM sync_shadow');
      await this.db.run('DELETE FROM sync_entity_map');
      for (const record of records) await this.sync.saveShadow(record);
      await this.db.run('DELETE FROM sync_outbox');
      await this.db.run('DELETE FROM sync_local_conflicts');
      await this.db.run('DELETE FROM sync_resolutions');
      await this.db.run('DELETE FROM sync_download_records');
      await this.db.run('DELETE FROM sync_download');
      await this.db.run(
        'UPDATE sync_binding SET cursor = ?, history_revision = ?, history_hash = ? WHERE id = 1',
        checkpoint.revision, checkpoint.revision, checkpoint.hash);
      await this.sync.completeRecoveryGeneration(stored.restoreGeneration);
      await this.db.run(
        'UPDATE sync_recovery_commits SET applied_at = ? WHERE review_id = ?',
        new Date().toISOString(), id);
      return {
        applied: true, replayed: false, cursor: checkpoint.revision,
        restoreGeneration: stored.restoreGeneration, recordCount: records.length
      };
    }, { source: 'remote' });
  }

  // Internal preflight only. The eventual server commit MUST independently
  // validate this proof in its write transaction; this is not authorization.
  async assertCurrent(id, freshCloudCheckpoint) {
    return this.sync.repository.transaction(async () => {
      const header = await this.header(id);
      const proof = validateCheckpoint(freshCloudCheckpoint);
      requireSync(equal(proof, JSON.parse(header.checkpoint_json)),
        'RECOVERY_SNAPSHOT_CHANGED', '云端资料已有变化，请重新核对');
      requireSync((await this.live()).fingerprint === header.local_fingerprint,
        'RECOVERY_REVIEW_STALE', '本机资料已有变化，请重新核对');
      return true;
    }, { source: 'remote' });
  }
}

module.exports = SqliteRecoveryReview;
