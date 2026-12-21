<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue'
import { CalendarClock, X } from 'lucide-vue-next'
import ScheduleEditor from './ScheduleEditor.vue'
import { defaultQuickReminders, parseQuickTaskTime, quickScheduleLabel, stripTimeSpans } from '@/utils/quick-task-time.mjs'

const props = defineProps({
  placeholder: { type: String, default: '先记下一件事，稍后再安排' },
  submitLabel: { type: String, default: '添加' },
  baseTask: { type: Object, default: () => ({}) },
  multiline: Boolean
})
const emit = defineEmits(['submit'])
const text = ref('')
const input = ref(null)
const mirror = ref(null)
const referenceTime = ref(new Date())
const manual = ref(null)
const ignored = ref(false)
const editorOpen = ref(false)
const saving = ref(false)
const error = ref('')
const composing = ref(false)
let inputResizeObserver = null
const lines = computed(() => text.value.split(/\r?\n/).map((value) => parseQuickTaskTime(value, {
  now: referenceTime.value,
  baseDate: props.baseTask.startAt || props.baseTask.dueAt
})))
const signature = computed(() => lines.value.map((line) => line.spans.map((span) => span.text).join('|')).join('\n'))
watch(text, () => { referenceTime.value = new Date(); error.value = '' }, { flush: 'sync' })
watch(text, () => nextTick(syncMirrorGeometry))
watch(signature, () => { manual.value = null; ignored.value = false })
const fallback = computed(() => {
  if (!props.baseTask.dueAt && !props.baseTask.startAt) return null
  const schedule = {
    scheduleMode: props.baseTask.scheduleMode || (props.baseTask.startAt ? 'range' : 'date'),
    dueAt: props.baseTask.dueAt || props.baseTask.startAt,
    startAt: props.baseTask.startAt || null,
    endAt: props.baseTask.endAt || null,
    repeatRule: null
  }
  return { ...schedule, reminders: props.baseTask.reminders || defaultQuickReminders(schedule) }
})
const schedule = computed(() => ignored.value ? null : manual.value || lines.value[0]?.schedule || fallback.value)
const issue = computed(() => ignored.value || manual.value ? '' : lines.value.find((line) => line.issue)?.issue || '')
const parsedNotice = computed(() => ignored.value || manual.value ? '' : lines.value.find((line) => line.notice)?.notice || '')
const recognized = computed(() => lines.value.some((line) => line.recognized))
const count = computed(() => text.value.split(/\r?\n/).filter((line) => line.trim()).length)
const batch = computed(() => props.multiline && count.value > 1)
const calendarLabel = computed(() => batch.value ? '为全部新事项设置时间与提醒' : '设置任务时间与提醒')
const reminderLabel = computed(() => {
  const reminders = schedule.value?.reminders || []
  if (!reminders.length) return '无提醒'
  return reminders.map((item) => {
    if (item.rule?.mode === 'relative-date') return `${item.rule.beforeDays ? `提前${item.rule.beforeDays}天` : '当天'} ${item.rule.timeOfDay}`
    const minutes = item.rule?.beforeMinutes
    if (minutes === 0) return '准时提醒'
    if (Number.isFinite(minutes)) return `提前${minutes % 1440 === 0 ? `${minutes / 1440}天` : minutes % 60 === 0 ? `${minutes / 60}小时` : `${minutes}分钟`}`
    return '已设置提醒'
  }).join('、')
})
const segments = computed(() => {
  if (ignored.value) return [{ text: text.value }]
  const result = []
  for (const [index, line] of text.value.split('\n').entries()) {
    let cursor = 0
    for (const span of lines.value[index]?.spans || []) {
      result.push({ text: line.slice(cursor, span.start) }, { text: line.slice(span.start, span.end), highlighted: true })
      cursor = span.end
    }
    result.push({ text: line.slice(cursor) + (index < lines.value.length - 1 ? '\n' : '') })
  }
  return result
})
const scheduleForEditor = computed(() => {
  const value = schedule.value || { scheduleMode: 'none', reminders: [] }
  return { ...value, reminders: (value.reminders || []).map((item) => ({ ...item, status: 'scheduled' })) }
})

