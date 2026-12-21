<script setup>
import { computed, onBeforeUnmount, onMounted, shallowRef, watch } from 'vue'
import { refreshUserAddress } from '@/composables/userAddress'
import { useRoute } from 'vue-router'
import { LogIn, Minus, X } from 'lucide-vue-next'
import AccountSignIn from './AccountSignIn.vue'

const route = useRoute()
const state = shallowRef(null)
const error = shallowRef('')
// 悬浮入口是桌面级入口，不能因为云端登录失效就被登录占位页替换；
// 任务管理仍然继续受账号边界保护。
const allowed = computed(() => route.path === '/' || route.path === '/settings' || state.value?.access?.allowed === true)
const compact = computed(() => route.path !== '/task-manager')
const api = window.bosstodo
let unsubscribe
let unsubscribeAddress
const accessibleProfile = computed(() => state.value?.access?.allowed ? state.value.activeId : null)
watch(accessibleProfile, id => { void refreshUserAddress(id) })
let active = true
async function refresh() {
  error.value = ''
  try { const value = await api.cloud.state(); if (active) state.value = value } catch {
    if (active) error.value = '暂时无法读取账号，请重试'
  }
}
onMounted(() => {
  unsubscribeAddress = api.events.onUserAddressChanged(() => { void refreshUserAddress(accessibleProfile.value) })
  unsubscribe = api.events.onCloudState(value => { state.value = value })
  void refresh()
})
onBeforeUnmount(() => { active = false; unsubscribe?.(); unsubscribeAddress?.() })
</script>

<template>
  <slot v-if="allowed" />
  <button v-else-if="compact" class="compact-sign-in" title="登录 BossTodo" aria-label="登录 BossTodo" @click="api.windows.showTaskManager()"><LogIn :size="20" /></button>
  <section v-else class="account-boundary" aria-label="登录 BossTodo">
    <header class="account-titlebar"><strong>BossTodo</strong><div>
      <button title="最小化" @click="api.windows.minimize('taskManager')"><Minus :size="17" /></button>
      <button title="关闭" @click="api.windows.close('taskManager')"><X :size="17" /></button>
    </div></header>
    <main class="account-content">
      <p v-if="error" role="alert">{{ error }} <button class="retry" @click="refresh">重试</button></p>
      <p v-else-if="!state" role="status">正在读取账号…</p>
      <AccountSignIn v-else :reason="state.access?.reason" />
    </main>
  </section>
</template>

<style scoped>
.account-boundary { height: 100vh; background: #fafbfc; color: #303640; letter-spacing: 0; }
.account-titlebar { height: 44px; display: flex; align-items: center; justify-content: space-between; padding-left: 20px; background: #fff; border-bottom: 1px solid #e5e9ee; -webkit-app-region: drag; }
.account-titlebar strong { font-size: 13px; font-weight: 600; }
.account-titlebar > div { display: flex; height: 100%; }
.account-titlebar button { width: 44px; border: 0; background: transparent; color: #687486; display: grid; place-items: center; -webkit-app-region: no-drag; }
.account-titlebar button:hover { background: #edf1f5; }
.account-titlebar button:last-child:hover { background: #bb4540; color: white; }
.account-content { width: min(440px, calc(100% - 48px)); margin: 0 auto; padding: 64px 0 32px; max-height: calc(100vh - 44px); overflow-y: auto; }
.retry { border: 0; background: transparent; color: #376fe8; cursor: pointer; }
.compact-sign-in { width: 100%; height: 100vh; display: grid; place-items: center; border: 0; color: #376fe8; background: #f5f7fa; cursor: pointer; }
button:focus-visible { outline: 2px solid #7a9eea; outline-offset: -3px; }
</style>
