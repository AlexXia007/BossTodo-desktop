<template>
  <section class="project-plan" aria-label="甘特图">
    <header class="plan-toolbar">
      <div class="plan-controls">
        <button class="plan-tool-button" type="button" title="展开全部项目层级" aria-label="展开全部项目层级" @click="expandAll"><ChevronsDown :size="16" /></button>
        <button class="plan-tool-button" type="button" title="收起所有项目，只保留一级项目" aria-label="收起到一级项目" @click="collapseToRoots"><ChevronsUp :size="16" /></button>
        <label v-if="!forceCompletedVisible" class="completed-toggle" title="只显示当前时间轴范围内已完成的事项；更早的已完成事项仍然隐藏">
          <input v-model="showCompleted" type="checkbox" aria-label="显示当前时间轴范围内已完成的事项" />
          <span class="toggle-track"><span /></span>
          <span>显示已完成</span>
        </label>
        <div class="scale-switch" role="group" aria-label="时间线缩放">
          <button v-for="item in scales" :key="item.id" type="button" :class="{ active: scale === item.id }" :title="item.title" :aria-label="item.title" :aria-pressed="scale === item.id" @click="scale = item.id">{{ item.label }}</button>
        </div>
      </div>
    </header>

    <template v-if="projectRoots.length">
      <div class="plan-summary">
        <div class="summary-item"><CheckCircle2 :size="16" /><strong>{{ progress.done }}/{{ progress.total }}</strong><span>已完成</span></div>
        <div class="summary-item"><Send :size="16" /><strong>{{ progress.delegated }}</strong><span>已委派</span></div>
        <div class="summary-item"><Clock3 :size="16" /><strong>{{ progress.waiting }}</strong><span>等待结果</span></div>
        <div class="summary-item emphasis"><UserRound :size="16" /><strong>{{ progress.needsBoss }}</strong><span>需要您处理</span></div>
        <div class="next-action"><span>下一步</span><strong>{{ progress.nextAction }}</strong></div>
      </div>

      <div class="timeline-shell" :class="`scale-${scale}`" :style="{ '--day-count': days.length }">
        <div class="timeline-head">
          <div class="node-head">任务节点</div>
          <div class="timeline-track timeline-head-track">
            <div v-for="day in days" :key="day.key" class="day-label" :class="{ today: day.today }">
              <strong>{{ day.label }}</strong><small>{{ day.weekday }}</small>
            </div>
          </div>
        </div>

        <div class="timeline-body">
          <div v-for="row in visibleRows" :key="row.id" class="timeline-row" :data-task-id="row.id" :data-level="row.level" :class="{ root: row.level === 0, selected: row.id === store.selectedTaskId }" @click="selectTask(row.id)" @contextmenu.prevent.stop="openTaskMenu(row, $event)">
            <div class="node-cell" :style="{ paddingLeft: `${12 + row.level * 19}px` }">
              <button v-if="row.hasChildren" class="expand-button" type="button" :aria-label="expandTitle(row)" :title="expandTitle(row)" :aria-expanded="expanded.has(row.id)" @click.stop="toggleExpanded(row.id)">
                <ChevronDown v-if="expanded.has(row.id)" :size="14" />
                <ChevronRight v-else :size="14" />
              </button>
              <span v-else class="expand-spacer" />
              <span class="status-icon" :class="`status-${row.status}`" :title="statusTitle(row)">
                <Check v-if="row.status === 'done'" :size="11" />
                <AlertTriangle v-else-if="isRisk(row)" :size="11" />
                <CircleDot v-else :size="10" />
              </span>
              <button class="node-main" type="button" @click.stop="selectTask(row.id)">
                <strong>{{ row.title }}</strong>
                <span class="node-meta">
                  <span class="node-status" :data-status="row.status">{{ statusLabel(row) }}</span>
                  <span class="owner-chip" :class="{ delegated: row.ownerType === 'contact' }">
                    <UserRound :size="11" />{{ ownerLabel(row) }}
                  </span>
                  <span v-if="participantLabels(row).length" class="meta-chip contact-chip" :title="`对接：${participantLabels(row).join('、')}`"><UsersRound :size="11" />{{ participantLabels(row).slice(0, 2).join('、') }}</span>
                  <span v-if="row.reminders?.length" class="meta-chip"><Bell :size="11" />{{ row.reminders.length }}</span>
                </span>
              </button>
              <div v-if="dependencyLabels(row).length" class="dependency-chips">
                 <button v-for="dependency in dependencyLabels(row).slice(0, 2)" :key="dependency.id" class="dependency-chip" type="button" :title="`打开前置事项：${dependency.title}`" @click.stop="selectTask(dependency.id)"><Link2 :size="11" />{{ dependency.title }}</button>
                <span v-if="dependencyLabels(row).length > 2" class="dependency-more">+{{ dependencyLabels(row).length - 2 }}</span>
              </div>
            </div>
            <div class="timeline-track">
              <div v-for="day in days" :key="day.key" class="day-column" :class="{ today: day.today }" :title="day.title" />
              <PlanTaskMark :task="row" :span="spanFor(row)" :origin="timelineRange.start" :day-count="days.length" :status-label="statusLabel(row)" :root="row.level === 0" :risk="isRisk(row)" @select="selectTask" />
              <span v-for="reminder in visibleReminders(row)" :key="reminder.id" class="reminder-marker" :style="reminderStyle(reminder)" role="img" :aria-label="reminderTitle(reminder, row)" :title="reminderTitle(reminder, row)"><Bell :size="12" /></span>
            </div>
          </div>
        </div>
      </div>

      <section v-if="unplannedRows.length" class="unplanned-section">
        <header><Clock3 :size="15" /><strong>待安排时间</strong><span>这些事项仍属于项目，但还没有具体日期</span></header>
        <button v-for="row in unplannedRows" :key="row.id" type="button" @click="selectTask(row.id)" @contextmenu.prevent.stop="openTaskMenu(row, $event)">
          <span class="unplanned-dot" :class="`status-${row.status}`" />
          <strong>{{ row.title }}</strong>
          <span>{{ ownerLabel(row) }}</span>
          <ChevronRight :size="14" />
        </button>
      </section>
    </template>

    <div v-else class="plan-empty">
      <GitBranch :size="30" />
      <strong>还没有可展示的项目</strong>
      <span>给主任务添加子任务或安排时间后，这里会并行展示项目进度。</span>
    </div>
  </section>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import {
  AlertTriangle, Bell, Check, CheckCircle2, ChevronDown, ChevronRight, ChevronsDown, ChevronsUp,
  CircleDot, Clock3, GitBranch, Link2, Send, UserRound, UsersRound
} from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import { isTaskOverdue } from '@/utils/schedule-time'
import { dayOffset, scheduledPlanSpan } from '@/utils/plan-timeline'
import PlanTaskMark from './PlanTaskMark.vue'

