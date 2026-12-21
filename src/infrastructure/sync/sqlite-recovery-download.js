const crypto = require('node:crypto');
const { PROTOCOL_VERSION, MAX_OPERATION_BYTES, requireSync, validateGraph } = require('../../shared/sync-contract');
const { validateCheckpoint } = require('./history-checkpoint');

const MAX_RECORDS = 100000;
const MAX_BYTES = 64 * 1024 * 1024;

class SqliteRecoveryDownload {
  constructor(recovery) { this.recovery = recovery; }
  get sync() { return this.recovery.sync; }
  get db() { return this.sync.db; }

  async initialize() {
    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS sync_recovery_downloads (
        sequence INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE,
        scope_json TEXT NOT NULL, status TEXT NOT NULL, checkpoint_json TEXT,
        offset INTEGER NOT NULL DEFAULT 0, total_count INTEGER, byte_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sync_recovery_remote_records (
        download_id TEXT NOT NULL REFERENCES sync_recovery_downloads(id),
        position INTEGER NOT NULL, table_name TEXT NOT NULL, entity_key TEXT NOT NULL, record_json TEXT NOT NULL,
        PRIMARY KEY(download_id, table_name, entity_key), UNIQUE(download_id, position)
      );
    `);
  }

  async state(id) {
    const row = id ? await this.db.get('SELECT * FROM sync_recovery_downloads WHERE id = ?', id)
      : await this.db.get('SELECT * FROM sync_recovery_downloads ORDER BY sequence DESC LIMIT 1');
    if (!row) return null;
    const binding = await this.sync.binding();
    requireSync(binding && row.scope_json === this.recovery.scope(binding),
      'RECOVERY_SCOPE_MISMATCH', '云端恢复暂存不属于当前资料库');
    return { id: row.id, status: row.status, offset: row.offset, totalCount: row.total_count,
      byteCount: row.byte_count, checkpoint: row.checkpoint_json ? validateCheckpoint(JSON.parse(row.checkpoint_json)) : null };
  }

  async begin() {
    return this.sync.repository.transaction(async () => {
      const binding = await this.sync.binding();
      requireSync(binding, 'LOCAL_ONLY', '请先登录并连接当前任务');
      const id = crypto.randomUUID();
      await this.db.run(`INSERT INTO sync_recovery_downloads (id, scope_json, status, created_at)
        VALUES (?, ?, 'downloading', ?)`, id, this.recovery.scope(binding), new Date().toISOString());
      return this.state(id);
    }, { source: 'remote' });
  }

  async append(id, page) {
    return this.sync.repository.transaction(async () => {
      const state = await this.state(id);
      requireSync(state?.status === 'downloading', 'RECOVERY_DOWNLOAD_INACTIVE', '恢复读取已经结束，请重新查看');
      requireSync(page?.protocolVersion === PROTOCOL_VERSION && Array.isArray(page.records)
        && page.records.length <= 100 && Number.isSafeInteger(page.totalCount)
        && page.totalCount >= 0 && page.totalCount <= MAX_RECORDS
        && page.offset === state.offset && page.nextOffset === page.offset + page.records.length
        && page.nextOffset <= page.totalCount && typeof page.hasMore === 'boolean'
        && page.hasMore === (page.nextOffset < page.totalCount) && (!page.hasMore || page.records.length > 0),
      'INVALID_RECOVERY_PAGE', '云端恢复分页不完整或进度无效');
      const proof = validateCheckpoint(page.checkpoint);
      requireSync(!state.checkpoint || (state.checkpoint.revision === proof.revision && state.checkpoint.hash === proof.hash
        && state.totalCount === page.totalCount), 'RECOVERY_SNAPSHOT_CHANGED', '恢复快照已经变化，请重新读取');
      let bytes = 0;
      let last = await this.db.get(`SELECT table_name, entity_key FROM sync_recovery_remote_records
        WHERE download_id = ? ORDER BY position DESC LIMIT 1`, id);
      for (let index = 0; index < page.records.length; index++) {
        const record = page.records[index];
        this.sync.validateRemote(record);
        requireSync(record.version <= proof.revision, 'INVALID_RECOVERY_PAGE', '恢复记录版本超出快照');
        if (last) {
          const order = Buffer.compare(Buffer.from(record.table), Buffer.from(last.table_name));
          requireSync(order > 0 || (order === 0 && Buffer.compare(Buffer.from(record.key), Buffer.from(last.entity_key)) > 0),
            'INVALID_RECOVERY_PAGE', '恢复记录重复或顺序无效');
        }
        const json = JSON.stringify(record);
        bytes += Buffer.byteLength(json, 'utf8');
        requireSync(bytes <= MAX_OPERATION_BYTES && state.byteCount + bytes <= MAX_BYTES,
          'RECOVERY_SNAPSHOT_TOO_LARGE', '恢复快照超出本机核对容量');
        await this.db.run(`INSERT INTO sync_recovery_remote_records
          (download_id, position, table_name, entity_key, record_json) VALUES (?, ?, ?, ?, ?)`,
        id, state.offset + index, record.table, record.key, json);
        last = { table_name: record.table, entity_key: record.key };
      }
      if (!page.hasMore) {
        const all = await this.db.all('SELECT record_json FROM sync_recovery_remote_records WHERE download_id = ?', id);
        requireSync(all.length === page.totalCount, 'INVALID_RECOVERY_PAGE', '恢复快照记录数量不一致');
        validateGraph(all.map((row) => JSON.parse(row.record_json)));
      }
      await this.db.run(`UPDATE sync_recovery_downloads SET offset = ?, total_count = ?, checkpoint_json = ?,
        byte_count = ?, status = ? WHERE id = ?`, page.nextOffset, page.totalCount, JSON.stringify(proof),
      state.byteCount + bytes, page.hasMore ? 'downloading' : 'ready', id);
      return this.state(id);
    }, { source: 'remote' });
  }

  async records(id) {
    return this.sync.repository.transaction(async () => {
      const state = await this.state(id);
      requireSync(state?.status === 'ready', 'RECOVERY_DOWNLOAD_INCOMPLETE', '恢复资料尚未读完，不能使用半份快照');
      return (await this.db.all(`SELECT record_json FROM sync_recovery_remote_records
        WHERE download_id = ? ORDER BY position`, id)).map((row) => JSON.parse(row.record_json));
    }, { source: 'remote' });
  }
}

module.exports = SqliteRecoveryDownload;
