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
      <div class="nav-group">
        <div class="nav-group-label">责任</div>
        <button v-for="item in responsibility" :key="item.id" type="button" :data-filter-dimension="'responsibility'" :data-filter-value="item.id" :data-responsibility="`responsibility:${item.id}`" :data-drop-category="responsibilityDropCategory(item.id)" :class="{ active: isFilterActive('responsibilityFilter', item.id) }" :aria-pressed="isFilterActive('responsibilityFilter', item.id)" @click="chooseFilter('responsibilityFilter', item.id)">
          <component :is="item.icon" :size="17" /><span>{{ item.label }}</span><small>{{ store.responsibilityCounts[`responsibility:${item.id}`] || '' }}</small>
        </button>
      </div>
      <div class="nav-group">
        <div class="nav-group-label">状态</div>
        <button v-for="item in status" :key="item.id" type="button" :data-filter-dimension="'status'" :data-filter-value="item.id" :data-drop-category="statusDropCategory(item.id)" :class="{ active: isFilterActive('statusFilter', item.id) }" :aria-pressed="isFilterActive('statusFilter', item.id)" @click="chooseFilter('statusFilter', item.id)">
          <component :is="item.icon" :size="17" /><span>{{ item.label }}</span><small>{{ count(item.id) }}</small>
        </button>
      </div>
    </nav>

    <div class="lists-block">
      <div class="lists-title"><span>分组</span><button type="button" title="新建任务分组" aria-label="新建任务分组" @click="showAdd = !showAdd"><Plus :size="16" /></button></div>
      <div v-if="showAdd" class="list-add"><input v-model="newListName" autofocus placeholder="任务分组名称" @keydown.enter="addList" /><button type="button" title="保存任务分组" aria-label="保存任务分组" @click="addList"><Check :size="15" /></button></div>
      <button type="button" class="list-row all-lists-row" :class="{ active: isListActive('all') }" :aria-current="isListActive('all') ? 'page' : undefined" data-list-filter="all" @click="chooseList('all')">
        <ListTodo :size="15" /><span>全部</span>
      </button>
      <button v-for="list in visibleLists" :key="list.id" type="button" class="list-row" :class="{ active: isListActive(list.id) }" :aria-current="isListActive(list.id) ? 'page' : undefined" :data-list-filter="`list:${list.id}`" :data-drop-category="`list:${list.id}`" @click="chooseList(list.id)">
        <span class="list-color" :style="{ background: list.color || '#9aa4b2' }" /><span>{{ list.id === 'inbox' ? '收集箱' : list.name }}</span>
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
  </aside>
</template>

<script setup>
import { computed, ref } from 'vue'
import {
  Archive, CalendarDays, Check, ChevronDown, CirclePause, Inbox, ListTodo,
  PlayCircle, Plus, Sun, Sunrise, Trash2, UserRound, Send, SquarePen
} from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'

const store = useBossStore()
const api = window.bosstodo
const showAdd = ref(false)
const archiveOpen = ref(false)
const newListName = ref('')
const primary = [
  { id: 'unscheduled', label: '收集箱', icon: Inbox },
  { id: 'all', label: '全部', icon: ListTodo },
  { id: 'today', label: '今天', icon: Sun },
  { id: 'tomorrow', label: '明天', icon: Sunrise },
  { id: 'recent7', label: '最近 7 天', icon: CalendarDays }
]
const status = [
  { id: 'all', label: '全部', icon: ListTodo },
  { id: 'todo', label: '待办中', icon: ListTodo },
  { id: 'doing', label: '进行中', icon: PlayCircle },
  { id: 'paused', label: '已暂停', icon: CirclePause },
  { id: 'done', label: '已完成', icon: Check }
]
const responsibility = [
  { id: 'all', label: '全部', icon: ListTodo },
  { id: 'mine', label: '我负责', icon: UserRound },
  { id: 'assigned', label: '我分配', icon: Send },
  { id: 'created', label: '我创建', icon: SquarePen },
  { id: 'unassigned', label: '待安排', icon: UserRound }
]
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

