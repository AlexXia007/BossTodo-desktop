<template>
  <section class="contacts-panel">
    <header class="panel-header">
      <div><h1>联系人</h1><p>秘书和 Codex 判断责任关系时读取这里</p></div>
      <button class="primary-button" @click="openEditor()"><UserPlus :size="15" />添加联系人</button>
    </header>
    <div class="filters">
      <div class="search"><Search :size="15" /><input v-model="query" placeholder="搜索微信号、姓名、称呼、公司、岗位或备注" /></div>
      <select v-model="relation" aria-label="筛选关系">
        <option value="all">全部关系</option>
        <optgroup label="组织归属"><option value="internal">公司内部</option><option value="external">外部联系人</option></optgroup>
        <optgroup v-if="relationTags.length" label="关系标签"><option v-for="tag in relationTags" :key="tag" :value="`tag:${tag}`">{{ tag }}</option></optgroup>
      </select>
      <select v-model="organization"><option value="all">全部公司</option><option v-for="item in organizations" :key="item" :value="item">{{ item }}</option></select>
      <select v-model="department"><option value="all">全部部门</option><option v-for="item in departments" :key="item" :value="item">{{ item }}</option></select>
    </div>
    <div v-if="searchHint" class="search-hint" :class="{ warning: isInternalWechatId }" role="status">
      <Search :size="14" />
      <span>{{ searchHint }}</span>
    </div>
    <div class="contact-table">
      <div class="table-head"><span>姓名</span><span>关系</span><span>公司 / 部门</span><span>岗位</span><span>常负责</span><span /></div>
      <button v-for="contact in rows" :key="contact.id" class="contact-row" @click="openEditor(contact)">
        <span class="person"><b>{{ contact.name }}</b><small>{{ [contact.nickname, ...contact.aliases].filter(Boolean).join('、') || '无称呼' }}</small></span>
        <span class="relationship-cell">
          <span v-if="contact.relationTags?.length" class="relationship-tags"><i v-for="tag in contact.relationTags" :key="tag">{{ tag }}</i></span>
          <small :data-relation="contact.relationType">{{ contact.relationType === 'internal' ? '公司内部' : '外部联系人' }}</small>
        </span>
        <span>{{ [contact.organization, contact.department].filter(Boolean).join(' / ') || '未填写' }}</span>
        <span>{{ contact.title || '未填写' }}</span>
        <span>{{ contact.commonTasks || contact.responsibilities || '未填写' }}</span>
        <ChevronRight :size="16" />
      </button>
      <div v-if="!rows.length" class="empty"><ContactRound :size="28" /><strong>没有匹配的联系人</strong></div>
    </div>

    <div v-if="editorOpen" class="drawer-backdrop" @mousedown.self="editorOpen = false">
      <aside class="drawer">
        <header><div><h2>{{ form.id ? '编辑联系人' : '添加联系人' }}</h2><p>联系人与任务分开维护，保存后可立即作为负责人使用。</p></div><button class="icon-button" @click="editorOpen = false"><X :size="18" /></button></header>
        <div class="drawer-body">
          <label>姓名<input v-model="form.name" autofocus placeholder="真实姓名" /></label>
          <label>称呼<input v-model="form.nickname" placeholder="日常最常用的称呼，例如：石总" /></label>
          <label>组织关系<select v-model="form.relationType" aria-label="组织关系"><option value="internal">公司内部</option><option value="external">外部联系人</option></select></label>
          <div class="relation-tags-field">
            <span>关系标签</span>
            <RelationTagPicker ref="tagPicker" v-model="form.relationTags" :options="relationTags" :disabled="saving || !tagsSupported" />
            <p v-if="!tagsSupported" class="save-error" role="status">关系标签已升级，请退出并重新打开 BossTodo 后使用。</p>
          </div>
          <div class="two-cols"><label>公司 / 组织<input v-model="form.organization" /></label><label>部门<input v-model="form.department" /></label></div>
          <label>岗位 / 职务<input v-model="form.title" /></label>
          <div class="form-divider" />
          <button class="form-section-toggle" type="button" :aria-expanded="detailsOpen" @click="detailsOpen = !detailsOpen">
            <span>职责与联系方式</span><small v-if="hasSupplementalData">已填写</small><ChevronDown :size="16" :class="{ rotated: detailsOpen }" />
          </button>
          <div v-if="detailsOpen" class="supplemental-fields">
            <label>别名<input v-model="aliasesText" placeholder="多个别名用逗号分隔，例如：石董, 石会长" /></label>
            <label>职责范围<textarea v-model="form.responsibilities" rows="3" /></label>
            <label>常负责的事情<textarea v-model="form.commonTasks" rows="3" /></label>
            <div class="two-cols"><label>手机号<input v-model="form.phone" /></label><label>微信<input v-model="form.wechat" /></label></div>
            <label>邮箱<input v-model="form.email" type="email" /></label>
            <label>备注<textarea v-model="form.notes" rows="3" /></label>
          </div>
          <p v-if="saveError" class="save-error" role="alert">{{ saveError }}</p>
        </div>
        <footer>
          <button v-if="form.id" class="danger-button" @click="remove"><Trash2 :size="15" />删除</button>
          <span />
          <button class="secondary-button" @click="editorOpen = false">取消</button>
          <button class="primary-button" :disabled="!form.name.trim() || saving" @click="save"><Save :size="15" />保存</button>
        </footer>
      </aside>
    </div>
  </section>
