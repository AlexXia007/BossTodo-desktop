<template>
  <TaskDetailField class="children-editor" :icon="ListTree" label="子任务">
    <div class="children-content">
    <div v-if="children.length" class="children-heading"><span>{{ completed }} / {{ children.length }}</span><progress :value="completed" :max="children.length" aria-label="子任务完成进度" /></div>
    <button v-if="children.length || !adding" class="link-existing" type="button" title="关联已有任务" aria-label="关联已有任务" :aria-expanded="relationsOpen" @click="relationsOpen = !relationsOpen"><Link2 :size="15" /></button>
    <div v-for="child in children" :key="child.id" class="child-row" :data-child-id="child.id">
      <button class="child-state" :class="{ done: child.status === 'done' }" type="button" :aria-label="child.status === 'done' ? '重新打开子任务' : '完成子任务'" :aria-pressed="child.status === 'done'" :title="child.status === 'done' ? '重新打开' : '标记完成'" @click="emit('toggle-complete', child)"><Check v-if="child.status === 'done'" :size="12" /><Circle v-else :size="15" /></button>
      <span class="child-title" :class="{ done: child.status === 'done' }" :title="child.title">{{ child.title }}</span>
      <div class="child-actions">
        <button type="button" :title="dateLabel(child)" aria-label="子任务时间" :class="{ assigned: child.dueAt || child.startAt }" @click="emit('schedule', child)"><CalendarDays :size="15" /></button>
        <CompactTaskPicker :icon="UserRoundPlus" label="子任务负责人" placeholder="我负责" icon-only person :options="ownerOptions" :selected-ids="[child.ownerType === 'contact' && child.ownerContactId ? child.ownerContactId : 'boss']" @change="emit('owner', child.id, $event[0])" />
        <button type="button" title="查看详情" aria-label="查看子任务详情" @click="emit('view', child.id)"><ChevronRight :size="16" /></button>
      </div>
    </div>
    <form v-if="adding" class="child-entry" @submit.prevent="submit">
      <Plus :size="15" /><input ref="input" v-model="title" placeholder="子任务名称" aria-label="子任务名称" :disabled="saving" @keydown="onKeydown" />
      <button type="submit" title="添加子任务" aria-label="保存子任务" :disabled="saving || !title.trim()"><CornerDownLeft :size="15" /></button>
      <button type="button" title="收起输入" aria-label="收起子任务输入" :disabled="saving" @click="adding = false"><X :size="14" /></button>
    </form>
    <button v-else class="add-child" type="button" @click="startAdding">添加子任务</button>
    <p v-if="error" class="child-error" role="alert">{{ error }}</p>
    <slot v-if="relationsOpen" :close="closeRelations" />
    </div>
  </TaskDetailField>
</template>

<script setup>
import { computed, nextTick, ref } from 'vue'
import { CalendarDays, Check, ChevronRight, Circle, CornerDownLeft, Link2, ListTree, Plus, UserRoundPlus, X } from 'lucide-vue-next'
import CompactTaskPicker from './CompactTaskPicker.vue'
import TaskDetailField from './TaskDetailField.vue'
const props = defineProps({ children: { type: Array, default: () => [] }, ownerOptions: { type: Array, default: () => [] } })
const emit = defineEmits(['create', 'view', 'schedule', 'owner', 'toggle-complete'])
const adding = ref(false)
const title = ref('')
const input = ref(null)
const saving = ref(false)
const error = ref('')
const relationsOpen = ref(false)
const completed = computed(() => props.children.filter(item => item.status === 'done').length)
function closeRelations() { relationsOpen.value = false }
async function startAdding() { adding.value = true; await nextTick(); input.value?.focus() }
function onKeydown(event) {
  if (event.key === 'Enter') {
    event.preventDefault()
    if (!event.isComposing && event.keyCode !== 229) submit()
  }
  if (event.key === 'Escape' && !saving.value) adding.value = false
}
function submit() {
  if (saving.value || !title.value.trim()) return
  saving.value = true
  error.value = ''
  emit('create', title.value.trim(), async failure => {
    saving.value = false
    if (failure) error.value = failure.message || '添加失败，请重试'
    else title.value = ''
    await nextTick()
    input.value?.focus()
  })
}
function dateLabel(task) {
  const value = task.startAt || task.dueAt
  return value ? `时间：${new Date(value).toLocaleString('zh-CN')}` : '设置子任务时间'
}
</script>

<style scoped>
.children-content { position: relative; min-height: 32px; }
.children-heading { display: flex; align-items: center; gap: 9px; min-height: 28px; padding-right: 32px; color: #7d8895; font-size: 12px; margin-bottom: 3px; }
.children-heading progress { width: 56px; height: 4px; accent-color: #4b83d4; }
.child-row { display: grid; grid-template-columns: 17px minmax(0, 1fr) auto; gap: 6px; align-items: start; padding: 6px 0; border-bottom: 1px solid #f0f2f5; min-height: 34px; }
.child-state { display: grid; place-items: center; width: 24px; height: 28px; padding: 0; border: 0; border-radius: 4px; background: transparent; color: #a2acb7; cursor: pointer; }
.child-state:hover { background: #edf2f8; color: #3268bf; }
.child-state.done { color: #5b986c; }
.child-title { padding-top: 5px; min-width: 0; overflow-wrap: anywhere; line-height: 1.5; font-size: 13px; }
.child-title.done { color: #9ba4af; text-decoration: line-through; }
.child-actions { display: flex; align-items: center; gap: 0; }
.child-actions > button, .child-entry button { display: grid; place-items: center; width: 26px; height: 28px; border: 0; border-radius: 4px; background: transparent; color: #8a96a4; cursor: pointer; }
.child-actions > button:hover, .child-entry button:hover { background: #edf2f8; color: #3268bf; }
.child-actions > button.assigned { color: #3268bf; }
.child-entry { display: flex; align-items: center; gap: 6px; margin-top: 8px; padding: 3px 0; color: #7c8c9e; border-bottom: 1px solid #9cb7df; }
.child-entry input { flex: 1; width: 0; min-width: 0; border: 0; outline: 0; background: transparent; font: inherit; font-size: 13px; user-select: text; }
.add-child { display: flex; align-items: center; gap: 7px; min-height: 32px; padding: 5px 32px 5px 0; border: 0; background: transparent; color: #969da7; font: inherit; font-size: 14px; cursor: pointer; }
.add-child:hover, .link-existing:hover { color: #2f66d6; }
.link-existing { position: absolute; top: 2px; right: 0; display: grid; place-items: center; width: 28px; height: 28px; padding: 0; border: 0; border-radius: 4px; background: transparent; color: #969da7; cursor: pointer; }
.link-existing:hover, .link-existing[aria-expanded='true'] { background: #edf2f8; color: #3268bf; }
.child-error { font-size: 12px; color: #b64747; }
</style>
