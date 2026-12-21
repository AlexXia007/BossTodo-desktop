<script setup>
import { computed, shallowRef } from 'vue'
import { Check, ChevronRight, CornerDownRight, GitBranch, LockKeyhole } from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import { isTaskOverdue } from '@/utils/schedule-time'
import TaskRelationsDialog from './TaskRelationsDialog.vue'

const props = defineProps({
  task: { type: Object, required: true },
  showParent: { type: Boolean, default: false },
  showChildren: { type: Boolean, default: false }
})
const emit = defineEmits(['select'])
const relationTaskId = shallowRef('')
const store = useBossStore()
const byId = computed(() => new Map(store.tasks.map((task) => [task.id, task])))
const ancestors = computed(() => {
  if (!props.showParent) return []
  const result = []
  const visited = new Set([props.task.id])
  let parent = byId.value.get(props.task.parentTaskId)
  while (parent && !visited.has(parent.id)) {
    if (parent.isDeleted || parent.isAbandoned) break
    visited.add(parent.id)
    result.unshift(parent)
    parent = byId.value.get(parent.parentTaskId)
  }
  return result
})
const conditions = computed(() => {
  const source = props.task.isLocked
    ? props.task.blockingTasks || []
    : (props.task.dependencyIds || []).map((id) => byId.value.get(id)).filter(Boolean)
  return source.filter((task) => !task.isDeleted && !task.isAbandoned)
})
const conditionLabel = computed(() => props.task.isLocked
  ? props.task.lockInherited ? '上级待解锁' : '等待完成'
  : '前置已完成')
const children = computed(() => props.showChildren
  ? store.tasks.filter((task) => task.parentTaskId === props.task.id && !task.isDeleted && !task.isAbandoned)
  : [])
const completedChildren = computed(() => children.value.filter((task) => task.status === 'done').length)
const overdueChildren = computed(() => children.value.filter((task) => isTaskOverdue(task)).length)
const successors = computed(() => store.tasks.filter((task) => !task.isDeleted && !task.isAbandoned
  && task.status !== 'done' && (task.dependencyIds || []).includes(props.task.id)))
function viewTask(taskId) {
  relationTaskId.value = ''
  emit('select', taskId)
}
</script>

<template>
  <div v-if="ancestors.length || conditions.length || children.length || successors.length" class="task-relations">
    <div v-if="ancestors.length" class="relation-line parent-relation" data-testid="parent-relation">
      <CornerDownRight :size="12" aria-hidden="true" /><span class="relation-label">所属：</span>
      <template v-for="(parent, index) in ancestors" :key="parent.id">
        <ChevronRight v-if="index" :size="11" aria-hidden="true" />
        <button type="button" class="relation-link" :title="parent.title" :aria-label="`查看所属任务关系：${parent.title}`" @click.stop="relationTaskId = parent.id">{{ parent.title }}</button>
      </template>
    </div>
    <div v-if="conditions.length" class="relation-line condition-relation" :class="{ waiting: task.isLocked }" data-testid="condition-relation">
      <LockKeyhole v-if="task.isLocked" :size="12" aria-hidden="true" /><Check v-else :size="12" aria-hidden="true" />
      <span class="relation-label">{{ conditionLabel }}：</span>
      <button v-for="condition in conditions" :key="condition.id" type="button" class="relation-link" :title="condition.title" :aria-label="`查看前置任务关系：${condition.title}`" @click.stop="relationTaskId = condition.id">{{ condition.title }}</button>
    </div>
    <button v-if="children.length" type="button" class="relation-line children-relation" data-testid="children-relation" title="查看完整子任务" @click.stop="relationTaskId = task.id">
      <GitBranch :size="12" aria-hidden="true" /><span>子任务 {{ completedChildren }}/{{ children.length }} 完成</span>
      <span v-if="overdueChildren" class="overdue-children">· {{ overdueChildren }} 项已过期</span>
    </button>
    <div v-if="successors.length" class="relation-line successor-relation" data-testid="successor-relation">
      <GitBranch :size="12" aria-hidden="true" /><span class="relation-label">{{ task.status === 'done' ? '后续任务' : '完成后解锁' }}：</span>
      <button v-for="successor in successors" :key="successor.id" type="button" class="relation-link" :title="successor.title" :aria-label="`查看后续任务关系：${successor.title}`" @click.stop="relationTaskId = successor.id">{{ successor.title }}</button>
    </div>
  </div>
  <TaskRelationsDialog v-if="relationTaskId" :task-id="task.id" :initial-focus-id="relationTaskId" :tasks="store.tasks" @close="relationTaskId = ''" @select="viewTask" />
</template>

<style scoped>
.task-relations { display: grid; gap: 4px; margin-top: 5px; min-width: 0; color: #6b7583; font-size: 12px; line-height: 1.5; }
.relation-line { display: flex; flex-wrap: wrap; align-items: center; gap: 3px; min-width: 0; }
.relation-line svg, .relation-label { flex: none; }
.relation-link { min-width: 0; max-width: 100%; padding: 0; border: 0; border-radius: 0; background: transparent; color: #586c89; font: inherit; text-align: left; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
.relation-link:hover, .relation-link:focus-visible { color: #245fce; text-decoration: underline; }
.condition-relation.waiting { color: #95621f; }
.condition-relation.waiting .relation-link { color: #95621f; }
.children-relation { justify-self: start; padding: 0; border: 0; background: transparent; color: inherit; font: inherit; text-align: left; cursor: pointer; }
.children-relation:hover { color: #245fce; }
.overdue-children { color: #b4473d; }
</style>
