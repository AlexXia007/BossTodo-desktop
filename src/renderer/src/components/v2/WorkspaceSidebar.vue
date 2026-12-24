<template>
  <aside class="sidebar">
    <div class="sidebar-scroll">
    <nav class="nav-groups" aria-label="事项导航">
      <div class="nav-group">
        <div class="nav-group-label">时间</div>
        <button v-for="item in primary" :key="item.id" type="button" :data-filter-dimension="'time'" :data-filter-value="item.id" :data-drop-category="timeDropCategory(item.id)" :class="{ active: isFilterActive('timeFilter', item.id) }" :aria-current="isFilterActive('timeFilter', item.id) ? 'page' : undefined" :aria-pressed="isFilterActive('timeFilter', item.id)" @click="chooseFilter('timeFilter', item.id)">
          <component :is="item.icon" :size="17" /><span>{{ item.label }}</span><small>{{ count(item.id) }}</small>
        </button>
      </div>
      <div v-if="responsibility.length" class="nav-group">
        <div class="nav-group-label">责任</div>
        <button v-for="item in responsibility" :key="item.id" type="button" data-filter-dimension="responsibility" :data-filter-value="item.id" :data-responsibility="`responsibility:${item.id}`" :data-drop-category="responsibilityDropCategory(item.id)" :class="{ active: isFilterActive('responsibilityFilter', item.id) }" :aria-pressed="isFilterActive('responsibilityFilter', item.id)" @click="chooseFilter('responsibilityFilter', item.id)">
          <component :is="item.icon" :size="17" /><span>{{ item.label }}</span><small>{{ store.responsibilityCounts[`responsibility:${item.id}`] || '' }}</small>
        </button>
      </div>
      <div v-if="layout.status" class="nav-group">
        <div class="nav-group-label">状态</div>
        <button v-for="item in status" :key="item.id" type="button" :data-filter-dimension="'status'" :data-filter-value="item.id" :data-drop-category="statusDropCategory(item.id)" :class="{ active: isFilterActive('statusFilter', item.id) }" :aria-pressed="isFilterActive('statusFilter', item.id)" @click="chooseFilter('statusFilter', item.id)">
          <component :is="item.icon" :size="17" /><span>{{ item.label }}</span><small>{{ count(item.id) }}</small>
        </button>
      </div>
    </nav>

    <div class="lists-block">
      <div class="lists-title"><span>分组</span><button type="button" title="新建任务分组" aria-label="新建任务分组" @click="showAdd = !showAdd"><Plus :size="16" /></button></div>
      <div v-if="showAdd" class="list-add"><input v-model="newListName" autofocus placeholder="任务分组名称" @keydown.enter="addList" /><button type="button" title="保存任务分组" aria-label="保存任务分组" @click="addList"><Check :size="15" /></button></div>
      <button v-for="list in visibleLists" :key="list.id" type="button" class="list-row" :class="{ active: isListActive(list.id) }" :aria-pressed="isListActive(list.id)" :data-list-filter="`list:${list.id}`" :data-drop-category="`list:${list.id}`" @click="chooseFilter('listFilter', `list:${list.id}`)">
        <span class="list-color" :style="{ background: list.id === 'inbox' ? '#939eaf' : list.color || '#9aa4b2' }" /><span>{{ list.id === 'inbox' ? '未分组' : list.name }}</span>
      </button>
    </div>

    <div class="nav-group archives">
      <button class="nav-group-label archive-toggle" type="button" :aria-expanded="archiveOpen" @pointerenter="openArchiveDuringDrag" @click="archiveOpen = !archiveOpen">
        <span>归档</span><ChevronDown :size="14" :class="{ rotated: archiveOpen }" />
      </button>
      <template v-if="archiveOpen">
        <button v-for="item in archive" :key="item.id" type="button" :data-drop-category="item.id" :class="{ active: store.section === 'tasks' && store.category === item.id }" :aria-current="store.section === 'tasks' && store.category === item.id ? 'page' : undefined" @click="chooseArchive(item.id)">
          <component :is="item.icon" :size="17" /><span>{{ item.label }}</span><small>{{ count(item.id) }}</small>
        </button>
      </template>
    </div>

    </div>
    <div v-if="dragActions.length" class="drag-actions">
      <span v-for="item in dragActions" :key="item.drop" :data-drop-category="item.drop">{{ item.label }}</span>
    </div>
    <div class="customize">
      <button type="button" popovertarget="sidebar-layout" class="layout-toggle">
        <SlidersHorizontal :size="15" />自定义导航
      </button>
      <div id="sidebar-layout" popover aria-label="自定义导航">
        <label><input v-model="layout.status" type="checkbox" />任务状态</label>
        <span class="layout-heading">更多责任视图</span>
        <label v-for="option in responsibilityOptions" :key="option.key">
          <input v-model="layout[option.key]" type="checkbox" />{{ option.label }}
        </label>
        <span class="layout-heading">时间快捷入口</span>
        <label v-for="option in timeOptions" :key="option.key">
          <input v-model="layout[option.key]" type="checkbox" />{{ option.label }}
        </label>
        <label class="days-option"><span>天数（含今天）</span><input v-model.number="layout.nextDays" type="number" min="1" max="90" step="1" aria-label="时间范围天数" /></label>
      </div>
    </div>
  </aside>
