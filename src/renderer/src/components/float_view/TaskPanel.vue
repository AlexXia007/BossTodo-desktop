<template>
  <div class="quick-panel" :class="{ 'task-reminder': reminder && !pomodoroAlert }">
    <header ref="panelHeader" class="panel-drag">
      <div><Bell v-if="reminder && !pomodoroAlert" class="reminder-icon" :size="16" /><span v-else class="mark">{{ pomodoroAlert ? '钟' : '秘' }}</span><strong>{{ pomodoroAlert ? '专注提醒' : (copy?.label || '提醒中心') }}</strong>
        <time v-if="reminder && !pomodoroAlert" :datetime="reminder.remindAt">{{ reminderTiming(reminder) }}</time>
      </div>
      <div class="header-actions">
        <span v-if="reminder && remainingCount" class="queue-count">另 {{ remainingCount }} 条</span>
        <button type="button" title="固定窗口" aria-label="固定窗口" :aria-pressed="pinned" :class="{ active: pinned }" @click="togglePin"><Pin :size="15" /></button>
        <button type="button" title="关闭" aria-label="关闭" @click="hidePanel"><X :size="17" /></button>
      </div>
    </header>

    <main v-if="pomodoroAlert" class="reminder-body pomodoro-alert-body">
      <div class="pomodoro-alert-icon"><TimerReset :size="24" /></div>
      <span class="alert-kicker">{{ pomodoroAlert.type === 'breakStarted' ? '专注阶段完成' : '休息阶段结束' }}</span>
      <h1>{{ pomodoroAlert.title }}</h1>
      <p>{{ pomodoroAlert.message }}</p>
      <div class="pomodoro-alert-actions">
        <button v-if="pomodoroAlert.type === 'breakStarted'" class="primary-action" type="button" @click="startBreak">{{ pomodoroAlert.kind === 'longBreak' ? '开始长休息' : '开始短休息' }}</button>
        <button v-else class="primary-action" type="button" @click="startFocus">开始下一个番茄</button>
        <button class="secondary-action" type="button" @click="dismissPomodoroAlert">稍后处理</button>
      </div>
    </main>
    <main v-else-if="reminder" ref="reminderBody" class="reminder-body">
      <div ref="reminderContent" class="reminder-content">
        <div class="task-heading">
          <h1 class="reminder-title">{{ reminder.title }}</h1>
        </div>
        <div v-if="!receipt && reminder.taskId && reminderContext" class="task-context">
          <div class="task-context-metadata" role="group" aria-label="事项信息">
            <div class="task-context-item" :title="`负责人：${reminderContext.ownerName}`">
              <UserRound :size="14" aria-hidden="true" />
              <span class="task-context-label">负责人</span>
              <span class="task-context-value">{{ reminderContext.ownerName }}</span>
            </div>
            <div class="task-context-item" :title="`协作人：${reminderContext.collaboratorTitle}`">
              <UsersRound :size="14" aria-hidden="true" />
              <span class="task-context-label">协作人</span>
              <span class="task-context-value">{{ reminderContext.collaboratorLabel }}</span>
            </div>
            <div class="task-context-item" :title="`分组：${reminderContext.groupName}`">
              <Folder :size="14" aria-hidden="true" />
              <span class="task-context-label">分组</span>
              <span class="task-context-value">{{ reminderContext.groupName }}</span>
            </div>
          </div>
          <button v-if="reminder.taskId" class="matter-context" type="button" @click="openTask(reminder.taskId)">查看事项<ExternalLink :size="13" /></button>
        </div>
        <ReminderReceipt v-if="receipt" :receipt="receipt" />
        <ReminderFollowupForm
          v-else-if="step"
          :step="step"
          :action="action"
          :draft="draft"
          :reminder="reminder"
          :busy="busy"
          :error="error"
          @update:draft="updateDraft"
          @submit="submit"
          @cancel="cancel"
        />
        <SecretaryReminderCard v-else :reminder="reminder" :copy="copy" :disabled="busy" @action="choose">
          <section v-if="reminder.isLocked" class="prerequisite-notice">
            <div class="notice-heading"><LockKeyhole :size="15" /><strong>先完成前面的事</strong></div>
            <div class="blocking-actions">
              <button v-for="blocking in reminder.blockingTasks" :key="blocking.id" type="button" @click="openTask(blocking.id)">
                <span>{{ blocking.title }}</span><ExternalLink :size="13" />
              </button>
              <button v-if="!reminder.blockingTasks?.length" type="button" @click="openTask(reminder.taskId)">
                <span>查看前置事项</span><ExternalLink :size="13" />
              </button>
            </div>
          </section>
          <p v-if="error" class="action-error" role="alert">{{ error }}</p>
        </SecretaryReminderCard>
      </div>
    </main>

    <main v-else class="workbench-body">
      <div class="workbench-head"><div><h1>现在要做</h1><p>{{ quickActions.length }} 件需要您出手 · 新事项请在 Codex 中交代</p></div><button @click="openWorkbench">查看今日行动</button></div>
      <div class="quick-list">
        <button v-for="task in quickActions.slice(0, 8)" :key="task.id" class="quick-row" @click="openTask(task.id)">
          <span class="status-dot" :data-status="task.status" />
          <div><strong>{{ task.title }}</strong><small>{{ quickActionLabel(task) }} · {{ task.needsCodexAttention ? '待重新安排' : (task.nextAction || task.expectedResult || task.rootTitle) }}</small></div>
          <span class="quick-time">{{ formatTime(task.nextReminderAt || task.dueAt) }}</span>
          <ChevronRight :size="15" class="quick-chevron" />
        </button>
        <div v-if="!quickActions.length" class="empty"><CheckCircle2 :size="28" /><strong>现在没有要您出手的事</strong><span>新事项请在 Codex 对话中交代，这里负责提醒和处理。</span></div>
      </div>
    </main>
  </div>
