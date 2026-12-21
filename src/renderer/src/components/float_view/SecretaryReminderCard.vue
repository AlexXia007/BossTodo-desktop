<template>
  <section class="briefing">
    <template v-if="reminder.detailMode === 'checklist' && reminder.detailItems?.length">
      <ul class="checklist" aria-label="任务清单">
        <li v-for="item in reminder.detailItems.slice(0, 3)" :key="item.id" :class="{ done: item.done }">
          <CheckSquare v-if="item.done" :size="15" aria-label="已完成" />
          <Square v-else :size="15" aria-label="未完成" />
          <span>{{ item.text }}</span>
        </li>
      </ul>
      <small v-if="reminder.detailItems.length > 3" class="more-items">另有 {{ reminder.detailItems.length - 3 }} 项</small>
    </template>
    <p v-else-if="reminder.detail?.trim()" class="task-detail">{{ reminder.detail }}</p>
    <p v-if="copy.goal" class="goal"><strong>本次目标</strong><span>{{ copy.goal }}</span></p>
    <p v-if="copy.reason" class="reason">{{ copy.reason }}</p>
    <slot />
    <div class="actions">
      <button
        v-for="action in actions"
        :key="action.name"
        :class="action.tone"
        :disabled="disabled"
        type="button"
        @click="$emit('action', action)"
      >
        <Play v-if="action.name === 'start'" :size="15" />
        <ExternalLink v-else-if="action.name === 'open_task'" :size="15" />
        <Clock3 v-else-if="action.name === 'defer' || action.name === 'continue_waiting' || action.name === 'skip_without_followup'" :size="15" />
        <Check v-else :size="15" />
        {{ action.label }}
      </button>
    </div>
  </section>
</template>

<script setup>
import { computed } from 'vue'
import { Check, CheckSquare, Clock3, ExternalLink, Play, Square } from 'lucide-vue-next'
import { reminderActions } from './reminder-presenter'

const props = defineProps({
  reminder: { type: Object, required: true },
  copy: { type: Object, required: true },
  disabled: { type: Boolean, default: false }
})

defineEmits(['action'])

const blockedActions = new Set(['start', 'complete', 'result_received', 'asked_waiting', 'reply_received', 'accept', 'reject', 'meeting_ready', 'open_task'])
const actions = computed(() => reminderActions(props.reminder)
  .filter((action) => !props.reminder.isLocked || !blockedActions.has(action.name)))
</script>

<style scoped>
.briefing { display: grid; gap: 12px; }
p, ul { margin: 0; }
.task-detail, .goal span, .reason, li span { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 3; overflow: hidden; overflow-wrap: anywhere; white-space: pre-line; }
.task-detail, .checklist { color: #465467; font-size: 14px; line-height: 1.55; }
.checklist { padding: 0; list-style: none; display: grid; gap: 5px; }
.checklist li { display: flex; align-items: baseline; gap: 8px; }
.checklist svg { flex: none; align-self: flex-start; margin-top: 3px; color: #758398; }
li span, .reason { -webkit-line-clamp: 2; }
.done span { text-decoration: line-through; color: #647284; }
.more-items { margin-top: -7px; color: #647284; font-size: 11px; }
.goal { padding-left: 10px; border-left: 2px solid #76a593; color: #35493f; font-size: 13px; line-height: 1.6; }
.goal strong { display: block; font-size: 11px; font-weight: 600; color: #466a5b; }
.reason { color: #606e80; font-size: 12px; line-height: 1.5; }
.actions { position: sticky; bottom: 0; display: flex; flex-wrap: wrap; gap: 6px; border-top: 1px solid #e3e8ef; padding: 12px 0; background: #fff; }
button { min-height: 38px; border: 1px solid #d3dce8; border-radius: 5px; padding: 0 14px; display: inline-flex; align-items: center; gap: 6px; color: #465467; background: #fff; font-size: 12px; }
button:hover:not(:disabled) { background: #edf3ff; border-color: #a9bee9; }
button.primary { color: #fff; background: #3569cf; border-color: #3569cf; }
button.primary:hover:not(:disabled) { background: #2d5ebc; }
button.quiet { color: #526075; background: transparent; border: 1px solid #d3dce8; }
button:focus-visible { outline: 2px solid #7a9eea; outline-offset: 2px; }
button:disabled { opacity: .55; }
</style>
