<script setup>
import { computed, ref } from 'vue'
import { Check, Plus, Search, X } from 'lucide-vue-next'
import QuickTaskEntry from './QuickTaskEntry.vue'

const props = defineProps({
  label: { type: String, required: true },
  options: { type: Array, default: () => [] },
  selectedIds: { type: Array, default: () => [] },
  creating: { type: Boolean, default: false },
  error: { type: String, default: '' },
  moveHint: { type: Boolean, default: false },
  inline: { type: Boolean, default: false }
})
const emit = defineEmits(['add-existing', 'remove-existing', 'create-many', 'close'])

const open = ref(false)
const tab = ref('existing')
const query = ref('')
const filteredOptions = computed(() => {
  const keywords = query.value.trim().toLocaleLowerCase('zh-CN').split(/\s+/).filter(Boolean)
  if (!keywords.length) return props.options
  return props.options.filter((option) => {
    const title = String(option.title || '').toLocaleLowerCase('zh-CN')
    return keywords.every((keyword) => title.includes(keyword))
  })
})

function toggleOption(option) {
  if (props.selectedIds.includes(option.id)) emit('remove-existing', option.id)
  else emit('add-existing', option.id)
}

function createMany(tasks, done) {
  if (props.creating) return done(new Error('正在创建，请稍候'))
  emit('create-many', tasks, done)
}
function close() { open.value = false; emit('close') }
</script>

<template>
  <div class="relation-picker">
    <button v-if="!inline" class="relation-trigger" type="button" @click="open = !open">
      <Plus :size="14" />{{ open ? '收起选择' : `添加${label}` }}
    </button>
    <div v-if="inline || open" class="relation-panel">
      <div class="relation-tabs">
        <button type="button" :class="{ active: tab === 'existing' }" @click="tab = 'existing'">选择现有</button>
        <button type="button" :class="{ active: tab === 'new' }" @click="tab = 'new'">新建</button>
        <button class="panel-close" type="button" title="关闭选择" aria-label="关闭选择" @click="close"><X :size="15" /></button>
      </div>

      <template v-if="tab === 'existing'">
        <label class="relation-search">
          <Search :size="14" />
          <input v-model="query" placeholder="搜索任务名称" />
        </label>
        <div class="relation-options">
          <button
            v-for="option in filteredOptions"
            :key="option.id"
            type="button"
            class="relation-option"
            :class="{ selected: selectedIds.includes(option.id) }"
            @click="toggleOption(option)"
          >
            <span class="option-check"><Check v-if="selectedIds.includes(option.id)" :size="12" :stroke-width="3" /></span>
            <span class="option-copy">
              <strong>{{ option.title }}</strong>
              <small>{{ option.statusLabel }}<template v-if="option.listName"> · {{ option.listName }}</template><template v-if="moveHint && !selectedIds.includes(option.id)"> · 将移动到当前任务下</template></small>
            </span>
          </button>
          <span v-if="!filteredOptions.length" class="relation-empty">没有匹配的任务</span>
        </div>
      </template>

      <template v-else>
        <QuickTaskEntry multiline :placeholder="`每行一个${label}`" @submit="createMany" />
      </template>
      <p v-if="error" class="relation-error">{{ error }}</p>
    </div>
  </div>
</template>

<style scoped>
.relation-picker { display: grid; gap: 8px; }
.relation-trigger { width: max-content; height: 30px; padding: 0; border: 0; background: transparent; color: #3769c8; display: inline-flex; align-items: center; gap: 5px; font-size: 12px; }
.relation-panel { display: grid; gap: 9px; padding: 10px; border: 1px solid #dfe4eb; border-radius: 6px; background: #fff; }
.relation-tabs { height: 30px; display: grid; grid-template-columns: auto auto 1fr 28px; align-items: center; gap: 3px; border-bottom: 1px solid #edf0f3; }
.relation-tabs > button { height: 29px; padding: 0 9px; border: 0; border-bottom: 2px solid transparent; background: transparent; color: #737d8a; font-size: 11px; }
.relation-tabs > button.active { border-bottom-color: #376fe8; color: #2f62c7; font-weight: 600; }
.relation-tabs .panel-close { grid-column: 4; width: 28px; padding: 0; display: grid; place-items: center; }
.relation-search { height: 32px; padding: 0 8px; border: 1px solid #dfe3e8; border-radius: 5px; display: grid; grid-template-columns: 17px 1fr; align-items: center; color: #8a929d; }
.relation-search input { min-width: 0; border: 0; outline: 0; background: transparent; color: #303640; font: inherit; user-select: text; }
.relation-options { max-height: 190px; overflow-y: auto; display: grid; gap: 3px; }
.relation-option { width: 100%; min-height: 42px; padding: 5px 7px; border: 1px solid #edf0f3; border-radius: 4px; background: #fafbfc; display: grid; grid-template-columns: 18px minmax(0, 1fr); align-items: center; gap: 7px; text-align: left; }
.relation-option:hover { border-color: #a7bce6; background: #f4f7fd; }
.relation-option.selected { border-color: #b6c8eb; background: #eef4ff; }
.option-check { width: 16px; height: 16px; border: 1.5px solid #a9b1bd; border-radius: 4px; display: grid; place-items: center; color: #fff; }
.selected .option-check { border-color: #376fe8; background: #376fe8; }
.option-copy { min-width: 0; display: grid; gap: 2px; }
.option-copy strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #3d4652; font-size: 12px; font-weight: 500; }
.option-copy small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #8b939e; font-size: 10px; }
.relation-empty { padding: 18px 0; color: #999fa8; text-align: center; font-size: 11px; }
.create-button { justify-self: end; min-height: 31px; padding: 0 11px; border: 0; border-radius: 5px; background: #376fe8; color: #fff; font-size: 11px; }
.create-button:disabled { opacity: .42; }
.relation-error { margin: 0; color: #b24743; font-size: 11px; line-height: 1.4; }
</style>
