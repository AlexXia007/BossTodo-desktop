<template>
  <section class="calendar-view" :class="{ 'full-width': !store.selectedTask }">
    <header class="calendar-header">
      <h1>{{ heading }}</h1>
      <div class="calendar-actions">
        <button class="today-button" type="button" @click="goToday">今天</button>
        <div class="date-stepper">
          <button type="button" title="上一个时间范围" @click="moveRange(-1)"><ChevronLeft :size="16" /></button>
          <button type="button" title="下一个时间范围" @click="moveRange(1)"><ChevronRight :size="16" /></button>
        </div>
        <div class="view-switcher" role="group" aria-label="日历视图">
          <button v-for="item in viewOptions" :key="item.id" type="button" :class="{ active: viewMode === item.id }" :aria-pressed="viewMode === item.id" @click="viewMode = item.id">{{ item.label }}</button>
        </div>
        <button ref="pendingButton" class="pending-toggle" type="button" :aria-expanded="pendingOpen" aria-haspopup="dialog" aria-controls="calendar-pending"
          :title="pendingOpen ? '收起待安排任务' : '展开待安排任务'" @click="togglePending">
          待安排 <span>{{ unscheduledTasks.length }}</span><ChevronDown :size="13" />
        </button>
      </div>
    </header>

    <CalendarTaskPopover v-if="pendingOpen" id="calendar-pending" class="unscheduled-panel"
      :class="{ 'dragging-task': draggingUnscheduledTaskId }" title="待安排任务" :count="unscheduledTasks.length"
      :anchor="pendingButton" movable @close="pendingOpen = false">
      <div v-if="unscheduledTasks.length" class="unscheduled-list">
        <button
          v-for="task in unscheduledTasks"
          :key="task.id"
          type="button"
          class="unscheduled-task"
          :title="unscheduledTaskTitle(task)"
          @pointerdown="beginUnscheduledDrag($event, task)" @pointermove="moveUnscheduledDrag"
          @pointerup="finishUnscheduledDrag" @pointercancel="endUnscheduledDrag" @lostpointercapture="endUnscheduledDrag"
          @click="selectPendingTask($event, task.id)"
        >
          <i :style="{ background: taskColor(task) }" />
          <span class="unscheduled-task-copy">
            <strong>{{ task.title }}</strong>
            <small>{{ unscheduledTaskDate(task) }}</small>
          </span>
        </button>
      </div>
      <div v-else class="unscheduled-empty">当前日期范围没有待安排的日期事项</div>
    </CalendarTaskPopover>
    <span v-if="pendingHint" class="pending-drop-hint" :style="pendingHint.style">{{ pendingHint.label }}</span>

    <CalendarTaskPopover v-if="overflowCell" id="calendar-month-tasks" class="month-popover"
      :anchor="monthAnchor" :title="`${overflowCell.date.getMonth() + 1}月${overflowCell.date.getDate()}日任务`"
      :count="overflowCell.tasks.length" @close="monthAnchor = null">
      <button v-for="task in overflowCell.tasks" :key="task.id" type="button" class="popover-task"
        @click="monthAnchor = null; selectTask(task.id)">
        <i :style="{ background: taskColor(task) }" /><span>{{ task.title }}</span>
        <small>{{ task.scheduleMode === 'date' ? '待安排' : isCalendarSpan(task.startAt, task.endAt) ? '跨日' : formatTime(taskStart(task)) }}</small>
      </button>
    </CalendarTaskPopover>

    <div v-if="viewMode === 'month'" class="month-board">
      <div class="month-weekdays"><span v-for="day in weekdays" :key="day">{{ day }}</span></div>
      <div class="month-grid">
        <div
          v-for="cell in monthCells"
          :key="cell.key"
          class="month-cell"
          :data-date="cell.key"
          :class="{ muted: !cell.inMonth, today: cell.isToday, 'drop-target': draggingUnscheduledTaskId && dragOverDayKey === cell.key }"
          @dblclick.stop="openQuickCreate(cell.date, $event, cell.key)"
        >
          <span class="month-date">{{ cell.date.getDate() }}</span>
          <button v-for="task in cell.tasks.slice(0, 4)" :key="task.id" type="button" class="month-task" :class="{ done: task.status === 'done' }" @click.stop="selectTask(task.id)">
            <i :style="{ background: taskColor(task) }" />{{ task.title }}
          </button>
          <button v-if="cell.tasks.length > 4" type="button" class="more-count" aria-haspopup="dialog"
            :aria-expanded="overflowCell?.key === cell.key" @dblclick.stop @click.stop="openMonthList($event, cell)">还有 {{ cell.tasks.length - 4 }} 项</button>
        </div>
          <div
            v-if="quickCreate?.mode === 'month'"
            class="calendar-quick-create month-quick-create"
            :style="quickCreateStyle"
            @dblclick.stop
          >
            <QuickTaskEntry
              ref="quickCreateInput"
              placeholder="事项名称"
              submit-label="创建"
              :base-task="quickCreateSchedule"
              @submit="submitQuickCreate"
              @keydown.esc.prevent="cancelQuickCreate"
            />
            <div class="quick-create-actions">
              <button type="button" @click="cancelQuickCreate">取消</button>
            </div>
          </div>
        </div>
    </div>

    <div v-else class="timeline-shell">
      <div class="timeline-days-head" :style="timelineDaysStyle">
        <div class="time-gutter-head" />
        <div class="day-heads" :class="{ single: viewMode === 'day' }">
          <div v-for="day in visibleDays" :key="day.key" class="day-head" :class="{ today: day.isToday }" :title="`${day.weekday} · ${day.lunar}`">
            <span>{{ day.weekday }}</span>
            <strong>{{ day.date.getDate() }}</strong>
            <small>{{ day.lunar }}</small>
          </div>
        </div>
      </div>
      <CalendarSpanLane
        :key="`${viewMode}-${visibleDays[0].key}`"
        :events="calendarSpanEvents"
        :days="visibleDays"
        :selected-task-id="store.selectedTaskId"
        :content-width="timelineMetrics.contentWidth"
        :scroll-left="timelineMetrics.scrollLeft"
        @select="selectTask"
        @scroll="scrollTimelineTo"
        @reschedule="saveSpanRange"
      />
      <div ref="timelineScroll" class="timeline-scroll" @scroll.passive="syncTimelineMetrics">
        <div class="timeline-content" :style="{ height: `${timelineHeight}px` }">
          <div class="time-labels">
            <span v-for="hour in visibleTimelineHours" :key="hour" :style="{ top: `${hourTop(hour)}px` }">{{ formatHour(hour) }}</span>
            <button
              v-for="segment in collapsibleTimeSegments"
              :key="segment.id"
              type="button"
              class="time-range-toggle"
              :class="{ expanded: segment.expanded }"
              :data-time-range="segment.id"
              :style="{ top: `${minuteToY(segment.start)}px` }"
              :aria-expanded="segment.expanded"
              :aria-label="segment.expanded ? `收起 ${formatMinuteRange(segment.start, segment.end)}` : `展开 ${formatMinuteRange(segment.start, segment.end)}`"
              :title="segment.expanded ? `收起 ${formatMinuteRange(segment.start, segment.end)}` : `展开 ${formatMinuteRange(segment.start, segment.end)}`"
              @click="toggleTimeRange(segment.id)"
            >
              <component :is="segment.expanded ? ChevronUp : ChevronDown" :size="12" />
              <span v-if="!segment.expanded" class="time-range-label"><b>{{ formatTimeAtMinutes(segment.start) }}</b><b>{{ formatTimeAtMinutes(segment.end) }}</b></span>
            </button>
          </div>
          <div
            ref="calendarGrid"
            class="calendar-grid"
            :class="{ single: viewMode === 'day' }"
            :style="{ height: `${timelineHeight}px` }"
          >
            <div
              v-for="day in visibleDays"
              :key="day.key"
              class="day-column"
              :data-date="day.key"
              :class="{ today: day.isToday, 'drop-target': draggingUnscheduledTaskId && dragOverDayKey === day.key }"
              :style="{ height: `${timelineHeight}px` }"
            >
              <div v-for="hour in visibleTimelineHours" :key="hour" class="hour-line" :style="{ top: `${hourTop(hour)}px` }" />
              <div v-for="half in visibleTimelineHalfHours" :key="half" class="half-line" :style="{ top: `${minuteToY(half * 60)}px` }" />
              <button
                v-for="segment in collapsedTimeSegments"
                :key="segment.id"
                type="button"
                class="collapsed-time-band"
                :data-time-range="segment.id"
                :style="{ top: `${minuteToY(segment.start)}px`, height: `${(segment.end - segment.start) * segment.scale}px` }"
                :aria-label="`展开 ${formatMinuteRange(segment.start, segment.end)}，${collapsedTaskCounts[day.key]?.[segment.id] || 0} 项任务`"
                @click.stop="toggleTimeRange(segment.id)"
                @dblclick.stop
              ><span>{{ collapsedTaskCounts[day.key]?.[segment.id] || 0 }} 项</span></button>
              <button class="empty-slot" type="button" aria-label="在此时间新建事项" @dblclick.stop="openQuickCreate(day.date, $event)"><span /></button>
              <button
                v-for="event in eventsForDay(day)"
                :key="event.task.id"
                type="button"
                class="calendar-event"
                :class="{ 'week-event': viewMode === 'week', done: event.task.status === 'done', dragging: dragState?.taskId === event.task.id, roomy: event.height >= 78, compact: event.height < 42, strip: event.height < 13 }"
                :style="eventStyle(event)"
                :title="`${event.task.title}，${event.timeLabel}`"
                :aria-label="`${event.task.title}，${event.timeLabel}`"
                @pointerdown.stop.prevent="beginPointer($event, event, 'move')"
                @click.stop="selectTask(event.task.id)"
              >
                <span class="resize-handle top" @pointerdown.stop.prevent="beginPointer($event, event, 'top')" />
                <span class="event-content">
                  <span class="event-title">{{ event.task.title }}</span>
                  <span v-if="viewMode === 'week'" class="event-time" aria-hidden="true"><span>{{ event.startLabel }}</span><span class="event-end">{{ event.endLabel }}</span></span>
                  <span v-else class="event-time">{{ event.timeLabel }}</span>
                </span>
                <span class="resize-handle bottom" @pointerdown.stop.prevent="beginPointer($event, event, 'bottom')" />
              </button>
            </div>
            <div
              v-if="quickCreate?.mode === 'timeline'"
              class="calendar-quick-create"
              :style="quickCreateStyle"
              @dblclick.stop
            >
              <QuickTaskEntry
                ref="quickCreateInput"
                placeholder="事项名称"
                submit-label="创建"
                :base-task="quickCreateSchedule"
                @submit="submitQuickCreate"
                @keydown.esc.prevent="cancelQuickCreate"
              />
              <div class="quick-create-actions">
                <button type="button" @click="cancelQuickCreate">取消</button>
              </div>
            </div>
          </div>
          <div class="current-time" :style="currentTimeStyle"><span /></div>
        </div>
      </div>
    </div>
  </section>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { ChevronDown, ChevronLeft, ChevronRight, ChevronUp } from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import { lunarDayLabel } from '@/utils/chinese-calendar'
