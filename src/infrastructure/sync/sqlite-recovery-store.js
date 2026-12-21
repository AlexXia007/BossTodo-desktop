const crypto = require('node:crypto');
const { TABLES, requireSync } = require('../../shared/sync-contract');
const SqliteRecoveryDownload = require('./sqlite-recovery-download');
const SqliteRecoveryReview = require('./sqlite-recovery-review');

// Local reconciliation evidence, never part of the business sync contract.
// This is not an off-device backup and must not reset or replay the live queue.
class SqliteRecoveryStore {
  constructor(sync) {
    this.sync = sync;
    this.downloads = new SqliteRecoveryDownload(this);
    this.reviews = new SqliteRecoveryReview(this);
  }
  get db() { return this.sync.db; }

  async initialize() {
    await this.db.exec(`
      CREATE TABLE IF NOT EXISTS sync_recovery_snapshots (
        id TEXT PRIMARY KEY, episode_key TEXT NOT NULL UNIQUE,
        scope_json TEXT NOT NULL, reason TEXT NOT NULL,
        created_at TEXT NOT NULL, binding_json TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sync_recovery_items (
        snapshot_id TEXT NOT NULL REFERENCES sync_recovery_snapshots(id),
        category TEXT NOT NULL, item_key TEXT NOT NULL, payload TEXT NOT NULL,
        PRIMARY KEY (snapshot_id, category, item_key)
      );
    `);
    await this.downloads.initialize();
    await this.reviews.initialize();
  }

  cloudState() { return this.downloads.state(); }
  cloudRecords(id) { return this.downloads.records(id); }

  scope(binding) {
    return JSON.stringify([
      binding.server_url, binding.issuer, binding.subject, binding.space_id, binding.device_id
    ]);
  }

  async capture(reason) {
    requireSync(['SYNC_HISTORY_CHANGED', 'HISTORY_PROOF_REQUIRED'].includes(reason),
      'INVALID_RECOVERY_REASON', '当前情况不需要历史恢复快照');
    return this.sync.repository.transaction(async () => {
      const binding = await this.sync.binding();
      requireSync(binding, 'LOCAL_ONLY', '请先登录账号，再核对同步恢复资料');
      const scope = this.scope(binding);
      const download = await this.db.get('SELECT * FROM sync_download WHERE id = 1');
      const episode = crypto.createHash('sha256').update(JSON.stringify([
        scope, binding.cursor, binding.history_revision, binding.history_hash,
        download?.cursor ?? null, download?.checkpoint_json ?? null
      ])).digest('hex');
      const previous = await this.db.get('SELECT id, created_at FROM sync_recovery_snapshots WHERE episode_key = ?', episode);
      if (previous) return { id: previous.id, createdAt: previous.created_at };
      const id = crypto.randomUUID();
      const createdAt = new Date().toISOString();
      await this.db.run(`INSERT INTO sync_recovery_snapshots
        (id, episode_key, scope_json, reason, created_at, binding_json) VALUES (?, ?, ?, ?, ?, ?)`,
      id, episode, scope, reason, createdAt, JSON.stringify(binding));

      // INSERT SELECT avoids creating a second full business graph in JS memory.
      for (const [table, schema] of Object.entries(TABLES)) {
        const json = schema.columns.map((column) => `'${column}', "${column}"`).join(', ');
        const keys = schema.keys.map((column) => `"${column}"`).join(', ');
        const filter = table === 'task_events' ? " WHERE event_type <> 'reminder_fired'" : '';
        await this.db.run(`INSERT INTO sync_recovery_items (snapshot_id, category, item_key, payload)
          SELECT ?, 'business', ? || json_array(${keys}),
            json_object('table', ?, 'key', json_array(${keys}) || '', 'value', json_object(${json}))
          FROM "${table}"${filter}`, id, `${table}:`, table);
      }
      const metadata = {
        shadow: ['sync_shadow', ['table_name', 'entity_key', 'version', 'value_json', 'field_versions', 'own_field_versions']],
        outbox: ['sync_outbox', ['sequence', 'operation_id', 'payload', 'created_at', 'request_payload']],
        conflicts: ['sync_local_conflicts', ['operation_id', 'details', 'recorded_at']],
        resolutions: ['sync_resolutions', ['operation_id', 'request_json', 'created_at']],
        download: ['sync_download', ['id', 'base_cursor', 'cursor', 'target_revision', 'checkpoint_json']],
        downloadRecords: ['sync_download_records', ['table_name', 'entity_key', 'record_json']]
      };
      for (const [category, [table, columns]] of Object.entries(metadata)) {
        await this.db.run(`INSERT INTO sync_recovery_items (snapshot_id, category, item_key, payload)
          SELECT ?, ?, CAST(rowid AS TEXT), json_object(${columns.map((column) => `'${column}', "${column}"`).join(', ')})
          FROM "${table}"`, id, category);
      }
      return { id, createdAt };
    }, { source: 'remote' });
  }

  async read(id) {
    return this.sync.repository.transaction(async () => {
      const header = await this.db.get('SELECT * FROM sync_recovery_snapshots WHERE id = ?', id);
      requireSync(header, 'RECOVERY_SNAPSHOT_NOT_FOUND', '恢复核对快照不存在');
      const binding = await this.sync.binding();
      requireSync(binding && header.scope_json === this.scope(binding),
        'RECOVERY_SCOPE_MISMATCH', '恢复快照不属于当前账号、空间或设备');
      const result = {
        id: header.id, reason: header.reason, createdAt: header.created_at,
        binding: JSON.parse(header.binding_json),
        business: [], shadow: [], outbox: [], conflicts: [], resolutions: [], download: [], downloadRecords: []
      };
      const rows = await this.db.all('SELECT category, payload FROM sync_recovery_items WHERE snapshot_id = ?', id);
      for (const row of rows) result[row.category].push(JSON.parse(row.payload));
      result.outbox.sort((a, b) => a.sequence - b.sequence);
      result.shadow.sort((a, b) => a.table_name.localeCompare(b.table_name) || a.entity_key.localeCompare(b.entity_key));
      return result;
    }, { source: 'remote' });
  }
}

module.exports = SqliteRecoveryStore;
