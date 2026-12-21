const { requireSync } = require('../../shared/sync-contract');
const EMPTY_CHECKPOINT = Object.freeze({ revision: 0, hash: '0'.repeat(64) });
function validateCheckpoint(value) {
  requireSync(value && Number.isSafeInteger(value.revision) && value.revision >= 0
    && typeof value.hash === 'string' && /^[a-f0-9]{64}$/.test(value.hash)
    && (value.revision !== 0 || value.hash === EMPTY_CHECKPOINT.hash),
  'HISTORY_PROOF_REQUIRED', '云同步历史校验信息缺失或无效，本地资料已保留');
  return { revision: value.revision, hash: value.hash };
}
module.exports = { EMPTY_CHECKPOINT, validateCheckpoint };