function syncScroll() {
  if (!mirror.value || !input.value) return
  mirror.value.scrollLeft = input.value.scrollLeft
  mirror.value.scrollTop = input.value.scrollTop
}
function syncMirrorGeometry() {
  if (!mirror.value || !input.value) return
  // Native scrollbars change the textarea's wrap width, so mirror its client area.
  mirror.value.style.width = `${input.value.clientWidth}px`
  mirror.value.style.height = `${input.value.clientHeight}px`
  syncScroll()
}
function ignoreTime() {
  ignored.value = true
  manual.value = null
  editorOpen.value = false
}
function saveSchedule(value) {
  manual.value = value
  ignored.value = false
  editorOpen.value = false
}
function payloads() {
  return text.value.split(/\r?\n/).flatMap((raw, index) => {
    if (!raw.trim()) return []
    const parsed = lines.value[index]
    const title = ignored.value ? raw.trim() : parsed.schedule || manual.value ? stripTimeSpans(raw, parsed.spans) : raw.trim()
    if (!title) throw new Error('请补充事项名称，不能只有时间')
    const timing = ignored.value ? { scheduleMode: 'none', dueAt: null, startAt: null, endAt: null, reminders: [] }
      : manual.value || parsed.schedule || fallback.value || {}
    return [{ title, ...JSON.parse(JSON.stringify(timing)) }]
  })
}
function submit(event) {
  if (composing.value || event?.isComposing || event?.keyCode === 229 || saving.value || !text.value.trim()) return
  if (issue.value) { editorOpen.value = true; return }
  error.value = ''
  let tasks
  try { tasks = payloads() } catch (err) { error.value = err.message; return }
  saving.value = true
  emit('submit', props.multiline ? tasks : tasks[0], (failure) => {
    saving.value = false
    if (failure) { error.value = failure.message || String(failure); return }
    text.value = ''
    manual.value = null
    ignored.value = false
    void nextTick(() => input.value?.focus())
  })
}
function onEnter(event) {
  if (props.multiline && !event.ctrlKey && !event.metaKey) return
  event.preventDefault()
  event.stopPropagation()
  submit(event)
}
onMounted(async () => {
  inputResizeObserver = new ResizeObserver(syncMirrorGeometry)
  if (input.value) inputResizeObserver.observe(input.value)
  syncMirrorGeometry()
})
onBeforeUnmount(() => inputResizeObserver?.disconnect())
defineExpose({ focus: () => input.value?.focus() })
</script>

<template>
  <div class="quick-task-entry" :class="{ multiline }" @mousedown.stop>
    <div class="entry-line">
      <div class="entry-editor">
        <div ref="mirror" class="entry-highlight" aria-hidden="true">
          <template v-for="(part, index) in segments" :key="index"><mark v-if="part.highlighted">{{ part.text }}</mark><span v-else>{{ part.text }}</span></template>
        </div>
        <component
          :is="multiline ? 'textarea' : 'input'" ref="input" :value="text" @input="text = $event.target.value"
          class="entry-input" :class="{ recognized: recognized && !ignored }"
          :placeholder="placeholder" :aria-label="placeholder" :disabled="saving"
          :rows="multiline ? 4 : undefined" autocomplete="off" spellcheck="false"
          @scroll="syncScroll" @keydown.enter="onEnter"
          @compositionstart="composing = true" @compositionend="composing = false"
        />
      </div>
      <button class="entry-calendar" type="button" :title="calendarLabel" :aria-label="calendarLabel" :class="{ active: schedule }" :disabled="saving" @click="editorOpen = true"><CalendarClock :size="17" /></button>
      <button v-if="!multiline && text.trim()" class="entry-submit" type="button" :disabled="saving" @click="submit">{{ saving ? '添加中' : submitLabel }}</button>
    </div>
    <div v-if="schedule || issue || parsedNotice" class="entry-timing">
      <button class="entry-time-label" type="button" :class="{ warning: issue || parsedNotice }" @click="editorOpen = true">
        {{ issue || (batch && !manual ? '逐项识别时间' : `${batch ? '全部事项 · ' : ''}${quickScheduleLabel(schedule)}`) }}
        <span v-if="!issue && schedule && (!batch || manual)"> · {{ reminderLabel }}</span>
      </button>
      <button class="entry-dismiss" type="button" title="不使用识别时间，保留原文" @click="ignoreTime"><X :size="13" /></button>
      <span v-if="parsedNotice" class="entry-notice">{{ parsedNotice }}</span>
    </div>
    <div v-if="multiline && (recognized || manual) && !ignored" class="entry-batch-times">
      <span v-for="(line, index) in lines" :key="index">{{ line.recognized || (manual && line.title) ? `${index + 1}. ${manual ? quickScheduleLabel(manual) : line.issue || quickScheduleLabel(line.schedule)}` : '' }}</span>
    </div>
    <button v-if="multiline" class="entry-submit batch-submit" type="button" :disabled="saving || !count" @click="submit">{{ saving ? '正在创建' : `创建并添加 ${count} 项` }}</button>
    <p v-if="error" class="entry-error" role="alert">{{ error }}</p>
    <ScheduleEditor v-if="editorOpen" :task="scheduleForEditor" @save="saveSchedule" @clear="ignoreTime" @close="editorOpen = false" />
  </div>
