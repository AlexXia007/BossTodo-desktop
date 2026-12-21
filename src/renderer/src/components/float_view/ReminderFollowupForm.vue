<template>
  <section class="followup-form">
    <button class="back" type="button" @click="$emit('cancel')"><ArrowLeft :size="15" />返回</button>

    <template v-if="step === 'followup'">
      <div class="form-head">
        <h2>{{ followupTitle }}</h2>
        <p>秘书必须知道下一次什么时候再叫您，这条跟进才算接住了。</p>
      </div>
      <div class="time-options">
        <button
          v-for="option in options"
          :key="option.remindAt"
          type="button"
          :class="{ selected: draft.followupAt === option.remindAt }"
          :disabled="busy"
          @click="selectQuickOption(option)"
        >{{ option.label }}</button>
      </div>
      <label class="field"><span>自定义时间</span><input type="datetime-local" :value="localValue(draft.followupAt)" @input="setDate('followupAt', $event)" /></label>
      <label v-if="action === 'asked_waiting' || action === 'continue_waiting'" class="field"><span>顺手记一句</span><textarea :value="draft.note || ''" rows="2" placeholder="例如：已微信问张明，等他回初稿进度" @input="patch({ note: $event.target.value })" /></label>
    </template>

    <template v-else-if="step === 'reply'">
      <div class="form-head"><h2>对方怎么回复的？</h2><p>结果会记回原事项，不会另起一条孤立任务。</p></div>
      <label class="field"><span>回复结果</span><textarea autofocus :value="draft.note || ''" rows="4" placeholder="把关键结论写下来" @input="patch({ note: $event.target.value })" /></label>
      <div class="field"><span>这是不是最终结果</span><div class="segment"><button type="button" :class="{ selected: draft.resultFinal === true }" @click="patch({ resultFinal: true })">是，已经闭环</button><button type="button" :class="{ selected: draft.resultFinal === false }" @click="patch({ resultFinal: false })">不是，还要判断</button></div></div>
    </template>

    <template v-else-if="step === 'reject'">
      <div class="form-head"><h2>退回后怎么改？</h2><p>给出修改意见和下一次交付时间，秘书才能继续盯住。</p></div>
      <label class="field"><span>修改意见</span><textarea autofocus :value="draft.note || ''" rows="3" placeholder="例如：补齐成本拆分，并把第三页结论改清楚" @input="patch({ note: $event.target.value })" /></label>
      <label class="field"><span>返工交付时间</span><input type="datetime-local" :value="localValue(draft.reworkDueAt)" @input="setDate('reworkDueAt', $event)" /></label>
      <p class="auto-tip">系统会按交付时间自动安排一个合理的进度提醒。</p>
    </template>

    <template v-else-if="step === 'feedback'">
      <div class="form-head"><h2>情况发生了什么变化？</h2><p>我先记回原事项，并交给 Codex 重新判断，不会擅自猜下一步。</p></div>
      <label class="field"><span>新情况</span><textarea autofocus :value="draft.note || ''" rows="5" placeholder="例如：客户临时改了范围，需要重新安排负责人和时间" @input="patch({ note: $event.target.value })" /></label>
    </template>

    <template v-else-if="step === 'skip'">
      <div class="form-head"><h2>这次不再继续提醒？</h2><p>事项仍会保留，但这条跟进不会自动生成下一次提醒。</p></div>
      <label class="confirm-line"><input type="checkbox" :checked="draft.confirmSkip === true" @change="patch({ confirmSkip: $event.target.checked })" /><span>我确认这次不设置后续提醒</span></label>
    </template>

    <p v-if="error" class="error">{{ error }}</p>
    <div class="footer"><button type="button" class="cancel" @click="$emit('cancel')">取消</button><button type="button" class="submit" :disabled="busy" @click="submit">{{ busy ? '正在记录…' : submitLabel }}</button></div>
  </section>
