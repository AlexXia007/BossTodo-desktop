const TYPE_META = {
  mine: { label: '我处理', timeLabel: '事项时间' },
  followup: { label: '我跟进', timeLabel: '提醒时间' },
  review: { label: '我确认', timeLabel: '提醒时间' },
  delegated: { label: '等结果', timeLabel: '事项时间' },
  risk: { label: '有风险', timeLabel: '风险时间' }
}

function tagged(rows = [], type) {
  return rows.map((task) => ({ ...task, workbenchType: type }))
}

function rowTime(task) {
  return new Date(task.nextReminderAt || task.dueAt || '9999-12-31').getTime()
}

function uniqueSorted(rows) {
  const byId = new Map()
  for (const task of rows) {
    if (!byId.has(task.id)) byId.set(task.id, task)
  }
  return [...byId.values()].sort((left, right) => rowTime(left) - rowTime(right)
    || left.title.localeCompare(right.title, 'zh-CN'))
}

export function groupWorkbench(workbench = {}) {
  const timeRisk = (workbench.risk || []).filter((task) => task.riskReason === '事项时间临近')
  const overdue = (workbench.risk || []).filter((task) => task.riskReason === '已超过事项时间')
  const otherRisk = (workbench.risk || []).filter((task) => !['事项时间临近', '已超过事项时间'].includes(task.riskReason))
  return {
    now: uniqueSorted([
      ...tagged(workbench.review, 'review'),
      ...tagged(workbench.followup, 'followup'),
      ...tagged(workbench.mine, 'mine')
    ]),
    waiting: uniqueSorted(tagged(workbench.delegated, 'delegated')),
    upcoming: uniqueSorted(tagged(timeRisk, 'upcoming')),
    overdue: uniqueSorted(tagged(overdue, 'overdue')),
    risk: uniqueSorted(tagged(otherRisk, 'risk'))
  }
}

export function workbenchTypeMeta(type) {
  if (type === 'upcoming') return { label: '临近', timeLabel: '事项时间' }
  if (type === 'overdue') return { label: '已超时', timeLabel: '事项时间' }
  return TYPE_META[type] || TYPE_META.mine
}
