<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { Activity, ArrowDown, ArrowDownUp, ArrowLeft, ArrowRight, ArrowUp, Check, ChevronDown, ChevronRight, Circle, Columns3, Filter, GripVertical, ListFilter, Plus, RotateCcw, SlidersHorizontal, UserRound } from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import CompactTaskPicker from './CompactTaskPicker.vue'
import QuickTaskEntry from './QuickTaskEntry.vue'
import ScheduleEditor from './ScheduleEditor.vue'
import { ownerDisplayName } from '@/composables/userAddress'
import { scheduleModeForTask } from '@/utils/schedule-time'

const props = defineProps({
  tasks: { type: Array, default: () => [] },
  allTasks: { type: Array, default: () => [] },
  lists: { type: Array, default: () => [] },
  selectedId: { type: String, default: null },
  baseTask: { type: Object, default: () => ({}) },
  currentActor: { type: Object, default: () => ({}) },
  category: { type: String, default: 'all' },
  canCreate: Boolean
})

const emit = defineEmits(['select', 'complete', 'move', 'submit', 'edit-error'])
const store = useBossStore()
const scheduleEdit = ref(null)
const editingIds = new Set()
const ownerOptions = computed(() => [
  { id: 'boss', label: '我负责' },
  ...store.contacts.map((contact) => ({
    id: contact.id,
    label: contact.name,
    description: contact.organization || contact.department,
    search: [contact.nickname, ...(contact.aliases || [])].filter(Boolean).join(' ')
  }))
])
const groupBy = ref('list')
const sortKey = ref('sortOrder')
const sortDirection = ref('asc')
const collapsedGroups = ref(new Set())
const collapsedTasks = ref(new Set())
const fieldMenuOpen = ref(false)
const groupMenuOpen = ref(false)
const sortMenuOpen = ref(false)
const layoutMenuOpen = ref(false)
const selectedGroupId = ref(null)
const creation = ref(null)
const createEntry = ref(null)
const tableScroll = ref(null)
const dropTarget = ref(null)
const columnDrop = ref(null)
const draggingColumn = ref(null)
const resizingColumn = ref(null)

const columns = [
  { key: 'title', sort: 'title', label: '任务标题', width: 300, min: 220, flex: 2.1 },
  { key: 'owner', sort: 'owner', label: '负责人', width: 125, min: 90, flex: .9 },
  { key: 'start', sort: 'startAt', label: '开始时间', width: 122, min: 96, flex: .85 },
  { key: 'due', sort: 'dueAt', label: '截止时间', width: 122, min: 96, flex: .85 },
  { key: 'completed', sort: 'completedAt', label: '完成时间', width: 122, min: 96, flex: .85 },
  { key: 'status', sort: 'status', label: '任务状态', width: 94, min: 90, flex: .65 },
  { key: 'assignee', sort: 'assignee', label: '分配人', width: 90, min: 86, flex: .65 }
]
const columnKeys = columns.map(({ key }) => key)
const columnByKey = new Map(columns.map((column) => [column.key, column]))
const layoutKey = 'bosstodo:task-table-layout:v1'

function readLayout() {
  try { return JSON.parse(localStorage.getItem(layoutKey)) || {} } catch { return {} }
}

function clampWidth(column, value) {
  return Math.max(column.min, Math.min(800, Math.round(value)))
}

const savedLayout = readLayout()
const columnOrder = ref([...new Set([
  ...(Array.isArray(savedLayout.order) ? savedLayout.order.filter((key) => columnByKey.has(key)) : []),
  ...columnKeys
])])
const widths = ref(Object.fromEntries(columns.flatMap((column) => {
  const width = savedLayout.widths?.[column.key]
  return Number.isFinite(width) ? [[column.key, clampWidth(column, width)]] : []
})))
const hiddenColumns = ref(columnKeys.slice(1).filter((key) => Array.isArray(savedLayout.hidden) && savedLayout.hidden.includes(key)))
const visibleColumns = computed(() => columnOrder.value.filter((key) => !hiddenColumns.value.includes(key)).map((key) => columnByKey.get(key)))
watch([columnOrder, widths, hiddenColumns], ([order, columnWidths, hidden]) => {
  try { localStorage.setItem(layoutKey, JSON.stringify({ order, widths: columnWidths, hidden })) } catch { /* Layout remains usable in memory. */ }
})
const sortOptions = [
  { value: 'sortOrder', label: '默认顺序' },
  ...columns.map(({ sort, label }) => ({ value: sort, label })),
  { value: 'createdAt', label: '创建时间' }
]

const byId = computed(() => new Map(props.allTasks.map((task) => [task.id, task])))
const listById = computed(() => new Map(props.lists.map((list) => [list.id, list])))
const activeTasks = computed(() => props.tasks)
const selectedTask = computed(() => activeTasks.value.find(({ id }) => id === props.selectedId))
const activeGroupId = computed(() => selectedTask.value
  ? selectedTask.value.listId || 'inbox'
  : selectedGroupId.value || props.baseTask.listId || 'inbox')
const creationBase = computed(() => ({
  ...props.baseTask,
  listId: creation.value?.listId || 'inbox',
  parentTaskId: creation.value?.parentTaskId || null
}))
watch(() => props.category, () => {
  selectedGroupId.value = null
  creation.value = null
})

