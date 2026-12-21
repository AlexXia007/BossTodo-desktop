<template>
  <div ref="menuEl" class="task-context-menu" :class="{ 'is-hidden': showScheduleEditor }" :style="menuStyle" @mousedown.stop>
    <div class="menu-label">日期</div>
    <div class="date-row">
      <button v-for="item in dateActions" :key="item.id" type="button" :title="item.label" :aria-label="item.label" @click="runDate(item.id)">
        <component :is="item.icon" :size="16" />
        <small v-if="item.badge">{{ item.badge }}</small>
      </button>
    </div>
    <div class="menu-sep" />
    <button type="button" @click="toggleChildInput"><ListTree :size="15" />添加子任务</button>
    <div v-if="showChildInput" class="child-quick-entry">
      <QuickTaskEntry placeholder="子任务标题" @submit="addChild" />
    </div>
    <button
      ref="linkBtn"
      type="button"
      class="has-sub"
      :class="{ open: showLinkPicker }"
      @click="toggleLinkPicker"
    >
      <Link2 :size="15" />关联子任务
      <ChevronRight :size="14" />
    </button>
    <button type="button" @click="togglePin"><Pin :size="15" />{{ task?.isPinned ? '取消置顶' : '置顶' }}</button>
    <button type="button" @click="requestDangerousAction('abandon')"><CircleSlash2 :size="15" />放弃</button>
    <div class="menu-sep" />
    <button type="button" :disabled="task?.status === 'done'" @click="startFocus"><Timer :size="15" />开始专注</button>
    <div class="menu-sep" />
    <button type="button" @click="duplicateTask"><Copy :size="15" />创建副本</button>
    <button type="button" @click="copyLink"><Link :size="15" />复制链接</button>
    <div class="menu-sep" />
    <button type="button" class="danger" @click="requestDangerousAction('delete')"><Trash2 :size="15" />删除</button>
    <div v-if="pendingDangerAction" class="menu-confirm" role="alertdialog" aria-live="polite">
      <strong>{{ pendingDangerAction === 'delete' ? '移入垃圾箱？' : '放弃这项任务？' }}</strong>
      <span>{{ pendingDangerAction === 'delete' ? '任务仍可从垃圾箱恢复。' : '任务会离开常用任务列表，但不会删除记录。' }}</span>
      <div>
        <button type="button" @click="cancelDangerousAction">取消</button>
        <button type="button" class="danger" @click="confirmDangerousAction">确认{{ pendingDangerAction === 'delete' ? '移入垃圾箱' : '放弃' }}</button>
      </div>
    </div>
    <p v-if="error" class="menu-error">{{ error }}</p>
  </div>
  <Teleport to="body">
    <div
      v-if="showLinkPicker"
      ref="submenuEl"
      class="task-context-submenu"
      :style="submenuStyle"
      @mousedown.stop
    >
      <input v-model="linkQuery" placeholder="搜索现有事项">
      <div class="link-list">
        <button
          v-for="item in linkOptions"
          :key="item.id"
          type="button"
          class="link-option"
          @click="linkChild(item.id)"
        >{{ item.title }}</button>
        <p v-if="!linkOptions.length">没有可关联的事项</p>
      </div>
    </div>
  </Teleport>
  <ScheduleEditor
    v-if="showScheduleEditor"
    :task="task"
    placement="context"
    :anchor="scheduleAnchor"
    @save="saveScheduleFromEditor"
    @clear="clearScheduleFromEditor"
    @close="closeScheduleEditor"
  />
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import {
  CalendarDays, CalendarPlus, ChevronRight, CircleSlash2, Copy, Link, Link2, ListTree,
  Pin, Sun, Sunrise, Timer, Trash2, X
} from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import ScheduleEditor from './ScheduleEditor.vue'
import QuickTaskEntry from './QuickTaskEntry.vue'

