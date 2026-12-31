<script setup>
import { computed, nextTick, onMounted, ref, watch } from 'vue'
import {
  Bell, CalendarDays, CalendarPlus, Check, ChevronLeft, ChevronRight, Clock3, Moon, Repeat2, Sun, Sunrise, X
} from 'lucide-vue-next'
import { lunarDayLabel, solarFestivalLabel } from '@/utils/chinese-calendar'

const props = defineProps({
  task: { type: Object, required: true },
  initialEndpoint: { type: String, default: null },
  placement: { type: String, default: 'center' },
  anchor: { type: Object, default: null }
})
const emit = defineEmits(['save', 'clear', 'close'])

const dateValue = ref(initialDate(props.task))
const mode = ref(initialMode(props.task))
const pointTime = ref(initialPointTime(props.task))
const rangeStart = ref(initialRangeTime(props.task, 'start'))
const rangeEnd = ref(initialRangeTime(props.task, 'end'))
const rangeEndDate = ref(initialRangeDate(props.task))
const rangeDateTarget = ref(props.initialEndpoint === 'end' ? 'end' : 'start')
const rangeAwaitingOther = ref(false)
const rangeAnchorDate = ref('')
const rangePreviewDate = ref('')
const monthCursor = ref(monthFromDate(dateValue.value))
const timeOpen = ref(false)
const timeOptionsElement = ref(null)
const reminderOpen = ref(false)
const repeatOpen = ref(false)
const customOpen = ref(false)
const customValue = ref(30)
const customDateDays = ref(1)
const customDateTime = ref('09:00')
const defaultDateReminderTime = ref('09:00')
const continuousReminder = ref(false)
const repeatRule = ref(props.task.repeatRule || null)
const selectedRuleKeys = ref([])

const timeOptions = Array.from({ length: 48 }, (_, index) => {
  const minutes = index * 30
  return `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`
})
const rangeTimeOptions = computed(() => [...new Set([...timeOptions, rangeStart.value, rangeEnd.value])].sort())
const rangeError = computed(() => {
  if (mode.value !== 'range') return ''
  if (rangeAwaitingOther.value) return rangeDateTarget.value === 'end' ? '请选择结束日期完成时间段' : '请选择开始日期完成时间段'
  const startDate = parseDateKey(dateValue.value)
  const endDate = parseDateKey(rangeEndDate.value)
  if (Number.isNaN(startDate.getTime()) || Number.isNaN(endDate.getTime())) return '请选择完整的开始日期和结束日期'
  if (withTime(endDate, rangeEnd.value) <= withTime(startDate, rangeStart.value)) {
    return '结束时间需晚于开始时间，跨日任务请选择结束日期'
  }
  return ''
})
const scheduleInvalid = computed(() => mode.value !== 'none' && (
  Number.isNaN(parseDateKey(dateValue.value).getTime()) || Boolean(rangeError.value)
))
const weekdays = ['一', '二', '三', '四', '五', '六', '日']
const repeatOptions = [
  { id: 'daily', label: '每天' },
  { id: 'weekly', label: '每周' },
  { id: 'monthly', label: '每月' },
  { id: 'yearly', label: '每年' },
  { id: 'workday', label: '工作日' },
  { id: 'custom', label: '自定义' }
]
const customRepeatUnits = [
  { value: 'day', label: '天' },
  { value: 'week', label: '周' },
  { value: 'month', label: '月' },
  { value: 'year', label: '年' }
]
const weekdayOptions = [
  { value: 1, label: '一' },
  { value: 2, label: '二' },
  { value: 3, label: '三' },
  { value: 4, label: '四' },
  { value: 5, label: '五' },
  { value: 6, label: '六' },
  { value: 0, label: '日' }
]

const calendarCells = computed(() => {
  const first = new Date(monthCursor.value.year, monthCursor.value.month, 1)
  const mondayOffset = (first.getDay() + 6) % 7
  const start = new Date(first)
  start.setDate(first.getDate() - mondayOffset)
  return Array.from({ length: 42 }, (_, index) => {
    const date = new Date(start)
    date.setDate(start.getDate() + index)
    return {
      key: toDateKey(date),
      date,
      currentMonth: date.getMonth() === monthCursor.value.month,
      lunar: lunarDayLabel(date),
      festival: solarFestivalLabel(date)
    }
  })
})

const scheduleLabel = computed(() => {
  if (mode.value === 'none') return '未设置'
  if (mode.value === 'date') return `${formatDateLabel(dateValue.value)}（仅日期）`
  if (mode.value === 'range') {
    const endDateLabel = rangeEndDate.value !== dateValue.value
      ? `${formatDateLabel(rangeEndDate.value)} `
      : ''
    return `${formatDateLabel(dateValue.value)} ${rangeStart.value}-${endDateLabel}${rangeEnd.value}`
  }
  return `${formatDateLabel(dateValue.value)} ${pointTime.value}`
})

const reminderOptions = computed(() => {
  if (mode.value === 'none') return []
  if (mode.value === 'date') {
    return [
      { key: `date:0:${defaultDateReminderTime.value}`, label: `当天 ${defaultDateReminderTime.value}`, rule: { mode: 'relative-date', beforeDays: 0, timeOfDay: defaultDateReminderTime.value } },
      { key: `date:1:${defaultDateReminderTime.value}`, label: `提前 1 天 ${defaultDateReminderTime.value}`, rule: { mode: 'relative-date', beforeDays: 1, timeOfDay: defaultDateReminderTime.value } },
      { key: `date:2:${defaultDateReminderTime.value}`, label: `提前 2 天 ${defaultDateReminderTime.value}`, rule: { mode: 'relative-date', beforeDays: 2, timeOfDay: defaultDateReminderTime.value } },
      { key: `date:3:${defaultDateReminderTime.value}`, label: `提前 3 天 ${defaultDateReminderTime.value}`, rule: { mode: 'relative-date', beforeDays: 3, timeOfDay: defaultDateReminderTime.value } },
      { key: `date:7:${defaultDateReminderTime.value}`, label: `提前 7 天 ${defaultDateReminderTime.value}`, rule: { mode: 'relative-date', beforeDays: 7, timeOfDay: defaultDateReminderTime.value } }
    ]
  }
  return [
    { key: 'point:0', label: '准时', rule: { mode: 'relative', beforeMinutes: 0 } },
    { key: 'point:5', label: '提前 5 分钟', rule: { mode: 'relative', beforeMinutes: 5 } },
    { key: 'point:10', label: '提前 10 分钟', rule: { mode: 'relative', beforeMinutes: 10 } },
    { key: 'point:15', label: '提前 15 分钟', rule: { mode: 'relative', beforeMinutes: 15 } },
    { key: 'point:30', label: '提前 30 分钟', rule: { mode: 'relative', beforeMinutes: 30 } },
    { key: 'point:60', label: '提前 1 小时', rule: { mode: 'relative', beforeMinutes: 60 } },
    { key: 'point:1440', label: '提前 1 天', rule: { mode: 'relative', beforeMinutes: 1440 } },
    { key: 'point:10080', label: '提前 1 周', rule: { mode: 'relative', beforeMinutes: 10080 } }
  ]
})

