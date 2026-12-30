<template>
  <div ref="menuEl" class="task-context-menu" :class="{ 'is-hidden': showScheduleEditor }" :style="menuStyle" @mousedown.stop>
    <template v-if="task?.isDeleted">
      <div class="menu-label">垃圾箱</div>
      <button type="button" @click="restoreTask"><RotateCcw :size="15" />恢复</button>
      <button type="button" class="danger" @click="requestDangerousAction('purge')"><Trash2 :size="15" />永久删除</button>
    </template>
    <template v-else>
      <div class="menu-label">日期</div>
      <div class="date-row">
        <button v-for="item in dateActions" :key="item.id" type="button" :title="item.label" :aria-label="item.label" @click="runDate(item.id)">
          <component :is="item.icon" :size="16" />
          <small v-if="item.badge">{{ item.badge }}</small>
        </button>
      </div>
      <div class="menu-sep" />
      <!-- Frequency first: pin / focus / assign, then structure, then copies, destructive last. -->
      <button type="button" @click="togglePin"><Pin :size="15" />{{ task?.isPinned ? '取消置顶' : '置顶' }}</button>
      <button type="button" :disabled="task?.status === 'done'" @click="startFocus"><Timer :size="15" />开始专注</button>
      <button ref="assignBtn" type="button" class="has-sub" :class="{ open: subMenu === 'assign' }" @click="toggleSubMenu('assign')">
        <UserRound :size="15" />分配他人<ChevronRight :size="14" />
      </button>
      <div class="menu-sep" />
      <button ref="childBtn" type="button" class="has-sub" :class="{ open: subMenu === 'child' }" @click="toggleSubMenu('child')">
        <ListTree :size="15" />添加子任务<ChevronRight :size="14" />
      </button>
      <button ref="relationBtn" type="button" class="has-sub" :class="{ open: subMenu === 'relation' }" @click="toggleSubMenu('relation')">
        <GitBranch :size="15" />添加前后事项<ChevronRight :size="14" />
      </button>
      <div class="menu-sep" />
      <button type="button" @click="duplicateTask"><Copy :size="15" />创建副本</button>
      <button type="button" @click="copyLink"><Link :size="15" />复制链接</button>
      <div class="menu-sep" />
      <button type="button" @click="abandonTask"><CircleSlash2 :size="15" />放弃</button>
      <button type="button" class="danger" @click="deleteTask"><Trash2 :size="15" />删除</button>
    </template>
    <div v-if="pendingDangerAction" class="menu-confirm" role="alertdialog" aria-live="polite">
      <strong>{{ dangerCopy.title }}</strong>
      <span>{{ dangerCopy.detail }}</span>
      <div>
        <button type="button" @click="cancelDangerousAction">取消</button>
        <button type="button" class="danger" @click="confirmDangerousAction">{{ dangerCopy.confirm }}</button>
      </div>
    </div>
    <p v-if="error" class="menu-error">{{ error }}</p>
  </div>
  <Teleport to="body">
    <div v-if="subMenu === 'child'" class="task-context-submenu" :style="submenuStyle" @mousedown.stop>
      <div class="submenu-tabs" role="tablist">
        <button type="button" role="tab" :aria-selected="childTab === 'new'" :class="{ active: childTab === 'new' }" @click="childTab = 'new'">新建</button>
        <button type="button" role="tab" :aria-selected="childTab === 'existing'" :class="{ active: childTab === 'existing' }" @click="childTab = 'existing'">搜索现有</button>
        <button type="button" class="panel-close" aria-label="关闭" @click="subMenu = ''"><X :size="14" /></button>
      </div>
      <QuickTaskEntry v-if="childTab === 'new'" placeholder="子任务标题，可写时间" :base-task="task" @submit="addChild" />
      <template v-else>
        <input v-model="linkQuery" placeholder="搜索现有事项" aria-label="搜索现有事项" />
        <div class="link-list">
          <button v-for="item in linkOptions" :key="item.id" type="button" class="link-option" @click="linkChild(item.id)">
            <span>{{ item.title }}</span><small>{{ item.status === 'doing' ? '进行中' : '待办中' }}</small>
          </button>
          <p v-if="!linkOptions.length">没有可关联的事项</p>
        </div>
      </template>
    </div>
    <div v-if="subMenu === 'relation'" class="task-context-submenu relation-submenu" :style="submenuStyle" @mousedown.stop>
      <div class="relation-side" role="tablist" aria-label="前置或后置">
        <button type="button" role="tab" :aria-selected="relationSide === 'before'" :class="{ active: relationSide === 'before' }" @click="relationSide = 'before'">前置</button>
        <button type="button" role="tab" :aria-selected="relationSide === 'after'" :class="{ active: relationSide === 'after' }" @click="relationSide = 'after'">后置</button>
        <button type="button" class="panel-close" aria-label="关闭" @click="subMenu = ''"><X :size="14" /></button>
      </div>
      <div class="submenu-tabs" role="tablist">
        <button type="button" role="tab" :aria-selected="relationTab === 'existing'" :class="{ active: relationTab === 'existing' }" @click="relationTab = 'existing'">搜索现有</button>
        <button type="button" role="tab" :aria-selected="relationTab === 'new'" :class="{ active: relationTab === 'new' }" @click="relationTab = 'new'">新建</button>
      </div>
      <template v-if="relationTab === 'existing'">
        <input v-model="relationQuery" placeholder="搜索事项名称" aria-label="搜索事项" />
        <div class="link-list">
          <button v-for="item in relationOptions" :key="item.id" type="button" class="link-option" @click="linkRelation(item.id)">
            <span>{{ item.title }}</span><small>{{ item.status === 'doing' ? '进行中' : '待办中' }}</small>
          </button>
          <p v-if="!relationOptions.length">没有可关联的事项</p>
        </div>
      </template>
      <QuickTaskEntry v-else :placeholder="relationSide === 'before' ? '前置事项标题，可写时间' : '后置事项标题，可写时间'"
        :submit-label="relationSide === 'before' ? '添加前置' : '添加后置'" @submit="createRelationTask" />
    </div>
    <AssigneePopover v-if="subMenu === 'assign'" ref="assignPanel" :task="task" :style="submenuStyle"
      @close="subMenu = ''" @assigned="assignedTo" @create-contact="createContact" />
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
  CalendarDays, CalendarPlus, ChevronRight, CircleSlash2, Copy, GitBranch, Link, ListTree,
  Pin, RotateCcw, Sun, Sunrise, Timer, Trash2, UserRound, X
} from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import { toPlain } from '@/utils/plain'
import { ownerFields } from '@/utils/task-owner'
import { dependsTransitively, taskMap } from '@/utils/task-dependencies'
import ScheduleEditor from './ScheduleEditor.vue'
import QuickTaskEntry from './QuickTaskEntry.vue'
import AssigneePopover from './AssigneePopover.vue'

