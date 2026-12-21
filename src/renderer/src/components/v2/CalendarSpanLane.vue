<script setup>
import { computed, onBeforeUnmount, ref, watch } from 'vue'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from 'lucide-vue-next'
import { layoutCalendarSpans, shiftCalendarSpan } from '@/utils/calendar-spans.mjs'

const props = defineProps({
  events: { type: Array, required: true },
  days: { type: Array, required: true },
  selectedTaskId: { type: String, default: null },
  contentWidth: { type: Number, default: 0 },
  scrollLeft: { type: Number, default: 0 }
})
const emit = defineEmits(['select', 'scroll', 'reschedule'])
const expanded = ref(false)
const spanViewport = ref(null)
const grid = ref(null)
const drag = ref(null)
let suppressClick = false
const collapsedTracks = 3
const layout = computed(() => layoutCalendarSpans(props.events, props.days))
const visibleEvents = computed(() => expanded.value ? layout.value.events
  : layout.value.events.filter((event) => event.track < collapsedTracks))
const hiddenCount = computed(() => layout.value.events.filter((event) => event.track >= collapsedTracks).length)
const dateTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false
})
const dateFormat = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' })

watch([spanViewport, () => props.scrollLeft, () => props.contentWidth], ([viewport, left]) => {
  if (viewport) viewport.scrollLeft = left
}, { flush: 'post' })

function onViewportScroll(event) {
  const left = event.currentTarget.scrollLeft
  if (left !== props.scrollLeft) emit('scroll', left)
}

function rangeLabel(event) {
  const crossesYear = event.start.getFullYear() !== event.end.getFullYear()
  const formatter = props.days.length > 1 ? dateFormat : dateTimeFormat
  const format = (date) => `${crossesYear ? `${date.getFullYear()}/` : ''}${formatter.format(date)}`
  return `${format(event.start)} 至 ${format(event.end)}`
}

const preview = computed(() => {
  const state = drag.value
  return state && shiftCalendarSpan(state.event, state.mode, state.delta)
})
function activePreview(event) {
  return drag.value?.event.task.id === event.task.id && drag.value.moved ? preview.value : null
}
function beginDrag(e, event) {
  if (!e.isPrimary || e.button !== 0) return
  suppressClick = false
  drag.value = { event, mode: e.target.dataset.edge || 'move', x: e.clientX, pointer: e.pointerId, delta: 0, moved: false }
  e.currentTarget.setPointerCapture(e.pointerId)
  window.addEventListener('keydown', escape)
}
function updateDrag(e) {
  const state = drag.value
  if (!state || state.pointer !== e.pointerId) return
  const dx = e.clientX - state.x
  if (Math.abs(dx) < 4 && !state.moved) return
  state.moved = true
  // In day view use a week-sized step so adjacent dates are still reachable.
  state.delta = Math.round(dx / (grid.value.getBoundingClientRect().width / 7))
}
function cancelDrag() {
  if (drag.value) suppressClick = true
  drag.value = null
  window.removeEventListener('keydown', escape)
}
function escape(e) {
  if (e.key === 'Escape') cancelDrag()
}
function finishDrag(e) {
  if (drag.value?.pointer !== e.pointerId) return
  updateDrag(e)
  const { event, moved } = drag.value
  const { start, end } = preview.value
  cancelDrag()
  suppressClick = moved
  if (moved && (+start !== +event.start || +end !== +event.end)) {
    emit('reschedule', { id: event.task.id, start, end })
  }
}
function select(e, id) {
  if (!suppressClick || !e.detail) emit('select', id)
  suppressClick = false
}
onBeforeUnmount(cancelDrag)

function eventStyle(event) {
  let { startColumn, endColumn } = event
  const range = activePreview(event)
  if (range && props.days.length > 1) {
    const first = new Date(range.start).setHours(0, 0, 0, 0)
    startColumn = Math.min(props.days.length - 1, props.days.filter((day) => day.date < first).length)
    endColumn = Math.max(startColumn + 1, props.days.filter((day) => day.date < range.end).length)
  }
  return {
    gridColumn: `${startColumn + 1} / ${endColumn + 1}`,
    gridRow: event.track + 1,
    borderLeftColor: event.color
  }
}
</script>

