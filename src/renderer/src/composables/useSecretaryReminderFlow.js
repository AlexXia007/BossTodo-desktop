import { onBeforeUnmount, ref, watch } from 'vue'
import { reminderErrorMessage } from '@/utils/userError'
import { reminderReceipt } from '@/utils/reminder-receipt'

const FORM_ACTIONS = new Set(['asked_waiting', 'continue_waiting', 'defer', 'reschedule', 'reply_received', 'reject', 'record_feedback', 'skip_without_followup'])

export function useSecretaryReminderFlow({ api, reminder, onAdvance, onOpenTask }) {
  const step = ref('')
  const action = ref('')
  const draft = ref({})
  const busy = ref(false)
  const error = ref('')
  const receipt = ref(null)
  let saveTimer = null
  let advanceTimer = null
  let saveChain = Promise.resolve()

  watch(() => reminder.value?.id, () => {
    clearTimeout(saveTimer)
    clearTimeout(advanceTimer)
    const state = reminder.value?.interactionState || {}
    step.value = state.step || ''
    action.value = state.action || ''
    draft.value = state.draft && typeof state.draft === 'object' ? { ...state.draft } : {}
    busy.value = false
    error.value = ''
    receipt.value = null
  }, { immediate: true })

  function choose(next) {
    if (next.name === 'open_task') {
      onOpenTask(reminder.value.taskId)
      return
    }
    if (FORM_ACTIONS.has(next.name)) {
      action.value = next.name
      step.value = next.step
      draft.value = {}
      persistNow()
      return
    }
    execute(next.name, {})
  }

  function updateDraft(patch) {
    draft.value = { ...draft.value, ...patch }
    clearTimeout(saveTimer)
    saveTimer = setTimeout(persistNow, 40)
  }

  function persistNow() {
    clearTimeout(saveTimer)
    if (!reminder.value?.id || receipt.value) return saveChain
    const reminderId = reminder.value.id
    const interactionState = {
        step: step.value,
        action: action.value,
        draft: { ...draft.value }
    }
    const operation = saveChain.catch(() => {}).then(() => api.reminders.saveDraft(reminderId, interactionState))
    saveChain = operation
    operation.catch((exception) => {
      error.value = reminderErrorMessage(exception, reminder.value)
    })
    return operation
  }

  async function flush() {
    if (saveTimer) await persistNow().catch(() => {})
    else await saveChain.catch(() => {})
  }

  async function submit(payload) {
    if (busy.value) return
    await flush()
    await execute(action.value, payload)
  }

  async function execute(actionName, payload) {
    if (!reminder.value?.id || busy.value) return
    busy.value = true
    error.value = ''
    try {
      const currentId = reminder.value.id
      const result = await api.reminders.resolve(currentId, actionName, payload)
      let task = null
      try { task = await api.tasks.get(result.taskId || reminder.value.taskId) } catch { /* The saved result remains authoritative. */ }
      receipt.value = reminderReceipt(actionName, { ...payload, reminderId: currentId }, result, task)
      step.value = ''
      action.value = ''
      draft.value = {}
      advanceTimer = setTimeout(() => onAdvance(currentId, result), 1800)
    } catch (exception) {
      error.value = reminderErrorMessage(exception, reminder.value)
      busy.value = false
    }
  }

  function cancel() {
    step.value = ''
    action.value = ''
    draft.value = {}
    error.value = ''
    persistNow()
  }

  onBeforeUnmount(() => {
    if (saveTimer) persistNow()
    clearTimeout(advanceTimer)
  })

  return { step, action, draft, busy, error, receipt, choose, updateDraft, submit, cancel, flush }
}