</template>

<style scoped>
.quick-task-entry { width: 100%; min-width: 0; display: grid; gap: 5px; color: #303640; }
.entry-line { display: flex; align-items: center; gap: 6px; min-width: 0; }
.entry-editor { position: relative; min-width: 0; flex: 1; overflow: hidden; }
.entry-input, .entry-highlight { width: 100%; min-width: 0; margin: 0; padding: 6px 2px; border: 0; font: 14px/22px "Microsoft YaHei", sans-serif; letter-spacing: 0; white-space: pre; box-sizing: border-box; }
.entry-highlight { position: absolute; inset: 0; overflow: hidden; pointer-events: none; color: #303640; }
.entry-highlight mark { color: #2f66d6; background: #eaf1ff; border-radius: 2px; }
.entry-input { display: block; position: relative; background: #fff; color: #303640; caret-color: #303640; outline: 0; user-select: text; }
.entry-input.recognized { color: transparent; background: transparent; }
.entry-input::placeholder { color: #8a929d; }
.entry-calendar, .entry-dismiss { flex: none; display: grid; place-items: center; width: 30px; height: 30px; padding: 0; border: 0; border-radius: 5px; background: transparent; color: #8793a2; cursor: pointer; }
.entry-calendar.active, .entry-calendar:hover { color: #376fe8; background: #f0f5ff; }
.entry-submit { flex: none; height: 30px; border: 0; border-radius: 5px; padding: 0 12px; font-size: 12px; color: #fff; background: #376fe8; cursor: pointer; white-space: nowrap; }
.entry-submit:disabled { opacity: .45; }
.entry-timing { display: flex; flex-wrap: wrap; align-items: center; gap: 2px 5px; min-width: 0; }
.entry-time-label { min-width: 0; border: 0; background: transparent; padding: 0; color: #3769c8; text-align: left; font-size: 11px; overflow-wrap: anywhere; cursor: pointer; }
.entry-dismiss { width: 22px; height: 22px; }
.entry-dismiss:hover { background: #f0f2f5; }
.entry-notice, .warning { color: #956021; font-size: 11px; }
.entry-error { margin: 0; color: #b34b48; font-size: 12px; }
.multiline .entry-line { align-items: flex-start; }
.multiline .entry-editor { border: 1px solid #dfe3e8; border-radius: 5px; }
.multiline .entry-input, .multiline .entry-highlight { white-space: pre-wrap; overflow-wrap: anywhere; padding: 8px; }
.multiline textarea { resize: vertical; }
.entry-batch-times { display: grid; color: #697586; font-size: 11px; gap: 4px; }
.entry-batch-times span:empty { display: none; }
.batch-submit { justify-self: end; }
.entry-calendar:focus-visible, .entry-submit:focus-visible, .entry-time-label:focus-visible { outline: 2px solid #6b93e8; outline-offset: 1px; }
</style>