</template>

<script setup>
import { computed, ref, watch } from 'vue'
import {
  Archive, CalendarDays, Check, ChevronDown, Inbox, ListTodo,
  PlayCircle, Plus, SlidersHorizontal, Sun, Sunrise, Trash2, UserRound, Send, SquarePen
} from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import { customTimeFilterRange } from '@/utils/time-filter'

const props = defineProps({ hasActiveFilters: Boolean })
const emit = defineEmits(['clear-filters'])
const store = useBossStore()
const api = window.bosstodo
const showAdd = ref(false)
const archiveOpen = ref(false)
const newListName = ref('')
const responsibilityOptions = [
  { key: 'owners', label: '我负责、我分配' },
  { key: 'moreOwners', label: '我创建' }
]
const nextDays = computed(() => Number.isInteger(layout.value.nextDays) && layout.value.nextDays >= 1 && layout.value.nextDays <= 90 ? layout.value.nextDays : 3)
const timeOptions = computed(() => [
  { key: 'yesterday', label: '昨天', id: 'day:-1', icon: CalendarDays },
  { key: 'dayAfterTomorrow', label: '后天', id: 'day:2', icon: CalendarDays },
  { key: 'next', label: `${nextDays.value} 天内`, id: `next:${nextDays.value}`, icon: CalendarDays }
])
const layoutKey = 'bosstodo:sidebar-layout:v1'
const layout = ref({ status: false, owners: true, moreOwners: false, yesterday: false, dayAfterTomorrow: false, next: false, nextDays: 3 })
try {
  const saved = JSON.parse(localStorage.getItem(layoutKey))
  for (const key of ['status', 'owners', 'moreOwners', 'yesterday', 'dayAfterTomorrow', 'next']) {
    if (typeof saved?.[key] === 'boolean') layout.value[key] = saved[key]
  }
  if (Number.isInteger(saved?.nextDays) && saved.nextDays >= 1 && saved.nextDays <= 90) layout.value.nextDays = saved.nextDays
} catch { /* Use the default layout when storage is unavailable. */ }
watch(layout, value => {
  try { localStorage.setItem(layoutKey, JSON.stringify(value)) } catch { /* Keep the layout in memory. */ }
}, { deep: true })

