<script setup>
import { computed, nextTick, onMounted, ref } from 'vue'
import { Check, Plus, Search, UserRound, X } from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'

const props = defineProps({
  task: { type: Object, required: true },
  // Company and department selects only appear once the contact list is long enough to need them.
  orgFilterThreshold: { type: Number, default: 8 }
})
const emit = defineEmits(['close', 'assigned', 'create-contact'])
const store = useBossStore()
const searchInput = ref(null)
const query = ref('')
const relation = ref('all')
const company = ref('')
const department = ref('')
const busy = ref(false)
const error = ref('')
const relationOptions = [
  { id: 'all', label: '全部' },
  { id: 'internal', label: '内部' },
  { id: 'external', label: '外部' }
]
const contacts = computed(() => store.contacts.filter((contact) => contact && contact.id))
const showOrgFilters = computed(() => contacts.value.length >= props.orgFilterThreshold)
const isMine = computed(() => props.task.ownerType !== 'contact')
const companies = computed(() => [...new Set(contacts.value.map((contact) => contact.organization).filter(Boolean))])
const departments = computed(() => [...new Set(contacts.value
  .filter((contact) => !company.value || contact.organization === company.value)
  .map((contact) => contact.department).filter(Boolean))])
const filteredContacts = computed(() => {
  const needle = query.value.trim().toLocaleLowerCase('zh-CN')
  return contacts.value.filter((contact) => {
    if (relation.value !== 'all' && (contact.relationType || 'external') !== relation.value) return false
    if (company.value && contact.organization !== company.value) return false
    if (department.value && contact.department !== department.value) return false
    if (!needle) return true
    return [contact.name, contact.nickname, contact.organization, contact.department, contact.title, ...(contact.relationTags || [])]
      .filter(Boolean).join(' ').toLocaleLowerCase('zh-CN').includes(needle)
  })
})

function selectCompany() {
  department.value = ''
}

function isSelected(contactId) {
  return props.task.ownerType === 'contact' && props.task.ownerContactId === contactId
}

async function pick(contactId) {
  if (busy.value) return
  busy.value = true
  error.value = ''
  try {
    const owner = contactId === 'boss'
      ? { ownerType: 'boss', ownerContactId: null }
      : { ownerType: 'contact', ownerContactId: contactId }
    await window.bosstodo.tasks.update(props.task.id, owner)
    await store.load({ keepSelection: true })
    const name = contactId === 'boss' ? '我' : contacts.value.find((contact) => contact.id === contactId)?.name || '联系人'
    emit('assigned', { ...owner, name })
  } catch (failure) {
    error.value = failure.message || '分配失败，请重试'
  } finally {
    busy.value = false
  }
}

onMounted(async () => {
  await nextTick()
  searchInput.value?.focus({ preventScroll: true })
})
</script>

<template>
  <div class="assignee-popover" role="dialog" aria-label="分配给" @mousedown.stop @keydown.esc.stop="emit('close')">
    <div class="assignee-head">
      <strong>分配给</strong>
      <button type="button" aria-label="关闭" @click="emit('close')"><X :size="15" /></button>
    </div>
    <label class="assignee-search">
      <Search :size="14" />
      <input ref="searchInput" v-model="query" placeholder="搜索姓名、公司、部门" aria-label="搜索联系人" />
    </label>
    <div class="org-filter" role="tablist" aria-label="组织关系">
      <button v-for="option in relationOptions" :key="option.id" type="button" role="tab"
        :aria-selected="relation === option.id" :class="{ active: relation === option.id }"
        @click="relation = option.id">{{ option.label }}</button>
    </div>
    <div v-if="showOrgFilters" class="org-selects">
      <select v-model="company" aria-label="公司" @change="selectCompany">
        <option value="">全部公司</option>
        <option v-for="item in companies" :key="item" :value="item">{{ item }}</option>
      </select>
      <select v-model="department" aria-label="部门">
        <option value="">全部部门</option>
        <option v-for="item in departments" :key="item" :value="item">{{ item }}</option>
      </select>
    </div>
    <div class="assignee-list" role="listbox" aria-label="联系人">
      <button type="button" class="assignee-option me" role="option" :aria-selected="isMine" :disabled="busy" @click="pick('boss')">
        <UserRound :size="16" />
        <span class="option-copy"><strong>我</strong><small>收回给自己负责</small></span>
        <Check v-if="isMine" :size="15" class="option-check" />
      </button>
      <button v-for="contact in filteredContacts" :key="contact.id" type="button" class="assignee-option"
        role="option" :aria-selected="isSelected(contact.id)" :disabled="busy" @click="pick(contact.id)">
        <span class="option-avatar">{{ String(contact.name || '?').slice(0, 1) }}</span>
        <span class="option-copy">
          <strong>{{ contact.name }}</strong>
          <small>{{ [contact.organization, contact.department].filter(Boolean).join(' · ') || (contact.relationType === 'internal' ? '内部' : '外部') }}</small>
        </span>
        <Check v-if="isSelected(contact.id)" :size="15" class="option-check" />
      </button>
      <p v-if="!filteredContacts.length" class="assignee-empty">{{ query ? `没有找到“${query}”` : '这个范围内没有联系人' }}</p>
    </div>
    <button v-if="query && !filteredContacts.length" type="button" class="assignee-create" @click="emit('create-contact', query)">
      <Plus :size="15" />新建联系人
    </button>
    <p v-if="error" class="assignee-error" role="alert">{{ error }}</p>
  </div>
