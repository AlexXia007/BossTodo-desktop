export function reminderErrorMessage(exception, reminder = {}) {
  const blockers = reminder.blockingTasks || []
  if (reminder.isLocked || blockers.length) {
    const titles = blockers.map((item) => item.title).filter(Boolean).join('、')
    return titles ? `请先完成前置事项：${titles}` : '前置事项尚未完成，当前事项暂时不能推进。'
  }

  const raw = String(exception?.message || exception || '').trim()
  if (/提醒.*(处理|完成)|already.*(resolved|handled)/i.test(raw)) return '这条提醒已经处理过了。'
  if (/not found|不存在/i.test(raw)) return '没有找到这条提醒，请刷新后再试。'
  if (/database|sqlite|constraint|foreign key|transaction/i.test(raw)) return '数据保存失败，请稍后重试。'
  if (/network|fetch|timeout|timed out|ECONN/i.test(raw)) return '连接暂时不可用，请稍后重试。'
  const chineseParts = raw.match(/[\u3400-\u9fff][\u3400-\u9fff\s，。；：、“”‘’（）《》！？0-9]+/g) || []
  const businessMessage = chineseParts.map((part) => part.trim()).sort((left, right) => right.length - left.length)[0]
  if (businessMessage?.length >= 4) return businessMessage
  return '操作没有完成，请稍后重试。'
}
