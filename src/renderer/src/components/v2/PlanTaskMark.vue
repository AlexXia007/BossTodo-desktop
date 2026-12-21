<script setup>
import { computed } from 'vue'
import { Diamond } from 'lucide-vue-next'
import { planPlacement } from '@/utils/plan-timeline'

const props = defineProps({
  task: { type: Object, required: true },
  span: { type: Object, default: null },
  origin: { type: Date, required: true },
  dayCount: { type: Number, required: true },
  statusLabel: { type: String, required: true },
  root: { type: Boolean, default: false },
  risk: { type: Boolean, default: false }
})
const emit = defineEmits(['select'])
const placement = computed(() => planPlacement(props.span, props.origin, props.dayCount))
const markStyle = computed(() => placement.value ? {
  left: `${placement.value.left}%`,
  ...(placement.value.kind !== 'point' ? { width: `${placement.value.width}%` } : {})
} : {})
const clock = (date) => `${String(date.getHours()).padStart(2, '0')}:${String(date.getMinutes()).padStart(2, '0')}`
const fullDate = (date) => `${date.getFullYear()}/${date.getMonth() + 1}/${date.getDate()} ${clock(date)}`
const timeLabel = computed(() => {
  if (!props.span) return ''
  if (props.span.kind === 'point') return clock(props.span.start)
  if (props.span.kind === 'range' && props.span.start.toDateString() === props.span.end.toDateString()) {
    return `${clock(props.span.start)}–${clock(props.span.end)}`
  }
  return ''
})
const timeStyle = computed(() => ({ left: `clamp(4px, ${placement.value?.left || 0}%, calc(100% - 100px))` }))
const title = computed(() => {
  if (!props.span) return ''
  const { start, end, kind } = props.span
  const time = kind === 'date'
    ? `${start.getFullYear()}/${start.getMonth() + 1}/${start.getDate()} 全天`
    : `${fullDate(start)}${end > start ? ` 至 ${fullDate(end)}` : ''}`
  return `${props.task.title} · ${props.statusLabel} · ${time}`
})
</script>

<template>
  <template v-if="placement">
    <button class="task-bar" :class="[`bar-${task.status}`, `mark-${placement.kind}`, { root, delegated: task.ownerType === 'contact', risk }]"
      :style="markStyle" :title="title" :aria-label="title" :data-mark-kind="placement.kind" type="button" @click.stop="emit('select', task.id)">
      <Diamond v-if="placement.kind === 'point'" :size="13" aria-hidden="true" />
    </button>
    <span v-if="timeLabel" class="timeline-time-label" :style="timeStyle" aria-hidden="true">{{ timeLabel }}</span>
  </template>
</template>

<style scoped>
.task-bar { position: absolute; top: 29px; min-width: 1px; height: 12px; padding: 0; border: 0; border-radius: 3px; background: #a9bfe9; color: #376fe8; cursor: pointer; }
.task-bar.root { background: #376fe8; }
.task-bar.bar-doing { background: #62a38b; color: #23795b; }
.task-bar.bar-paused { background: #b8bec9; color: #6c7484; }
.task-bar.bar-pending_review { background: #d8b563; color: #9b741d; }
.task-bar.bar-done { background: #9db8aa; color: #547963; }
.task-bar.delegated { background: #81b9c4; color: #397d8b; }
.task-bar.risk { box-shadow: inset 0 -2px #bb4d48; }
.task-bar.mark-point { top: 23px; width: 24px; height: 24px; margin-left: -12px; display: grid; place-items: center; background: transparent; box-shadow: none; }
.mark-point svg { fill: currentColor; stroke-width: 1.5; }
.mark-point.risk svg { stroke: #b4473d; stroke-width: 2.5; }
.task-bar.mark-summary { height: 10px; border-radius: 1px; }
.task-bar:hover { filter: brightness(.92); }
.task-bar:focus-visible { outline: 2px solid #245fce; outline-offset: 3px; }
.timeline-time-label { position: absolute; top: 47px; max-width: 100px; font-size: 10px; line-height: 15px; color: #687386; white-space: nowrap; pointer-events: none; font-variant-numeric: tabular-nums; }
</style>
