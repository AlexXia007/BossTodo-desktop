<template>
  <aside class="detail-panel">
    <div v-if="!task" class="no-selection">
      <PanelRight :size="28" />
      <strong>从左侧选一个事项</strong>
      <span>这里会显示时间、负责人和进展。</span>
    </div>

    <template v-else>
      <header class="detail-header">
        <div v-if="saveState" class="header-actions">
          <button class="save-state" :class="{ failed: saveFailed }" type="button" @click="retrySave">{{ saveState }}</button>
        </div>
        <textarea ref="titleInput" v-model="draft.title" class="title-input" rows="1" @input="resizeTitle" />
        <div v-if="parentContext" class="parent-context">
          <span>主事项</span>
          <button type="button" @click="openRelatedTask(parentContext.rootId)">{{ parentContext.path }}</button>
          <small>当前是其中的执行事项</small>
        </div>
      </header>

      <div ref="detailScroll" class="detail-scroll">
        <section v-if="task.needsCodexAttention" class="attention-banner">
          <div><Sparkles :size="16" /><strong>待秘书重新安排</strong></div>
          <p>{{ task.codexAttentionReason || '情况发生变化，需要回到 Codex 重新判断下一步。' }}</p>
        </section>

        <DetailEditor
          :key="task.id"
          :detail="draft.detail"
          :mode="draft.detailMode"
          :items="draft.detailItems"
          :contacts="store.contacts"
          @update:detail="draft.detail = $event"
          @update:items="draft.detailItems = $event"
        />

        <div class="task-metadata-row" aria-label="任务责任与状态">
          <CompactTaskPicker :icon="UserRound" label="负责人" placeholder="我负责" person allow-create :options="ownerOptions" :selected-ids="[draft.ownerType === 'contact' ? draft.ownerContactId : 'boss']" @change="setOwner($event[0])" @create="openContactCreator" />
          <CompactTaskPicker :icon="UsersRound" label="协作人" person multiple allow-create placeholder="协作人" :options="contactOptions" :selected-ids="participantIds" @change="setParticipants" @create="openContactCreator" />
          <CompactTaskPicker :icon="List" label="清单" :options="listOptions" :selected-ids="[draft.listId]" @change="draft.listId = $event[0]; scheduleSave(true)" />
          <div class="status-meta" title="任务状态" aria-label="任务状态"><Activity :size="15" /><span class="status-value" :data-status="task.status">{{ taskStatusText }}</span></div>
        </div>

        <section class="field-section time-section">
          <button class="schedule-summary" type="button" @click="scheduleEditorOpen = true">
            <CalendarClock :size="17" />
            <span>
              <strong><em>时间</em>{{ scheduleDisplay }}</strong>
              <small><em>提醒</em>{{ reminderDisplay }}<template v-if="task.repeatRule"> · 已设置重复</template></small>
            </span>
            <ChevronRight :size="16" />
          </button>
          <ScheduleEditor
            v-if="scheduleEditorOpen"
            :task="task"
            @save="saveSchedule"
            @clear="clearSchedule"
            @close="scheduleEditorOpen = false"
          />
        </section>

        <TaskResultEditor :key="task.id" v-model="draft.expectedResult" />

        <TaskChildrenEditor :key="task.id" :children="planItems" :owner-options="ownerOptions" @create="createInlineChild" @view="openRelatedTask" @schedule="childScheduleTask = $event" @owner="setChildOwner" @toggle-complete="toggleChildCompletion">
          <template #default="{ close }">
            <TaskRelationPicker
              inline
              label="子任务"
              :options="childOptions"
              :selected-ids="directChildIds"
              :creating="creatingChildren"
              :error="childError"
              move-hint
              @add-existing="addExistingChild"
              @remove-existing="removeChild"
              @create-many="createChildren"
              @close="close"
            />
          </template>
        </TaskChildrenEditor>
        <ScheduleEditor v-if="childScheduleTask" :task="childScheduleTask" @save="saveChildSchedule" @clear="clearChildSchedule" @close="childScheduleTask = null" />

        <TaskDetailField class="collapsible-section" :icon="GitBranch" label="前后事项">
          <button class="section-toggle" type="button" :aria-expanded="dependenciesOpen" @click="dependenciesOpen = !dependenciesOpen">
            <span>前后事项</span>
            <small v-if="selectedDependencies.length || successors.length">前置 {{ selectedDependencies.length }} · 后置 {{ successors.length }}</small>
            <ChevronDown :size="16" :class="{ rotated: dependenciesOpen }" />
          </button>
          <div v-if="dependenciesOpen" class="section-content">
            <TaskDependencyTimeline
              :current="task"
              :predecessors="selectedDependencies"
              :successors="successors"
              :busy="creatingDependency"
              :readonly="task.isDeleted"
              @link="linkDependency"
              @unlink="unlinkDependency"
              @create="createDependencyTask"
              @open="openRelatedTask"
            />
            <p v-if="dependencyError" class="dependency-error" role="alert">{{ dependencyError }}</p>
               <div v-if="task.isLocked" class="locked-hint">
                 <span>{{ task.lockInherited ? `上级事项「${task.lockSourceTitle}」尚未解锁，请先完成：` : '当前被锁定，请先完成：' }}</span>
                 <button v-for="blocking in task.blockingTasks" :key="blocking.id" type="button" class="blocking-link" @click="store.selectTask(blocking.id)">{{ blocking.title }}</button>
               </div>
          </div>
        </TaskDetailField>

        <TaskDetailField class="collapsible-section" :icon="MessageSquareText" label="进展">
          <button class="section-toggle" type="button" :aria-expanded="progressOpen" @click="progressOpen = !progressOpen">
            <span>进展</span>
            <small v-if="hasProgress">{{ details.events.length }} 条</small>
            <ChevronDown :size="16" :class="{ rotated: progressOpen }" />
          </button>
          <div v-if="progressOpen" class="section-content">
            <div class="progress-add">
              <input v-model="progressText" placeholder="记录一句最新进展" @keydown.enter="addProgress" />
              <button class="icon-button" type="button" title="记录进展" aria-label="记录进展" :disabled="!progressText.trim()" @click="addProgress"><Send :size="16" /></button>
            </div>
            <div class="timeline">
              <div v-for="event in details.events" :key="event.id" class="event-row">
                <span class="event-dot" />
                <div><p>{{ eventDisplayText(event) }}</p><time>{{ formatEventTime(event.createdAt) }}</time></div>
              </div>
            </div>
          </div>
        </TaskDetailField>
      </div>

      <footer class="detail-footer" :class="{ 'review-mode': task.status === 'pending_review' }">
        <template v-if="task.status === 'pending_review'">
          <div class="review-footer">
              <label class="review-note">验收意见
                <input v-model="reviewNote" placeholder="填写意见，退回时必填" />
              </label>
              <div class="review-plan">
                <label>返工负责人
                  <select v-model="reviewOwnerType">
                    <option value="boss">我负责</option>
                    <option value="contact">指定人员</option>
                  </select>
                </label>
              <select v-if="reviewOwnerType === 'contact'" v-model="reviewOwnerContactId" aria-label="返工负责人">
                <option :value="null">请选择联系人</option>
                <option v-for="contact in store.contacts" :key="contact.id" :value="contact.id">{{ contact.name }}</option>
              </select>
              <label>返工交付时间
                <input v-model="reviewDueAt" class="review-time" type="datetime-local" title="返工交付时间" />
              </label>
              </div>
            <p v-if="actionError" class="action-error">{{ actionError }}</p>
            <div class="review-actions">
              <button class="secondary-button danger" @click="review(false)">退回修改</button>
              <button class="primary-button" @click="review(true)"><Check :size="15" />验收通过</button>
            </div>
          </div>
        </template>
        <template v-else>
          <p v-if="actionError" class="action-error" role="alert">{{ actionError }}</p>
          <div v-if="pendingDangerAction" class="action-confirm" role="alertdialog" aria-live="polite">
            <div>
              <strong>{{ dangerActionLabel }}</strong>
              <span>{{ dangerActionDetail }}</span>
            </div>
            <div class="action-confirm-buttons">
              <button class="text-button" type="button" @click="cancelDangerousAction">取消</button>
              <button class="secondary-button danger" type="button" @click="confirmDangerousAction">永久删除</button>
            </div>
          </div>
          <div v-else-if="task.isDeleted" class="detail-actions" data-testid="trash-actions">
            <button class="secondary-button" type="button" @click="runAction('restore')"><RotateCcw :size="15" />恢复</button>
            <button class="secondary-button danger" type="button" @click="requestDangerousAction('purge')"><Trash2 :size="15" />永久删除</button>
          </div>
          <div v-else class="detail-actions">
            <button v-if="task.status === 'todo' || task.status === 'paused'" class="secondary-button" type="button" :disabled="task.isLocked" :title="task.isLocked ? '先完成前置事项' : ''" @click="runAction('start')"><Play :size="15" />开始</button>
            <button v-if="task.status === 'doing'" class="secondary-button" type="button" @click="runAction('pause')"><Pause :size="15" />暂停</button>
            <button class="primary-button" type="button" :disabled="(task.isLocked && task.status !== 'done') || incompleteRequiredChildCount > 0" :title="completionHint" :aria-label="completionLabel" @click="runAction(task.status === 'done' ? 'reopen' : 'complete')"><Check :size="15" />{{ completionLabel }}</button>
            <template v-if="task.status !== 'done'">
              <div ref="snoozeWrap" class="more-actions">
                <button class="secondary-button compact" type="button" aria-haspopup="menu" :aria-expanded="snoozeOpen" @click="toggleSnooze">稍后</button>
                <div v-if="snoozeOpen" class="more-actions-menu snooze-menu" role="menu" aria-label="稍后提醒">
                  <button v-for="option in snoozeOptions" :key="option.minutes" type="button" role="menuitem" @click="snooze(option.minutes)">{{ option.label }}</button>
                  <label class="snooze-custom">
                    <span>自定义</span>
                    <input v-model="snoozeAt" type="datetime-local" @change="snoozeAt && snooze(null)" />
                  </label>
                </div>
              </div>
              <button class="secondary-button compact" type="button" @click="scheduleEditorOpen = true">改期</button>
            </template>
            <div class="more-actions">
              <button class="more-button" type="button" title="更多事项操作" aria-label="更多事项操作" aria-haspopup="menu" :aria-expanded="moreActionsOpen" @click="toggleMoreActions"><MoreHorizontal :size="16" /><span>更多</span></button>
              <div v-if="moreActionsOpen" class="more-actions-menu" role="menu">
                <button v-if="task.status !== 'done'" type="button" role="menuitem" @click="openFollowUp"><CheckCheck :size="15" />完成并添加后续</button>
                <div class="menu-sep" />
                <button type="button" role="menuitem" @click="runAction('abandon')"><CircleSlash2 :size="15" />放弃</button>
                <button type="button" role="menuitem" class="danger" @click="runAction('delete')"><Trash2 :size="15" />删除</button>
              </div>
            </div>
          </div>
        </template>
      </footer>
    </template>
    <FollowUpDialog v-if="followUpOpen" :task="task" @close="followUpOpen = false" @submit="submitFollowUp" />
  </aside>
