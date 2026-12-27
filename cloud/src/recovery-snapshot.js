const { PROTOCOL_VERSION, MAX_OPERATION_BYTES, requireSync } = require('@bosstodo/sync-contract');
const { checkpoint, validateCheckpoint } = require('./sync-history');

const MAX_RECORDS = 100000;
const MAX_BYTES = 64 * 1024 * 1024;

// Read-only recovery transport. The caller MUST authorize the space and device
// and hold the same space lock as business commits for the duration of a page.
// No recovery proof is ever installed as a client's ordinary sync checkpoint.
async function readRecoveryPage(db, principal, space, input) {
  requireSync(input && Number.isSafeInteger(input.offset) && input.offset >= 0 && input.offset <= MAX_RECORDS,
    'INVALID_RECOVERY_CURSOR', '恢复读取进度无效');
  const current = await checkpoint(db, principal.accountId, space.id, Number(space.revision));
  if (input.offset > 0 || input.checkpoint !== undefined) {
    validateCheckpoint(input.checkpoint);
    requireSync(input.checkpoint.revision === current.revision && input.checkpoint.hash === current.hash,
      'RECOVERY_SNAPSHOT_CHANGED', '云端资料已变化，请重新读取恢复快照；本机资料未修改');
  }
  const parameters = [principal.accountId, space.id];
  const totals = (await db.query(`SELECT count(*)::int AS count,
      COALESCE(sum(octet_length(COALESCE(value::text, 'null')) + octet_length(field_versions::text)
        + octet_length(table_name) + octet_length(entity_key) + 128), 0)::bigint AS bytes
    FROM sync_entities WHERE account_id = $1 AND space_id = $2`, parameters)).rows[0];
  requireSync(totals.count <= MAX_RECORDS && Number(totals.bytes) <= MAX_BYTES,
    'RECOVERY_SNAPSHOT_TOO_LARGE', '恢复资料超出当前容量，请保留本机资料并联系管理员');
  requireSync(input.offset <= totals.count, 'INVALID_RECOVERY_CURSOR', '恢复读取进度超出资料范围');
  const rows = (await db.query(`WITH candidates AS (
      SELECT table_name, entity_key, value, version, field_versions,
        octet_length(jsonb_build_object('table', table_name, 'key', entity_key, 'value', value,
          'version', version, 'fieldVersions', field_versions)::text) AS bytes
      FROM sync_entities WHERE account_id = $1 AND space_id = $2
      ORDER BY table_name COLLATE "C", entity_key COLLATE "C" LIMIT 100 OFFSET $3
    ), sized AS (
      SELECT *, sum(bytes) OVER (ORDER BY table_name COLLATE "C", entity_key COLLATE "C") AS cumulative,
        row_number() OVER (ORDER BY table_name COLLATE "C", entity_key COLLATE "C") AS position
      FROM candidates
    )
    SELECT table_name, entity_key, value, version, field_versions
    FROM sized WHERE cumulative <= $4 OR position = 1
    ORDER BY table_name COLLATE "C", entity_key COLLATE "C"`,
  [...parameters, input.offset, MAX_OPERATION_BYTES])).rows;
  const records = [];
  let bytes = 0;
  for (const row of rows) {
    const record = { table: row.table_name, key: row.entity_key, value: row.value,
      version: Number(row.version), fieldVersions: row.field_versions };
    const size = Buffer.byteLength(JSON.stringify(record), 'utf8');
    requireSync(size <= MAX_OPERATION_BYTES, 'RECOVERY_RECORD_TOO_LARGE', '单条恢复资料过大，请保留本机资料并联系管理员');
    if (bytes + size > MAX_OPERATION_BYTES) break;
    records.push(record);
    bytes += size;
  }
  const nextOffset = input.offset + records.length;
  return { protocolVersion: PROTOCOL_VERSION, checkpoint: current,
    restoreGeneration: Number(space.restore_generation), offset: input.offset, nextOffset,
    totalCount: totals.count, hasMore: nextOffset < totals.count, records };
}

module.exports = { readRecoveryPage };
