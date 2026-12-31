<script setup>
import { ownerDisplayName } from '@/composables/userAddress'
import { computed, onBeforeUnmount, shallowRef } from 'vue'
import { Check, ChevronRight, GripVertical, LockKeyhole, LockKeyholeOpen, Pin, UserRound } from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import TaskRelations from './TaskRelations.vue'
import { isTaskOverdue, scheduleModeForTask } from '@/utils/schedule-time'
import { detailPreviewText } from '@/utils/detail-rich-text'
import { TASK_CHAIN_PALETTE } from './taskChainColors'

defineOptions({ name: 'TaskTreeItem' })

const props = defineProps({
  task: { type: Object, required: true },
  flat: { type: Boolean, default: false },
  level: { type: Number, default: 0 },
  hasChildren: { type: Boolean, default: false },
  expanded: { type: Boolean, default: true },
  selectedId: { type: String, default: null },
  hierarchyEnabled: { type: Boolean, default: true },
  reorderEnabled: { type: Boolean, default: false },
  dragState: { type: Object, required: true },
  dependencyMeta: { type: Object, default: null },
  chainId: { type: String, default: '' },
  chainColorIndex: { type: Number, default: 0 },
  chainPosition: { type: Number, default: 0 },
  chainLength: { type: Number, default: 0 },
  chainUnlocked: { type: Boolean, default: false },
  chainEditable: { type: Boolean, default: false },
  chainPartial: { type: Boolean, default: false },
  chainTotal: { type: Number, default: 0 },
  transitioning: { type: Boolean, default: false }
})

const emit = defineEmits(['toggle', 'select', 'view-task', 'complete', 'drag-start', 'drag-hover', 'drag-end', 'drop-task', 'drop-sidebar', 'toggle-chain-lock'])
const store = useBossStore()
const pointerStart = shallowRef(null)
const suppressClick = shallowRef(false)
const selected = computed(() => props.selectedId === props.task.id)
const chainPalette = computed(() => TASK_CHAIN_PALETTE[props.chainColorIndex] || TASK_CHAIN_PALETTE[0])
const dependencyMetaTitle = computed(() => {
  if (!props.dependencyMeta) return ''
  if (!props.dependencyMeta.linear) return props.dependencyMeta.dependencyCount
    ? `有 ${props.dependencyMeta.dependencyCount} 项前置事项`
    : '与其他事项存在前置关系'
  if (props.dependencyMeta.dependencyCount) return `前置事项 ${props.dependencyMeta.dependencyCount} 项，当前为第 ${props.dependencyMeta.step} 步`
  return `当前为第 ${props.dependencyMeta.step} 步`
})
const activeDropMode = computed(() => {
  if (props.dragState.targetId !== props.task.id) return ''
  if (props.dragState.targetChainId
    && props.dragState.kind !== 'chain-item'
    && !(props.dragState.kind === 'task' && props.chainUnlocked)) return ''
  return props.dragState.mode
})
const isOverdue = computed(() => isTaskOverdue(props.task))
// The lock on a card is explained once, by the "等待" chip; when no blocker
// can be named the title keeps its lock icon.
const waitingChip = computed(() => props.task.isLocked
  && (props.task.blockingTasks || []).some((item) => !item.isDeleted && !item.isAbandoned))
const relationSummary = computed(() => waitingChip.value || (props.flat && props.hasChildren))
const incompleteRequiredChildren = computed(() => store.tasks.filter((task) => task.parentTaskId === props.task.id)
  .filter((child) => child.isRequired && !child.isDeleted && !child.isAbandoned && child.status !== 'done').length)