</template>

<script setup>
import { eventDisplayText } from '@/composables/userAddress'
import { computed, nextTick, onBeforeUnmount, onMounted, reactive, ref, watch } from 'vue'
import {
  Activity, CalendarClock, Check, CheckCheck, ChevronDown, CircleSlash2, ChevronRight, GitBranch, List, PanelRight, Pause, Play,
  MessageSquareText, MoreHorizontal, RotateCcw, Send, Sparkles, Trash2, UserRound, UsersRound, X
} from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import { toPlain } from '@/utils/plain'
import { ownerFields, ownerPatch } from '@/utils/task-owner'
import { successorsOf } from '@/utils/task-dependencies'
import DetailEditor from './DetailEditor.vue'
import CompactTaskPicker from './CompactTaskPicker.vue'
import TaskChildrenEditor from './TaskChildrenEditor.vue'
import TaskDetailField from './TaskDetailField.vue'
import TaskResultEditor from './TaskResultEditor.vue'
import TaskRelationPicker from './TaskRelationPicker.vue'
import TaskDependencyTimeline from './TaskDependencyTimeline.vue'
import FollowUpDialog from './FollowUpDialog.vue'
import ScheduleEditor from './ScheduleEditor.vue'
import { detailDraftForTask } from '@/utils/detail-content'

const props = defineProps({ task: { type: Object, default: null } })
const emit = defineEmits(['open-contact-creator', 'view-task'])
const store = useBossStore()
const titleInput = ref(null)
const detailScroll = ref(null)
const saving = ref(false)
const saveState = ref('')
const saveFailed = ref(false)
const actionError = ref('')
const moreActionsOpen = ref(false)
const snoozeOpen = ref(false)
const snoozeWrap = ref(null)
const snoozeAt = ref('')
const followUpOpen = ref(false)
const pendingDangerAction = ref('')
const progressText = ref('')
const reviewNote = ref('')
const reviewDueAt = ref('')
const reviewOwnerType = ref('boss')
const reviewOwnerContactId = ref(null)
const details = reactive({ events: [] })
const participantIds = ref([])
const draft = reactive(emptyDraft())
const creatingDependency = ref(false)
const dependencyError = ref('')
const creatingChildren = ref(false)
const childError = ref('')
const dependenciesOpen = ref(false)
const progressOpen = ref(false)
const snoozeOptions = [
  { minutes: 5, label: '5 分钟后' },
  { minutes: 10, label: '10 分钟后' },
  { minutes: 30, label: '30 分钟后' },
  { minutes: 60, label: '1 小时后' },
  { minutes: 180, label: '3 小时后' }
]
const scheduleEditorOpen = ref(false)
const childScheduleTask = ref(null)
const contactOptions = computed(() => store.contacts.map(contact => ({
  id: contact.id, label: contact.name, description: contact.organization || contact.department,
  search: [contact.nickname, ...(contact.aliases || []), contact.phone, ...(contact.relationTags || [])].filter(Boolean).join(' ')
})))
const ownerOptions = computed(() => [{ id: 'boss', label: '我负责' }, ...contactOptions.value])
const listOptions = computed(() => store.lists.map(list => ({ id: list.id, label: list.name, color: list.color })))
let loadVersion = 0
let taskChangeVersion = 0
let displayedTaskId = null
let hydrating = false
let saveTimer = null
let lastSavedSignature = ''
let lastSavedPayload = null
let saveQueue = Promise.resolve(true)

const taskById = computed(() => new Map(store.tasks.map((item) => [item.id, item])))
const descendantIds = computed(() => {
  const descendants = new Set()
  const visit = (parentId) => {
    for (const item of store.tasks) {
      if (item.parentTaskId !== parentId || descendants.has(item.id)) continue
      descendants.add(item.id)
      visit(item.id)
    }
  }
  if (props.task?.id) visit(props.task.id)
  return descendants
})
const ancestorIds = computed(() => {
  const ancestors = new Set()
  let current = props.task
  while (current?.parentTaskId) {
    ancestors.add(current.parentTaskId)
    current = taskById.value.get(current.parentTaskId)
  }
  return ancestors
})
const parentContext = computed(() => {
  if (!props.task?.parentTaskId) return null
  const path = []
  let current = taskById.value.get(props.task.parentTaskId)
  let root = current
  while (current) {
    path.unshift(current.title)
    root = current
    current = current.parentTaskId ? taskById.value.get(current.parentTaskId) : null
  }
  return { rootId: root?.id || props.task.parentTaskId, path: path.join(' / ') }
})
const directChildIds = computed(() => store.tasks
  .filter((item) => item.parentTaskId === props.task?.id && !item.isDeleted)
  .sort((a, b) => a.sortOrder - b.sortOrder)
  .map((item) => item.id))