import { layoutCalendarColumns } from '@/utils/calendar-columns.mjs'
import { isCalendarSpan } from '@/utils/calendar-spans.mjs'
import { calendarTimeRanges, expandedCalendarInterval } from '@/utils/calendar-time-ranges.mjs'
import CalendarSpanLane from './CalendarSpanLane.vue'
import CalendarTaskPopover from './CalendarTaskPopover.vue'
import QuickTaskEntry from './QuickTaskEntry.vue'

const store = useBossStore()
const emit = defineEmits(['select'])
const pendingOpen = ref(false)
const pendingButton = ref(null)
const monthAnchor = shallowRef(null)
const monthKey = ref('')
const overflowCell = computed(() => monthAnchor.value && viewMode.value === 'month'
  ? monthCells.value.find((cell) => cell.key === monthKey.value && cell.tasks.length > 4) : null)

function togglePending() {
  monthAnchor.value = null
  pendingOpen.value = !pendingOpen.value
}
function openMonthList(event, cell) {
  pendingOpen.value = false
  const repeated = monthAnchor.value === event.currentTarget
  monthKey.value = cell.key
  monthAnchor.value = repeated ? null : event.currentTarget
}
function saveSpanRange({ id, start, end }) {
  const startAt = start.toISOString()
  return store.updateTask(id, { scheduleMode: 'range', dueAt: startAt, startAt, endAt: end.toISOString() })
}
const viewMode = ref('week')
const viewDate = ref(new Date())
const timelineScroll = ref(null)
const calendarGrid = ref(null)
const timelineMetrics = ref({ contentWidth: 0, scrollLeft: 0 })
const timelineDaysStyle = computed(() => ({
  width: timelineMetrics.value.contentWidth ? `${timelineMetrics.value.contentWidth}px` : '100%',
  transform: `translateX(-${timelineMetrics.value.scrollLeft}px)`
}))
const dragState = ref(null)
const quickCreate = ref(null)
const quickCreateInput = ref(null)
const draggingUnscheduledTaskId = ref(null)
const dragOverDayKey = ref(null)
const pendingHint = ref(null)
let pendingGesture = null
let ignorePendingClick = false
watch(pendingOpen, (open) => { if (!open) endUnscheduledDrag() })
const clockNow = ref(new Date())
const expandedTimeRanges = ref({})
let clockTimer = null
let timelineObserver = null
const quickCreateSchedule = computed(() => {
  if (!quickCreate.value) return {}
  const start = new Date(quickCreate.value.date)
  return { scheduleMode: 'range', dueAt: start.toISOString(), startAt: start.toISOString(), endAt: new Date(start.getTime() + 3600000).toISOString() }
})
const pxPerMinute = 1.15
const minDuration = 30
const weekdays = ['周一', '周二', '周三', '周四', '周五', '周六', '周日']
const viewOptions = [{ id: 'day', label: '日' }, { id: 'week', label: '周' }, { id: 'month', label: '月' }]
const hours = Array.from({ length: 24 }, (_, index) => index)
const halfHours = Array.from({ length: 48 }, (_, index) => index / 2)