const props = defineProps({
  tasks: {
    type: Array,
    default: null
  },
  forceCompletedVisible: { type: Boolean, default: false }
})
const emit = defineEmits(['select'])
const store = useBossStore()
function openTaskMenu(task, event) {
  if (task.filterContext) return
  store.openTaskMenu({ taskId: task.id, x: event.clientX, y: event.clientY })
}
const expanded = ref(new Set())
const showCompleted = ref(false)
const scale = ref('week')
const scales = [
  { id: 'day', label: '日', title: '按天查看' },
  { id: 'week', label: '周', title: '按周查看' },
  { id: 'month', label: '月', title: '按月查看' }
]

const sourceTasks = computed(() => props.tasks || store.tasks)
const byId = computed(() => new Map(store.tasks.map((task) => [task.id, task])))
const activeTasks = computed(() => (Array.isArray(sourceTasks.value) ? sourceTasks.value : []).filter((task) => !task.isDeleted && !task.isAbandoned))
const childrenByParent = computed(() => {
  const map = new Map()
  activeTasks.value.forEach((task) => {
    if (!task.parentTaskId) return
    if (!map.has(task.parentTaskId)) map.set(task.parentTaskId, [])
    map.get(task.parentTaskId).push(task)
  })
  map.forEach((items) => items.sort((a, b) => Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned)) || Number(a.sortOrder || 0) - Number(b.sortOrder || 0)))
  return map
})

