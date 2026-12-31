<template>
  <aside class="app-rail" aria-label="应用导航">
    <nav class="rail-top" aria-label="应用切换">
      <div class="rail-brand-wrap">
        <button class="rail-brand" type="button" title="BossTodo" aria-label="打开任务管理" @click="choose('tasks')"><span>B</span></button>
        <button v-if="hasUpdate" class="rail-update" type="button" :title="updateHint" :aria-label="updateHint" data-testid="open-desktop-update" @click="openUpdate"><span aria-hidden="true" /></button>
      </div>
      <button v-for="item in primary" :key="item.id" class="rail-button" :class="{ active: store.section === item.id }" type="button" :title="railTitle(item)" :aria-label="railTitle(item)" :aria-current="store.section === item.id ? 'page' : undefined" @click="choose(item.id)">
        <component :is="item.icon" :size="19" :stroke-width="store.section === item.id ? 2.4 : 1.9" />
        <svg v-if="item.id === 'pomodoro' && focusActive" class="focus-ring" :class="{ ticking: pomodoro.running }" viewBox="0 0 40 40" aria-hidden="true">
          <circle class="focus-ring-track" cx="20" cy="20" r="17" />
          <g transform="rotate(-90 20 20)">
            <circle class="focus-ring-arc" cx="20" cy="20" r="17" :stroke-dasharray="ringCircumference" :stroke-dashoffset="ringOffset" />
            <g :transform="`rotate(${ringAngle} 20 20)`"><circle class="focus-ring-dot" cx="20" cy="3" r="2.4" /></g>
          </g>
        </svg>
      </button>
      <span class="rail-divider" />
      <button class="rail-button" :class="{ active: store.section === 'workbench' }" type="button" title="今日行动" aria-label="今日行动" :aria-current="store.section === 'workbench' ? 'page' : undefined" @click="openWorkbench"><Gauge :size="19" /></button>
      <button class="rail-button" :class="{ active: store.section === 'contacts' }" type="button" title="联系人" aria-label="联系人" :aria-current="store.section === 'contacts' ? 'page' : undefined" @click="openContacts"><ContactRound :size="19" /></button>
      <button class="rail-button" type="button" title="搜索任务" aria-label="搜索任务" data-testid="open-task-search" @click="openSearch"><Search :size="19" /></button>
    </nav>
    <div class="rail-bottom">
      <button class="rail-button" :class="{ syncing }" type="button" title="同步任务" :aria-label="syncing ? '正在同步' : '同步任务'" :aria-busy="syncing" @click="sync"><RefreshCw :size="18" /></button>
      <span v-if="syncMessage" class="sync-badge" :class="syncState" role="status">{{ syncMessage }}</span>
      <button class="rail-button" type="button" title="提醒通知" aria-label="提醒通知" @click="openWorkbench"><Bell :size="18" /></button>
      <button class="rail-button" type="button" title="更多设置" aria-label="打开更多设置" @click="openSettings"><Settings2 :size="18" /></button>
    </div>
  </aside>
</template>

<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Bell, CalendarDays, ContactRound, Gauge, ListTodo, RefreshCw, Search, Settings2, Timer } from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'
import { usePomodoro } from '@/composables/usePomodoro'

const store = useBossStore()
const api = window.bosstodo
const { state: pomodoro } = usePomodoro()
const syncing = ref(false)
const syncState = ref('')
const syncMessage = ref('')
let syncTimer = null
const updateState = ref({ status: 'idle', availableVersion: null })
const hasUpdate = computed(() => Boolean(updateState.value.availableVersion)
  && ['available', 'downloading', 'downloaded', 'installing'].includes(updateState.value.status))
const updateHint = computed(() => `新版本 ${updateState.value.availableVersion}${updateState.value.status === 'downloaded' ? ' 已下载，点击查看并安装' : ' 正在自动下载，点击查看'}`)
let unsubscribeUpdate = () => {}
onMounted(async () => {
  let revision = 0
  unsubscribeUpdate = api.events.onUpdateState((state) => { revision++; updateState.value = state })
  try {
    const state = await api.app.getUpdateState()
    if (!revision) updateState.value = state
  } catch { /* A later update event can refresh the indicator. */ }
})
function openUpdate() { api.windows.showSettings({ tab: 'general', section: 'update' }) }
const primary = [
  { id: 'tasks', label: '任务', icon: ListTodo },
  { id: 'calendar', label: '日历', icon: CalendarDays },
  { id: 'pomodoro', label: '番茄时间', icon: Timer }
]
// A thin ring around the timer icon: one full loop is one focus phase, the dot sits at the
// remaining-time end and ticks once per second while the clock runs.
const RING_RADIUS = 17
const ringCircumference = 2 * Math.PI * RING_RADIUS
const focusActive = computed(() => pomodoro.phase !== 'idle'
  && (pomodoro.running || pomodoro.elapsed > 0 || Number(pomodoro.progress || 0) > 0))
