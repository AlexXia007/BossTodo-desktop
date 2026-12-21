<script setup>
import { computed, nextTick, ref } from 'vue'
import { Check, ChevronDown, Plus, Search, X } from 'lucide-vue-next'

const props = defineProps({
  modelValue: { type: Array, default: () => [] },
  options: { type: Array, default: () => [] },
  disabled: Boolean
})
const emit = defineEmits(['update:modelValue'])
const input = ref(null)
const query = ref('')
const open = ref(false)
const error = ref('')
const composing = ref(false)
const activeIndex = ref(-1)
const listId = `relation-tags-${Math.random().toString(36).slice(2)}`
const key = (value) => value.trim().toLowerCase()
const available = computed(() => [...new Map([...props.options, ...props.modelValue].map((tag) => [key(tag), tag])).values()]
  .sort((a, b) => a.localeCompare(b, 'zh-CN')))
const choices = computed(() => {
  const search = key(query.value)
  const matches = available.value.filter((tag) => key(tag).includes(search)).map((name) => ({ name, create: false }))
  if (search && !available.value.some((tag) => key(tag) === search)) matches.unshift({ name: query.value.trim(), create: true })
  return matches
})
const selected = (tag) => props.modelValue.some((value) => key(value) === key(tag))

function add(tag) {
  const name = available.value.find((value) => key(value) === key(tag)) || tag.trim()
  if (!name) return true
  if (name.length > 30 || /[\r\n\u0000]/.test(name)) {
    error.value = '标签最多 30 个字，不可包含换行'
    return false
  }
  if (!selected(name)) {
    if (props.modelValue.length >= 20) {
      error.value = '每位联系人最多添加 20 个关系标签'
      return false
    }
    emit('update:modelValue', [...props.modelValue, name])
  }
  query.value = ''
  error.value = ''
  activeIndex.value = -1
  return true
}
function remove(tag) {
  emit('update:modelValue', props.modelValue.filter((value) => key(value) !== key(tag)))
  error.value = ''
}
function choose(choice) {
  if (selected(choice.name)) remove(choice.name)
  else add(choice.name)
  void nextTick(() => input.value?.focus())
}
function commitPending() {
  if (composing.value) return false
  return add(query.value)
}
function onKey(event) {
  if (event.isComposing || composing.value || event.keyCode === 229) return
  if (event.key === 'Enter') {
    event.preventDefault()
    if (activeIndex.value >= 0 && choices.value[activeIndex.value]) choose(choices.value[activeIndex.value])
    else commitPending()
  } else if (event.key === 'Escape') {
    event.preventDefault()
    event.stopPropagation()
    open.value = false
  } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
    event.preventDefault()
    open.value = true
    const step = event.key === 'ArrowDown' ? 1 : -1
    const count = choices.value.length
    activeIndex.value = count ? (activeIndex.value + step + count) % count : -1
    void nextTick(() => document.getElementById(`${listId}-${activeIndex.value}`)?.scrollIntoView({ block: 'nearest' }))
  }
}
function onBlur(event) {
  if (!event.currentTarget.contains(event.relatedTarget)) {
    open.value = false
    activeIndex.value = -1
  }
}
defineExpose({ commitPending })
</script>