const store = useBossStore()
const menuEl = ref(null)
const linkBtn = ref(null)
const submenuEl = ref(null)
const showScheduleEditor = ref(false)
const scheduleAnchor = ref(null)
const showChildInput = ref(false)
const showLinkPicker = ref(false)
const linkQuery = ref('')
const submenuStyle = ref({})
const menuStyle = ref({ left: '8px', top: '8px' })
const ignoreOutsideClick = ref(false)
const error = ref('')
const pendingDangerAction = ref('')
let menuResizeObserver = null
const task = computed(() => store.tasks.find((item) => item.id === store.taskMenu?.taskId) || null)
const dateActions = [
  { id: 'today', label: '今天', icon: Sun },
  { id: 'tomorrow', label: '明天', icon: Sunrise },
  { id: 'next-week', label: '下周', icon: CalendarPlus, badge: '+7' },
  { id: 'pick', label: '选择日期', icon: CalendarDays },
  { id: 'clear', label: '清除日期', icon: X }
]
const descendantIds = computed(() => {
  if (!task.value) return new Set()
  const ids = new Set([task.value.id])
  const walk = (parentId) => {
    store.tasks.filter((item) => item.parentTaskId === parentId && !item.isDeleted).forEach((child) => {
      ids.add(child.id)
      walk(child.id)
    })
  }
  walk(task.value.id)
  return ids
})
const linkOptions = computed(() => {
  const query = linkQuery.value.trim().toLocaleLowerCase('zh-CN')
  return store.tasks.filter((item) => {
    if (item.isDeleted || item.isAbandoned || item.status === 'done') return false
    if (descendantIds.value.has(item.id)) return false
    if (item.parentTaskId === task.value?.id) return false
    if (!query) return true
    return String(item.title || '').toLocaleLowerCase('zh-CN').includes(query)
  })
})
function isSameDay(left, right) {
  return left.getFullYear() === right.getFullYear()
    && left.getMonth() === right.getMonth()
    && left.getDate() === right.getDate()
}