const dueLabel = computed(() => {
  if (!props.task.dueAt && !props.task.startAt) return ''
  const date = new Date(props.task.startAt || props.task.dueAt)
  const scheduleMode = scheduleModeForTask(props.task)
  if (scheduleMode === 'date') {
    return friendlyDateLabel(date)
  }
  const today = new Date()
  const sameDay = date.toDateString() === today.toDateString()
  const timeLabel = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(date)
  const startLabel = sameDay
    ? `今天 ${timeLabel}`
    : `${friendlyDateLabel(date)} ${timeLabel}`
  if (!props.task.endAt) return startLabel
  const end = new Date(props.task.endAt)
  const endLabel = sameDay && end.toDateString() === today.toDateString()
    ? new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(end)
    : `${friendlyDateLabel(end)} ${new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(end)}`
  return `${startLabel} - ${endLabel}`
})
const statusLabel = computed(() => ({
  todo: '待办中', doing: '进行中', pending_review: '待验收', done: '已完成'
}[props.task.status] || props.task.status))
const chainLockTitle = computed(() => {
  if (props.chainPartial) return '打开全部事项并调整完整任务链'
  if (!props.chainEditable) return '跨层级任务链不能在列表中调整'
  return props.chainUnlocked ? '锁定任务链，保护当前顺序' : '解锁任务链，调整顺序或拖入事项'
})
const chainSummary = computed(() => props.chainPartial
  ? `本页 ${props.chainLength} / ${props.chainTotal} 项`
  : `${props.chainTotal || props.chainLength} 步`)

function onContextMenu(event) {
  event.preventDefault()
  event.stopPropagation()
  if (props.task.filterContext) return
  store.openTaskMenu({ taskId: props.task.id, x: event.clientX, y: event.clientY })
}

function onRowClick(event) {
  if (suppressClick.value && event.detail) {
    suppressClick.value = false
    return
  }
  emit('select', props.task.id)
}

const SIDEBAR_HINTS = {
  inbox: '清除任务时间',
  today: '放到今天',
  tomorrow: '放到明天',
  recent7: '选择日期',
  planned: '改为待办中',
  doing: '开始',
  done: '完成任务',
  abandoned: '放弃任务',
  trash: '删除',
  'responsibility:mine': '改为我负责',
  'responsibility:assigned': '选择负责人'
}

function canStartDrag() {
  if (props.task.filterContext) return false
  const chainDragEnabled = Boolean(props.chainId && props.chainUnlocked && props.chainEditable)
  return props.hierarchyEnabled || props.reorderEnabled || chainDragEnabled
}

function markSidebarDrop(target) {
  document.querySelectorAll('.sidebar-drop-target').forEach((el) => {
    if (el !== target) el.classList.remove('sidebar-drop-target')
  })
  target?.classList.add('sidebar-drop-target')
}

function dropHintFor(mode, category) {
  if (category?.startsWith('list:')) return '移到此分组'
  if (category) return SIDEBAR_HINTS[category] || '放到这里'
  if (mode === 'child') return '变成子任务'
  if (mode === 'outdent') return '升一级'
  if (mode === 'before' || mode === 'after') return '调整顺序'
  return ''
}

function friendlyDateLabel(value) {
  const date = new Date(value)
  const today = new Date()
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const dayDelta = Math.round((target.getTime() - start.getTime()) / 86400000)
  const relative = {
    '-2': '前天',
    '-1': '昨天',
    '0': '今天',
    '1': '明天',
    '2': '后天'
  }[String(dayDelta)]
  if (relative) return relative
  return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' }).format(date)
}

function onPointerDown(event) {
  if (event.button === 0) suppressClick.value = false
  if (!canStartDrag() || event.button !== 0) return
  if (event.target.closest('button, input, textarea, select')) return
  if (props.chainUnlocked && !event.target.closest('.chain-reorder-handle')) return
  pointerStart.value = { x: event.clientX, y: event.clientY, pointerId: event.pointerId }
  window.addEventListener('pointermove', onPointerMove, true)
  window.addEventListener('pointerup', onPointerUp, true)
  window.addEventListener('pointercancel', cancelPointerDrag, true)
}

