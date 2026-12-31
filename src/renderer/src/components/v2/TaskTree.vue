<script setup>
import { computed, nextTick, reactive, ref } from 'vue'
import { Inbox } from 'lucide-vue-next'
import TaskTreeLevel from './TaskTreeLevel.vue'
import { buildLevelUnits, buildTaskChainLayout, flattenUnits } from './taskChainLayout'
import { buildTaskChainColorMap } from './taskChainColors'

const props = defineProps({
  tasks: { type: Array, default: () => [] },
  allTasks: { type: Array, default: () => [] },
  selectedId: { type: String, default: null },
  flat: { type: Boolean, default: false },
  sameDayHierarchy: { type: Boolean, default: false },
  hierarchyEnabled: { type: Boolean, default: true },
  reorderEnabled: { type: Boolean, default: false },
  sortMode: { type: String, default: 'default' },
  transitioningIds: { type: Array, default: () => [] }
})
const emit = defineEmits(['select', 'view-task', 'complete', 'move', 'move-group', 'reorder-chain', 'insert-into-chain', 'move-to-sidebar', 'request-chain-edit'])
const treeElement = ref(null)
const revealPath = ref([])
const emptyDragState = () => ({
  sourceId: null,
  sourceChainId: null,
  kind: '',
  targetId: null,
  targetChainId: null,
  mode: '',
  sidebarCategory: null,
  pointerX: 0,
  pointerY: 0,
  previewWidth: 280,
  previewTitle: '',
  previewDetail: '',
  previewDue: '',
  dropHint: ''
})
const dragState = reactive(emptyDragState())
const unlockedChains = reactive(new Set())

function unlockChain(chainId) {
  if (chainId) unlockedChains.add(chainId)
}

const chainLayout = computed(() => buildTaskChainLayout(props.allTasks))
const chainColorMap = computed(() => buildTaskChainColorMap(chainLayout.value.chains.keys()))
const byId = computed(() => new Map(props.allTasks.map((task) => [task.id, task])))

function taskSortTime(task) {
  const value = task.dueAt || task.startAt || task.endAt
  const time = value ? new Date(value).getTime() : Number.NaN
  return Number.isFinite(time) ? time : null
}

function compareTasks(a, b) {
  if (props.sortMode === 'default') {
    return Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned)) || a.sortOrder - b.sortOrder
  }
  const aTime = taskSortTime(a)
  const bTime = taskSortTime(b)
  if (aTime === null && bTime !== null) return 1
  if (aTime !== null && bTime === null) return -1
  if (aTime !== null && bTime !== null && aTime !== bTime) {
    return props.sortMode === 'time-desc' ? bTime - aTime : aTime - bTime
  }
  return Number(Boolean(b.isPinned)) - Number(Boolean(a.isPinned)) || a.sortOrder - b.sortOrder
}

// Related items stay together: a chain of predecessors and successors is placed
// where its first step sits and keeps its top-to-bottom order inside the group.
function orderClusters(items) {
  const groups = new Map()
  for (const [index, task] of items.entries()) {
    const key = chainLayout.value.metaById.get(task.id)?.chainId || `task:${task.id}`
    if (!groups.has(key)) groups.set(key, { key, items: [], index, pinned: false })
    const group = groups.get(key)
    group.items.push(task)
    group.pinned = group.pinned || Boolean(task.isPinned)
  }
  for (const group of groups.values()) {
    if (group.key.startsWith('task:')) {
      group.anchor = taskSortTime(group.items[0])
      continue
    }
    const chain = chainLayout.value.chains.get(group.key)
    const rank = new Map(chain.orderedIds.map((id, position) => [id, position]))
    group.items.sort((a, b) => (rank.get(a.id) ?? 0) - (rank.get(b.id) ?? 0))
    group.anchor = taskSortTime(group.items[0])
  }
  const direction = props.sortMode === 'time-desc' ? -1 : 1
  return [...groups.values()]
    .sort((a, b) => Number(b.pinned) - Number(a.pinned)
      || Number(a.anchor === null) - Number(b.anchor === null)
      || ((a.anchor ?? 0) - (b.anchor ?? 0)) * direction
      || a.index - b.index)
    .flatMap((group) => group.items)
}