<template>
  <div class="relation-tag-picker" @focusout="onBlur">
    <div v-if="modelValue.length" class="selected-tags">
      <span v-for="tag in modelValue" :key="tag" class="relation-tag-chip">
        <span>{{ tag }}</span>
        <button type="button" :title="`移除关系标签：${tag}`" :aria-label="`移除关系标签：${tag}`" :disabled="disabled" @click="remove(tag)"><X :size="12" /></button>
      </span>
    </div>
    <div class="tag-search" :class="{ focused: open }">
      <Search :size="15" />
      <input
        ref="input" v-model="query" role="combobox" aria-label="搜索或新建关系标签"
        placeholder="搜索或新建关系标签" autocomplete="off" :disabled="disabled"
        :aria-expanded="open" :aria-controls="listId"
        :aria-activedescendant="activeIndex >= 0 ? `${listId}-${activeIndex}` : undefined"
        @focus="open = true" @input="open = true; activeIndex = -1; error = ''" @keydown="onKey"
        @compositionstart="composing = true" @compositionend="composing = false"
      />
      <button type="button" title="选择关系标签" aria-label="选择关系标签" :disabled="disabled" @click="open = !open"><ChevronDown :size="15" /></button>
    </div>
    <div v-if="open" :id="listId" class="tag-options" role="listbox" aria-label="关系标签" aria-multiselectable="true">
      <button
        v-for="(choice, index) in choices" :id="`${listId}-${index}`" :key="choice.name"
        type="button" role="option" :aria-selected="selected(choice.name)" :disabled="disabled"
        :class="{ selected: selected(choice.name), highlighted: activeIndex === index, 'new-tag': choice.create }"
        @mousedown.prevent @click="choose(choice)"
      >
        <Plus v-if="choice.create" :size="15" />
        <span v-else class="option-check"><Check v-if="selected(choice.name)" :size="12" /></span>
        <span>{{ choice.create ? `新建“${choice.name}”` : choice.name }}</span>
      </button>
      <p v-if="!choices.length" class="tag-empty">暂无关系标签</p>
    </div>
    <p v-if="error" class="tag-error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.relation-tag-picker { position: relative; min-width: 0; display: grid; gap: 7px; font-size: 13px; }
.selected-tags { display: flex; flex-wrap: wrap; gap: 6px; min-width: 0; }
.relation-tag-chip { display: inline-flex; align-items: center; gap: 4px; max-width: 100%; padding: 3px 5px 3px 8px; border-radius: 4px; background: #eef3fb; color: #436494; line-height: 21px; }
.relation-tag-chip > span { min-width: 0; overflow-wrap: anywhere; }
.relation-tag-chip button, .tag-search button { flex: none; width: 24px; height: 24px; display: grid; place-items: center; padding: 0; border: 0; border-radius: 3px; color: #7b8ba1; background: transparent; cursor: pointer; }
.relation-tag-chip button:hover { color: #345d96; background: #dfe8f7; }
.tag-search { display: flex; align-items: center; gap: 7px; min-height: 36px; padding: 0 7px 0 9px; border: 1px solid #dce1e7; border-radius: 5px; color: #8d97a3; }
.tag-search.focused { border-color: #8baaea; box-shadow: 0 0 0 2px #edf3fe; }
.tag-search input { flex: 1; min-width: 0; width: 100%; height: 34px; padding: 0; border: 0; outline: 0; color: #303640; background: transparent; font: inherit; }
.tag-search input::placeholder { color: #9aa2ad; }
.tag-options { position: absolute; z-index: 10; top: 100%; left: 0; right: 0; max-height: 180px; margin-top: 4px; padding: 4px; overflow-y: auto; border: 1px solid #dce2eb; border-radius: 5px; background: #fff; box-shadow: 0 8px 20px rgba(30,40,55,.1); }
.tag-options > button { display: grid; grid-template-columns: 17px minmax(0,1fr); align-items: center; gap: 7px; width: 100%; min-height: 34px; padding: 6px 8px; border: 0; border-radius: 3px; background: transparent; color: #505b6a; font: inherit; text-align: left; cursor: pointer; overflow-wrap: anywhere; }
.tag-options > button:hover, .tag-options > button.highlighted { background: #f1f5fc; }
.tag-options > button.selected, .tag-options > button.new-tag { color: #3268c9; }
.option-check { width: 15px; height: 15px; display: grid; place-items: center; border: 1px solid #c6cfdd; border-radius: 3px; }
.selected .option-check { border-color: #6e97df; background: #e9f1ff; }
.tag-empty, .tag-error { margin: 0; padding: 7px; color: #8b96a3; font-size: 12px; }
.tag-error { padding: 0; color: #ba504b; }
button:focus-visible { outline: 2px solid #8baaea; outline-offset: -2px; }
</style>