const incompleteRequiredChildCount = computed(() => store.tasks.filter((item) =>
  item.parentTaskId === props.task?.id
  && !item.isDeleted
  && !item.isAbandoned
  && item.isRequired
  && item.status !== 'done'
).length)
const completionLabel = computed(() => (props.task?.status === 'done' ? '重新打开' : '完成'))
const completionHint = computed(() => {
  if (props.task?.status === 'done') return ''
  if (incompleteRequiredChildCount.value) return `还有 ${incompleteRequiredChildCount.value} 个必要子任务未完成`
  if (props.task?.acceptanceRequired) return '完成后提交验收'
  return ''
})
// 放弃和删除都可以从归档 / 垃圾箱找回或处理，所以直接执行；只有永久删除需要确认。
const dangerActionLabel = computed(() => (pendingDangerAction.value === 'purge' ? '是否永久删除？' : ''))
const dangerActionDetail = computed(() => (pendingDangerAction.value === 'purge' ? '删除后无法恢复，这项任务下的子任务也会一并删除。' : ''))
const successors = computed(() => successorsOf(store.tasks, props.task?.id)
  .filter((item) => !item.isDeleted)
  .sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title, 'zh-CN')))
const childOptions = computed(() => store.tasks
  .filter((item) => item.id !== props.task?.id && !item.isDeleted && !item.isAbandoned)
  .filter((item) => !ancestorIds.value.has(item.id))
  .filter((item) => !descendantIds.value.has(item.id) || directChildIds.value.includes(item.id))
  .sort((a, b) => a.sortOrder - b.sortOrder || a.title.localeCompare(b.title, 'zh-CN'))
  .map((item) => ({ ...item, statusLabel: taskStatusLabel(item), listName: listName(item.listId) })))
const selectedDependencies = computed(() => draft.dependencyIds.map((id) => {
  const item = taskById.value.get(id)
  return item
    ? { ...item, statusLabel: taskStatusLabel(item) }
    : { id, title: '已删除或不存在的事项', statusLabel: '不可用' }
}))
const planItems = computed(() => store.tasks.filter((item) => item.parentTaskId === props.task?.id && !item.isDeleted).sort((a, b) => a.sortOrder - b.sortOrder))
const taskStatusText = computed(() => ({
  todo: '待办中', doing: '进行中', paused: '已暂停', pending_review: '待验收', done: '已完成'
}[props.task?.status] || '待办中'))
const hasProgress = computed(() => details.events.length > 0)
watch(() => props.task?.id, async (taskId) => {
  const changeVersion = ++taskChangeVersion
  const previousTaskId = displayedTaskId
  moreActionsOpen.value = false
  snoozeOpen.value = false
  followUpOpen.value = false
  pendingDangerAction.value = ''
  actionError.value = ''
  if (previousTaskId && previousTaskId !== taskId) {
    const saved = await flushSave()
    if (changeVersion !== taskChangeVersion) return
    if (!saved) {
      store.selectedTaskId = previousTaskId
      return
    }
  }
  if (changeVersion !== taskChangeVersion) return
  saveState.value = ''
  saveFailed.value = false
  await loadTask(taskId)
}, { immediate: true })
watch(() => [props.task?.dueAt || '', props.task?.startAt || '', props.task?.endAt || ''], async (current, previous) => {
  if (!displayedTaskId || !props.task?.id || hydrating || !previous) return
  if (current.join('|') === previous.join('|')) return
  const local = buildPayload()
  const localTime = [local.dueAt || '', local.startAt || '', local.endAt || ''].join('|')
  if (current.join('|') === localTime) return
  await syncExternalTime(props.task.id)
}, { flush: 'post' })
watch(() => [props.task?.ownerType, props.task?.ownerContactId], () => {
  if (props.task?.id !== displayedTaskId || !lastSavedPayload || hydrating) return
  const keys = ['ownerType', 'ownerContactId']
  if (keys.some((key) => draft[key] !== lastSavedPayload[key])) return
  const owner = ownerFields(props.task)
  Object.assign(lastSavedPayload, owner)
  lastSavedSignature = payloadSignature(lastSavedPayload)
  Object.assign(draft, owner)
}, { flush: 'post' })
watch(() => props.task?.listId, (listId) => {
  if (props.task?.id !== displayedTaskId || !lastSavedPayload || hydrating || draft.listId !== lastSavedPayload.listId) return
  lastSavedPayload.listId = listId
  lastSavedSignature = payloadSignature(lastSavedPayload)
  draft.listId = listId
}, { flush: 'post' })
watch(() => draft.title, () => nextTick(resizeTitle))
watch(() => JSON.stringify([draft, participantIds.value]), () => scheduleSave(false))
onMounted(() => nextTick(resizeTitle))
function toggleSnooze() {
  snoozeOpen.value = !snoozeOpen.value
  if (snoozeOpen.value) moreActionsOpen.value = false
}
function toggleMoreActions() {
  moreActionsOpen.value = !moreActionsOpen.value
  if (moreActionsOpen.value) snoozeOpen.value = false
}
// Clicking anywhere else closes the 稍后 options; opening 更多 closes them too, so the two menus never overlap.
function onDocumentPointerDown(event) {
  if (!snoozeOpen.value) return
  if (snoozeWrap.value?.contains(event.target)) return
  snoozeOpen.value = false
}
function onDocumentKeydown(event) {
  if (event.key === 'Escape' && snoozeOpen.value) snoozeOpen.value = false
}
onMounted(() => {
  window.addEventListener('mousedown', onDocumentPointerDown, true)
  window.addEventListener('keydown', onDocumentKeydown)
})
onBeforeUnmount(() => {
  clearTimeout(saveTimer)
  void flushSave()
  window.removeEventListener('mousedown', onDocumentPointerDown, true)
  window.removeEventListener('keydown', onDocumentKeydown)
})

function emptyDraft() {
  return {
    title: '', detail: '', detailMode: 'text', detailItems: [], timeMode: 'none', dueAt: '', startAt: '', endAt: '', reminders: [],
    listId: 'inbox', ownerType: 'boss', ownerContactId: null, expectedResult: '', dependencyIds: []
  }
}

