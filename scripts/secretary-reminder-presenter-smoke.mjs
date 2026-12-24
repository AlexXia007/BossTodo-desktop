import assert from 'node:assert/strict'
import fs from 'node:fs/promises'
const load = async relative => import(`data:text/javascript;base64,${Buffer.from(await fs.readFile(new URL(relative, import.meta.url), 'utf8')).toString('base64')}`)
const { reminderActions, reminderCopy, reminderKind, defaultFollowupOptions } = await load('../src/renderer/src/components/float_view/reminder-presenter.js')
const { reminderReceipt } = await load('../src/renderer/src/utils/reminder-receipt.js')
const delegated = { kind: 'follow_up', ownerType: 'contact', ownerContactId: 'contact-test', ownerName: '张明' }
assert.equal(reminderKind({ kind: 'follow_up', ownerType: 'boss' }), 'do')
assert.deepEqual(reminderActions(delegated).slice(0, 2).map(action => action.name), ['asked_waiting', 'defer'])
assert.equal(reminderActions(delegated).find(action => action.name === 'skip_without_followup').label, '结束本次提醒')
assert.equal(reminderActions({ kind: 'do', taskStatus: 'doing' })[0].name, 'complete')
assert.deepEqual(reminderActions({ kind: 'meeting' }).map(action => action.name), ['meeting_ready', 'defer'])
assert.equal(reminderCopy({ title: '给客户发报价', nextAction: '处理或确认该事项。', reason: '任务到点，需要您处理。' }).goal, '')
assert.equal(reminderCopy({ title: '给客户发报价', nextAction: '处理或确认该事项。', reason: '任务到点，需要您处理。' }).reason, '')
const copy = reminderCopy({ ...delegated, title: '合同初稿进度', nextAction: '确认交付日期', reason: '确认交付日期。' })
assert.equal(copy.owner, '张明负责')
assert.equal(copy.reason, '')
const now = Date.parse('2026-12-24T08:00:00Z')
const options = defaultFollowupOptions({ suggestedFollowups: [
  { label: '过期建议', remindAt: '2026-12-23T08:00:00Z' },
  { label: '无效建议', remindAt: 'invalid' },
  { label: '下午确认', remindAt: '2026-12-24T10:00:00Z' },
  { label: '下午确认', remindAt: '2026-12-24T11:00:00Z' }
] }, now)
assert.equal(options.length, 10)
assert.deepEqual(options.slice(0, 4).map(option => option.minutes), [5, 10, 30, 60])
assert(options.every(option => Date.parse(option.remindAt) > now))
assert.equal(options.filter(option => option.label === '下午确认').length, 1)
assert.equal(reminderReceipt('complete', {}, { receipt: '服务器回执' }, { status: 'pending_review' }).title, '已提交验收')
assert.equal(reminderReceipt('complete', {}, { receipt: '服务器回执' }, null).detail, '服务器回执')
assert.equal(reminderReceipt('reply_received', { resultFinal: false }, {}, {}).detail, '已标记为待秘书处理')
assert.equal(reminderReceipt('meeting_ready', {}, {}, {}).title, '已记下，准备就绪')
console.log('Reminder presenter: action meaning, repeated copy, fresh suggested times and truthful receipts passed')
