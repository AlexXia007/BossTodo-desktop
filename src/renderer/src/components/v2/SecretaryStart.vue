<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { Sparkles, X } from 'lucide-vue-next'

const api = window.bosstodo
const key = 'bosstodo:local-welcome-dismissed'
const visible = ref(false)
let unsubscribe
onMounted(async () => {
  if (localStorage.getItem(key)) return
  const update = state => { visible.value = state.access?.guest === true && !localStorage.getItem(key) }
  unsubscribe = api.events.onCloudState(update)
  const initial = await api.cloud.state().catch(() => null)
  if (initial) update(initial)
})
onBeforeUnmount(() => unsubscribe?.())

function dismiss() {
  visible.value = false
  localStorage.setItem(key, '1')
}
</script>

<template>
  <aside v-if="visible" aria-label="开启 AI 秘书" class="secretary-start">
    <Sparkles :size="18" />
    <div><strong>把提醒交给 AI 秘书</strong><p>登录后，连接你常用的助手，试着说「一小时后开会」。</p></div>
    <button type="button" @click="api.windows.showSettings({ tab: 'account', section: 'sync' })">登录或注册</button>
    <button type="button" class="dismiss" title="先用本地清单" aria-label="先用本地清单" @click="dismiss"><X :size="15" /></button>
  </aside>
</template>

<style scoped>
.secretary-start { display: flex; align-items: center; gap: 10px; padding: 12px 16px; background: #f1f6ff; color: #285ba6; font-size: 13px; }
.secretary-start > svg { flex: none; }
.secretary-start div { flex: 1; }
.secretary-start p { margin: 3px 0 0; color: #506583; font-size: 12px; line-height: 1.5; }
.secretary-start button { background: #3164cb; border: none; border-radius: 5px; padding: 7px 11px; color: white; cursor: pointer; font: inherit; white-space: nowrap; }
.secretary-start .dismiss { padding: 5px; display: flex; color: #526883; background: transparent; }
.secretary-start button:hover { background: #2558ad; color: white; }
@container (max-width: 460px) { .secretary-start p, .secretary-start > svg { display: none; } }
</style>
