<script setup>
import { nextTick, ref } from 'vue'
import { ClipboardCheck } from 'lucide-vue-next'
import TaskDetailField from './TaskDetailField.vue'

const props = defineProps({ modelValue: { type: String, default: '' } })
const emit = defineEmits(['update:modelValue'])
const editing = ref(false)
const input = ref(null)

async function edit() {
  editing.value = true
  await nextTick()
  resize()
  input.value?.focus()
}
function resize() {
  if (!input.value) return
  input.value.style.height = '0px'
  input.value.style.height = `${Math.max(64, input.value.scrollHeight)}px`
}
function update(event) {
  emit('update:modelValue', event.target.value)
  resize()
}
</script>

<template>
  <TaskDetailField class="result-editor" :icon="ClipboardCheck" label="落实结果">
    <textarea v-if="editing" ref="input" :value="props.modelValue" class="result-textarea" rows="2" aria-label="落实结果" placeholder="添加落实结果" @input="update" @blur="editing = false" />
    <button v-else type="button" class="result-display" :class="{ empty: !modelValue.trim() }" :aria-label="modelValue.trim() ? '编辑落实结果' : '添加落实结果'" @click="edit">{{ modelValue.trim() ? modelValue : '添加落实结果' }}</button>
  </TaskDetailField>
</template>

<style scoped>
.result-display { display: block; width: 100%; min-height: 32px; padding: 5px 0; border: 0; border-radius: 4px; background: transparent; color: #3d4652; font: inherit; font-size: 14px; line-height: 1.6; text-align: left; white-space: pre-wrap; overflow-wrap: anywhere; cursor: text; }
.result-display.empty { color: #969da7; }
.result-display:hover { color: #3268bf; }
.result-textarea { display: block; width: 100%; min-height: 64px; max-height: 240px; box-sizing: border-box; resize: vertical; border: 1px solid #d9dfe7; border-radius: 5px; outline: 0; padding: 7px 9px; background: #fff; color: #3d4652; font: inherit; font-size: 14px; line-height: 1.6; user-select: text; }
.result-textarea:focus { border-color: #a5bce3; }
.result-textarea::placeholder { color: #969da7; }
</style>