function validDate(value) {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function ownScheduledDates(task) {
  return [task.startAt, task.endAt, task.dueAt].map(validDate).filter(Boolean)
}

function ownActiveDates(task) {
  return [
    ...ownScheduledDates(task),
    ...(Array.isArray(task.reminders) ? task.reminders : [])
      .filter((reminder) => reminder.status === 'scheduled' || reminder.status === 'fired')
      .map((reminder) => validDate(reminder.remindAt))
      .filter(Boolean)
  ]
}

const taskSpans = computed(() => {
  const result = new Map()
  const visiting = new Set()
  const visit = (task) => {
    if (!task || result.has(task.id)) return result.get(task.id) || null
    if (visiting.has(task.id)) return null
    visiting.add(task.id)
    const ownSpan = scheduledPlanSpan(task)
    const dates = ownSpan ? [ownSpan.start, ownSpan.end] : []
    let hasScheduledChildren = false
    for (const child of childrenByParent.value.get(task.id) || []) {
      const span = visit(child)
      if (span) {
        hasScheduledChildren = true
        dates.push(span.start, span.end)
      }
    }
    visiting.delete(task.id)
    if (!dates.length) {
      result.set(task.id, null)
      return null
    }
    const times = dates.map((date) => date.getTime())
    const span = {
      start: new Date(Math.min(...times)), end: new Date(Math.max(...times)),
      kind: hasScheduledChildren ? 'summary' : ownSpan.kind
    }
    result.set(task.id, span)
    return span
  }
  for (const task of activeTasks.value) visit(task)
  return result
})

const candidateRoots = computed(() => activeTasks.value
  .filter((task) => !task.parentTaskId && (
    childrenByParent.value.get(task.id)?.length
    || task.startAt
    || task.endAt
    || task.dueAt
    || task.completedAt
    || (Array.isArray(task.reminders) && task.reminders.some((reminder) => reminder.status === 'scheduled' || reminder.status === 'fired'))
    || task.id === store.selectedTaskId
  ))
  .sort((a, b) => Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned)) || a.sortOrder - b.sortOrder))

const timelineRange = computed(() => {
  const dates = activeTasks.value
    .filter((task) => task.status !== 'done')
    .flatMap(ownActiveDates)
  const base = startOfDay(new Date())
  const horizon = addDays(base, 6)
  const min = dates.length ? new Date(Math.min(base.getTime(), ...dates.map((date) => date.getTime()))) : base
  const max = dates.length ? new Date(Math.max(horizon.getTime(), ...dates.map((date) => date.getTime()))) : horizon
  return { start: addDays(startOfDay(min), -2), end: addDays(startOfDay(max), 2) }
})

function completedDate(task) {
  return validDate(task.completedAt) || taskSpans.value.get(task.id)?.end || validDate(task.endAt) || validDate(task.dueAt) || validDate(task.startAt)
}

function overlapsTimeline(date) {
  return date && date >= timelineRange.value.start && date <= addDays(timelineRange.value.end, 1)
}

function shouldShowTask(task) {
  if (task.id === store.selectedTaskId || task.status !== 'done') return true
  if (props.forceCompletedVisible) return true
  return showCompleted.value && overlapsTimeline(completedDate(task))
}

function hasVisibleTree(task, visiting = new Set()) {
  if (!task || visiting.has(task.id)) return false
  if (shouldShowTask(task)) return true
  const nextVisiting = new Set(visiting)
  nextVisiting.add(task.id)
  return (childrenByParent.value.get(task.id) || []).some((child) => hasVisibleTree(child, nextVisiting))
}

const projectRoots = computed(() => candidateRoots.value.filter((task) => hasVisibleTree(task)))

function rootFor(taskId) {
  let current = byId.value.get(taskId)
  const visited = new Set()
  while (current?.parentTaskId && !visited.has(current.id)) {
    visited.add(current.id)
    current = byId.value.get(current.parentTaskId)
  }
  return current?.id || ''
}

