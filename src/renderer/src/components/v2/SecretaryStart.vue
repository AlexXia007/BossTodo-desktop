<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Check, Copy, ExternalLink, LogIn, RefreshCw } from 'lucide-vue-next'
import { agentScopeLabels, useAgentConnections } from '@/composables/useAgentConnections'

const api = window.bosstodo
const key = 'bosstodo:local-welcome-dismissed'
const visible = ref(false)
const cloudState = ref(null)
const setupText = ref('')
let unsubscribe
const signedIn = computed(() => Boolean(cloudState.value?.profiles?.some(profile =>
  profile.id === cloudState.value.activeId && profile.signedIn)))

const {
  pairing, busy, saving, error, notice, scopes, connected,
  refresh, startPairing, cancelPairing, copyPairing
} = useAgentConnections({ onConnected: () => { notice.value = '你的 AI 秘书已就位。' } })

function dismiss() {
  visible.value = false
  localStorage.setItem(key, '1')
}

function login() {
  void api.windows.showSettings({ tab: 'account', section: 'sync' })
}

async function updateState(state) {
  cloudState.value = state
  if (localStorage.getItem(key)) {
    visible.value = false
    return
  }
  if (!signedIn.value) {
    if (!state.access?.guest) {
      visible.value = false
      return
    }
    try {
      const snapshot = await api.snapshot()
      if (snapshot.tasks.length) {
        visible.value = false
        return
      }
    } catch {
      visible.value = false
      return
    }
    visible.value = true
    return
  }
  await refresh()
  visible.value = !connected.value
}

async function copyAgain() {
  if (!await copyPairing()) setupText.value = pairing.value?.setupInstructions || ''
}

function openManual() {
  void api.app.openExternal('https://github.com/AlexXia007/BossTodo-desktop/blob/bosstodo/docs/AGENT-INSTALL.md')
}

onMounted(async () => {
  unsubscribe = api.events.onCloudState(updateState)
  const state = await api.cloud.state().catch(() => null)
  if (state) await updateState(state)
})
onBeforeUnmount(() => unsubscribe?.())
</script>

<template>
  <div v-if="visible" class="secretary-onboarding" role="dialog" aria-modal="true" :aria-label="signedIn ? '连接我的 AI 秘书' : '欢迎使用 BossTodo'">
    <section v-if="!signedIn" class="welcome-panel">
      <img class="brand-mark" src="/icon-3.png" alt="" />
      <h1>欢迎使用 BossTodo</h1>
      <p>AI 时代的待办清单，让你常用的 AI 成为私人秘书。</p>
      <button class="primary" type="button" @click="login"><LogIn :size="17" />登录 / 注册</button>
      <button class="text-button" type="button" @click="dismiss">暂时使用本地清单</button>
    </section>

    <section v-else-if="pairing?.status === 'consumed'" class="welcome-panel" aria-label="AI 秘书已就位">
      <span class="success-icon"><Check :size="30" /></span>
      <h1>你的 AI 秘书已就位</h1>
      <p>现在就试着对它说：</p>
      <blockquote>“一个小时以后我要开会，提前提醒我准备。”</blockquote>
      <button class="primary" type="button" @click="dismiss">开始使用 BossTodo</button>
    </section>

    <section v-else class="welcome-panel" aria-label="连接你的 AI 秘书">
      <h1>{{ pairing?.status === 'pending' ? '正在等待你的 AI 助手连接……' : '连接你的 AI 秘书' }}</h1>
      <p v-if="pairing?.status === 'pending'">配对有效期 10 分钟。连接成功后会自动继续。</p>
      <p v-else>支持 Codex、Claude Code、WorkBuddy 等兼容助手。</p>

      <template v-if="pairing?.status === 'pending'">
        <div class="waiting-steps" aria-label="连接进度">
          <span class="done"><Check :size="15" />指令已复制</span>
          <span :class="{ active: !error }"><RefreshCw :size="15" />等待助手连接</span>
          <span>验证后即可使用</span>
        </div>
        <button class="primary" type="button" :disabled="saving" @click="copyAgain"><Copy :size="17" />重新复制</button>
        <button class="text-button" type="button" :disabled="saving" @click="cancelPairing">取消配对</button>
      </template>
      <template v-else>
        <p class="action-hint">将复制的内容发送给你的 AI 助手，它会帮你完成接入。</p>
        <button class="primary" type="button" :disabled="saving || busy" @click="startPairing()">
          <Copy :size="17" />{{ saving ? '正在准备配对' : '一键复制给 AI' }}
        </button>
        <div class="secondary-actions">
          <details class="permissions">
            <summary>自定义权限</summary>
            <label v-for="(label, scope) in agentScopeLabels" :key="scope">
              <input v-model="scopes" type="checkbox" :value="scope" :disabled="saving" />{{ label }}
            </label>
          </details>
          <button class="text-button" type="button" @click="openManual"><ExternalLink :size="14" />手动安装</button>
          <button class="text-button" type="button" @click="dismiss">稍后设置</button>
        </div>
      </template>
    </section>

    <p v-if="error" class="feedback error" role="alert">{{ error }}</p>
    <p v-if="notice && pairing?.status !== 'consumed'" class="feedback success" role="status">{{ notice }}</p>
    <details v-if="setupText" class="copy-fallback">
      <summary>自动复制失败，手动复制配对指令</summary>
      <textarea :value="setupText" readonly rows="8" aria-label="配对指令" />
    </details>
  </div>