const primary = computed(() => [
  { id: 'unscheduled', label: '收集箱', icon: Inbox },
  { id: 'today', label: '今天', icon: Sun },
  { id: 'tomorrow', label: '明天', icon: Sunrise },
  ...timeOptions.value.filter(item => layout.value[item.key]),
  { id: 'recent7', label: '最近 7 天', icon: CalendarDays },
  { id: 'all', label: '全部', icon: ListTodo }
])
const status = [
  { id: 'todo', label: '待办中', icon: ListTodo },
  { id: 'doing', label: '进行中', icon: PlayCircle },
  { id: 'done', label: '已完成', icon: Check }
]
const ownerOptions = [
  { id: 'mine', label: '我负责', icon: UserRound, group: 'owners' },
  { id: 'assigned', label: '我分配', icon: Send, group: 'owners' },
  { id: 'created', label: '我创建', icon: SquarePen, group: 'moreOwners' }
]
const responsibility = computed(() => ownerOptions.filter(item => layout.value[item.group]))
// Keep hidden shortcuts available as drop targets without moving the normal navigation rows.
const dragActions = computed(() => [
  ...ownerOptions.filter(item => !layout.value[item.group] && responsibilityDropCategory(item.id))
    .map(item => ({ label: item.label, drop: responsibilityDropCategory(item.id) })),
  ...(layout.value.status ? [] : status.map(item => ({ label: item.label, drop: statusDropCategory(item.id) })))
])
const archive = [
  { id: 'abandoned', label: '已放弃', icon: Archive },
  { id: 'trash', label: '垃圾箱', icon: Trash2 }
]
const visibleLists = computed(() => {
  const lists = store.lists.some((list) => list.id === 'inbox')
    ? store.lists
    : [{ id: 'inbox', name: '收集箱', color: '#9aa4b2' }, ...store.lists]
  return [...lists].sort((a, b) => a.id === 'inbox' ? -1 : b.id === 'inbox' ? 1 : a.name.localeCompare(b.name, 'zh-CN'))
})

const inTasks = computed(() => store.section === 'tasks' && store.category === 'all')
function isFilterActive(key, value) {
  if (value === 'all') return inTasks.value && !props.hasActiveFilters
  return inTasks.value && store[key] === value
}
function isListActive(id) {
  return inTasks.value && store.selectedListId === id
}
function chooseFilter(key, value) {
  const active = isFilterActive(key, value)
  store.section = 'tasks'
  store.category = 'all'
  if (value === 'all') emit('clear-filters')
  else store[key] = active ? 'all' : value
  store.selectedTaskId = null
}
function chooseArchive(id) {
  emit('clear-filters')
  store.section = 'tasks'
  store.category = id
  store.selectedTaskId = null
}
function openArchiveDuringDrag() {
  if (document.body.classList.contains('task-pointer-dragging')) archiveOpen.value = true
}
function timeDropCategory(id) {
  return ({ today: 'today', tomorrow: 'tomorrow', recent7: 'recent7', unscheduled: 'inbox' })[id]
}
function statusDropCategory(id) {
  return ({ todo: 'planned', doing: 'doing', done: 'done' })[id]
}
function responsibilityDropCategory(id) {
  return ['mine', 'assigned'].includes(id) ? `responsibility:${id}` : undefined
}
function count(id) {
  const customRange = customTimeFilterRange(id)
  if (customRange) {
    const active = store.tasks.filter(task => !task.isDeleted && !task.isAbandoned && task.status !== 'done')
    return active.filter(task => {
      const due = task.dueAt ? new Date(task.dueAt) : null
      return due && due >= customRange.start && due <= customRange.end
    }).length || ''
  }
  const value = store.counts[({ recent7: 'week', todo: 'planned', done: 'completed', unscheduled: 'inbox' })[id] || id]
  return value === 0 ? '' : value
}
async function addList() {
  if (!newListName.value.trim()) return
  const list = await api.lists.save({ name: newListName.value.trim() })
  newListName.value = ''
  showAdd.value = false
  await store.load()
  chooseFilter('listFilter', `list:${list.id}`)
}
</script>