<template>
  <section v-if="layout.events.length" class="calendar-span-lane" aria-label="跨日任务">
    <div ref="spanViewport" class="calendar-span-viewport" :class="{ expanded }" @scroll.passive="onViewportScroll">
      <div class="calendar-span-body" :style="{ width: contentWidth ? `${contentWidth}px` : '100%' }">
        <div class="calendar-span-gutter">
          <div class="calendar-span-heading">
            <span>跨日 <b>{{ layout.events.length }}</b></span>
            <button v-if="hiddenCount" type="button" data-testid="toggle-calendar-spans"
              :aria-expanded="expanded" :title="expanded ? '收起跨日任务' : `展开其余 ${hiddenCount} 项跨日任务`"
              :aria-label="expanded ? '收起跨日任务' : `展开其余 ${hiddenCount} 项跨日任务`" @click="expanded = !expanded">
              {{ expanded ? '收起' : `+${hiddenCount}` }}
              <component :is="expanded ? ChevronUp : ChevronDown" :size="12" />
            </button>
          </div>
        </div>
        <div ref="grid" class="calendar-span-grid" :style="{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }">
          <button
            v-for="event in visibleEvents"
            :key="event.task.id"
            type="button"
            class="calendar-span-event"
            :class="{ done: event.task.status === 'done', selected: selectedTaskId === event.task.id, moving: !!activePreview(event) }"
            :style="eventStyle(event)"
            :data-task-id="event.task.id"
            :data-continues-before="event.continuesBefore"
            :data-continues-after="event.continuesAfter"
            :title="`${event.task.title}，${rangeLabel(event)}`"
            :aria-label="`${event.task.title}，${rangeLabel(event)}`"
            @pointerdown="beginDrag($event, event)" @pointermove="updateDrag" @pointerup="finishDrag"
            @pointercancel="cancelDrag" @lostpointercapture="cancelDrag" @click="select($event, event.task.id)"
          >
            <span data-edge="start" class="span-grip" title="拖动开始日期" />
            <ChevronLeft v-if="event.continuesBefore" class="calendar-span-continuation" :size="12" aria-hidden="true" />
            <span v-if="days.length > 1" class="span-copy">
              <strong>{{ event.task.title }}</strong>
              <small>{{ rangeLabel(activePreview(event) || event) }}</small>
            </span>
            <template v-else>
              <strong>{{ event.task.title }}</strong>
              <small>{{ rangeLabel(activePreview(event) || event) }}</small>
            </template>
            <ChevronRight v-if="event.continuesAfter" class="calendar-span-continuation" :size="12" aria-hidden="true" />
            <span data-edge="end" class="span-grip" title="拖动结束日期" />
          </button>
        </div>
      </div>
    </div>
  </section>
</template>

<style scoped>
.calendar-span-lane { flex: none; min-width: 0; border-bottom: 1px solid #e5e9ee; background: #fff; }
.calendar-span-heading { position: sticky; top: 0; padding-top: 3px; display: grid; justify-items: center; color: #687587; font-size: 11px; line-height: 24px; white-space: nowrap; }
.calendar-span-heading b { font-weight: 500; font-variant-numeric: tabular-nums; }
.calendar-span-heading button { display: flex; align-items: center; gap: 2px; min-height: 24px; padding: 0 5px; border: 0; border-radius: 4px; background: #f1f5fa; color: #526781; font-size: 11px; cursor: pointer; }
.calendar-span-heading button:hover { color: #245fce; background: #f0f5ff; }
.calendar-span-viewport { max-height: 106px; overflow-x: hidden; overflow-y: auto; scrollbar-gutter: stable; }
.calendar-span-viewport.expanded { max-height: 176px; }
.calendar-span-body { display: grid; grid-template-columns: 61px minmax(0, 1fr); }
.calendar-span-gutter { border-right: 1px solid #edf0f3; }
.calendar-span-grid { min-width: 0; display: grid; grid-auto-rows: 24px; row-gap: 2px; padding: 3px 0; }
.calendar-span-event { min-width: 0; margin: 0 4px; padding: 0 7px; border: 1px solid #dce5ef; border-left: 3px solid; border-radius: 4px; background: #f3f6fb; color: #374356; display: flex; align-items: center; gap: 6px; text-align: left; cursor: pointer; overflow: hidden; }
.calendar-span-event strong { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; font-weight: 600; }
.calendar-span-event small { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #7c8897; font-size: 10px; font-variant-numeric: tabular-nums; }
.span-copy { display: flex; flex: 1; min-width: 0; height: 22px; overflow: hidden; flex-wrap: wrap; align-content: flex-start; column-gap: 6px; }
.span-copy strong, .span-copy small { flex: none; line-height: 22px; }
.span-copy strong { max-width: 100%; }
.calendar-span-event:hover, .calendar-span-event.selected { border-color: #b4c8e8; border-left-color: inherit; background: #eaf1fc; }
.calendar-span-event.done { opacity: .55; }
.calendar-span-event.done strong { text-decoration: line-through; }
.calendar-span-continuation { flex: 0 0 auto; color: #7c8897; }
.calendar-span-continuation:has(+ .span-grip) { margin-left: auto; }
.calendar-span-event { position: relative; cursor: grab; touch-action: none; user-select: none; }
.calendar-span-event.moving { z-index: 2; cursor: grabbing; background: #e1edff; box-shadow: 0 0 0 1px #759ad6; }
.span-grip { position: absolute; top: 0; bottom: 0; width: 8px; cursor: ew-resize; }
.span-grip[data-edge=start] { left: 0; }
.span-grip[data-edge=end] { right: 0; }
.span-grip:hover { background: #7391bd42; }
.calendar-span-event:focus-visible, .calendar-span-heading button:focus-visible { outline: 2px solid #376fe8; outline-offset: -2px; }
</style>
