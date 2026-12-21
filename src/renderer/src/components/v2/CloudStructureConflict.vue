<script setup>
import { GitBranch } from 'lucide-vue-next'

const props = defineProps({
  issue: { type: Object, required: true },
  modelValue: { type: Array, default: () => [] },
  busy: Boolean
})
const emit = defineEmits(['update:modelValue'])
const key = (item) => JSON.stringify([item.table, item.key, item.targetId])
const selected = (item) => props.modelValue.some((value) => key(value) === key(item))
function toggle(item, checked) {
  const next = props.modelValue.filter((value) => key(value) !== key(item))
  if (checked) next.push({ table: item.table, key: item.key, targetId: item.targetId })
  emit('update:modelValue', next)
}
</script>

<template>
  <section class="structure-conflict" aria-labelledby="structure-title">
    <h3 id="structure-title"><GitBranch :size="18" />事项关系互相冲突</h3>
    <p class="explanation">两台设备的调整合并后形成了循环。以下关系不能同时保留，事项内容尚未覆盖。</p>
    <ul class="relations">
      <li v-for="item in issue.relations" :key="key(item)" :class="{ removing: selected(item) }">
        <div class="relationship">
          <span class="source">{{ item.source === 'restored' ? '本次恢复' : item.source === 'local' ? '本机调整' : '云端已有' }}</span>
          <p v-if="item.table === 'task_dependencies'">
            先做<strong>{{ item.targetTitle }}</strong>，再做<strong>{{ item.title }}</strong>
          </p>
          <p v-else><strong>{{ item.title }}</strong>是<strong>{{ item.targetTitle }}</strong>的子任务</p>
        </div>
        <label>
          <input type="checkbox" :checked="selected(item)" :disabled="busy"
            :aria-label="`取消关系：${item.title} / ${item.targetTitle}`"
            @change="toggle(item, $event.target.checked)" />
          {{ selected(item) ? '将取消' : '取消这条关系' }}
        </label>
      </li>
    </ul>
    <p v-if="modelValue.length" class="effect">确认后取消所选关系，事项本身、负责人和时间不因此删除。未能解除全部循环时不会提交。</p>
  </section>
</template>

<style scoped>
.structure-conflict { margin: 20px 0; color: #303640; }
h3 { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; font-size: 16px; }
h3 svg { color: #9a6417; flex-shrink: 0; }
.explanation,.effect { margin: 10px 0 16px; color: #586476; font-size: 13px; line-height: 1.7; }
.relations { list-style: none; padding: 0; margin: 0; border-top: 1px solid #e5e9ee; }
.relations li { display: flex; flex-wrap: wrap; gap: 12px 18px; justify-content: space-between; align-items: center; padding: 16px 0; border-bottom: 1px solid #e5e9ee; }
.relationship { flex: 1 1 280px; min-width: 0; overflow-wrap: anywhere; }
.source { color: #637084; font-size: 12px; }
.relationship p { margin: 6px 0 0; line-height: 1.75; font-size: 14px; }
strong { font-weight: 600; margin: 0 3px; }
label { display: inline-flex; align-items: center; gap: 7px; font-size: 13px; cursor: pointer; min-width: 118px; min-height: 32px; }
input { accent-color: #376fe8; margin: 0; }
input:focus-visible { outline: 2px solid #7a9eea; outline-offset: 3px; }
.removing .relationship { color: #986227; }
.effect { color: #315d4d; }
</style>