watch(() => [store.selectedTaskId, projectRoots.value.map((task) => task.id).join('|')], () => {
  const selectedRoot = store.selectedTaskId ? rootFor(store.selectedTaskId) : ''
  if (!selectedRoot || !projectRoots.value.some((task) => task.id === selectedRoot)) return
  const next = new Set(expanded.value)
  let current = byId.value.get(store.selectedTaskId)
  while (current?.parentTaskId) {
    next.add(current.parentTaskId)
    current = byId.value.get(current.parentTaskId)
  }
  expanded.value = next
}, { immediate: true })

function flattenRows() {
  const rows = []
  const walk = (parentId, level, rootId, visiting = new Set()) => {
    if (!expanded.value.has(parentId)) return
    if (visiting.has(parentId)) return
    const nextVisiting = new Set(visiting)
    nextVisiting.add(parentId)
    for (const task of childrenByParent.value.get(parentId) || []) {
      if (!hasVisibleTree(task)) continue
      rows.push({ ...task, level, rootId, hasChildren: Boolean(childrenByParent.value.get(task.id)?.length) })
      walk(task.id, level + 1, rootId, nextVisiting)
    }
  }
  for (const root of projectRoots.value) {
    rows.push({ ...root, level: 0, rootId: root.id, hasChildren: Boolean(childrenByParent.value.get(root.id)?.length) })
    walk(root.id, 1, root.id)
  }
  return rows
}

const visibleRows = computed(flattenRows)
const allProjectRows = computed(() => {
  const rows = []
  const walk = (task, level, rootId, visiting = new Set()) => {
    if (!hasVisibleTree(task)) return
    if (visiting.has(task.id)) return
    const nextVisiting = new Set(visiting)
    nextVisiting.add(task.id)
    rows.push({ ...task, level, rootId, hasChildren: Boolean(childrenByParent.value.get(task.id)?.length) })
    for (const child of childrenByParent.value.get(task.id) || []) walk(child, level + 1, rootId, nextVisiting)
  }
  for (const root of projectRoots.value) walk(root, 0, root.id)
  return rows
})
const unplannedRows = computed(() => visibleRows.value.filter((row) => row.level > 0 && row.status !== 'done' && !taskSpans.value.get(row.id)))

function startOfDay(value) {
  const date = new Date(value)
  date.setHours(0, 0, 0, 0)
  return date
}
function addDays(value, days) {
  const date = new Date(value)
  date.setDate(date.getDate() + days)
  return date
}
const days = computed(() => {
  const result = []
  const current = new Date(timelineRange.value.start)
  while (current <= timelineRange.value.end && result.length < 120) {
    const date = new Date(current)
    result.push({
      key: date.toISOString().slice(0, 10),
      date,
      today: date.toDateString() === new Date().toDateString(),
      label: `${date.getMonth() + 1}/${date.getDate()}`,
        weekday: ['日', '一', '二', '三', '四', '五', '六'][date.getDay()],
        title: `时间轴：${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 星期${['日', '一', '二', '三', '四', '五', '六'][date.getDay()]}`
    })
    current.setDate(current.getDate() + 1)
  }
  return result
})
const progress = computed(() => {
  const items = allProjectRows.value.filter((task) => task.level > 0)
  const done = items.filter((task) => task.status === 'done').length
  const delegated = items.filter((task) => task.ownerType === 'contact').length
  const waiting = items.filter((task) => task.ownerType === 'contact' && task.status !== 'done').length
  const needsBoss = items.filter((task) => task.status === 'pending_review' || (task.ownerType !== 'contact' && task.status !== 'done')).length
  const next = items.find((task) => task.status === 'pending_review') || items.find((task) => task.ownerType === 'contact' && task.status !== 'done') || items.find((task) => task.status !== 'done')
  return { total: items.length, done, delegated, waiting, needsBoss, nextAction: next ? nextAction(next) : '项目已完成' }
})

