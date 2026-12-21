<template>
  <span ref="anchor" class="compact-picker">
    <button class="picker-trigger" type="button" :title="label + '：' + summary" :aria-label="label" :aria-expanded="open" @click.stop="toggle">
      <slot name="trigger">
      <component :is="icon" :size="15" />
      <span v-if="!iconOnly">{{ summary }}</span>
      <ChevronDown v-if="!iconOnly" :size="12" />
      </slot>
    </button>
    <Teleport to="body">
      <template v-if="open">
        <div class="picker-dismiss" @pointerdown="close" />
        <div ref="menu" class="compact-picker-menu" :style="position" role="dialog" :aria-label="label" @keydown.esc.stop="close">
          <div class="picker-heading"><strong>{{ label }}</strong><button type="button" aria-label="关闭选择" @click="close"><X :size="15" /></button></div>
          <label v-if="searchable" class="picker-search"><Search :size="15" /><input ref="searchInput" v-model="query" :placeholder="'搜索' + label" /></label>
          <div class="picker-options" role="listbox" :aria-multiselectable="multiple || undefined">
            <button v-for="option in filtered" :key="option.id" type="button" role="option" :aria-selected="selectedIds.includes(option.id)" @click="pick(option.id)">
              <span v-if="option.color" class="option-color" :style="{ background: option.color }" />
              <UserRound v-else-if="person" :size="15" />
              <span class="option-text">{{ option.label }}<small v-if="option.description">{{ option.description }}</small></span>
              <Check v-if="selectedIds.includes(option.id)" :size="16" class="selected-check" />
            </button>
            <p v-if="!filtered.length">没有匹配项</p>
          </div>
          <button v-if="allowCreate" type="button" class="picker-create" @click="close(); emit('create')"><Plus :size="15" />新建联系人</button>
          <button v-if="multiple" type="button" class="picker-done" @click="close">完成<span>{{ selectedIds.length }}</span></button>
        </div>
      </template>
    </Teleport>
  </span>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, ref } from 'vue'
import { Check, ChevronDown, Plus, Search, UserRound, X } from 'lucide-vue-next'
const props = defineProps({
  label: { type: String, required: true },
  icon: { type: [Object, Function], required: true },
  options: { type: Array, default: () => [] },
  selectedIds: { type: Array, default: () => [] },
  searchable: { type: Boolean, default: true },
  multiple: Boolean, person: Boolean, iconOnly: Boolean, allowCreate: Boolean,
  placeholder: { type: String, default: '未设置' }
})
const emit = defineEmits(['change', 'create'])
const open = ref(false)
const query = ref('')
const anchor = ref(null)
const menu = ref(null)
const searchInput = ref(null)
const position = ref({})
let anchorObserver
const summary = computed(() => {
  const selected = props.options.filter(item => props.selectedIds.includes(item.id))
  if (!selected.length) return props.placeholder
  return selected.length > 1 ? `${selected[0].label} +${selected.length - 1}` : selected[0].label
})
const filtered = computed(() => {
  const needle = query.value.trim().toLocaleLowerCase()
  return props.options.filter(item => `${item.label} ${item.description || ''} ${item.search || ''}`.toLocaleLowerCase().includes(needle))
})
function place() {
  const rect = anchor.value?.getBoundingClientRect()
  if (!rect) return
  const width = Math.min(272, window.innerWidth - 24)
  const height = Math.min(menu.value?.offsetHeight || 360, window.innerHeight - 24)
  const top = rect.bottom + height + 6 < window.innerHeight ? rect.bottom + 6 : Math.max(12, rect.top - height - 6)
  position.value = { width: `${width}px`, left: `${Math.max(12, Math.min(rect.left, window.innerWidth - width - 12))}px`, top: `${top}px`, maxHeight: `${window.innerHeight - top - 12}px` }
}
async function toggle() {
  if (open.value) return close()
  query.value = ''
  open.value = true
  place()
  await nextTick()
  place()
  ;(searchInput.value || menu.value?.querySelector('[role="option"]'))?.focus({ preventScroll: true })
  if (!open.value || !anchor.value) return
  anchorObserver = new IntersectionObserver(([entry]) => {
    if (open.value && entry && !entry.isIntersecting) close()
  })
  anchorObserver.observe(anchor.value)
  window.addEventListener('resize', close)
  window.addEventListener('scroll', onScroll, true)
}
function onScroll(event) {
  if (!menu.value?.contains(event.target)) place()
}
function close() {
  open.value = false
  anchorObserver?.disconnect()
  anchorObserver = undefined
  window.removeEventListener('resize', close)
  window.removeEventListener('scroll', onScroll, true)
}
function pick(id) {
  emit('change', props.multiple ? (props.selectedIds.includes(id) ? props.selectedIds.filter(value => value !== id) : [...props.selectedIds, id]) : [id])
  if (!props.multiple) close()
}
onBeforeUnmount(close)
</script>

<style scoped>
.compact-picker { display: inline-flex; min-width: 0; max-width: 100%; }
.picker-trigger { display: inline-flex; align-items: center; gap: 5px; min-width: 0; max-width: 100%; height: 30px; padding: 0 5px; border: 0; border-radius: 4px; color: #687482; background: transparent; font: inherit; font-size: 12px; cursor: pointer; }
.picker-trigger:hover, .picker-trigger[aria-expanded=true] { background: #edf2f8; color: #2f66d6; }
.picker-trigger span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.picker-trigger svg { flex: none; }
.picker-dismiss { position: fixed; inset: 0; z-index: 1600; }
.compact-picker-menu { position: fixed; z-index: 1601; display: flex; flex-direction: column; padding: 8px; background: white; border: 1px solid #dde3ea; border-radius: 7px; box-shadow: 0 8px 28px #182b4626; color: #384453; font-size: 13px; box-sizing: border-box; }
.picker-heading { display: flex; align-items: center; justify-content: space-between; padding: 2px 4px 8px; }
.picker-heading strong { font-size: 12px; font-weight: 550; }
.picker-heading button { display: grid; place-items: center; border: 0; background: transparent; color: #788594; width: 24px; height: 24px; }
.picker-search { display: flex; align-items: center; gap: 7px; padding: 7px; border: 1px solid #dce2e9; border-radius: 4px; color: #8692a0; }
.picker-search input { width: 100%; min-width: 0; border: 0; outline: 0; background: transparent; font: inherit; user-select: text; }
.picker-options { overflow-y: auto; min-height: 0; max-height: 244px; padding: 5px 0; }
.picker-options button { display: flex; width: 100%; min-height: 34px; align-items: center; gap: 8px; padding: 7px; border: 0; background: transparent; border-radius: 4px; color: inherit; text-align: left; font: inherit; cursor: pointer; }
.picker-options button:hover { background: #f1f5fb; }
.picker-options button[aria-selected=true] { color: #2865ce; }
.option-text { flex: 1; min-width: 0; overflow-wrap: anywhere; }
.option-text small { display: block; margin-top: 2px; font-size: 11px; color: #8b95a2; }
.option-color { width: 9px; height: 9px; border-radius: 2px; flex: none; }
.selected-check { flex: none; }
.picker-options p { margin: 14px 6px; color: #8994a1; }
.picker-create, .picker-done { display: flex; align-items: center; gap: 7px; border: 0; border-top: 1px solid #edf0f4; background: transparent; color: #3265b6; padding: 9px 6px 3px; font: inherit; cursor: pointer; }
.picker-done { justify-content: space-between; }
</style>