const selectedReminderLabels = computed(() => selectedRuleKeys.value
  .map((key) => {
    const option = reminderOptions.value.find((item) => item.key === key)
    if (option) return option.label
    if (key.startsWith('custom:')) {
      const minutes = Math.max(0, Number(key.split(':')[1]) || 0)
      if (!minutes) return '准时'
      if (minutes % (7 * 24 * 60) === 0) return `提前 ${minutes / (7 * 24 * 60)} 周`
      if (minutes % (24 * 60) === 0) return `提前 ${minutes / (24 * 60)} 天`
      if (minutes % 60 === 0) return `提前 ${minutes / 60} 小时`
      return `提前 ${minutes} 分钟`
    }
    if (key.startsWith('date:')) {
      const parsed = parseDateReminderKey(key)
      if (!parsed) return ''
      return parsed.beforeDays > 0
        ? `提前 ${parsed.beforeDays} 天 ${parsed.timeOfDay}`
        : `当天 ${parsed.timeOfDay}`
    }
    if (key.startsWith('absolute:')) return `固定 ${formatReminderDateTime(key.slice('absolute:'.length))}`
    return ''
  })
  .filter(Boolean))

const selectedCustomReminderOptions = computed(() => selectedRuleKeys.value
  .filter((key) => !reminderOptions.value.some((option) => option.key === key))
  .map((key) => ({ key, label: selectedReminderLabel(key) }))
  .filter((option) => option.label))

function selectedReminderLabel(key) {
  if (key.startsWith('custom:')) {
    const minutes = Math.max(0, Number(key.split(':')[1]) || 0)
    if (!minutes) return '准时'
    if (minutes % (7 * 24 * 60) === 0) return `提前 ${minutes / (7 * 24 * 60)} 周`
    if (minutes % (24 * 60) === 0) return `提前 ${minutes / (24 * 60)} 天`
    if (minutes % 60 === 0) return `提前 ${minutes / 60} 小时`
    return `提前 ${minutes} 分钟`
  }
  if (key.startsWith('date:')) {
    const parsed = parseDateReminderKey(key)
    if (!parsed) return ''
    return parsed.beforeDays > 0
      ? `提前 ${parsed.beforeDays} 天 ${parsed.timeOfDay}`
      : `当天 ${parsed.timeOfDay}`
  }
  if (key.startsWith('absolute:')) return `固定 ${formatReminderDateTime(key.slice('absolute:'.length))}`
  return ''
}

function formatReminderDateTime(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '时间待补充'
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(date)
}

const repeatLabel = computed(() => {
  if (!repeatRule.value) return '不重复'
  if (repeatRule.value.type === 'weekly' && repeatRule.value.weekdays?.length) {
    const labels = repeatRule.value.weekdays
      .map((value) => weekdayOptions.find((item) => item.value === value)?.label)
      .filter(Boolean)
      .map((value) => `周${value}`)
    return `每周（${labels.join('、')}）`
  }
  if (repeatRule.value.type === 'monthly') return `每月（${parseDateKey(dateValue.value).getDate()}日）`
  if (repeatRule.value.type === 'yearly') {
    const date = parseDateKey(dateValue.value)
    return `每年（${date.getMonth() + 1}月${date.getDate()}日）`
  }
  if (repeatRule.value.type === 'custom') {
    const unit = customRepeatUnits.find((item) => item.value === repeatRule.value.unit)?.label || '天'
    return `每 ${repeatRule.value.interval || 1} ${unit}`
  }
  return repeatOptions.find((item) => item.id === repeatRule.value.type)?.label || '自定义'
})

const repeatWeekdays = computed(() => repeatRule.value?.weekdays || [parseDateKey(dateValue.value).getDay()])

function selectRepeatType(type) {
  const date = parseDateKey(dateValue.value)
  if (type === 'weekly') {
    repeatRule.value = { type, interval: 1, weekdays: [date.getDay()] }
    return
  }
  if (type === 'custom') {
    repeatRule.value = { type, interval: 1, unit: 'day' }
    return
  }
  repeatRule.value = { type, interval: 1 }
}

function toggleRepeatWeekday(value) {
  if (repeatRule.value?.type !== 'weekly') return
  const current = new Set(repeatWeekdays.value)
  if (current.has(value)) {
    if (current.size === 1) return
    current.delete(value)
  } else {
    current.add(value)
  }
  repeatRule.value = {
    ...repeatRule.value,
    weekdays: [...current].sort((left, right) => left - right)
  }
}

function hasReminder(key) {
  return selectedRuleKeys.value.includes(key)
}

function toggleReminder(option) {
  const next = new Set(selectedRuleKeys.value)
  if (next.has(option.key)) next.delete(option.key)
  else next.add(option.key)
  selectedRuleKeys.value = [...next]
  customOpen.value = false
}

function ruleKey(rule = {}) {
  if (rule.mode === 'relative-date') {
    return `date:${rule.beforeDays || 0}:${normalizeTime(rule.timeOfDay || '09:00')}`
  }
  if (rule.mode === 'relative') {
    const minutes = Math.max(0, Number(rule.beforeMinutes) || 0)
    const standardKey = `point:${minutes}`
    return reminderOptions.value.some((option) => option.key === standardKey)
      ? standardKey
      : `custom:${minutes}`
  }
  return ''
}

function reminderKey(reminder = {}) {
  const relativeKey = ruleKey(reminder.rule)
  if (relativeKey) return relativeKey
  if (!reminder.remindAt) return ''
  const reminderDate = new Date(reminder.remindAt)
  const anchorValue = props.task.scheduleMode === 'range'
    ? (props.task.startAt || props.task.dueAt)
    : (props.task.dueAt || props.task.startAt)
  const anchor = new Date(anchorValue || '')
  if (!Number.isNaN(reminderDate.getTime()) && !Number.isNaN(anchor.getTime()) && mode.value !== 'date') {
    const beforeMinutes = Math.round((anchor.getTime() - reminderDate.getTime()) / 60000)
    if (beforeMinutes >= 0) {
      const standardKey = `point:${beforeMinutes}`
      return reminderOptions.value.some((option) => option.key === standardKey)
        ? standardKey
        : `custom:${beforeMinutes}`
    }
  }
  return `absolute:${reminder.remindAt}`
}

function addCustomReminder() {
  const value = Math.max(0, Number(customValue.value) || 0)
  const key = `custom:${value}`
  const next = new Set(selectedRuleKeys.value)
  next.add(key)
  selectedRuleKeys.value = [...next]
  customOpen.value = false
}

function addCustomDateReminder() {
  const days = Math.max(0, Number(customDateDays.value) || 0)
  const time = normalizeTime(customDateTime.value)
  const key = `date:${days}:${time}`
  const next = new Set(selectedRuleKeys.value)
  next.add(key)
  selectedRuleKeys.value = [...next]
  customOpen.value = false
}

