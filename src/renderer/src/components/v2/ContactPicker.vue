<script setup>
import { computed, ref } from 'vue'
import { Check, Plus, Search, UserPlus, X } from 'lucide-vue-next'

const props = defineProps({
  contacts: { type: Array, default: () => [] },
  selectedIds: { type: Array, default: () => [] },
  multiple: { type: Boolean, default: false },
  autoOpen: { type: Boolean, default: false },
  placeholder: { type: String, default: '搜索姓名、称呼、公司或岗位' }
})

const emit = defineEmits(['update:selected-ids', 'add-contact'])
const open = ref(props.autoOpen)
const query = ref('')

const selectedContacts = computed(() => props.selectedIds
  .map((id) => props.contacts.find((contact) => contact.id === id))
  .filter(Boolean))

const filteredContacts = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  if (!keyword) return props.contacts
  return props.contacts.filter((contact) => [
    contact.name,
    contact.nickname,
    ...(contact.aliases || []),
    contact.organization,
    contact.department,
    contact.title,
    ...(contact.relationTags || [])
  ].filter(Boolean).join(' ').toLowerCase().includes(keyword))
})

function toggle(contactId) {
  if (!props.multiple) {
    emit('update:selected-ids', [contactId])
    open.value = false
    query.value = ''
    return
  }
  const next = props.selectedIds.includes(contactId)
    ? props.selectedIds.filter((id) => id !== contactId)
    : [...props.selectedIds, contactId]
  emit('update:selected-ids', next)
}

function remove(contactId) {
  emit('update:selected-ids', props.selectedIds.filter((id) => id !== contactId))
}

function addContact() {
  open.value = false
  query.value = ''
  emit('add-contact')
}
</script>

<template>
  <div class="contact-picker">
    <div v-if="selectedContacts.length" class="selected-contacts">
      <span v-for="contact in selectedContacts" :key="contact.id" class="contact-chip">
        <span class="contact-avatar">{{ contact.name.slice(0, 1) }}</span>
        <span>{{ contact.name }}</span>
        <button type="button" :title="`移除${contact.name}`" @click="remove(contact.id)"><X :size="12" /></button>
      </span>
    </div>
    <button class="picker-trigger" type="button" @click="open = !open">
      <Plus :size="14" />{{ selectedContacts.length ? (multiple ? '继续添加' : '更换负责人') : (multiple ? '添加协作人' : '选择联系人') }}
    </button>
    <div v-if="open" class="picker-popover">
      <div class="contact-search"><Search :size="14" /><input v-model="query" autofocus :placeholder="placeholder" /></div>
      <div class="contact-options">
        <button
          v-for="contact in filteredContacts"
          :key="contact.id"
          class="contact-option"
          :class="{ selected: selectedIds.includes(contact.id) }"
          type="button"
          @click="toggle(contact.id)"
        >
          <span class="contact-avatar">{{ contact.name.slice(0, 1) }}</span>
          <span class="contact-copy"><strong>{{ contact.name }}</strong><small>{{ [contact.organization, contact.department, contact.title, ...(contact.relationTags || [])].filter(Boolean).join(' · ') || '联系人' }}</small></span>
          <Check v-if="selectedIds.includes(contact.id)" :size="15" />
        </button>
        <p v-if="!filteredContacts.length" class="contact-empty">没有找到匹配的联系人</p>
      </div>
      <button class="add-contact" type="button" @click="addContact"><UserPlus :size="14" />添加联系人</button>
    </div>
  </div>
</template>

<style scoped>
.contact-picker { position: relative; display: grid; gap: 7px; }
.selected-contacts { display: flex; flex-wrap: wrap; gap: 6px; }
.contact-chip { min-height: 28px; padding: 3px 5px 3px 4px; border: 1px solid #dfe4ea; border-radius: 5px; display: inline-flex; align-items: center; gap: 6px; color: #4f5966; background: #f8f9fb; font-size: 11px; }
.contact-chip button { width: 20px; height: 20px; padding: 0; border: 0; display: grid; place-items: center; color: #929aa5; background: transparent; }
.contact-avatar { width: 22px; height: 22px; flex: 0 0 22px; border-radius: 50%; display: grid; place-items: center; color: #315fba; background: #e9f0ff; font-size: 10px; font-weight: 700; }
.picker-trigger { width: max-content; min-height: 30px; padding: 0 8px; border: 1px solid #dfe4ea; border-radius: 5px; display: inline-flex; align-items: center; gap: 5px; color: #596575; background: #fff; font-size: 11px; }
.picker-trigger:hover { border-color: #9bb3e4; color: #2f66d6; background: #f7f9fd; }
.picker-popover { position: relative; z-index: 8; width: 100%; border: 1px solid #dce1e7; border-radius: 6px; overflow: hidden; background: #fff; box-shadow: 0 10px 24px rgba(31, 42, 57, .12); }
.contact-search { height: 36px; margin: 8px; padding: 0 9px; border: 1px solid #dfe4ea; border-radius: 5px; display: flex; align-items: center; gap: 7px; color: #929aa5; }
.contact-search input { flex: 1; min-width: 0; border: 0; outline: 0; color: #303640; background: transparent; font: inherit; user-select: text; }
.contact-options { max-height: 210px; overflow-y: auto; border-top: 1px solid #edf0f3; border-bottom: 1px solid #edf0f3; }
.contact-option { width: 100%; min-height: 48px; padding: 6px 10px; border: 0; display: grid; grid-template-columns: 22px minmax(0, 1fr) 16px; align-items: center; gap: 9px; color: #596371; background: #fff; text-align: left; }
.contact-option + .contact-option { border-top: 1px solid #f0f2f5; }
.contact-option:hover, .contact-option.selected { background: #f4f7fd; }
.contact-option > svg { color: #376fe8; }
.contact-copy { min-width: 0; display: grid; gap: 2px; }
.contact-copy strong, .contact-copy small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.contact-copy strong { color: #353c46; font-size: 12px; }
.contact-copy small { color: #929aa5; font-size: 10px; }
.contact-empty { margin: 0; padding: 22px 10px; color: #929aa5; text-align: center; font-size: 11px; }
.add-contact { width: 100%; min-height: 36px; padding: 0 10px; border: 0; display: flex; align-items: center; gap: 7px; color: #376fe8; background: #fff; font-size: 11px; }
.add-contact:hover { background: #f4f7fd; }
</style>