function syncTimelineMetrics() {
  if (!calendarGrid.value || !timelineScroll.value) return
  const contentWidth = calendarGrid.value.getBoundingClientRect().width + 61
  const scrollLeft = timelineScroll.value.scrollLeft
  if (contentWidth !== timelineMetrics.value.contentWidth || scrollLeft !== timelineMetrics.value.scrollLeft) {
    timelineMetrics.value = { contentWidth, scrollLeft }
  }
}

function scrollTimelineTo(left) {
  if (!timelineScroll.value) return
  timelineScroll.value.scrollLeft = left
  syncTimelineMetrics()
}

watch([timelineScroll, calendarGrid], ([viewport, grid]) => {
  timelineObserver?.disconnect()
  if (!viewport || !grid) return
  timelineObserver = new ResizeObserver(syncTimelineMetrics)
  timelineObserver.observe(viewport)
  timelineObserver.observe(grid)
  syncTimelineMetrics()
}, { flush: 'post' })

const activeTasks = computed(() => store.tasks.filter((task) => {
  if (task.isDeleted || task.isAbandoned) return false
  const mode = task.scheduleMode || (task.startAt || task.endAt ? 'range' : task.dueAt ? 'point' : 'none')
  return (mode === 'point' || mode === 'range') && (task.startAt || task.dueAt)
}))
const calendarSpanEvents = computed(() => activeTasks.value
  .filter((task) => isCalendarSpan(task.startAt || task.dueAt, task.endAt))
  .map((task) => ({ task, start: taskStart(task), end: taskEnd(task), color: taskColor(task) })))
const timedTasks = computed(() => activeTasks.value
  .filter((task) => !isCalendarSpan(task.startAt || task.dueAt, task.endAt)))
