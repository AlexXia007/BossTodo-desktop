import { onBeforeUnmount, onMounted, reactive } from 'vue'

export function emptyPomodoroState() {
  return {
    clock: 'pomodoro',
    phase: 'idle',
    running: false,
    remaining: 50 * 60,
    elapsed: 0,
    displaySeconds: 50 * 60,
    label: '50:00',
    completedCount: 0,
    taskId: null,
    display: 'normal',
    prompt: null,
    settings: {
      focusMinutes: 50,
      shortBreakMinutes: 2,
      longBreakMinutes: 20,
      longBreakEvery: 4,
      autoStartNext: false,
      autoBreak: false,
      ambientSound: 'none',
      ambientVolume: 35
    },
    progress: 0
  }
}

let shared = null
let bindCount = 0
let unsub = null

function pomodoroApi() {
  return window.bosstodo && window.bosstodo.pomodoro ? window.bosstodo.pomodoro : null
}

export function usePomodoro() {
  if (!shared) {
    const state = reactive(emptyPomodoroState())

    async function refresh() {
      const api = pomodoroApi()
      if (!api || typeof api.get !== 'function') return state
      try {
        const snapshot = await api.get()
        if (snapshot && typeof snapshot === 'object') Object.assign(state, snapshot)
      } catch (error) {
        console.warn('[pomodoro] refresh failed', error)
      }
      return state
    }

    function action(name, payload = {}) {
      const api = pomodoroApi()
      if (!api || typeof api.action !== 'function') return Promise.resolve(state)
      return api.action(name, payload)
    }

    shared = { state, action, refresh }
  }

  onMounted(() => {
    bindCount += 1
    if (bindCount === 1 && window.bosstodo && window.bosstodo.events && typeof window.bosstodo.events.onPomodoro === 'function') {
      unsub = window.bosstodo.events.onPomodoro((snapshot) => {
        if (snapshot && typeof snapshot === 'object') Object.assign(shared.state, snapshot)
      })
      void shared.refresh()
    }
  })

  onBeforeUnmount(() => {
    bindCount = Math.max(0, bindCount - 1)
    if (bindCount === 0 && unsub) {
      unsub()
      unsub = null
    }
  })

  return shared
}
