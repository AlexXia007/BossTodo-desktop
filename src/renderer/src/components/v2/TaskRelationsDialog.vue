<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef } from 'vue'
import { ArrowLeft, Check, CornerDownRight, Eye, GitBranch, LockKeyhole, X } from 'lucide-vue-next'

const props = defineProps({
  taskId: { type: String, required: true },
  initialFocusId: { type: String, required: true },
  tasks: { type: Array, default: () => [] }
})
const emit = defineEmits(['close', 'select'])
const dialog = ref(null)
const focusedId = shallowRef(props.initialFocusId)
const activeTasks = computed(() => props.tasks.filter((task) => !task.isDeleted && !task.isAbandoned))
const byId = computed(() => new Map(activeTasks.value.map((task) => [task.id, task])))
const focusedTask = computed(() => byId.value.get(focusedId.value))
const rows = computed(() => {
  let root = focusedTask.value
  if (!root) return []
  const ancestors = new Set([root.id])
  while (byId.value.has(root.parentTaskId) && !ancestors.has(root.parentTaskId)) {
    root = byId.value.get(root.parentTaskId)
    ancestors.add(root.id)
  }
  const children = new Map()
  for (const task of activeTasks.value) {
    if (!children.has(task.parentTaskId)) children.set(task.parentTaskId, [])
    children.get(task.parentTaskId).push(task)
  }
  const result = [], visited = new Set()
  const walk = (task, level) => {
    if (visited.has(task.id)) return
    visited.add(task.id)
    result.push({ task, level })
    const items = [...(children.get(task.id) || [])].sort((a, b) => a.sortOrder - b.sortOrder)
    for (const child of items) walk(child, level + 1)
  }
  walk(root, 0)
  return result
})
const conditions = computed(() => {
  const task = focusedTask.value
  if (!task) return []
  const ids = task.isLocked ? (task.blockingTasks || []).map((item) => item.id) : task.dependencyIds || []
  return ids.map((id) => byId.value.get(id)).filter(Boolean)
})
const successors = computed(() => activeTasks.value.filter((task) => (task.dependencyIds || []).includes(focusedId.value)))
const statusLabel = (task) => task.isLocked ? '待解锁' : ({
  todo: '待办中', doing: '进行中', paused: '已暂停', pending_review: '待验收', done: '已完成'
}[task.status] || task.status)
function dateLabel(task) {
  const value = task.startAt || task.dueAt
  if (!value) return '未安排日期'
  const date = new Date(value)
  const format = { month: 'numeric', day: 'numeric', ...(task.scheduleMode !== 'date' ? { hour: '2-digit', minute: '2-digit', hour12: false } : {}) }
  return new Intl.DateTimeFormat('zh-CN', format).format(date)
}
let previousFocus
onMounted(async () => {
  previousFocus = document.activeElement
  dialog.value.showModal()
  await nextTick()
  dialog.value.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: 'nearest' })
})
onBeforeUnmount(() => {
  dialog.value?.close()
  if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
})
function closeOnBackdrop(event) {
  if (event.target !== dialog.value) return
  const rect = dialog.value.getBoundingClientRect()
  if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) emit('close')
}
</script>

<template>
  <Teleport to="body">
    <dialog ref="dialog" class="relations-dialog" data-testid="task-relations-dialog" aria-label="任务关系" @cancel.prevent="emit('close')" @click.stop="closeOnBackdrop" @pointerdown.stop>
      <header class="relations-header">
        <GitBranch :size="17" /><h2>任务关系</h2>
        <button type="button" class="close-button" title="关闭任务关系" aria-label="关闭任务关系" autofocus @click="emit('close')"><X :size="18" /></button>
      </header>
      <div class="relations-body">
        <button v-if="focusedId !== taskId" type="button" class="return-button" @click="focusedId = taskId"><ArrowLeft :size="14" />返回当前任务</button>
        <div class="relation-tree" role="tree" aria-label="主任务与子任务">
          <button v-for="row in rows" :key="row.task.id" type="button" role="treeitem" class="relation-tree-row" :class="{ focused: row.task.id === focusedId }" :style="{ '--level': row.level }" :data-task-id="row.task.id" :data-level="row.level" :aria-level="row.level + 1" :aria-selected="row.task.id === focusedId" @click="focusedId = row.task.id">
            <CornerDownRight v-if="row.level" :size="14" class="tree-branch" /><GitBranch v-else :size="14" class="tree-branch" />
            <span class="relation-state" :data-status="row.task.status"><Check v-if="row.task.status === 'done'" :size="12" /><LockKeyhole v-else-if="row.task.isLocked" :size="11" /></span>
            <span class="relation-copy"><strong>{{ row.task.title }}</strong><small>{{ dateLabel(row.task) }}<span v-if="row.task.id === taskId"> · 当前任务</span></small></span>
            <span class="relation-status">{{ statusLabel(row.task) }}</span>
          </button>
        </div>
        <section v-if="conditions.length" class="related-section" data-testid="popup-conditions">
          <h3>{{ focusedTask?.lockInherited ? '上级的前置条件' : '前置条件' }}</h3>
          <button v-for="task in conditions" :key="task.id" type="button" class="related-link" :data-task-id="task.id" @click="focusedId = task.id"><LockKeyhole :size="13" /><span>{{ task.title }}</span><small>{{ statusLabel(task) }}</small></button>
        </section>
        <section v-if="successors.length" class="related-section" data-testid="popup-successors">
          <h3>后续任务</h3>
          <button v-for="task in successors" :key="task.id" type="button" class="related-link" :data-task-id="task.id" @click="focusedId = task.id"><GitBranch :size="13" /><span>{{ task.title }}</span><small>{{ statusLabel(task) }}</small></button>
        </section>
      </div>
      <footer v-if="focusedTask" class="relations-footer">
        <span class="selected-task-title" :title="focusedTask.title">{{ focusedTask.title }}</span>
        <button type="button" class="view-button" title="查看任务详情" aria-label="查看任务详情" data-testid="view-related-task" @click="emit('select', focusedTask.id)"><Eye :size="15" />查看</button>
      </footer>
    </dialog>
  </Teleport>