function selectedRules() {
  const existing = new Map((props.task.reminders || [])
    .filter((item) => item.status === 'scheduled')
    .map((item) => [reminderKey(item), item]))
  const options = reminderOptions.value
    .filter((item) => selectedRuleKeys.value.includes(item.key))
    .map((item) => {
      const previous = existing.get(item.key)
      return {
        ...(previous
          ? {
              id: previous.id,
              kind: previous.kind,
              message: previous.message,
              reason: previous.reason,
              nextAction: previous.nextAction,
              suggestedFollowups: cloneJson(previous.suggestedFollowups || []),
              interactionState: cloneJson(previous.interactionState || {})
            }
          : {}),
        rule: { ...cloneJson(item.rule), continuous: Boolean(continuousReminder.value) }
      }
    })
  for (const key of selectedRuleKeys.value.filter((item) => item.startsWith('custom:'))) {
    const beforeMinutes = Math.max(0, Number(key.split(':')[1]) || 0)
    const previous = existing.get(key)
    options.push({
      ...(previous
        ? {
            id: previous.id,
            kind: previous.kind,
            message: previous.message,
            reason: previous.reason,
            nextAction: previous.nextAction,
            suggestedFollowups: cloneJson(previous.suggestedFollowups || []),
            interactionState: cloneJson(previous.interactionState || {})
          }
        : {}),
      rule: { mode: 'relative', beforeMinutes, continuous: Boolean(continuousReminder.value) }
    })
  }
  for (const key of selectedRuleKeys.value.filter((item) => item.startsWith('date:') && !reminderOptions.value.some((option) => option.key === item))) {
    const parsed = parseDateReminderKey(key)
    if (!parsed) continue
    const previous = existing.get(key)
    options.push({
      ...(previous
        ? {
            id: previous.id,
            kind: previous.kind,
            message: previous.message,
            reason: previous.reason,
            nextAction: previous.nextAction,
            suggestedFollowups: cloneJson(previous.suggestedFollowups || []),
            interactionState: cloneJson(previous.interactionState || {})
          }
        : {}),
      rule: {
        mode: 'relative-date',
        beforeDays: parsed.beforeDays,
        timeOfDay: parsed.timeOfDay,
        continuous: Boolean(continuousReminder.value)
      }
    })
  }
  for (const key of selectedRuleKeys.value.filter((item) => item.startsWith('absolute:'))) {
    const remindAt = key.slice('absolute:'.length)
    const previous = existing.get(key)
    options.push({
      ...(previous
        ? {
            id: previous.id,
            kind: previous.kind,
            message: previous.message,
            reason: previous.reason,
            nextAction: previous.nextAction,
            suggestedFollowups: cloneJson(previous.suggestedFollowups || []),
            interactionState: cloneJson(previous.interactionState || {})
          }
        : {}),
      remindAt,
      rule: { mode: 'absolute', remindAt }
    })
  }
  return options
}

function chooseDate(date) {
  const key = toDateKey(date)
  if (mode.value === 'range') {
    if (!rangeAwaitingOther.value) {
      rangeAnchorDate.value = key
      rangePreviewDate.value = ''
      if (rangeDateTarget.value === 'end') {
        rangeEndDate.value = key
      } else {
        dateValue.value = key
        if (!rangeEndDate.value || rangeEndDate.value < key) rangeEndDate.value = key
      }
      rangeAwaitingOther.value = true
      rangeDateTarget.value = rangeDateTarget.value === 'end' ? 'start' : 'end'
    } else {
      if (rangeDateTarget.value === 'end' && key < rangeAnchorDate.value) return
      if (rangeDateTarget.value === 'start' && key > rangeAnchorDate.value) return
      if (rangeDateTarget.value === 'end') {
        dateValue.value = rangeAnchorDate.value
        rangeEndDate.value = key
      } else {
        dateValue.value = key
        rangeEndDate.value = rangeAnchorDate.value
      }
      rangeAwaitingOther.value = false
      rangeAnchorDate.value = ''
      rangePreviewDate.value = ''
    }
    monthCursor.value = monthFromDate(key)
  } else {
    dateValue.value = key
    monthCursor.value = monthFromDate(key)
  }
  if (mode.value === 'none') {
    mode.value = 'date'
    if (!selectedRuleKeys.value.length) selectedRuleKeys.value = [`date:0:${defaultDateReminderTime.value}`]
  }
  timeOpen.value = false
  reminderOpen.value = false
}

function selectRangeDateTarget(target) {
  rangeAwaitingOther.value = false
  rangeAnchorDate.value = ''
  rangePreviewDate.value = ''
  rangeDateTarget.value = target
  const value = target === 'end' ? rangeEndDate.value : dateValue.value
  if (!Number.isNaN(parseDateKey(value).getTime())) monthCursor.value = monthFromDate(value)
}

function setRangeStartDate(value) {
  rangeAwaitingOther.value = false
  rangeAnchorDate.value = ''
  rangePreviewDate.value = ''
  const sameDay = !rangeEndDate.value || rangeEndDate.value === dateValue.value
  dateValue.value = value
  rangeDateTarget.value = 'start'
  if (Number.isNaN(parseDateKey(value).getTime())) return
  if (sameDay || !rangeEndDate.value || rangeEndDate.value < value) rangeEndDate.value = value
  monthCursor.value = monthFromDate(value)
}

function setRangeEndDate(value) {
  rangeAwaitingOther.value = false
  rangeAnchorDate.value = ''
  rangePreviewDate.value = ''
  if (value && dateValue.value && value < dateValue.value) {
    rangeEndDate.value = dateValue.value
    dateValue.value = value
    rangeDateTarget.value = 'start'
  } else {
    rangeEndDate.value = value
    rangeDateTarget.value = 'end'
  }
  if (!Number.isNaN(parseDateKey(value).getTime())) monthCursor.value = monthFromDate(value)
}

function isRangeDay(key) {
  if (mode.value !== 'range') return false
  if (rangeAwaitingOther.value) {
    const other = rangePreviewDate.value || rangeAnchorDate.value
    const start = rangeDateTarget.value === 'end' ? rangeAnchorDate.value : other
    const end = rangeDateTarget.value === 'end' ? other : rangeAnchorDate.value
    return key >= start && key <= end
  }
  return key >= dateValue.value && key <= rangeEndDate.value
}

function rangeBoundaryLabel(key) {
  if (mode.value !== 'range') return ''
  const other = rangePreviewDate.value || rangeAnchorDate.value
  const start = rangeAwaitingOther.value
    ? (rangeDateTarget.value === 'end' ? rangeAnchorDate.value : other)
    : dateValue.value
  const end = rangeAwaitingOther.value
    ? (rangeDateTarget.value === 'end' ? other : rangeAnchorDate.value)
    : rangeEndDate.value
  if (key === start && key === end) return '起止'
  if (key === start) return '开始'
  if (key === end) return '结束'
  return ''
}