const store = useBossStore()
const menuEl = ref(null)
const childBtn = ref(null)
const relationBtn = ref(null)
const assignBtn = ref(null)
const assignPanel = ref(null)
const showScheduleEditor = ref(false)
const scheduleAnchor = ref(null)
const subMenu = ref('')
const childTab = ref('new')
const relationSide = ref('before')
const relationTab = ref('existing')
const relationQuery = ref('')
const linkQuery = ref('')
const submenuStyle = ref({})
const menuStyle = ref({ left: '8px', top: '8px' })
const ignoreOutsideClick = ref(false)
const error = ref('')
const pendingDangerAction = ref('')
let menuResizeObserver = null
const task = computed(() => store.tasks.find((item) => item.id === store.taskMenu?.taskId) || null)
const taskById = computed(() => taskMap(store.tasks))
const dateActions = [
  { id: 'today', label: '今天', icon: Sun },
  { id: 'tomorrow', label: '明天', icon: Sunrise },
  { id: 'next-week', label: '下周', icon: CalendarPlus, badge: '+7' },
  { id: 'pick', label: '选择日期', icon: CalendarDays },
  { id: 'clear', label: '清除日期', icon: X }
]
// 放弃和删除会进入归档 / 垃圾箱，直接执行；只有垃圾箱里的永久删除需要确认。
const dangerCopy = { title: '是否永久删除？', detail: '删除后无法恢复，这项任务下的子任务也会一并删除。', confirm: '永久删除' }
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
function matches(item, query) {
  if (!query) return true
  return String(item.title || '').toLocaleLowerCase('zh-CN').includes(query)
}
const linkOptions = computed(() => {
  const query = linkQuery.value.trim().toLocaleLowerCase('zh-CN')
  return store.tasks.filter((item) => {
    if (item.isDeleted || item.isAbandoned || item.status === 'done') return false
    if (descendantIds.value.has(item.id)) return false
    if (item.parentTaskId === task.value?.id) return false
    return matches(item, query)
  })
})
const relationOptions = computed(() => {
  if (!task.value) return []
  const query = relationQuery.value.trim().toLocaleLowerCase('zh-CN')
  const linked = new Set([...(task.value.dependencyIds || []), ...store.tasks
    .filter((item) => (item.dependencyIds || []).includes(task.value.id)).map((item) => item.id)])
  return store.tasks
    .filter((item) => item.id !== task.value.id && !item.isDeleted && !item.isAbandoned && item.status !== 'done')
    .filter((item) => !linked.has(item.id))
    .filter((item) => (relationSide.value === 'before'
      ? !dependsTransitively(taskById.value, item.id, task.value.id)
      : !dependsTransitively(taskById.value, task.value.id, item.id)))
    .filter((item) => matches(item, query))
})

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
const rectOf = (target) => target?.getBoundingClientRect?.() || target?.$el?.getBoundingClientRect?.() || null
async function placeSubMenu(button, panel) {
  await nextTick()
  const menu = rectOf(menuEl.value)
  const anchor = rectOf(button)
  const rect = rectOf(panel)
  if (!menu || !anchor) return
  const width = rect?.width || 268
  const height = rect?.height || 360
  let left = menu.right + 6
  if (left + width > window.innerWidth - 8) left = menu.left - width - 6
  let top = anchor.top
  if (top + height > window.innerHeight - 8) top = Math.max(8, window.innerHeight - height - 8)
  submenuStyle.value = { left: `${left}px`, top: `${top}px` }
}
async function toggleSubMenu(name) {
  subMenu.value = subMenu.value === name ? '' : name
  if (!subMenu.value) return
  const button = { child: childBtn, relation: relationBtn, assign: assignBtn }[name]
  await nextTick()
  await placeSubMenu(button.value, { child: null, relation: null, assign: assignPanel.value }[name])
  await nextTick()
  await placeSubMenu(button.value, { child: null, relation: null, assign: assignPanel.value }[name])
}
function closeAll() {
  subMenu.value = ''
  store.closeTaskMenu()
}
async function updateSchedule(patch) {
  if (!task.value) return
  error.value = ''
  try {
    await window.bosstodo.tasks.update(task.value.id, patch)
    await store.load()
    closeAll()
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
    closeAll()
  } catch (err) {
    error.value = err.message || '调整事项时间失败'
  }
}
async function openDatePicker() {
  subMenu.value = ''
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
async function addChild(payload, done) {
  if (!task.value) return done(new Error('未找到主事项'))
  error.value = ''
  try {
    await window.bosstodo.tasks.create(toPlain({ ...payload, parentTaskId: task.value.id, listId: task.value.listId }))
    await store.load()
    done()
    closeAll()
    store.notify('已添加子任务')
  } catch (err) {
    error.value = err.message || '添加子任务失败'
    done(err)
  }
}
async function linkChild(taskId) {
  if (!task.value) return
  const siblings = store.tasks.filter((item) => item.parentTaskId === task.value.id && !item.isDeleted).sort((a, b) => a.sortOrder - b.sortOrder).map((item) => item.id)
  error.value = ''
  try {
    await store.moveTask({ taskId, parentTaskId: task.value.id, listId: task.value.listId, orderedIds: [...siblings, taskId] })
    closeAll()
    store.notify('已关联为子任务')
  } catch (err) {
    error.value = err.message || '关联子任务失败'
  }
}
async function linkRelation(taskId) {
  if (!task.value) return
  error.value = ''
  try {
    if (relationSide.value === 'before') {
      await window.bosstodo.tasks.update(task.value.id, { dependencyIds: [...(task.value.dependencyIds || []), taskId] })
    } else {
      const target = taskById.value.get(taskId)
      await window.bosstodo.tasks.update(taskId, { dependencyIds: [...(target?.dependencyIds || []), task.value.id] })
    }
    await store.load()
    closeAll()
    store.notify(relationSide.value === 'before' ? '已添加前置事项' : '已添加后置事项')
  } catch (err) {
    error.value = err.message || '关联事项失败'
  }
}
async function createRelationTask(side, payload, done) {
  if (!task.value) return done(new Error('未找到当前事项'))
  error.value = ''
  try {
    const created = await window.bosstodo.tasks.create(toPlain({
      ...payload,
      listId: task.value.listId,
      parentTaskId: task.value.parentTaskId || null,
      ...ownerFields(task.value),
      dependencyIds: side === 'after' ? [task.value.id] : []
    }))
    if (side === 'before') {
      await window.bosstodo.tasks.update(task.value.id, { dependencyIds: [...(task.value.dependencyIds || []), created.id] })
    }
    await store.load()
    done()
    closeAll()
    store.notify(side === 'before' ? '已添加前置事项' : '已添加后置事项')
  } catch (err) {
    error.value = err.message || '新建关联事项失败'
    done(err)
  }
}
function assignedTo({ name }) {
  closeAll()
  store.notify(`已分配给${name}`)
}
function createContact(query) {
  closeAll()
  store.openContactCreator(query)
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
    closeAll()
  } catch (err) {
    error.value = err.message || '置顶失败'
  }
}
async function abandonTask() {
  if (!task.value) return
  try {
    await window.bosstodo.tasks.abandon(task.value.id)
    await store.load()
    closeAll()
    store.notify('已放弃任务')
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
  if (action === 'purge') await purgeTask()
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
    const source = toPlain(task.value)
    await window.bosstodo.tasks.create(toPlain({
      title: `${source.title} 副本`,
      detail: source.detail,
      detailMode: source.detailMode,
      detailItems: (source.detailItems || []).map((item) => ({ text: item.text, done: Boolean(item.done) })),
      parentTaskId: source.parentTaskId,
      listId: source.listId,
      scheduleMode: source.scheduleMode,
      dueAt: source.dueAt,
      startAt: source.startAt,
      endAt: source.endAt,
      reminders: (source.reminders || [])
        .filter((item) => item.status === 'scheduled')
        .map((item) => ({
          rule: item.rule || undefined,
          remindAt: item.remindAt,
          kind: item.kind,
          message: item.message,
          reason: item.reason,
          nextAction: item.nextAction,
          suggestedFollowups: item.suggestedFollowups
        })),
      repeatRule: source.repeatRule || null,
      ...ownerFields(source),
      expectedResult: source.expectedResult
    }))
    await store.load()
    closeAll()
    store.notify('已创建副本')
  } catch (err) {
    error.value = err.message || '创建副本失败'
  }
}
async function copyLink() {
  if (!task.value) return
  await window.bosstodo.clipboard.writeText('bosstodo://task/' + task.value.id)
  closeAll()
  store.notify('已复制事项链接')
}
async function deleteTask() {
  if (!task.value) return
  try {
    await window.bosstodo.tasks.delete(task.value.id)
    if (store.selectedTaskId === task.value.id) store.selectedTaskId = null
    await store.load()
    closeAll()
    store.notify('已删除，可在垃圾箱恢复')
  } catch (err) {
    error.value = err.message || '删除失败，请重试'
  }
}
async function restoreTask() {
  if (!task.value) return
  try {
    await window.bosstodo.tasks.restore(task.value.id)
    await store.load()
    closeAll()
    store.notify('已从垃圾箱恢复')
  } catch (err) {
    error.value = err.message || '恢复失败，请重试'
  }
}
async function purgeTask() {
  if (!task.value) return
  try {
    await window.bosstodo.tasks.purge(task.value.id)
    if (store.selectedTaskId === task.value.id) store.selectedTaskId = null
    await store.load()
    closeAll()
    store.notify('已永久删除')
  } catch (err) {
    error.value = err.message || '永久删除失败，请重试'
  }
}
function onKey(event) { if (event.key === 'Escape') closeAll() }
function onMouseDown(event) {
  if (event.target.closest('.task-context-menu, .task-context-submenu, .assignee-popover, .task-date-picker, .schedule-layer')) return
  showScheduleEditor.value = false
  ignoreOutsideClick.value = false
  closeAll()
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
.menu-sep { height: 1px; margin: 5px 4px; background: #e6ebf1; }
.task-context-menu > button { width: 100%; height: 32px; border: 0; border-radius: 5px; background: transparent; color: inherit; display: grid; grid-template-columns: 18px 1fr; align-items: center; gap: 8px; padding: 0 8px; text-align: left; font-size: 13px; cursor: pointer; }
.task-context-menu > button.has-sub { grid-template-columns: 18px 1fr 14px; }
.task-context-menu > button.has-sub.open { background: #eef4ff; color: #245fce; }
.task-context-menu > button:hover { background: #f3f6fb; color: #245fce; }
.task-context-menu > button:disabled { opacity: .45; }
.task-context-menu > button.danger { color: #c2413b; }
.task-context-menu > button.danger:hover { background: #fff1f0; color: #b42318; }
.menu-confirm { margin: 5px 4px 2px; padding: 9px; border: 1px solid #e7c8c5; border-radius: 6px; background: #fffafa; display: grid; gap: 4px; }
.menu-confirm strong { color: #6e3633; font-size: 12px; }
.menu-confirm span { color: #8a6663; font-size: 11px; line-height: 1.4; }
.menu-confirm > div { display: flex; justify-content: flex-end; gap: 5px; padding-top: 3px; }
.menu-confirm > div button { min-height: 27px; padding: 0 8px; border: 0; border-radius: 4px; background: #f1f3f5; color: #596575; font-size: 11px; cursor: pointer; }
.menu-confirm > div button.danger { background: #fff0ef; color: #b42318; }
.menu-error { margin: 0; padding: 2px 8px 6px; color: #a15b35; font-size: 11px; }
</style>

<style>
.task-context-submenu { position: fixed; z-index: 241; width: 268px; max-height: 360px; box-sizing: border-box; padding: 8px; border: 1px solid #dce3ed; border-radius: 8px; background: #fff; box-shadow: 0 16px 36px rgba(28,40,58,.16); display: grid; grid-template-rows: auto auto 1fr; gap: 6px; align-content: start; }
.task-context-submenu.relation-submenu { grid-template-rows: auto auto auto 1fr; }
.task-context-submenu .submenu-tabs, .task-context-submenu .relation-side { display: flex; align-items: center; gap: 2px; padding: 2px; border-radius: 6px; background: #f0f2f5; }
.task-context-submenu .submenu-tabs > button, .task-context-submenu .relation-side > button { flex: 1; height: 26px; border: 0; border-radius: 4px; background: transparent; color: #7a8491; font: inherit; font-size: 11px; cursor: pointer; }
.task-context-submenu .submenu-tabs > button.active, .task-context-submenu .relation-side > button.active { background: #fff; color: #245fce; font-weight: 600; box-shadow: 0 1px 3px rgba(42,57,78,.12); }
.task-context-submenu .panel-close { flex: 0 0 26px; background: transparent; box-shadow: none; display: grid; place-items: center; color: #788594; }
.task-context-submenu .panel-close:hover { background: #e9edf3; }
.task-context-submenu input { height: 30px; border: 1px solid #dfe4eb; border-radius: 5px; padding: 0 7px; font: 13px/1.4 inherit; }
.task-context-submenu .link-list { overflow: auto; display: grid; align-content: start; gap: 4px; }
.task-context-submenu .link-option { width: 100%; min-height: 30px; border: 0; border-radius: 4px; background: #f6f8fb; color: #465060; display: flex; align-items: center; justify-content: space-between; gap: 8px; text-align: left; padding: 6px 8px; font-size: 12px; cursor: pointer; }
.task-context-submenu .link-option:hover { background: #eef4ff; color: #245fce; }
.task-context-submenu .link-option span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-context-submenu .link-option small { flex: none; color: #8a929d; font-size: 10px; }
.task-context-submenu p { margin: 0; padding: 8px 4px; color: #8a929d; font-size: 12px; }
.task-context-submenu .quick-task-entry { grid-column: 1 / -1; }
</style>