</template>

<script setup>
import { computed, nextTick, onBeforeUnmount, onMounted, ref, shallowRef, watch } from 'vue'
import { Bell, CheckCircle2, ChevronRight, ExternalLink, Folder, LockKeyhole, Pin, TimerReset, UserRound, UsersRound, X } from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import { ownerDisplayName } from '@/composables/userAddress'
import { groupWorkbench, workbenchTypeMeta } from '@/utils/workbench-presenter'
import { detailDraftForTask } from '@/utils/detail-content'
import { reminderCopy, reminderTaskContext, reminderTiming } from './reminder-presenter'
import { useSecretaryReminderFlow } from '@/composables/useSecretaryReminderFlow'
import ReminderFollowupForm from './ReminderFollowupForm.vue'
import ReminderReceipt from './ReminderReceipt.vue'
import SecretaryReminderCard from './SecretaryReminderCard.vue'

const api = window.bosstodo
const store = useBossStore()
const reminderQueue = ref([])
const pomodoroAlert = ref(null)
const reminder = computed(() => reminderQueue.value[0] || null)
const copy = computed(() => reminder.value && reminderCopy(reminder.value))
const reminderContext = computed(() => reminder.value?.taskId
  ? reminderTaskContext(reminder.value, store.contacts, store.lists, ownerDisplayName(reminder.value))
  : null)
const remainingCount = computed(() => Math.max(0, reminderQueue.value.length - 1))
const pinned = shallowRef(false)
const quickActions = computed(() => groupWorkbench(store.workbench).now)
const reminderBody = ref(null)
const reminderContent = ref(null)
const panelHeader = ref(null)
const pendingReminderIds = new Set()
const deliveryAllowed = shallowRef(false)
const subscriptions = []

const {
  step, action, draft, busy, error, receipt,
  choose, updateDraft, submit, cancel, flush
} = useSecretaryReminderFlow({
  api,
  reminder,
  onAdvance: advanceReminder,
  onOpenTask: openTask
})