function previewRangeDate(key) {
  if (!rangeAwaitingOther.value) return
  if (rangeDateTarget.value === 'end' && key < rangeAnchorDate.value) return
  if (rangeDateTarget.value === 'start' && key > rangeAnchorDate.value) return
  rangePreviewDate.value = key
}

function clearRangePreview() {
  rangePreviewDate.value = ''
}

function chooseQuick(id) {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const date = id === 'next-week' && mode.value !== 'none'
    ? parseDateKey(dateValue.value)
    : new Date(today)
  if (id === 'tomorrow') date.setDate(date.getDate() + 1)
  if (id === 'next-week') date.setDate(date.getDate() + 7)
  if (mode.value === 'range') {
    rangeDateTarget.value = 'start'
    rangeAwaitingOther.value = false
    rangeAnchorDate.value = ''
    rangePreviewDate.value = ''
  }
  if (id === 'tonight') {
    if (mode.value === 'range') {
      rangeAwaitingOther.value = false
      rangeAnchorDate.value = ''
      rangePreviewDate.value = ''
      dateValue.value = toDateKey(date)
      monthCursor.value = monthFromDate(dateValue.value)
    } else {
      chooseDate(date)
    }
    mode.value = 'point'
    pointTime.value = '20:00'
    ensureOnTimeReminder()
    reminderOpen.value = false
    return
  }
  if (mode.value === 'range') {
    const key = toDateKey(date)
    dateValue.value = key
    rangeEndDate.value = key
    rangeDateTarget.value = 'start'
    rangeAwaitingOther.value = false
    rangeAnchorDate.value = ''
    rangePreviewDate.value = ''
    monthCursor.value = monthFromDate(key)
  } else {
    chooseDate(date)
  }
  if (mode.value === 'none') mode.value = 'date'
  if (mode.value === 'date' && !selectedRuleKeys.value.some((key) => key.startsWith('date:'))) {
    selectedRuleKeys.value = [`date:0:${defaultDateReminderTime.value}`]
  }
  reminderOpen.value = false
}

function ensureOnTimeReminder() {
  if (mode.value === 'date' || mode.value === 'none') return
  selectedRuleKeys.value = selectedRuleKeys.value.filter((key) => key.startsWith('point:') || key.startsWith('custom:'))
  if (!selectedRuleKeys.value.length) selectedRuleKeys.value = ['point:0']
}

function defaultPointSchedule() {
  const todayKey = toDateKey(new Date())
  if (dateValue.value !== todayKey) {
    return { date: dateValue.value, time: '09:30' }
  }

  const now = new Date()
  const targetMinutes = now.getHours() * 60 + now.getMinutes() + 60
  const roundedMinutes = Math.round(targetMinutes / 30) * 30
  const next = new Date(now)
  next.setHours(0, roundedMinutes, 0, 0)
  return { date: toDateKey(next), time: formatTime(next) }
}

function openTimeEditor() {
  if (mode.value === 'none' || mode.value === 'date' || !timeOptions.includes(pointTime.value)) {
    const fallback = defaultPointSchedule()
    dateValue.value = fallback.date
    pointTime.value = fallback.time
    monthCursor.value = monthFromDate(fallback.date)
    mode.value = 'point'
    ensureOnTimeReminder()
  }
  timeOpen.value = !timeOpen.value
}

watch([timeOpen, pointTime], async ([open]) => {
  if (!open) return
  await nextTick()
  const container = timeOptionsElement.value
  const selected = container?.querySelector('.selected')
  if (!container || !selected) return
  const containerRect = container.getBoundingClientRect()
  const selectedRect = selected.getBoundingClientRect()
  const top = container.scrollTop + selectedRect.top - containerRect.top
    - (container.clientHeight - selectedRect.height) / 2
  container.scrollTo({
    top: Math.max(0, Math.min(top, container.scrollHeight - container.clientHeight)),
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth'
  })
}, { flush: 'post' })

function selectDateTab() {
  rangeAwaitingOther.value = false
  rangeAnchorDate.value = ''
  rangePreviewDate.value = ''
  if (mode.value === 'range') {
    mode.value = 'point'
    pointTime.value = rangeStart.value || pointTime.value
  } else if (mode.value === 'none') {
    mode.value = 'date'
  }
  if (mode.value === 'date' && !selectedRuleKeys.value.length) {
    selectedRuleKeys.value = [`date:0:${defaultDateReminderTime.value}`]
  }
  if (mode.value === 'point') ensureOnTimeReminder()
  reminderOpen.value = false
}

function switchMode(nextMode) {
  if (nextMode === mode.value) return
  if (nextMode === 'range') {
    const startTime = mode.value === 'point' ? pointTime.value : '09:00'
    mode.value = 'range'
    rangeStart.value = startTime
    const end = withTime(parseDateKey(dateValue.value), rangeStart.value)
    end.setHours(end.getHours() + 1)
    rangeEnd.value = formatTime(end)
    rangeEndDate.value = toDateKey(end)
    selectRangeDateTarget('start')
  } else if (nextMode === 'point') {
    mode.value = 'point'
    pointTime.value = rangeStart.value || pointTime.value
  } else {
    mode.value = 'date'
    selectedRuleKeys.value = selectedRuleKeys.value.filter((key) => key.startsWith('date:'))
    if (!selectedRuleKeys.value.length) selectedRuleKeys.value = [`date:0:${defaultDateReminderTime.value}`]
  }
  if (mode.value !== 'date') ensureOnTimeReminder()
  timeOpen.value = mode.value === 'range'
  reminderOpen.value = false
}

function openReminderEditor() {
  if (mode.value === 'none') return
  reminderOpen.value = !reminderOpen.value
}

function shiftMonth(offset) {
  const next = new Date(monthCursor.value.year, monthCursor.value.month + offset, 1)
  monthCursor.value = { year: next.getFullYear(), month: next.getMonth() }
}

function save() {
  if (scheduleInvalid.value) return
  if (mode.value === 'none') return emit('clear')
  const date = parseDateKey(dateValue.value)
  let payload = {
    scheduleMode: mode.value,
    dueAt: null,
    startAt: null,
    endAt: null,
    reminders: [],
    repeatRule: repeatRule.value ? cloneJson(repeatRule.value) : null
  }
  if (mode.value === 'date') {
    payload.dueAt = date.toISOString()
  } else if (mode.value === 'range') {
    const start = withTime(date, rangeStart.value)
    const endDate = parseDateKey(rangeEndDate.value || dateValue.value)
    const end = withTime(endDate, rangeEnd.value)
    payload.startAt = start.toISOString()
    payload.endAt = end.toISOString()
    payload.dueAt = payload.startAt
  } else {
    const point = withTime(date, pointTime.value)
    payload.dueAt = point.toISOString()
  }
  payload.reminders = selectedRules()
  if (!payload.reminders.length && ['point', 'range'].includes(mode.value)) {
    const remindAt = mode.value === 'range' ? payload.startAt : payload.dueAt
    payload.reminders = [{
      remindAt,
      rule: { mode: 'relative', anchor: 'start', beforeMinutes: 0 },
      kind: 'do',
      message: '按任务时间提醒您处理该事项',
      reason: '任务到点，需要您处理',
      nextAction: '处理或确认该事项',
      status: 'scheduled'
    }]
  }
  // IPC uses the structured-clone algorithm; never pass Vue reactive proxies.
  emit('save', cloneJson(payload))
}