function listName(listId) {
  return listById.value.get(listId)?.name || (listId === 'inbox' ? '收集箱' : '未分组')
}

function listColor(listId) {
  return listById.value.get(listId)?.color || '#9aa4b2'
}

function depthOf(task) {
  let depth = 0
  let parentId = task.parentTaskId
  const visited = new Set()
  while (parentId && !visited.has(parentId)) {
    visited.add(parentId)
    const parent = byId.value.get(parentId)
    if (!parent) break
    depth += 1
    parentId = parent.parentTaskId
  }
  return Math.min(depth, 5)
}

function rowStyle(task) {
  return { '--task-depth': depthOf(task) }
}

function dateValue(task, key) {
  if (key === 'dueAt') return task.endAt || task.dueAt || task.startAt || ''
  return task[key] || ''
}

function timestamp(value) {
  if (!value) return Number.POSITIVE_INFINITY
  const time = new Date(value).getTime()
  return Number.isFinite(time) ? time : Number.POSITIVE_INFINITY
}

function sortedTasks(items) {
  const key = sortKey.value
  const value = (task) => {
    if (key === 'title') return task.title || ''
    if (key === 'owner') return ownerLabel(task)
    if (key === 'status') return statusLabel(task)
    if (key === 'assignee') return assignedByLabel(task)
    return timestamp(dateValue(task, key))
  }
  return [...items].sort((a, b) => {
    const order = (a.sortOrder || 0) - (b.sortOrder || 0)
    if (key === 'sortOrder') return order
    const left = value(a), right = value(b)
    if (left === right) return order
    if (left === Infinity || left === '-') return 1
    if (right === Infinity || right === '-') return -1
    const result = typeof left === 'string' ? left.localeCompare(right, 'zh-CN') : left - right
    return result ? (sortDirection.value === 'desc' ? -result : result) : order
  })
}

const groups = computed(() => {
  if (groupBy.value === 'none') return [{ id: '__all__', name: '全部任务', color: '#718096', tasks: sortedTasks(activeTasks.value) }]
  const grouped = new Map()
  if (props.category === 'all') {
    for (const list of props.lists) grouped.set(list.id, [])
  }
  for (const task of activeTasks.value) {
    const id = task.listId || 'inbox'
    if (!grouped.has(id)) grouped.set(id, [])
    grouped.get(id).push(task)
  }
  if (!grouped.size && props.canCreate) {
    const id = props.baseTask.listId || 'inbox'
    grouped.set(id, [])
  }
  const creationGroupId = creation.value?.groupId
  if (creationGroupId && !grouped.has(creationGroupId)) grouped.set(creationGroupId, [])
  return [...grouped.entries()]
    .map(([id, items]) => ({ id, name: listName(id), color: listColor(id), tasks: sortedTasks(items) }))
    .sort((a, b) => a.id === 'inbox' ? -1 : b.id === 'inbox' ? 1 : a.name.localeCompare(b.name, 'zh-CN'))
})

const totalCount = computed(() => activeTasks.value.length)
const sortLabel = computed(() => sortOptions.find((item) => item.value === sortKey.value)?.label || '默认顺序')
const gridStyle = computed(() => ({
  '--table-columns': visibleColumns.value.map(({ key, width, flex }) => widths.value[key]
    ? `${widths.value[key]}px`
    : `minmax(${width}px, ${flex}fr)`).join(' '),
  minWidth: `${40 + visibleColumns.value.reduce((sum, { key, width }) => sum + (widths.value[key] || width), 0)}px`
}))
function closeMenusOutside(event) {
  if (event?.target?.closest?.('.table-menu-wrap')) return
  fieldMenuOpen.value = false
  groupMenuOpen.value = false
  sortMenuOpen.value = false
  layoutMenuOpen.value = false
}

onMounted(() => document.addEventListener('pointerdown', closeMenusOutside))
onBeforeUnmount(() => document.removeEventListener('pointerdown', closeMenusOutside))

function formatDate(value, includeTime = true) {
  if (!value) return '-'
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '-'
  const options = includeTime
    ? { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }
    : { month: 'numeric', day: 'numeric' }
  return new Intl.DateTimeFormat('zh-CN', options).format(date)
}

function dateText(task, key) {
  const value = dateValue(task, key)
  if (!value) return '-'
  const mode = scheduleModeForTask(task)
  return formatDate(value, mode !== 'date')
}

function statusLabel(task) {
  return ({ todo: '待办中', doing: '进行中', paused: '已暂停', pending_review: '待验收', done: '已完成' }[task.status] || task.status || '-')
}

function ownerLabel(task) {
  if (task.ownerType === 'unassigned') return '待安排'
  return ownerDisplayName(task) || '我'
}

function assignedByLabel(task) {
  if (task.assignedByUserId && task.assignedByUserId === props.currentActor.userId) return '我'
  if (task.assignedByActorId && task.assignedByActorId === props.currentActor.actorId) return '我'
  if (task.assignedByUserId || task.assignedByActorId) return '团队成员'
  return '-'
}

function toggleGroup(id) {
  const next = new Set(collapsedGroups.value)
  if (next.has(id)) next.delete(id)
  else next.add(id)
  collapsedGroups.value = next
}

