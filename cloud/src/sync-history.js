const crypto = require('node:crypto');
const { requireSync } = require('@bosstodo/sync-contract');

const ZERO = '0'.repeat(64);
function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort()
    .map((key) => `${JSON.stringify(key)}:${stable(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}
function validateCheckpoint(value) {
  requireSync(value && Number.isSafeInteger(value.revision) && value.revision >= 0
    && typeof value.hash === 'string' && /^[a-f0-9]{64}$/.test(value.hash)
    && (value.revision !== 0 || value.hash === ZERO),
  'HISTORY_PROOF_REQUIRED', '同步历史校验信息缺失或无效，请更新客户端；本地资料无需删除');
  return value;
}
async function checkpoint(db, accountId, spaceId, revision) {
  if (revision === 0) return { revision: 0, hash: ZERO };
  const row = (await db.query(`SELECT history_hash FROM sync_operations
    WHERE account_id = $1 AND space_id = $2 AND revision = $3`, [accountId, spaceId, revision])).rows[0];
  requireSync(row?.history_hash && /^[a-f0-9]{64}$/.test(row.history_hash),
    'SYNC_HISTORY_CHANGED', '云端同步历史已变化，已停止传输并保留本地资料，请先核对恢复方案');
  return { revision, hash: row.history_hash };
}
async function assertHistory(db, principal, space, proof) {
  validateCheckpoint(proof);
  requireSync(proof.revision <= Number(space.revision), 'SYNC_HISTORY_CHANGED',
    '云端资料已回退，已停止传输并保留本地资料，请先核对恢复方案');
  const actual = await checkpoint(db, principal.accountId, space.id, proof.revision);
  requireSync(actual.hash === proof.hash, 'SYNC_HISTORY_CHANGED',
    '云端同步历史与这台电脑不一致，已保留本地资料，请先核对恢复方案');
}
async function appendHistory(db, accountId, spaceId, revision, operationId, records) {
  const previous = await checkpoint(db, accountId, spaceId, revision - 1);
  const hash = crypto.createHash('sha256').update(stable({
    accountId, spaceId, revision, previous: previous.hash, operationId, records
  })).digest('hex');
  await db.query(`UPDATE sync_operations SET history_hash = $4
    WHERE account_id = $1 AND space_id = $2 AND revision = $3`, [accountId, spaceId, revision, hash]);
  return { revision, hash };
}
module.exports = { ZERO, checkpoint, assertHistory, appendHistory, validateCheckpoint };