function clear() {
  emit('clear')
}

function initialMode(task) {
  if (task.scheduleMode === 'date') return 'date'
  if (task.scheduleMode === 'range' || task.startAt || task.endAt) return 'range'
  if (task.scheduleMode === 'point' || task.dueAt) return 'point'
  return 'none'
}

function initialDate(task) {
  const value = task.startAt || task.dueAt
  return value ? toDateKey(new Date(value)) : toDateKey(new Date())
}

function initialPointTime(task) {
  const value = task.startAt || task.dueAt
  return value ? formatTime(new Date(value)) : '09:00'
}

function initialRangeTime(task, side) {
  const value = side === 'start' ? (task.startAt || task.dueAt) : task.endAt
  return value ? formatTime(new Date(value)) : side === 'start' ? '09:00' : '10:00'
}

function initialRangeDate(task) {
  return task.endAt ? toDateKey(new Date(task.endAt)) : initialDate(task)
}

function initializeReminders() {
  const scheduled = (props.task.reminders || []).filter((item) => item.status === 'scheduled')
  continuousReminder.value = scheduled.some((item) => Boolean(item.rule?.continuous))
  if (!scheduled.length && mode.value !== 'date' && mode.value !== 'none') {
    selectedRuleKeys.value = ['point:0']
    return
  }
  selectedRuleKeys.value = scheduled.map((item) => reminderKey(item)).filter(Boolean)
  if (mode.value === 'date' && !selectedRuleKeys.value.length) selectedRuleKeys.value = [`date:0:${defaultDateReminderTime.value}`]
}

const editorStyle = computed(() => {
  if (props.placement !== 'context' || !props.anchor) return {}
  const width = 540
  const height = Math.min(760, window.innerHeight - 24)
  let left = Number(props.anchor.right ?? props.anchor.x ?? 0) + 8
  let top = Number(props.anchor.top ?? props.anchor.y ?? 0)
  if (left + width > window.innerWidth - 8) left = Number(props.anchor.left ?? 0) - width - 8
  if (top + height > window.innerHeight - 8) top = window.innerHeight - height - 8
  return {
    left: `${Math.max(8, left)}px`,
    top: `${Math.max(8, top)}px`,
    width: `min(${width}px, calc(100vw - 16px))`,
    maxHeight: `${height}px`
  }
})

function monthFromDate(value) {
  const date = parseDateKey(value)
  return { year: date.getFullYear(), month: date.getMonth() }
}

function parseDateKey(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(value))) return new Date(NaN)
  const [year, month, day] = String(value).split('-').map(Number)
  const date = new Date(year, month - 1, day)
  return toDateKey(date) === value ? date : new Date(NaN)
}