const displayItems = computed(() => {
  const tasks = props.flat ? props.tasks.filter((task) => !task.filterContext) : props.tasks
  const allowed = new Set(tasks.map((task) => task.id))
  const nodes = new Map(tasks.map((task) => [task.id, {
    ...task,
    dependencyMeta: chainLayout.value.metaById.get(task.id) || null,
    chainColorIndex: chainColorMap.value.get(chainLayout.value.metaById.get(task.id)?.chainId) ?? 0,
    children: []
  }]))
  const roots = []
  nodes.forEach((node) => {
    const parent = allowed.has(node.parentTaskId) ? nodes.get(node.parentTaskId) : null
    const sameDay = parent && node.dueAt && parent.dueAt
      && new Date(node.dueAt).toDateString() === new Date(parent.dueAt).toDateString()
    if (parent && (!props.flat || (props.sameDayHierarchy && sameDay))) parent.children.push(node)
    else roots.push(node)
  })
  const sort = (items) => {
    items.sort(compareTasks)
    items.forEach((item) => sort(item.children))
  }
  sort(roots)
  return orderClusters(roots)
})

async function revealTask(taskId) {
  function findPath(items, ancestors = []) {
    for (const task of items) {
      if (task.id === taskId) return ancestors
      const path = findPath(task.children, [...ancestors, task.id])
      if (path) return path
    }
    return null
  }
  const path = findPath(displayItems.value)
  if (!path) return
  revealPath.value = path
  await nextTick()
  treeElement.value?.querySelector(`.task-row[data-task-id="${CSS.escape(taskId)}"]`)
    ?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'auto' })
}

defineExpose({ revealTask, unlockChain })

function startDrag(payload) {
  Object.assign(dragState, {
    ...emptyDragState(),
    sourceId: payload.sourceId,
    sourceChainId: payload.sourceChainId,
    kind: payload.kind,
    pointerX: payload.pointerX || 0,
    pointerY: payload.pointerY || 0,
    previewWidth: payload.previewWidth || 280,
    previewTitle: payload.previewTitle || '',
    previewDetail: payload.previewDetail || '',
    previewDue: payload.previewDue || ''
  })
}

function updateDragHover(payload) {
  Object.assign(dragState, {
    targetId: payload.targetId,
    targetChainId: payload.targetChainId,
    mode: payload.mode,
    sidebarCategory: payload.sidebarCategory || null,
    pointerX: payload.pointerX ?? dragState.pointerX,
    pointerY: payload.pointerY ?? dragState.pointerY,
    dropHint: payload.dropHint || ''
  })
}

function endDrag() {
  Object.assign(dragState, emptyDragState())
}

function handleSidebarDrop(payload) {
  const moveChain = payload.category.startsWith('list:') || ['today', 'tomorrow', 'recent7', 'inbox', 'doing', 'planned'].includes(payload.category)
  const chain = moveChain && payload.kind === 'chain' && payload.sourceChainId
    ? chainLayout.value.chains.get(payload.sourceChainId)
    : null
  emit('move-to-sidebar', {
    ...payload,
    taskIds: chain?.orderedIds || [payload.sourceId]
  })
}

function toggleChainLock(chainId) {
  const chain = chainLayout.value.chains.get(chainId)
  const visibleIds = new Set(props.tasks.map((task) => task.id))
  if (chain && chain.orderedIds.some((id) => !visibleIds.has(id))) {
    unlockedChains.add(chainId)
    emit('request-chain-edit', { chainId })
    return
  }
  if (unlockedChains.has(chainId)) unlockedChains.delete(chainId)
  else unlockedChains.add(chainId)
}