async function loadTask(taskId = props.task?.id) {
  const version = ++loadVersion
  if (!taskId) {
    hydrating = true
    displayedTaskId = null
    Object.assign(draft, emptyDraft())
    participantIds.value = []
    details.events = []
    dependencyError.value = ''
    childError.value = ''
    lastSavedSignature = ''
    lastSavedPayload = null
    hydrating = false
    return
  }
  const full = await window.bosstodo.tasks.get(taskId)
  if (version !== loadVersion || props.task?.id !== taskId) return
  const taskChanged = displayedTaskId !== taskId
  displayedTaskId = taskId
  hydrating = true
  Object.assign(draft, {
    title: full.title,
    ...detailDraftForTask(full),
    timeMode: full.scheduleMode === 'range'
      ? 'range'
      : full.scheduleMode === 'date'
        ? 'date'
        : full.scheduleMode === 'point'
          ? 'point'
          : 'none',
    dueAt: toLocalInput(full.dueAt),
    startAt: toLocalInput(full.startAt || full.dueAt),
    endAt: toLocalInput(full.endAt),
    reminders: (full.reminders || []).filter((item) => item.status === 'scheduled').map((item) => ({
      ...item,
      rule: item.rule ? clonePayload(item.rule) : null,
      remindAt: toLocalInput(item.remindAt)
    })),
    listId: full.listId,
    ...ownerFields(full),
    expectedResult: full.expectedResult || '',
    dependencyIds: [...(full.dependencyIds || [])]
  })
  participantIds.value = (full.participants || []).filter((item) => item.role === 'collaborator').map((item) => item.contactId)
  details.events = full.events || []
  const possibleDeliverers = [...new Map((full.children || [])
    .filter((item) => item.ownerType === 'contact' && item.ownerContactId)
    .map((item) => [item.ownerContactId, item])).values()]
  reviewOwnerType.value = possibleDeliverers.length === 1 ? 'contact' : 'boss'
  reviewOwnerContactId.value = possibleDeliverers.length === 1 ? possibleDeliverers[0].ownerContactId : null
  dependenciesOpen.value = Boolean(full.isLocked) || Boolean(full.dependencyIds?.length)
    || successorsOf(store.tasks, full.id).some((item) => !item.isDeleted)
  progressOpen.value = false
  scheduleEditorOpen.value = false
  childScheduleTask.value = null
  dependencyError.value = ''
  childError.value = ''
  const loadedPayload = buildPayload()
  lastSavedPayload = clonePayload(loadedPayload)
  lastSavedSignature = payloadSignature(loadedPayload)
  hydrating = false
  await nextTick()
  if (taskChanged && detailScroll.value) detailScroll.value.scrollTop = 0
  resizeTitle()
}

function resizeTitle() {
  const element = titleInput.value
  if (!element) return
  element.style.height = '0px'
  element.style.height = `${Math.max(34, element.scrollHeight)}px`
}

function toLocalInput(value) {
  if (!value) return ''
  const date = new Date(value)
  const offset = date.getTimezoneOffset()
  return new Date(date.getTime() - offset * 60000).toISOString().slice(0, 16)
}

async function syncExternalTime(taskId) {
  const full = await window.bosstodo.tasks.get(taskId)
  if (!full || props.task?.id !== taskId) return
  hydrating = true
  Object.assign(draft, {
    timeMode: full.scheduleMode === 'range'
      ? 'range'
      : full.scheduleMode === 'date'
        ? 'date'
        : full.scheduleMode === 'point'
          ? 'point'
          : 'none',
    dueAt: toLocalInput(full.dueAt),
    startAt: toLocalInput(full.startAt || full.dueAt),
    endAt: toLocalInput(full.endAt)
  })
  hydrating = false
  if (lastSavedPayload) {
    const synced = buildPayload()
    lastSavedPayload = {
      ...lastSavedPayload,
      dueAt: synced.dueAt,
      startAt: synced.startAt,
      endAt: synced.endAt
    }
    lastSavedSignature = payloadSignature(lastSavedPayload)
  }
}

function toIso(value) {
  return value ? new Date(value).toISOString() : null
}

function setTimeMode(mode) {
  if (mode === draft.timeMode) return
  if (mode === 'none') {
    draft.timeMode = 'none'
    draft.dueAt = ''
    draft.startAt = ''
    draft.endAt = ''
    draft.reminders = []
  } else if (mode === 'date') {
    const source = draft.dueAt || draft.startAt || toLocalInput(new Date())
    draft.timeMode = 'date'
    draft.dueAt = source.slice(0, 10)
    draft.startAt = ''
    draft.endAt = ''
  } else if (mode === 'range') {
    const start = draft.startAt || draft.dueAt || toLocalInput(nextFiveMinuteSlot())
    draft.startAt = start
    draft.dueAt = start
    draft.endAt = draft.endAt || toLocalInput(new Date(new Date(start).getTime() + 60 * 60_000))
  } else {
    const source = draft.startAt || draft.dueAt || toLocalInput(nextFiveMinuteSlot())
    draft.dueAt = source.length === 10 ? `${source}T09:00` : source
    draft.startAt = ''
    draft.endAt = ''
  }
  draft.timeMode = mode
  scheduleSave(true)
}

function syncRangeStart() {
  draft.dueAt = draft.startAt
  if (draft.endAt && new Date(draft.endAt) <= new Date(draft.startAt)) {
    draft.endAt = toLocalInput(new Date(new Date(draft.startAt).getTime() + 60 * 60_000))
  }
  scheduleSave(true)
}

function nextFiveMinuteSlot() {
  const value = new Date()
  value.setSeconds(0, 0)
  value.setMinutes(Math.ceil((value.getMinutes() + 1) / 5) * 5)
  return value
}

function setOwner(id) {
  Object.assign(draft, ownerPatch(id))
  scheduleSave(true)
}
async function setChildOwner(id, owner) {
  actionError.value = ''
  try { await store.updateTask(id, ownerPatch(owner)) } catch (error) { actionError.value = error.message }
}
async function toggleChildCompletion(child) {
  actionError.value = ''
  try {
    await window.bosstodo.tasks[child.status === 'done' ? 'reopen' : 'complete'](child.id)
    await store.load({ keepSelection: true })
  } catch (error) {
    actionError.value = error.message || '子任务状态更新失败'
  }
}
async function createInlineChild(title, done) {
  await createChildren([{ title }], done)
}
async function saveChildSchedule(payload) {
  const id = childScheduleTask.value?.id
  if (!id) return
  try {
    await store.updateTask(id, payload)
    childScheduleTask.value = null
  } catch (error) { actionError.value = error.message }
}
async function clearChildSchedule() {
  await saveChildSchedule({ scheduleMode: 'none', dueAt: null, startAt: null, endAt: null, repeatRule: null, reminders: [] })
}

function setParticipants(ids) {
  participantIds.value = [...ids]
  scheduleSave(true)
}

async function openContactCreator() {
  await flushSave()
  emit('open-contact-creator')
}

async function linkDependency(side, taskId) {
  if (!displayedTaskId || !taskId) return
  dependencyError.value = ''
  creatingDependency.value = true
  try {
    if (side === 'before') {
      await window.bosstodo.tasks.update(displayedTaskId, { dependencyIds: [...new Set([...draft.dependencyIds, taskId])] })
      await store.load()
      await loadTask()
    } else {
      const target = store.tasks.find((item) => item.id === taskId)
      await window.bosstodo.tasks.update(taskId, { dependencyIds: [...new Set([...(target?.dependencyIds || []), displayedTaskId])] })
      await store.load()
    }
    dependenciesOpen.value = true
  } catch (error) {
    dependencyError.value = error.message || '关联事项失败'
  } finally {
    creatingDependency.value = false
  }
}

async function unlinkDependency(side, taskId) {
  if (!displayedTaskId || !taskId) return
  dependencyError.value = ''
  creatingDependency.value = true
  try {
    if (side === 'before') {
      draft.dependencyIds = draft.dependencyIds.filter((id) => id !== taskId)
      await flushSave()
    } else {
      const target = store.tasks.find((item) => item.id === taskId)
      await window.bosstodo.tasks.update(taskId, { dependencyIds: (target?.dependencyIds || []).filter((id) => id !== displayedTaskId) })
      await store.load()
    }
  } catch (error) {
    dependencyError.value = error.message || '移除关联失败'
  } finally {
    creatingDependency.value = false
  }
}

async function createDependencyTask(side, input, done) {
  if (!displayedTaskId || creatingDependency.value) return done(new Error('正在处理，请稍候'))
  creatingDependency.value = true
  dependencyError.value = ''
  try {
    const created = await window.bosstodo.tasks.create(toPlain({
      ...input,
      listId: draft.listId || 'inbox',
      parentTaskId: props.task?.parentTaskId || null,
      ...ownerPatch(props.task?.ownerType === 'contact' && props.task?.ownerContactId ? props.task.ownerContactId : 'boss'),
      dependencyIds: side === 'after' ? [displayedTaskId] : []
    }))
    if (side === 'before') {
      draft.dependencyIds = [...new Set([...draft.dependencyIds, created.id])]
      await flushSave()
    }
    await store.load()
    done()
  } catch (error) {
    dependencyError.value = error.message || '新建关联事项失败'
    done(error)
  } finally {
    creatingDependency.value = false
  }
}
function taskStatusLabel(item) {
  return ({
    todo: '待办中', doing: '进行中', paused: '已暂停', pending_review: '待验收', done: '已完成'
  }[item.status] || item.status || '未开始')
}

