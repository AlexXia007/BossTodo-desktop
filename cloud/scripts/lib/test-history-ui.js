const assert = require('node:assert/strict');
const path = require('node:path');

module.exports = async function testHistoryUi({ device, cloud, output, until, assertReadable }) {
  await cloud.waitForRateBudget();
  await device.app.evaluate(({ BrowserWindow }) => {
    BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().includes('settings')).setSize(760, 620);
  });
  const saved = (await cloud.admin.query(
    'SELECT account_id, space_id, revision, history_hash FROM sync_operations')).rows;
  await cloud.admin.query("UPDATE sync_operations SET history_hash = repeat('f', 64)");
  try {
    const before = await device.page.evaluate(() => window.bosstodo.snapshot());
    await device.settings.getByRole('button', { name: /检查同步|立即同步/, exact: true }).click();
    const notice = device.settings.locator('.history-notice');
    await notice.waitFor();
    assert.match(await notice.innerText(), /不要清空资料或重新导入/);
    assert.equal(await device.settings.locator('.state-badge').innerText(), '需要恢复核对');
    const protectedState = await device.settings.evaluate(() => window.bosstodo.cloud.state());
    assert(protectedState.sync.recoverySnapshot?.id, 'History failure must preserve a local reconciliation snapshot');
    assert.equal(protectedState.sync.recoverySnapshotError, null);
    assert.deepEqual(await device.page.evaluate(() => window.bosstodo.snapshot()), before);
    await notice.scrollIntoViewIfNeeded();
    await assertReadable(device.settings, '.history-notice');
    assert.equal(await device.settings.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
    await device.settings.screenshot({ path: path.join(output, '11-history-recovery-protection.png') });
    await device.settings.getByRole('button', { name: /检查同步|立即同步/, exact: true }).click();
    await until(async () => (await device.settings.evaluate(() => window.bosstodo.cloud.state())).sync.errorCode === 'SYNC_HISTORY_CHANGED',
      'Repeated sync must not clear recovery protection');
    assert.equal((await device.settings.evaluate(() => window.bosstodo.cloud.state())).sync.recoverySnapshot.id,
      protectedState.sync.recoverySnapshot.id, 'Repeated clicks must not replace original evidence');
    const added = await device.page.evaluate(() => window.bosstodo.tasks.create({ title: '历史核对期间仍可保存的新工作' }));
    assert.equal((await device.page.evaluate((id) => window.bosstodo.tasks.get(id), added.id)).title, added.title);
    assert((await device.settings.evaluate(() => window.bosstodo.cloud.state())).sync.pending >= 1);
    const recoveryRead = await device.app.evaluate(async ({ app, safeStorage }) => {
      // Main-process integration against this test profile only. No renderer
      // receives credentials or full recovery content, and no UI completion is claimed.
      const require = globalThis.testRequire;
      const fs = require('node:fs/promises');
      const path = require('node:path');
      const root = process.env.BOSSTODO_DESKTOP_ROOT;
      const isolated = process.env.BOSSTODO_USER_DATA_DIR;
      if (!isolated || path.resolve(isolated) !== path.resolve(app.getPath('userData'))) throw new Error('Isolated profile required');
      const registry = JSON.parse(await fs.readFile(path.join(isolated, 'cloud-profiles.json'), 'utf8'));
      const id = registry.activeId;
      if (!/^[a-f0-9]{64}$/.test(id)) throw new Error('Account profile required');
      const Repository = require(path.join(root, 'src/infrastructure/persistence/bosstodo-repository'));
      const RecoveryClient = require(path.join(root, 'src/infrastructure/sync/recovery-client'));
      const repository = new Repository(path.join(isolated, 'profiles', id, 'bosstodo-v2.db'));
      let client;
      try {
        await repository.initialize();
        const beforeBinding = await repository.sync.binding();
        const beforeRecords = JSON.stringify(await repository.sync.records());
        const beforeQueue = JSON.stringify(await repository.sync.pending());
        const session = JSON.parse(safeStorage.decryptString(
          await fs.readFile(path.join(isolated, 'secure-sessions', `${id}.bin`))));
        client = new RecoveryClient({ repository, getSession: async () => session });
        const preview = await client.download({ restart: true });
        const review = await client.prepareReview();
        const reviewPage = await repository.sync.recovery.reviews.page(review.id);
        await repository.sync.recovery.reviews.assertCurrent(review.id, preview.checkpoint);
        return {
          status: preview.status, count: preview.totalCount,
          reviewReady: review.totalCount > 0 && reviewPage.items.length > 0
            && !reviewPage.staleLocal && review.requiresConfirmation && review.differences > 0,
          bindingUnchanged: JSON.stringify(beforeBinding) === JSON.stringify(await repository.sync.binding()),
          recordsUnchanged: beforeRecords === JSON.stringify(await repository.sync.records()),
          queueUnchanged: beforeQueue === JSON.stringify(await repository.sync.pending()),
          proofDifferent: preview.checkpoint.hash !== beforeBinding.history_hash
        };
      } finally {
        await client?.stop();
        await repository.close();
      }
    });
    assert.equal(recoveryRead.status, 'ready');
    assert(recoveryRead.count > 0 && recoveryRead.bindingUnchanged && recoveryRead.recordsUnchanged
      && recoveryRead.queueUnchanged && recoveryRead.proofDifferent && recoveryRead.reviewReady);
    const beforeReviewUi = await device.page.evaluate(() => window.bosstodo.snapshot());
    await device.settings.getByRole('button', { name: '查看恢复差异', exact: true }).click();
    const dialog = device.settings.getByRole('dialog', { name: '核对恢复资料' });
    await dialog.waitFor();
    await until(async () => await dialog.locator('.recovery-item').count() > 0, 'Recovery differences visible');
    await until(async () => !(await dialog.getByRole('radio', { name: '保留这台电脑', exact: true }).first().isDisabled()),
      'Recovery read is complete');
    assert.match(await dialog.innerText(), /原有本机资料不会在核对阶段被覆盖/);
    assert.equal(await dialog.getByRole('button', { name: '恢复完成，可关闭', exact: true }).count(), 0);
    assert.equal(await dialog.getByRole('button', { name: '检查所选方案' }).isDisabled(), true);
    const localChoices = dialog.getByRole('radio', { name: '保留这台电脑', exact: true });
    for (let index = 0; index < await localChoices.count(); index++) {
      await localChoices.nth(index).check();
      await until(async () => !(await localChoices.nth(index).isDisabled()), 'Recovery choice saved');
    }
    await dialog.getByRole('button', { name: '检查所选方案', exact: true }).click();
    await until(async () => /关联检查通过/.test(await dialog.innerText()), 'Recovery selection graph checked');
    assert.deepEqual(await device.page.evaluate(() => window.bosstodo.snapshot()), beforeReviewUi);
    const taskCard = dialog.locator('.recovery-item')
      .filter({ has: device.settings.locator('.item-type', { hasText: /^事项$/ }) })
      .filter({ has: device.settings.getByRole('heading', { name: added.title, exact: true }) });
    await taskCard.getByRole('radio', { name: '保留恢复后的云端', exact: true }).check();
    await until(async () => !(await taskCard.getByRole('radio', { name: '保留这台电脑', exact: true }).isDisabled()), 'Cloud choice saved');
    await dialog.getByRole('button', { name: '检查所选方案', exact: true }).click();
    await until(async () => /这些选择还不能一起使用/.test(await dialog.innerText()), 'Broken reference rejected in real UI');
    assert.match(await dialog.locator('.issue-details').innerText(), /历史核对期间仍可保存的新工作/);
    assert.deepEqual(await device.page.evaluate(() => window.bosstodo.snapshot()), beforeReviewUi);
    await taskCard.getByRole('radio', { name: '保留这台电脑', exact: true }).check();
    await until(async () => !(await taskCard.getByRole('radio', { name: '保留这台电脑', exact: true }).isDisabled()), 'Local choice restored');
    await dialog.locator('.recovery-body').evaluate((element) => { element.scrollTop = 0; });
    await device.settings.screenshot({ path: path.join(output, '12-recovery-review-narrow.png') });
    assert.equal(await dialog.evaluate((element) => element.scrollWidth > element.clientWidth), false);
    await device.app.evaluate(({ BrowserWindow }) => {
      BrowserWindow.getAllWindows().find((window) => window.webContents.getURL().includes('settings')).setSize(1100, 780);
    });
    await assertReadable(device.settings, '.recovery-dialog');
    await dialog.locator('.recovery-body').evaluate((element) => { element.scrollTop = 0; });
    await device.settings.screenshot({ path: path.join(output, '13-recovery-review-wide.png') });
    await dialog.getByRole('button', { name: '关闭恢复核对' }).click();
    await device.settings.getByRole('button', { name: '查看恢复差异', exact: true }).click();
    await dialog.waitFor();
    await until(async () => await dialog.getByRole('radio', { name: '保留这台电脑', exact: true }).first().isChecked(),
      'Saved recovery choices survive close and reopen');
    await device.page.evaluate((id) => window.bosstodo.tasks.update(id, { detail: '核对期间追加的真实编辑' }), added.id);
    await dialog.getByRole('button', { name: '检查所选方案', exact: true }).click();
    await until(async () => /本机资料已有变化/.test(await dialog.innerText()), 'Stale selection cannot validate');
    await dialog.getByRole('button', { name: '重新读取', exact: true }).click();
    await until(async () => /核对期间追加的真实编辑/.test(await dialog.innerText()), 'New review includes later local edits');
    assert.equal(await dialog.getByRole('radio', { name: '保留这台电脑', exact: true }).first().isChecked(), false);
    const invalidProfile = await device.settings.evaluate(async () => {
      try { await window.bosstodo.cloud.recoveryOpen('different-profile'); return null; }
      catch (error) { return error.message; }
    });
    assert.match(invalidProfile, /资料库已切换/);
    await dialog.getByRole('button', { name: '关闭恢复核对' }).click();
  } finally {
    for (const row of saved) await cloud.admin.query(
      'UPDATE sync_operations SET history_hash = $4 WHERE account_id = $1 AND space_id = $2 AND revision = $3',
      [row.account_id, row.space_id, row.revision, row.history_hash]);
  }
  // This restores the test fixture, not a product recovery mechanism.
  await device.settings.getByRole('button', { name: /检查同步|立即同步/, exact: true }).click();
  await until(async () => (await device.settings.evaluate(() => window.bosstodo.cloud.state())).sync.phase === 'synced',
    'Original server history works after restoring test fixture');
};
