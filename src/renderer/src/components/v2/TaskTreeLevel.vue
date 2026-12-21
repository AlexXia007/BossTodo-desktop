<script setup>
import { computed, reactive, watch } from 'vue'
import TaskChainGroup from './TaskChainGroup.vue'
import TaskTreeItem from './TaskTreeItem.vue'
import { buildLevelUnits } from './taskChainLayout'

defineOptions({ name: 'TaskTreeLevel' })

const props = defineProps({
  items: { type: Array, default: () => [] },
  level: { type: Number, default: 0 },
  flat: { type: Boolean, default: false },
  selectedId: { type: String, default: null },
  revealPath: { type: Array, default: () => [] },
  hierarchyEnabled: { type: Boolean, default: true },
  reorderEnabled: { type: Boolean, default: false },
  dragState: { type: Object, required: true },
  chains: { type: Map, required: true },
  unlockedChains: { type: Set, required: true },
  transitioningIds: { type: Array, default: () => [] }
})

const emit = defineEmits([
  'select', 'view-task', 'complete', 'drag-start', 'drag-hover', 'drag-end', 'drop-task', 'drop-sidebar', 'toggle-chain-lock', 'request-chain-edit'
])
const collapsedIds = reactive(new Set())
watch(() => props.revealPath, (path) => {
  path.forEach((taskId) => collapsedIds.delete(taskId))
}, { immediate: true })
// Keep dependency-chain grouping in date views even when parent hierarchy is flat.
const units = computed(() => buildLevelUnits(props.items, props.chains))

function isExpanded(taskId) {
  return !collapsedIds.has(taskId)
}

function toggleTask(taskId) {
  if (collapsedIds.has(taskId)) collapsedIds.delete(taskId)
  else collapsedIds.add(taskId)
}

function chainEditable(unit) {
  return unit.linear && !unit.partial && unit.sameContext
}
</script>

<template>
  <div class="task-level" :style="{ '--branch-depth': level }">
    <template v-for="unit in units" :key="unit.id">
      <TaskChainGroup
        v-if="unit.kind === 'chain'"
        :unit="unit"
        :level="level"
        :unlocked="unlockedChains.has(unit.id)"
        :drag-state="dragState"
      >
        <div v-for="task in unit.members" :key="task.id" class="chain-entry">
          <TaskTreeItem
            :task="task"
            :flat="flat"
            :level="level"
            :has-children="Boolean(task.children?.length)"
            :expanded="isExpanded(task.id)"
            :selected-id="selectedId"
            :hierarchy-enabled="hierarchyEnabled"
            :reorder-enabled="reorderEnabled"
            :drag-state="dragState"
            :breadcrumb="task.breadcrumb || ''"
            :dependency-meta="task.dependencyMeta || null"
            :chain-id="unit.id"
            :chain-position="unit.memberPositions.get(task.id)"
            :chain-length="unit.members.length"
            :chain-unlocked="unlockedChains.has(unit.id)"
            :chain-editable="chainEditable(unit)"
            :chain-partial="unit.partial"
            :chain-total="unit.total"
            :transitioning="transitioningIds.includes(task.id)"
            @toggle="toggleTask(task.id)"
            @select="emit('select', $event)"
            @view-task="emit('view-task', $event)"
            @complete="emit('complete', $event)"
            @drag-start="emit('drag-start', $event)"
            @drag-hover="emit('drag-hover', $event)"
            @drag-end="emit('drag-end')"
            @drop-task="emit('drop-task', $event)"
            @drop-sidebar="emit('drop-sidebar', $event)"
            @toggle-chain-lock="emit('toggle-chain-lock', $event)"
          />
          <TaskTreeLevel
            v-if="isExpanded(task.id) && task.children?.length"
            class="task-children"
            :items="task.children"
            :flat="flat"
            :level="level + 1"
            :selected-id="selectedId"
            :reveal-path="revealPath"
            :hierarchy-enabled="hierarchyEnabled"
            :reorder-enabled="reorderEnabled"
            :drag-state="dragState"
            :chains="chains"
            :unlocked-chains="unlockedChains"
            :transitioning-ids="transitioningIds"
            @select="emit('select', $event)"
            @view-task="emit('view-task', $event)"
            @complete="emit('complete', $event)"
            @drag-start="emit('drag-start', $event)"
            @drag-hover="emit('drag-hover', $event)"
            @drag-end="emit('drag-end')"
            @drop-task="emit('drop-task', $event)"
            @drop-sidebar="emit('drop-sidebar', $event)"
            @toggle-chain-lock="emit('toggle-chain-lock', $event)"
            @request-chain-edit="emit('request-chain-edit', $event)"
          />
        </div>
      </TaskChainGroup>

      <div v-else class="task-entry">
        <TaskTreeItem
          :task="unit.task"
          :flat="flat"
          :level="level"
          :has-children="Boolean(unit.task.children?.length)"
          :expanded="isExpanded(unit.task.id)"
          :selected-id="selectedId"
          :hierarchy-enabled="hierarchyEnabled"
          :reorder-enabled="reorderEnabled"
          :drag-state="dragState"
          :breadcrumb="unit.task.breadcrumb || ''"
          :dependency-meta="unit.task.dependencyMeta || null"
          :transitioning="transitioningIds.includes(unit.task.id)"
          @toggle="toggleTask(unit.task.id)"
          @select="emit('select', $event)"
          @view-task="emit('view-task', $event)"
          @complete="emit('complete', $event)"
          @drag-start="emit('drag-start', $event)"
          @drag-hover="emit('drag-hover', $event)"
          @drag-end="emit('drag-end')"
          @drop-task="emit('drop-task', $event)"
          @drop-sidebar="emit('drop-sidebar', $event)"
        />
        <TaskTreeLevel
          v-if="isExpanded(unit.task.id) && unit.task.children?.length"
          class="task-children"
          :items="unit.task.children"
          :flat="flat"
          :level="level + 1"
          :selected-id="selectedId"
          :reveal-path="revealPath"
          :hierarchy-enabled="hierarchyEnabled"
          :reorder-enabled="reorderEnabled"
          :drag-state="dragState"
          :chains="chains"
          :unlocked-chains="unlockedChains"
          :transitioning-ids="transitioningIds"
          @select="emit('select', $event)"
          @view-task="emit('view-task', $event)"
          @complete="emit('complete', $event)"
          @drag-start="emit('drag-start', $event)"
          @drag-hover="emit('drag-hover', $event)"
          @drag-end="emit('drag-end')"
          @drop-task="emit('drop-task', $event)"
          @drop-sidebar="emit('drop-sidebar', $event)"
          @toggle-chain-lock="emit('toggle-chain-lock', $event)"
          @request-chain-edit="emit('request-chain-edit', $event)"
        />
      </div>
    </template>
  </div>
</template>

<style scoped>
.task-level { position: relative; }
.task-children { position: relative; }
.task-children::before { content: ''; position: absolute; z-index: 1; top: 0; bottom: 31px; left: calc(3px + var(--branch-depth) * 22px); border-left: 1px dashed #dce2ea; pointer-events: none; }
</style>