function listName(listId) {
  return store.lists.find((list) => list.id === listId)?.name || '收集箱'
}

function buildPayload() {
  const scheduleMode = draft.timeMode || 'none'
  const reminders = draft.reminders.filter((item) => item.remindAt).map((item) => ({
    id: item.id || undefined,
    remindAt: toIso(item.remindAt),
    rule: item.rule ? clonePayload(item.rule) : undefined,
    status: 'scheduled',
    kind: item.kind || 'do',
    message: item.message || '',
    reason: item.reason || '',
    nextAction: item.nextAction || '',
    suggestedFollowups: item.suggestedFollowups || []
  }))
  if (!reminders.length && ['point', 'range'].includes(scheduleMode)) {
    const anchor = scheduleMode === 'range' ? draft.startAt : draft.dueAt
    if (anchor) reminders.push({
      remindAt: toIso(anchor),
      rule: { mode: 'relative', anchor: 'start', beforeMinutes: 0 },
      status: 'scheduled',
      kind: 'do',
      message: '按任务时间提醒您处理该事项',
      reason: '任务到点，需要您处理',
      nextAction: '处理或确认该事项',
      suggestedFollowups: []
    })
  }
  return {
    title: draft.title.trim(),
    detail: draft.detail,
    detailMode: draft.detailMode,
    detailItems: draft.detailItems.map((item) => ({ id: item.id, text: item.text, done: Boolean(item.done) })),
    scheduleMode,
    dueAt: scheduleMode === 'range'
      ? toIso(draft.startAt)
      : scheduleMode === 'none'
        ? null
        : scheduleMode === 'date'
          ? toIso(`${draft.dueAt.slice(0, 10)}T00:00`)
          : toIso(draft.dueAt),
    startAt: scheduleMode === 'range' ? toIso(draft.startAt) : null,
    endAt: scheduleMode === 'range' ? toIso(draft.endAt) : null,
    reminders,
    listId: draft.listId,
    ownerType: draft.ownerType,
    ownerContactId: draft.ownerType === 'contact' ? draft.ownerContactId : null,
    expectedResult: draft.expectedResult,
    dependencyIds: [...draft.dependencyIds],
    participants: participantIds.value.map((contactId) => ({ contactId, role: 'collaborator' }))
  }
}

function payloadSignature(payload) {
  return JSON.stringify(payload)
}

function clonePayload(payload) {
  return JSON.parse(JSON.stringify(payload))
}

function changedPatch(payload) {
  if (!lastSavedPayload) return payload
  return Object.fromEntries(Object.entries(payload).filter(([key, value]) => (
    payloadSignature(value) !== payloadSignature(lastSavedPayload[key])
  )))
}

function scheduleSave(immediate = false) {
  if (hydrating || !displayedTaskId) return
  clearTimeout(saveTimer)
  if (draft.ownerType === 'contact' && !draft.ownerContactId) {
    saveState.value = ''
    saveFailed.value = false
    return
  }
  const signature = payloadSignature(buildPayload())
  if (signature === lastSavedSignature) return
  saveState.value = '待保存'
  saveFailed.value = false
  if (immediate) {
    void flushSave()
    return
  }
  saveTimer = setTimeout(() => { void flushSave() }, 500)
}

async function flushSave() {
  clearTimeout(saveTimer)
  saveTimer = null
  if (hydrating || !displayedTaskId) return true
  const taskId = displayedTaskId
  const payload = buildPayload()
  const signature = payloadSignature(payload)
  if (!payload.title || signature === lastSavedSignature) return true

  saveQueue = saveQueue.catch(() => false).then(async () => {
    saving.value = true
    saveFailed.value = false
    saveState.value = '保存中'
    try {
      const patch = changedPatch(payload)
      if (Object.keys(patch).length) await window.bosstodo.tasks.update(taskId, patch)
      if (displayedTaskId === taskId) {
        lastSavedPayload = clonePayload(payload)
        lastSavedSignature = signature
        const currentSignature = payloadSignature(buildPayload())
        if (currentSignature === signature) saveState.value = '已保存'
        else scheduleSave(false)
      }
      return true
    } catch (error) {
      if (displayedTaskId === taskId) {
        saveFailed.value = true
        saveState.value = `保存失败：${error.message || '请重试'}`
      }
      return false
    } finally {
      saving.value = false
    }
  })
  return saveQueue
}

async function retrySave() {
  if (saveFailed.value) await flushSave()
}

async function openRelatedTask(taskId) {
  const saved = await flushSave()
  if (saved) emit('view-task', taskId)
}

async function createChildren(titles, onSuccess) {
  if (!titles.length || !displayedTaskId || creatingChildren.value) return
  creatingChildren.value = true
  childError.value = ''
  try {
    for (const input of titles) {
      await window.bosstodo.tasks.create({
        ...input,
        parentTaskId: displayedTaskId,
        listId: draft.listId
      })
    }
    await store.load()
    onSuccess?.()
  } catch (error) {
    childError.value = error.message || '子任务创建失败'
    onSuccess?.(error)
  } finally {
    creatingChildren.value = false
  }
}

async function addExistingChild(taskId) {
  if (!displayedTaskId || directChildIds.value.includes(taskId)) return
  childError.value = ''
  try {
    await store.moveTask({
      taskId,
      parentTaskId: displayedTaskId,
      listId: draft.listId,
      orderedIds: [...directChildIds.value, taskId]
    })
  } catch (error) {
    childError.value = error.message || '添加子任务失败'
  }
}

async function removeChild(taskId) {
  const targetParentId = props.task?.parentTaskId || null
  const siblings = store.tasks
    .filter((item) => !item.isDeleted && item.id !== taskId && item.parentTaskId === targetParentId && item.listId === draft.listId)
    .sort((a, b) => a.sortOrder - b.sortOrder)
    .map((item) => item.id)
  siblings.push(taskId)
  childError.value = ''
  try {
    await store.moveTask({ taskId, parentTaskId: targetParentId, listId: draft.listId, orderedIds: siblings })
  } catch (error) {
    childError.value = error.message || '移出子任务失败'
  }
}

async function addProgress() {
  if (!progressText.value.trim()) return
  if (!await flushSave()) return
  await window.bosstodo.tasks.progress(props.task.id, { content: progressText.value.trim() })
  progressText.value = ''
  await store.load()
  await loadTask()
}

async function runAction(action) {
  actionError.value = ''
  try {
    if (!await flushSave()) return
    const taskId = props.task.id
    if (action === 'delete') await window.bosstodo.tasks.delete(taskId)
    else if (action === 'abandon') await window.bosstodo.tasks.abandon(taskId)
    else if (action === 'restore') await window.bosstodo.tasks.restore(taskId)
    else if (action === 'purge') await window.bosstodo.tasks.purge(taskId)
    else await window.bosstodo.tasks[action](props.task.id)
    if (action === 'purge' && store.selectedTaskId === taskId) store.selectedTaskId = null
    await store.load()
    if (store.selectedTask) await loadTask()
    if (action === 'delete') store.notify('已删除，可在垃圾箱恢复')
    if (action === 'restore') store.notify('已从垃圾箱恢复')
    if (action === 'purge') store.notify('已永久删除')
    moreActionsOpen.value = false
    pendingDangerAction.value = ''
  } catch (error) {
    actionError.value = error.message || '操作失败，请重试'
  }
}

