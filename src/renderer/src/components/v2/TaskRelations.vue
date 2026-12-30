<script setup>
import { computed, shallowRef } from 'vue'
import { GitBranch, LockKeyhole } from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import { isTaskOverdue } from '@/utils/schedule-time'
import TaskRelationsDialog from './TaskRelationsDialog.vue'

const props = defineProps({
  task: { type: Object, required: true },
  showChildren: { type: Boolean, default: false }
})
const emit = defineEmits(['select'])
const relationTaskId = shallowRef('')
const store = useBossStore()
const conditions = computed(() => (props.task.isLocked ? props.task.blockingTasks || [] : [])
  .filter((task) => !task.isDeleted && !task.isAbandoned))
const children = computed(() => props.showChildren
  ? store.tasks.filter((task) => task.parentTaskId === props.task.id && !task.isDeleted && !task.isAbandoned)
  : [])
const completedChildren = computed(() => children.value.filter((task) => task.status === 'done').length)
const overdueChildren = computed(() => children.value.filter((task) => isTaskOverdue(task)).length)
// A card carries one line of context only: what the item is waiting for comes
// first, then the progress of its children. Full predecessor and successor
// lists stay in the relations dialog and the detail timeline.
const summary = computed(() => {
  if (conditions.value.length) return { kind: 'waiting', count: conditions.value.length, first: conditions.value[0] }
  if (children.value.length) return { kind: 'children', first: props.task }
  return null
})
function viewTask(taskId) {
  relationTaskId.value = ''
  emit('select', taskId)
}
</script>

<template>
  <div v-if="summary" class="task-relations">
    <button
      v-if="summary.kind === 'waiting'"
      type="button"
      class="relation-chip"
      data-testid="condition-relation"
      :title="`等待：${conditions.map((item) => item.title).join('、')}`"
      @click.stop="relationTaskId = summary.first.id"
    >
      <LockKeyhole :size="12" aria-hidden="true" />
      <span>等待</span>
      <template v-if="summary.count > 1"><b>{{ summary.count }} 项</b><span class="more">· {{ summary.first.title }}</span></template>
      <b v-else>{{ summary.first.title }}</b>
    </button>
    <button
      v-else
      type="button"
      class="relation-chip"
      data-testid="children-relation"
      title="查看完整子任务"
      @click.stop="relationTaskId = task.id"
    >
      <GitBranch :size="12" aria-hidden="true" />
      <span>子任务 {{ completedChildren }}/{{ children.length }} 完成</span>
      <span v-if="overdueChildren" class="overdue-children">· {{ overdueChildren }} 项已过期</span>
    </button>
  </div>
  <TaskRelationsDialog v-if="relationTaskId" :task-id="task.id" :initial-focus-id="relationTaskId" :tasks="store.tasks" @close="relationTaskId = ''" @select="viewTask" />
</template>

<style scoped>
.task-relations { margin-top: 4px; min-width: 0; font-size: 12px; line-height: 1.5; }
.relation-chip { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; padding: 1px 8px; border: 0; border-radius: 9px; background: #f1f3f6; color: #5c6573; font: inherit; text-align: left; cursor: pointer; }
.relation-chip:hover, .relation-chip:focus-visible { background: #e8edf5; color: #245fce; }
.relation-chip svg { flex: none; color: #c28b2c; }
.relation-chip b { font-weight: 500; color: #3f4754; min-width: 0; max-width: 320px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.relation-chip .more { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #8a929f; }
.overdue-children { color: #b4473d; }
</style>
