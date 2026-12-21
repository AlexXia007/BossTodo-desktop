const {
  PROTOCOL_VERSION, MIN_CLIENT_VERSION, SyncError, requireSync, validateCapabilities
} = require('../../shared/sync-contract');
const { validateCheckpoint } = require('./history-checkpoint');
const clientVersion = require('../../../package.json').version;

class SyncClient {
  constructor({ repository, getSession, fetchImpl = globalThis.fetch, onState = () => {}, onChanged = () => {},
    onReminderPolicyChanged = () => {}, intervalMs = 60_000, maxIntervalMs = 300_000, getOnline = () => true,
    retryBaseMs = 5_000, retryMaxMs = 60_000, offlineProbeMs = 5_000, getClientTelemetry = () => null }) {
    this.repository = repository;
    this.getSession = getSession;
    this.fetch = fetchImpl;
    this.getClientTelemetry = getClientTelemetry;
    this.onState = onState;
    this.onChanged = onChanged;
    this.onReminderPolicyChanged = onReminderPolicyChanged;
    this.intervalMs = intervalMs;
    this.maxIntervalMs = Math.max(intervalMs, maxIntervalMs);
    this.getOnline = typeof getOnline === 'function' ? getOnline : () => true;
    this.retryBaseMs = retryBaseMs;
    this.retryMaxMs = retryMaxMs;
    this.offlineProbeMs = offlineProbeMs;
    this.retryDelayMs = 0;
    this.quietSyncs = 0;
    this.state = {
      phase: 'disabled', pending: 0, lastSyncedAt: null, errorCode: null,
      online: this.isOnline()
    };
    this.controller = null;
    this.running = null;
    this.timer = null;
    this.enabled = false;
    this.generation = 0;
    this.timerDueAt = 0;
    this.networkOffline = !this.state.online;
    this.conflictReview = null;
    this.capabilities = null;
  }

  update(patch) {
    this.state = { ...this.state, ...patch };
    this.onState({ ...this.state });
  }

  isOnline() {
    try { return this.getOnline() !== false; } catch { return true; }
  }

  nextPollDelay() {
    if (this.retryDelayMs) return this.retryDelayMs;
    const multiplier = this.quietSyncs < 3 ? 1 : 2 ** Math.min(this.quietSyncs - 2, 8);
    return Math.min(this.maxIntervalMs, this.intervalMs * multiplier);
  }

  async restorePersistedState() {
    try {
      const binding = await this.repository.sync.binding();
      if (binding) this.update({ lastSyncedAt: binding.last_synced_at || null, online: this.isOnline() });
    } catch { /* A missing binding must not prevent the local app from opening. */ }
  }

  start() {
    if (this.enabled) return;
    this.enabled = true;
    this.networkOffline = !this.isOnline();
    this.update({ online: !this.networkOffline });
    void this.restorePersistedState();
    this.schedule(0, { force: true });
  }

  schedule(delay = this.intervalMs, { force = false } = {}) {
    if (!this.enabled || this.state.phase === 'recovery') return;
    if (force) this.quietSyncs = 0;
    if (!this.isOnline()) {
      this.networkOffline = true;
      this.update({ online: false, phase: 'offline', errorCode: 'NETWORK_OFFLINE' });
      // Keep a lightweight probe alive while offline. Desktop network events are
      // helpful, but they are not guaranteed across sleep, VPN and adapter changes.
      const probeDelay = Math.max(250, this.offlineProbeMs);
      const dueAt = Date.now() + probeDelay;
      if (this.timer && !force && this.timerDueAt <= dueAt) return;
      if (this.timer) clearTimeout(this.timer);
      this.timerDueAt = dueAt;
      this.timer = setTimeout(async () => {
        this.timer = null;
        this.timerDueAt = 0;
        if (!this.enabled || this.state.phase === 'recovery') return;
        if (!this.isOnline()) {
          this.schedule(probeDelay, { force: true });
          return;
        }
        this.networkOffline = false;
        this.retryDelayMs = 0;
        this.update({ online: true, errorCode: null });
        await this.syncOnce();
        if (this.state.phase !== 'recovery') this.schedule(this.nextPollDelay());
      }, probeDelay);
      this.timer.unref?.();
      return;
    }
    const dueAt = Date.now() + Math.max(0, delay);
    if (this.timer && !force && this.timerDueAt <= dueAt) return;
    if (this.timer) clearTimeout(this.timer);
    this.timerDueAt = dueAt;
    this.timer = setTimeout(async () => {
      this.timer = null;
      this.timerDueAt = 0;
      await this.syncOnce();
      if (this.state.phase !== 'recovery') this.schedule(this.nextPollDelay());
    }, delay);
    this.timer.unref?.();
  }