function toggleTask(taskId) {
  const next = new Set(collapsedTasks.value)
  if (next.has(taskId)) next.delete(taskId)
  else next.add(taskId)
  collapsedTasks.value = next
}

function taskChildren(taskId) {
  return props.allTasks.filter((task) => task.parentTaskId === taskId && !task.isDeleted && !task.isAbandoned)
}

function visibleRows(group) {
  const items = group.tasks
  const ids = new Set(items.map((task) => task.id))
  const children = new Map()
  for (const task of items) {
    const parentId = task.parentTaskId && ids.has(task.parentTaskId) ? task.parentTaskId : null
    const key = parentId || ''
    if (!children.has(key)) children.set(key, [])
    children.get(key).push(task)
  }
  const result = []
  const visit = (parentId = '', path = new Set()) => {
    const siblings = sortedTasks(children.get(parentId) || [])
    for (const task of siblings) {
      if (path.has(task.id)) continue
      result.push(task)
      if (collapsedTasks.value.has(task.id)) continue
      const nextPath = new Set(path)
      nextPath.add(task.id)
      visit(task.id, nextPath)
    }
  }
  visit()
  return result
}

function toggleSort(value) {
  if (value === 'sortOrder') {
    sortKey.value = value
    sortDirection.value = 'asc'
  } else if (sortKey.value === value) sortDirection.value = sortDirection.value === 'asc' ? 'desc' : 'asc'
  else {
    sortKey.value = value
    sortDirection.value = 'asc'
  }
  sortMenuOpen.value = false
}

function toggleField(key) {
  hiddenColumns.value = hiddenColumns.value.includes(key)
    ? hiddenColumns.value.filter((item) => item !== key)
    : [...hiddenColumns.value, key]
}

function setGroupBy(value) {
  groupBy.value = value
  groupMenuOpen.value = false
  creation.value = null
}

function selectGroup(groupId) {
  selectedGroupId.value = groupId === '__all__' ? null : groupId
  emit('select', null)
}

function selectRow(task) {
  emit('select', task.id)
}

function openTaskMenu(task, event) {
  if (task.filterContext) return
  store.openTaskMenu({ taskId: task.id, x: event.clientX, y: event.clientY })
}

function canEditTask(task) {
  return !task.filterContext && !task.isDeleted && !task.isAbandoned
}

async function editTask(taskId, action) {
  if (editingIds.has(taskId)) return false
  editingIds.add(taskId)
  try {
    await action()
    return true
  } catch (error) {
    emit('edit-error', error.message || '任务更新失败')
    return false
  } finally {
    editingIds.delete(taskId)
  }
}

function setOwner(task, id) {
  if (id === (task.ownerType === 'contact' ? task.ownerContactId : task.ownerType)) return
  const owner = id === 'boss'
    ? { ownerType: 'boss', ownerContactId: null }
    : { ownerType: 'contact', ownerContactId: id }
  void editTask(task.id, () => store.updateTask(task.id, owner))
}

const activeStatusOptions = ['todo', 'doing', 'paused', 'done'].map((id) => ({ id, label: statusLabel({ status: id }) }))
function statusOptions(task) {
  if (task.status === 'done') return [{ id: 'reopen', label: '恢复未完成' }]
  if (task.status === 'pending_review') return [{ id: 'review', label: '查看验收' }]
  return activeStatusOptions.filter(({ id }) => !task.isLocked || !['doing', 'done'].includes(id))
}

function setStatus(task, status) {
  if (status === task.status) return
  if (status === 'review') {
    selectRow(task)
    return
  }
  if (status === 'done' || status === 'reopen') {
    emit('complete', task)
    return
  }
  void editTask(task.id, async () => {
    if (status === 'todo') {
      await store.updateTask(task.id, { status: 'todo', acceptanceStatus: 'none' })
      return
    }
    await window.bosstodo.tasks[status === 'doing' ? 'start' : 'pause'](task.id)
    await store.load({ keepSelection: true })
  })
}

async function openSchedule(task, key) {
  await editTask(task.id, async () => {
    const full = await window.bosstodo.tasks.get(task.id)
    scheduleEdit.value = { task: full, endpoint: key === 'start' ? 'start' : 'end' }
  })
}

async function saveSchedule(payload) {
  const current = scheduleEdit.value
  if (!current) return
  const saved = await editTask(current.task.id, () => store.updateTask(current.task.id, payload))
  if (saved && scheduleEdit.value === current) scheduleEdit.value = null
}

function clearSchedule() {
  return saveSchedule({ scheduleMode: 'none', dueAt: null, startAt: null, endAt: null, repeatRule: null, reminders: [] })
}

function startCreate({ listId = activeGroupId.value, task = selectedTask.value } = {}) {
  if (!props.canCreate) return
  const groupId = groupBy.value === 'none' ? '__all__' : listId
  if (collapsedGroups.value.has(groupId)) toggleGroup(groupId)
  creation.value = { groupId, listId, parentTaskId: task?.parentTaskId || null, anchorId: task?.id, depth: task ? depthOf(task) : 0 }
  nextTick(() => {
    createEntry.value?.focus()
    createEntry.value?.$el.scrollIntoView({ block: 'nearest', inline: 'nearest' })
  })
}

