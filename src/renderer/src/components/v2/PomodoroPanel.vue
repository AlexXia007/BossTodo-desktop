<template>
  <section class="pomodoro-panel">
    <header>
      <div>
        <h1>番茄专注</h1>
        <p>{{ caption }}</p>
      </div>
      <div class="header-actions">
        <button class="icon-button" title="设置" type="button" @click="openSettings" aria-label="专注设置"><Settings :size="16" /></button>
        <button class="icon-button" title="迷你模式" type="button" @click="action('setDisplay', { display: 'mini' })"><PictureInPicture2 :size="16" /></button>
        <button class="icon-button" title="沉浸模式" type="button" @click="action('setDisplay', { display: 'immersive' })"><Maximize2 :size="16" /></button>
      </div>
    </header>

    <p v-if="state.audioError" role="alert" class="audio-error">{{ state.audioError }}</p>
    <div class="pomodoro-body">
      <div class="mode-switch">
        <button :class="{ active: state.clock === 'pomodoro' }" type="button" @click="switchClock('pomodoro')">番茄计时</button>
        <button :class="{ active: state.clock === 'stopwatch' }" type="button" @click="switchClock('stopwatch')">正计时</button>
      </div>
      <div class="focus-label">{{ phaseLabel }}</div>
      <div class="timer" :class="{ running: state.running, stopwatch: state.clock === 'stopwatch' }" :style="timerStyle">
        <span>{{ state.label }}</span>
      </div>
      <button class="start-button" type="button" @click="action('toggle', { taskId: store.pomodoroTaskId })">{{ state.running ? '暂停' : '开始' }}</button>
      <button v-if="canReset" class="text-button" type="button" @click="action('reset')">复位</button>
    </div>
  </section>

  <Teleport to="body">
    <div v-if="state.display === 'immersive'" class="immersive-layer">
      <div class="flip-board">
        <div v-for="(part, index) in flip" :key="index" class="flip-card"><span>{{ part }}</span></div>
      </div>
      <div class="immersive-caption">{{ immersiveCaption }}</div>
      <button class="immersive-pause" type="button" @click="action('toggle')">{{ state.running ? '暂停' : '开始' }}</button>
      <button class="text-button light" type="button" @click="action('setDisplay', { display: 'normal' })">退出沉浸</button>
    </div>

    <div v-if="state.prompt" class="overlay">
      <div class="dialog">
        <strong>{{ state.prompt.title }}</strong>
        <p>{{ state.prompt.message }}</p>
        <div v-if="state.prompt.type === 'switchClock'" class="dialog-actions">
          <button class="start-button" type="button" @click="confirmSwitchClock">确认切换</button>
          <button class="ghost-button" type="button" @click="action('dismissPrompt')">继续当前计时</button>
        </div>
        <div v-else-if="state.prompt.type === 'restAfterFocus'" class="dialog-actions">
          <button class="start-button" type="button" @click="action('startBreak', { kind: state.prompt.kind })">开始休息</button>
          <button class="ghost-button" type="button" @click="action('skipBreak')">跳过休息</button>
          <button class="text-button" type="button" @click="action('exit')">退出</button>
        </div>
        <div v-else class="dialog-actions">
          <button class="start-button" type="button" @click="action('startFocus')">开始下一个</button>
          <button class="ghost-button" type="button" @click="action('skipBreak')">跳过</button>
          <button class="text-button" type="button" @click="action('exit')">退出</button>
        </div>
      </div>
    </div>

  </Teleport>
</template>

<script setup>
import { computed } from 'vue'
import { Maximize2, PictureInPicture2, Settings } from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import { usePomodoro } from '@/composables/usePomodoro'
const store = useBossStore()
const { state, action } = usePomodoro()
const openSettings = () => window.bosstodo.windows.showSettings({ tab: 'focus' })
const activeTask = computed(() => store.tasks.find((task) => task.id === (state.taskId || store.pomodoroTaskId)) || null)
const caption = computed(() => {
  if (state.clock === 'stopwatch') return state.running ? '正计时进行中' : '从 00:00 开始累计'
  if (state.phase === 'shortBreak' || state.phase === 'longBreak') return '休息结束后会再问要不要开始下一个番茄'
  if (state.running) return activeTask.value ? ('正在专注：' + activeTask.value.title) : '专注进行中'
  return activeTask.value ? ('准备专注：' + activeTask.value.title) : '倒计时结束后会询问是否休息'
})
const phaseLabel = computed(() => {
  if (state.clock === 'stopwatch') return '正计时'
  if (state.phase === 'shortBreak') return '短休息'
  if (state.phase === 'longBreak') return '长休息'
  return '专注'
})
const immersiveCaption = computed(() => {
  if (state.clock === 'stopwatch') return state.running ? '正计时中' : '正计时'
  if (state.phase === 'shortBreak' || state.phase === 'longBreak') return '休息中'
  return state.running ? '专注中' : '专注'
})
const flip = computed(() => {
  const parts = String(state.label || '00:00').split(':')
  if (parts.length >= 3) return parts.slice(-3)
  return [parts[0] || '00', parts[1] || '00']
})
const canReset = computed(() => !state.running && (state.elapsed > 0 || (state.clock === 'pomodoro' && state.phase !== 'idle')))
const timerStyle = computed(() => {
  if (state.clock === 'stopwatch') return {}
  const angle = Math.max(0, Math.min(100, state.progress * 100))
  return { background: `conic-gradient(#376fe8 ${angle}%, #e8ebef ${angle}% 100%)` }
})