const dateOnlyTasks = computed(() => store.tasks.filter((task) => {
  if (task.isDeleted || task.isAbandoned) return false
  const mode = task.scheduleMode || (task.startAt || task.endAt ? 'range' : task.dueAt ? 'point' : 'none')
  return mode === 'date' && task.dueAt && !task.startAt && !task.endAt
}))
const startOfDay = (value) => {
  const date = new Date(value)
  date.setHours(0, 0, 0, 0)
  return date
}
const localDateKey = (value) => {
  const date = new Date(value)
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}
const startOfWeek = (value) => {
  const date = startOfDay(value)
  const day = date.getDay() || 7
  date.setDate(date.getDate() - day + 1)
  return date
}
const visibleDays = computed(() => {
  const first = viewMode.value === 'day' ? startOfDay(viewDate.value) : startOfWeek(viewDate.value)
  const count = viewMode.value === 'day' ? 1 : 7
  return Array.from({ length: count }, (_, index) => {
    const date = new Date(first)
    date.setDate(date.getDate() + index)
    return dayMeta(date)
  })
})
const monthCells = computed(() => {
  const first = new Date(viewDate.value.getFullYear(), viewDate.value.getMonth(), 1)
  const gridStart = startOfWeek(first)
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(gridStart)
    date.setDate(date.getDate() + index)
    return {
      key: localDateKey(date),
      date,
      inMonth: date.getMonth() === viewDate.value.getMonth(),
      isToday: sameDay(date, new Date()),
            tasks: tasksForMonthDate(date)
    }
  })
})
const heading = computed(() => {
  if (viewMode.value === 'month') return `${viewDate.value.getFullYear()} 年 ${viewDate.value.getMonth() + 1} 月`
  if (viewMode.value === 'day') return `${viewDate.value.getMonth() + 1} 月 ${viewDate.value.getDate()} 日`
  const days = visibleDays.value
  return `${days[0].date.getMonth() + 1} 月 ${days[0].date.getDate()} 日 - ${days[6].date.getMonth() + 1} 月 ${days[6].date.getDate()} 日`
})
const currentMinute = computed(() => clockNow.value.getHours() * 60 + clockNow.value.getMinutes())
const timelineSegments = computed(() => calendarTimeRanges(currentMinute.value, expandedTimeRanges.value, pxPerMinute))
const collapsibleTimeSegments = computed(() => timelineSegments.value.filter((segment) => segment.id === 'before' || segment.id === 'after'))
const collapsedTimeSegments = computed(() => collapsibleTimeSegments.value.filter((segment) => !segment.expanded))
const collapsedTaskCounts = computed(() => Object.fromEntries(visibleDays.value.map((day) => {
  const tasks = tasksForDate(day.date)
  return [day.key, Object.fromEntries(collapsedTimeSegments.value.map((segment) => {
    const start = new Date(day.date)
    const end = new Date(day.date)
    start.setMinutes(segment.start)
    end.setMinutes(segment.end)
    return [segment.id, tasks.filter((task) => taskStart(task) < end && taskEnd(task) > start).length]
  }))]
})))
const visibleTimelineHours = computed(() => hours.filter((hour) => {
  const minute = hour * 60
  const segment = timelineSegmentAt(minute)
  return segment?.expanded && !(minute === segment.start && minute > 0 && !timelineSegmentAt(minute - 1)?.expanded)
}))
const visibleTimelineHalfHours = computed(() => halfHours.filter((half) => timelineSegmentAt(half * 60)?.expanded))
const timelineHeight = computed(() => timelineSegments.value.reduce((height, segment) => (
  height + (segment.end - segment.start) * segment.scale
), 0))
const unscheduledTasks = computed(() => {
  const rangeDays = viewMode.value === 'month' ? monthCells.value : visibleDays.value
  const first = rangeDays[0]?.date
  const last = rangeDays[rangeDays.length - 1]?.date
  if (!first || !last) return []
  const rangeStart = startOfDay(first)
  const rangeEnd = new Date(startOfDay(last))
  rangeEnd.setDate(rangeEnd.getDate() + 1)
  return dateOnlyTasks.value
    .filter((task) => {
      const due = taskStart(task)
      return task.status !== 'done' && due >= rangeStart && due < rangeEnd
    })
    .sort((a, b) => taskStart(a) - taskStart(b))
})
const currentTimeStyle = computed(() => {
  const now = clockNow.value
  const day = visibleDays.value.findIndex((item) => sameDay(item.date, now))
  if (day < 0 || viewMode.value === 'month') return { display: 'none' }
  const columnCount = visibleDays.value.length
  const contentWidth = timelineMetrics.value.contentWidth
  const columnWidth = Math.max(0, contentWidth - 61) / columnCount
  return {
    top: `${minuteToY(now.getHours() * 60 + now.getMinutes())}px`,
    left: `${61 + day * columnWidth + 8}px`,
    width: `${Math.max(0, columnWidth - 16)}px`
  }
})
const quickCreateStyle = computed(() => {
  const draft = quickCreate.value
  if (!draft) return {}
  if (draft.mode === 'month') {
    const row = Math.floor(draft.cellIndex / 7)
    const column = draft.cellIndex % 7
    return {
      top: `calc(${row} * (100% / 6) + 8px)`,
      left: `clamp(0px, calc(${column} * (100% / 7) + 8px), calc(100% - 280px))`,
      width: 'min(280px, 100%)'
    }
  }
  return {
    top: `${minuteToY(draft.startMinutes)}px`,
    left: `clamp(0px, calc(${draft.dayIndex} * (100% / ${visibleDays.value.length}) + 8px), calc(100% - 280px))`,
    width: 'min(280px, 100%)'
  }
})

function dayMeta(date) {
  return {
      key: localDateKey(date),
    date,
    weekday: weekdays[(date.getDay() || 7) - 1],
    lunar: lunarDayLabel(date),
    isToday: sameDay(date, new Date())
  }
}

function sameDay(a, b) {
  return a.getFullYear() === b.getFullYear() && a.getMonth() === b.getMonth() && a.getDate() === b.getDate()
}

function taskStart(task) {
  return new Date(task.startAt || task.dueAt)
}

function taskMinutes(value) {
  const date = value instanceof Date ? value : new Date(value)
  return date.getHours() * 60 + date.getMinutes() + date.getSeconds() / 60
}

function minuteToY(minutes) {
  const target = Math.max(0, Math.min(24 * 60, Number(minutes) || 0))
  let top = 0
  for (const segment of timelineSegments.value) {
    if (target <= segment.end) return top + Math.max(0, target - segment.start) * segment.scale
    top += (segment.end - segment.start) * segment.scale
  }
  return top
}

function minutesFromTimelineY(y) {
  const target = Math.max(0, Math.min(timelineHeight.value, Number(y) || 0))
  let top = 0
  for (const segment of timelineSegments.value) {
    const height = (segment.end - segment.start) * segment.scale
    if (target <= top + height) return segment.start + (target - top) / segment.scale
    top += height
  }
  return 24 * 60
}

function hourTop(hour) {
  return minuteToY(hour * 60)
}

function formatMinuteRange(start, end) {
  return `${formatTimeAtMinutes(start)} - ${formatTimeAtMinutes(end)}`
}