function createFromRow(event, task) {
  if (!props.canCreate || event.isComposing || event.keyCode === 229 || event.repeat || event.ctrlKey || event.metaKey || event.altKey || event.shiftKey) return
  event.preventDefault()
  startCreate({ listId: task.listId || 'inbox', task })
}

function startCreateInGroup(groupId) {
  startCreate({ listId: groupId === '__all__' ? activeGroupId.value : groupId, task: null })
}

function rowsWithDraft(group) {
  const rows = visibleRows(group)
  const draft = creation.value
  if (!draft || draft.groupId !== group.id) return rows
  let index = rows.findIndex((task) => task.id === draft.anchorId)
  if (index < 0) index = rows.length
  else {
    const branch = new Set([draft.anchorId])
    while (index + 1 < rows.length && branch.has(rows[index + 1].parentTaskId)) {
      branch.add(rows[++index].id)
    }
    index += 1
  }
  rows.splice(index, 0, null)
  return rows
}

function submitInGroup(payload, done) {
  const draft = creation.value
  if (!draft) return
  const ownerType = draft.parentTaskId ? undefined : props.baseTask.ownerType
  emit('submit', { ...payload, listId: draft.listId, parentTaskId: draft.parentTaskId, ownerType, insertAfterTaskId: draft.anchorId }, (error) => {
    done(error)
    if (!error && creation.value === draft) {
      selectedGroupId.value = draft.listId
      creation.value = null
      nextTick(() => tableScroll.value?.querySelector('.task-table-row.selected')?.focus({ preventScroll: true }))
    }
  })
}

function moveColumn(source, target, after) {
  if (source === target) return
  const order = columnOrder.value.filter((key) => key !== source)
  const index = order.indexOf(target)
  if (index < 0 || !columnByKey.has(source)) return
  order.splice(index + Number(after), 0, source)
  columnOrder.value = order
}

function dragColumnStart(event, key) {
  draggingColumn.value = key
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('application/x-bosstodo-column', key)
}

function dragColumnOver(event, key) {
  if (!draggingColumn.value) return
  event.preventDefault()
  const rect = event.currentTarget.getBoundingClientRect()
  columnDrop.value = { key, after: event.clientX > rect.left + rect.width / 2 }
  event.dataTransfer.dropEffect = 'move'
}

function dragColumnEnd() {
  draggingColumn.value = null
  columnDrop.value = null
}

function dropColumn(event) {
  if (!draggingColumn.value) return
  event.preventDefault()
  if (columnDrop.value) moveColumn(draggingColumn.value, columnDrop.value.key, columnDrop.value.after)
  dragColumnEnd()
}

function resizeColumnStart(event, key) {
  if (event.button !== 0) return
  event.preventDefault()
  const handle = event.currentTarget
  handle.setPointerCapture(event.pointerId)
  resizingColumn.value = { key, x: event.clientX, width: handle.parentElement.getBoundingClientRect().width }
}

function setColumnWidth(key, width) {
  widths.value = { ...widths.value, [key]: clampWidth(columnByKey.get(key), width) }
}

function resizeColumn(event) {
  const state = resizingColumn.value
  if (state) setColumnWidth(state.key, state.width + event.clientX - state.x)
}

function resetColumnWidth(key) {
  const next = { ...widths.value }
  delete next[key]
  widths.value = next
}

function stepColumnWidth(event, key, delta) {
  setColumnWidth(key, event.currentTarget.parentElement.getBoundingClientRect().width + delta)
}

function dragStart(event, task) {
  event.dataTransfer.effectAllowed = 'move'
  event.dataTransfer.setData('text/plain', task.id)
  event.dataTransfer.setData('application/x-bosstodo-task', task.id)
}

function dragOver(event, task) {
  if (!event.dataTransfer.types.includes('application/x-bosstodo-task')) return
  event.preventDefault()
  const rect = event.currentTarget.getBoundingClientRect()
  const ratio = (event.clientY - rect.top) / Math.max(rect.height, 1)
  const mode = ratio < 0.28 ? 'before' : ratio > 0.72 ? 'after' : 'child'
  dropTarget.value = { id: task.id, mode }
  event.dataTransfer.dropEffect = 'move'
}

function dragLeave(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) dropTarget.value = null
}

function dragEnd() {
  dropTarget.value = null
}

function dropTask(event, target) {
  event.preventDefault()
  const sourceId = event.dataTransfer.getData('application/x-bosstodo-task')
  const mode = dropTarget.value?.id === target.id ? dropTarget.value.mode : 'child'
  dropTarget.value = null
  if (!sourceId || sourceId === target.id) return
  const source = byId.value.get(sourceId)
  if (!source) return
  const parentTaskId = mode === 'child' ? target.id : (target.parentTaskId || null)
  const listId = mode === 'child' ? target.listId : (target.listId || source.listId || 'inbox')
  const siblings = props.allTasks
    .filter((item) => !item.isDeleted && item.id !== sourceId && item.parentTaskId === parentTaskId && item.listId === listId)
    .sort((a, b) => (a.sortOrder || 0) - (b.sortOrder || 0))
    .map((item) => item.id)
  if (mode === 'child') siblings.push(sourceId)
  else {
    const targetIndex = siblings.indexOf(target.id)
    siblings.splice(mode === 'before' ? Math.max(0, targetIndex) : targetIndex + 1, 0, sourceId)
  }
  emit('move', { taskId: sourceId, parentTaskId, listId, orderedIds: siblings })
}
</script>