</template>

<script setup>
import { computed } from 'vue'
import { ArrowLeft } from 'lucide-vue-next'
import { defaultFollowupOptions, toLocalDateTime } from './reminder-presenter'

const props = defineProps({
  step: { type: String, required: true },
  action: { type: String, required: true },
  draft: { type: Object, required: true },
  reminder: { type: Object, required: true },
  busy: { type: Boolean, default: false },
  error: { type: String, default: '' }
})
const emit = defineEmits(['update:draft', 'submit', 'cancel'])

const options = computed(() => defaultFollowupOptions(props.reminder))
const followupTitle = computed(() => props.action === 'asked_waiting'
  ? '您已经问过了，什么时候再看回复？'
  : props.action === 'continue_waiting'
    ? '继续等到什么时候？'
    : '改到什么时候再提醒？')
const submitLabel = computed(() => ({
  followup: props.action === 'asked_waiting' ? '记下并继续盯' : '确认时间',
  reply: '记录回复',
  reject: '退回并安排返工',
  feedback: '记下并交给 Codex',
  skip: '确认不再提醒'
}[props.step] || '确认'))

function patch(value) {
  emit('update:draft', value)
}

function selectQuickOption(option) {
  const value = { followupAt: option.remindAt }
  patch(value)
  emit('submit', { ...props.draft, ...value })
}

function localValue(value) {
  return toLocalDateTime(value)
}

function setDate(key, event) {
  const raw = event.target.value
  patch({ [key]: raw ? new Date(raw).toISOString() : '' })
}

function submit() {
  emit('submit', { ...props.draft })
}
</script>

<style scoped>
.followup-form { display: grid; gap: 18px; }
.back { width: fit-content; padding: 0; border: 0; display: inline-flex; align-items: center; gap: 5px; color: #526075; background: transparent; font-size: 11px; }
.form-head h2 { margin: 0; color: #293341; font-size: 18px; line-height: 1.5; }
.form-head p { margin: 6px 0 0; color: #606e80; font-size: 11px; line-height: 1.65; }
.time-options { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; }
.time-options button, .segment button { min-height: 32px; padding: 0 9px; border: 1px solid #d3dce8; border-radius: 5px; color: #465467; background: #fff; font-size: 11px; white-space: nowrap; }
.time-options button.selected, .segment button.selected { border-color: #3569cf; color: #2d5ebc; background: #edf3ff; }
.field { display: grid; gap: 7px; color: #606e80; font-size: 11px; }
input[type='datetime-local'], textarea { width: 100%; box-sizing: border-box; border: 1px solid #d3dce8; border-radius: 5px; color: #293341; background: #fff; font: inherit; }
input[type='datetime-local'] { height: 40px; padding: 0 10px; color-scheme: light; }
textarea { padding: 10px; resize: vertical; line-height: 1.6; }
input:focus, textarea:focus { outline: 1px solid #4f82eb; border-color: #4f82eb; }
.segment { display: grid; grid-template-columns: 1fr 1fr; gap: 7px; }
.confirm-line { min-height: 48px; padding: 0 13px; border: 1px solid #d3dce8; border-radius: 5px; display: flex; align-items: center; gap: 9px; color: #465467; font-size: 12px; }
.auto-tip { margin: -8px 0 0; color: #606e80; font-size: 10px; }
.error { margin: 0; color: #a53e36; font-size: 11px; }
.footer { position: sticky; bottom: 0; display: flex; justify-content: flex-end; gap: 8px; padding: 6px 0; background: #fff; }
.footer button { height: 38px; border: 0; border-radius: 5px; padding: 0 14px; font-size: 12px; }
.cancel { color: #465467; background: #e8edf4; }
.submit { color: #fff; background: #3569cf; }
button:focus-visible { outline: 2px solid #7a9eea; outline-offset: 2px; }
.submit:disabled { opacity: .55; }
</style>