function resolveDropMode(event, row, targetChainId) {
  const rect = row.getBoundingClientRect()
  const yMode = event.clientY - rect.top < rect.height / 2 ? 'before' : 'after'
  if (!props.hierarchyEnabled || props.dragState.kind === 'chain' || props.dragState.kind === 'chain-item' || targetChainId) return yMode
  const level = Number(row.dataset.level || 0)
  const x = event.clientX - rect.left
  if (x > 92 + level * 22) return 'child'
  if (x < 24 + level * 22 && row.dataset.hasParent === 'true') return 'outdent'
  return yMode
}

function onPointerMove(event) {
  if (event.pointerId !== pointerStart.value?.pointerId) return
  const distance = Math.hypot(event.clientX - pointerStart.value.x, event.clientY - pointerStart.value.y)
  if (!props.dragState.sourceId && distance < 6) return
  if (!props.dragState.sourceId) {
    suppressClick.value = true
    const sourceRow = event.target.closest('.task-row')
    const previewWidth = Math.min(360, Math.max(240, sourceRow ? sourceRow.getBoundingClientRect().width : 280))
    emit('drag-start', {
      sourceId: props.task.id,
      sourceChainId: props.chainId || null,
      kind: props.chainId ? (props.chainUnlocked ? 'chain-item' : 'chain') : 'task',
      pointerX: event.clientX,
      pointerY: event.clientY,
      previewWidth,
      previewTitle: props.task.title,
      previewDetail: detailPreviewText(props.task.detail, 42),
      previewDue: dueLabel.value
    })
    document.body.classList.add('task-pointer-dragging')
  }
  event.preventDefault()
  const pointTarget = document.elementFromPoint(event.clientX, event.clientY)
  const row = pointTarget?.closest('.task-row')
  const pointer = { pointerX: event.clientX, pointerY: event.clientY }
  if (!row) {
    const sidebarTarget = pointTarget?.closest('.sidebar [data-drop-category]')
    const category = sidebarTarget?.dataset.dropCategory || null
    markSidebarDrop(sidebarTarget)
    emit('drag-hover', {
      targetId: null,
      targetChainId: null,
      mode: '',
      sidebarCategory: category,
      dropHint: dropHintFor('', category),
      ...pointer
    })
    return
  }
  markSidebarDrop(null)
  const targetId = row.dataset.taskId
  const targetChainId = row.dataset.chainId || null
  if (props.dragState.kind === 'chain-item' && targetChainId !== props.chainId) {
    emit('drag-hover', { targetId: null, targetChainId: null, mode: '', sidebarCategory: null, ...pointer })
    return
  }
  if (props.dragState.kind === 'chain' && targetChainId === props.chainId) {
    emit('drag-hover', { targetId: null, targetChainId: null, mode: '', sidebarCategory: null, ...pointer })
    return
  }
  if (targetId === props.task.id && props.dragState.kind !== 'chain') {
    emit('drag-hover', { targetId: null, targetChainId: null, mode: '', ...pointer })
    return
  }
  const mode = resolveDropMode(event, row, targetChainId)
  emit('drag-hover', {
    targetId,
    targetChainId,
    mode,
    sidebarCategory: null,
    dropHint: dropHintFor(mode),
    ...pointer
  })
}

function onPointerUp(event) {
  if (event.pointerId !== pointerStart.value?.pointerId) return
  const point = document.elementFromPoint(event.clientX, event.clientY)
  const category = point?.closest('.sidebar [data-drop-category]')?.dataset.dropCategory
  if (props.dragState.sourceId === props.task.id && category) {
    emit('drop-sidebar', {
      sourceId: props.task.id,
      sourceChainId: props.dragState.sourceChainId,
      kind: props.dragState.kind,
      category
    })
  } else if (props.dragState.sourceId === props.task.id && point?.closest('.task-row')?.dataset.taskId === props.dragState.targetId && props.dragState.mode) {
    emit('drop-task', {
      sourceId: props.task.id,
      sourceChainId: props.dragState.sourceChainId,
      targetId: props.dragState.targetId,
      targetChainId: props.dragState.targetChainId,
      kind: props.dragState.kind,
      mode: props.dragState.mode
    })
  }
  cancelPointerDrag(event)
}

