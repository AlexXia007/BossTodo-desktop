import assert from 'node:assert/strict'
import fs from 'node:fs/promises'

const load = async relative => import(`data:text/javascript;base64,${Buffer.from(await fs.readFile(new URL(relative, import.meta.url), 'utf8')).toString('base64')}`)
const { TASK_CHAIN_PALETTE, buildTaskChainColorMap } = await load('../src/renderer/src/components/v2/taskChainColors.js')
const { reminderTaskContext } = await load('../src/renderer/src/components/float_view/reminder-presenter.js')

const chainIds = ['chain:z', 'chain:a', 'chain:m', 'chain:a']
const colors = buildTaskChainColorMap(chainIds)
assert.deepEqual([...colors.keys()], ['chain:a', 'chain:m', 'chain:z'])
assert.deepEqual([...buildTaskChainColorMap([...chainIds].reverse())], [...colors])
assert.equal(new Set([...Array(7)].map((_, index) => buildTaskChainColorMap(
  Array.from({ length: 7 }, (_value, itemIndex) => `chain:${itemIndex}`)
).get(`chain:${index}`))).size, TASK_CHAIN_PALETTE.length)
assert.equal(buildTaskChainColorMap(Array.from({ length: 8 }, (_value, index) => `chain:${index}`)).get('chain:7'), 0)

const context = reminderTaskContext({
  ownerType: 'contact',
  ownerContactId: 'owner-1',
  participants: [
    { role: 'collaborator', contactId: 'contact-1' },
    { role: 'collaborator', contactId: 'contact-2' },
    { role: 'collaborator', contactId: 'contact-1' },
    { role: 'owner', contactId: 'owner-1' }
  ],
  listId: 'list-1'
}, [
  { id: 'owner-1', name: '周老师' },
  { id: 'contact-1', name: '林一' },
  { id: 'contact-2', name: '陈二' }
], [{ id: 'list-1', name: '项目组' }], '老板')

assert.deepEqual(context, {
  ownerName: '周老师',
  collaboratorLabel: '林一、陈二',
  collaboratorTitle: '林一、陈二',
  groupName: '项目组'
})
assert.deepEqual(reminderTaskContext({ ownerType: 'boss', listId: 'inbox' }, [], [], '老板'), {
  ownerName: '老板',
  collaboratorLabel: '无',
  collaboratorTitle: '无协作人',
  groupName: '收集箱'
})

console.log('Task-chain palette stability and reminder task context passed')