function isFilterActive(key, value) {
  return store.section === 'tasks' && store[key] === value
}
function isListActive(id) {
  return store.section === 'tasks' && (id === 'all' ? store.listFilter === 'all' : store.selectedListId === id)
}
function chooseFilter(key, value) {
  store.section = 'tasks'
  store.category = 'all'
  store[key] = value
  store.selectedTaskId = null
}
function chooseList(id) {
  store.section = 'tasks'
  store.category = 'all'
  store.listFilter = id === 'all' ? 'all' : `list:${id}`
  store.selectedTaskId = null
}
function chooseArchive(id) {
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
  return ({ todo: 'planned', doing: 'doing', paused: 'paused', done: 'done' })[id]
}
function responsibilityDropCategory(id) {
  return ['mine', 'assigned', 'unassigned'].includes(id) ? `responsibility:${id}` : undefined
}
function count(id) {
  const value = ({ recent7: store.counts.week, planned: store.counts.planned, todo: store.counts.planned, unscheduled: store.counts.inbox }[id] ?? store.counts[id] ?? '')
  return value === 0 ? '' : value
}
async function addList() {
  if (!newListName.value.trim()) return
  const list = await api.lists.save({ name: newListName.value.trim() })
  newListName.value = ''
  showAdd.value = false
  await store.load()
  chooseList(list.id)
}
</script>

<style scoped>
.sidebar { width: 224px; min-width: 176px; height: 100%; box-sizing: border-box; background: #eef0f3; border-right: 1px solid #d8dde3; display: flex; flex-direction: column; padding: 7px 10px 6px; color: #3c4450; transition: width 80ms ease; }
.nav-groups { display: grid; }
.sidebar-scroll { flex: 1; min-height: 0; overflow-y: auto; }
.nav-group { padding: 4px 0 5px; border-bottom: 1px solid #d8dde3; display: grid; gap: 1px; }
.nav-group-label { padding: 0 9px 3px; color: #596371; font-size: 11px; font-weight: 650; }
.archive-toggle { width: 100%; min-height: 24px; padding: 0 9px; border: 0; background: transparent; display: flex; align-items: center; justify-content: space-between; text-align: left; cursor: pointer; }
.archive-toggle svg { transition: transform 140ms ease; }
.archive-toggle svg.rotated { transform: rotate(180deg); }
.nav-group button:not(.archive-toggle), .list-row { width: 100%; height: 26px; border: 0; border-left: 3px solid transparent; border-radius: 5px; background: transparent; color: inherit; display: grid; grid-template-columns: 20px minmax(0, 1fr) auto; align-items: center; gap: 7px; padding: 0 9px 0 6px; text-align: left; font-size: 12px; cursor: pointer; }
button:hover { background: rgba(255,255,255,.68); }
button.active { background: #fff; color: #235fcf; box-shadow: 0 1px 2px rgba(40,50,65,.06); }
.nav-groups button.active, .list-row.active { border-left-color: #376fe8; background: #f7faff; }
:global(body.task-pointer-dragging) button.sidebar-drop-target { background: #dce8ff; color: #245fce; box-shadow: inset 3px 0 #376fe8; }
button small { color: #9299a4; font-size: 11px; font-variant-numeric: tabular-nums; }
.lists-block { padding: 4px 0; }
.lists-title { height: 26px; padding: 0 7px 0 9px; display: flex; align-items: center; justify-content: space-between; color: #596371; font-size: 11px; font-weight: 600; }
.lists-title button { width: 26px; height: 26px; border: 0; background: transparent; color: #737c88; display: grid; place-items: center; cursor: pointer; }
.list-row { grid-template-columns: 13px minmax(0, 1fr); }
.list-row > span:last-child { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.list-color { width: 8px; height: 8px; border-radius: 2px; }
.list-add { display: grid; grid-template-columns: 1fr 28px; gap: 4px; padding: 4px; }
.list-add input { min-width: 0; height: 30px; border: 1px solid #ccd3dc; border-radius: 4px; padding: 0 7px; outline: 0; user-select: text; }
.list-add button { border: 0; border-radius: 4px; color: #fff; background: #376fe8; display: grid; place-items: center; cursor: pointer; }
</style>