</template>

<style scoped>
.secretary-onboarding { position: fixed; inset: 0; z-index: 100; display: grid; place-content: center; gap: 12px; overflow: auto; padding: 32px 20px; background: #f5f7f6; color: #26332f; letter-spacing: 0; }
.welcome-panel { display: flex; flex-direction: column; align-items: center; width: min(100%, 520px); padding: 36px 40px; box-sizing: border-box; text-align: center; background: #fff; border: 1px solid #dce5e1; border-radius: 8px; }
.brand-mark { width: 64px; height: 64px; object-fit: contain; margin-bottom: 16px; }
h1 { margin: 0; font-size: 25px; line-height: 1.35; font-weight: 650; }
p { margin: 12px 0 20px; color: #60716b; font-size: 14px; line-height: 1.65; }
.welcome-panel > .primary { margin-top: 4px; }
button { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 40px; padding: 9px 16px; box-sizing: border-box; border: 1px solid transparent; border-radius: 5px; font: inherit; cursor: pointer; }
.primary { border-color: #256b55; background: #256b55; color: #fff; }
.primary:hover { background: #185440; }
.text-button { margin-top: 10px; border: 0; background: transparent; color: #5b6d66; font-size: 13px; }
.text-button:hover { color: #185440; background: #edf4f1; }
.action-hint { max-width: 390px; margin-bottom: 16px; }
.secondary-actions { display: flex; align-items: flex-start; justify-content: center; flex-wrap: wrap; gap: 2px 10px; margin-top: 8px; }
.permissions { position: relative; text-align: left; }
.permissions summary { padding: 10px 4px; cursor: pointer; color: #5b6d66; font-size: 13px; }
.permissions[open] summary { color: #185440; }
.permissions > label { position: absolute; z-index: 2; right: 0; display: flex; align-items: center; gap: 7px; width: 170px; padding: 9px 12px; box-sizing: border-box; border: 1px solid #d3dfda; background: #fff; color: #42564e; font-size: 12px; }
.permissions > label:nth-of-type(1) { top: 40px; }
.permissions > label:nth-of-type(2) { top: 80px; }
.permissions > label:nth-of-type(3) { top: 120px; }
.permissions > label:nth-of-type(4) { top: 160px; }
.permissions > label:nth-of-type(5) { top: 200px; }
.permissions > label:nth-of-type(6) { top: 240px; }
.permissions > label:nth-of-type(7) { top: 280px; }
.permissions > label:nth-of-type(8) { top: 320px; }
.permissions > label:nth-of-type(9) { top: 360px; }
.permissions input { width: 15px; height: 15px; margin: 0; accent-color: #256b55; }
.waiting-steps { display: flex; justify-content: center; flex-wrap: wrap; gap: 8px 16px; margin: 4px 0 20px; color: #7a8882; font-size: 12px; }
.waiting-steps span { display: inline-flex; align-items: center; gap: 5px; }
.waiting-steps .done, .waiting-steps .active { color: #256b55; }
.success-icon { display: grid; place-items: center; width: 58px; height: 58px; margin-bottom: 16px; border-radius: 50%; background: #e5f3ed; color: #256b55; }
blockquote { max-width: 410px; margin: 0 0 24px; padding: 16px 20px; border-left: 3px solid #4d8c74; background: #f1f7f4; color: #344c41; font-size: 16px; line-height: 1.7; text-align: left; }
.feedback { width: min(100%, 520px); margin: 0; padding: 11px 14px; box-sizing: border-box; border-radius: 5px; font-size: 13px; line-height: 1.55; overflow-wrap: anywhere; }
.feedback.error { color: #a53e36; background: #fff0ed; }
.feedback.success { color: #27755b; background: #edf7f2; }
.copy-fallback { width: min(100%, 520px); padding: 12px; box-sizing: border-box; background: #fff; border: 1px solid #dce5e1; border-radius: 5px; font-size: 13px; }
.copy-fallback textarea { width: 100%; margin-top: 10px; padding: 10px; box-sizing: border-box; border: 1px solid #ccd8d3; border-radius: 4px; color: #42564e; font: 12px/1.5 Consolas, monospace; resize: vertical; }
button:disabled { opacity: .55; cursor: not-allowed; }
button:focus-visible, summary:focus-visible, textarea:focus-visible { outline: 2px solid #568c76; outline-offset: 2px; }
@media (max-width: 560px) { .secretary-onboarding { padding: 16px; } .welcome-panel { padding: 28px 22px; } h1 { font-size: 22px; } }
@media (prefers-reduced-motion: no-preference) { .waiting-steps .active svg { animation: spin 2s linear infinite; } @keyframes spin { to { transform: rotate(360deg); } } }
</style>