function requestDangerousAction(action) {
  moreActionsOpen.value = false
  snoozeOpen.value = false
  pendingDangerAction.value = action
  actionError.value = ''
}

function cancelDangerousAction() {
  pendingDangerAction.value = ''
}

async function confirmDangerousAction() {
  const action = pendingDangerAction.value
  if (!action) return
  await runAction(action)
}


async function snooze(minutes) {
  if (!props.task?.id) return
  const remindAt = minutes
    ? new Date(Date.now() + minutes * 60_000).toISOString()
    : new Date(snoozeAt.value).toISOString()
  if (!Number.isFinite(Date.parse(remindAt)) || Date.parse(remindAt) <= Date.now()) {
    actionError.value = '请选择一个未来的提醒时间'
    return
  }
  actionError.value = ''
  try {
    if (!await flushSave()) return
    const current = await window.bosstodo.tasks.get(props.task.id)
    const reminders = toPlain((current.reminders || [])
      .filter((item) => item.status === 'scheduled')
      .map((item) => ({
        id: item.id, remindAt: item.remindAt, rule: item.rule || undefined, kind: item.kind || 'do',
        message: item.message || '', reason: item.reason || '', nextAction: item.nextAction || '',
        suggestedFollowups: item.suggestedFollowups || []
      })))
    reminders.push({
      remindAt,
      rule: { mode: 'absolute', remindAt },
      kind: 'do',
      message: '您让我稍后提醒这件事',
      reason: '',
      nextAction: '处理或确认该事项',
      suggestedFollowups: []
    })
    await window.bosstodo.tasks.update(props.task.id, { reminders })
    await store.load()
    await loadTask()
    snoozeOpen.value = false
    snoozeAt.value = ''
    store.notify(`已设置稍后提醒：${formatEventTime(remindAt)}`)
  } catch (error) {
    actionError.value = error.message || '设置提醒失败'
  }
}

function openFollowUp() {
  moreActionsOpen.value = false
  followUpOpen.value = true
}

async function submitFollowUp(input, done) {
  if (!props.task?.id) return done(new Error('未找到当前事项'))
  try {
    if (!await flushSave()) throw new Error('当前事项还有未保存的修改')
    const current = await window.bosstodo.tasks.get(props.task.id)
    if (current.status !== 'done') await window.bosstodo.tasks.complete(props.task.id)
    const day = new Date(`${input.date}T00:00:00`)
    let schedule = { scheduleMode: 'date', dueAt: day.toISOString(), startAt: null, endAt: null }
    if (input.time) {
      const [hours, minutes] = input.time.split(':').map(Number)
      day.setHours(hours, minutes, 0, 0)
      schedule = { scheduleMode: 'point', dueAt: day.toISOString(), startAt: null, endAt: null }
    }
    const created = await window.bosstodo.tasks.create(toPlain({
      title: input.title,
      ...schedule,
      reminders: schedule.scheduleMode === 'point' ? [{ rule: { mode: 'relative', beforeMinutes: 0 } }] : [],
      listId: current.listId,
      parentTaskId: current.parentTaskId || null,
      ...ownerPatch(input.ownerId),
      dependencyIds: [props.task.id]
    }))
    await store.load()
    followUpOpen.value = false
    store.selectedTaskId = created.id
    store.notify(`已完成，后续事项已添加到${followUpDateLabel(input.date)}`)
    done()
  } catch (error) {
    done(error instanceof Error ? error : new Error(error.message || '添加后续事项失败'))
  }
}

function followUpDateLabel(value) {
  const today = new Date()
  const target = new Date(`${value}T00:00:00`)
  const dayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  const delta = Math.round((target.getTime() - dayStart.getTime()) / 86400000)
  return { 0: '今天', 1: '明天', 2: '后天' }[delta]
    || new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' }).format(target)
}

async function review(accepted) {
  try {
    actionError.value = ''
    if (!await flushSave()) return
    const rework = accepted ? undefined : {
      dueAt: toIso(reviewDueAt.value)
    }
    if (!accepted) {
      rework.ownerType = reviewOwnerType.value
      rework.ownerContactId = reviewOwnerType.value === 'contact' ? reviewOwnerContactId.value : null
    }
    await window.bosstodo.tasks.review(props.task.id, {
      accepted,
      note: reviewNote.value.trim(),
      rework
    })
    reviewNote.value = ''
    reviewDueAt.value = ''
    reviewOwnerType.value = 'boss'
    reviewOwnerContactId.value = null
    await store.load()
    await loadTask()
  } catch (error) {
    actionError.value = error.message || '验收操作失败，请检查后重试'
  }
}

function formatEventTime(value) {
  return new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value))
}

const scheduleDisplay = computed(() => {
  const current = props.task
  if (!current?.scheduleMode || current.scheduleMode === 'none' || (!current.dueAt && !current.startAt)) return '未设置时间'
  const source = new Date(current.startAt || current.dueAt)
  const date = friendlyDateLabel(source)
  if (current.scheduleMode === 'date') return `${date} · 仅日期`
  const time = (value) => new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(value))
  if (current.scheduleMode === 'range' && current.endAt) {
    const end = new Date(current.endAt)
    const endDate = end.toDateString() === source.toDateString() ? '' : `${friendlyDateLabel(end)} `
    return `${date} ${time(source)}-${endDate}${time(end)}`
  }
  return `${date} ${time(source)}`
})

function friendlyDateLabel(value) {
  const date = new Date(value)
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
  if (relative) {
    const exact = new Intl.DateTimeFormat('zh-CN', { month: 'numeric', day: 'numeric' }).format(date)
    return `${exact}，${relative}`
  }
  return new Intl.DateTimeFormat('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    weekday: 'short'
  }).format(date)
}

const reminderDisplay = computed(() => {
  const reminders = (props.task?.reminders || []).filter((item) => item.status === 'scheduled')
  if (!reminders.length && ['point', 'range'].includes(props.task?.scheduleMode)) return '1 个提醒 · 准时'
  if (!reminders.length) return '未设置提醒'
  return `${reminders.length} 个提醒 · ${reminders.map((item) => {
    if (item.rule?.mode === 'relative-date') {
      const time = item.rule.timeOfDay || '09:00'
      return item.rule.beforeDays ? `提前${item.rule.beforeDays}天 ${time}` : `当天 ${time}`
    }
    if (item.rule?.mode === 'relative') {
      if (!item.rule.beforeMinutes) return '准时'
      if (item.rule.beforeMinutes % (7 * 24 * 60) === 0) {
        return `提前${item.rule.beforeMinutes / (7 * 24 * 60)}周`
      }
      return item.rule.beforeMinutes >= 60 && item.rule.beforeMinutes % 60 === 0
        ? `提前${item.rule.beforeMinutes / 60}小时`
        : `提前${item.rule.beforeMinutes}分钟`
    }
    return formatFixedReminder(item.remindAt)
  }).join('、')}`
})

function formatFixedReminder(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return '时间待补充'
  const taskDate = new Date(props.task?.dueAt || props.task?.startAt || '')
  const sameDay = !Number.isNaN(taskDate.getTime()) && date.toDateString() === taskDate.toDateString()
  const clock = new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    hour12: false
  }).format(date)
  if (sameDay) return `固定 ${clock}`
  return `固定 ${date.getMonth() + 1}/${date.getDate()} ${clock}`
}

async function saveSchedule(payload) {
  if (!props.task?.id) return
  try {
    await window.bosstodo.tasks.update(props.task.id, payload)
    scheduleEditorOpen.value = false
    await store.load()
    await loadTask()
  } catch (error) {
    saveFailed.value = true
    saveState.value = `保存失败：${error.message || '请重试'}`
  }
}

async function clearSchedule() {
  await saveSchedule({
    scheduleMode: 'none',
    dueAt: null,
    startAt: null,
    endAt: null,
    reminders: [],
    repeatRule: null
  })
}