function cancelPointerDrag() {
  pointerStart.value = null
  markSidebarDrop(null)
  document.body.classList.remove('task-pointer-dragging')
  window.removeEventListener('pointermove', onPointerMove, true)
  window.removeEventListener('pointerup', onPointerUp, true)
  window.removeEventListener('pointercancel', cancelPointerDrag, true)
  emit('drag-end')
}

onBeforeUnmount(cancelPointerDrag)
</script>

<template>
  <div
    class="task-row"
    :class="{
      selected,
      locked: task.isLocked,
      flat,
      nested: level > 0,
      reorderable: canStartDrag(),
      dragging: dragState.sourceId === task.id,
      'has-children': hasChildren,
      'in-chain': Boolean(chainId),
      'chain-first': chainPosition === 1,
      'chain-last': chainPosition === chainLength,
      'chain-unlocked': chainUnlocked,
      done: task.status === 'done',
      completing: transitioning,
      pinned: task.isPinned
    }"
    :style="{
      '--depth': level,
      '--chain-accent': chainPalette.accent,
      '--chain-tint': chainPalette.tint,
      '--chain-border': chainPalette.border,
      '--chain-line': chainPalette.line
    }"
    :data-task-id="task.id"
    :data-chain-id="chainId || undefined"
    :data-level="level"
    :data-has-parent="Boolean(task.parentTaskId)"
    @click="onRowClick"
    @contextmenu="onContextMenu"
    @pointerdown="onPointerDown"
  >
    <div v-if="activeDropMode" class="drop-indicator" :class="activeDropMode" />
    <button
      v-if="hasChildren"
      class="icon-button disclosure"
      :title="expanded ? '收起子任务' : '展开子任务'"
      @click.stop="emit('toggle')"
    >
      <ChevronRight :size="15" :class="{ open: expanded }" />
    </button>
    <span v-else class="disclosure-spacer" />

    <span v-if="chainId" class="chain-step" :class="{ branched: dependencyMeta && !dependencyMeta.linear }" :title="dependencyMeta && !dependencyMeta.linear ? dependencyMetaTitle : `第 ${chainPosition} 项，共 ${chainLength} 项`">{{ dependencyMeta && !dependencyMeta.linear ? '·' : chainPosition }}</span>

    <button
      class="completion-box"
      :class="{ done: task.status === 'done' }"
      :title="task.status === 'done' ? '重新打开' : incompleteRequiredChildren ? `还有 ${incompleteRequiredChildren} 个必要子任务未完成` : '完成'"
      :disabled="transitioning || incompleteRequiredChildren > 0 || (task.isLocked && task.status !== 'done')"
      @click.stop="emit('complete', task)"
    >
      <Check v-if="task.status === 'done' || transitioning" :size="13" :stroke-width="3" />
    </button>

    <div class="task-copy">
      <div class="task-title-line">
        <span v-if="chainUnlocked && chainEditable" class="chain-reorder-handle" title="拖动调整链内先后顺序">
          <GripVertical :size="15" />
        </span>
        <Pin v-if="task.isPinned" :size="13" class="pin-icon" />
        <LockKeyhole v-if="task.isLocked && !waitingChip" :size="13" class="lock-icon" />
        <span class="task-title">{{ task.title }}</span>
        <span v-if="task.dueAt || task.startAt || task.endAt" class="due due-inline" :class="{ overdue: isOverdue }">{{ dueLabel }}</span>
        <span v-if="task.status !== 'todo'" class="status status-inline" :data-status="task.status">{{ statusLabel }}</span>
      </div>
      <div v-if="task.detail && !relationSummary" class="task-subline">
        <span v-if="detailPreviewText(task.detail)" class="detail-preview">{{ detailPreviewText(task.detail) }}</span>
      </div>
      <TaskRelations :task="task" :show-children="flat" @select="emit('view-task', $event)" />
    </div>

    <div class="task-meta">
      <span class="owner" :title="`负责人：${ownerDisplayName(task) || '未指定'}`">
        <UserRound :size="13" aria-hidden="true" />
        <span>{{ ownerDisplayName(task) || '未指定' }}</span>
      </span>
      <span v-if="chainId && chainPosition === 1" class="chain-inline-control">
        <span class="chain-summary">{{ chainSummary }}</span>
        <button
          class="chain-lock"
          :class="{ active: chainUnlocked }"
          type="button"
          :aria-label="chainLockTitle"
          :title="chainLockTitle"
          :disabled="!chainEditable && !chainPartial"
          @click.stop="emit('toggle-chain-lock', chainId)"
        >
          <LockKeyholeOpen v-if="chainUnlocked" :size="15" />
          <LockKeyhole v-else :size="15" />
        </button>
      </span>
    </div>
  </div>