function siblingTasks(parentTaskId, listId, excludedIds = new Set()) {
  return props.allTasks
    .filter((task) => !task.isDeleted
      && task.parentTaskId === parentTaskId
      && task.listId === listId
      && !excludedIds.has(task.id))
    .map((task) => ({
      ...task,
      dependencyMeta: chainLayout.value.metaById.get(task.id) || null,
      chainColorIndex: chainColorMap.value.get(chainLayout.value.metaById.get(task.id)?.chainId) ?? 0,
      children: []
    }))
}

function insertBeforeOrAfter(orderedIds, movingIds, targetIds, mode) {
  const targetStart = orderedIds.findIndex((id) => targetIds.includes(id))
  if (targetStart < 0) return null
  const targetEnd = targetStart + targetIds.length
  const insertionIndex = mode === 'before' ? targetStart : targetEnd
  const result = [...orderedIds]
  result.splice(insertionIndex, 0, ...movingIds)
  return result
}

function moveAroundUnit({ movingIds, target, targetChainId, mode }) {
  const parentTaskId = target.parentTaskId || null
  const listId = target.listId
  const excludedIds = new Set(movingIds)
  const units = buildLevelUnits(siblingTasks(parentTaskId, listId, excludedIds), chainLayout.value.chains)
  const orderedIds = flattenUnits(units)
  const targetUnit = targetChainId
    ? units.find((unit) => unit.kind === 'chain' && unit.id === targetChainId)
    : units.find((unit) => unit.kind === 'task' && unit.task.id === target.id)
  if (!targetUnit) return null
  const targetIds = targetUnit.kind === 'chain'
    ? targetUnit.members.map((item) => item.id)
    : [targetUnit.task.id]
  const nextOrder = insertBeforeOrAfter(orderedIds, movingIds, targetIds, mode)
  return nextOrder ? { parentTaskId, listId, orderedIds: nextOrder } : null
}

function handleDrop({ sourceId, sourceChainId, targetId, targetChainId, kind, mode }) {
  const source = byId.value.get(sourceId)
  const target = byId.value.get(targetId)
  if (!source || !target) return endDrag()
  if (!props.hierarchyEnabled) {
    if (mode === 'child' || mode === 'outdent') return endDrag()
    if ((source.parentTaskId || null) !== (target.parentTaskId || null)) return endDrag()
  }

  if (kind === 'chain-item') {
    const chain = chainLayout.value.chains.get(sourceChainId)
    if (!chain || targetChainId !== sourceChainId) return endDrag()
    const orderedIds = chain.orderedIds.filter((id) => id !== sourceId)
    const targetIndex = orderedIds.indexOf(targetId)
    if (targetIndex < 0) return endDrag()
    orderedIds.splice(mode === 'before' ? targetIndex : targetIndex + 1, 0, sourceId)
    emit('reorder-chain', { orderedIds })
    return endDrag()
  }

  if (kind === 'chain') {
    const chain = chainLayout.value.chains.get(sourceChainId)
    if (!chain || targetChainId === sourceChainId) return endDrag()
    const placement = moveAroundUnit({ movingIds: chain.orderedIds, target, targetChainId, mode })
    if (placement) emit('move-group', { taskIds: chain.orderedIds, ...placement })
    return endDrag()
  }

  if (targetChainId) {
    const chain = chainLayout.value.chains.get(targetChainId)
    if (kind === 'task' && chain && unlockedChains.has(targetChainId)) {
      const orderedIds = chain.orderedIds.filter((id) => id !== sourceId)
      const targetIndex = orderedIds.indexOf(targetId)
      if (targetIndex < 0) return endDrag()
      orderedIds.splice(mode === 'before' ? targetIndex : targetIndex + 1, 0, sourceId)
      const nextChainId = `chain:${[...orderedIds].sort().join('|')}`
      unlockedChains.add(nextChainId)
      emit('insert-into-chain', {
        taskId: sourceId,
        chainIds: chain.orderedIds,
        orderedIds
      })
      return endDrag()
    }
    const placement = moveAroundUnit({ movingIds: [sourceId], target, targetChainId, mode })
    if (placement) emit('move', { taskId: sourceId, ...placement })
    return endDrag()
  }

  let parentTaskId = target.parentTaskId || null
  let listId = target.listId
  let siblings
  if (mode === 'child') {
    parentTaskId = target.id
    siblings = props.allTasks
      .filter((task) => task.parentTaskId === parentTaskId && task.id !== sourceId && !task.isDeleted)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((task) => task.id)
    siblings.push(sourceId)
  } else if (mode === 'outdent') {
    const parent = byId.value.get(target.parentTaskId)
    parentTaskId = parent?.parentTaskId || null
    listId = parent?.listId || target.listId
    siblings = props.allTasks
      .filter((task) => task.parentTaskId === parentTaskId && task.id !== sourceId && !task.isDeleted)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((task) => task.id)
    const parentIndex = siblings.indexOf(parent?.id)
    siblings.splice(parentIndex + 1, 0, sourceId)
  } else {
    siblings = props.allTasks
      .filter((task) => task.parentTaskId === parentTaskId && task.listId === listId && task.id !== sourceId && !task.isDeleted)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .map((task) => task.id)
    const targetIndex = siblings.indexOf(targetId)
    siblings.splice(mode === 'before' ? targetIndex : targetIndex + 1, 0, sourceId)
  }
  emit('move', { taskId: sourceId, parentTaskId, listId, orderedIds: siblings })
  endDrag()
}
</script>