async function placeMenu() {
  await nextTick()
  const anchor = store.taskMenu
  const menu = menuEl.value?.getBoundingClientRect()
  if (!anchor || !menu) return
  let left = Number(anchor.x || 0) + 6
  let top = Number(anchor.y || 0) + 6
  if (left + menu.width > window.innerWidth - 8) left = Number(anchor.x || 0) - menu.width - 6
  if (top + menu.height > window.innerHeight - 8) top = Number(anchor.y || 0) - menu.height - 6
  menuStyle.value = {
    left: `${Math.max(8, Math.min(left, window.innerWidth - menu.width - 8))}px`,
    top: `${Math.max(8, Math.min(top, window.innerHeight - menu.height - 8))}px`
  }
}
function syncPickerFromTask() {
  const source = scheduleStart()
  pickerDate.value = new Date(source.getFullYear(), source.getMonth(), source.getDate())
  pickerYear.value = source.getFullYear()
  pickerMonth.value = source.getMonth()
  pickerHour.value = (task.value?.dueAt || isTimeRange.value) ? source.getHours() : 9
  pickerMinute.value = (task.value?.dueAt || isTimeRange.value) ? source.getMinutes() : 0
}
function shiftMonth(offset) {
  const next = new Date(pickerYear.value, pickerMonth.value + offset, 1)
  pickerYear.value = next.getFullYear()
  pickerMonth.value = next.getMonth()
}
function selectPickerDate(date) {
  pickerDate.value = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  pickerYear.value = date.getFullYear()
  pickerMonth.value = date.getMonth()
}
function selectToday() {
  selectPickerDate(new Date())
}
async function updateSchedule(patch) {
  if (!task.value) return
  error.value = ''
  try {
    await window.bosstodo.tasks.update(task.value.id, patch)
    await store.load()
    store.closeTaskMenu()
  } catch (err) {
    error.value = err.message || '更新时间失败'
  }
}
async function shiftSchedule(options) {
  if (!task.value) return
  error.value = ''
  try {
    await window.bosstodo.tasks.shiftSchedule(task.value.id, options)
    await store.load()
    store.closeTaskMenu()
  } catch (err) {
    error.value = err.message || '调整事项时间失败'
  }
}
async function openDatePicker() {
  showLinkPicker.value = false
  showChildInput.value = false
  const rect = menuEl.value?.getBoundingClientRect()
  scheduleAnchor.value = rect
    ? { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
    : null
  showScheduleEditor.value = true
  ignoreOutsideClick.value = true
}
async function runDate(id) {
  if (id === 'today') return shiftSchedule({ targetDate: new Date().toISOString() })
  if (id === 'tomorrow') {
    const target = new Date()
    target.setDate(target.getDate() + 1)
    return shiftSchedule({ targetDate: target.toISOString() })
  }
  if (id === 'next-week') return shiftSchedule({ days: 7 })
  if (id === 'clear') return updateSchedule({
    scheduleMode: 'none',
    dueAt: null,
    startAt: null,
    endAt: null,
    reminders: [],
    repeatRule: null
  })
  if (id === 'pick') return openDatePicker()
}

async function saveScheduleFromEditor(payload) {
    showScheduleEditor.value = false
  ignoreOutsideClick.value = false
  await updateSchedule(payload)
}

async function clearScheduleFromEditor() {
  showScheduleEditor.value = false
  ignoreOutsideClick.value = false
  await updateSchedule({
    scheduleMode: 'none',
    dueAt: null,
    startAt: null,
    endAt: null,
    reminders: [],
    repeatRule: null
  })
}

function closeScheduleEditor() {
  showScheduleEditor.value = false
  ignoreOutsideClick.value = false
}
function toggleChildInput() {
  showChildInput.value = !showChildInput.value
  showLinkPicker.value = false
}
async function addChild(payload, done) {
  if (!task.value) return done(new Error('未找到主事项'))
  error.value = ''
  try {
    await window.bosstodo.tasks.create({ ...payload, parentTaskId: task.value.id, listId: task.value.listId })
    await store.load()
    done()
    store.closeTaskMenu()
  } catch (err) {
    error.value = err.message || '添加子任务失败'
    done(err)
  }
}
function placeSubmenu() {
  const menu = menuEl.value?.getBoundingClientRect()
  const button = linkBtn.value?.getBoundingClientRect()
  const panel = submenuEl.value?.getBoundingClientRect()
  if (!menu || !button) return
  const width = panel?.width || 240
  const height = panel?.height || 280
  let left = menu.right + 6
  if (left + width > window.innerWidth - 8) left = menu.left - width - 6
  let top = button.top
  if (top + height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - height - 8)
  if (top < 8) top = 8
  submenuStyle.value = { left: left + 'px', top: top + 'px' }
}
async function toggleLinkPicker() {
  showLinkPicker.value = !showLinkPicker.value
  showChildInput.value = false
  if (!showLinkPicker.value) return
  await nextTick()
  placeSubmenu()
  await nextTick()
  placeSubmenu()
}
async function linkChild(taskId) {
  if (!task.value) return
  const siblings = store.tasks.filter((item) => item.parentTaskId === task.value.id && !item.isDeleted).sort((a, b) => a.sortOrder - b.sortOrder).map((item) => item.id)
  error.value = ''
  try {
    await store.moveTask({ taskId, parentTaskId: task.value.id, listId: task.value.listId, orderedIds: [...siblings, taskId] })
    store.closeTaskMenu()
  } catch (err) {
    error.value = err.message || '关联子任务失败'
  }
}
async function togglePin() {
  if (!task.value) return
  const nextPinned = !task.value.isPinned
  const parentTaskId = task.value.parentTaskId || null
  const listId = task.value.listId
  const siblings = store.tasks
    .filter((item) => !item.isDeleted && item.parentTaskId === parentTaskId && item.listId === listId)
    .sort((a, b) => Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned)) || a.sortOrder - b.sortOrder)
  const others = siblings.filter((item) => item.id !== task.value.id)
  const pinned = others.filter((item) => item.isPinned).map((item) => item.id)
  const unpinned = others.filter((item) => !item.isPinned).map((item) => item.id)
  const orderedIds = nextPinned
    ? [task.value.id, ...pinned, ...unpinned]
    : [...pinned, ...unpinned, task.value.id]
  error.value = ''
  try {
    await window.bosstodo.tasks.update(task.value.id, { isPinned: nextPinned })
    await store.moveTask({ taskId: task.value.id, parentTaskId, listId, orderedIds })
    store.closeTaskMenu()
  } catch (err) {
    error.value = err.message || '置顶失败'
  }
}
async function abandonTask() {
  if (!task.value) return
  try {
    await window.bosstodo.tasks.abandon(task.value.id)
    await store.load()
    store.closeTaskMenu()
  } catch (err) {
    error.value = err.message || '放弃失败，请重试'
  }
}
function requestDangerousAction(action) {
  pendingDangerAction.value = action
  error.value = ''
}
function cancelDangerousAction() {
  pendingDangerAction.value = ''
}
async function confirmDangerousAction() {
  const action = pendingDangerAction.value
  if (!action) return
  pendingDangerAction.value = ''
  if (action === 'delete') await deleteTask()
  else await abandonTask()
}
async function startFocus() {
  if (!task.value || task.value.status === 'done') return
  if (task.value.status !== 'doing') await window.bosstodo.tasks.start(task.value.id)
  await store.load()
  store.startPomodoro(task.value.id)
}
async function duplicateTask() {
  if (!task.value) return
  error.value = ''
  try {
    await window.bosstodo.tasks.create({
      title: task.value.title + ' 副本',
      detail: task.value.detail,
      detailMode: task.value.detailMode,
      detailItems: task.value.detailItems,
      parentTaskId: task.value.parentTaskId,
      listId: task.value.listId,
      scheduleMode: task.value.scheduleMode,
      dueAt: task.value.dueAt,
      startAt: task.value.startAt,
      endAt: task.value.endAt,
      reminders: (task.value.reminders || [])
        .filter((item) => item.status === 'scheduled')
        .map((item) => ({
          rule: item.rule ? JSON.parse(JSON.stringify(item.rule)) : undefined,
          remindAt: item.remindAt,
          kind: item.kind,
          message: item.message,
          reason: item.reason,
          nextAction: item.nextAction,
          suggestedFollowups: item.suggestedFollowups
        })),
      repeatRule: task.value.repeatRule ? JSON.parse(JSON.stringify(task.value.repeatRule)) : null,
      ownerType: task.value.ownerType,
      ownerContactId: task.value.ownerContactId,
      expectedResult: task.value.expectedResult
    })
    await store.load()
    store.closeTaskMenu()
  } catch (err) {
    error.value = err.message || '创建副本失败'
  }
}
async function copyLink() {
  if (!task.value) return
  const link = 'bosstodo://task/' + task.value.id
  await window.bosstodo.clipboard.writeText(link)
  store.closeTaskMenu()
}
async function deleteTask() {
  if (!task.value) return
  try {
    await window.bosstodo.tasks.delete(task.value.id)
    if (store.selectedTaskId === task.value.id) store.selectedTaskId = null
    await store.load()
    store.closeTaskMenu()
  } catch (err) {
    error.value = err.message || '移入垃圾箱失败，请重试'
  }
}
function onKey(event) { if (event.key === 'Escape') store.closeTaskMenu() }
function onMouseDown(event) {
  if (event.target.closest('.task-context-menu, .task-context-submenu, .task-date-picker, .schedule-layer')) return
  showScheduleEditor.value = false
  ignoreOutsideClick.value = false
  store.closeTaskMenu()
}
onMounted(() => {
  window.addEventListener('keydown', onKey)
  window.addEventListener('mousedown', onMouseDown, true)
  window.addEventListener('resize', placeMenu)
  menuResizeObserver = new ResizeObserver(placeMenu)
  if (menuEl.value) menuResizeObserver.observe(menuEl.value)
  placeMenu()
})
onBeforeUnmount(() => {
  menuResizeObserver?.disconnect()
  window.removeEventListener('keydown', onKey)
  window.removeEventListener('mousedown', onMouseDown, true)
  window.removeEventListener('resize', placeMenu)
})

