export const tableNames = {
  tasks: '事项', contacts: '联系人', lists: '清单', task_dependencies: '前置关系',
  task_participants: '协作关系', task_reminders: '提醒', task_events: '进展',
  task_plan_confirmations: '安排记录', contact_relation_tags: '关系标签'
}
export const fieldNames = {
  title: '标题', name: '名称', detail: '详情', detail_mode: '详情形式', detail_items: '详情清单',
  status: '状态', parent_task_id: '所属事项', list_id: '所属清单', sort_order: '排序',
  schedule_mode: '时间形式', repeat_rule: '重复规则', due_at: '事项时间', start_at: '开始时间', end_at: '结束时间',
  expected_result: '预期结果', owner_type: '谁负责', owner_contact_id: '负责人',
  is_required: '必须完成', acceptance_required: '需要验收', acceptance_status: '验收状态',
  needs_codex_attention: '待秘书处理', codex_attention_reason: '秘书处理原因', is_abandoned: '已放弃',
  is_pinned: '置顶', is_deleted: '在垃圾箱', completed_at: '完成时间', status_before_done: '完成前状态',
  nickname: '昵称', aliases: '别名', relation_type: '关系', relation_tags: '关系标签', organization: '公司',
  department: '部门', responsibilities: '职责', common_tasks: '常负责事项', phone: '电话', email: '邮箱',
  wechat: '微信', notes: '备注', remind_at: '提醒时间', rule: '提醒规则', kind: '提醒类型',
  message: '提醒内容', reason: '原因', next_action: '下一步', suggested_followups: '后续建议',
  resolved_at: '处理时间', resolved_action: '处理动作', resolution_note: '处理反馈',
  task_id: '事项', depends_on_task_id: '前置事项', contact_id: '协作人', role: '角色',
  event_type: '进展类型', content: '进展内容', data: '进展资料', root_task_id: '主事项', color: '清单颜色',
  created_at: '创建时间', updated_at: '修改时间'
}
const values = {
  todo: '待办中', doing: '进行中', paused: '已暂停', pending_review: '待验收', done: '已完成',
  boss: '我负责', contact: '指定人员', unassigned: '待安排', none: '未设置', date: '仅日期',
  point: '具体时间', range: '时间段', scheduled: '待提醒', resolved: '已处理',
  internal: '公司内部', external: '外部联系人', text: '文本', checklist: '清单',
  do: '自己处理', follow_up: '跟进', waiting_reply: '等回复', review: '验收',
  pending: '待处理', accepted: '已通过', rejected: '已退回', not_required: '不需验收',
  updated: '更新事项', created: '新建事项', recurrence_advanced: '本次完成并安排下次'
}
const sides = ['local', 'known', 'cloud', 'originalLocal', 'originalKnown']
export function fieldsFor(item) {
  const fields = [...new Set(sides.flatMap((side) => Object.keys(item[side]?.value || {})))]
    .filter((field) => fieldNames[field] && !['created_at', 'updated_at'].includes(field))
  const different = fields.filter((field) => new Set(sides.map((side) =>
    JSON.stringify(item[side]?.value?.[field] ?? null))).size > 1)
  return different.length ? different : fields
}
export function valueText(item, side, field) {
  const state = item[side]
  if (state?.state === 'deleted') return '已删除'
  if (state?.state !== 'present') return '没有这条记录'
  const value = state.value[field]
  if (value === null || value === undefined || value === '') return '未设置'
  const table = ['owner_contact_id', 'contact_id'].includes(field) ? 'contacts' : field === 'list_id' ? 'lists'
    : ['parent_task_id', 'task_id', 'root_task_id', 'depends_on_task_id'].includes(field) ? 'tasks' : null
  if (table) return item.labels?.[`${table}:${value}`] || '关联记录'
  if (typeof value === 'number') return field === 'sort_order' ? String(value) : value ? '是' : '否'
  if (field.endsWith('_at') && Number.isFinite(Date.parse(value))) {
    if (state.value.schedule_mode === 'date' && field === 'due_at') return new Date(value).toLocaleDateString('zh-CN')
    return new Date(value).toLocaleString('zh-CN', { hour12: false })
  }
  if (['detail_items', 'aliases', 'relation_tags', 'suggested_followups'].includes(field)) {
    try {
      return JSON.parse(value).map((entry) => typeof entry === 'string' ? entry
        : `${entry.completed ? '已完成 · ' : ''}${entry.text || entry.title || entry.message || '条目'}`).join('\n') || '未设置'
    } catch { return '资料格式待检查' }
  }
  if (['rule', 'repeat_rule', 'data'].includes(field)) {
    try {
      const parsed = JSON.parse(value)
      if (!parsed || !Object.keys(parsed).length) return '未设置'
      if (field === 'rule') {
        if (parsed.mode === 'relative') return `${parsed.anchor === 'end' ? '结束时' : '开始时'}${parsed.beforeMinutes ? `提前 ${parsed.beforeMinutes} 分钟` : '准时'}${parsed.continuous ? ' · 持续提醒' : ''}`
        if (parsed.mode === 'relative-date') return `${parsed.beforeDays ? `提前 ${parsed.beforeDays} 天` : '当天'} ${parsed.timeOfDay || ''}${parsed.continuous ? ' · 持续提醒' : ''}`
        if (parsed.mode === 'absolute') return `固定提醒：${new Date(parsed.remindAt).toLocaleString('zh-CN', { hour12: false })}`
      }
      if (field === 'repeat_rule') {
        const unit = { daily: '天', weekly: '周', monthly: '月', yearly: '年', workday: '工作日', holiday: '节假日' }[parsed.type]
        if (unit) return `每 ${parsed.interval || 1} ${unit}${parsed.weekdays?.length ? `（周${parsed.weekdays.map((day) => '日一二三四五六'[day]).join('、')}）` : ''}`
      }
      if (field === 'data' && state.value.event_type === 'updated' && Array.isArray(parsed.fields)) {
        return `更新了${[...new Set(parsed.fields.map((name) =>
          fieldNames[String(name).replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)] || '事项资料'))].join('、')}`
      }
      if (field === 'data' && Number.isSafeInteger(parsed.occurrenceSequence)) return `第 ${parsed.occurrenceSequence} 次完成；已安排 ${parsed.nextReminderIds?.length || 0} 条下一次提醒`
      return JSON.stringify(parsed, null, 2)
    } catch { return '资料格式待检查' }
  }
  const enumFields = ['status', 'owner_type', 'schedule_mode', 'relation_type', 'detail_mode',
    'kind', 'acceptance_status', 'status_before_done', 'event_type']
  return enumFields.includes(field) && Object.hasOwn(values, value) ? values[value] : String(value)
}
