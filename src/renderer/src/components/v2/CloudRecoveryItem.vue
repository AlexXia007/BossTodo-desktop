<script setup>
import { computed } from 'vue'
import { tableNames, fieldNames, fieldsFor, valueText } from '@/utils/recovery-presenter'

const props = defineProps({ item: { type: Object, required: true }, busy: Boolean, stale: Boolean })
const emit = defineEmits(['choose'])
const fields = computed(() => fieldsFor(props.item))
const expanded = computed(() => fields.value.filter((field) => !important.value.includes(field)))
const important = computed(() => {
  const preferred = ['title', 'name', 'content', 'message', 'detail', 'status', 'owner_type', 'owner_contact_id',
    'parent_task_id', 'depends_on_task_id', 'due_at', 'start_at', 'end_at', 'remind_at', 'expected_result', 'organization', 'phone', 'is_deleted']
  return fields.value.filter((field) => preferred.includes(field) && ['local', 'known', 'cloud', 'originalLocal', 'originalKnown']
    .some((side) => { const value = props.item[side]?.value?.[field]; return value !== null && value !== undefined && value !== '' && (field !== 'is_deleted' || value === 1) }))
})
const sources = [{ key: 'local', title: '这台电脑', subtitle: '包含尚未上传的修改' },
  { key: 'known', title: '此前云端确认', subtitle: '不一定已下载到本机' },
  { key: 'cloud', title: '恢复后的云端', subtitle: '本次读取的云端内容' }]
const originals = [{ key: 'originalLocal', title: '异常发生时的本机' },
  { key: 'originalKnown', title: '异常发生时的确认记录' }]
const kind = computed(() => ({ pending_local: '有未上传修改', deletion_review: '涉及删除',
  history_divergence: '历史内容不同' })[props.item.classification] || '需要核对')
const group = computed(() => JSON.stringify([props.item.table, props.item.key]))
const fieldLabel = (field) => props.item.table === 'contacts' && field === 'title' ? '职务' : fieldNames[field]
</script>

<template>
  <article class="recovery-item">
    <header class="item-heading">
      <div><span class="item-type">{{ tableNames[item.table] }}</span><h3>{{ item.title || tableNames[item.table] }}</h3></div>
      <span class="item-kind">{{ kind }}</span>
    </header>
    <p v-if="item.warnings.includes('LOCAL_DIFFERS_WITHOUT_PENDING_EVIDENCE')" class="item-note">
      本机显示与此前确认内容不同，但没有对应的待上传操作。请核对，不按修改时间自动判断。
    </p>
    <p v-if="item.warnings.includes('UNAPPLIED_DOWNLOAD_EVIDENCE')" class="item-note">还留有未应用的下载记录。它不代表本机事项已更新。</p>
    <div class="source-grid">
      <label v-for="source in sources" :key="source.key" class="source" :class="{ selected: item.selectedSide === source.key }">
        <span class="source-title"><input type="radio" :name="group" :value="source.key"
          :checked="item.selectedSide === source.key" :disabled="busy || stale"
          :aria-label="`保留${source.title}`" @change="emit('choose', source.key)" />{{ source.title }}</span>
        <small class="source-hint">{{ source.subtitle }}</small>
        <p v-if="item[source.key].state !== 'present'" class="absent">
          {{ item[source.key].state === 'deleted' ? '已删除这条记录' : '没有这条记录' }}<br />
          <small>选择后不保留此记录，相关事项需一并核对。</small>
        </p>
        <dl v-else class="field-list">
          <div v-for="field in important" :key="field"><dt>{{ fieldLabel(field) }}</dt><dd>{{ valueText(item, source.key, field) }}</dd></div>
        </dl>
        <details v-if="item[source.key].state === 'present' && expanded.length" class="more-fields" @click.stop>
          <summary>其他 {{ expanded.length }} 项内容</summary>
          <dl class="field-list"><div v-for="field in expanded" :key="field"><dt>{{ fieldLabel(field) }}</dt><dd>{{ valueText(item, source.key, field) }}</dd></div></dl>
        </details>
      </label>
    </div>
    <details class="original-evidence">
      <summary>查看异常发生时的留存内容{{ ['originalLocal', 'originalKnown'].includes(item.selectedSide) ? '（已选择留存内容）' : '' }}</summary>
      <div class="source-grid original-grid">
        <label v-for="source in originals" :key="source.key" class="source" :class="{ selected: item.selectedSide === source.key }">
          <span class="source-title"><input type="radio" :name="group" :checked="item.selectedSide === source.key"
            :disabled="busy || stale" :aria-label="`保留${source.title}`" @change="emit('choose', source.key)" />{{ source.title }}</span>
          <p v-if="item[source.key].state !== 'present'" class="absent">{{ item[source.key].state === 'deleted' ? '已删除' : '没有这条记录' }}</p>
          <dl v-else class="field-list"><div v-for="field in fields" :key="field"><dt>{{ fieldLabel(field) }}</dt><dd>{{ valueText(item, source.key, field) }}</dd></div></dl>
        </label>
      </div>
    </details>
  </article>
</template>

<style scoped>
.recovery-item { padding: 20px 0; border-bottom: 1px solid #e4e9f0; }
.item-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 12px; margin-bottom: 12px; }
.item-heading h3 { margin: 4px 0 0; font-size: 15px; line-height: 1.6; overflow-wrap: anywhere; }
.item-type { color: #738094; font-size: 12px; }
.item-kind { color: #916329; background: #faf3e8; padding: 4px 8px; border-radius: 4px; font-size: 12px; flex-shrink: 0; }
.item-note { color: #886038; font-size: 12px; line-height: 1.65; }
.source-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 10px; }
.original-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); margin-top: 10px; }
.source { border: 1px solid #dce3ed; border-radius: 7px; padding: 12px; min-width: 0; cursor: pointer; }
.source.selected { border-color: #3771de; background: #f4f8ff; }
.source-title { display: flex; align-items: center; gap: 7px; font-weight: 600; }
.source-title input { accent-color: #376fe8; margin: 0; }
.source-hint { display: block; margin: 6px 0 12px; color: #738094; font-size: 12px; }
.field-list { display: grid; gap: 10px; margin: 12px 0 0; }
.field-list dt { color: #758092; font-size: 12px; margin-bottom: 3px; }
.field-list dd { margin: 0; line-height: 1.65; white-space: pre-wrap; overflow-wrap: anywhere; }
.absent { color: #876451; line-height: 1.8; }
.absent small { font-size: 12px; }
.original-evidence { margin-top: 12px; color: #65748a; }
.original-evidence summary { cursor: pointer; font-size: 12px; }
.more-fields { margin-top: 12px; font-size: 12px; }
.more-fields summary { cursor: pointer; color: #65748a; }
input:focus-visible, summary:focus-visible { outline: 2px solid #7a9eea; outline-offset: 3px; }
@media (max-width: 690px) { .source-grid { grid-template-columns: 1fr; } }
</style>
