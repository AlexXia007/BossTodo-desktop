const RecoveryClient = require('../../infrastructure/sync/recovery-client');
const { requireSync } = require('../../shared/sync-contract');

class CloudRecoveryController {
  constructor(owner) { this.owner = owner; this.client = null; this.operation = null; this.disposed = false; }

  check(id, repository) {
    requireSync(!this.disposed, 'RECOVERY_CANCELLED', '恢复核对已停止');
    requireSync(typeof id === 'string' && id !== 'local' && id === this.owner.profiles.state.activeId
      && (!repository || repository === this.owner.getRepository()),
    'PROFILE_CHANGED', '登录账号或运行上下文已变化，请重新打开恢复核对');
    requireSync(this.owner.sessions.has(id), 'SIGNED_OUT', '请登录当前账号后核对恢复');
  }

  async run(id, callback, network = false, resumeNetwork = true) {
    return this.owner.action(async () => {
      this.check(id);
      const repository = this.owner.getRepository();
      const savedState = this.owner.engine ? { ...this.owner.engine.state } : null;
      const operation = { cancelled: false };
      this.operation = operation;
      try {
        if (network) await this.owner.engine?.stop();
        this.check(id, repository);
        requireSync(!operation.cancelled, 'RECOVERY_CANCELLED', '恢复核对已关闭，本机资料未修改');
        this.client = new RecoveryClient({ repository, getSession: () => this.owner.sessionFor(id) });
        const result = await callback(repository.sync.recovery.reviews, this.client, repository);
        this.check(id, repository);
        requireSync(!operation.cancelled, 'RECOVERY_CANCELLED', '恢复核对已关闭，本机资料未修改');
        return result;
      } finally {
        await this.client?.stop();
        this.client = null; this.operation = null;
        if (network && resumeNetwork && !this.disposed) {
          this.owner.engine = null;
          await this.owner.startEngine();
          if (savedState && this.owner.engine) this.owner.engine.update(savedState);
        }
      }
    });
  }

  open(id, { restart = false } = {}) {
    return this.run(id, async (store, client) => {
      requireSync(typeof restart === 'boolean', 'INVALID_RECOVERY_CHOICE', '恢复读取选项无效');
      if (!restart) {
        const existing = await store.db.get('SELECT id FROM sync_recovery_reviews ORDER BY rowid DESC LIMIT 1');
        if (existing) {
          const page = await store.page(existing.id, { differencesOnly: true, limit: 10 });
          // Old content may still be inspected. No action can be applied when stale.
          return this.publicPage(page, id);
        }
      }
      const review = await client.prepareReview({ restart });
      return this.publicPage(await store.page(review.id, { differencesOnly: true, limit: 10 }), id);
    }, true);
  }

  page(id, reviewId, options) {
    return this.run(id, async (store) =>
      this.publicPage(await store.page(reviewId, { ...options, differencesOnly: true, limit: 10 }), id));
  }

  choose(id, reviewId, input) {
    return this.run(id, (store) => store.choose(reviewId, input));
  }

  validate(id, reviewId) {
    return this.run(id, async (store, client) => {
      const header = await store.header(reviewId);
      const proof = await client.verifyCheckpoint(JSON.parse(header.checkpoint_json));
      await store.assertCurrent(reviewId, proof);
      return store.validateSelection(reviewId);
    }, true);
  }

  commit(id, reviewId) {
    return this.run(id, async (store, client, repository) => {
      const header = await store.header(reviewId);
      const proof = await client.verifyCheckpoint(JSON.parse(header.checkpoint_json));
      await store.assertCurrent(reviewId, proof);
      const prepared = await store.commitPayload(reviewId);
      let receipt = prepared.receipt;
      if (!receipt) {
        const binding = await repository.sync.binding();
    requireSync(binding, 'LOCAL_ONLY', '请先登录并连接当前任务');
        receipt = await client.commit(binding, prepared.payload);
        await store.saveCommitReceipt(reviewId, receipt);
      }
      const applied = await store.applyCommitted(reviewId, receipt);
      return {
        ok: true,
        recoveryId: receipt.recoveryId,
        revision: receipt.revision,
        checkpoint: receipt.checkpoint,
        replayed: receipt.replayed === true,
        recordCount: prepared.payload.changes.length,
        applied: applied.applied
      };
    }, true, false);
  }

  publicPage(page, profileId) {
    // Never expose raw upload/resolution envelopes to the renderer.
    return { ...page, profileId, items: page.items.map((item) => ({
      table: item.table, key: item.key, title: item.title, labels: item.labels,
      classification: item.classification, warnings: item.warnings, selectedSide: item.selectedSide,
      local: item.local, known: item.known, cloud: item.cloud,
      originalLocal: item.originalLocal, originalKnown: item.originalKnown,
      pendingCount: item.pending.length, acknowledgedFields: item.acknowledgedFields
    })) };
  }

  async cancel(id) {
    this.check(id);
    if (this.operation) this.operation.cancelled = true;
    await this.client?.stop();
    return { cancelled: true };
  }

  async dispose() {
    this.disposed = true;
    if (this.operation) this.operation.cancelled = true;
    await this.client?.stop();
  }
}

module.exports = CloudRecoveryController;
