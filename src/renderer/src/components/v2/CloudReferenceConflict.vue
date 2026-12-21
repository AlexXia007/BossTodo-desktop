<script setup>
import { Unlink } from 'lucide-vue-next'

const props = defineProps({
  issue: { type: Object, required: true },
  modelValue: { type: Array, default: () => [] },
  busy: Boolean
})
const emit = defineEmits(['update:modelValue'])
const key = (item) => JSON.stringify([item.table, item.key])
function selected(item) { return props.modelValue.find((value) => key(value) === key(item))?.action }
function choose(item, action) {
  emit('update:modelValue', [
    ...props.modelValue.filter((value) => key(value) !== key(item)),
    { table: item.table, key: item.key, action }
  ])
}
</script>

<template>
  <section class="reference-conflict" aria-labelledby="reference-title">
    <h3 id="reference-title"><Unlink :size="18" />关联资料已删除</h3>
    <p class="explanation">这次修改仍在使用已删除的资料。先确定如何处理，尚未恢复或覆盖任何内容。</p>
    <article v-for="item in issue.groups" :key="key(item)" class="missing-item">
      <h4>{{ item.title }}<span>{{ item.typeName }}</span></h4>
      <fieldset>
        <legend>如何处理这组关联？</legend>
        <label>
          <input type="radio" :name="`reference-${key(item)}`" :checked="selected(item) === 'detach'"
            :disabled="busy || !item.canDetach" @change="choose(item, 'detach')" />
          保持删除，处理失效关联
        </label>
        <ul class="effects"><li v-for="(text, index) in item.effects" :key="index">{{ text }}</li></ul>
        <p v-if="!item.canDetach" class="unavailable">{{ item.detachReason }}</p>
        <label>
          <input type="radio" :name="`reference-${key(item)}`" :checked="selected(item) === 'restore'"
            :disabled="busy || !item.canRestore" @change="choose(item, 'restore')" />
          恢复资料，保留关联
        </label>
        <ul v-if="item.canRestore" class="effects">
          <li v-for="record in item.restores" :key="key(record)">恢复{{ record.typeName }}：{{ record.title }}</li>
        </ul>
        <p v-if="item.canRestore" class="hint">恢复基本资料与必要关联，不重启旧提醒，也不恢复已删除的历史进展。</p>
        <p v-else class="unavailable">{{ item.restoreReason }}</p>
      </fieldset>
    </article>
  </section>
</template>

<style scoped>
.reference-conflict { margin: 20px 0; color: #303640; }
h3 { display: flex; align-items: center; gap: 8px; margin: 0 0 10px; font-size: 16px; }
h3 svg { flex-shrink: 0; color: #9a6417; }
.explanation { font-size: 13px; line-height: 1.7; color: #586476; margin: 10px 0 18px; }
.missing-item { border-top: 1px solid #e5e9ee; padding: 16px 0; }
h4 { margin: 0 0 16px; font-size: 15px; overflow-wrap: anywhere; }
h4 span { margin-left: 8px; font-size: 12px; color: #637084; font-weight: 400; }
fieldset { border: 0; margin: 0; padding: 0; min-width: 0; }
legend { font-size: 12px; color: #637084; margin-bottom: 10px; }
label { display: flex; align-items: center; gap: 8px; min-height: 32px; font-size: 14px; cursor: pointer; }
input { margin: 0; accent-color: #376fe8; flex-shrink: 0; }
input:focus-visible { outline: 2px solid #7a9eea; outline-offset: 3px; }
.effects { padding-left: 38px; margin: 5px 0 14px; color: #536075; font-size: 13px; line-height: 1.8; overflow-wrap: anywhere; }
.hint,.unavailable { margin: 4px 0 8px 22px; font-size: 12px; color: #657184; line-height: 1.7; overflow-wrap: anywhere; }
.unavailable { color: #9a4a32; }
</style>
