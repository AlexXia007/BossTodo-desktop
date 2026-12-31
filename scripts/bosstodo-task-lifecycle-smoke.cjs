// Trash restore / permanent delete and reminder "改期" must keep tasks, reminders and
// delivery markers consistent.
const assert = require('node:assert/strict')
const fs = require('node:fs/promises')
const os = require('node:os')
const path = require('node:path')
const Repository = require('../src/infrastructure/persistence/bosstodo-repository')
const Service = require('../src/domain/services/bosstodo-service')

async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-lifecycle-'))
  const repository = new Repository(path.join(directory, 'lifecycle.db'))
  await repository.initialize()
  const service = new Service(repository)
  const checks = []
  const pass = (label) => checks.push(label)
  try {
    const future = new Date(Date.now() + 2 * 60 * 60_000).toISOString()
    const parent = await service.createTask({ title: 'Parent', dueAt: future, scheduleMode: 'point' })
    const child = await service.createTask({ title: 'Child', parentTaskId: parent.id })
    assert.ok(parent.reminders.length >= 1, 'scheduled reminder exists')
    const reminderId = parent.reminders[0].id

    await assert.rejects(() => service.permanentlyDeleteTask(parent.id), /先.*垃圾箱/)
    pass('permanent delete requires the trash first')

    await service.deleteTask(parent.id)
    let snapshot = await service.getSnapshot({ includeDeleted: true })
    assert.equal(snapshot.tasks.find((task) => task.id === parent.id).isDeleted, true)
    assert.equal(snapshot.tasks.find((task) => task.id === child.id).isDeleted, true)
    const closed = await repository.getReminder(reminderId)
    assert.equal(closed.status, 'resolved')
    assert.equal(closed.resolvedAction, 'task_deleted')
    pass('delete soft-deletes the subtree and closes its reminders')

    await service.restoreTask(parent.id)
    snapshot = await service.getSnapshot()
    assert.ok(snapshot.tasks.some((task) => task.id === parent.id))
    assert.ok(snapshot.tasks.some((task) => task.id === child.id))
    const reopened = await repository.getReminder(reminderId)
    assert.equal(reopened.status, 'scheduled')
    assert.equal(reopened.resolvedAction, null)
    pass('restore brings the subtree and its reminders back')

    await service.permanentlyDeleteTask(parent.id).catch(() => {})
    assert.ok((await service.getSnapshot()).tasks.some((task) => task.id === parent.id), 'restore must come before purge')
    await service.deleteTask(child.id)
    await service.permanentlyDeleteTask(child.id)
    snapshot = await service.getSnapshot({ includeDeleted: true })
    assert.equal(snapshot.tasks.some((task) => task.id === child.id), false)
    assert.equal((await repository.listEvents(child.id)).length, 0)
    pass('permanent delete removes the task, its events and its reminders')

    // Reminder popup 改期: the task moves, the reminder follows and may fire again.
    await repository.db.run("INSERT OR REPLACE INTO reminder_deliveries (reminder_id, occurrence_at, fired_at) VALUES (?, ?, ?)",
      reminderId, parent.reminders[0].remindAt, new Date().toISOString())
    let fired = await repository.getReminder(reminderId)
    assert.equal(fired.status, 'fired')
    const nextDay = new Date(Date.now() + 26 * 60 * 60_000)
    const date = `${nextDay.getFullYear()}-${String(nextDay.getMonth() + 1).padStart(2, '0')}-${String(nextDay.getDate()).padStart(2, '0')}`
    const result = await service.resolveReminder(reminderId, 'reschedule', { schedule: { date, time: '15:30' } })
    assert.equal(result.resolved, false)
    assert.equal(result.nextReminderId, reminderId)
    const moved = await repository.getReminder(reminderId)
    assert.equal(moved.status, 'scheduled')
    const localMoved = new Date(moved.remindAt)
    assert.equal(`${localMoved.getHours()}:${localMoved.getMinutes()}`, '15:30')
    assert.equal(`${localMoved.getFullYear()}-${String(localMoved.getMonth() + 1).padStart(2, '0')}-${String(localMoved.getDate()).padStart(2, '0')}`, date)
    const scheduled = await repository.listScheduledReminders()
    assert.ok(scheduled.some((item) => item.id === reminderId), 'the moved reminder is deliverable again')
    assert.match(result.receipt, /已改到/)
    pass('改期 moves the reminder and lets it fire again')

    const pausedByUser = await service.createTask({ title: '暂停后回到待办' })
    await service.startTask(pausedByUser.id)
    const returnedToTodo = await service.pauseTask(pausedByUser.id)
    assert.equal(returnedToTodo.status, 'todo')
    assert((await repository.listEvents(pausedByUser.id)).some((event) => event.eventType === 'paused'))
    await assert.rejects(() => service.updateTask(pausedByUser.id, { status: 'paused' }), /事项状态无效/)
    pass('暂停操作保留按钮事件，但实质状态回到待办中并拒绝 paused 状态')

    // Successors are ordinary tasks that depend on the current one.
    const successor = await service.createTask({ title: 'Follow up', dependencyIds: [parent.id] })
    const reloaded = await service.getTask(successor.id)
    assert.deepEqual(reloaded.dependencyIds, [parent.id])
    await assert.rejects(() => service.updateTask(parent.id, { dependencyIds: [successor.id] }), /循环依赖/)
    pass('follow-ups depend on the current task and cycles are rejected')

    const legacyActive = await service.createTask({ title: '迁移旧暂停状态' })
    const legacyCompleted = await service.createTask({ title: '迁移旧完成恢复状态' })
    await repository.db.run("UPDATE tasks SET status = 'paused' WHERE id = ?", legacyActive.id)
    await repository.db.run("UPDATE tasks SET status = 'done', status_before_done = 'paused' WHERE id = ?", legacyCompleted.id)
    // Reproduce an already-synchronized old profile, not only an unbound database.
    const binding = { serverUrl: 'https://sync.example.test', issuer: 'https://identity.example.test',
      accountId: 'legacy-account', subject: 'legacy-account', spaceId: 'legacy-space', deviceId: 'legacy-device' }
    await repository.sync.bind(binding, { consent: true, uploadExisting: true })
    for (const operation of await repository.sync.pending()) {
      await repository.sync.acknowledge(operation.operationId, operation.changes.map(change => ({
        table: change.table, key: change.key, value: change.after, version: 1
      })))
    }
    const databasePath = path.join(directory, 'lifecycle.db')
    await repository.close()
    const migratedRepository = new Repository(databasePath)
    await migratedRepository.initialize()
    assert.equal((await migratedRepository.getTask(legacyActive.id)).status, 'todo')
    assert.equal((await migratedRepository.getTask(legacyCompleted.id)).statusBeforeDone, 'todo')
    const migration = (await migratedRepository.sync.pending())[0]
    assert(migration.changes.some(change => change.before?.status === 'paused' && change.after?.status === 'todo'))
    require('../src/shared/sync-contract').validateOperation(migration)
    await migratedRepository.close()
    pass('启动迁移将旧事项和完成恢复状态中的 paused 归一为待办中')

    console.log(JSON.stringify({ ok: true, checks }))
  } finally {
    await repository.close()
    await fs.rm(directory, { recursive: true, force: true })
  }
}

main().catch((error) => {
  console.error(error)
  process.exit(1)
})
