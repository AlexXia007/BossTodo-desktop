<template>
  <section class="briefing">
    <div v-if="copy.goal || copy.reason" class="reminder-summary">
      <p v-if="copy.goal" class="goal">{{ copy.goal }}</p>
      <p v-if="copy.reason" class="reason">{{ copy.reason }}</p>
    </div>
    <details v-if="hasDetails" class="supporting-details">
      <summary>相关资料<ChevronDown :size="14" /></summary>
      <template v-if="reminder.detailMode === 'checklist' && reminder.detailItems?.length">
        <ul class="checklist" aria-label="任务清单">
          <li v-for="item in reminder.detailItems" :key="item.id" :class="{ done: item.done }">
            <CheckSquare v-if="item.done" :size="15" aria-label="已完成" />
            <Square v-else :size="15" aria-label="未完成" /><span>{{ item.text }}</span>
          </li>
        </ul>
      </template>
      <p v-else class="task-detail">{{ reminder.detail }}</p>
    </details>
    <slot />
    <div class="actions">
      <button v-for="action in visibleActions" :key="action.name" :class="[action.tone, { compact: action.tone !== 'primary' }]"
        :disabled="disabled" type="button" @click="$emit('action', action)">
        <template v-if="action.tone === 'primary'">
          <Play v-if="action.name === 'start'" :size="16" />
          <MessageCircle v-else-if="['asked_waiting', 'reply_received'].includes(action.name)" :size="16" />
          <Check v-else :size="16" />
        </template>
        <span>{{ action.label }}</span>
      </button>
      <details v-if="moreActions.length" class="more-actions">
        <summary aria-label="更多操作" :aria-disabled="disabled"><MoreHorizontal :size="19" /></summary>
        <div class="overflow-menu" role="group" aria-label="其他处理方式">
          <button v-for="action in moreActions" :key="action.name" type="button" :disabled="disabled"
            @click="chooseMore(action, $event)">{{ action.label }}</button>
        </div>
      </details>
    </div>
  </section>
</template>

<script setup>
import { computed } from 'vue'
import { Check, CheckSquare, ChevronDown, MessageCircle, MoreHorizontal, Play, Square } from 'lucide-vue-next'
import { reminderActions } from './reminder-presenter'
const props = defineProps({
  reminder: { type: Object, required: true },
  copy: { type: Object, required: true },
  disabled: { type: Boolean, default: false }
})
const emit = defineEmits(['action'])
const blockedActions = new Set(['start', 'complete', 'result_received', 'asked_waiting', 'reply_received', 'accept', 'reject', 'meeting_ready', 'open_task'])
const actions = computed(() => reminderActions(props.reminder)
  .filter(action => !props.reminder.isLocked || !blockedActions.has(action.name)))
// Primary and secondary actions stay on the surface; quieter ones live in the overflow menu.
const visibleActions = computed(() => actions.value.filter((action) => action.tone !== 'quiet').slice(0, 4))
const moreActions = computed(() => actions.value.filter((action) => !visibleActions.value.includes(action)))
const hasDetails = computed(() => props.reminder.detailMode === 'checklist'
  ? props.reminder.detailItems?.length : props.reminder.detail?.trim())
function chooseMore(action, event) {
  event.currentTarget.closest('details').open = false
  emit('action', action)
}
</script>

<style scoped>
.briefing { display: grid; gap: 18px; }
p, ul { margin: 0; }
.reminder-summary { display: grid; gap: 7px; }
.goal { color: #34445b; font-size: 15px; line-height: 1.65; overflow-wrap: anywhere; white-space: pre-line; }
.reason { color: #647287; font-size: 13px; line-height: 1.65; overflow-wrap: anywhere; white-space: pre-line; }
.supporting-details { border-top: 1px solid #edf0f5; padding-top: 10px; }
.supporting-details summary { display: flex; gap: 5px; width: fit-content; color: #647287; font-size: 12px; cursor: pointer; list-style: none; min-height: 30px; align-items: center; }
.supporting-details[open] summary svg { transform: rotate(180deg); }
.task-detail, .checklist { margin-top: 8px; color: #556478; font-size: 13px; line-height: 1.7; overflow-wrap: anywhere; white-space: pre-line; }
.checklist { list-style: none; padding: 0; display: grid; gap: 7px; }
.checklist li { display: flex; gap: 9px; align-items: flex-start; }
.checklist svg { flex: none; margin-top: 3px; color: #7c8ba0; }
.done span { text-decoration: line-through; color: #7c8ba0; }
.actions { position: sticky; bottom: 0; display: flex; align-items: stretch; gap: 8px; padding: 14px 0 18px; background: #fff; border-top: 1px solid #e3e9f2; }
.actions > button { flex: 1; min-width: 0; min-height: 42px; padding: 8px 12px; display: flex; justify-content: center; align-items: center; gap: 7px; border-radius: 9px; border: 1px solid #d7e0ed; color: #475b76; background: #fff; font-size: 13px; font-weight: 600; line-height: 1.45; }
.actions > button svg { flex: none; }
.actions > button.primary { background: #3569cf; border-color: #3569cf; color: white; }
.actions > button.compact { font-weight: 500; }
.actions > button:hover:not(:disabled) { background: #f3f6fc; border-color: #a7bde4; }
.actions > button.primary:hover:not(:disabled) { background: #2c5bb7; border-color: #2c5bb7; }
button:disabled { opacity: .55; }
.more-actions { position: relative; flex: none; align-self: stretch; }
.more-actions > summary { display: grid; place-items: center; width: 40px; min-height: 42px; height: 100%; list-style: none; cursor: pointer; border: 1px solid #d7e0ed; border-radius: 9px; color: #647287; }
.more-actions > summary[aria-disabled=true] { pointer-events: none; opacity: .55; }
.more-actions[open] > summary, .more-actions > summary:hover { background: #f3f6fc; }
.overflow-menu { position: absolute; right: 0; bottom: calc(100% + 7px); z-index: 2; min-width: 170px; padding: 5px; border: 1px solid #dce4f0; border-radius: 10px; background: white; box-shadow: 0 8px 24px rgba(34,56,91,.13); }
.overflow-menu button { width: 100%; min-height: 40px; border: 0; padding: 8px 12px; text-align: left; font-size: 13px; background: white; color: #3c4d65; border-radius: 6px; }
.overflow-menu button:hover { background: #f0f4fb; }
summary:focus-visible, button:focus-visible { outline: 2px solid #3569cf; outline-offset: 3px; }
@media (max-width: 370px) { .actions > button { padding: 8px; gap: 5px; font-size: 12px; } }
</style>