watch(() => store.taskMenu, () => {
  placeMenu()
}, { deep: true })
</script>

<style scoped>
.task-context-menu { position: fixed; z-index: 240; width: 236px; max-height: calc(100vh - 16px); overflow-y: auto; box-sizing: border-box; padding: 8px; border: 1px solid #dce3ed; border-radius: 8px; background: #fff; box-shadow: 0 16px 36px rgba(28,40,58,.16); color: #3a4450; transition: opacity 120ms ease, transform 120ms ease; }
.task-context-menu.is-hidden { opacity: 0; transform: scale(.98); pointer-events: none; }
.menu-label { padding: 4px 8px 6px; color: #8a929d; font-size: 11px; }
.date-row { display: grid; grid-template-columns: repeat(5, 1fr); gap: 4px; padding: 0 4px 6px; }
.date-row button { position: relative; height: 32px; border: 1px solid transparent; border-radius: 6px; background: #f4f6f8; color: #4d5968; display: grid; place-items: center; }
.date-row button:hover { border-color: #9eb7e8; color: #245fce; background: #eef4ff; }
.date-row small { position: absolute; right: 2px; bottom: 1px; color: #376fe8; font-size: 8px; font-weight: 700; }
.hidden-date { position: absolute; width: 1px; height: 1px; opacity: 0; pointer-events: none; }
.menu-sep { height: 1px; margin: 5px 4px; background: #e6ebf1; }
.task-context-menu > button { width: 100%; height: 32px; border: 0; border-radius: 5px; background: transparent; color: inherit; display: grid; grid-template-columns: 18px 1fr; align-items: center; gap: 8px; padding: 0 8px; text-align: left; font-size: 13px; }
.task-context-menu > button.has-sub { grid-template-columns: 18px 1fr 14px; }
.task-context-menu > button.has-sub.open { background: #eef4ff; color: #245fce; }
.task-context-menu > button:hover { background: #f3f6fb; color: #245fce; }
.task-context-menu > button:disabled { opacity: .45; }
.task-context-menu > button.danger { color: #c2413b; }
.task-context-menu > button.danger:hover { background: #fff1f0; color: #b42318; }
.child-quick-entry { padding: 4px; border: 1px solid #e3e8ef; border-radius: 5px; margin: 4px 0; }
.menu-confirm { margin: 5px 4px 2px; padding: 9px; border: 1px solid #e7c8c5; border-radius: 6px; background: #fffafa; display: grid; gap: 4px; }
.menu-confirm strong { color: #6e3633; font-size: 12px; }
.menu-confirm span { color: #8a6663; font-size: 11px; line-height: 1.4; }
.menu-confirm > div { display: flex; justify-content: flex-end; gap: 5px; padding-top: 3px; }
.menu-confirm > div button { min-height: 27px; padding: 0 8px; border: 0; border-radius: 4px; background: #f1f3f5; color: #596575; font-size: 11px; cursor: pointer; }
.menu-confirm > div button.danger { background: #fff0ef; color: #b42318; }
.menu-error { margin: 0; padding: 2px 8px 6px; color: #a15b35; font-size: 11px; }
</style>

<style>
.task-context-submenu { position: fixed; z-index: 241; width: 240px; max-height: 320px; padding: 8px; border: 1px solid #dce3ed; border-radius: 8px; background: #fff; box-shadow: 0 16px 36px rgba(28,40,58,.16); display: grid; grid-template-rows: auto 1fr; gap: 6px; }
.task-context-submenu input { height: 30px; border: 1px solid #dfe4eb; border-radius: 5px; padding: 0 7px; font: 13px/1.4 inherit; }
.task-context-submenu .link-list { overflow: auto; display: grid; align-content: start; gap: 4px; }
.task-context-submenu .link-option { width: 100%; min-height: 30px; border: 0; border-radius: 4px; background: #f6f8fb; color: #465060; text-align: left; padding: 6px 8px; font-size: 12px; }
.task-context-submenu .link-option:hover { background: #eef4ff; color: #245fce; }
.task-context-submenu p { margin: 0; padding: 8px 4px; color: #8a929d; font-size: 12px; }
</style>