<template>
  <div ref="treeElement" class="task-tree" :class="{ empty: !displayItems.length }">
    <TaskTreeLevel
      v-if="displayItems.length"
      :items="displayItems"
      :flat="flat"
      :selected-id="selectedId"
      :reveal-path="revealPath"
      :hierarchy-enabled="hierarchyEnabled"
      :reorder-enabled="reorderEnabled"
      :drag-state="dragState"
      :chains="chainLayout.chains"
      :unlocked-chains="unlockedChains"
      :transitioning-ids="transitioningIds"
      @select="emit('select', $event)"
      @view-task="emit('view-task', $event)"
      @complete="emit('complete', $event)"
      @drag-start="startDrag"
      @drag-hover="updateDragHover"
      @drag-end="endDrag"
      @drop-task="handleDrop"
      @drop-sidebar="handleSidebarDrop"
      @toggle-chain-lock="toggleChainLock"
      @request-chain-edit="emit('request-chain-edit', $event)"
    />
    <div v-else class="empty-state">
      <Inbox :size="28" />
      <strong>这里还没有事项</strong>
      <span>先记下来，再决定什么时候处理。</span>
    </div>
    <Teleport to="body">
      <div
        v-if="dragState.sourceId"
        class="task-drag-ghost"
        data-drag-ghost="true"
        :style="{
          width: dragState.previewWidth + 'px',
          transform: `translate3d(${dragState.pointerX + 16}px, ${dragState.pointerY - 18}px, 0) rotate(1.5deg)`
        }"
      >
        <strong>{{ dragState.previewTitle }}</strong>
        <span v-if="dragState.previewDetail">{{ dragState.previewDetail }}</span>
        <small v-if="dragState.dropHint || dragState.previewDue">{{ dragState.dropHint || dragState.previewDue }}</small>
      </div>
    </Teleport>
  </div>
</template>

<style scoped>
.task-tree { min-height: 220px; background: #fff; }
.empty-state { height: 300px; display: grid; place-content: center; justify-items: center; gap: 8px; color: #9aa1ac; }
.empty-state strong { color: #5c6573; font-size: 14px; }
.empty-state span { font-size: 12px; }
.task-drag-ghost {
  position: fixed;
  top: 0;
  left: 0;
  z-index: 80;
  pointer-events: none;
  padding: 10px 12px;
  border: 1px solid #d5deea;
  border-radius: 8px;
  background: rgba(255,255,255,.96);
  box-shadow: 0 10px 28px rgba(32,42,58,.18);
  display: grid;
  gap: 4px;
  color: #20242b;
}
.task-drag-ghost strong { font-size: 14px; line-height: 1.35; overflow-wrap: anywhere; }
.task-drag-ghost span { color: #7b838f; font-size: 12px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.task-drag-ghost small { color: #376fe8; font-size: 11px; }
</style>
