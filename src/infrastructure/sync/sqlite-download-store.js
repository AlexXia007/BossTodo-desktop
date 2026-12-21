const { requireSync } = require('../../shared/sync-contract');
const { validateCheckpoint } = require('./history-checkpoint');

class SqliteDownloadStore {
  constructor(sync) { this.sync = sync; }
  get db() { return this.sync.db; }
  get repository() { return this.sync.repository; }

  async initialize() {
    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS sync_download (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        base_cursor INTEGER NOT NULL, cursor INTEGER NOT NULL, target_revision INTEGER NOT NULL, checkpoint_json TEXT
      );
      CREATE TABLE IF NOT EXISTS sync_download_records (
        table_name TEXT NOT NULL, entity_key TEXT NOT NULL, record_json TEXT NOT NULL,
        PRIMARY KEY (table_name, entity_key)
      );
    `);
  }

  async state() {
    const row = await this.db.get('SELECT * FROM sync_download WHERE id = 1');
    return row ? { baseCursor: row.base_cursor, cursor: row.cursor, targetRevision: row.target_revision,
      ...(row.checkpoint_json ? { checkpoint: validateCheckpoint(JSON.parse(row.checkpoint_json)) } : {}) } : null;
  }

  async clear() {
    await this.db.run('DELETE FROM sync_download_records');
    await this.db.run('DELETE FROM sync_download');
  }

  async begin({ baseCursor, targetRevision }) {
    requireSync(Number.isSafeInteger(baseCursor) && baseCursor >= 0
      && Number.isSafeInteger(targetRevision) && targetRevision >= baseCursor,
    'INVALID_CURSOR', '云端下载版本无效');
    return this.repository.transaction(async () => {
      const binding = await this.sync.binding();
      requireSync(binding?.cursor === baseCursor, 'CURSOR_MISMATCH', '资料库下载进度已变化');
      requireSync(!(await this.state()), 'DOWNLOAD_IN_PROGRESS', '已有下载正在进行，请继续原下载');
      await this.db.run('INSERT INTO sync_download (id, base_cursor, cursor, target_revision) VALUES (1, ?, ?, ?)',
        baseCursor, baseCursor, targetRevision);
      return this.state();
    }, { source: 'remote' });
  }

  async append({ fromCursor, targetRevision, cursor, hasMore, batches, checkpoint }) {
    return this.repository.transaction(async () => {
      const state = await this.state();
      requireSync(state && state.cursor === fromCursor && state.targetRevision === targetRevision,
        'CURSOR_MISMATCH', '下载批次不属于当前进度');
      requireSync(Array.isArray(batches) && typeof hasMore === 'boolean', 'INVALID_DOWNLOAD', '云端下载批次无效');
      let next = fromCursor;
      for (const batch of batches) {
        requireSync(Number.isSafeInteger(batch.revision) && batch.revision === next + 1
          && batch.revision <= targetRevision && Array.isArray(batch.records),
        'INVALID_CURSOR', '云端下载记录不连续，已保留原资料');
        const seen = new Set();
        for (const record of batch.records) {
          this.sync.validateRemote(record);
          const key = JSON.stringify([record.table, record.key]);
          requireSync(record.version === batch.revision && !seen.has(key),
            'INVALID_REMOTE_VERSION', '下载记录版本无效或重复');
          seen.add(key);
          await this.db.run(
            `INSERT INTO sync_download_records (table_name, entity_key, record_json) VALUES (?, ?, ?)
             ON CONFLICT(table_name, entity_key) DO UPDATE SET record_json = excluded.record_json`,
            record.table, record.key, JSON.stringify(record));
        }
        next = batch.revision;
      }
      requireSync(cursor === next && hasMore === (next < targetRevision) && (!hasMore || batches.length > 0),
        'INVALID_CURSOR', '云端下载结束标记与版本不一致');
      await this.db.run('UPDATE sync_download SET cursor = ? WHERE id = 1', next);
      if (checkpoint) {
        validateCheckpoint(checkpoint);
        requireSync(checkpoint.revision === next, 'INVALID_CURSOR', '云端历史凭据与分页进度不一致');
        await this.db.run('UPDATE sync_download SET checkpoint_json = ? WHERE id = 1', JSON.stringify(checkpoint));
      }
      return this.state();
    }, { source: 'remote' });
  }

  async commit() {
    return this.repository.transaction(async () => {
      const state = await this.state();
      requireSync(state && state.cursor === state.targetRevision, 'DOWNLOAD_INCOMPLETE', '下载尚未完成，原资料保持不变');
      const records = (await this.db.all('SELECT record_json FROM sync_download_records')).map((row) => JSON.parse(row.record_json));
      const byKey = new Map(records.map((record) => [JSON.stringify([record.table, record.key]), record]));
      const acknowledged = await this.db.all('SELECT table_name, entity_key, version FROM sync_shadow WHERE version > ?', state.baseCursor);
      requireSync(acknowledged.every((row) =>
        (byKey.get(JSON.stringify([row.table_name, row.entity_key]))?.version || 0) >= row.version),
      'DOWNLOAD_BEHIND', '下载尚未覆盖已确认的本机修改，原资料保持不变');
      await this.sync.applyRemote({
        expectedCursor: state.baseCursor, cursor: state.targetRevision, records, snapshot: true
      });
      if (state.checkpoint) await this.sync.saveHistoryCheckpoint(state.checkpoint);
      await this.clear();
      return { changed: state.targetRevision > state.baseCursor, cursor: state.targetRevision };
    }, { source: 'remote' });
  }
}

module.exports = SqliteDownloadStore;
