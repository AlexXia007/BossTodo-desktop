function shortTime(value) {
  const date = new Date(value)
  if (!value || !Number.isFinite(date.getTime())) return ''
  return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(date)
}

export function reminderReceipt(action, payload, result, task) {
  const fallback = { title: '已保存', detail: result.receipt || '' }
  if (['defer', 'snooze', 'asked_waiting', 'continue_waiting'].includes(action)) {
    const next = task?.reminders?.find(item => item.id === (result.nextReminderId || payload.reminderId))
    const at = shortTime(next?.remindAt || payload.followupAt)
    return { title: ['asked_waiting', 'continue_waiting'].includes(action) ? '已安排查看回复' : '已延后提醒',
      detail: at ? `${at} 再提醒你` : result.receipt }
  }
  if (action === 'start') return { title: '已开始处理', detail: '任务已改为进行中' }
  if (action === 'reschedule') {
    const at = shortTime(result.nextRemindAt || payload.schedule?.date)
    return { title: '已改期', detail: at ? `${at} 提醒你` : result.receipt }
  }
  if (action === 'meeting_ready') return { title: '已记下，准备就绪', detail: '会议和其他提醒会继续保留' }
  if (action === 'skip_without_followup') return { title: '本次提醒已结束', detail: '任务和其他提醒会继续保留' }
  if (action === 'record_feedback' || (action === 'reply_received' && !payload.resultFinal)) {
    return { title: action === 'reply_received' ? '回复已记下' : '新情况已记下', detail: '已标记为待秘书处理' }
  }
  if (action === 'reject') return { title: '已退回修改', detail: shortTime(payload.reworkDueAt) ? `${shortTime(payload.reworkDueAt)} 前交付` : result.receipt }
  if (action === 'accept') return { title: '验收已通过', detail: '' }
  if (['complete', 'result_received', 'reply_received'].includes(action)) {
    if (task?.status === 'pending_review') return { title: '已提交验收', detail: '等待验收后完成' }
    if (task?.status === 'done') return { title: action === 'reply_received' ? '回复已记录，任务已完成' : '任务已完成', detail: '' }
  }
  return fallback
}
