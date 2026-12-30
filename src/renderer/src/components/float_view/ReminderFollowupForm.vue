<template>
  <section class="followup-form" :aria-busy="busy">
    <button class="back" type="button" :disabled="busy" @click="$emit('cancel')"><ArrowLeft :size="15" />返回提醒</button>
    <template v-if="step === 'followup'">
      <div class="form-head"><h2>{{ followupTitle }}</h2><p>点选时间，即可保存提醒。</p></div>
      <div class="time-options" role="group" aria-label="常用提醒时间">
        <button v-for="option in primaryOptions" :key="option.label" type="button" :disabled="busy"
          @click="selectQuickOption(option)">{{ option.label }}</button>
      </div>
      <details class="form-details" :open="Boolean(draft.followupAt)">
        <summary>更多时间<ChevronDown :size="14" /></summary>
        <div class="time-options extra-options">
          <button v-for="option in extraOptions" :key="option.label" type="button" :disabled="busy"
            @click="selectQuickOption(option)">{{ option.label }}</button>
        </div>
        <label class="field"><span>选择日期和时间</span><input type="datetime-local" :disabled="busy"
          :value="localValue(draft.followupAt)" @input="setDate('followupAt', $event)" /></label>
        <button type="button" class="submit custom-submit" :disabled="busy || !draft.followupAt"
          @click="submit()">{{ busy ? '正在保存…' : '按这个时间提醒' }}</button>
      </details>
      <details v-if="action === 'asked_waiting' || action === 'continue_waiting'" class="form-details" :open="Boolean(draft.note)">
        <summary>补充进展（选填）<ChevronDown :size="14" /></summary>
        <label class="field"><span class="sr-only">补充进展</span><textarea :disabled="busy" :value="draft.note || ''"
          rows="2" placeholder="例如，已联系，对方正在确认" @input="patch({ note: $event.target.value })" /></label>
      </details>
    </template>
    <template v-else-if="step === 'reply'">
      <div class="form-head"><h2>对方怎么回复？</h2><p>记下关键内容，再选择这件事是否完成。</p></div>
      <label class="field"><span>回复内容</span><textarea autofocus :disabled="busy" :value="draft.note || ''" rows="3"
        placeholder="例如，报价已确认，可以按计划签约" @input="patch({ note: $event.target.value })" /></label>
      <div class="reply-actions">
        <button class="submit" type="button" :disabled="busy" @click="submit({ resultFinal: true })">记录并完成</button>
        <button class="secondary" type="button" :disabled="busy" @click="submit({ resultFinal: false })">记录，继续安排</button>
      </div>
      <p class="form-hint">继续安排会标记为待秘书处理。</p>
    </template>
    <template v-else-if="step === 'reject'">
      <div class="form-head"><h2>需要怎么改？</h2><p>写下修改意见和交付时间。</p></div>
      <label class="field"><span>修改意见</span><textarea autofocus :disabled="busy" :value="draft.note || ''" rows="3"
        placeholder="例如，补齐成本拆分，更新第三页结论" @input="patch({ note: $event.target.value })" /></label>
      <label class="field"><span>返工交付时间</span><input type="datetime-local" :disabled="busy"
        :value="localValue(draft.reworkDueAt)" @input="setDate('reworkDueAt', $event)" /></label>
    </template>
    <template v-else-if="step === 'feedback'">
      <div class="form-head"><h2>有什么新情况？</h2><p>记到这件事中，标记为待秘书处理。</p></div>
      <label class="field"><span>新情况</span><textarea autofocus :disabled="busy" :value="draft.note || ''" rows="3"
        placeholder="例如，客户调整了范围，需要重新安排" @input="patch({ note: $event.target.value })" /></label>
    </template>
    <template v-else-if="step === 'reschedule'">
      <div class="form-head"><h2>改到什么时候？</h2><p>事项时间一起调整，提醒按新时间重新计算。</p></div>
      <div class="time-options reschedule-options">
        <button v-for="option in rescheduleOptions" :key="option.label" type="button" :disabled="busy"
          @click="pickReschedule(option)">{{ option.label }}</button>
      </div>
      <div class="reschedule-fields">
        <label class="field"><span>日期</span><input type="date" :disabled="busy" :value="draft.date || todayInput"
          @input="patch({ date: $event.target.value })" /></label>
        <label class="field"><span>时间（可选）</span><input type="time" :disabled="busy" :value="draft.time || ''"
          @input="patch({ time: $event.target.value })" /></label>
      </div>
    </template>
    <template v-else-if="step === 'skip'">
      <div class="form-head"><h2>结束本次提醒？</h2><p>本次不再提醒。任务和其他已安排的提醒会保留。</p></div>
      <label class="confirm-line"><input type="checkbox" :disabled="busy" :checked="draft.confirmSkip === true"
        @change="patch({ confirmSkip: $event.target.checked })" /><span>确认结束本次提醒</span></label>
    </template>
    <p v-if="error || localError" class="error" role="alert">{{ error || localError }}</p>
    <div v-if="!['followup', 'reply'].includes(step)" class="footer">
      <button type="button" class="submit" :disabled="busy" @click="submit()">{{ busy ? '正在保存…' : submitLabel }}</button>
    </div>
  </section>