<template>
  <section class="task-table-view" aria-label="列表视图" @keydown.esc="closeMenusOutside()">
    <header class="table-toolbar">
      <div class="table-toolbar-left">
        <button v-if="canCreate" class="table-create-button" type="button" @click="startCreate()"><Plus :size="15" />新建任务</button>
        <div class="table-menu-wrap">
          <button class="table-tool-button" type="button" :aria-expanded="sortMenuOpen" @click="sortMenuOpen = !sortMenuOpen"><ArrowDownUp :size="15" />排序：{{ sortLabel }}</button>
          <div v-if="sortMenuOpen" class="table-popover sort-popover" role="menu">
            <button v-for="item in sortOptions" :key="item.value" type="button" role="menuitemradio" :aria-checked="sortKey === item.value" @click="toggleSort(item.value)"><span>{{ item.label }}</span><span>{{ sortKey === item.value ? (sortDirection === 'asc' ? '↑' : '↓') : '' }}</span></button>
          </div>
        </div>
        <div class="table-menu-wrap">
          <button class="table-tool-button" type="button" :aria-expanded="groupMenuOpen" @click="groupMenuOpen = !groupMenuOpen"><ListFilter :size="15" />分组：{{ groupBy === 'list' ? '任务分组' : '不分组' }}</button>
          <div v-if="groupMenuOpen" class="table-popover" role="menu">
            <button type="button" @click="setGroupBy('list')">任务分组<Check v-if="groupBy === 'list'" :size="14" /></button>
            <button type="button" @click="setGroupBy('none')">不分组<Check v-if="groupBy === 'none'" :size="14" /></button>
          </div>
        </div>
        <div class="table-menu-wrap">
          <button class="table-tool-button" type="button" :aria-expanded="fieldMenuOpen" @click="fieldMenuOpen = !fieldMenuOpen"><SlidersHorizontal :size="15" />字段配置</button>
          <div v-if="fieldMenuOpen" class="table-popover field-popover" role="menu">
            <label v-for="column in columns.slice(1)" :key="column.key"><input type="checkbox" :checked="!hiddenColumns.includes(column.key)" @change="toggleField(column.key)" />{{ column.label }}</label>
          </div>
        </div>
        <div class="table-menu-wrap">
          <button class="table-tool-button" type="button" :aria-expanded="layoutMenuOpen" aria-label="列布局" title="列布局" @click="layoutMenuOpen = !layoutMenuOpen"><Columns3 :size="15" /></button>
          <div v-if="layoutMenuOpen" class="table-popover layout-popover" aria-label="列布局">
            <div v-for="(column, index) in visibleColumns" :key="column.key" class="layout-row">
              <span>{{ column.label }}</span>
              <button type="button" :disabled="index === 0" :aria-label="`左移${column.label}`" title="左移一列" @click="moveColumn(column.key, visibleColumns[index - 1].key, false)"><ArrowLeft :size="14" /></button>
              <button type="button" :disabled="index === visibleColumns.length - 1" :aria-label="`右移${column.label}`" title="右移一列" @click="moveColumn(column.key, visibleColumns[index + 1].key, true)"><ArrowRight :size="14" /></button>
            </div>
            <button type="button" @click="columnOrder = [...columnKeys]; widths = {}; layoutMenuOpen = false"><RotateCcw :size="14" />恢复默认列布局</button>
          </div>
        </div>
      </div>
      <span class="table-count">{{ totalCount }} 项</span>
    </header>

    <div ref="tableScroll" class="table-scroll">
      <div class="task-table" role="table" :style="gridStyle">
        <div class="task-table-header" role="row">
          <div
            v-for="column in visibleColumns" :key="column.key" class="column-header" role="columnheader"
            :data-column="column.key"
            :aria-sort="sortKey === column.sort ? (sortDirection === 'asc' ? 'ascending' : 'descending') : undefined"
            :class="{ 'column-before': columnDrop?.key === column.key && !columnDrop.after, 'column-after': columnDrop?.key === column.key && columnDrop.after }"
            @dragover="dragColumnOver($event, column.key)" @drop="dropColumn"
          >
            <span class="column-grip" draggable="true" :title="`拖动${column.label}列`" @dragstart="dragColumnStart($event, column.key)" @dragend="dragColumnEnd"><GripVertical :size="13" /></span>
            <button class="column-sort" type="button" :class="{ sorted: sortKey === column.sort }" :title="`按${column.label}排序`" @click="toggleSort(column.sort)">
              <span>{{ column.label }}</span>
              <component :is="sortDirection === 'asc' ? ArrowUp : ArrowDown" v-if="sortKey === column.sort" :size="13" aria-hidden="true" />
            </button>
            <span
              class="column-resize" role="separator" aria-orientation="vertical" tabindex="0"
              :aria-label="`调整${column.label}列宽`" :title="`调整${column.label}列宽`"
              :aria-valuemin="column.min" :aria-valuemax="800" :aria-valuenow="widths[column.key] || column.width"
              @pointerdown="resizeColumnStart($event, column.key)" @pointermove="resizeColumn"
              @lostpointercapture="resizingColumn = null" @dblclick="resetColumnWidth(column.key)"
              @keydown.left.prevent="stepColumnWidth($event, column.key, -12)" @keydown.right.prevent="stepColumnWidth($event, column.key, 12)"
            />
          </div>
        </div>

        <section v-for="group in groups" :key="group.id" class="task-table-group" :data-group-id="group.id">
          <div class="group-header" :class="{ 'group-selected': activeGroupId === group.id }">
            <button class="group-disclosure" type="button" :aria-label="`${collapsedGroups.has(group.id) ? '展开' : '收起'}${group.name}`" :aria-expanded="!collapsedGroups.has(group.id)" @click="toggleGroup(group.id)">
              <ChevronDown v-if="!collapsedGroups.has(group.id)" :size="15" /><ChevronRight v-else :size="15" />
            </button>
            <button class="group-select" type="button" :aria-pressed="activeGroupId === group.id" @click="selectGroup(group.id)">
              <span class="group-color" :style="{ background: group.color }" />
              <strong>{{ group.name }}</strong><em>{{ group.tasks.length }}</em>
            </button>
          </div>
          <template v-if="!collapsedGroups.has(group.id)">
            <template v-for="task in rowsWithDraft(group)" :key="task?.id || '__draft__'">
            <div
              v-if="task"
              class="task-table-row"
              :class="{ selected: selectedId === task.id, done: task.status === 'done', 'filter-context': task.filterContext, 'drop-before': dropTarget?.id === task.id && dropTarget.mode === 'before', 'drop-after': dropTarget?.id === task.id && dropTarget.mode === 'after', 'drop-child': dropTarget?.id === task.id && dropTarget.mode === 'child' }"
              :data-task-id="task.id"
              :draggable="sortKey === 'sortOrder'"
              :style="rowStyle(task)"
              role="row"
              tabindex="0"
              @click="selectRow(task)"
              @contextmenu.prevent.stop="openTaskMenu(task, $event)"
              @keydown.enter.self="createFromRow($event, task)"
              @dragstart="dragStart($event, task)"
              @dragover="dragOver($event, task)"
              @dragleave="dragLeave"
              @drop="dropTask($event, task)"
              @dragend="dragEnd"
            >
              <template v-for="{ key } in visibleColumns" :key="key">
                <span v-if="key === 'title'" class="title-column task-title-cell" role="cell" :data-column="key"><button v-if="taskChildren(task.id).length" class="disclosure-button" type="button" :aria-label="collapsedTasks.has(task.id) ? '展开子任务' : '收起子任务'" :aria-expanded="!collapsedTasks.has(task.id)" @click.stop="toggleTask(task.id)"><ChevronRight v-if="collapsedTasks.has(task.id)" :size="14" /><ChevronDown v-else :size="14" /></button><span v-else class="disclosure-spacer" /><GripVertical :size="14" class="drag-handle" :class="{ 'drag-disabled': sortKey !== 'sortOrder' }" /><button class="completion-button" type="button" :aria-label="task.status === 'done' ? '恢复任务' : '完成任务'" @click.stop="emit('complete', task)"><Check v-if="task.status === 'done'" :size="13" /><Circle v-else :size="17" /></button><span class="task-title-text" :title="task.title">{{ task.title }}</span><small v-if="taskChildren(task.id).length" class="subtask-mark">{{ taskChildren(task.id).filter((child) => child.status === 'done').length }}/{{ taskChildren(task.id).length }}</small></span>
                <span v-else class="table-cell" role="cell" :data-column="key" :class="{ overdue: key === 'due' && task.status !== 'done' && timestamp(dateValue(task, 'dueAt')) < Date.now() }">
                  <CompactTaskPicker
                    v-if="key === 'owner' && canEditTask(task)" class="cell-picker" :icon="UserRound" label="更改负责人" person
                    :options="ownerOptions" :selected-ids="[task.ownerType === 'contact' ? task.ownerContactId : task.ownerType]"
                    @change="setOwner(task, $event[0])"
                  >
                    <template #trigger><span class="person-chip" :title="ownerLabel(task)"><UserRound :size="13" /><span>{{ ownerLabel(task) }}</span></span></template>
                  </CompactTaskPicker>
                  <span v-else-if="key === 'owner'" class="person-chip" :title="ownerLabel(task)"><UserRound :size="13" /><span>{{ ownerLabel(task) }}</span></span>
                  <template v-else-if="key === 'start' || key === 'due'">
                    <button v-if="canEditTask(task)" type="button" class="cell-date-button" :aria-label="key === 'start' ? '更改开始时间' : '更改截止时间'" @click.stop="openSchedule(task, key)">
                      {{ dateText(task, key === 'start' ? 'startAt' : 'dueAt') }}
                    </button>
                    <template v-else>{{ dateText(task, key === 'start' ? 'startAt' : 'dueAt') }}</template>
                  </template>
                  <template v-else-if="key === 'completed'">{{ formatDate(task.completedAt) }}</template>
                  <CompactTaskPicker
                    v-else-if="key === 'status' && canEditTask(task)" class="cell-picker" :icon="Activity" label="更改任务状态"
                    :searchable="false" :options="statusOptions(task)" :selected-ids="[task.status]" @change="setStatus(task, $event[0])"
                  >
                    <template #trigger><span class="status-chip" :data-status="task.status">{{ statusLabel(task) }}</span></template>
                  </CompactTaskPicker>
                  <span v-else-if="key === 'status'" class="status-chip" :data-status="task.status">{{ statusLabel(task) }}</span>
                  <template v-else>{{ assignedByLabel(task) }}</template>
                </span>
              </template>
            </div>
            <div v-else class="inline-create-row" :style="{ '--task-depth': creation.depth }" @keydown.esc.prevent.stop="creation = null">
              <QuickTaskEntry :ref="(entry) => { createEntry = entry }" :base-task="creationBase" placeholder="输入任务标题，回车确认" @submit="submitInGroup" />
            </div>
            </template>
            <button v-if="canCreate && creation?.groupId !== group.id" class="group-create-row" type="button" @click="startCreateInGroup(group.id)"><Plus :size="15" />新建任务</button>
          </template>
        </section>
        <div v-if="!groups.length" class="table-empty"><Filter :size="24" /><strong>没有符合条件的任务</strong><span>调整筛选条件或在任务分组中创建新任务。</span></div>
      </div>
    </div>
    <ScheduleEditor v-if="scheduleEdit" :task="scheduleEdit.task" :initial-endpoint="scheduleEdit.endpoint" @save="saveSchedule" @clear="clearSchedule" @close="scheduleEdit = null" />
  </section>