</template>

<style scoped>
.relations-dialog { width: 520px; max-width: calc(100vw - 32px); max-height: min(640px, calc(100vh - 64px)); padding: 0; border: 1px solid #dce2e9; border-radius: 8px; background: #fff; color: #303943; box-shadow: 0 16px 48px #0002; overflow: hidden; }
.relations-dialog[open] { display: flex; flex-direction: column; }
.relations-dialog::backdrop { background: #17202c45; }
.relations-header { display: flex; flex: none; align-items: center; gap: 8px; min-height: 52px; padding: 0 16px; border-bottom: 1px solid #e7ebf0; }
.relations-header h2 { flex: 1; margin: 0; font-size: 15px; font-weight: 600; }
.close-button { display: grid; place-items: center; width: 30px; height: 30px; border: 0; border-radius: 4px; color: #687482; background: transparent; cursor: pointer; }
.close-button:hover { background: #edf0f4; }
.relations-body { min-height: 0; padding: 12px; overflow: auto; }
.relations-footer { display: flex; flex: none; align-items: center; gap: 12px; min-height: 56px; padding: 10px 16px; border-top: 1px solid #e7ebf0; }
.selected-task-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; color: #687482; }
.view-button { display: inline-flex; flex: none; align-items: center; justify-content: center; gap: 6px; min-width: 76px; height: 32px; padding: 0 12px; border: 1px solid #2c64cf; border-radius: 4px; background: #326bd8; color: #fff; font: inherit; font-size: 13px; cursor: pointer; }
.view-button:hover { background: #285cc0; }
.return-button { display: flex; align-items: center; gap: 5px; margin: 0 0 8px; padding: 5px; background: transparent; border: 0; color: #3865a5; font: inherit; font-size: 12px; cursor: pointer; }
.relation-tree-row { display: flex; align-items: center; gap: 7px; width: 100%; min-height: 58px; padding: 8px 8px 8px min(calc(8px + var(--level) * 20px), 35%); border: 0; border-radius: 4px; background: transparent; color: inherit; text-align: left; font: inherit; cursor: pointer; }
.relation-tree-row:hover { background: #f4f6f9; }
.relation-tree-row.focused { background: #edf3fd; }
.tree-branch { flex: none; color: #9aa6b7; }
.relation-state { flex: none; display: grid; place-items: center; width: 16px; height: 16px; border: 1px solid #a6b1bf; border-radius: 50%; color: #697889; }
.relation-state[data-status='done'] { background: #33735f; border-color: #33735f; color: #fff; }
.relation-copy { display: grid; gap: 4px; flex: 1; min-width: 0; }
.relation-copy strong { font-size: 13px; font-weight: 500; overflow-wrap: anywhere; }
.relation-copy small { font-size: 11px; color: #7b8795; }
.relation-status { flex: none; font-size: 11px; color: #718095; }
.related-section { margin-top: 12px; padding: 10px 4px 0; border-top: 1px solid #e8ecf1; }
.related-section h3 { margin: 0 0 6px; font-size: 12px; color: #7b8795; font-weight: 500; }
.related-link { display: flex; align-items: center; gap: 7px; width: 100%; padding: 8px 0; border: 0; background: transparent; color: #45648c; font: inherit; font-size: 12px; text-align: left; cursor: pointer; }
.related-link span { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.related-link small { flex: none; color: #7b8795; }
.related-link svg { flex: none; }
</style>