function toggleExpanded(id) {
  const next = new Set(expanded.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  expanded.value = next
}
function expandAll() {
  expanded.value = new Set(allProjectRows.value.filter((task) => task.hasChildren).map((task) => task.id))
}
function collapseToRoots() {
  expanded.value = new Set()
}
function selectTask(id) {
  emit('select', id)
}
function expandTitle(task) {
  return expanded.value.has(task.id) ? `收起“${task.title}”的子任务` : `展开“${task.title}”的子任务`
}
function ownerLabel(task) {
  if (task.ownerType === 'contact') return store.contacts.find((contact) => contact.id === task.ownerContactId)?.name || task.ownerName || '已委派'
  if (task.ownerType === 'unassigned') return '待安排'
  return '我负责'
}
function participantLabels(task) {
  return (Array.isArray(task.participants) ? task.participants : [])
    .filter((item) => item?.role === 'collaborator' || !item?.role)
    .map((item) => store.contacts.find((contact) => contact.id === item.contactId)?.name || item.name)
    .filter(Boolean)
}
function statusLabel(task) {
  return ({ todo: '待办中', doing: '进行中', paused: '已暂停', pending_review: '待验收', done: '已完成' }[task.status] || '未开始')
}
function statusTitle(task) {
  const risk = isRisk(task) ? '；已超过计划时间' : ''
  return `${task.title}：${statusLabel(task)}${risk}`
}
function isRisk(task) {
  return isTaskOverdue(task)
}
function nextAction(task) {
  if (task.status === 'done') return '已完成'
  if (task.status === 'pending_review') return '等您验收'
  if (task.ownerType === 'contact') return `跟进${ownerLabel(task)}`
  return '您来处理'
}
function dependencyLabels(task) {
  return (Array.isArray(task.dependencyIds) ? task.dependencyIds : []).map((id) => byId.value.get(id)).filter(Boolean)
}
function spanFor(task) {
  const span = taskSpans.value.get(task.id)
  if (span) return span
  const completed = task.status === 'done' ? completedDate(task) : null
  return completed ? { start: completed, end: completed, kind: 'point' } : null
}
function percent(value) {
  return Math.max(0, Math.min(100, dayOffset(value, timelineRange.value.start) / days.value.length * 100))
}
function reminderStyle(reminder) {
  return { left: `${percent(reminder.remindAt)}%` }
}
function reminderTitle(reminder, task) {
  return `提醒时间：${formatDateTime(reminder.remindAt)}；事项：${reminder.message || task.title}`
}
function visibleReminders(task) {
  return (Array.isArray(task.reminders) ? task.reminders : []).filter((reminder) => reminder.status === 'scheduled' || reminder.status === 'fired').slice(0, 3)
}
function formatDateTime(value) {
  if (!value) return '未安排'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '未安排'
  return `${date.getMonth() + 1}月${date.getDate()}日 ${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
}
</script>

<style scoped>
.project-plan { height: 100%; min-width: 0; display: flex; flex-direction: column; background: #fff; color: #303845; overflow: hidden; }
.plan-toolbar { min-height: 48px; padding: 7px 18px; border-bottom: 1px solid #e4e8ed; display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 8px; }
.plan-controls { display: flex; align-items: center; gap: 8px; flex-shrink: 0; }
.plan-tool-button { width: 32px; height: 32px; border: 1px solid #dce2e9; border-radius: 5px; display: grid; place-items: center; background: #fff; color: #687586; cursor: pointer; }
.plan-tool-button:hover { border-color: #aac0e9; background: #f3f7ff; color: #376fe8; }
.completed-toggle { display: inline-flex; align-items: center; gap: 6px; color: #727d8c; font-size: 10px; white-space: nowrap; cursor: pointer; }
.completed-toggle input { position: absolute; opacity: 0; pointer-events: none; }
.completed-toggle .toggle-track { width: 28px; height: 16px; padding: 2px; border-radius: 999px; background: #c9d0d9; transition: background .15s ease; }
.completed-toggle .toggle-track span { display: block; width: 12px; height: 12px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(33,45,62,.2); transition: transform .15s ease; }
.completed-toggle input:checked + .toggle-track { background: #376fe8; }
.completed-toggle input:checked + .toggle-track span { transform: translateX(12px); }
.completed-toggle:focus-within .toggle-track { outline: 2px solid #a9c0f2; outline-offset: 2px; }
.scale-switch { display: inline-flex; padding: 2px; border: 1px solid #dce2e9; border-radius: 6px; background: #f5f7f9; }
.scale-switch button { width: 29px; height: 27px; border: 0; border-radius: 4px; background: transparent; color: #7b8490; font-size: 11px; }
.scale-switch button.active { background: #fff; color: #2d64d1; box-shadow: 0 1px 3px rgba(38,54,77,.13); font-weight: 650; }
.plan-summary { min-height: 60px; padding: 10px 24px; border-bottom: 1px solid #edf0f3; display: flex; flex-wrap: wrap; align-items: center; gap: 8px 18px; background: #fbfcfd; }
.summary-item { display: flex; align-items: center; gap: 5px; color: #818b98; font-size: 11px; white-space: nowrap; }
.summary-item svg { color: #7e8da1; }
.summary-item strong { color: #303b49; font-size: 15px; font-variant-numeric: tabular-nums; }
.summary-item.emphasis svg, .summary-item.emphasis strong { color: #376fe8; }
.next-action { min-width: 120px; max-width: 260px; flex: 1 1 140px; margin-left: auto; padding-left: 18px; border-left: 1px solid #e1e6ec; display: grid; gap: 2px; }
.next-action span { color: #9099a4; font-size: 10px; }
.next-action strong { max-width: 260px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #3e4b5c; font-size: 12px; font-weight: 600; }
.timeline-shell { flex: 1; min-height: 0; overflow: auto; --day-width: 82px; }
.timeline-shell.scale-day { --day-width: 104px; }
.timeline-shell.scale-week { --day-width: 70px; }
.timeline-shell.scale-month { --day-width: 34px; }
.timeline-head, .timeline-row { display: grid; grid-template-columns: 330px minmax(calc(var(--day-count) * var(--day-width)), 1fr); min-width: calc(330px + var(--day-count) * var(--day-width)); }
.timeline-head { position: sticky; top: 0; z-index: 2; min-height: 52px; border-bottom: 1px solid #dfe5eb; background: #f8fafc; }
.node-head { position: sticky; left: 0; z-index: 3; padding: 18px 18px 10px 24px; background: #f8fafc; color: #747e8b; font-size: 11px; font-weight: 650; }
.timeline-track { position: relative; display: grid; grid-template-columns: repeat(var(--day-count), minmax(0, 1fr)); min-height: 52px; }
.timeline-head-track { overflow: hidden; }
.day-label { min-width: 0; padding: 10px 7px 8px; border-left: 1px solid #e7ebef; display: grid; gap: 2px; align-content: center; color: #7e8793; font-size: 10px; }
.day-label strong { color: #5a6574; font-size: 11px; font-weight: 600; }
.day-label.today { background: #edf4ff; }
.day-label.today strong { color: #2f66d6; }
.scale-month .day-label { padding-inline: 3px; }
.scale-month .day-label strong { font-size: 10px; font-variant-numeric: tabular-nums; }
.timeline-body { background: #fff; }
.timeline-row { min-height: 62px; border-bottom: 1px solid #eef1f4; cursor: pointer; }
.timeline-row:focus-visible { outline: 2px solid #7fa4ee; outline-offset: -2px; }
.timeline-row.root { min-height: 70px; background: #fbfcfe; }
.timeline-row.root:not(:first-child) { border-top: 8px solid #f7f9fb; }
.timeline-row.selected { background: #f2f6ff; }
.node-cell { position: sticky; left: 0; z-index: 1; min-width: 0; padding-top: 7px; padding-right: 10px; display: grid; grid-template-columns: 18px 20px minmax(0, 1fr); grid-template-rows: auto auto; align-items: center; column-gap: 4px; border-right: 1px solid #e6eaee; background: #fff; }
.timeline-row.root .node-cell { border-left: 3px solid #376fe8; padding-top: 10px; background: #fbfcfe; }
.timeline-row.selected .node-cell { background: #f2f6ff; }
.expand-button { width: 18px; height: 20px; border: 0; border-radius: 4px; background: transparent; color: #8a94a1; display: grid; place-items: center; }
.expand-button:hover { background: #e7edf7; color: #376fe8; }
.expand-spacer { width: 18px; }
.status-icon { width: 17px; height: 17px; border: 1px solid #aeb7c3; border-radius: 50%; display: grid; place-items: center; color: #fff; background: #fff; }
.status-icon.status-done { border-color: #378369; background: #378369; }
.status-icon.status-doing { border-color: #376fe8; color: #376fe8; }
.status-icon.status-pending_review { border-color: #b98432; color: #b98432; }
.status-icon.status-paused { border-color: #929baa; color: #929baa; }
.status-icon.status-todo { color: #9aa4b0; }
.node-main { min-width: 0; padding: 3px 0; border: 0; background: transparent; display: grid; gap: 4px; text-align: left; }
.node-main:hover strong { color: #2c63d2; }
.node-main strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #3a4350; font-size: 12px; font-weight: 600; }
.timeline-row.root .node-main strong { color: #27313f; font-size: 13px; }
.node-meta { min-width: 0; display: flex; flex-wrap: wrap; align-items: center; gap: 4px 8px; }
.node-status { flex: none; font-size: 11px; color: #4d6a9c; white-space: nowrap; }
.node-status[data-status='doing'] { color: #23795b; }
.node-status[data-status='paused'] { color: #6c7484; }
.node-status[data-status='pending_review'] { color: #9b741d; }
.node-status[data-status='done'] { color: #547963; }
.owner-chip, .meta-chip { display: inline-flex; align-items: center; gap: 3px; max-width: 105px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #8a929d; font-size: 10px; }
.owner-chip.delegated { color: #2f7192; }
.meta-chip { color: #9b7a34; }
.meta-chip.contact-chip { color: #4a7390; }
.dependency-chips { grid-column: 3; min-width: 0; display: flex; align-items: center; gap: 4px; padding-bottom: 5px; overflow: hidden; }
.dependency-chip { max-width: 132px; display: inline-flex; align-items: center; gap: 3px; padding: 2px 5px; border: 0; border-radius: 3px; background: #f1f4f8; color: #7e8793; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font: inherit; font-size: 9px; text-align: left; cursor: pointer; }
.dependency-chip:hover { background: #e6edf8; color: #376fe8; }
.dependency-chip svg { flex: 0 0 auto; color: #899bb7; }
.dependency-more { color: #8a929d; font-size: 9px; }
.timeline-row > .timeline-track { min-height: 72px; }
.timeline-row.root > .timeline-track { min-height: 70px; }
.day-column { border-left: 1px solid rgba(228,233,239,.85); pointer-events: none; }
.day-column.today { background: rgba(237,244,255,.48); }
.reminder-marker { position: absolute; top: 7px; width: 20px; height: 17px; margin-left: -10px; color: #c1882f; display: grid; place-items: center; }
.unplanned-section { margin: 0 24px 18px; border-top: 1px solid #e5e9ee; }
.unplanned-section header { min-height: 44px; display: flex; align-items: center; gap: 7px; color: #6e7886; }
.unplanned-section header svg { color: #9a7a3b; }
.unplanned-section header strong { color: #4e5a68; font-size: 12px; }
.unplanned-section header span { color: #9aa2ad; font-size: 10px; }
.unplanned-section > button { width: 100%; min-height: 38px; padding: 0 9px; border: 0; border-bottom: 1px solid #f0f2f4; background: transparent; display: grid; grid-template-columns: 12px minmax(0, 1fr) auto 18px; align-items: center; gap: 8px; text-align: left; }
.unplanned-section > button:hover { background: #f7f9fb; }
.unplanned-section > button strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #46515f; font-size: 11px; }
.unplanned-section > button > span:not(.unplanned-dot) { color: #939ba6; font-size: 10px; }
.unplanned-dot { width: 8px; height: 8px; border-radius: 50%; background: #aeb6c0; }
.unplanned-dot.status-done { background: #378369; }
.unplanned-dot.status-doing { background: #376fe8; }
.unplanned-dot.status-pending_review { background: #b98432; }
.plan-empty { flex: 1; display: grid; place-content: center; justify-items: center; gap: 9px; color: #929aa5; }
.plan-empty svg { color: #9eb3d9; }
.plan-empty strong { color: #5b6674; font-size: 14px; }
.plan-empty span { font-size: 11px; }
</style>