</template>

<script setup>
import { computed, reactive, ref, watch } from 'vue'
import { ChevronDown, ChevronRight, ContactRound, Save, Search, Trash2, UserPlus, X } from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import RelationTagPicker from './RelationTagPicker.vue'

const store = useBossStore()
const query = ref('')
const relation = ref('all')
const organization = ref('all')
const department = ref('all')
const editorOpen = ref(false)
const saving = ref(false)
const aliasesText = ref('')
const detailsOpen = ref(false)
const tagPicker = ref(null)
const saveError = ref('')
const form = reactive(emptyForm())
defineExpose({ canLeave: () => !editorOpen.value && !saving.value })
const tagsSupported = computed(() => Array.isArray(store.snapshot.contactRelationTags))
const relationTags = computed(() => [...new Set([...store.contactRelationTags, ...store.contacts.flatMap((contact) => contact.relationTags || [])])]
  .sort((a, b) => a.localeCompare(b, 'zh-CN')))

watch(() => store.contactEditorRequest, (request, previous) => {
  if (request && request !== previous) openEditor()
}, { immediate: true })

const hasSupplementalData = computed(() => Boolean(
  aliasesText.value.trim() || form.responsibilities.trim() || form.commonTasks.trim() ||
  form.phone.trim() || form.wechat.trim() || form.email.trim() || form.notes.trim()
))

const rows = computed(() => {
  const keyword = query.value.trim().toLowerCase()
  const filtered = store.contacts.filter((contact) => {
    if (relation.value.startsWith('tag:')) {
      if (!contact.relationTags?.includes(relation.value.slice(4))) return false
    } else if (relation.value !== 'all' && contact.relationType !== relation.value) return false
    if (organization.value !== 'all' && contact.organization !== organization.value) return false
    if (department.value !== 'all' && contact.department !== department.value) return false
    if (!keyword) return true
    return [contact.wechat, contact.name, contact.nickname, ...contact.aliases, contact.organization, contact.department, contact.title, contact.responsibilities, contact.commonTasks, contact.notes, ...(contact.relationTags || [])]
      .join(' ').toLowerCase().includes(keyword)
  })
  if (!keyword) return filtered
  return filtered.sort((a, b) => wechatMatchScore(b, keyword) - wechatMatchScore(a, keyword))
})
const isInternalWechatId = computed(() => /^wxid_/i.test(query.value.trim()))
const searchHint = computed(() => {
  const keyword = query.value.trim()
  if (!keyword) return ''
  if (isInternalWechatId.value) return '这是微信内部标识，不是公开微信号。请改用微信号、姓名或备注，并结合公司和职务确认。'
  if (rows.value.length > 1) return `找到 ${rows.value.length} 位候选，请打开联系人按姓名、公司、职务和备注确认。`
  if (rows.value.length === 1) return '已匹配到联系人，请打开记录确认身份后再用于负责人或协作人。'
  return '没有匹配结果；可以改用姓名、称呼、公司或备注继续查找。'
})
const organizations = computed(() => [...new Set(store.contacts.map((contact) => contact.organization).filter(Boolean))].sort())
const departments = computed(() => [...new Set(store.contacts.map((contact) => contact.department).filter(Boolean))].sort())