watch(reminderContent, (content, previous, onCleanup) => {
  if (!api.windows.fitReminder) return
  if (!content) {
    if (previous) void api.windows.fitReminder(null)
    return
  }
  const observer = new ResizeObserver(() => {
    const height = content.offsetHeight + panelHeader.value.offsetHeight
    void api.windows.fitReminder(height)
  })
  observer.observe(content)
  observer.observe(panelHeader.value)
  onCleanup(() => observer.disconnect())
}, { flush: 'post' })

watch([step, receipt, () => reminder.value?.id], async () => {
  await nextTick()
  window.scrollTo(0, 0)
  if (reminderBody.value) reminderBody.value.scrollTop = 0
})

onMounted(async () => {
  document.body.style.pointerEvents = 'auto'
  subscriptions.push(api.events.onReminderPolicy((state) => {
    deliveryAllowed.value = state.allowed
    if (!state.allowed) reminderQueue.value = []
  }))
  deliveryAllowed.value = (await api.reminders.deliveryState()).allowed
  subscriptions.push(api.events.onTaskPanelOptions((options) => {
    if (options?.mode === 'reminder') void enqueueReminder(options.reminder)
    if (options?.mode === 'pomodoro-alert') pomodoroAlert.value = options.pomodoroAlert || null
    else collectFiredReminders()
  }))
  const initialOptions = await api.windows.getTaskPanelOptions()
  if (initialOptions?.mode === 'reminder') await enqueueReminder(initialOptions.reminder)
  if (initialOptions?.mode === 'pomodoro-alert') pomodoroAlert.value = initialOptions.pomodoroAlert || null
  await store.load({ keepSelection: false })
  store.listen()
  collectFiredReminders()
})

onBeforeUnmount(() => {
  subscriptions.forEach((unsubscribe) => unsubscribe?.())
  store.stopListening()
})

watch(() => store.tasks, () => {
  if (busy.value || receipt.value) return
  const hadReminder = reminderQueue.value.length > 0
  reminderQueue.value = reminderQueue.value.flatMap((item) => {
    if (!item.taskId) return deliveryAllowed.value && item.id ? [item] : []
    const task = store.tasks.find((value) => value.id === item.taskId)
    const current = task?.reminders?.find((value) => value.id === item.id)
    return deliveryAllowed.value && task && !task.isDeleted && !task.isAbandoned && current
      && ['fired', 'scheduled'].includes(current.status) && current.remindAt === item.remindAt ? [reminderFromTask(task, current)] : []
  })
  if (hadReminder && !reminderQueue.value.length && !pomodoroAlert.value) void api.windows.hideTaskPanel()
})

function reminderFromTask(task, item) {
  return {
    ...item,
    taskId: task.id,
    title: task.title,
    taskStatus: task.status,
    ownerType: task.ownerType,
    ownerContactId: task.ownerContactId,
    ownerName: task.ownerName,
    participants: task.participants || [],
    listId: task.listId,
    expectedResult: task.expectedResult,
    ...detailDraftForTask(task),
    isLocked: Boolean(task.isLocked),
    blockingTasks: task.blockingTasks || [],
    lockInherited: Boolean(task.lockInherited),
    lockSourceTitle: task.lockSourceTitle || ''
  }
}

