const ACTIONS = {
  start: { label: '开始', tone: 'secondary', immediate: true },
  complete: { label: '完成', tone: 'primary', immediate: true },
  result_received: { label: '确认完成', tone: 'primary', immediate: true },
  asked_waiting: { label: '已联系等回复', tone: 'primary', step: 'followup' },
  continue_waiting: { label: '继续等待', tone: 'secondary', step: 'followup' },
  reply_received: { label: '记下回复', tone: 'primary', step: 'reply' },
  accept: { label: '验收通过', tone: 'primary', immediate: true },
  reject: { label: '退回修改', tone: 'secondary', step: 'reject' },
  meeting_ready: { label: '准备好了', tone: 'primary', immediate: true },
  open_task: { label: '查看事项', tone: 'quiet', immediate: true },
  defer: { label: '稍后提醒', tone: 'secondary', step: 'followup' },
  reschedule: { label: '改期', tone: 'secondary', step: 'reschedule' },
  record_feedback: { label: '记录新情况', tone: 'quiet', step: 'feedback' },
  skip_without_followup: { label: '不再提醒', tone: 'quiet', step: 'skip' }
}

const ACTIONS_BY_KIND = {
  do: ['start', 'complete', 'defer', 'reschedule'],
  follow_up: ['asked_waiting', 'defer', 'reschedule', 'result_received', 'skip_without_followup'],
  waiting_reply: ['reply_received', 'continue_waiting', 'reschedule', 'record_feedback'],
  review: ['accept', 'reject', 'reschedule', 'record_feedback'],
  risk: ['open_task', 'defer', 'reschedule', 'record_feedback'],
  meeting: ['meeting_ready', 'defer', 'reschedule']
}

export function reminderKind(reminder = {}) {
  if (reminder.taskStatus === 'pending_review') return 'review'
  if (!ACTIONS_BY_KIND[reminder.kind]) return 'do'
  if (['follow_up', 'waiting_reply'].includes(reminder.kind) && !hasContactEvidence(reminder)) return 'do'
  return reminder.kind
}

function hasContactEvidence(reminder = {}) {
  return (reminder.ownerType === 'contact' && Boolean(reminder.ownerContactId))
    || Boolean(reminder.ownerContactId)
    || (Array.isArray(reminder.participants) && reminder.participants.some((item) => item?.contactId))
}

export function reminderActions(reminder = {}) {
  const kind = reminderKind(reminder)
  const names = kind === 'do' && reminder.taskStatus === 'doing'
    ? ['complete', 'defer', 'reschedule'] : ACTIONS_BY_KIND[kind]
  return names.map((name, index) => ({
    name,
    ...ACTIONS[name],
    tone: index === 0 && ACTIONS[name].tone === 'quiet' ? 'secondary' : ACTIONS[name].tone
  }))
}

const kindLabels = { do: '任务提醒', follow_up: '跟进提醒', waiting_reply: '等待回复', review: '验收提醒', risk: '风险提醒', meeting: '会前提醒' }
const key = (text) => String(text || '').trim().replace(/[。.!！]+$/u, '')
const genericCopy = new Set(['任务到点，需要您处理', '处理或确认该事项', '这件事的明确结果', '确认对方回复和下一步',
  '按任务时间提醒您处理该事项', '这件事当前需要推进，不能只停留在任务列表里'].map(key))

export function reminderCopy(reminder = {}) {
  const seen = new Set([...genericCopy, '', key(reminder.title)])
  const specific = (...values) => values.find((value) => !seen.has(key(value)))?.trim() || ''
  const goal = specific(reminder.nextAction, reminder.expectedResult)
  seen.add(key(goal))
  const kind = reminderKind(reminder)
  const reason = kind === 'do' && ['follow_up', 'waiting_reply'].includes(reminder.kind) ? '' : specific(reminder.reason, reminder.message)
  return { label: kindLabels[kind], goal, reason, owner: reminder.ownerType === 'contact'
    && reminder.ownerName ? `${reminder.ownerName}负责` : '' }
}

export function reminderTaskContext(reminder = {}, contacts = [], lists = [], userName = '老板') {
  const contactsById = new Map(contacts.map((contact) => [contact.id, contact]))
  const ownerContact = reminder.ownerContactId ? contactsById.get(reminder.ownerContactId) : null
  const ownerName = reminder.ownerType === 'contact'
    ? reminder.ownerName || ownerContact?.name || '未指定'
    : userName || '老板'

  const collaboratorEntries = (Array.isArray(reminder.participants) ? reminder.participants : [])
    .filter((item) => item?.role === 'collaborator')
  const seenCollaborators = new Set()
  const collaborators = collaboratorEntries.filter((item) => {
    const key = item.contactId || item.name || item.id
    if (!key || seenCollaborators.has(key)) return false
    seenCollaborators.add(key)
    return true
  })
  const collaboratorNames = collaborators
    .map((item) => item.name || contactsById.get(item.contactId)?.name || '')
    .filter(Boolean)
  const collaboratorLabel = !collaborators.length
    ? '无'
    : collaboratorNames.length === collaborators.length
      ? collaboratorNames.join('、')
    : collaboratorNames.length
      ? `${collaboratorNames.join('、')} 等 ${collaborators.length} 人`
      : `${collaborators.length} 人`
  const groupName = lists.find((list) => list.id === reminder.listId)?.name || '收集箱'

  return {
    ownerName,
    collaboratorLabel,
    collaboratorTitle: collaboratorNames.length
      ? collaboratorNames.join('、')
      : collaborators.length ? `${collaborators.length} 位协作人` : '无协作人',
    groupName
  }
}

export function reminderTiming(reminder) {
  if (!reminder?.remindAt) return ''
  const date = new Date(reminder.remindAt)
  if (Number.isNaN(date.getTime())) return ''
  const day = date.toDateString() === new Date().toDateString() ? '今天' : date.toLocaleDateString('zh-CN')
  const time = date.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  const rule = reminder.rule
  const lead = rule?.mode === 'relative' && rule.beforeMinutes > 0 ? ` · 提前 ${rule.beforeMinutes} 分钟`
    : rule?.mode === 'relative-date' && rule.beforeDays > 0 ? ` · 提前 ${rule.beforeDays} 天` : ''
  return `${day} ${time}${lead}`
}

export function defaultFollowupOptions(reminder = {}, now = Date.now()) {
  const standard = [['5 分钟后', 5], ['10 分钟后', 10], ['30 分钟后', 30], ['1 小时后', 60],
    ['2 小时后', 120], ['6 小时后', 360], ['1 天后', 1440], ['2 天后', 2880], ['1 周后', 10080]]
    .map(([label, minutes]) => ({ label, minutes, remindAt: new Date(now + minutes * 60_000).toISOString() }))
  const labels = new Set(standard.map(option => option.label))
  const suggested = (reminder.suggestedFollowups || []).filter(item => {
    if (!item?.label || !Number.isFinite(Date.parse(item.remindAt)) || Date.parse(item.remindAt) <= now
      || labels.has(item.label)) return false
    labels.add(item.label)
    return true
  })
  return [...standard, ...suggested]
}

export function toLocalDateTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const shifted = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return shifted.toISOString().slice(0, 16)
}
