<script setup>
import { ArrowDownUp } from 'lucide-vue-next'

const props = defineProps({
  issue: { type: Object, required: true },
  modelValue: { type: Array, default: () => [] },
  busy: Boolean
})
const emit = defineEmits(['update:modelValue'])
const selected = (group) => props.modelValue.find((choice) => choice.groupId === group.groupId)?.side
function choose(group, side) {
  emit('update:modelValue', [
    ...props.modelValue.filter((choice) => choice.groupId !== group.groupId),
    { groupId: group.groupId, side }
  ])
}
</script>

<template>
  <section class="ordering-conflict" aria-labelledby="ordering-title">
    <h3 id="ordering-title" class="section-title"><ArrowDownUp :size="18" />任务顺序同时被修改</h3>
    <p class="explanation">请选择保留哪套顺序。新增事项也会保留，已删除或移出的事项不会被移回。</p>
    <article v-for="group in issue.groups" :key="group.groupId" class="ordering-group">
      <h4 class="group-title">{{ group.title }}</h4>
      <div class="order-columns">
        <div class="order-column">
          <p class="column-title">本机这次调整</p>
          <ol>
            <li v-for="(item, index) in group.localItems" :key="item.id">
              <span class="position">{{ index + 1 }}</span><span>{{ item.title }}</span>
            </li>
          </ol>
          <div v-if="group.includeDependencies" class="relations">
            <p class="column-title">前置关系</p>
            <p v-for="edge in group.localRelations" :key="`${edge.taskId}:${edge.targetId}`" class="relation">
              {{ edge.targetTitle }} → {{ edge.title }}
            </p>
            <p v-if="!group.localRelations.length" class="relation">无前置关系</p>
          </div>
          <label class="choice">
            <input type="radio" :name="`ordering-${group.groupId}`" :checked="selected(group) === 'local'"
              :disabled="busy" @change="choose(group, 'local')" />
            保留本机顺序{{ group.includeDependencies ? '与前置关系' : '' }}
          </label>
        </div>
        <div class="order-column">
          <p class="column-title">云端当前顺序</p>
          <ol>
            <li v-for="(item, index) in group.remoteItems" :key="item.id">
              <span class="position">{{ index + 1 }}</span><span>{{ item.title }}</span>
            </li>
          </ol>
          <div v-if="group.includeDependencies" class="relations">
            <p class="column-title">前置关系</p>
            <p v-for="edge in group.remoteRelations" :key="`${edge.taskId}:${edge.targetId}`" class="relation">
              {{ edge.targetTitle }} → {{ edge.title }}
            </p>
            <p v-if="!group.remoteRelations.length" class="relation">无前置关系</p>
          </div>
          <label class="choice">
            <input type="radio" :name="`ordering-${group.groupId}`" :checked="selected(group) === 'remote'"
              :disabled="busy" @change="choose(group, 'remote')" />
            保留云端顺序{{ group.includeDependencies ? '与前置关系' : '' }}
          </label>
        </div>
      </div>
    </article>
  </section>
</template>

<style scoped>
.ordering-conflict { margin: 20px 0; color: #303640; }
.section-title { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; font-size: 16px; }
.section-title svg { flex-shrink: 0; color: #9a6417; }
.explanation { color: #586476; font-size: 13px; line-height: 1.7; margin: 10px 0 18px; }
.ordering-group { border-top: 1px solid #e5e9ee; padding: 16px 0; }
.group-title { margin: 0 0 12px; font-size: 14px; overflow-wrap: anywhere; }
.order-columns { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 18px; }
.order-column { min-width: 0; border: 1px solid #e5e9ee; padding: 12px; }
.column-title { margin: 0 0 8px; color: #637084; font-size: 12px; }
ol { list-style: none; padding: 0; margin: 0 0 12px; }
li { display: flex; gap: 8px; align-items: flex-start; padding: 5px 0; font-size: 13px; line-height: 1.5; overflow-wrap: anywhere; }
.position { flex: 0 0 20px; color: #376fe8; font-weight: 600; }
.relations { padding-top: 10px; margin-bottom: 12px; border-top: 1px solid #e5e9ee; }
.relation { font-size: 13px; line-height: 1.6; margin: 4px 0; overflow-wrap: anywhere; }
.choice { display: flex; align-items: center; gap: 8px; min-height: 32px; font-size: 13px; cursor: pointer; }
input { margin: 0; accent-color: #376fe8; flex-shrink: 0; }
input:focus-visible { outline: 2px solid #7a9eea; outline-offset: 3px; }
@media (max-width: 620px) { .order-columns { grid-template-columns: 1fr; gap: 10px; } }
</style>