</template>

<style scoped>
.assignee-popover { position: fixed; z-index: 241; width: 268px; max-height: 360px; box-sizing: border-box; padding: 8px; border: 1px solid #dce3ed; border-radius: 8px; background: #fff; box-shadow: 0 16px 36px rgba(28,40,58,.16); display: flex; flex-direction: column; gap: 7px; color: #3a4450; }
.assignee-head { display: flex; align-items: center; justify-content: space-between; padding: 2px 4px 0; }
.assignee-head strong { font-size: 12px; font-weight: 600; color: #4a5360; }
.assignee-head button { width: 24px; height: 24px; border: 0; border-radius: 5px; background: transparent; color: #788594; display: grid; place-items: center; cursor: pointer; }
.assignee-head button:hover { background: #f0f3f7; }
.assignee-search { height: 32px; padding: 0 8px; border: 1px solid #dfe3e8; border-radius: 5px; display: grid; grid-template-columns: 16px 1fr; align-items: center; gap: 6px; color: #8a929d; }
.assignee-search input { min-width: 0; border: 0; outline: 0; background: transparent; color: #303640; font: inherit; font-size: 12px; user-select: text; }
.org-filter { display: grid; grid-template-columns: repeat(3, 1fr); padding: 2px; border-radius: 6px; background: #f0f2f5; }
.org-filter button { height: 26px; border: 0; border-radius: 4px; background: transparent; color: #7a8491; font-size: 11px; cursor: pointer; }
.org-filter button.active { background: #fff; color: #245fce; font-weight: 600; box-shadow: 0 1px 3px rgba(42,57,78,.12); }
.org-selects { display: grid; grid-template-columns: 1fr 1fr; gap: 6px; }
.org-selects select { min-width: 0; height: 28px; padding: 0 6px; border: 1px solid #dfe3e8; border-radius: 5px; background: #fff; color: #4a5360; font: inherit; font-size: 11px; }
.assignee-list { min-height: 0; overflow-y: auto; display: grid; align-content: start; gap: 2px; }
.assignee-option { width: 100%; min-height: 36px; padding: 4px 7px; border: 0; border-radius: 5px; background: transparent; color: inherit; display: grid; grid-template-columns: 20px minmax(0, 1fr) 16px; align-items: center; gap: 8px; text-align: left; cursor: pointer; }
.assignee-option:hover { background: #f1f5fb; }
.assignee-option[aria-selected='true'] { color: #245fce; }
.assignee-option.me { margin-bottom: 2px; border-bottom: 1px solid #edf0f3; border-radius: 5px 5px 0 0; }
.option-avatar { width: 20px; height: 20px; border-radius: 50%; background: #e8eef7; color: #4a6fa8; display: grid; place-items: center; font-size: 11px; font-weight: 600; }
.option-copy { min-width: 0; display: grid; gap: 1px; }
.option-copy strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 500; }
.option-copy small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 10px; color: #8b939e; }
.option-check { color: #376fe8; }
.assignee-empty { margin: 0; padding: 14px 6px; color: #969da7; font-size: 11px; text-align: center; }
.assignee-create { min-height: 32px; border: 0; border-top: 1px solid #edf0f3; background: transparent; color: #3265b6; display: flex; align-items: center; justify-content: center; gap: 6px; font: inherit; font-size: 12px; cursor: pointer; }
.assignee-error { margin: 0; padding: 2px 4px; color: #b24743; font-size: 11px; }
</style>
