<template>
  <div v-if="mini" class="mini-timer" :class="{ dragging }" @mousedown="start">
    <button class="mini-toggle" type="button" :title="state.running ? '暂停' : '开始'" @mousedown.stop @click.stop="action('toggle')">
      <Pause v-if="state.running" :size="16" />
      <Play v-else :size="16" />
    </button>
    <div class="mini-copy">
      <small>{{ miniLabel }}</small>
      <strong>{{ state.label }}</strong>
    </div>
    <button class="mini-more" type="button" title="退出迷你" @mousedown.stop @click.stop="exitMini"><X :size="14" /></button>
  </div>
  <button v-else ref="icon" class="floating-icon" :class="{ dragging }" @mousedown="start" @click.stop="handleClick" @dblclick.stop.prevent="openTaskManager">
    <img class="floating-mark" src="/icon-3.png" alt="" draggable="false"><small v-if="count">{{ count > 99 ? '99+' : count }}</small>
  </button>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Pause, Play, X } from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import { usePomodoro } from '@/composables/usePomodoro'

const api = window.bosstodo
const store = useBossStore()
const { state, action } = usePomodoro()
const icon = ref(null)
const dragging = ref(false)
let clickTimer = null
const count = computed(() => store.counts.doing || store.counts.today || 0)
const mini = computed(() => state.display === 'mini')
const miniLabel = computed(() => {
  if (state.clock === 'stopwatch') return '正计时'
  if (state.phase === 'shortBreak' || state.phase === 'longBreak') return '休息'
  return '专注'
})
onMounted(async () => {
  await store.load({ keepSelection: false })
  store.listen()
})
onBeforeUnmount(() => window.clearTimeout(clickTimer))

function exitMini() {
  action('setDisplay', { display: 'normal' })
}

function openTaskManager() {
  window.clearTimeout(clickTimer)
  clickTimer = null
  api.windows.showTaskManager({ timeFilter: 'today' })
}

function handleClick(event) {
  if (event.detail >= 2) openTaskManager()
}

function start(event) {
  if (event.button !== 0) return
  const origin = { x: event.screenX, y: event.screenY }
  let windowOrigin = null
  let moved = false
  api.drag.getWindowPosition().then((value) => { windowOrigin = value })
  const move = (next) => {
    if (!windowOrigin) return
    const dx = next.screenX - origin.x
    const dy = next.screenY - origin.y
    if (Math.hypot(dx, dy) > 4) moved = true
    if (!moved) return
    dragging.value = true
    api.drag.dragWindow({ x: windowOrigin.x + dx, y: windowOrigin.y + dy })
  }
  const up = async () => {
    document.removeEventListener('mousemove', move)
    document.removeEventListener('mouseup', up)
    dragging.value = false
    if (moved) await api.drag.endDrag()
    else if (!mini.value) {
      window.clearTimeout(clickTimer)
      clickTimer = window.setTimeout(() => {
        clickTimer = null
        void api.windows.showTaskPanel({ mode: 'tasks' })
      }, 220)
    }
  }
  document.addEventListener('mousemove', move)
  document.addEventListener('mouseup', up)
}
</script>

<style scoped>
/* The square logo fills the whole entry with no frame around it. The floating
   window stays opaque on purpose (a transparent one can lose its content on
   some Windows desktops), so the gradient only peeks through the logo's own
   rounded corners and matches the logo edges. The count badge is an overlay
   pinned to the window corner, so it never takes space away from the logo. */
.floating-icon { pointer-events: auto !important; -webkit-app-region: no-drag; width: 100%; height: 100%; margin: 0; padding: 0; border: 0; background: linear-gradient(135deg, #1d59fe, #123ca6) !important; color: #fff !important; display: grid; place-items: center; position: relative; opacity: 1 !important; }
.floating-icon img { width: 100%; height: 100%; display: block; pointer-events: none; user-select: none; -webkit-user-drag: none; }
.floating-icon small { position: absolute; right: 0; top: 0; z-index: 1; box-sizing: border-box; min-width: 17px; height: 17px; padding: 0 4px; border: 1.5px solid #fff; border-radius: 9px; background: #d9483f; color: #fff; display: grid; place-items: center; font-size: 9.5px; font-weight: 700; line-height: 1; font-variant-numeric: tabular-nums; box-shadow: 0 1px 3px rgba(16,24,48,.28); }
.mini-timer { cursor: grab; user-select: none; }
.mini-timer.dragging { cursor: grabbing; }
.mini-timer { pointer-events: auto; box-sizing: border-box; width: 100%; height: 100%; min-width: 0; min-height: 0; padding: 0 8px 0 6px; border-radius: 14px; background: #f4f6f8; color: #2d3642; box-shadow: 0 10px 24px rgba(28,40,58,.18); display: grid; grid-template-columns: 36px minmax(0, 1fr) 28px; align-items: center; gap: 6px; overflow: hidden; }
.mini-toggle { width: 34px; height: 34px; border: 0; border-radius: 50%; background: #376fe8; color: #fff; display: grid; place-items: center; }
.mini-copy { display: grid; gap: 1px; min-width: 0; }
.mini-copy small { color: #8a929d; font-size: 11px; }
.mini-copy strong { font-size: 16px; font-variant-numeric: tabular-nums; line-height: 1.1; }
.mini-more { width: 28px; height: 28px; border: 0; border-radius: 6px; background: transparent; color: #7b838f; display: grid; place-items: center; }
</style>