function switchClock(clock) {
  action('setClock', { clock })
}

function confirmSwitchClock() {
  const nextClock = state.prompt?.nextClock
  if (nextClock) action('setClock', { clock: nextClock, confirmed: true })
}

</script>

<style scoped>
.pomodoro-panel { height: 100%; background: #fff; color: #293341; position: relative; }
header { min-height: 80px; padding: 18px 24px 14px; border-bottom: 1px solid #e4e8ed; display: flex; justify-content: space-between; align-items: flex-start; }
.pomodoro-panel h1 { margin: 0; font-size: 21px; }
.pomodoro-panel p { margin: 6px 0 0; color: #667282; font-size: 12px; }
.pomodoro-panel .audio-error { padding: 0 24px; color: #923a34; }
.header-actions { display: flex; gap: 6px; }
.icon-button { width: 32px; height: 32px; border: 0; border-radius: 5px; background: #f0f2f5; color: #697584; display: grid; place-items: center; }
.icon-button:hover { color: #245fce; background: #edf3ff; }
.pomodoro-body { width: min(520px, calc(100% - 48px)); margin: 56px auto 0; text-align: center; }
.mode-switch { display: inline-flex; padding: 3px; border-radius: 7px; background: #f0f2f5; }
.mode-switch button { height: 32px; padding: 0 16px; border: 0; border-radius: 5px; background: transparent; color: #596371; font-size: 13px; }
.mode-switch button.active { background: #fff; color: #245fce; box-shadow: 0 1px 4px rgba(42,57,78,.12); }
.focus-label { margin-top: 42px; color: #667282; font-size: 13px; }
.timer { width: 260px; height: 260px; margin: 22px auto 8px; border-radius: 50%; display: grid; place-items: center; color: #364252; font-size: 52px; font-variant-numeric: tabular-nums; padding: 10px; }
.timer span { width: 100%; height: 100%; border-radius: 50%; background: #fff; display: grid; place-items: center; }
.timer.running { color: #245fce; }
.timer.stopwatch { background: repeating-conic-gradient(#cfd6de 0 1.5deg, transparent 1.5deg 6deg); }
.start-button { margin-top: 22px; min-width: 150px; height: 40px; border: 0; border-radius: 20px; background: #376fe8; color: #fff; font-size: 14px; }
.start-button:hover { background: #2f62cf; }
.text-button { border: 0; background: transparent; color: #7d8794; height: 32px; margin-top: 8px; }
</style>

<style scoped>
.immersive-layer { position: fixed; inset: 0; z-index: 320; background: #050608; color: #e8eaee; display: grid; place-content: center; justify-items: center; gap: 18px; }
.flip-board { display: flex; gap: 18px; }
.flip-card { width: 168px; height: 196px; border-radius: 18px; background: #2a2d33; color: #d5d8de; display: grid; place-items: center; font-size: 92px; font-weight: 600; box-shadow: inset 0 1px 0 rgba(255,255,255,.06); position: relative; }
.flip-card::after { content: ''; position: absolute; left: 0; right: 0; top: 50%; height: 1px; background: #1a1c20; }
.immersive-caption { color: #9aa1ab; font-size: 14px; }
.immersive-pause { min-width: 88px; height: 36px; border: 0; border-radius: 18px; background: #2a2d33; color: #e8eaee; }
.immersive-layer .text-button.light { color: #8b929c; }
.overlay { position: fixed; inset: 0; z-index: 330; background: rgba(32,40,52,.28); display: grid; place-items: center; }
.dialog { width: min(360px, calc(100% - 48px)); padding: 22px 22px 18px; border-radius: 12px; background: #fff; box-shadow: 0 16px 40px rgba(28,40,58,.18); text-align: center; color: #293341; }
.dialog strong { font-size: 18px; }
.dialog p { margin: 8px 0 18px; color: #7b8490; }
.dialog-actions { display: grid; gap: 8px; justify-items: center; }
.ghost-button { min-width: 150px; height: 38px; border: 1px solid #d5dce5; border-radius: 20px; background: #fff; color: #445160; }
</style>
