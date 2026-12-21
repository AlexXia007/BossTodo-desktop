<script setup>
import { computed, onBeforeUnmount, onMounted, reactive, shallowRef } from 'vue'
import { ArrowRightLeft, RefreshCw, X } from 'lucide-vue-next'
import CloudStructureConflict from './CloudStructureConflict.vue'
import CloudReferenceConflict from './CloudReferenceConflict.vue'
import CloudTaskStateConflict from './CloudTaskStateConflict.vue'
import CloudOrderingConflict from './CloudOrderingConflict.vue'

const props = defineProps({
  preview: { type: Object, required: true },
  busy: Boolean,
  error: { type: String, default: '' }
})
const emit = defineEmits(['close', 'refresh', 'resolve'])
const choices = reactive({})
for (const item of props.preview.selectedChoices || []) choices[JSON.stringify([item.table, item.key])] = item.side
const removeRelations = shallowRef(props.preview.selectedRemoveRelations || [])
const referenceChoices = shallowRef(props.preview.selectedReferenceChoices || [])
const stateChoices = shallowRef(props.preview.selectedStateChoices || [])
const orderingChoices = shallowRef(props.preview.selectedOrderingChoices || [])
const dialog = shallowRef(null)
let previousFocus
onMounted(() => {
  previousFocus = document.activeElement
  dialog.value?.focus()
})
onBeforeUnmount(() => previousFocus?.isConnected && previousFocus.focus())
function trapFocus(event) {
  if (event.key !== 'Tab') return
  const controls = [...dialog.value.querySelectorAll('button:not(:disabled), input:not(:disabled)')]
  if (!controls.length) { event.preventDefault(); return }
  const first = controls[0]
  const last = controls.at(-1)
  if (event.shiftKey && (document.activeElement === first || document.activeElement === dialog.value)) {
    event.preventDefault(); last.focus()
  } else if (!event.shiftKey && (document.activeElement === last || document.activeElement === dialog.value)) {
    event.preventDefault(); first.focus()
  }
}
const conflicts = computed(() => props.preview.changes.filter((item) => item.conflicts.length))
const complete = computed(() => !props.error && conflicts.value.every((item) => choices[key(item)])
  && (!props.preview.structure || (props.preview.structure.code === 'MISSING_REFERENCES'
    ? props.preview.structure.groups.every((group) => referenceChoices.value.some((item) => key(item) === key(group)))
    : props.preview.structure.code === 'TASK_STATE_CONFLICT'
      ? props.preview.structure.groups.every((group) => stateChoices.value.some((item) => item.parentId === group.parentId))
      : props.preview.structure.code === 'ORDERING_CONFLICT'
        ? props.preview.structure.groups.every((group) => orderingChoices.value.some((item) => item.groupId === group.groupId))
        : removeRelations.value.length > 0)))