function formatTimeAtMinutes(minutes) {
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(Math.round(minutes % 60)).padStart(2, '0')}`
}

function toggleTimeRange(id) {
  if (id !== 'before' && id !== 'after') return
  const segment = timelineSegments.value.find((item) => item.id === id)
  expandedTimeRanges.value = { ...expandedTimeRanges.value, [id]: !segment.expanded }
}

function expandTimeRange(id) {
  expandedTimeRanges.value = { ...expandedTimeRanges.value, [id]: true }
}

function scrollToCurrentTime() {
  const viewport = timelineScroll.value
  if (!viewport || viewMode.value === 'month') return
  const includesToday = visibleDays.value.some((day) => sameDay(day.date, clockNow.value))
  const minute = includesToday ? currentMinute.value : 6 * 60
  viewport.scrollTop = Math.max(0, minuteToY(minute) - Math.min(140, viewport.clientHeight / 4))
}

watch([viewMode, viewDate], () => {
  monthAnchor.value = null
  void nextTick(scrollToCurrentTime)
}, { flush: 'post' })

function unscheduledTaskDate(task) {
  return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' }).format(taskStart(task))
}

function unscheduledTaskTitle(task) {
  return `${task.title}，${unscheduledTaskDate(task)}，拖入时间轴后安排 30 分钟`
}

function taskEnd(task) {
  const start = taskStart(task)
  const end = task.endAt ? new Date(task.endAt) : new Date(start.getTime() + minDuration * 60_000)
  return end > start ? end : new Date(start.getTime() + minDuration * 60_000)
}

function tasksForDate(date) {
  const dayStart = startOfDay(date)
  const dayEnd = new Date(dayStart)
  dayEnd.setDate(dayEnd.getDate() + 1)
  return timedTasks.value.filter((task) => taskEnd(task) > dayStart && taskStart(task) < dayEnd).sort((a, b) => taskStart(a) - taskStart(b))
}

function tasksForMonthDate(date) {
  const dayStart = startOfDay(date)
  const dayEnd = new Date(dayStart)
  dayEnd.setDate(dayEnd.getDate() + 1)
  return [...activeTasks.value, ...dateOnlyTasks.value]
    .filter((task) => taskEnd(task) > dayStart && taskStart(task) < dayEnd)
    .sort((a, b) => taskStart(a) - taskStart(b))
}

function timelineSegmentAt(minutes) {
  return timelineSegments.value.find((segment) => minutes >= segment.start && minutes < segment.end)
    || timelineSegments.value[timelineSegments.value.length - 1]
}

function eventsForDay(day) {
  const dayStart = startOfDay(day.date)
  const dayEnd = new Date(dayStart)
  dayEnd.setDate(dayEnd.getDate() + 1)
  const preview = dragState.value?.previewStart && dragState.value?.previewEnd
    ? { start: dragState.value.previewStart, end: dragState.value.previewEnd }
    : null
  const previewTask = preview
    ? activeTasks.value.find((task) => task.id === dragState.value.taskId)
    : null
  const previewVisible = previewTask && preview.end > dayStart && preview.start < dayEnd
  const tasks = tasksForDate(day.date)
    .filter((task) => task.id !== previewTask?.id || previewVisible)
  if (previewTask && previewVisible && !tasks.some((task) => task.id === previewTask.id)) {
    tasks.push(previewTask)
  }
  return layoutCalendarColumns(tasks.map((task) => {
    const range = task.id === previewTask?.id ? preview : null
    const start = range?.start || taskStart(task)
    const end = range?.end || taskEnd(task)
    const visibleStart = start < dayStart ? dayStart : start
    const visibleEnd = end > dayEnd ? dayEnd : end
    const visibleStartMinutes = visibleStart <= dayStart ? 0 : taskMinutes(visibleStart)
    const visibleEndMinutes = visibleEnd >= dayEnd ? 24 * 60 : taskMinutes(visibleEnd)
    const interval = expandedCalendarInterval(visibleStartMinutes, visibleEndMinutes, timelineSegments.value)
    if (!interval) return null
    const top = minuteToY(interval.start)
    const height = Math.max(1, minuteToY(interval.end) - top)
    const startLabel = formatTime(start)
    const endLabel = formatTime(end)
    return {
      task,
      start,
      end,
      top,
      height,
      startMinute: interval.start,
      endMinute: interval.end,
      startLabel, endLabel, timeLabel: `${startLabel} - ${endLabel}`
    }
  }).filter(Boolean))
}

function eventStyle(event) {
  const inset = event.columns === 1 ? '7px' : `min(3px, ${10 / event.columns}%)`
  // Week titles use 15px lines inside 4px vertical insets, above zero, one or two time rows.
  const titleLines = (footerHeight) => Math.max(1, Math.floor((event.height - 8 - footerHeight) / 15))
  return {
    '--lines-title-only': titleLines(0), '--lines-one-time-row': titleLines(15), '--lines-two-time-rows': titleLines(27),
    top: `${event.top}px`, height: `${event.height}px`, borderLeftColor: taskColor(event.task),
    left: `calc(${event.column * 100 / event.columns}% + ${inset})`,
    right: `calc(${(event.columns - event.column - 1) * 100 / event.columns}% + ${inset})`
  }
}

function taskColor(task) {
  const colors = ['#376fe8', '#3b8e89', '#a87745', '#bb6b80', '#7664a8', '#7d8f55']
  return colors[Math.abs(hashCode(task.id)) % colors.length]
}

function hashCode(value) {
  return String(value).split('').reduce((hash, char) => ((hash << 5) - hash + char.charCodeAt(0)) | 0, 0)
}

function formatHour(hour) {
  return `${String(hour).padStart(2, '0')}:00`
}

function formatTime(value) {
  return new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(value)
}

function moveRange(direction) {
  const date = new Date(viewDate.value)
  date.setDate(date.getDate() + direction * (viewMode.value === 'month' ? 30 : viewMode.value === 'day' ? 1 : 7))
  viewDate.value = date
}

function goToday() {
  viewDate.value = new Date()
}

function selectTask(id) {
  emit('select', id)
}

function openQuickCreate(date, event, cellKey = null) {
  if (event?.target?.closest('.calendar-event, .month-task')) return
  const start = new Date(date)
  const isTimeline = event?.currentTarget?.classList.contains('empty-slot')
  if (isTimeline) {
    const rect = event.currentTarget.parentElement.getBoundingClientRect()
    const minutes = snapMinutes(Math.max(0, Math.min(1439, minutesFromTimelineY(event.clientY - rect.top))))
    start.setHours(Math.floor(minutes / 60), minutes % 60, 0, 0)
    quickCreate.value = {
      mode: 'timeline',
      title: '',
      date: start,
      startMinutes: minutes,
      dayIndex: Math.max(0, visibleDays.value.findIndex((day) => sameDay(day.date, start))),
      saving: false
    }
  } else {
    const index = monthCells.value.findIndex((cell) => cell.key === cellKey)
    start.setHours(9, 0, 0, 0)
    quickCreate.value = {
      mode: 'month',
      title: '',
      date: start,
      cellIndex: Math.max(0, index),
      startMinutes: 9 * 60,
      saving: false
    }
  }
  void nextTick(() => quickCreateInput.value?.focus())
}

function cancelQuickCreate() {
  quickCreate.value = null
}

async function submitQuickCreate(payload, done) {
  const draft = quickCreate.value
  if (!draft || draft.saving) return done(new Error('正在创建，请稍候'))
  draft.saving = true
  try {
    await store.createTask({ ...payload, ownerType: 'boss' })
    done()
    cancelQuickCreate()
  } catch (error) {
    done(error)
  } finally {
    if (quickCreate.value === draft) draft.saving = false
  }
}

function snapMinutes(value) {
  return Math.round(value / 30) * 30
}

function beginUnscheduledDrag(event, task) {
  if (event.button !== 0 || !event.isPrimary) return
  ignorePendingClick = false
  pendingGesture = { id: task.id, pointer: event.pointerId, x: event.clientX, y: event.clientY }
  event.currentTarget.setPointerCapture(event.pointerId)
}

function pendingDropTarget(event) {
  const hit = document.elementFromPoint(event.clientX, event.clientY)
  const cell = hit?.closest('.month-cell, .day-column')
  if (!cell || !cell.closest('.calendar-view')?.contains(pendingButton.value)) return null
  const month = viewMode.value === 'month'
  const day = (month ? monthCells.value : visibleDays.value).find((item) => item.key === cell.dataset.date)
  if (!day) return null
  const band = hit.closest('.collapsed-time-band')
  if (band) {
    expandTimeRange(band.dataset.timeRange)
    return null
  }
  const minute = month ? 540 : Math.max(0, Math.min(1410, snapMinutes(minutesFromTimelineY(event.clientY - cell.getBoundingClientRect().top))))
  return { day, minute }
}

function moveUnscheduledDrag(event) {
  if (event.pointerId !== pendingGesture?.pointer) return
  if (!draggingUnscheduledTaskId.value && Math.hypot(event.clientX - pendingGesture.x, event.clientY - pendingGesture.y) < 4) return
  draggingUnscheduledTaskId.value = pendingGesture.id
  ignorePendingClick = true
  const target = pendingDropTarget(event)
  dragOverDayKey.value = target?.day.key
  const bounds = pendingButton.value.closest('.calendar-view').getBoundingClientRect()
  pendingHint.value = target && {
    style: { left: `${Math.max(0, Math.min(bounds.width - 110, event.clientX - bounds.left + 12))}px`,
      top: `${Math.max(0, Math.min(bounds.height - 26, event.clientY - bounds.top + 12))}px` },
    label: `${target.day.date.getMonth() + 1}/${target.day.date.getDate()}  ${formatTimeAtMinutes(target.minute)}`
  }
}

function selectPendingTask(event, id) {
  if (!ignorePendingClick || !event.detail) selectTask(id)
  ignorePendingClick = false
}

function endUnscheduledDrag() {
  pendingGesture = null
  pendingHint.value = null
  draggingUnscheduledTaskId.value = null
  dragOverDayKey.value = null
}

async function finishUnscheduledDrag(event) {
  if (pendingGesture?.pointer !== event.pointerId) return
  const taskId = draggingUnscheduledTaskId.value
  const target = taskId && pendingDropTarget(event)
  endUnscheduledDrag()
  if (!target || !unscheduledTasks.value.some((task) => task.id === taskId)) return
  const { day, minute } = target
  const start = new Date(day.date)
  start.setHours(Math.floor(minute / 60), minute % 60, 0, 0)
  const end = new Date(start.getTime() + minDuration * 60_000)
  await store.updateTask(taskId, {
    scheduleMode: 'range', dueAt: start.toISOString(), startAt: start.toISOString(), endAt: end.toISOString()
  })
}

function beginPointer(event, calendarEvent, mode) {
  const start = new Date(calendarEvent.start)
  const end = new Date(calendarEvent.end)
  const sourceDayIndex = visibleDays.value.findIndex((day) => sameDay(day.date, start))
  const pointerTarget = event.currentTarget instanceof Element ? event.currentTarget : null
  pointerTarget?.setPointerCapture?.(event.pointerId)
  dragState.value = {
    taskId: calendarEvent.task.id,
    mode,
    anchorY: event.clientY,
    anchorX: event.clientX,
    anchorMinute: minutesFromTimelineY(event.clientY - calendarGrid.value.getBoundingClientRect().top),
    pointerId: event.pointerId,
    pointerTarget,
    sourceDayIndex: Math.max(0, sourceDayIndex),
    originalStart: start,
    originalEnd: end,
    dayStart: startOfDay(start)
  }
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', endPointer)
  window.addEventListener('pointercancel', cancelPointer)
}

function onPointerMove(event) {
  const state = dragState.value
  if (!state) return
  const gridRect = calendarGrid.value?.getBoundingClientRect()
  if (!gridRect) return
  const delta = snapMinutes(minutesFromTimelineY(event.clientY - gridRect.top) - state.anchorMinute)
  const start = new Date(state.originalStart)
  const end = new Date(state.originalEnd)
  if (state.mode === 'move') {
    start.setMinutes(start.getMinutes() + delta)
    end.setMinutes(end.getMinutes() + delta)
    if (gridRect && visibleDays.value.length > 1) {
      const columnWidth = gridRect.width / visibleDays.value.length
      const targetIndex = Math.max(0, Math.min(
        visibleDays.value.length - 1,
        Math.floor((event.clientX - gridRect.left) / columnWidth)
      ))
      const dayDelta = targetIndex - state.sourceDayIndex
      start.setDate(start.getDate() + dayDelta)
      end.setDate(end.getDate() + dayDelta)
    }
  } else if (state.mode === 'top') {
    start.setMinutes(start.getMinutes() + delta)
    if (end - start < minDuration * 60_000) start.setTime(end.getTime() - minDuration * 60_000)
  } else {
    end.setMinutes(end.getMinutes() + delta)
    if (end - start < minDuration * 60_000) end.setTime(start.getTime() + minDuration * 60_000)
  }
  state.previewStart = start
  state.previewEnd = end
}

function cancelPointer() {
  cleanupPointer()
  dragState.value = null
}

function cleanupPointer() {
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', endPointer)
  window.removeEventListener('pointercancel', cancelPointer)
}

async function endPointer() {
  cleanupPointer()
  const state = dragState.value
  if (!state?.previewStart) {
    dragState.value = null
    return
  }
  state.saving = true
  try {
    const startAt = state.previewStart.toISOString()
    const endAt = state.previewEnd.toISOString()
    await store.updateTask(state.taskId, { scheduleMode: 'range', dueAt: startAt, startAt, endAt })
  } finally {
    try {
      state.pointerTarget?.releasePointerCapture?.(state.pointerId)
    } catch {
      // Pointer capture may already be released by the browser on pointerup.
    } finally {
      dragState.value = null
    }
  }
}

onBeforeUnmount(() => {
  cleanupPointer()
  timelineObserver?.disconnect()
  if (clockTimer) window.clearInterval(clockTimer)
})

onMounted(() => {
  clockTimer = window.setInterval(() => { clockNow.value = new Date() }, 60_000)
  void nextTick(scrollToCurrentTime)
})
</script>

<style scoped>
.calendar-view { position: relative; height: 100%; min-width: 0; container-type: inline-size; display: flex; flex-direction: column; background: #fff; color: #27313f; }
.calendar-header { flex: none; padding: 8px 14px; border-bottom: 1px solid #e4e8ed; display: flex; flex-wrap: wrap; align-items: center; justify-content: space-between; gap: 6px 12px; -webkit-app-region: no-drag; }
.full-width .calendar-header { padding-right: 120px; }
.calendar-header h1 { margin: 0; font-size: 17px; line-height: 26px; font-weight: 650; white-space: nowrap; -webkit-app-region: drag; }
.calendar-actions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; -webkit-app-region: no-drag; }
.calendar-actions button { height: 28px; border: 1px solid #dfe4eb; background: #fff; color: #596575; border-radius: 5px; display: grid; place-items: center; cursor: pointer; }
.today-button { padding: 0 11px; font-size: 12px; }
.date-stepper { display: flex; gap: 2px; }
.date-stepper button { width: 30px; }
.view-switcher { display: flex; padding: 2px; border-radius: 6px; background: #f0f2f5; }
.view-switcher button { min-width: 32px; border: 0; background: transparent; font-size: 12px; }
.view-switcher button.active { color: #245fce; background: #fff; box-shadow: 0 1px 3px rgba(33,50,76,.12); }
.timeline-shell { flex: 1; min-height: 0; display: flex; flex-direction: column; overflow: hidden; }
.calendar-actions .pending-toggle { display: inline-flex; align-items: center; gap: 5px; padding: 0 8px; font-size: 12px; }
.pending-toggle span { color: #376fe8; font-variant-numeric: tabular-nums; }
.pending-toggle[aria-expanded="true"] { background: #edf3ff; border-color: #c4d6f7; }
.pending-toggle[aria-expanded="true"] svg { transform: rotate(180deg); }
.unscheduled-panel.dragging-task { pointer-events: none; opacity: .42; }
.pending-drop-hint { position: absolute; z-index: 19; pointer-events: none; padding: 4px 7px; border-radius: 4px; background: #335b9b; color: #fff; font-size: 12px; font-variant-numeric: tabular-nums; }
.unscheduled-task { touch-action: none; user-select: none; }
.unscheduled-list { display: flex; flex-direction: column; }
.unscheduled-task, .popover-task { width: 100%; min-height: 32px; padding: 4px 7px; border: 0; border-radius: 3px; background: #fff; color: #2d3847; display: flex; align-items: center; gap: 6px; text-align: left; cursor: grab; }
.popover-task { cursor: pointer; }
.popover-task span { flex: 1; overflow-wrap: anywhere; font-size: 12px; }
.popover-task small { flex: none; color: #748091; }
.unscheduled-task:hover, .popover-task:hover { background: #f1f5fa; }
.unscheduled-task:active { cursor: grabbing; }
.unscheduled-task > i, .popover-task > i { flex: none; width: 3px; height: 16px; border-radius: 2px; }
.unscheduled-task-copy { flex: 1; min-width: 0; display: flex; justify-content: space-between; align-items: baseline; gap: 8px; }
.unscheduled-task-copy strong { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 650; }
.unscheduled-task-copy small { flex: none; color: #748091; font-size: 10px; }
.unscheduled-empty { color: #9aa3ad; font-size: 11px; }
.timeline-days-head { flex: 0 0 auto; display: grid; grid-template-columns: 61px 1fr; border-bottom: 1px solid #e8ebef; }
.time-gutter-head { border-right: 1px solid #edf0f3; }
.day-heads { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); }
.day-heads.single { grid-template-columns: 1fr; }
.day-head { min-width: 0; height: 34px; padding: 0 6px; border-right: 1px solid #edf0f3; color: #667384; display: flex; align-items: center; gap: 4px; white-space: nowrap; overflow: hidden; font-size: 11px; }
.day-head strong { font-size: 14px; color: #3b4653; }
.day-head small { margin-left: auto; overflow: hidden; text-overflow: ellipsis; color: #85909e; font-size: 10px; }
.day-head.today strong { color: #fff; background: #376fe8; border-radius: 50%; min-width: 22px; height: 22px; display: grid; place-items: center; }
.timeline-scroll { flex: 1; min-height: 0; overflow: auto; scrollbar-gutter: stable; background: #fbfcfd; }
.timeline-content { position: relative; min-height: 0; display: grid; grid-template-columns: 61px 1fr; }
.time-labels { position: relative; border-right: 1px solid #e5e9ee; background: #fff; }
.time-labels > span { position: absolute; right: 10px; transform: translateY(-7px); color: #8b95a1; font-size: 10px; font-variant-numeric: tabular-nums; }
.time-range-toggle { position: absolute; left: 4px; z-index: 6; width: 26px; height: 26px; padding: 0; border: 1px solid #dce5f5; border-radius: 5px; background: #f7faff; color: #376fe8; display: grid; place-items: center; cursor: pointer; }
.time-range-toggle.expanded { background: #fff; color: #697789; }
.time-range-toggle:not(.expanded) { left: 0; width: 60px; height: 32px; border-width: 1px 0; border-radius: 0; display: flex; justify-content: center; gap: 3px; }
.time-range-label { display: grid; gap: 1px; font-variant-numeric: tabular-nums; }
.time-range-label b { font-size: 9px; font-weight: 500; line-height: 11px; }
.calendar-grid { position: relative; min-width: 392px; display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); gap: 0; }
.calendar-grid.single { grid-template-columns: 1fr; min-width: 0; }
.day-column { position: relative; min-height: 0; border-right: 1px solid #e7ebef; }
.day-column.drop-target { background: rgba(55,111,232,.1); }
.day-column.today { background: rgba(55,111,232,.025); }
.hour-line, .half-line { position: absolute; left: 0; right: 0; pointer-events: none; }
.hour-line { border-top: 1px solid #e2e7ec; }
.half-line { border-top: 1px dashed #f0f2f4; }
.collapsed-time-band { position: absolute; z-index: 8; left: 0; width: 100%; box-sizing: border-box; padding: 0 7px; border: 0; border-top: 1px dashed #d9e0e8; border-bottom: 1px dashed #d9e0e8; border-radius: 0; background: #f6f8fa; color: #8b95a1; display: flex; align-items: center; justify-content: center; font-size: 10px; cursor: pointer; }
.collapsed-time-band:hover { background: #edf3ff; color: #376fe8; }
.empty-slot { position: absolute; inset: 0; width: 100%; height: auto; min-height: 0; z-index: 0; border: 0; background: transparent; cursor: crosshair; }
.calendar-event { position: absolute; z-index: 3; box-sizing: border-box; min-width: 0; min-height: 0; padding: 0; overflow: hidden; border: 0; border-left: 4px solid; border-radius: 5px; background: #edf3ff; color: #283444; display: block; text-align: left; cursor: grab; user-select: none; touch-action: none; box-shadow: 0 1px 2px rgba(35,50,71,.08); transition: box-shadow 140ms ease; }
.calendar-event:hover, .calendar-event.dragging { z-index: 7; box-shadow: 0 7px 18px rgba(34,54,82,.2); }
.calendar-event.dragging { cursor: grabbing; }
.calendar-event.done { opacity: .52; }
.event-content { display: grid; gap: 4px; min-width: 0; padding: 0 6px; pointer-events: none; }
.calendar-event.compact .event-time { display: none; }
.calendar-event.strip .event-content { visibility: hidden; }
.event-title { display: block; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12px; font-weight: 650; }
.single .calendar-event.roomy .event-content { position: absolute; inset: 6px 0 auto; }
.single .calendar-event.roomy .event-title { white-space: normal; overflow-wrap: anywhere; display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; line-height: 15px; }
.single .calendar-event.roomy .event-time { white-space: normal; line-height: 12px; }
.event-time { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #6a7787; font-size: 10px; font-variant-numeric: tabular-nums; }
.week-event { container: week-event / inline-size; border-left-width: 3px; }
.week-event .event-content { position: absolute; inset: 4px 0; display: flex; flex-direction: column; justify-content: space-between; gap: 3px; }
.week-event .event-title { --title-lines: var(--lines-one-time-row); display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: var(--title-lines); white-space: normal; overflow-wrap: anywhere; line-height: 15px; }
.week-event .event-time { flex: none; line-height: 12px; }
.week-event .event-end::before { content: ' – '; }
.week-event.compact .event-content { inset-block: 0; justify-content: center; }
.week-event.compact .event-title { --title-lines: var(--lines-title-only); }
@container week-event (max-width: 74px) {
  .event-content { padding-inline: 2px; }
  .event-end { display: none; }
  .roomy .event-end { display: block; }
  .roomy .event-end::before { content: none; }
  .week-event.roomy .event-title { --title-lines: var(--lines-two-time-rows); }
}
@container week-event (max-width: 31px) {
  .week-event .event-time { display: none; }
  .week-event .event-content .event-title { --title-lines: var(--lines-title-only); }
}
.resize-handle { position: absolute; z-index: 2; left: 0; right: 0; height: min(7px, 20%); cursor: ns-resize; }
.resize-handle.top { top: 0; }
.resize-handle.bottom { bottom: 0; }
.current-time { position: absolute; z-index: 5; height: 2px; width: calc(100% / 7 - 16px); background: #e14b4b; pointer-events: none; }
.current-time span { position: absolute; left: -4px; top: -3px; width: 8px; height: 8px; border-radius: 50%; background: #e14b4b; }
.month-board { flex: 1; min-height: 0; padding: 12px 18px 18px; display: flex; flex-direction: column; }
.month-weekdays, .month-grid { display: grid; grid-template-columns: repeat(7, minmax(0, 1fr)); }
.month-weekdays { min-height: 30px; align-items: center; color: #87919e; font-size: 11px; }
.month-weekdays span { padding-left: 8px; }
.month-grid { position: relative; flex: 1; min-height: 0; grid-auto-rows: minmax(90px, 1fr); border-top: 1px solid #e6eaee; border-left: 1px solid #e6eaee; }
.month-cell { min-width: 0; padding: 7px; border: 0; border-right: 1px solid #e6eaee; border-bottom: 1px solid #e6eaee; background: #fff; display: flex; flex-direction: column; align-items: stretch; gap: 4px; text-align: left; overflow: hidden; }
.month-cell:hover { background: #f7faff; }
.month-cell.drop-target { background: #edf3ff; box-shadow: inset 0 0 0 2px #376fe8; }
.month-cell.muted { background: #fbfcfd; color: #b5bbc3; }
.month-cell.today .month-date { color: #fff; background: #376fe8; }
.month-date { width: 24px; height: 24px; display: grid; place-items: center; border-radius: 50%; color: #4d5865; font-size: 12px; }
.month-task, .more-count { border: 0; border-radius: 2px; padding: 0; background: transparent; text-align: left; cursor: pointer; }
.month-task { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #4b5766; font-size: 11px; }
.month-task.done { opacity: .45; text-decoration: line-through; }
.month-task i { display: inline-block; width: 6px; height: 6px; margin-right: 5px; border-radius: 50%; }
.more-count { flex: none; color: #376fe8; font-size: 11px; }
.more-count:hover { text-decoration: underline; }
.calendar-quick-create { position: absolute; z-index: 20; padding: 8px; border: 1px solid #b9cdef; border-radius: 6px; background: #fff; box-shadow: 0 8px 24px rgba(35, 53, 82, .2); display: grid; gap: 7px; }
.calendar-quick-create input { width: 100%; min-width: 0; height: 30px; padding: 0 8px; border: 1px solid #d5dce5; border-radius: 4px; outline: none; color: #2d3847; font-size: 12px; }
.calendar-quick-create input:focus { border-color: #376fe8; box-shadow: 0 0 0 2px rgba(55, 111, 232, .12); }
.quick-create-actions { display: flex; justify-content: flex-end; gap: 6px; }
.quick-create-actions button { height: 27px; padding: 0 9px; border: 1px solid #d8dee7; border-radius: 4px; background: #fff; color: #687586; font-size: 11px; }
.quick-create-actions button[type='submit'] { border-color: #376fe8; background: #376fe8; color: #fff; }
.quick-create-actions button:disabled { opacity: .5; cursor: default; }
.month-quick-create { min-width: 150px; }
@container (max-width: 730px) { .day-heads:not(.single) small { display: none; } }
@container (max-width: 570px) { .day-head { padding: 0 3px; gap: 2px; } }
</style>