async function enqueueReminder(item) {
  if (!deliveryAllowed.value || !item?.id || pendingReminderIds.has(item.id) || reminderQueue.value.some((existing) => existing.id === item.id)) return
  pendingReminderIds.add(item.id)
  let enriched = item
  try {
    const hasTaskContext = ['ownerType', 'ownerContactId', 'ownerName', 'participants', 'listId']
      .every((key) => Object.hasOwn(item, key))
    if (item.taskId && (!Object.hasOwn(item, 'isLocked') || !Object.hasOwn(item, 'detailMode') || !hasTaskContext)) {
      const task = await api.tasks.get(item.taskId)
      const current = task?.reminders?.find((value) => value.id === item.id)
      if (!task || task.isDeleted || task.isAbandoned || !current
        || !['scheduled', 'fired'].includes(current.status) || current.remindAt !== item.remindAt) return
      enriched = reminderFromTask(task, current)
    }
  } catch {
    // The reminder remains usable even if task enrichment is temporarily unavailable.
  } finally {
    pendingReminderIds.delete(item.id)
  }
  if (!deliveryAllowed.value || reminderQueue.value.some((existing) => existing.id === item.id)) return
  reminderQueue.value = [...reminderQueue.value, enriched]
    .sort((left, right) => String(left.remindAt || '').localeCompare(String(right.remindAt || '')))
}

function collectFiredReminders() {
  if (!deliveryAllowed.value) return
  for (const task of store.tasks) {
    for (const item of task.reminders || []) {
      if (item.status === 'fired') void enqueueReminder(reminderFromTask(task, item))
    }
  }
}

async function advanceReminder(reminderId) {
  reminderQueue.value = reminderQueue.value.filter((item) => item.id !== reminderId)
  await store.load()
  collectFiredReminders()
  if (!reminderQueue.value.length) await hidePanel()
}

async function togglePin() {
  pinned.value = !pinned.value
  await api.windows.setPanelPinned(pinned.value)
}

async function hidePanel() {
  await flush()
  await api.windows.hideTaskPanel()
}

async function startBreak() {
  await api.pomodoro.action('startBreak', { kind: pomodoroAlert.value?.kind })
  pomodoroAlert.value = null
  await hidePanel()
}

async function startFocus() {
  await api.pomodoro.action('startFocus')
  pomodoroAlert.value = null
  await hidePanel()
}

async function dismissPomodoroAlert() {
  await api.pomodoro.action('dismissPrompt')
  pomodoroAlert.value = null
  await hidePanel()
}

async function openWorkbench() {
  await api.windows.showTaskManager({ section: 'workbench' })
  await api.windows.hideTaskPanel()
}

async function openTask(taskId) {
  await flush()
  await api.windows.showTaskManager({ timeFilter: 'all', taskId })
  await api.windows.hideTaskPanel()
}

function formatTime(value) {
  if (!value) return '未安排'
  return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value))
}

function quickActionLabel(task) {
  return workbenchTypeMeta(task.workbenchType).label
}
</script>