defineExpose({ flushPending: flushSave })
</script>

<style scoped>
.task-metadata-row { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); align-items: center; gap: 2px; margin: 0 0 8px; padding: 2px 0 8px; border-bottom: 1px solid #edf0f3; }
.task-metadata-row :deep(.compact-picker) { width: 100%; }
.task-metadata-row :deep(.picker-trigger) { width: 100%; gap: 4px; padding: 0 3px; font-size: 11px; }
.status-meta { min-width: 0; display: flex; align-items: center; gap: 4px; padding: 0 3px; color: #687482; }
.status-meta .status-value { min-width: 0; max-width: 100%; overflow: hidden; margin: 0; padding: 3px 5px; font-size: 10px; white-space: nowrap; text-overflow: ellipsis; }
.detail-panel { width: 390px; min-width: 320px; height: 100%; background: #fff; border-left: 1px solid #dfe3e8; display: flex; flex-direction: column; color: #2b313a; transition: width 80ms ease; }
.no-selection { flex: 1; display: grid; place-content: center; justify-items: center; gap: 8px; color: #9aa1ac; text-align: center; }
.no-selection strong { color: #626b78; font-size: 14px; }
.no-selection span { font-size: 12px; }
.detail-header { padding: 40px 24px 14px; background: #fff; }
.header-actions { width: 100%; height: 24px; margin-bottom: 6px; display: flex; justify-content: flex-end; align-items: center; gap: 8px; }
.save-state { max-width: 220px; padding: 0; border: 0; background: transparent; color: #8a929d; font-size: 11px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.save-state.failed { color: #b24743; cursor: pointer; }
.title-input { display: block; width: 100%; min-height: 34px; max-height: 120px; overflow-y: hidden; resize: none; border: 0; outline: 0; padding: 0; text-align: left; font-size: 20px; line-height: 1.5; font-weight: 500; letter-spacing: 0; color: #252a32; background: transparent; user-select: text; }
.parent-context { margin: 8px 0 0; display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-start; gap: 5px; color: #8a929d; font-size: 11px; }
.parent-context button { max-width: 100%; padding: 0; border: 0; background: transparent; color: #4f6fa8; font-size: inherit; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; cursor: pointer; }
.parent-context button:hover { text-decoration: underline; }
.parent-context small { color: #a2a8b1; }
.detail-scroll { flex: 1; overflow-y: auto; padding: 0 24px 22px; user-select: text; }
.attention-banner { margin: 14px 0 0; padding: 11px 12px; border: 1px solid #f0c5c2; border-radius: 5px; background: #fff4f3; }
.attention-banner div { display: flex; align-items: center; gap: 7px; color: #9e3e39; }
.attention-banner strong { font-size: 12px; }
.attention-banner p { margin: 6px 0 0 23px; color: #7c5552; font-size: 11px; line-height: 1.55; overflow-wrap: anywhere; }
.field-section { padding: 14px 0; border-bottom: 1px solid #e5e8ec; display: grid; gap: 11px; }
.time-section { gap: 10px; }
.time-section { padding-top: 8px; }
.schedule-summary { width: 100%; min-height: 58px; padding: 9px 10px; border: 1px solid #dfe4eb; border-left: 3px solid #6d8fd2; border-radius: 6px; background: #fff; color: #4a5666; display: grid; grid-template-columns: 20px minmax(0, 1fr) 17px; align-items: center; gap: 8px; text-align: left; cursor: pointer; }
.schedule-summary:hover { border-color: #9ab3e4; background: #f8faff; }
.schedule-summary > span { min-width: 0; display: grid; gap: 4px; }
.schedule-summary strong { min-width: 0; overflow: hidden; color: #2f3742; font-size: 13px; font-weight: 650; line-height: 1.35; text-overflow: ellipsis; white-space: normal; }
.schedule-summary small { min-width: 0; overflow: hidden; color: #8993a0; font-size: 11px; line-height: 1.35; text-overflow: ellipsis; white-space: normal; }
.schedule-summary em { display: inline-block; min-width: 28px; margin-right: 4px; color: #8993a0; font-size: 10px; font-style: normal; font-weight: 500; }
.schedule-summary > svg:first-child { color: #5a78b5; }
.schedule-summary > svg:last-child { color: #a0a8b3; }
.time-mode { display: inline-flex; padding: 2px; border-radius: 5px; background: #f0f2f5; }
.time-mode button { height: 25px; padding: 0 8px; border: 0; border-radius: 4px; background: transparent; color: #7a8491; font-size: 10px; }
.time-mode button.active { background: #fff; color: #245fce; box-shadow: 0 1px 3px rgba(42,57,78,.12); }
.field-section h3 { margin: 0; font-size: 13px; color: #4a5360; font-weight: 650; }
.section-title { display: flex; justify-content: space-between; align-items: center; }
.section-toggle { width: 100%; min-height: 32px; padding: 0; border: 0; background: transparent; color: #727c89; display: grid; grid-template-columns: minmax(0, 1fr) auto 18px; align-items: center; gap: 8px; text-align: left; cursor: pointer; }
.section-toggle > span { grid-column: 1; font-size: 14px; font-weight: 400; }
.section-toggle small { grid-column: 2; color: #929aa5; font-size: 10px; font-weight: 400; }
.section-toggle svg { grid-column: 3; justify-self: end; color: #8c96a3; transition: transform 140ms ease; }
.section-toggle svg.rotated { transform: rotate(180deg); }
.section-toggle:hover { color: #2f66d6; }
.section-content { display: grid; gap: 12px; padding-top: 12px; }
.field-row { display: grid; grid-template-columns: 92px minmax(0, 1fr); gap: 10px; align-items: start; min-height: 32px; }
.field-row > label { height: 32px; display: flex; align-items: center; gap: 7px; color: #727b88; font-size: 11px; }
.status-value { display: inline-flex; align-items: center; width: max-content; min-height: 24px; margin-top: 4px; padding: 4px 8px; border-radius: 4px; background: #eef1f5; color: #5f6977; font-size: 12px; }
.status-value[data-status='doing'] { background: #e9f1ff; color: #3565bf; }
.status-value[data-status='pending_review'] { background: #fff1d8; color: #93631c; }
.status-value[data-status='done'] { background: #e8f3ef; color: #316d59; }
.field-row input, .field-row select, .field-stack textarea, .field-stack select, .inline-add input, .progress-add input, .detail-footer input {
  min-width: 0; border: 1px solid #dfe3e8; background: #fff; border-radius: 5px; outline: 0; color: #303640; font: inherit; user-select: text;
}
.field-row input, .field-row select { width: 100%; height: 30px; padding: 0 8px; font-size: 12px; }
.owner-control { display: grid; gap: 7px; }
.field-warning { margin: 0; color: #a15b35; font-size: 11px; line-height: 1.4; }
.reminder-list { display: grid; gap: 6px; }
.reminder-item { display: grid; gap: 5px; }
.reminder-control { display: grid; grid-template-columns: minmax(0, 1fr) 26px; gap: 4px; }
.reminder-item button { border: 0; background: transparent; color: #9198a2; }
.reminder-shortcuts { display: flex; flex-wrap: wrap; gap: 5px; padding: 2px 0 2px 1px; }
.reminder-shortcuts button { min-height: 24px; padding: 0 7px; border: 1px solid #dfe3e8; border-radius: 4px; color: #687383; background: #f7f8fa; font-size: 10px; }
.reminder-shortcuts button:hover, .reminder-shortcuts button.selected { border-color: #6b93e8; color: #2f66d6; background: #edf3ff; }
.field-stack { display: grid; gap: 6px; }
.field-stack label { font-size: 12px; color: #727b88; }
.field-stack textarea { resize: vertical; padding: 8px; line-height: 1.5; }
.choice-list { max-height: 118px; overflow-y: auto; border: 1px solid #dfe3e8; border-radius: 5px; background: #fff; }
.choice-item { min-height: 34px; padding: 5px 8px; border-bottom: 1px solid #edf0f3; display: grid; grid-template-columns: 16px 1fr auto; align-items: center; gap: 7px; color: #4c5663 !important; }
.choice-item:last-child { border-bottom: 0; }
.choice-item input { accent-color: #376fe8; }
.choice-item span { font-size: 12px; }
.choice-item small { font-size: 10px; color: #9299a3; }
.choice-empty { display: block; padding: 9px; color: #9aa1aa; font-size: 11px; }
.dependency-selected-list { display: grid; gap: 6px; }
.dependency-selected-item { min-height: 34px; padding: 5px 6px 5px 8px; display: grid; grid-template-columns: auto minmax(0, 1fr) auto 30px; align-items: center; gap: 7px; border: 1px solid #d9e2f2; border-radius: 5px; background: #f6f9ff; }
.dependency-index { color: #4968a7; font-size: 10px; white-space: nowrap; }
.dependency-selected-title { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #3f4c61; font-size: 12px; }
.dependency-selected-status { color: #8a929f; font-size: 10px; white-space: nowrap; }
.dependency-selected-item .icon-button { width: 26px; height: 26px; }
.dependency-error { margin: 0; color: #b34b48; font-size: 11px; line-height: 1.4; }
.locked-hint { display: flex; flex-wrap: wrap; align-items: center; gap: 4px; color: #a15b35; line-height: 1.4; font-size: 11px; }
.blocking-link { padding: 0; border: 0; border-bottom: 1px solid currentColor; color: #a15b35; background: transparent; font: inherit; cursor: pointer; }
.blocking-link:hover { color: #2f66d6; }
.inline-add { display: grid; grid-template-columns: 1fr auto; gap: 7px; }
.inline-add input, .progress-add input { height: 34px; padding: 0 9px; }
.section-empty { margin: 0; color: #969da7; font-size: 12px; }
.progress-add { display: grid; grid-template-columns: 1fr 32px; gap: 6px; }
.timeline { display: grid; }
.event-row { display: grid; grid-template-columns: 14px 1fr; gap: 7px; padding: 6px 0; }
.event-dot { width: 7px; height: 7px; margin-top: 6px; background: #8e9bad; border-radius: 50%; }
.event-row p { margin: 0; font-size: 12px; line-height: 1.45; color: #505966; }
.event-row time { font-size: 10px; color: #9da3ac; }
.detail-footer { position: relative; min-height: 58px; padding: 10px 14px; border-top: 1px solid #dfe3e8; background: #fff; display: flex; align-items: center; justify-content: flex-end; gap: 7px; }
.detail-footer input { height: 34px; padding: 0 8px; flex: 1; }
.detail-footer.review-mode { flex: 0 0 auto; display: block; max-height: 50%; overflow-y: auto; padding: 14px 22px; }
.review-footer { width: 100%; min-width: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 12px; }
.review-footer input, .review-footer select { width: 100%; min-width: 0; box-sizing: border-box; }
.action-error { margin: 0 auto 0 0; max-width: 52%; color: #b34b48; font-size: 11px; line-height: 1.35; }
.review-plan { display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; }
.review-footer label { min-width: 0; display: grid; gap: 6px; color: #727b88; font-size: 12px; }
.review-footer select, .review-footer input { height: 34px; padding: 0 9px; border: 1px solid #dfe3e8; border-radius: 5px; background: #fff; color: #303640; font-family: inherit; font-size: 13px; }
.review-footer input:focus-visible, .review-footer select:focus-visible { outline: 2px solid #6b93e8; outline-offset: 1px; }
.review-actions { display: flex; justify-content: flex-end; gap: 8px; padding-top: 2px; }
.review-actions button { flex: 0 0 auto; min-width: 96px; white-space: nowrap; font-size: 13px; }
.detail-actions { display: flex; flex-wrap: wrap; align-items: center; justify-content: flex-end; gap: 6px; }
.primary-button, .secondary-button, .text-button, .icon-button, .more-button { border: 0; display: inline-flex; align-items: center; justify-content: center; gap: 6px; border-radius: 5px; font-size: 12px; cursor: pointer; }
.primary-button { min-height: 34px; padding: 0 12px; color: white; background: #376fe8; }
.primary-button:hover { background: #2f62cf; }
.primary-button:disabled { opacity: .45; }
.secondary-button { min-height: 34px; padding: 0 11px; background: #edf1f5; color: #4b5563; }
.secondary-button.compact { padding: 0 9px; }
.secondary-button.danger { color: #b34b48; background: #fff1f0; }
.secondary-button.danger:hover { background: #ffe4e2; }
.text-button { width: max-content; min-height: 28px; color: #526071; background: transparent; padding: 0 4px; }
.text-button:hover { color: #2f66d6; }
.icon-button { width: 30px; height: 30px; background: transparent; color: #76808d; }
.icon-button:hover { background: #edf0f4; }
.more-actions { position: relative; }
.more-button { min-height: 34px; padding: 0 9px; background: #f4f6f8; color: #596575; }
.more-button:hover, .more-button[aria-expanded='true'] { background: #eaf1ff; color: #245fce; }
.more-actions-menu { position: absolute; right: 0; bottom: calc(100% + 7px); z-index: 20; width: 164px; padding: 5px; border: 1px solid #dce3ed; border-radius: 7px; background: #fff; box-shadow: 0 12px 28px rgba(28,40,58,.16); }
.more-actions-menu.snooze-menu { width: 176px; }
.more-actions-menu button { width: 100%; min-height: 32px; padding: 0 8px; border: 0; border-radius: 5px; background: transparent; color: #4c5664; display: flex; align-items: center; gap: 8px; text-align: left; font-size: 12px; cursor: pointer; }
.more-actions-menu button.has-sub { display: grid; grid-template-columns: 18px minmax(0, 1fr) 14px; }
.more-actions-menu button.has-sub.open { background: #eef4ff; color: #245fce; }
.more-actions-menu button:hover { background: #f3f6fb; color: #245fce; }
.more-actions-menu button.danger:hover { background: #fff1f0; color: #b42318; }
.more-actions-menu .menu-sep { height: 1px; margin: 4px 2px; background: #e6ebf1; }
.list-submenu { margin: 2px 0 2px 26px; display: grid; gap: 1px; max-height: 180px; overflow-y: auto; }
.list-submenu button { min-height: 28px; font-size: 11px; }
.list-submenu button.current { color: #245fce; }
.list-dot { width: 8px; height: 8px; border-radius: 50%; flex: none; }
.snooze-custom { display: grid; gap: 4px; padding: 6px 8px 2px; color: #727b88; font-size: 11px; }
.snooze-custom input { height: 30px; padding: 0 6px; border: 1px solid #dfe3e8; border-radius: 5px; background: #fff; color: #303640; font: inherit; font-size: 11px; }
.action-confirm { position: absolute; right: 14px; bottom: calc(100% + 7px); z-index: 21; width: min(300px, calc(100% - 28px)); padding: 10px 11px; border: 1px solid #e4c7c4; border-radius: 7px; background: #fffafa; box-shadow: 0 12px 28px rgba(56,35,35,.14); display: flex; align-items: flex-start; gap: 12px; }
.action-confirm > div:first-child { min-width: 0; display: grid; gap: 3px; }
.action-confirm strong { color: #6e3633; font-size: 12px; }
.action-confirm span { color: #8a6663; font-size: 11px; line-height: 1.4; }
.action-confirm-buttons { flex: 0 0 auto; display: flex; align-items: center; gap: 4px; }
.action-confirm-buttons .secondary-button { min-height: 29px; padding: 0 8px; font-size: 11px; }
.danger { color: #b34b48; }
</style>