const remainingRatio = computed(() => (pomodoro.clock === 'stopwatch' ? 1 : Math.min(1, Math.max(0, 1 - Number(pomodoro.progress || 0)))))
const ringOffset = computed(() => ringCircumference * (1 - remainingRatio.value))
const ringAngle = computed(() => 360 * remainingRatio.value)
function clockLabel(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0))
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, '0')}`
}
function railTitle(item) {
  if (item.id !== 'pomodoro' || !focusActive.value) return item.label
  if (pomodoro.clock === 'stopwatch') return `番茄时间 · 已专注 ${clockLabel(pomodoro.elapsed)}${pomodoro.running ? '' : '（已暂停）'}`
  return `番茄时间 · 剩余 ${clockLabel(pomodoro.remaining)}${pomodoro.running ? '' : '（已暂停）'}`
}

function choose(section) {
  store.section = section
  store.selectedTaskId = null
}
function openWorkbench() {
  store.section = 'workbench'
  store.selectedTaskId = null
}
function openContacts() {
  store.section = 'contacts'
  store.selectedTaskId = null
}
function openSearch() {
  store.openGlobalSearch()
}
async function sync() {
  if (syncing.value) return
  syncing.value = true
  syncState.value = 'working'
  syncMessage.value = '同步中'
  try {
    await api.cloud.sync()
    await store.load()
    syncState.value = 'success'
    syncMessage.value = '已同步'
  } catch {
    await store.load().catch(() => {})
    syncState.value = 'error'
    syncMessage.value = '同步失败'
  } finally {
    syncing.value = false
    window.clearTimeout(syncTimer)
    syncTimer = window.setTimeout(() => { syncMessage.value = '' }, 2200)
  }
}
function openSettings() {
  api.windows.showSettings()
}
onBeforeUnmount(() => {
  window.clearTimeout(syncTimer)
  unsubscribeUpdate()
})
</script>

<style scoped>
.app-rail { width: 60px; min-width: 60px; height: 100%; padding: 14px 9px 12px; border-right: 1px solid #dfe3e8; background: #f0f2f5; color: #687382; display: flex; flex-direction: column; justify-content: space-between; position: relative; z-index: 3; }
.rail-brand-wrap { position: relative; margin-bottom: 9px; }
.rail-update { position: absolute; top: -7px; right: -7px; width: 24px; height: 24px; padding: 0; border: 0; background: transparent; display: grid; place-items: center; cursor: pointer; }
.rail-update span { width: 10px; height: 10px; border: 2px solid #f0f2f5; border-radius: 50%; background: #d9483f; box-shadow: 0 0 0 1px #d9483f; }
.rail-update:focus-visible { outline: 2px solid #376fe8; border-radius: 5px; }
.rail-top, .rail-bottom { display: grid; justify-items: center; gap: 9px; }
.rail-brand, .rail-button { width: 40px; height: 40px; border: 0; border-radius: 9px; background: transparent; color: inherit; display: grid; place-items: center; cursor: pointer; }
.rail-button { position: relative; }
.focus-ring { position: absolute; inset: 0; width: 100%; height: 100%; pointer-events: none; overflow: visible; }
.focus-ring-track { fill: none; stroke: #d6deea; stroke-width: 2; }
.focus-ring-arc { fill: none; stroke: #376fe8; stroke-width: 2; stroke-linecap: round; transition: stroke-dashoffset .6s linear; }
.focus-ring-dot { fill: #376fe8; stroke: #fff; stroke-width: 1; transform-box: fill-box; transform-origin: center; }
.focus-ring.ticking .focus-ring-dot { animation: rail-dot-tick 1s steps(1, end) infinite; }
@keyframes rail-dot-tick { 0% { transform: scale(1); } 12% { transform: scale(1.45); } 24% { transform: scale(1); } 100% { transform: scale(1); } }
.rail-brand { border-radius: 11px; background: #376fe8; color: #fff; box-shadow: 0 3px 8px rgba(55,111,232,.22); }
.rail-brand span { font-size: 17px; font-weight: 800; }
.rail-divider { width: 28px; height: 1px; margin: 3px 0; background: #d9dee5; }
.rail-button:hover { background: #e1e5eb; color: #2f66d6; }
.rail-button.syncing :deep(svg) { animation: rail-spin .8s linear infinite; }
.sync-badge { position: absolute; right: 8px; bottom: 139px; padding: 3px 6px; border-radius: 5px; color: #fff; background: #376fe8; font-size: 10px; box-shadow: 0 3px 9px rgba(37, 65, 112, .22); white-space: nowrap; }
.sync-badge.success { background: #2f8065; }
.sync-badge.error { background: #b74d45; }
@keyframes rail-spin { to { transform: rotate(360deg); } }
.rail-button.active { background: #fff; color: #245fce; box-shadow: 0 1px 4px rgba(42,57,78,.13); }
</style>
