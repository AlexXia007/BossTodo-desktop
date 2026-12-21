<template>
  <div class="plan-tree">
    <button v-for="item in roots" :key="item.id" type="button" class="plan-item" :style="{ '--level': item.level }" :aria-label="`打开子任务：${item.title}`" @click="emit('select', item.id)">
      <span class="plan-line" />
      <span class="plan-dot" :data-status="item.status"><Check v-if="item.status === 'done'" :size="10" /></span>
      <span class="plan-copy">
        <span>{{ item.title }}</span>
        <small>
          <b :class="item.isRequired ? 'required-label' : 'optional-label'">{{ item.isRequired ? '必需' : '可选' }}</b>
          · {{ ownerDisplayName(item) || '未指定' }}
          <template v-if="item.isLocked"> · 等待前置事项</template>
        </small>
      </span>
    </button>
  </div>
</template>

<script setup>
import { ownerDisplayName } from '@/composables/userAddress'
import { computed } from 'vue'
import { Check } from 'lucide-vue-next'

const props = defineProps({ rootId: { type: String, required: true }, tasks: { type: Array, default: () => [] } })
const emit = defineEmits(['select'])

const roots = computed(() => {
  const result = []
  const walk = (parentId, level) => {
    props.tasks
      .filter((task) => task.parentTaskId === parentId && !task.isDeleted)
      .sort((a, b) => a.sortOrder - b.sortOrder)
      .forEach((task) => {
        result.push({ ...task, level })
        walk(task.id, level + 1)
      })
  }
  walk(props.rootId, 0)
  return result
})
</script>

<style scoped>
.plan-tree { display: grid; }
.plan-item { width: 100%; min-height: 42px; padding: 0 0 0 calc(var(--level) * 18px); border: 0; border-radius: 5px; background: transparent; font: inherit; display: grid; grid-template-columns: 12px 22px minmax(0, 1fr); align-items: stretch; text-align: left; cursor: pointer; }
.plan-item:hover { background: #f5f7fa; }
.plan-item:focus-visible { outline: 2px solid #6b93e8; outline-offset: -2px; }
.plan-line { width: 1px; background: #e3e7ed; justify-self: center; }
.plan-dot { align-self: center; width: 16px; height: 16px; border: 1.5px solid #9da6b2; border-radius: 50%; display: grid; place-items: center; color: white; background: white; }
.plan-dot[data-status='done'] { background: #33735f; border-color: #33735f; }
.plan-dot[data-status='doing'] { border-color: #376fe8; box-shadow: inset 0 0 0 3px white; background: #376fe8; }
.plan-copy { padding: 6px 0 7px; display: grid; gap: 2px; min-width: 0; }
.plan-copy span { font-size: 13px; color: #3a414c; overflow-wrap: anywhere; }
.plan-copy small { font-size: 11px; color: #8b929d; }
.plan-copy small b { font-size: 10px; font-weight: 600; }
.required-label { color: #8a5b12; }
.optional-label { color: #7d8793; }
</style>