  setOnline(online) {
    const next = online !== false;
    this.networkOffline = !next;
    if (!next) {
      if (this.timer) clearTimeout(this.timer);
      this.timer = null;
      this.timerDueAt = 0;
      this.controller?.abort();
      this.update({ online: false, phase: 'offline', errorCode: 'NETWORK_OFFLINE' });
      if (this.enabled) this.schedule(this.offlineProbeMs, { force: true });
      return;
    }
    this.retryDelayMs = 0;
    this.quietSyncs = 0;
    this.update({ online: true, errorCode: null });
    if (this.enabled) this.schedule(0, { force: true });
  }

  async stop() {
    this.enabled = false;
    this.generation++;
    clearTimeout(this.timer);
    this.timer = null;
    this.timerDueAt = 0;
    this.controller?.abort();
    if (this.running) await this.running;
    this.update({ phase: 'disabled', online: this.isOnline() });
  }

  async request(binding, route, operation) {
    requireSync(this.isOnline(), 'NETWORK_OFFLINE', '当前没有网络连接，修改已保存在本机，联网后会自动同步');
    const session = await this.getSession();
    requireSync(session && typeof session.accessToken === 'string', 'SIGNED_OUT', '请登录后继续同步');
    requireSync(session.issuer === binding.issuer && session.subject === binding.subject
      && session.spaceId === binding.space_id && session.serverUrl === binding.server_url,
    'SESSION_MISMATCH', '登录账号与当前资料库不一致，已停止同步');
    const timeout = setTimeout(() => this.controller?.abort(), 15_000);
    try {
      const history = route.startsWith('/sync/') ? await this.repository.sync.historyCheckpoint() : null;
      const telemetry = this.getClientTelemetry?.();
      const response = await this.fetch(`${binding.server_url}/v1/spaces/${encodeURIComponent(binding.space_id)}${route}`, {
        method: operation ? 'POST' : 'GET',
        signal: this.controller.signal,
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          'X-Device-Id': binding.device_id,
          'X-BossTodo-Restore-Generation': String(binding.restore_generation || 0),
          ...(telemetry ? {
            'X-BossTodo-Client-Version': String(telemetry.version || clientVersion),
            'X-BossTodo-Client-Platform': String(telemetry.platform || process.platform),
            'X-BossTodo-Client-Arch': String(telemetry.arch || process.arch),
            'X-BossTodo-Sync-Phase': String(this.state.phase).slice(0, 32),
            'X-BossTodo-Sync-Pending': String(Math.max(0, Number(this.state.pending) || 0)),
            ...(this.state.lastSyncedAt ? { 'X-BossTodo-Sync-Last-Reported': String(this.state.lastSyncedAt).slice(0, 40) } : {})
          } : {}),
          ...(history ? { 'X-BossTodo-History': JSON.stringify(history) } : {}),
          ...(operation ? { 'Content-Type': 'application/json' } : {})
        },
        ...(operation ? { body: JSON.stringify(operation) } : {})
      });
      let body;
      try { body = await response.json(); } catch {
        throw new SyncError('INVALID_RESPONSE', '云服务返回了无法识别的内容');
      }
      if (response.status === 409 && body.code === 'SYNC_CONFLICT' && operation) return body;
      if (!response.ok) {
        if (Number.isSafeInteger(body?.restoreGeneration)) {
          const current = await this.repository.sync.binding();
          if (current && body.restoreGeneration > Number(current.restore_generation || 0)) {
            await this.repository.sync.markRecoveryRequired(body.restoreGeneration);
          }
        }
        const failure = new SyncError(response.status === 401 ? 'SIGNED_OUT' : response.status === 429 ? 'RATE_LIMIT' : body.code || 'CLOUD_UNAVAILABLE',
          response.status === 401 ? '登录已失效，请重新登录'
            : response.status === 429 ? '请求较频繁，请稍后重试。本地资料已保留。' : ({
              SYNC_HISTORY_CHANGED: '云端同步历史已变化，已停止传输并保留本地资料，请先核对恢复方案',
              RECOVERY_REQUIRED: '云端恢复版本已生成，请先完成恢复核对，不能直接继续同步',
              RECOVERY_GENERATION_CHANGED: '云端恢复世代已变化，已暂停同步，请先核对本机与云端资料',
              RESTORE_GENERATION_REQUIRED: '当前客户端缺少恢复世代信息，请更新后重新连接',
              HISTORY_PROOF_REQUIRED: '同步历史校验信息缺失，请核对客户端升级方案；不要删除本地资料',
              CONFLICT_PREVIEW_CHANGED: '云端资料又有更新，请刷新差异后重新选择',
              INVALID_REFERENCE: '这些选择会使关联事项缺失，请重新核对整组选择',
              INVALID_SCHEDULE: '事项时间段无效，请重新核对开始和结束时间',
              INVALID_REMINDER_TIME: '事项时间与相对提醒不一致，请刷新后一起核对时间和提醒的保留方案',
              DEPENDENCY_CYCLE: '这些选择会使任务形成循环依赖，请重新核对整组选择',
              INVALID_STRUCTURE_CHOICE: '这条关系不属于当前循环，请刷新差异后重新选择',
              INVALID_REFERENCE_CHOICE: '关联资料的处理选择不一致，请刷新后重新核对',
              REFERENCE_REPAIR_TOO_LARGE: '关联恢复资料过大，本机修改已保留，请先单独恢复关联资料',
              TASK_STATE_CONFLICT: '主事项与子事项状态不一致，请核对如何保留这批修改',
              INVALID_TASK_STATE_CHOICE: '事项状态处理选择已变化，请刷新后重新核对',
              TASK_STATE_REPAIR_TOO_LARGE: '状态调整涉及的资料过多，本机修改已保留，请先单独处理相关事项',
              ORDERING_CONFLICT: '任务顺序同时被修改，请核对整组事项的先后顺序',
              INVALID_ORDERING_CHOICE: '任务顺序选择已变化，请刷新后重新核对',
              INCOMPLETE_ORDERING_RESOLUTION: '请为每组任务顺序选择保留方案',
              ORDERING_REPAIR_TOO_LARGE: '任务顺序调整涉及的资料过多，请先拆分操作',
              CONFLICT_NOT_FOUND: '这项冲突不存在或不属于当前设备，请重新同步',
              CONFLICT_RESOLVED: '这项冲突已处理，请重新同步',
              RECURRENCE_IDENTITY_REQUIRED: '重复事项同步需要更新客户端，本地修改已保留',
              INVALID_RECURRENCE_IDENTITY: '重复事项的完成与下一次提醒不一致，已停止同步，本地修改已保留'
            })[body.code] || '云同步暂时失败，本地修改已保留');
        failure.status = response.status;
        throw failure;
      }
      if (Number.isSafeInteger(body?.restoreGeneration)) {
        const current = await this.repository.sync.binding();
        if (current && body.restoreGeneration > Number(current.restore_generation || 0)) {
          await this.repository.sync.markRecoveryRequired(body.restoreGeneration);
          throw new SyncError('RECOVERY_GENERATION_CHANGED',
            '云端恢复版本已生成，本机尚未接入恢复结果，请先完成恢复核对');
        }
      }
      return body;
    } finally {
      clearTimeout(timeout);
    }
  }

  syncOnce() {
    if (!this.isOnline()) {
      this.networkOffline = true;
      this.update({ online: false, phase: 'offline', errorCode: 'NETWORK_OFFLINE' });
      return Promise.resolve(this.state);
    }
    if (this.running) return this.running;
    const generation = this.generation;
    this.running = this.run(generation).finally(() => { this.running = null; });
    return this.running;
  }

  async previewConflict(operationId) {
    if (this.running) await this.running;
    const generation = this.generation;
    this.controller = new AbortController();
    try {
      const binding = await this.repository.sync.binding();
      requireSync(binding, 'LOCAL_ONLY', '当前资料库未连接云端');
      const value = await this.request(binding, `/sync/conflicts/${encodeURIComponent(operationId)}`);
      requireSync(generation === this.generation, 'SYNC_STOPPED', '同步已停止');
      return value;
    } finally {
      this.controller = null;
    }
  }

  async run(generation) {
    this.conflictReview = null;
    let hadChanges = false;
    const active = () => requireSync(generation === this.generation, 'SYNC_STOPPED', '同步已停止');
    try {
      requireSync(this.isOnline(), 'NETWORK_OFFLINE', '当前没有网络连接，修改已保存在本机，联网后会自动同步');
      const binding = await this.repository.sync.binding();
      if (!binding) { this.update({ phase: 'disabled' }); return this.state; }
      if (binding.recovery_required) {
        this.update({ phase: 'recovery', errorCode: 'RECOVERY_REQUIRED' });
        return this.state;
      }
      active();
      this.controller = new AbortController();
      const capabilities = await this.requestCapabilities(binding);
      validateCapabilities(capabilities, clientVersion || MIN_CLIENT_VERSION);
      this.capabilities = capabilities;
      const checked = await this.request(binding, '/sync/check');
      requireSync(checked.ok === true, 'HISTORY_PROOF_REQUIRED', '云服务没有确认同步历史，本地资料已保留');
      active();
      const policy = await this.request(binding, '/reminder-policy');
      active();
      if (await this.repository.sync.saveReminderPolicy(policy)) await this.onReminderPolicyChanged();
      const resolution = await this.repository.sync.resolution();
      if (resolution) {
        this.update({ phase: 'syncing', errorCode: null });
        try {
          const response = await this.request(binding, '/sync/resolve', resolution);
          active();
          if (response.code === 'STRUCTURE_REVIEW_REQUIRED') {
            requireSync(response.review?.operationId === resolution.operationId
              && response.review.revision === resolution.revision
              && ['DEPENDENCY_CYCLE', 'MISSING_REFERENCES', 'TASK_STATE_CONFLICT', 'ORDERING_CONFLICT'].includes(response.review.structure?.code),
            'INVALID_RESPONSE', '云端关系预览与当前选择不一致');
            await this.repository.sync.cancelResolution(resolution.operationId);
            this.conflictReview = response.review;
            this.update({ phase: 'conflict', errorCode: 'SYNC_CONFLICT' });
            return this.state;
          }
          requireSync(response.ok === true, 'INVALID_RESPONSE', '云端没有确认冲突处理结果');
          validateCheckpoint(response.checkpoint);
          await this.repository.sync.acknowledge(resolution.operationId, response.records, response.checkpoint);
        } catch (error) {
          // Discard choices only when the server proves nothing was committed.
          if (['CONFLICT_PREVIEW_CHANGED', 'INVALID_REFERENCE', 'DEPENDENCY_CYCLE',
            'INVALID_RESOLUTION', 'INCOMPLETE_RESOLUTION', 'INVALID_OWNER',
            'INVALID_SCHEDULE', 'INVALID_REMINDER_TIME', 'INVALID_STRUCTURE_CHOICE',
            'INVALID_REFERENCE_CHOICE', 'REFERENCE_REPAIR_TOO_LARGE', 'TASK_STATE_CONFLICT',
            'INVALID_TASK_STATE_CHOICE', 'TASK_STATE_REPAIR_TOO_LARGE', 'ORDERING_CONFLICT',
            'INVALID_ORDERING_CHOICE', 'INCOMPLETE_ORDERING_RESOLUTION', 'ORDERING_REPAIR_TOO_LARGE'].includes(error.code)) {
            await this.repository.sync.cancelResolution(resolution.operationId);
          }
          throw error;
        }
      }
      const conflicts = await this.repository.sync.conflicts();
      if (conflicts.length) {
        this.update({ phase: 'conflict', errorCode: 'SYNC_CONFLICT' });
        return this.state;
      }
      this.update({ phase: 'syncing', errorCode: null, recoverySnapshot: null, recoverySnapshotError: null });
      // Bound each run so continuous local editing cannot monopolize the database or network.
      for (let i = 0; i < 100; i++) {
        active();
        const operation = await this.repository.sync.prepareUpload();
        if (!operation) break;
        const response = await this.request(binding, '/sync/push', operation);
        active();
        if (response.code === 'SYNC_CONFLICT') {
          await this.repository.sync.saveConflicts(operation.operationId, response.conflicts);
          this.update({ phase: 'conflict', errorCode: 'SYNC_CONFLICT' });
          return this.state;
        }
        requireSync(response.ok === true, 'INVALID_RESPONSE', '云服务没有确认本次上传');
        validateCheckpoint(response.checkpoint);
        await this.repository.sync.acknowledge(operation.operationId, response.records, response.checkpoint);
        hadChanges = true;
      }
      if ((await this.repository.sync.pending(1)).length) {
        this.update({ phase: 'pending' });
        return this.state;
      }
      let more = true;
      let download = await this.repository.sync.downloads.state();
      for (let i = 0; i < 100 && more; i++) {
        active();
        if (download && download.cursor === download.targetRevision) {
          const committed = await this.repository.sync.downloads.commit();
          if (committed.changed) {
            hadChanges = true;
            await this.onChanged();
          }
          more = false;
          break;
        }
        const base = (await this.repository.sync.binding()).cursor;
        const cursor = download?.cursor ?? base;
        const response = await this.request(binding,
          `/sync/pull?cursor=${cursor}${download ? `&through=${download.targetRevision}` : ''}`);
        active();
        requireSync(response.protocolVersion === PROTOCOL_VERSION && Array.isArray(response.batches)
          && Number.isSafeInteger(response.targetRevision) && response.targetRevision >= cursor,
        'PROTOCOL_VERSION', '云同步下载协议不兼容，请更新客户端或服务端');
        validateCheckpoint(response.checkpoint);
        if (!download) {
          download = await this.repository.sync.downloads.begin({ baseCursor: base, targetRevision: response.targetRevision });
        }
        download = await this.repository.sync.downloads.append({
          fromCursor: cursor, targetRevision: response.targetRevision,
          cursor: response.cursor, batches: response.batches, hasMore: response.hasMore, checkpoint: response.checkpoint
        });
      }
      // The last allowed page may have finished the bounded snapshot.
      if (more && download && download.cursor === download.targetRevision) {
        active();
        const committed = await this.repository.sync.downloads.commit();
        if (committed.changed) {
          hadChanges = true;
          await this.onChanged();
        }
        more = false;
      }
      active();
      if (more) {
        this.update({ phase: 'pending', online: true, errorCode: null });
      } else {
        const syncedAt = new Date().toISOString();
        await this.repository.sync.saveLastSyncedAt?.(syncedAt);
        this.retryDelayMs = 0;
        this.quietSyncs = hadChanges ? 0 : this.quietSyncs + 1;
        this.update({ phase: 'synced', online: true, lastSyncedAt: syncedAt, errorCode: null });
      }
    } catch (error) {
      const offline = this.networkOffline || !this.isOnline()
        || error.code === 'NETWORK_OFFLINE'
        || (error.name === 'TypeError' && !error.code)
        || error.name === 'AbortError';
      const code = offline ? 'NETWORK_OFFLINE' : error.code || 'NETWORK_UNAVAILABLE';
      if (['SYNC_HISTORY_CHANGED', 'HISTORY_PROOF_REQUIRED'].includes(code)) {
        try {
          const recoverySnapshot = await this.repository.sync.recovery.capture(code);
          this.update({ recoverySnapshot, recoverySnapshotError: null });
        } catch {
          // Never hide the original history failure or discard local work if the disk is full.
          this.update({ recoverySnapshot: null, recoverySnapshotError: 'RECOVERY_SNAPSHOT_FAILED' });
        }
      }
      if (code === 'RECOVERY_GENERATION_CHANGED') {
        this.update({ phase: 'recovery', errorCode: code });
      }
      if (['SIGNED_OUT', 'SESSION_MISMATCH', 'DEVICE_UNAUTHORIZED', 'DEVICE_REVOKED'].includes(code)) {
        await this.repository.sync.blockReminderDelivery();
        await this.onReminderPolicyChanged();
      }
      if (offline) {
        this.retryDelayMs = Math.min(this.retryMaxMs, Math.max(this.retryBaseMs, this.retryDelayMs * 2 || this.retryBaseMs));
      } else {
        this.retryDelayMs = 0;
      }
      this.update({
        online: !offline && this.isOnline(),
        phase: offline ? 'offline'
          : ['SIGNED_OUT', 'SESSION_MISMATCH'].includes(code) ? 'signed_out'
          : code === 'LOCAL_CHANGES_PENDING' ? 'pending'
            : code === 'SYNC_STOPPED' ? 'disabled' : 'error',
        errorCode: code
      });
    } finally {
      this.controller = null;
      const pending = (await this.repository.sync.pending(1000)).length;
      this.update({ pending, online: this.isOnline(), ...(pending && this.state.phase === 'synced' ? { phase: 'pending' } : {}) });
    }
    return this.state;
  }

  async requestCapabilities(binding) {
    const session = await this.getSession();
    requireSync(session && typeof session.accessToken === 'string', 'SIGNED_OUT', '请登录后继续同步');
    requireSync(session.issuer === binding.issuer && session.subject === binding.subject
      && session.spaceId === binding.space_id && session.serverUrl === binding.server_url,
    'SESSION_MISMATCH', '登录账号与当前资料库不一致，已停止同步');
    const timeout = setTimeout(() => this.controller?.abort(), 15_000);
    try {
      const response = await this.fetch(`${binding.server_url}/v1/capabilities`, {
        method: 'GET',
        signal: this.controller.signal,
        redirect: 'error',
        headers: {
          Authorization: `Bearer ${session.accessToken}`,
          'X-Device-Id': binding.device_id
        }
      });
      let body;
      try { body = await response.json(); } catch {
        throw new SyncError('INVALID_RESPONSE', '云服务返回了无法识别的能力信息');
      }
      if (!response.ok) {
        throw new SyncError(response.status === 401 ? 'SIGNED_OUT' : body.code || 'CLOUD_UNAVAILABLE',
          response.status === 401 ? '登录已失效，请重新登录' : '云服务能力协商失败，本地修改已保留');
      }
      return body;
    } finally {
      clearTimeout(timeout);
    }
  }
}

module.exports = SyncClient;