</template>

<style scoped>
.task-table-view { flex: 1; min-height: 0; display: flex; flex-direction: column; background: #fff; }
.table-toolbar { min-height: 52px; padding: 8px 20px; border-bottom: 1px solid #e5e8ec; display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.table-toolbar-left { min-width: 0; display: flex; align-items: center; flex-wrap: wrap; gap: 8px; }
.table-create-button, .table-tool-button { height: 32px; border: 1px solid #d9e0e9; border-radius: 6px; background: #fff; color: #566273; display: inline-flex; align-items: center; gap: 6px; padding: 0 10px; font: inherit; font-size: 12px; cursor: pointer; white-space: nowrap; }
.table-create-button { color: #245fce; border-color: #b9cdf4; background: #f6f9ff; }
.table-create-button:hover, .table-tool-button:hover { background: #f2f6fd; border-color: #9eb9ec; }
.table-menu-wrap { position: relative; }
.table-popover { position: absolute; z-index: 90; top: calc(100% + 5px); left: 0; min-width: 150px; padding: 5px; border: 1px solid #dfe4eb; border-radius: 7px; background: #fff; box-shadow: 0 10px 24px rgba(25,36,52,.16); }
.table-popover button, .field-popover label { width: 100%; min-height: 30px; box-sizing: border-box; border: 0; border-radius: 4px; background: transparent; color: #4c5867; display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 0 8px; text-align: left; font: inherit; font-size: 12px; cursor: pointer; }
.table-popover button:hover, .field-popover label:hover { background: #f1f5fb; color: #245fce; }
.field-popover { min-width: 130px; left: auto; right: 0; }
.field-popover label { justify-content: flex-start; gap: 7px; }
.field-popover input { accent-color: #376fe8; }
.layout-popover { left: auto; right: 0; min-width: 170px; }
.layout-row { display: grid; grid-template-columns: 1fr 26px 26px; align-items: center; gap: 3px; padding-left: 7px; color: #4c5867; font-size: 12px; }
.layout-row button { justify-content: center; padding: 0; }
.layout-row button:disabled { opacity: .32; cursor: default; background: none; color: inherit; }
.layout-popover > button { justify-content: flex-start; margin-top: 4px; border-top: 1px solid #edf0f3; }
.table-count { flex: none; color: #8a929d; font-size: 11px; }
.table-scroll { flex: 1; min-height: 0; overflow: auto; }
.task-table { padding-bottom: 30px; }
.task-table-header, .task-table-row { display: grid; grid-template-columns: var(--table-columns); align-items: center; }
.task-table-header { position: sticky; top: 0; z-index: 12; min-height: 42px; padding: 0 20px; border-bottom: 1px solid #e2e7ed; background: #fbfcfd; color: #6e7886; font-size: 11px; }
.column-header { position: relative; min-width: 0; height: 100%; display: flex; align-items: center; padding: 0 8px 0 1px; }
.column-header.column-before { box-shadow: inset 2px 0 #376fe8; }
.column-header.column-after { box-shadow: inset -2px 0 #376fe8; }
.column-grip { width: 15px; height: 28px; flex: none; display: grid; place-items: center; color: #8d99a8; cursor: grab; }
.column-sort { min-width: 0; min-height: 28px; padding: 0 2px; border: 0; border-radius: 4px; background: transparent; color: inherit; display: inline-flex; align-items: center; gap: 3px; font: inherit; cursor: pointer; }
.column-sort span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.column-sort svg { flex: none; }
.column-sort:hover, .column-sort.sorted { color: #245fce; background: #eef4ff; }
.column-resize { position: absolute; z-index: 1; top: 0; right: -2px; bottom: 0; width: 7px; cursor: col-resize; touch-action: none; }
.column-resize::after { content: ''; display: block; width: 1px; height: 54%; margin: 9px auto 0; background: #dce2ea; }
.column-resize:hover::after, .column-resize:focus-visible::after { width: 2px; background: #376fe8; }
.title-column { min-width: 0; }
.group-header { min-height: 38px; padding: 0 20px; border-bottom: 1px solid #e5e9ef; background: #f8fafc; color: #4f5a69; display: flex; align-items: stretch; gap: 3px; }
.group-header:hover { background: #f1f5fb; }
.group-header.group-selected { background: #eef4ff; color: #245fce; }
.group-disclosure, .group-select { padding: 0 4px; border: 0; background: transparent; color: inherit; display: inline-flex; align-items: center; gap: 7px; text-align: left; cursor: pointer; }
.group-select { flex: 1; }
.group-disclosure:hover { color: #245fce; background: #e6efff; }
.group-header strong { font-size: 13px; font-weight: 650; }
.group-header em { min-width: 19px; height: 18px; padding: 0 5px; border-radius: 9px; background: #e7ebf1; color: #788290; display: inline-grid; place-items: center; font-size: 10px; font-style: normal; }
.group-color { width: 8px; height: 8px; border-radius: 2px; }
.task-table-row { position: relative; min-height: 52px; padding: 0 20px; border-bottom: 1px solid #edf0f3; background: #fff; color: #3f4957; font-size: 12px; cursor: grab; transition: background-color 120ms ease, box-shadow 120ms ease; }
.task-table-row:hover { background: #f8fafc; }
.task-table-row:not([draggable='true']) { cursor: default; }
.task-table-row:focus-visible { z-index: 1; outline: 2px solid #376fe8; outline-offset: -2px; }
.task-table-row.selected { background: #eef4ff; box-shadow: inset 3px 0 #376fe8; }
.task-table-row.done { color: #8a929d; }
.task-table-row.done .task-title-text { text-decoration: line-through; }
.task-table-row.filter-context { opacity: .58; }
.task-table-row.drop-before { box-shadow: inset 0 2px #376fe8; }
.task-table-row.drop-after { box-shadow: inset 0 -2px #376fe8; }
.task-table-row.drop-child { outline: 2px solid #8fb0eb; outline-offset: -2px; background: #f0f5ff; }
.task-title-cell { min-width: 0; display: flex; align-items: center; gap: 7px; padding-left: calc(var(--task-depth) * 20px); }
.disclosure-button, .disclosure-spacer { flex: none; width: 18px; height: 22px; padding: 0; border: 0; background: transparent; color: #8c96a3; display: grid; place-items: center; }
.disclosure-button { cursor: pointer; }
.disclosure-button:hover { color: #376fe8; }
.drag-handle { flex: none; color: #a3adbb; }
.drag-handle.drag-disabled { visibility: hidden; }
.completion-button { flex: none; width: 20px; height: 22px; padding: 0; border: 0; background: transparent; color: #8893a1; display: grid; place-items: center; cursor: pointer; }
.completion-button:hover { color: #376fe8; }
.task-title-text { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #313a47; }
.done .task-title-text { color: #8a929d; }
.subtask-mark { flex: none; padding: 2px 5px; border-radius: 3px; background: #f0f3f7; color: #8994a2; font-size: 10px; }
.table-cell { min-width: 0; padding-right: 6px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #6e7886; }
.cell-picker, .cell-picker :deep(.picker-trigger), .cell-date-button { width: 100%; }
.cell-picker :deep(.picker-trigger) { height: 28px; padding: 0; }
.cell-date-button { height: 28px; padding: 0 4px; border: 0; border-radius: 4px; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.cell-date-button:hover, .cell-picker :deep(.picker-trigger:hover) { background: #edf2f8; color: #2f66d6; }
.person-chip { max-width: 100%; box-sizing: border-box; padding: 4px 7px; border-radius: 14px; background: #f2f4f7; display: inline-flex; align-items: center; gap: 5px; color: #586473; }
.person-chip svg { flex: none; }
.person-chip > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.overdue { color: #b34b48; font-weight: 650; }
.status-chip { padding: 3px 7px; border-radius: 4px; background: #f0f3f7; color: #657181; font-size: 11px; }
.status-chip[data-status='doing'] { background: #eaf2ff; color: #2f64c8; }
.status-chip[data-status='paused'] { background: #fff3df; color: #93651e; }
.status-chip[data-status='pending_review'] { background: #eef8f2; color: #327855; }
.status-chip[data-status='done'] { background: #eef1f4; color: #808a97; }
.inline-create-row { min-height: 52px; max-width: 500px; box-sizing: border-box; padding: 7px 20px 7px calc(20px + var(--task-depth, 0) * 20px); border-bottom: 1px solid #edf0f3; background: #fbfdff; }
.group-create-row { min-height: 38px; padding: 0 20px 0 46px; border: 0; background: #fff; color: #9aa3af; display: inline-flex; align-items: center; gap: 5px; font: inherit; font-size: 12px; cursor: pointer; }
.group-create-row:hover { color: #376fe8; background: #f8fbff; }
.table-empty { min-height: 260px; display: grid; place-content: center; justify-items: center; gap: 8px; color: #9aa3af; }
.table-empty strong { color: #647080; font-size: 14px; }
.table-empty span { font-size: 12px; }
@media (max-width: 980px) {
  .table-toolbar { align-items: flex-start; flex-direction: column; }
  .table-count { align-self: flex-end; }
}
</style>
