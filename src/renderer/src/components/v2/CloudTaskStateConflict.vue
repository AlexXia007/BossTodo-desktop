<script setup>
import { ListTodo } from 'lucide-vue-next'

const props = defineProps({
  issue: { type: Object, required: true },
  modelValue: { type: Array, default: () => [] },
  busy: Boolean
})
const emit = defineEmits(['update:modelValue'])
const selected = (item) => props.modelValue.find((choice) => choice.parentId === item.parentId)?.action
function choose(item, action) {
  emit('update:modelValue', [
    ...props.modelValue.filter((choice) => choice.parentId !== item.parentId),
    { parentId: item.parentId, action }
  ])
}
</script>

<template>
  <section class="task-state-conflict" aria-labelledby="task-state-title">
    <h3 id="task-state-title" class="section-title"><ListTodo :size="18" />主事项与子事项状态不一致</h3>
    <p class="explanation">主事项的状态与另一台设备保留的子事项不能同时成立。子事项不会自动完成、放弃或删除。</p>
    <article v-for="item in issue.groups" :key="item.parentId" class="state-item">
      <h4 class="task-title">{{ item.title }}<span class="status">{{ item.stateLabel }}</span></h4>
      <p class="affected-title">涉及的子事项</p>
      <ul class="effects">
        <li v-for="child in item.children" :key="child.id">{{ child.title }}</li>
      </ul>
      <fieldset class="choices">
        <legend class="legend">如何保留这组事项？</legend>
        <label class="choice">
          <input type="radio" :name="`task-state-${item.parentId}`" :checked="selected(item) === 'detach'"
            :disabled="busy" @change="choose(item, 'detach')" />
          保留主事项状态，子事项独立保留
        </label>
        <p class="hint">上述子事项不再属于这个主事项，内容、下级事项、负责人和提醒保持不变。</p>
        <label class="choice">
          <input type="radio" :name="`task-state-${item.parentId}`" :checked="selected(item) === 'reopen'"
            :disabled="busy || !item.canReopen" @change="choose(item, 'reopen')" />
          重新打开主事项，保留子事项关系
        </label>
        <ul v-if="item.canReopen" class="effects">
          <li v-for="task in item.reopens" :key="task.id">{{ task.title }} → {{ task.statusLabel }}</li>
        </ul>
        <p v-if="item.canReopen" class="hint">只重新打开列出的事项，不重启旧提醒，不恢复其他已删除的子事项。</p>
        <p v-else class="unavailable">{{ item.reopenReason }}</p>
      </fieldset>
    </article>
  </section>
</template>

<style scoped>
.task-state-conflict { margin: 20px 0; color: #303640; }
.section-title { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; font-size: 16px; }
.section-title svg { flex-shrink: 0; color: #9a6417; }
.explanation { color: #586476; font-size: 13px; line-height: 1.7; margin: 10px 0 18px; }
.state-item { padding: 16px 0; border-top: 1px solid #e5e9ee; }
.task-title { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 14px; font-size: 15px; overflow-wrap: anywhere; }
.status { font-size: 12px; font-weight: 400; color: #9a4a32; }
.affected-title,.legend { margin: 0 0 8px; font-size: 12px; color: #637084; }
.effects { padding-left: 24px; margin: 5px 0 14px; color: #536075; font-size: 13px; line-height: 1.8; overflow-wrap: anywhere; }
.choices { border: 0; padding: 0; margin: 18px 0 0; min-width: 0; }
.choice { display: flex; align-items: center; gap: 8px; min-height: 34px; font-size: 14px; line-height: 1.6; cursor: pointer; }
.choice input { margin: 0; flex-shrink: 0; accent-color: #376fe8; }
.choice input:focus-visible { outline: 2px solid #7a9eea; outline-offset: 3px; }
.hint,.unavailable { margin: 4px 0 14px 22px; font-size: 12px; color: #657184; line-height: 1.7; overflow-wrap: anywhere; }
.unavailable { color: #9a4a32; }
</style>