</template>

<style scoped>
.task-row {
  --indent: calc(var(--depth) * 22px);
  min-height: 64px;
  padding: 9px 14px 9px calc(12px + var(--indent));
  display: grid;
  grid-template-columns: 20px 22px minmax(0, 1fr) auto;
  align-items: center;
  gap: 7px;
  border-bottom: 1px solid #edf0f3;
  background: #fff;
  position: relative;
  cursor: default;
  touch-action: none;
  transition: background-color 120ms ease, opacity 120ms ease, transform 120ms ease;
}
.task-row.reorderable { cursor: grab; }
.task-row.in-chain { grid-template-columns: 20px 22px 22px minmax(0, 1fr) auto; padding-left: calc(9px + var(--indent)); }
.task-row.in-chain::after { content: ''; position: absolute; z-index: 0; left: calc(39px + var(--indent)); top: 0; bottom: 0; width: 1px; background: var(--chain-line); }
.task-row.in-chain.chain-first::after { top: 50%; }
.task-row.in-chain.chain-last::after { bottom: 50%; }
.task-row.in-chain.chain-first.chain-last::after { display: none; }
.task-row:hover { background: #f8f9fb; }
.task-row.selected { background: #eef4ff; box-shadow: inset 3px 0 #376fe8; }
.task-row.pinned { background: #f5f8fd; box-shadow: inset 2px 0 #8aa8df; }
.task-row.pinned .task-title { font-weight: 600; }
.pin-icon { color: #376fe8; flex: none; }
.task-row.dragging { opacity: .45; }
.task-row.done .task-title { color: #858d98; text-decoration: line-through; text-decoration-thickness: 1px; text-decoration-color: #aeb4bd; }
.task-row.done .task-subline, .task-row.done .task-meta { opacity: .7; }
.task-row.completing { animation: complete-row 700ms ease both; }
.task-row.completing .completion-box { animation: complete-check 360ms ease both; background: #376fe8; border-color: #376fe8; }
@keyframes complete-row {
  0% { background: #fff; transform: translateX(0); }
  32% { background: #edf4ff; transform: translateX(3px); }
  100% { background: #f8fafc; transform: translateX(0); opacity: .62; }
}
@keyframes complete-check {
  0% { transform: scale(.72); }
  55% { transform: scale(1.18); }
  100% { transform: scale(1); }
}
:global(body.task-pointer-dragging) { cursor: grabbing !important; user-select: none !important; }
.task-row.has-children .task-title { font-weight: 600; }
.icon-button, .completion-box { border: 0; background: transparent; padding: 0; display: grid; place-items: center; }
.disclosure { position: relative; z-index: 2; width: 20px; height: 24px; color: #8b93a1; }
.disclosure svg { transition: transform 120ms ease; }
.disclosure svg.open { transform: rotate(90deg); }
.disclosure-spacer { width: 20px; }
.chain-step { position: relative; z-index: 2; width: 19px; height: 19px; border: 1px solid var(--chain-border); border-radius: 50%; color: var(--chain-accent); background: var(--chain-tint); display: grid; place-items: center; font-size: 10px; font-weight: 700; font-variant-numeric: tabular-nums; }
.chain-unlocked .chain-step { border-color: var(--chain-accent); box-shadow: 0 0 0 2px var(--chain-tint); }
.completion-box { width: 18px; height: 18px; border: 1.5px solid #aab1bc; border-radius: 4px; color: white; }
.completion-box:hover:not(:disabled) { border-color: #376fe8; }
.completion-box.done { background: #376fe8; border-color: #376fe8; }
.completion-box:disabled { opacity: .45; }
.task-copy { min-width: 0; }
.task-title-line { display: flex; flex-wrap: wrap; gap: 5px 8px; align-items: baseline; min-width: 0; }
.chain-reorder-handle { width: 18px; height: 22px; margin-left: -3px; color: #78869a; display: grid; place-items: center; cursor: grab; flex: none; }
.chain-reorder-handle:active { cursor: grabbing; }
.task-title { min-width: 0; font-size: 15px; line-height: 1.42; color: #20242b; overflow-wrap: anywhere; }
.lock-icon { color: #949ba7; flex: none; }
.task-subline { margin-top: 4px; display: flex; flex-wrap: wrap; gap: 5px; color: #8a929f; font-size: 12px; min-width: 0; }
.detail-preview { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-meta { display: flex; align-items: center; justify-self: end; gap: 8px; padding-left: 12px; min-width: max-content; }
.chain-inline-control { display: inline-flex; align-items: center; gap: 3px; margin-left: 2px; color: #8a94a2; opacity: .72; transition: opacity 120ms ease; }
.task-row:hover .chain-inline-control, .chain-unlocked .chain-inline-control { opacity: 1; }
.chain-summary { font-size: 10px; white-space: nowrap; font-variant-numeric: tabular-nums; }
.chain-lock { width: 24px; height: 24px; border: 0; border-radius: 4px; background: transparent; color: #8a94a2; display: grid; place-items: center; }
.chain-lock.active, .chain-lock:hover:not(:disabled) { color: #245fce; background: #edf3ff; }
.chain-lock:disabled { color: #b3bac4; }
.owner { display: inline-flex; align-items: center; gap: 4px; max-width: 12em; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #5c6573; font-size: 12px; }
.owner svg { flex: none; color: #7d899a; }
.due { color: #697386; font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.due.overdue { color: #c2413b; }
.due-inline, .status-inline { flex: none; }
.status { font-size: 11px; color: #647083; min-width: 0; white-space: nowrap; }
.status[data-status='doing'] { color: #176b52; }
.status[data-status='pending_review'] { color: #8a5b12; }
.drop-indicator { position: absolute; z-index: 5; pointer-events: none; }
.drop-indicator.before, .drop-indicator.after { height: 2px; left: calc(12px + var(--indent)); right: 10px; background: #376fe8; }
.drop-indicator.before { top: -1px; }
.drop-indicator.after { bottom: -1px; }
.drop-indicator.child { inset: 5px 8px 5px calc(34px + var(--indent)); border: 1.5px solid #376fe8; background: rgba(55,111,232,.06); }
.drop-indicator.outdent { left: 5px; top: 6px; bottom: 6px; width: 3px; background: #376fe8; }
.task-row[data-has-parent='true']:not(.in-chain):not(.flat)::before, .task-row.flat.nested::before { content: ''; position: absolute; z-index: 1; top: 50%; left: max(25px, calc(3px + var(--indent))); width: 10px; height: 1px; background: #cfd9e8; pointer-events: none; }
@media (max-width: 900px) {
  .task-row { grid-template-columns: 20px 22px minmax(0, 1fr); }
  .task-row.in-chain { grid-template-columns: 20px 22px 22px minmax(0, 1fr); }
  .task-meta { grid-column: 3; flex-wrap: wrap; padding-left: 0; }
  .task-row.in-chain .task-meta { grid-column: 4; }
}
</style>