</template>

<script setup>
import { computed, ref } from 'vue'
import { ArrowLeft, ChevronDown } from 'lucide-vue-next'
import { defaultFollowupOptions, toLocalDateTime } from './reminder-presenter'
const props = defineProps({ step: { type: String, required: true }, action: { type: String, required: true },
  draft: { type: Object, required: true }, reminder: { type: Object, required: true },
  busy: { type: Boolean, default: false }, error: { type: String, default: '' } })
const emit = defineEmits(['update:draft', 'submit', 'cancel'])
const localError = ref('')
const options = computed(() => defaultFollowupOptions(props.reminder))
const todayInput = new Date().toLocaleDateString('sv-SE')
const rescheduleOptions = computed(() => {
  const day = (offset) => {
    const value = new Date()
    value.setDate(value.getDate() + offset)
    return `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
  }
  return [
    { label: '今天稍后', date: day(0), time: '' },
    { label: '明天', date: day(1), time: '' },
    { label: '后天', date: day(2), time: '' }
  ]
})
const primaryOptions = computed(() => options.value.slice(0, 4))
const extraOptions = computed(() => options.value.slice(4))
const followupTitle = computed(() => props.action === 'asked_waiting' ? '什么时候再看回复？'
  : props.action === 'continue_waiting' ? '等到什么时候再提醒？' : '什么时候再提醒？')
const submitLabel = computed(() => ({ reject: '退回修改', reschedule: '确认改期', feedback: '保存新情况', skip: '不再提醒' }[props.step] || '保存'))
function patch(value) { localError.value = ''; emit('update:draft', value) }
function pickReschedule(option) {
  patch({ date: option.date, time: '' })
  emit('submit', { schedule: { date: option.date, time: '' } })
}
function selectQuickOption(option) {
  const value = { followupAt: option.minutes ? new Date(Date.now() + option.minutes * 60_000).toISOString() : option.remindAt }
  patch(value)
  submit(value)
}
function localValue(value) { return toLocalDateTime(value) }
function setDate(key, event) {
  const date = event.target.value ? new Date(event.target.value) : null
  patch({ [key]: date && Number.isFinite(date.getTime()) ? date.toISOString() : '' })
}
function submit(overrides = {}) {
  const value = { ...props.draft, ...overrides }
  if (props.step === 'reschedule') {
    value.date = value.date || todayInput
    if (!/^\d{4}-\d{2}-\d{2}$/.test(value.date || '')) { localError.value = '请选择日期。'; return }
    const target = new Date(value.time ? `${value.date}T${value.time}` : `${value.date}T23:59:59`)
    if (!(target.getTime() > Date.now())) { localError.value = '请选择今天之后的时间。'; return }
    localError.value = ''
    emit('submit', { schedule: { date: value.date, time: value.time || '' } })
    return
  }
  if (props.step === 'followup' && !(Date.parse(value.followupAt) > Date.now())) {
    localError.value = '请选择一个未来时间。'; return
  }
  if (['reply', 'feedback', 'reject'].includes(props.step) && !value.note?.trim()) {
    localError.value = props.step === 'reply' ? '请写下回复内容。' : props.step === 'reject' ? '请写下修改意见。' : '请写下新情况。'; return
  }
  if (props.step === 'reject' && !(Date.parse(value.reworkDueAt) > Date.now())) {
    localError.value = '请选择未来的返工交付时间。'; return
  }
  if (props.step === 'skip' && value.confirmSkip !== true) {
    localError.value = '请勾选确认结束本次提醒。'; return
  }
  localError.value = ''
  emit('submit', value)
}
</script>

<style scoped>
.followup-form { display: grid; gap: 16px; padding-bottom: 18px; }
.back { width: fit-content; min-height: 30px; padding: 0; border: 0; display: inline-flex; align-items: center; gap: 5px; color: #5e708b; background: transparent; font-size: 12px; }
.form-head h2 { margin: 0; color: #253247; font-size: 18px; line-height: 1.5; font-weight: 650; }
.form-head p, .form-hint { margin: 5px 0 0; color: #65758a; font-size: 12px; line-height: 1.65; }
.time-options { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.time-options button { min-height: 44px; padding: 9px; border: 1px solid #d9e2ef; border-radius: 9px; color: #3d587e; background: #f7f9fd; font-size: 14px; font-weight: 600; }
.time-options button:hover:not(:disabled) { border-color: #3569cf; color: #285cc0; background: #edf3ff; }
.extra-options { margin: 8px 0 13px; grid-template-columns: repeat(3, minmax(0, 1fr)); }
.extra-options button { font-size: 12px; font-weight: 500; min-height: 38px; }
.form-details { border-top: 1px solid #edf0f5; padding-top: 4px; }
.form-details summary { display: flex; align-items: center; gap: 6px; width: fit-content; min-height: 36px; list-style: none; color: #5e708b; cursor: pointer; font-size: 12px; }
.form-details[open] summary svg { transform: rotate(180deg); }
.field { display: grid; gap: 7px; color: #556478; font-size: 12px; }
input[type=datetime-local], textarea { width: 100%; box-sizing: border-box; border: 1px solid #d7e0ed; border-radius: 8px; color: #253247; background: #fff; font-size: 14px; }
input[type=datetime-local] { min-height: 42px; padding: 8px 10px; color-scheme: light; }
textarea { padding: 11px 12px; resize: vertical; min-height: 76px; line-height: 1.65; }
textarea::placeholder { color: #8390a2; font-size: 13px; }
.submit, .secondary { min-height: 42px; padding: 10px 14px; border: 1px solid #3569cf; border-radius: 9px; font-size: 13px; font-weight: 600; line-height: 1.5; background: #3569cf; color: #fff; }
.submit:hover:not(:disabled) { background: #2c5bb7; }
.secondary { background: #fff; color: #475b76; border-color: #d7e0ed; }
.secondary:hover:not(:disabled) { background: #f3f6fc; }
.custom-submit { margin-top: 10px; width: 100%; }
.reply-actions { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
.reschedule-options { grid-template-columns: repeat(3, minmax(0, 1fr)); }
.reschedule-options button { font-size: 13px; }
.reschedule-fields { display: grid; grid-template-columns: 1fr 1fr; gap: 8px; }
input[type=date], input[type=time] { width: 100%; box-sizing: border-box; min-height: 42px; padding: 8px 10px; border: 1px solid #d7e0ed; border-radius: 8px; color: #253247; background: #fff; font-size: 14px; color-scheme: light; }
.form-hint { margin-top: -8px; }
.confirm-line { min-height: 44px; display: flex; align-items: center; gap: 8px; color: #475b76; font-size: 13px; }
.confirm-line input { width: 16px; height: 16px; accent-color: #3569cf; }
.footer { display: grid; border-top: 1px solid #e3e9f2; padding-top: 14px; }
.error { margin: 0; color: #b43f39; font-size: 13px; line-height: 1.6; }
.sr-only { position: absolute; width: 1px; height: 1px; padding: 0; overflow: hidden; clip-path: inset(50%); white-space: nowrap; }
button:disabled { opacity: .55; }
summary:focus-visible, button:focus-visible { outline: 2px solid #3569cf; outline-offset: 3px; }
</style>