function emptyForm() {
  return { id: null, name: '', nickname: '', relationType: 'external', relationTags: [], organization: '', department: '', title: '', responsibilities: '', commonTasks: '', phone: '', email: '', wechat: '', notes: '' }
}
function wechatMatchScore(contact, keyword) {
  const value = String(contact.wechat || '').trim().toLowerCase()
  if (!value) return 0
  if (value === keyword) return 3
  if (value.startsWith(keyword)) return 2
  return value.includes(keyword) ? 1 : 0
}
function openEditor(contact) {
  Object.assign(form, emptyForm(), contact || {}, !contact && store.contactEditorName ? { name: store.contactEditorName } : {})
  if (!contact) store.contactEditorName = ''
  form.relationTags = [...(contact?.relationTags || [])]
  saveError.value = ''
  aliasesText.value = contact?.aliases?.join(', ') || ''
  detailsOpen.value = Boolean(contact && (
    contact.aliases?.length || contact.responsibilities || contact.commonTasks ||
    contact.phone || contact.wechat || contact.email || contact.notes
  ))
  editorOpen.value = true
}
async function save() {
  if (saving.value || !form.name.trim() || tagPicker.value?.commitPending() === false) return
  saving.value = true
  saveError.value = ''
  try {
    if (!tagsSupported.value && form.relationTags.length) throw new Error('请退出并重新打开 BossTodo，再保存关系标签')
    await window.bosstodo.contacts.save({ ...form, relationTags: [...form.relationTags], aliases: aliasesText.value.split(/[,，]/).map((item) => item.trim()).filter(Boolean) })
    await store.load()
    editorOpen.value = false
  } catch (error) {
    saveError.value = error.message || '联系人保存失败，请重试'
  } finally {
    saving.value = false
  }
}
async function remove() {
  await window.bosstodo.contacts.delete(form.id)
  await store.load()
  editorOpen.value = false
}
</script>