function toDateKey(value) {
  const date = value instanceof Date ? value : new Date(value)
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`
}

function withTime(date, value) {
  const [hour, minute] = normalizeTime(value).split(':').map(Number)
  const result = new Date(date)
  result.setHours(hour, minute, 0, 0)
  return result
}

function normalizeTime(value) {
  const match = String(value || '').match(/^(\d{1,2}):(\d{2})$/)
  if (!match) return '09:00'
  return `${String(Math.min(23, Number(match[1]))).padStart(2, '0')}:${String(Math.min(59, Number(match[2]))).padStart(2, '0')}`
}

function formatTime(value) {
  return `${String(value.getHours()).padStart(2, '0')}:${String(value.getMinutes()).padStart(2, '0')}`
}

function formatDateLabel(value) {
  const date = parseDateKey(value)
  if (Number.isNaN(date.getTime())) return '待选日期'
  const exact = `${date.getMonth() + 1}月${date.getDate()}日`
  const today = new Date()
  const start = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const target = new Date(date.getFullYear(), date.getMonth(), date.getDate())
  const dayDelta = Math.round((target.getTime() - start.getTime()) / 86400000)
  const relative = {
    '-2': '前天',
    '-1': '昨天',
    '0': '今天',
    '1': '明天',
    '2': '后天'
  }[String(dayDelta)]
  return relative ? `${exact}，${relative}` : exact
}

function parseDateReminderKey(value) {
  const match = String(value || '').match(/^date:(\d+):(\d{1,2}):(\d{2})$/)
  if (!match) return null
  return {
    beforeDays: Number(match[1]) || 0,
    timeOfDay: normalizeTime(`${match[2]}:${match[3]}`)
  }
}

function cloneJson(value) {
  return JSON.parse(JSON.stringify(value))
}

onMounted(async () => {
  try {
    const config = await window.bosstodo.config.get()
    const value = normalizeTime(config.schedule?.defaultDateReminderTime || '09:00')
    defaultDateReminderTime.value = value
    customDateTime.value = value
  } catch {
    // 配置不可用时保留稳定的 09:00 默认值。
  }
  initializeReminders()
  if (props.initialEndpoint === 'start' && mode.value !== 'range') switchMode('range')
  if (props.initialEndpoint === 'end' && mode.value === 'range') monthCursor.value = monthFromDate(rangeEndDate.value)
})
</script>

<template>
  <Teleport to="body">
    <div class="schedule-layer" :class="{ context: placement === 'context' }" @mousedown.self="emit('close')">
      <section
        class="schedule-editor"
        :class="{ context: placement === 'context' }"
        :style="editorStyle"
        role="dialog"
        aria-label="设置日期与提醒"
        @mousedown.stop
      >
        <header class="schedule-header">
          <div><strong>设置日期与提醒</strong><span>{{ scheduleLabel }}</span></div>
          <button class="editor-close" type="button" title="关闭" @click="emit('close')"><X :size="17" /></button>
        </header>

        <div class="schedule-mode" role="tablist">
          <button type="button" :class="{ active: mode !== 'range' }" @click="selectDateTab">日期</button>
          <button type="button" :class="{ active: mode === 'range' }" @click="switchMode('range')">时间段</button>
        </div>

        <div class="schedule-quick">
          <button type="button" title="今天" @click="chooseQuick('today')"><Sun :size="20" /><span>今天</span></button>
          <button type="button" title="明天" @click="chooseQuick('tomorrow')"><Sunrise :size="20" /><span>明天</span></button>
          <button type="button" title="下周" @click="chooseQuick('next-week')"><CalendarPlus :size="20" /><span>+7</span></button>
          <button type="button" title="今晚" @click="chooseQuick('tonight')"><Moon :size="20" /><span>今晚</span></button>
        </div>

        <div class="schedule-content">
          <div class="schedule-calendar">
            <div class="month-heading">
              <strong>{{ monthCursor.year }}年{{ monthCursor.month + 1 }}月</strong>
              <div><button type="button" title="上个月" @click="shiftMonth(-1)"><ChevronLeft :size="16" /></button><button type="button" title="下个月" @click="shiftMonth(1)"><ChevronRight :size="16" /></button></div>
            </div>
            <div class="weekdays"><span v-for="day in weekdays" :key="day">{{ day }}</span></div>
            <div class="calendar-grid">
              <button
                v-for="cell in calendarCells"
                :key="cell.key"
                type="button"
                :data-date="cell.key"
                :disabled="mode === 'range' && rangeAwaitingOther && ((rangeDateTarget === 'end' && cell.key < rangeAnchorDate) || (rangeDateTarget === 'start' && cell.key > rangeAnchorDate))"
                :class="{
                  muted: !cell.currentMonth,
                  today: cell.key === toDateKey(new Date()),
                  selected: cell.key === (mode === 'range' ? (rangeAwaitingOther ? rangeAnchorDate : rangeDateTarget === 'end' ? rangeEndDate : dateValue) : dateValue),
                  'range-day': isRangeDay(cell.key),
                  'range-boundary': Boolean(rangeBoundaryLabel(cell.key))
                }"
                @click="chooseDate(cell.date)"
                @mouseenter="previewRangeDate(cell.key)"
                @mouseleave="clearRangePreview"
              >
                <span>{{ cell.date.getDate() }}</span>
                <small>{{ rangeBoundaryLabel(cell.key) || cell.festival || cell.lunar }}</small>
              </button>
            </div>
          </div>

          <div class="schedule-settings">
            <div v-if="mode === 'range'" class="range-controls">
              <div class="range-endpoint" :class="{ active: rangeDateTarget === 'start' }">
                <button type="button" class="range-endpoint-target" data-testid="schedule-range-start" :aria-pressed="rangeDateTarget === 'start'" @click="selectRangeDateTarget('start')">
                  <CalendarDays :size="14" /><b>开始</b>
                </button>
                <div class="range-datetime">
                  <label><span>开始日期</span><input type="date" aria-label="开始日期" :value="dateValue" :max="rangeEndDate" @focus="selectRangeDateTarget('start')" @input="setRangeStartDate($event.target.value)"></label>
                  <label><span>开始时间</span><select v-model="rangeStart" aria-label="开始时间"><option v-for="option in rangeTimeOptions" :key="`start-${option}`" :value="option">{{ option }}</option></select></label>
                </div>
              </div>
              <div class="range-endpoint" :class="{ active: rangeDateTarget === 'end' }">
                <button type="button" class="range-endpoint-target" data-testid="schedule-range-end" :aria-pressed="rangeDateTarget === 'end'" @click="selectRangeDateTarget('end')">
                  <CalendarDays :size="14" /><b>结束</b>
                </button>
                <div class="range-datetime">
                  <label><span>结束日期</span><input type="date" aria-label="结束日期" :value="rangeEndDate" :min="dateValue" @focus="selectRangeDateTarget('end')" @input="setRangeEndDate($event.target.value)"></label>
                  <label><span>结束时间</span><select v-model="rangeEnd" aria-label="结束时间"><option v-for="option in rangeTimeOptions" :key="`end-${option}`" :value="option">{{ option }}</option></select></label>
                </div>
              </div>
              <p v-if="rangeError" class="range-error" role="alert">{{ rangeError }}</p>
            </div>
            <template v-else>
              <button class="schedule-setting-row" type="button" @click="openTimeEditor">
                <Clock3 :size="17" /><span><b>时间</b><small>{{ mode === 'date' ? '未设置具体时间' : pointTime }}</small></span><ChevronRight :size="15" :class="{ rotated: timeOpen }" />
              </button>
              <div v-if="timeOpen" class="setting-popover time-popover">
                <div ref="timeOptionsElement" class="time-options">
                  <button v-for="option in timeOptions" :key="option" type="button" :class="{ selected: option === pointTime }" @click="pointTime = option; mode = 'point'; ensureOnTimeReminder(); reminderOpen = true">{{ option }}</button>
                </div>
              </div>
            </template>

            <button class="schedule-setting-row" type="button" :disabled="mode === 'none'" @click="openReminderEditor">
              <Bell :size="17" /><span><b>提醒</b><small>{{ selectedReminderLabels.length ? selectedReminderLabels.join('、') : '未设置' }}</small></span><ChevronRight :size="15" :class="{ rotated: reminderOpen }" />
            </button>
            <div v-if="reminderOpen" class="setting-popover reminder-popover">
              <p class="popover-note">{{ mode === 'none' ? '先选择任务日期，再设置提醒' : mode === 'date' ? `按任务日期倒推，默认在 ${defaultDateReminderTime} 提醒` : '按任务开始时间倒推，时间会随任务一起调整' }}</p>
              <button v-for="option in reminderOptions" :key="option.key" type="button" class="reminder-option" :class="{ selected: hasReminder(option.key) }" @click="toggleReminder(option)">
                <span class="option-check"><Check v-if="hasReminder(option.key)" :size="13" :stroke-width="3" /></span><span>{{ option.label }}</span>
              </button>
              <div v-if="selectedCustomReminderOptions.length" class="selected-custom-reminders">
                <span class="selected-custom-title">已设置的其他提醒</span>
                <button v-for="option in selectedCustomReminderOptions" :key="option.key" type="button" class="reminder-option selected" @click="toggleReminder(option)">
                  <span class="option-check"><Check :size="13" :stroke-width="3" /></span><span>{{ option.label }}</span>
                </button>
              </div>
              <button type="button" class="custom-reminder-trigger" @click="customOpen = !customOpen">自定义</button>
              <div v-if="customOpen" class="custom-reminder">
                <template v-if="mode === 'date'">
                  <label>提前 <input v-model.number="customDateDays" type="number" min="0" max="365"> 天</label>
                  <label>提醒时间 <select v-model="customDateTime"><option v-for="option in timeOptions" :key="`custom-${option}`" :value="option">{{ option }}</option></select></label>
                  <button type="button" @click="addCustomDateReminder">加入提醒</button>
                </template>
                <template v-else>
                  <label>提前 <input v-model.number="customValue" type="number" min="0" max="10080"> 分钟</label>
                  <button type="button" @click="addCustomReminder">加入提醒</button>
                </template>
              </div>
              <label class="continuous-toggle"><span>持续提醒</span><input v-model="continuousReminder" type="checkbox"><i /></label>
            </div>

            <button class="schedule-setting-row" type="button" @click="repeatOpen = !repeatOpen">
              <Repeat2 :size="17" /><span><b>重复</b><small>{{ repeatLabel }}</small></span><ChevronRight :size="15" :class="{ rotated: repeatOpen }" />
            </button>
            <div v-if="repeatOpen" class="setting-popover repeat-popover">
              <button type="button" :class="{ selected: !repeatRule }" @click="repeatRule = null">不重复</button>
              <button v-for="option in repeatOptions" :key="option.id" type="button" :class="{ selected: repeatRule?.type === option.id }" @click="selectRepeatType(option.id)">{{ option.label }}</button>
              <div v-if="repeatRule?.type === 'weekly'" class="repeat-weekdays">
                <span>重复日</span>
                <div>
                  <button
                    v-for="weekday in weekdayOptions"
                    :key="weekday.value"
                    type="button"
                    :class="{ selected: repeatWeekdays.includes(weekday.value) }"
                    @click="toggleRepeatWeekday(weekday.value)"
                  >{{ weekday.label }}</button>
                </div>
              </div>
              <div v-if="repeatRule?.type === 'custom'" class="repeat-custom">
                <span>重复周期</span>
                <label>
                  每
                  <input v-model.number="repeatRule.interval" type="number" min="1" max="365" aria-label="重复间隔">
                  <select v-model="repeatRule.unit" aria-label="重复单位">
                    <option v-for="unit in customRepeatUnits" :key="unit.value" :value="unit.value">{{ unit.label }}</option>
                  </select>
                </label>
              </div>
            </div>
          </div>
        </div>

        <footer class="schedule-footer">
          <button class="quiet-button" type="button" @click="clear">清除</button>
          <button class="secondary-button" type="button" @click="emit('close')">取消</button>
          <button class="primary-button" type="button" :disabled="scheduleInvalid" @click="save">确定</button>
        </footer>
      </section>
    </div>
  </Teleport>
</template>

<style>
.schedule-layer { position: fixed; inset: 0; z-index: 520; display: grid; place-items: center; padding: 18px; background: rgba(23, 29, 38, .22); }
.schedule-layer.context { display: block; padding: 0; background: transparent; }
.schedule-editor { width: min(560px, calc(100vw - 36px)); max-height: min(720px, calc(100vh - 36px)); overflow: hidden; border: 1px solid #d7dde6; border-radius: 8px; background: #fff; color: #27313f; box-shadow: 0 22px 60px rgba(27, 39, 58, .25); display: flex; flex-direction: column; }
.schedule-editor.context { position: fixed; width: min(540px, calc(100vw - 16px)); max-height: calc(100vh - 24px); box-shadow: 0 18px 48px rgba(27, 39, 58, .28); }
.schedule-header { min-height: 56px; padding: 0 16px 0 19px; border-bottom: 1px solid #edf0f3; display: flex; align-items: center; justify-content: space-between; }
.schedule-header div { display: grid; gap: 3px; min-width: 0; }
.schedule-header strong { font-size: 15px; }
.schedule-header span { color: #8a929d; font-size: 11px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.editor-close { width: 30px; height: 30px; border: 0; border-radius: 5px; background: transparent; color: #808995; display: grid; place-items: center; }
.editor-close:hover { background: #f1f3f6; color: #2f66d6; }
.schedule-mode { display: grid; grid-template-columns: 1fr 1fr; margin: 14px 18px 8px; padding: 3px; border-radius: 6px; background: #f0f2f5; }
.schedule-mode button { height: 30px; border: 0; border-radius: 5px; color: #747e8c; background: transparent; font-size: 12px; }
.schedule-mode button.active { color: #245fce; background: #fff; box-shadow: 0 1px 4px rgba(30, 45, 70, .12); }
.schedule-quick { display: grid; grid-template-columns: repeat(4, 1fr); gap: 7px; padding: 7px 18px 13px; }
.schedule-quick button { min-height: 50px; border: 1px solid #e5e9ee; border-radius: 6px; background: #fbfcfd; color: #586474; display: grid; place-items: center; gap: 2px; font-size: 10px; }
.schedule-quick button:hover { border-color: #a9bde8; color: #245fce; background: #f3f7ff; }
.schedule-quick svg { color: #5476b6; }
.schedule-content { min-height: 0; overflow-y: auto; display: grid; grid-template-columns: minmax(250px, 1.08fr) minmax(190px, .92fr); border-top: 1px solid #edf0f3; }
.schedule-calendar { min-width: 0; padding: 13px 15px 14px 18px; border-right: 1px solid #edf0f3; }
.month-heading { display: flex; align-items: center; justify-content: space-between; margin-bottom: 14px; }
.month-heading strong { font-size: 15px; }
.month-heading div { display: flex; gap: 4px; }
.month-heading button { width: 28px; height: 28px; border: 0; border-radius: 4px; background: transparent; color: #697586; display: grid; place-items: center; }
.month-heading button:hover { background: #f0f4fb; color: #245fce; }
.weekdays, .calendar-grid { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; text-align: center; }
.weekdays { margin-bottom: 6px; color: #8d96a2; font-size: 10px; }
.calendar-grid button { height: 38px; border: 0; border-radius: 5px; background: transparent; color: #303a47; display: grid; place-items: center; align-content: center; gap: 1px; font-size: 12px; }
.calendar-grid button:hover { background: #edf3ff; color: #245fce; }
.calendar-grid button.muted { color: #b2b8c0; }
.calendar-grid button.today { color: #245fce; font-weight: 700; }
.calendar-grid button.selected { color: #fff; background: #376fe8; font-weight: 700; }
.calendar-grid button small { max-width: 100%; overflow: hidden; color: #9aa3af; font-size: 8px; font-weight: 400; line-height: 1; text-overflow: clip; white-space: nowrap; }
.calendar-grid button.selected small, .calendar-grid button.today small { color: inherit; opacity: .78; }
.schedule-settings { min-width: 0; padding: 7px 13px; background: #fff; }
.schedule-setting-row { width: 100%; min-height: 52px; padding: 0 4px; border: 0; border-bottom: 1px solid #edf0f3; background: transparent; color: #4b5664; display: grid; grid-template-columns: 22px minmax(0, 1fr) 16px; align-items: center; gap: 8px; text-align: left; }
.schedule-setting-row:hover { color: #245fce; }
.schedule-setting-row > span { min-width: 0; display: grid; gap: 3px; }
.schedule-setting-row b { font-size: 12px; font-weight: 600; }
.schedule-setting-row small { overflow: hidden; color: #929aa5; font-size: 10px; text-overflow: ellipsis; white-space: nowrap; }
.schedule-setting-row > svg:last-child { color: #a0a8b3; transition: transform 140ms ease; }
.schedule-setting-row > svg.rotated { transform: rotate(90deg); }
.setting-popover { padding: 9px 4px 10px; border-bottom: 1px solid #edf0f3; }
.time-options { max-height: 190px; overflow-y: auto; display: grid; grid-template-columns: repeat(3, 1fr); gap: 4px; }
.time-options button, .schedule-editor .range-controls select, .schedule-editor .range-controls input[type='date'] { height: 28px; border: 1px solid #e3e7ed; border-radius: 4px; background: #fff; color: #5e6977; font-size: 11px; }
.time-options button:hover, .time-options button.selected { border-color: #89a8e4; color: #245fce; background: #edf3ff; }
.schedule-editor .range-controls { display: grid; gap: 12px; padding: 8px 0 13px; border-bottom: 1px solid #edf0f3; }
.schedule-editor .range-endpoint { min-width: 0; }
.schedule-editor .range-endpoint-target { display: inline-flex; align-items: center; gap: 5px; min-height: 28px; padding: 0 7px; margin: 0 0 6px; border: 1px solid transparent; border-radius: 4px; background: transparent; color: #697586; font-size: 12px; }
.schedule-editor .range-endpoint-target:hover { background: #f3f6fb; }
.schedule-editor .range-endpoint.active .range-endpoint-target { border-color: #b5caef; background: #edf3ff; color: #245fce; }
.schedule-editor .range-datetime { display: grid; grid-template-columns: minmax(0, 1fr) 68px; gap: 6px; }
.schedule-editor .range-controls label { min-width: 0; display: grid; gap: 5px; color: #7d8794; font-size: 10px; }
.schedule-editor .range-controls select, .schedule-editor .range-controls input[type='date'] { box-sizing: border-box; width: 100%; min-width: 0; height: 31px; padding: 0 4px; }
.schedule-editor .range-controls :is(input, select):focus-visible { outline: 2px solid #a9c3f2; outline-offset: 1px; }
.schedule-editor .range-error { margin: 0; color: #b14a43; font-size: 11px; line-height: 1.5; }
.schedule-calendar .calendar-grid button.range-day { background: #edf3ff; color: #245fce; }
.schedule-calendar .calendar-grid button.range-boundary { box-shadow: inset 0 0 0 1px #a9c3f2; font-weight: 700; }
.schedule-calendar .calendar-grid button.range-boundary small { color: inherit; }
.schedule-calendar .calendar-grid button.selected { background: #376fe8; color: #fff; }
.schedule-calendar .calendar-grid button:disabled { background: transparent; color: #c4c9d0; cursor: not-allowed; }
.schedule-calendar .calendar-grid button:disabled small { color: inherit; }
.popover-note { margin: 0 0 7px; color: #929aa5; font-size: 10px; line-height: 1.4; }
.reminder-option { width: 100%; min-height: 31px; padding: 0 4px; border: 0; border-radius: 4px; background: transparent; color: #596575; display: grid; grid-template-columns: 18px 1fr; align-items: center; gap: 7px; text-align: left; font-size: 11px; }
.reminder-option:hover, .reminder-option.selected { background: #f0f5ff; color: #245fce; }
.option-check { width: 16px; height: 16px; border: 1px solid #b0b8c4; border-radius: 4px; display: grid; place-items: center; color: #fff; }
.reminder-option.selected .option-check { border-color: #376fe8; background: #376fe8; }
.selected-custom-reminders { margin-top: 7px; padding-top: 7px; border-top: 1px solid #edf0f4; }
.selected-custom-title { display: block; margin: 0 4px 3px; color: #929aa5; font-size: 10px; }
.custom-reminder-trigger { width: 100%; min-height: 29px; border: 0; border-radius: 4px; background: transparent; color: #376fe8; text-align: left; font-size: 11px; }
.custom-reminder-trigger:hover { background: #f0f5ff; }
.custom-reminder { display: grid; gap: 7px; padding: 7px; border: 1px solid #e1e6ee; border-radius: 5px; background: #fff; }
.custom-reminder label { display: flex; align-items: center; gap: 5px; color: #697586; font-size: 10px; }
.custom-reminder input, .custom-reminder select { min-width: 0; height: 27px; border: 1px solid #dfe4eb; border-radius: 4px; padding: 0 5px; color: #394453; font-size: 11px; }
.custom-reminder button { height: 28px; border: 0; border-radius: 4px; background: #376fe8; color: #fff; font-size: 11px; }
.continuous-toggle { min-height: 33px; margin-top: 6px; border-top: 1px solid #edf0f3; display: flex; align-items: center; justify-content: space-between; color: #697586; font-size: 11px; }
.continuous-toggle input { position: absolute; opacity: 0; pointer-events: none; }
.continuous-toggle i { position: relative; width: 31px; height: 18px; border-radius: 10px; background: #c9ced6; }
.continuous-toggle i::after { content: ''; position: absolute; top: 2px; left: 2px; width: 14px; height: 14px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgba(20, 30, 45, .18); transition: transform 140ms ease; }
.continuous-toggle input:checked + i { background: #376fe8; }
.continuous-toggle input:checked + i::after { transform: translateX(13px); }
.repeat-popover { display: grid; gap: 3px; }
.repeat-popover button { min-height: 30px; padding: 0 7px; border: 0; border-radius: 4px; background: transparent; color: #596575; text-align: left; font-size: 11px; }
.repeat-popover button:hover, .repeat-popover button.selected { background: #f0f5ff; color: #245fce; }
.repeat-weekdays { margin-top: 4px; padding: 8px 7px 4px; border-top: 1px solid #edf0f3; color: #929aa5; font-size: 10px; }
.repeat-weekdays > div { display: grid; grid-template-columns: repeat(7, 1fr); gap: 4px; margin-top: 6px; }
.repeat-weekdays > div button { min-height: 26px; padding: 0; border: 1px solid #dfe4eb; border-radius: 50%; background: #fff; color: #697586; text-align: center; font-size: 10px; }
.repeat-weekdays > div button:hover, .repeat-weekdays > div button.selected { border-color: #376fe8; background: #376fe8; color: #fff; }
.repeat-custom { margin-top: 4px; padding: 8px 7px 4px; border-top: 1px solid #edf0f3; color: #929aa5; font-size: 10px; }
.repeat-custom label { display: flex; align-items: center; gap: 6px; margin-top: 6px; color: #697586; }
.repeat-custom input, .repeat-custom select { height: 27px; border: 1px solid #dfe4eb; border-radius: 4px; background: #fff; color: #394453; font-size: 11px; }
.repeat-custom input { width: 58px; padding: 0 6px; }
.repeat-custom select { min-width: 64px; padding: 0 5px; }
.schedule-footer { min-height: 56px; padding: 9px 15px 9px 18px; border-top: 1px solid #edf0f3; background: #fff; display: flex; align-items: center; justify-content: flex-end; gap: 8px; }
.schedule-footer button { min-width: 68px; height: 32px; border-radius: 5px; font-size: 12px; }
.quiet-button { margin-right: auto; border: 0; background: transparent; color: #b14a43; }
.quiet-button:hover { background: #fff1f0; }
.secondary-button { border: 1px solid #d9dfe8; background: #fff; color: #687383; }
.primary-button { border: 0; background: #376fe8; color: #fff; }
.primary-button:hover { background: #2e62d2; }
.schedule-editor .primary-button:disabled { background: #c6ceda; cursor: not-allowed; }
@media (max-width: 640px) {
  .schedule-content { grid-template-columns: 1fr; }
  .schedule-calendar { border-right: 0; border-bottom: 1px solid #edf0f3; }
}
</style>