const tableNames = {
  tasks: '事项', contacts: '联系人', lists: '清单', task_dependencies: '前置关系',
  task_participants: '协作关系', task_reminders: '提醒', task_events: '进展',
  task_plan_confirmations: '安排记录', contact_relation_tags: '关系标签'
}
const fieldNames = {
  title: '标题', name: '名称', detail: '详情', detail_mode: '详情形式', detail_items: '详情清单',
  status: '状态', parent_task_id: '所属事项', list_id: '所属清单', sort_order: '排序',
  schedule_mode: '时间形式', repeat_rule: '重复', due_at: '事项时间', start_at: '开始', end_at: '结束',
  expected_result: '预期结果', owner_type: '谁负责', owner_contact_id: '负责人',
  is_required: '是否必做', acceptance_required: '需要验收', acceptance_status: '验收状态',
  needs_codex_attention: '待秘书处理', codex_attention_reason: '秘书处理原因', is_abandoned: '已放弃',
  is_pinned: '置顶', is_deleted: '已删除', completed_at: '完成时间', status_before_done: '完成前状态',
  nickname: '昵称', aliases: '别名', relation_type: '关系', relation_tags: '关系标签', organization: '公司',
  department: '部门', responsibilities: '职责', common_tasks: '常负责事项', phone: '电话', email: '邮箱',
  wechat: '微信', notes: '备注', remind_at: '提醒时间', rule: '提醒规则', kind: '提醒类型',
  message: '提醒内容', reason: '原因', next_action: '下一步', suggested_followups: '后续建议',
  resolved_at: '处理时间', resolved_action: '处理动作', resolution_note: '处理反馈',
  task_id: '事项', depends_on_task_id: '前置事项', contact_id: '协作人', role: '角色',
  event_type: '进展类型', content: '进展内容', data: '进展资料', root_task_id: '主事项', color: '清单颜色'
}
const values = {
  todo: '待办中', doing: '进行中', paused: '已暂停', pending_review: '待验收', done: '已完成',
  boss: '我负责', contact: '指定人员', unassigned: '待安排', none: '未设置', date: '仅日期',
  point: '具体时间', range: '时间段', scheduled: '待提醒', resolved: '已处理',
  internal: '公司内部', external: '外部联系人', text: '文本', checklist: '清单',
  do: '自己处理', follow_up: '跟进', waiting_reply: '等回复', review: '验收',
  pending: '待处理', accepted: '已通过', rejected: '已退回', not_required: '不需验收',
  updated: '更新事项', recurrence_advanced: '本次完成并安排下次'
}
function key(item) { return JSON.stringify([item.table, item.key]) }
function title(item) {
  const row = item.after || item.remote || item.before
  return (item.table === 'tasks' ? row?.title : row?.name)
    || props.preview.labels[`tasks:${row?.task_id || row?.root_task_id}`] || tableNames[item.table]
}
function fields(item) {
  return item.conflicts.includes('__record__')
    ? Object.keys(item.after || item.remote || item.before).filter((field) => fieldNames[field])
    : item.conflicts
}
function text(row, field) {
  if (!row) return '记录已删除'
  const value = row[field]
  if (value === null || value === '') return '未设置'
  const reference = ['owner_contact_id', 'contact_id'].includes(field) ? 'contacts'
    : field === 'list_id' ? 'lists' : field.endsWith('_task_id') || field === 'task_id' ? 'tasks' : null
  if (reference) return props.preview.labels[`${reference}:${value}`] || '关联记录'
  if (typeof value === 'number' && field !== 'sort_order') return value ? '是' : '否'
  if (field.endsWith('_at') && !Number.isNaN(Date.parse(value))) {
    return row.schedule_mode === 'date' && field === 'due_at'
      ? new Date(value).toLocaleDateString('zh-CN')
      : new Date(value).toLocaleString('zh-CN', { hour12: false })
  }
  if (['detail_items', 'aliases', 'relation_tags', 'suggested_followups'].includes(field)) {
    try {
      return JSON.parse(value).map((entry) => typeof entry === 'string' ? entry : entry.text || entry.title || entry.message || '条目').join('\n') || '未设置'
    } catch { return '资料格式待检查' }
  }
  if (['data', 'repeat_rule', 'rule'].includes(field)) {
    try {
      const parsed = JSON.parse(value)
      if (!Object.keys(parsed).length) return '未设置'
      if (field === 'data' && row.event_type === 'recurrence_advanced' && Number.isSafeInteger(parsed.occurrenceSequence)) {
        return `第 ${parsed.occurrenceSequence} 次完成；已安排 ${parsed.nextReminderIds?.length || 0} 条下一次提醒`
      }
      if (field === 'data' && row.event_type === 'updated' && Array.isArray(parsed.fields)) {
        const labels = parsed.fields.map((name) => fieldNames[String(name).replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`)] || '事项资料')
        return `更新了${[...new Set(labels)].join('、')}`
      }
      if (field === 'rule') {
        if (parsed.mode === 'relative') return `${parsed.anchor === 'end' ? '结束时' : '开始时'}${parsed.beforeMinutes ? `提前 ${parsed.beforeMinutes} 分钟` : '准时'}${parsed.continuous ? ' · 持续提醒' : ''}`
        if (parsed.mode === 'relative-date') return `${parsed.beforeDays ? `提前 ${parsed.beforeDays} 天` : '当天'} ${parsed.timeOfDay || ''}${parsed.continuous ? ' · 持续提醒' : ''}`
        if (parsed.mode === 'absolute') return `固定提醒：${new Date(parsed.remindAt).toLocaleString('zh-CN', { hour12: false })}`
      }
      if (field === 'repeat_rule') {
        const type = { daily: '天', weekly: '周', monthly: '月', yearly: '年', workday: '工作日', holiday: '节假日' }[parsed.type]
        if (type) return `每 ${parsed.interval || 1} ${type}${parsed.weekdays?.length ? `（周${parsed.weekdays.map((day) => '日一二三四五六'[day]).join('、')}）` : ''}`
      }
    } catch { return '资料格式待检查' }
  }
  return values[value] || String(value)
}
function submit() {
  if (!complete.value || props.busy) return
  emit('resolve', {
    choices: conflicts.value.map((item) => ({ table: item.table, key: item.key, side: choices[key(item)] })),
    removeRelations: removeRelations.value,
    referenceChoices: referenceChoices.value,
    stateChoices: stateChoices.value,
    orderingChoices: orderingChoices.value
  })
}
</script>

<template>
  <Teleport to="body">
    <div class="conflict-backdrop" @keydown.esc="!busy && emit('close')">
      <section ref="dialog" class="conflict-dialog" role="dialog" tabindex="-1" aria-modal="true" aria-labelledby="conflict-title" @keydown="trapFocus">
        <header>
          <div><ArrowRightLeft :size="20" /><h2 id="conflict-title">核对同步差异</h2></div>
          <button class="icon" title="关闭差异" :disabled="busy" @click="emit('close')"><X :size="19" /></button>
        </header>
        <div class="conflict-body">
          <p v-if="conflicts.length" class="summary">{{ conflicts.length }} 项{{ preview.selectedChoices ? '内容选择已保留' : '需要选择' }} · 同批其他修改一并保留</p>
          <p v-if="preview.selectedChoices?.length || preview.selectedReferenceChoices?.length || preview.selectedRemoveRelations?.length" class="later">{{ preview.selectedRemoveRelations?.length ? '关系调整选择已保留' : preview.selectedReferenceChoices?.length ? '关联处理选择已保留' : '内容选择已保留' }}。合并后还有差异，确认前请继续核对。</p>
          <p v-if="preview.selectedOrderingChoices?.length" class="later">任务顺序选择已保留。还有关联差异需要核对，整组事项尚未写入。</p>
          <p v-if="preview.selectedStateChoices?.length" class="later">事项状态选择已保留。还有关联差异需要核对，整组事项尚未写入。</p>
          <p v-if="preview.laterChanges" class="later">此后还有 {{ preview.laterChanges }} 次本机修改，仍会保留在同步队列中。</p>
          <CloudReferenceConflict v-if="preview.structure?.code === 'MISSING_REFERENCES'" v-model="referenceChoices" :issue="preview.structure" :busy="busy" />
          <CloudTaskStateConflict v-else-if="preview.structure?.code === 'TASK_STATE_CONFLICT'" v-model="stateChoices" :issue="preview.structure" :busy="busy" />
          <CloudOrderingConflict v-else-if="preview.structure?.code === 'ORDERING_CONFLICT'" v-model="orderingChoices" :issue="preview.structure" :busy="busy" />
          <CloudStructureConflict v-else-if="preview.structure" v-model="removeRelations" :issue="preview.structure" :busy="busy" />
          <article v-for="item in conflicts" :key="key(item)" class="conflict-item">
            <h3>{{ title(item) }}<span>{{ tableNames[item.table] }}</span></h3>
            <div class="compare-head"><span>差异</span><strong>本机这次修改</strong><strong>云端当前内容</strong></div>
            <div v-for="field in fields(item)" :key="field" class="compare-row">
              <span>{{ fieldNames[field] || '资料内容' }}</span>
              <div>{{ text(item.after, field) }}</div><div>{{ text(item.remote, field) }}</div>
            </div>
            <fieldset>
              <legend>{{ preview.selectedChoices ? '已选择的内容' : '这项差异保留哪一份？' }}</legend>
              <label><input v-model="choices[key(item)]" type="radio" :name="key(item)" value="local" :disabled="busy || Boolean(preview.selectedChoices)" />保留本机</label>
              <label><input v-model="choices[key(item)]" type="radio" :name="key(item)" value="remote" :disabled="busy || Boolean(preview.selectedChoices)" />保留云端</label>
            </fieldset>
          </article>
          <p v-if="!conflicts.length && !preview.structure" class="summary">云端更新后已无字段冲突，可以确认合并这批修改。</p>
          <p v-if="error" class="error" role="alert">{{ error }}</p>
        </div>
        <footer>
          <button class="secondary refresh" :disabled="busy" @click="emit('refresh')"><RefreshCw :size="15" />{{ preview.selectedChoices ? '重新选择内容' : '刷新差异' }}</button>
          <button class="secondary" :disabled="busy" @click="emit('close')">暂不处理</button>
          <button class="primary" :disabled="busy || !complete" @click="submit">确认并同步</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style scoped>
.conflict-backdrop { position: fixed; inset: 0; z-index: 310; background: rgba(30,39,54,.3); display: grid; place-items: center; padding: 20px; }
.conflict-dialog { width: min(740px,100%); max-height: calc(100vh - 40px); display: flex; flex-direction: column; background: #fff; border-radius: 8px; box-shadow: 0 12px 40px #14203030; color: #303640; font: 14px "Microsoft YaHei UI",sans-serif; letter-spacing: 0; }
header { padding: 20px 22px; border-bottom: 1px solid #e5e9ee; display: flex; align-items: center; justify-content: space-between; }
header > div { display: flex; gap: 10px; align-items: center; }
header svg { color: #376fe8; }
h2 { margin: 0; font-size: 19px; }
.conflict-body { padding: 0 22px 18px; overflow-y: auto; min-height: 0; }
.summary { color: #6a7484; font-size: 13px; margin: 18px 0; }
.later { padding: 10px 12px; background: #f1f6fb; color: #48637f; line-height: 1.65; font-size: 13px; }
.conflict-item { padding: 0 0 18px; border-bottom: 1px solid #e5e9ee; }
h3 { display: flex; flex-wrap: wrap; align-items: baseline; gap: 10px; margin: 20px 0 16px; font-size: 15px; overflow-wrap: anywhere; }
h3 span { font-size: 12px; color: #758092; font-weight: 400; }
.compare-head,.compare-row { display: grid; grid-template-columns: 90px minmax(0,1fr) minmax(0,1fr); gap: 14px; padding: 10px 0; font-size: 13px; line-height: 1.6; }
.compare-head { color: #556578; border-bottom: 1px solid #e5e9ee; }
.compare-head strong { font-weight: 600; }
.compare-row > span { color: #748092; }
.compare-row > div { white-space: pre-wrap; overflow-wrap: anywhere; }
fieldset { display: flex; gap: 22px; flex-wrap: wrap; border: 0; margin: 16px 0 0; padding: 0; }
legend { font-size: 12px; color: #748092; margin-bottom: 10px; }
label { display: inline-flex; align-items: center; gap: 7px; cursor: pointer; }
input { accent-color: #376fe8; margin: 0; }
footer { display: flex; flex-wrap: wrap; justify-content: flex-end; gap: 8px; padding: 16px 22px; border-top: 1px solid #e5e9ee; }
button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 34px; font: inherit; font-size: 13px; cursor: pointer; border-radius: 5px; padding: 7px 11px; }
.primary { color: #fff; background: #376fe8; border: 1px solid #376fe8; }
.secondary { background: #fff; color: #536075; border: 1px solid #d6dde6; }
.refresh { margin-right: auto; }
.icon { width: 30px; padding: 0; border: 0; background: transparent; }
button:disabled { opacity: .5; cursor: not-allowed; }
button:focus-visible,input:focus-visible { outline: 2px solid #7a9eea; outline-offset: 2px; }
.error { color: #a53e36; background: #fff0ed; padding: 12px; line-height: 1.6; overflow-wrap: anywhere; }
@media (max-width: 600px) { .compare-head,.compare-row { grid-template-columns: 62px minmax(0,1fr) minmax(0,1fr); gap: 9px; } header,footer { padding: 14px; } .conflict-body { padding: 0 14px 14px; } }
</style>