<style scoped>
.sidebar { anchor-name: --task-sidebar; width: 224px; min-width: 176px; height: 100%; background: #f5f7fa; border-right: 1px solid #e3e7ed; display: flex; flex-direction: column; padding: 8px 10px; color: #384454; transition: width 80ms ease; }
.nav-groups { display: grid; }
.sidebar-scroll { flex: 1; min-height: 0; overflow-y: auto; }
.nav-group, .lists-block { display: grid; gap: 2px; padding: 7px 0; grid-template-columns: minmax(0, 1fr); }
.nav-group-label, .lists-title { padding: 0 10px; display: flex; align-items: center; justify-content: space-between; color: #68768b; font-size: 12px; font-weight: 600; height: 28px; }
.archive-toggle { width: 100%; min-height: 24px; padding: 0 9px; border: 0; background: transparent; display: flex; align-items: center; justify-content: space-between; text-align: left; cursor: pointer; }
.archive-toggle svg { transition: transform 140ms ease; }
.archive-toggle svg.rotated { transform: rotate(180deg); }
.sidebar button { border: 0; border-radius: 6px; background: transparent; }
.nav-group button:where(:not(.archive-toggle)), .list-row { width: 100%; height: 34px; color: inherit; display: grid; grid-template-columns: 18px minmax(0, 1fr) auto; align-items: center; gap: 10px; padding: 0 10px; text-align: left; font-size: 13px; }
.sidebar button:hover { background: #e9edf3; }
.sidebar button:focus-visible { outline-offset: -2px; }
.sidebar button.active { background: #e1ebff; color: #2259bc; font-weight: 600; }
.sidebar button:not(.active) :deep(svg) { color: #68768b; }
button small { color: #707e92; font-size: 12px; font-variant-numeric: tabular-nums; }
button.active small { color: inherit; }
.lists-title button { width: 26px; height: 26px; border: 0; background: transparent; color: #737c88; display: grid; place-items: center; cursor: pointer; }
.list-row { grid-template-columns: 18px minmax(0, 1fr); }
.list-row > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.list-color { width: 8px; height: 8px; border-radius: 50%; justify-self: center; }
.list-add { display: grid; grid-template-columns: 1fr 28px; gap: 4px; padding: 4px; }
.list-add input { min-width: 0; height: 30px; border: 1px solid #ccd3dc; border-radius: 4px; padding: 0 7px; outline: 0; user-select: text; }
.list-add button { color: #376fe8; background: #e1ebff; display: grid; place-items: center; }
.customize { padding-top: 6px; border-top: 1px solid #e0e5ed; }
.layout-toggle { anchor-name: --sidebar-layout; width: 100%; display: flex; align-items: center; gap: 10px; height: 34px; color: #606f83; font-size: 12px; padding: 0 11px; }
#sidebar-layout { position: fixed; position-anchor: --sidebar-layout; inset: auto; left: anchor(left); bottom: calc(anchor(top) + 6px); min-width: 174px; margin: 0; padding: 6px; border: 1px solid #dce2e9; border-radius: 8px; color: #384454; box-shadow: 0 6px 20px #22334a1c; }
#sidebar-layout label { display: flex; gap: 10px; padding: 9px; align-items: center; font-size: 13px; border-radius: 5px; cursor: pointer; }
#sidebar-layout .layout-heading { display: block; padding: 6px 9px 2px; color: #7b8798; font-size: 11px; }
#sidebar-layout label:hover { background: #f2f5fa; }
#sidebar-layout input { margin: 0; accent-color: #376fe8; cursor: pointer; }
#sidebar-layout .days-option { justify-content: space-between; color: #637085; font-size: 12px; }
#sidebar-layout input[type=number] { width: 55px; padding: 3px; border: 1px solid #cbd4df; border-radius: 4px; color: #384454; }
.drag-actions { display: none; grid-template-columns: 1fr 1fr; gap: 4px; padding: 6px 0; font-size: 12px; text-align: center; }
body.task-pointer-dragging .drag-actions { display: grid; }
body.task-pointer-dragging .customize { display: none; }
:global(body:has(.sidebar:hover) .task-drag-ghost) { left: anchor-size(--task-sidebar width, 224px); }
.drag-actions span { line-height: 32px; border-radius: 5px; background: #e9edf3; }
.sidebar [data-drop-category].sidebar-drop-target { background: #dce8ff; color: #245fce; box-shadow: inset 3px 0 #376fe8; }
</style>
