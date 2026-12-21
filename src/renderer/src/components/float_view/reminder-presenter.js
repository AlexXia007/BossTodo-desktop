const ACTIONS = {
  start: { label: '开始处理', tone: 'primary', immediate: true },
  complete: { label: '标记完成', tone: 'primary', immediate: true },
  result_received: { label: '结果已确认', tone: 'primary', immediate: true },
  asked_waiting: { label: '已跟进，等结果', tone: 'primary', step: 'followup' },
  continue_waiting: { label: '继续等待', tone: 'secondary', step: 'followup' },
  reply_received: { label: '已有回复', tone: 'primary', step: 'reply' },
  accept: { label: '验收通过', tone: 'primary', immediate: true },
  reject: { label: '退回修改', tone: 'secondary', step: 'reject' },
  meeting_ready: { label: '准备好了', tone: 'primary', immediate: true },
  open_task: { label: '打开事项', tone: 'primary', immediate: true },
  defer: { label: '稍后提醒', tone: 'secondary', step: 'followup' },
  record_feedback: { label: '情况有变化', tone: 'secondary', step: 'feedback' },
  skip_without_followup: { label: '稍后处理', tone: 'quiet', step: 'skip' }
}

const ACTIONS_BY_KIND = {
  do: ['start', 'complete', 'defer'],
  follow_up: ['asked_waiting', 'result_received', 'skip_without_followup'],
  waiting_reply: ['reply_received', 'continue_waiting', 'record_feedback'],
  review: ['accept', 'reject', 'record_feedback'],
  risk: ['open_task', 'defer', 'record_feedback'],
  meeting: ['meeting_ready', 'open_task', 'defer']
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
  return ACTIONS_BY_KIND[reminderKind(reminder)].map((name, index) => ({
    name,
    ...ACTIONS[name],
    tone: index === 0 ? 'primary' : index === 1 ? 'secondary' : 'quiet'
  }))
}

const kindLabels = { do: '任务提醒', follow_up: '跟进提醒', waiting_reply: '等待回复', review: '验收提醒', risk: '风险提醒', meeting: '会前提醒' }
const genericCopy = new Set(['任务到点，需要您处理', '处理或确认该事项', '这件事的明确结果', '确认对方回复和下一步',
  '按任务时间提醒您处理该事项', '这件事当前需要推进，不能只停留在任务列表里'])
const key = (text) => String(text || '').trim().replace(/[。.!！]+$/u, '')

export function reminderCopy(reminder = {}) {
  const seen = new Set([...genericCopy, '', key(reminder.title), key(reminder.detail),
    ...(reminder.detailItems || []).map((item) => key(item.text))])
  const specific = (...values) => values.find((value) => !seen.has(key(value)))?.trim() || ''
  const goal = specific(reminder.nextAction, reminder.expectedResult)
  seen.add(key(goal))
  const kind = reminderKind(reminder)
  const reason = kind === 'do' && ['follow_up', 'waiting_reply'].includes(reminder.kind) ? '' : specific(reminder.reason, reminder.message)
  return { label: kindLabels[kind], goal, reason }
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

export function defaultFollowupOptions(reminder = {}) {
  const now = Date.now()
  const standard = [
    { label: '5 分钟后', remindAt: new Date(now + 5 * 60_000).toISOString() },
    { label: '10 分钟后', remindAt: new Date(now + 10 * 60_000).toISOString() },
    { label: '30 分钟后', remindAt: new Date(now + 30 * 60_000).toISOString() },
    { label: '1 小时后', remindAt: new Date(now + 60 * 60_000).toISOString() },
    { label: '2 小时后', remindAt: new Date(now + 2 * 60 * 60_000).toISOString() },
    { label: '6 小时后', remindAt: new Date(now + 6 * 60 * 60_000).toISOString() },
    { label: '1 天后', remindAt: new Date(now + 24 * 60 * 60_000).toISOString() },
    { label: '2 天后', remindAt: new Date(now + 2 * 24 * 60 * 60_000).toISOString() },
    { label: '1 周后', remindAt: new Date(now + 7 * 24 * 60 * 60_000).toISOString() }
  ]
  const suggested = (reminder.suggestedFollowups || []).filter((item) =>
    item?.remindAt && !standard.some((option) => option.label === item.label)
  )
  return [...standard, ...suggested]
}

export function toLocalDateTime(value) {
  if (!value) return ''
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return ''
  const shifted = new Date(date.getTime() - date.getTimezoneOffset() * 60_000)
  return shifted.toISOString().slice(0, 16)
}
