<template>
  <aside class="app-rail" aria-label="应用导航">
    <nav class="rail-top" aria-label="应用切换">
      <button class="rail-brand" type="button" title="BossTodo" aria-label="打开任务管理" @click="choose('tasks')"><span>B</span></button>
      <button v-for="item in primary" :key="item.id" class="rail-button" :class="{ active: store.section === item.id }" type="button" :title="item.label" :aria-label="item.label" :aria-current="store.section === item.id ? 'page' : undefined" @click="choose(item.id)">
        <component :is="item.icon" :size="19" :stroke-width="store.section === item.id ? 2.4 : 1.9" />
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
import { onBeforeUnmount, ref } from 'vue'
import { Bell, CalendarDays, ContactRound, Gauge, ListTodo, RefreshCw, Search, Settings2, Timer } from 'lucide-vue-next'
import { useBossStore } from '@/store/bossStore'

const store = useBossStore()
const api = window.bosstodo
const syncing = ref(false)
const syncState = ref('')
const syncMessage = ref('')
let syncTimer = null
const primary = [
  { id: 'tasks', label: '任务', icon: ListTodo },
  { id: 'calendar', label: '日历', icon: CalendarDays },
  { id: 'pomodoro', label: '番茄时间', icon: Timer }
]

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
})
</script>

<style scoped>
.app-rail { width: 68px; min-width: 68px; height: 100%; padding: 14px 10px 12px; border-right: 1px solid #dfe3e8; background: #f0f2f5; color: #687382; display: flex; flex-direction: column; justify-content: space-between; position: relative; z-index: 3; }
.rail-top, .rail-bottom { display: grid; justify-items: center; gap: 9px; }
.rail-brand, .rail-button { width: 40px; height: 40px; border: 0; border-radius: 9px; background: transparent; color: inherit; display: grid; place-items: center; cursor: pointer; }
.rail-brand { margin-bottom: 9px; border-radius: 11px; background: #376fe8; color: #fff; box-shadow: 0 3px 8px rgba(55,111,232,.22); }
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