<style scoped>
.quick-panel { position: fixed; inset: 0; width: 100vw; height: 100vh; overflow: hidden; background: #f7f9fc; color: #293341; display: flex; flex-direction: column; font-family: "Microsoft YaHei", "PingFang SC", "Segoe UI", sans-serif; letter-spacing: 0; }
.panel-drag { height: 54px; flex: 0 0 54px; padding: 0 12px 0 16px; border-bottom: 1px solid #e3e8ef; background: rgba(255,255,255,.94); display: flex; align-items: center; justify-content: space-between; -webkit-app-region: drag; }
.panel-drag > div { display: flex; align-items: center; gap: 9px; }
.mark { width: 25px; height: 25px; display: grid; place-items: center; background: #eaf1ff; color: #2f66d6; border-radius: 7px; font-weight: 800; font-size: 12px; }
.panel-drag strong { font-size: 13px; }
.header-actions { -webkit-app-region: no-drag; }
.header-actions button { width: 30px; height: 30px; border: 0; border-radius: 6px; display: grid; place-items: center; color: #8793a2; background: transparent; }
.header-actions button:hover, .header-actions button.active { color: #2f66d6; background: #edf3ff; }
.queue-count { color: #8a95a4; font-size: 10px; }
.reminder-body { flex: 1; min-height: 0; overflow-y: auto; padding: 18px 22px 24px; }
.pomodoro-alert-body { display: grid; align-content: center; justify-items: center; gap: 11px; padding: 28px 24px; text-align: center; }
.pomodoro-alert-icon { width: 58px; height: 58px; display: grid; place-items: center; border-radius: 18px; color: #2f66d6; background: #eaf1ff; box-shadow: 0 8px 24px rgba(55,111,232,.14); }
.alert-kicker { color: #7890b7; font-size: 11px; font-weight: 650; letter-spacing: .02em; }
.pomodoro-alert-body h1 { margin: 0; color: #273447; font-size: 22px; line-height: 1.35; }
.pomodoro-alert-body p { max-width: 280px; margin: 0; color: #7f8b9b; font-size: 13px; line-height: 1.6; }
.pomodoro-alert-actions { width: min(300px, 100%); display: grid; gap: 8px; margin-top: 10px; }
.pomodoro-alert-actions button { min-height: 40px; border-radius: 10px; font-size: 12px; }
.primary-action { border: 0; color: #fff; background: #376fe8; box-shadow: 0 5px 14px rgba(55,111,232,.18); }
.primary-action:hover { background: #2f62d1; }
.secondary-action { border: 1px solid #dce4ee; color: #647287; background: #fff; }
.secondary-action:hover { border-color: #a9bee9; color: #2f66d6; background: #fbfdff; }
.task-reminder { background: #fff; box-shadow: inset 0 0 0 1px #e1e6ee; }
.task-reminder .panel-drag { min-height: 48px; height: auto; flex-basis: auto; padding: 8px 12px 8px 20px; border-bottom-color: #edf0f5; }
.task-reminder .panel-drag > div:first-child { min-width: 0; gap: 6px; }
.task-reminder .panel-drag strong, .header-actions { flex-shrink: 0; }
.reminder-icon { color: #4a70b1; flex-shrink: 0; }
.panel-drag time { color: #68788e; font-size: 11px; line-height: 1.4; }
.task-reminder .reminder-body { padding: 0; }
/* The popup fits its content; Windows "always show scrollbars" must not draw an empty track. Wheel scrolling still works. */
.task-reminder .reminder-body { scrollbar-width: none; }
.task-reminder .reminder-body::-webkit-scrollbar { width: 0; height: 0; }
.reminder-content { padding: 22px 22px 0; display: grid; gap: 16px; }
.reminder-content:has(.followup-form) { gap: 13px; }
.task-heading { display: flex; align-items: flex-start; justify-content: space-between; gap: 10px; }
.reminder-title { margin: 0; min-width: 0; color: #253247; font-size: 22px; line-height: 1.45; font-weight: 650; overflow-wrap: anywhere; }
.task-context { display: grid; grid-template-columns: minmax(0, 1fr) auto; align-items: center; gap: 12px; margin-top: -8px; min-width: 0; color: #65758a; font-size: 12px; }
.task-context-metadata { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); align-items: center; min-width: 0; }
.task-context-item { display: flex; align-items: center; gap: 5px; min-width: 0; padding: 0 10px; }
.task-context-item:first-child { padding-left: 0; }
.task-context-item + .task-context-item { border-left: 1px solid #e3e8ef; }
.task-context-item svg { flex: none; color: #8391a4; }
.task-context-label { flex: none; color: #8792a2; font-size: 11px; }
.task-context-value { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #43536a; font-size: 12px; font-weight: 600; }
.matter-context { flex: none; display: inline-flex; gap: 4px; align-items: center; min-height: 26px; padding: 0; border: 0; background: transparent; color: #526f98; font-size: 12px; }
.matter-context:hover { text-decoration: underline; }
.prerequisite-notice { padding: 12px; border: 1px solid #f0d6af; border-radius: 8px; background: #fff9ef; }
.notice-heading { display: flex; align-items: center; gap: 7px; color: #a96e25; }
.notice-heading strong { font-size: 12px; }
.prerequisite-notice p { margin: 7px 0 10px; color: #7d6b52; font-size: 11px; line-height: 1.55; }
.blocking-actions { display: grid; gap: 6px; }
.blocking-actions button { min-height: 34px; padding: 0 9px; border: 1px solid #ead8bb; border-radius: 6px; display: grid; grid-template-columns: minmax(0, 1fr) 14px; align-items: center; gap: 8px; color: #75592e; background: #fff; text-align: left; }
.blocking-actions button:hover { border-color: #d5b57d; background: #fffaf2; }
.blocking-actions button span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 11px; }
.action-error { margin: 12px 0 0; color: #b24d48; font-size: 11px; }
@media (max-width: 500px) { .task-context { grid-template-columns: minmax(0, 1fr); gap: 4px; } .task-context-metadata { grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 4px 0; } .task-context-item:nth-child(3) { grid-column: 1 / -1; padding-left: 0; border-left: 0; } .matter-context { justify-self: end; } }
@media (max-width: 380px) { .reminder-content { padding: 18px 16px 0; } .task-reminder .panel-drag { padding-left: 16px; } .task-reminder .panel-drag > div:first-child { flex-wrap: wrap; gap: 4px 6px; } .panel-drag time { font-size: 10px; } .reminder-title { font-size: 20px; } }
.workbench-body { flex: 1; min-height: 0; display: flex; flex-direction: column; }
.workbench-head { flex: none; padding: 16px 20px 12px; display: flex; align-items: center; justify-content: space-between; gap: 12px; }
.workbench-head h1 { margin: 0; color: #253247; font-size: 18px; font-weight: 650; line-height: 1.3; }
.workbench-head p { margin: 5px 0 0; color: #8c95a1; font-size: 11px; }
.workbench-head button { flex: none; height: 30px; padding: 0 11px; border: 1px solid #dce4ee; border-radius: 8px; color: #4a6fa8; background: #fff; font: inherit; font-size: 12px; cursor: pointer; }
.workbench-head button:hover { border-color: #a9bee9; color: #2f66d6; background: #fbfdff; }
/* Reminder centre rows share the light theme of the rest of the panel. */
.quick-list { flex: 1; min-height: 0; overflow-y: auto; padding: 0 10px 10px; display: grid; align-content: start; gap: 2px; scrollbar-width: thin; scrollbar-color: #d4dbe5 transparent; }
.quick-row { width: 100%; min-height: 56px; padding: 8px 10px; border: 1px solid transparent; border-radius: 9px; background: transparent; box-shadow: inset 0 -1px 0 #eef1f5; color: inherit; display: grid; grid-template-columns: 8px minmax(0, 1fr) auto 14px; gap: 10px; align-items: center; text-align: left; cursor: pointer; transition: background 120ms ease, border-color 120ms ease, box-shadow 120ms ease; }
.quick-row:last-child { box-shadow: none; }
.quick-row:hover, .quick-row:focus-visible { background: #eef3fc; border-color: #d9e3f6; box-shadow: none; outline: none; }
.quick-row div { display: grid; gap: 4px; min-width: 0; }
.quick-row strong { color: #253247; font-size: 13px; font-weight: 600; line-height: 1.4; overflow-wrap: anywhere; }
.quick-row:hover strong { color: #245fce; }
.quick-row small { color: #626f81; font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.quick-time { color: #5b6a7e; font-size: 12px; font-variant-numeric: tabular-nums; white-space: nowrap; }
.quick-chevron { color: #a0a8b3; transition: color 120ms ease, transform 120ms ease; }
.quick-row:hover .quick-chevron { color: #376fe8; transform: translateX(1px); }
.status-dot { width: 7px; height: 7px; border-radius: 50%; background: #a9b2bd; }
.status-dot[data-status='doing'] { background: #52a889; }
.status-dot[data-status='pending_review'] { background: #e08a3c; }
.empty { height: 260px; display: grid; place-content: center; justify-items: center; text-align: center; gap: 8px; color: #8c95a1; }
.empty svg { color: #52a889; }
.empty strong { color: #4a5360; font-size: 13px; }
.empty span { font-size: 11px; }
</style>
