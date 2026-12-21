const { requireSync, SyncError, MAX_OPERATION_BYTES, PROTOCOL_VERSION } = require('../../shared/sync-contract');
const { validateCheckpoint } = require('./history-checkpoint');

async function readResponse(response) {
  const reader = response.body?.getReader();
  requireSync(reader, 'INVALID_RECOVERY_PAGE', '云端恢复响应无法读取');
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) break;
      size += chunk.value.byteLength;
      requireSync(size <= MAX_OPERATION_BYTES + 65536, 'RECOVERY_SNAPSHOT_TOO_LARGE', '云端恢复响应过大，已停止读取');
      chunks.push(Buffer.from(chunk.value));
    }
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
      throw new SyncError('INVALID_RECOVERY_PAGE', '云端恢复响应格式无效，本机资料未修改');
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    throw error;
  } finally { reader.releaseLock(); }
}

// Explicit read-only recovery path, independent of normal upload/download.
// A downloaded checkpoint belongs to the preview, never the live sync binding.
class RecoveryClient {
  constructor({ repository, getSession, fetchImpl = globalThis.fetch }) {
    Object.assign(this, { repository, getSession, fetch: fetchImpl });
    this.running = null;
    this.controller = null;
  }

  async page(binding, state) {
    const session = await this.getSession();
    requireSync(session && typeof session.accessToken === 'string', 'SIGNED_OUT', '请先登录原账号');
    requireSync(session.serverUrl === binding.server_url && session.issuer === binding.issuer
      && session.subject === binding.subject && session.spaceId === binding.space_id,
    'SESSION_MISMATCH', '恢复读取的账号与本机资料不一致');
    const timer = setTimeout(() => this.controller?.abort(), 15000);
    try {
      const response = await this.fetch(`${binding.server_url}/v1/spaces/${encodeURIComponent(binding.space_id)}/recovery/snapshot`, {
        method: 'POST', redirect: 'error', signal: this.controller.signal,
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          'X-Device-Id': binding.device_id,
          'X-BossTodo-Restore-Generation': String(binding.restore_generation || 0),
          'Content-Type': 'application/json'
        },
        body: JSON.stringify({ offset: state.offset, ...(state.checkpoint ? { checkpoint: state.checkpoint } : {}) })
      });
      const body = await readResponse(response);
      if (!response.ok) {
        const messages = {
          RECOVERY_SNAPSHOT_CHANGED: '云端资料已变化，请重新读取恢复快照；本机资料未修改',
          RECOVERY_GENERATION_CHANGED: '云端恢复世代已变化，请重新核对本机资料',
          RESTORE_GENERATION_REQUIRED: '当前客户端缺少恢复世代信息，请更新后重新连接',
          RECOVERY_SNAPSHOT_TOO_LARGE: '恢复资料超出当前容量，请保留本机资料并联系管理员',
          RECOVERY_RECORD_TOO_LARGE: '单条恢复资料过大，请保留本机资料并联系管理员',
          DEVICE_UNAUTHORIZED: '设备已撤销或未授权，请重新登录并连接',
          HISTORY_PROOF_REQUIRED: '云端历史信息不完整，暂时不能读取恢复快照'
        };
        const code = response.status === 401 ? 'SIGNED_OUT' : response.status === 429 ? 'RATE_LIMIT'
          : body && Object.hasOwn(messages, body.code) ? body.code : 'RECOVERY_DOWNLOAD_FAILED';
        throw new SyncError(code, messages[code] || (code === 'SIGNED_OUT' ? '请重新登录后读取恢复资料'
          : code === 'RATE_LIMIT' ? '请求较频繁，请稍后继续读取' : '恢复资料读取失败，本机资料未修改'));
      }
      return body;
    } finally { clearTimeout(timer); }
  }

  async commit(binding, payload) {
    const session = await this.getSession();
    requireSync(session && typeof session.accessToken === 'string', 'SIGNED_OUT', '请先登录原账号');
    requireSync(session.serverUrl === binding.server_url && session.issuer === binding.issuer
      && session.subject === binding.subject && session.spaceId === binding.space_id,
    'SESSION_MISMATCH', '恢复提交的账号与本机资料不一致');
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 15000);
    try {
      const response = await this.fetch(
        `${binding.server_url}/v1/spaces/${encodeURIComponent(binding.space_id)}/recovery/commit`,
        {
          method: 'POST', redirect: 'error', signal: controller.signal,
          headers: {
            Authorization: `Bearer ${session.accessToken}`,
            'X-Device-Id': binding.device_id,
            'X-BossTodo-Restore-Generation': String(binding.restore_generation || 0),
            'Content-Type': 'application/json'
          },
          body: JSON.stringify({ ...payload, confirmed: true,
            expectedRestoreGeneration: payload.expectedRestoreGeneration ?? Number(binding.restore_generation || 0) })
        }
      );
      const body = await readResponse(response);
      if (!response.ok) {
        const messages = {
          RECOVERY_CONFIRMATION_REQUIRED: '请先确认恢复方案',
          RECOVERY_SNAPSHOT_CHANGED: '云端资料已变化，请重新读取恢复快照；本机资料未修改',
          RECOVERY_GENERATION_CHANGED: '云端恢复世代已变化，请重新核对本机资料',
          RESTORE_GENERATION_REQUIRED: '当前客户端缺少恢复世代信息，请更新后重新连接',
          RECOVERY_OPERATION_REUSED: '这笔恢复编号已用于其他内容，请重新核对',
          DEVICE_UNAUTHORIZED: '设备已撤销或未授权，请重新登录并连接',
          DEVICE_REVOKED: '设备已撤销，请重新登录并连接',
          INVALID_RECOVERY_COMMIT: '恢复提交内容无效，请重新读取恢复资料',
          DUPLICATE_RECORD: '恢复提交中存在重复资料，请重新核对',
          INVALID_REFERENCE: '恢复内容缺少关联资料，请重新核对',
          DEPENDENCY_CYCLE: '恢复内容包含循环依赖，请重新核对',
          INVALID_SCHEDULE: '恢复内容中的时间安排无效，请重新核对',
          INVALID_REMINDER_TIME: '恢复内容中的提醒时间无效，请重新核对'
        };
        const code = response.status === 401 ? 'SIGNED_OUT'
          : body && Object.hasOwn(messages, body.code) ? body.code : 'RECOVERY_COMMIT_FAILED';
        throw new SyncError(code, messages[code] || (code === 'SIGNED_OUT'
          ? '请重新登录后提交恢复方案' : '恢复方案提交失败，本机资料未修改'));
      }
      if (Number.isSafeInteger(body?.restoreGeneration)) {
        const current = await this.repository.sync.binding();
        if (current && body.restoreGeneration > Number(current.restore_generation || 0)) {
          await this.repository.sync.markRecoveryRequired(body.restoreGeneration);
        }
      }
      return body;
    } finally {
      clearTimeout(timer);
    }
  }

  download(options = {}) {
    if (this.running) return this.running;
    this.controller = new AbortController();
    this.running = this.run(options).finally(() => { this.running = null; this.controller = null; });
    return this.running;
  }

  async stop() {
    this.controller?.abort();
    await this.running?.catch(() => {});
  }

  async prepareReview(options = {}) {
    const snapshot = await this.repository.sync.recovery.capture('SYNC_HISTORY_CHANGED');
    const download = await this.download(options);
    requireSync(download.status === 'ready', 'RECOVERY_DOWNLOAD_INCOMPLETE', '恢复资料尚未读完，请继续读取');
    return this.repository.sync.recovery.reviews.build({ snapshotId: snapshot.id, downloadId: download.id });
  }

  verifyCheckpoint(input) {
    requireSync(!this.running, 'RECOVERY_BUSY', '恢复读取正在进行，请稍候');
    const checkpoint = validateCheckpoint(input);
    this.controller = new AbortController();
    this.running = (async () => {
      const binding = await this.repository.sync.binding();
      requireSync(binding, 'LOCAL_ONLY', '请先登录并连接当前任务');
      const page = await this.page(binding, { offset: 0, checkpoint });
      requireSync(!this.controller.signal.aborted, 'RECOVERY_CANCELLED', '恢复读取已停止');
      const proof = validateCheckpoint(page.checkpoint);
      requireSync(page.protocolVersion === PROTOCOL_VERSION && proof.revision === checkpoint.revision
        && proof.hash === checkpoint.hash, 'RECOVERY_SNAPSHOT_CHANGED', '云端资料已变化，请重新读取恢复快照');
      return proof;
    })().finally(() => { this.running = null; this.controller = null; });
    return this.running;
  }

  async run({ restart = false } = {}) {
    const binding = await this.repository.sync.binding();
    requireSync(binding, 'LOCAL_ONLY', '请先登录并连接当前任务');
    // Preserve the original local baseline before requesting any new cloud data.
    // Failure here must not be turned into a download of an unprotected replacement.
    await this.repository.sync.recovery.capture('SYNC_HISTORY_CHANGED');
    const store = this.repository.sync.recovery.downloads;
    let state = await store.state();
    if (restart || !state) state = await store.begin();
    for (let count = 0; count < 100 && state.status === 'downloading'; count++) {
      const page = await this.page(binding, state);
      requireSync(!this.controller.signal.aborted, 'RECOVERY_CANCELLED', '恢复读取已停止');
      state = await store.append(state.id, page);
    }
    return state;
  }
}

module.exports = RecoveryClient;