<style scoped>
.contacts-panel { height: 100%; display: flex; flex-direction: column; background: #fff; }
.panel-header { height: 82px; padding: 17px 24px; border-bottom: 1px solid #e4e7eb; display: flex; align-items: center; justify-content: space-between; }
.panel-header h1 { margin: 0; font-size: 20px; color: #252b34; }
.panel-header p { margin: 5px 0 0; font-size: 12px; color: #8a929d; }
.filters { min-height: 58px; padding: 11px 24px; border-bottom: 1px solid #e4e7eb; display: grid; grid-template-columns: minmax(220px, 1fr) 126px 126px 126px; gap: 8px; }
.search { border: 1px solid #dce1e7; border-radius: 5px; display: flex; align-items: center; gap: 8px; padding: 0 10px; color: #8c949f; }
.search input { flex: 1; min-width: 0; border: 0; outline: 0; user-select: text; }
.filters select { border: 1px solid #dce1e7; border-radius: 5px; padding: 0 8px; background: #fff; }
.search-hint { min-height: 32px; padding: 7px 24px; border-bottom: 1px solid #e8edf2; display: flex; align-items: center; gap: 7px; color: #5d718e; background: #f7faff; font-size: 11px; }
.search-hint.warning { color: #936b2c; background: #fff9ed; }
.contact-table { flex: 1; overflow-y: auto; }
.table-head, .contact-row { display: grid; grid-template-columns: minmax(130px,1.1fr) minmax(110px,1fr) minmax(140px,1.2fr) minmax(90px,.8fr) minmax(140px,1.2fr) 20px; gap: 14px; align-items: center; padding: 0 24px; }
.table-head { height: 36px; background: #f6f7f9; border-bottom: 1px solid #e7eaee; color: #858d99; font-size: 10px; }
.contact-row { width: 100%; min-height: 64px; border: 0; border-bottom: 1px solid #edf0f3; background: #fff; text-align: left; color: #56606d; font-size: 12px; }
.contact-row:hover { background: #f8f9fb; }
.person { display: grid; gap: 3px; }
.person b { font-size: 14px; color: #303640; }
.person small { color: #969da7; }
.relationship-cell { min-width: 0; display: grid; gap: 5px; padding: 8px 0; }
.relationship-tags { display: flex; flex-wrap: wrap; gap: 4px; min-width: 0; }
.relationship-tags i { max-width: 100%; padding: 3px 6px; border-radius: 3px; background: #eef3fb; color: #50688c; font-style: normal; font-size: 11px; overflow-wrap: anywhere; }
.relationship-cell small { color: #8490a0; font-size: 11px; }
.relationship-cell small[data-relation='internal'] { color: #487963; }
.empty { height: 260px; display: grid; place-content: center; justify-items: center; gap: 8px; color: #929aa5; }
.drawer-backdrop { position: fixed; inset: 0; z-index: 100; background: rgba(18,24,32,.28); display: flex; justify-content: flex-end; }
.drawer { width: 470px; height: 100%; background: #fff; box-shadow: -12px 0 32px rgba(30,40,55,.14); display: flex; flex-direction: column; }
.drawer > header { min-height: 84px; padding: 17px 20px; border-bottom: 1px solid #e3e7eb; display: flex; justify-content: space-between; }
.drawer h2 { margin: 0; font-size: 18px; }
.drawer p { margin: 5px 0 0; color: #8a929d; font-size: 11px; }
.drawer-body { flex: 1; overflow-y: auto; padding: 18px 20px; display: grid; gap: 13px; align-content: start; user-select: text; }
.drawer-body label, .relation-tags-field { display: grid; gap: 6px; color: #66707d; font-size: 13px; min-width: 0; }
.drawer-body input, .drawer-body select, .drawer-body textarea { width: 100%; border: 1px solid #dce1e7; border-radius: 5px; padding: 8px; outline: 0; color: #303640; font: inherit; user-select: text; }
.drawer-body input, .drawer-body select { height: 36px; }
.drawer-body textarea { resize: vertical; line-height: 1.5; }
.two-cols { display: grid; grid-template-columns: 1fr 1fr; gap: 10px; }
.form-divider { height: 1px; margin: 3px 0 0; background: #e8ebef; }
.form-section-toggle { min-height: 32px; padding: 0; border: 0; background: transparent; color: #4d5968; display: grid; grid-template-columns: 1fr auto 18px; align-items: center; gap: 8px; text-align: left; font-size: 12px; font-weight: 650; }
.form-section-toggle small { color: #7e9c80; font-size: 10px; font-weight: 400; }
.form-section-toggle svg { color: #8c96a3; transition: transform 140ms ease; }
.form-section-toggle svg.rotated { transform: rotate(180deg); }
.form-section-toggle:hover { color: #2f66d6; }
.supplemental-fields { display: grid; gap: 13px; }
.drawer .save-error { margin: 0; color: #b34947; font-size: 12px; }
.drawer footer { height: 62px; padding: 12px 20px; border-top: 1px solid #e3e7eb; display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
.drawer footer > span { flex: 1; }
.primary-button, .secondary-button, .danger-button, .icon-button { min-height: 34px; border: 0; border-radius: 5px; padding: 0 12px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; font-size: 12px; }
.primary-button { color: white; background: #376fe8; }
.primary-button:disabled { opacity: .45; }
.secondary-button { color: #596371; background: #edf0f4; }
.danger-button { color: #b34947; background: #f7ecec; }
.icon-button { width: 32px; padding: 0; color: #747e8b; background: transparent; }
</style>
