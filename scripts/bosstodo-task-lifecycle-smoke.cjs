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

    // Successors are ordinary tasks that depend on the current one.
    const successor = await service.createTask({ title: 'Follow up', dependencyIds: [parent.id] })
    const reloaded = await service.getTask(successor.id)
    assert.deepEqual(reloaded.dependencyIds, [parent.id])
    await assert.rejects(() => service.updateTask(parent.id, { dependencyIds: [successor.id] }), /循环依赖/)
    pass('follow-ups depend on the current task and cycles are rejected')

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
