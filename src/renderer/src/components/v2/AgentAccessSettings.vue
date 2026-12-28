<script setup>
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Check, Copy, ExternalLink, Link2, LoaderCircle, Plus, RefreshCw, Unplug } from 'lucide-vue-next'
import { agentScopeLabels, recentUse, useAgentConnections } from '@/composables/useAgentConnections'

const api = window.bosstodo
defineEmits(['sign-in'])
const selectedId = ref('')
const editName = ref('')
const editScopes = ref([])
const setupText = ref('')
const copyModal = ref(false)
const copyState = ref('')
const {
  connection, agents, pairing, busy, saving, error, notice, scopes,
  refresh, startPairing, cancelPairing, copyPairing, renameAgent, updateAgent, revokeAgent, useAgentScopes
} = useAgentConnections()
const selected = computed(() => agents.value.find(agent => agent.agent_id === selectedId.value))
let unsubscribe

function messageOf(cause, fallback) {
  const message = String(cause?.message || '').replace(/^Error invoking remote method '[^']+': /, '')
  return /[\u4e00-\u9fff]/.test(message) ? message : fallback
}

function manage(agent) {
  selectedId.value = agent.agent_id
  editName.value = agent.display_name || ''
  editScopes.value = [...(agent.scopes || [])]
}

function openCopyModal() {
  if (!pairing.value?.setupInstructions) return
  copyState.value = ''
  copyModal.value = true
}

async function copyFromModal() {
  copyState.value = await copyPairing() ? 'copied' : ''
}

function cancelFromModal() {
  copyModal.value = false
  void cancelPairing()
}

async function connectNew() {
  prepareConnection()
  try {
    await startPairing()
  } catch {
    // The modal still lets the user copy the pairing instructions manually.
  }
  if (pairing.value?.status === 'pending') {
    copyState.value = error.value ? '' : 'copied'
    copyModal.value = true
  }
}

async function run(action, fallback) {
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    await action()
  } catch (cause) {
    error.value = messageOf(cause, fallback)
  } finally {
    saving.value = false
  }
}

function saveName() {
  const name = editName.value.trim()
  if (!name) {
    error.value = '请填写一个容易识别的名称。'
    return
  }
  void run(() => renameAgent(selected.value, name), '名称未更新，请稍后重试。')
}

function saveScopes() {
  if (!editScopes.value.length) {
    error.value = '请至少保留一项访问权限。'
    return
  }
  void run(() => updateAgent(selected.value, [...editScopes.value]), '权限未更新，请稍后重试。')
}

function reconnect(agent) {
  useAgentScopes(agent)
  selectedId.value = ''
  void (async () => {
    try {
      await startPairing({ agentId: agent.agent_id, reconnect: true })
    } catch {
      // Keep the pairing panel and let the modal show the instructions.
    }
    if (pairing.value?.status === 'pending') {
      copyState.value = error.value ? '' : 'copied'
      copyModal.value = true
    }
  })()
}

function disconnect(agent) {
  if (!window.confirm(`断开“${agent.display_name}”？这个助手将不能再访问你的 BossTodo，其他助手不受影响。`)) return
  void run(() => revokeAgent(agent), '连接未断开，请稍后重试。')
}

function prepareConnection() {
  scopes.value = Object.keys(agentScopeLabels)
  pairing.value = null
  error.value = ''
  notice.value = ''
}

async function copyAgain() {
  if (!await copyPairing()) setupText.value = pairing.value?.setupInstructions || ''
}

function openManual() {
  void api.app.openExternal('https://github.com/AlexXia007/BossTodo-desktop/blob/bosstodo/docs/AGENT-INSTALL.md')
}

onMounted(() => {
  void refresh()
  unsubscribe = api.events.onCloudState(state => {
    if (!state.access?.allowed || state.access.guest) {
      pairing.value = null
      agents.value = []
      connection.value = null
      error.value = '请先登录账号。'
    }
  })
})
onBeforeUnmount(() => unsubscribe?.())
</script>

<template>
  <section class="agent-settings" aria-label="AI 助手连接管理">
    <header class="agent-heading">
      <div><h2>已连接的 AI 助手</h2><p>让 Codex、Claude Code、WorkBuddy 等助手为你安排会议、跟进事项和提醒。</p></div>
      <button class="icon-button" title="重新检查" :disabled="busy || saving" @click="refresh"><RefreshCw :size="17" /></button>
    </header>
    <p v-if="error" class="feedback error" role="alert">{{ error }}</p>
    <p v-if="notice" class="feedback success" role="status">{{ notice }}</p>
    <p v-if="busy" class="loading" role="status">正在读取连接状态…</p>

    <template v-if="connection">
      <section v-if="pairing?.status === 'pending'" class="pairing-panel" aria-label="等待 AI 助手连接">
        <div class="pairing-title"><LoaderCircle :size="19" /><h3>正在等待你的 AI 助手连接……</h3></div>
        <p>配对有效期 10 分钟。把复制的指令发送给助手，连接成功后会自动出现在列表中。</p>
        <div class="pairing-actions">
          <button class="primary" :disabled="saving" @click="openCopyModal"><Copy :size="15" />查看并复制指令</button>
          <button class="secondary" :disabled="saving" @click="cancelPairing">取消配对</button>
        </div>
      </section>
      <section v-else-if="pairing?.status === 'consumed'" class="feedback success" role="status">
        新的 AI 秘书已连接，现在可以开始交办事项。
      </section>

      <div class="connection-list" aria-label="已连接的 AI 助手">
        <article v-for="agent in agents" :key="agent.agent_id" class="connection-row" :data-agent-id="agent.agent_id">
          <span class="assistant-icon"><Check :size="18" /></span>
          <div class="connection-main">
            <strong>{{ agent.display_name }}</strong>
            <small>最近使用 {{ recentUse(agent.last_used_at) }}</small>
          </div>
          <button class="secondary" @click="manage(agent)">管理</button>
        </article>
        <div v-if="!agents.length && !busy" class="empty-state">
          <p>还没有连接 AI 秘书。复制一次指令，交给常用的 AI 助手即可。</p>
        </div>
      </div>

      <button v-if="!pairing" class="primary connect-button" :disabled="busy || saving" @click="connectNew">
        <Plus :size="17" />连接新的 AI 助手
      </button>

      <section v-if="selected" class="manage-panel" aria-label="管理 AI 助手">
        <div class="manage-heading"><h3>管理“{{ selected.display_name }}”</h3><button class="icon-button" title="收起管理" @click="selectedId = ''">×</button></div>
        <label for="agent-connection-name">连接名称</label>
        <div class="inline-action"><input id="agent-connection-name" v-model="editName" maxlength="100" @keydown.enter.prevent="saveName" /><button class="secondary" :disabled="saving" @click="saveName">保存名称</button></div>
        <fieldset :disabled="saving">
          <legend>允许访问</legend>
          <div class="scope-grid"><label v-for="(label, scope) in agentScopeLabels" :key="scope"><input v-model="editScopes" type="checkbox" :value="scope" />{{ label }}</label></div>
          <button class="secondary" :disabled="saving || !editScopes.length" @click="saveScopes">保存权限</button>
        </fieldset>
        <div class="manage-actions">
          <button class="secondary" :disabled="saving" @click="reconnect(selected)"><Link2 :size="15" />重新配对</button>
          <button class="danger-button" :disabled="saving" @click="disconnect(selected)"><Unplug :size="15" />断开连接</button>
        </div>
      </section>

      <details class="advanced-help">
        <summary>手动安装与技术信息</summary>
        <p>通常只需要使用上面的连接流程。当前客户端不支持自动配置时，可参考手动安装说明。</p>
        <label>服务地址<input :value="connection.mcpUrl" readonly /></label>
        <button class="secondary" @click="openManual"><ExternalLink :size="14" />查看安装说明</button>
      </details>
      <details v-if="setupText" class="advanced-help">
        <summary>自动复制失败，手动复制配对指令</summary>
        <textarea :value="setupText" readonly rows="8" aria-label="配对指令" />
      </details>

      <div v-if="copyModal && pairing?.setupInstructions" class="modal-backdrop" @click.self="copyModal = false">
        <div class="copy-modal" role="dialog" aria-modal="true" aria-label="复制给 AI 助手">
          <h3>复制给 AI 助手</h3>
          <p>把下面的内容完整粘贴给 Codex、Claude Code、WorkBuddy 等助手，它会安装并完成连接。</p>
          <textarea :value="pairing.setupInstructions" readonly rows="10" aria-label="接入指令" />
          <p class="copy-hint" :class="{ ok: copyState === 'copied' }" role="status">
            {{ copyState === 'copied' ? '已复制到剪贴板，可以直接粘贴。' : '点击「复制指令」，再粘贴给你的 AI 助手。' }}
          </p>
          <div class="modal-actions">
            <button class="primary" :disabled="saving" @click="copyFromModal"><Copy :size="15" />复制指令</button>
            <button class="secondary" @click="copyModal = false">关闭</button>
            <button class="text-button" :disabled="saving" @click="cancelFromModal">取消配对</button>
          </div>
          <p class="modal-note">配对 10 分钟内有效，只能使用一次。关闭窗口后仍会继续等待连接。</p>
        </div>
      </div>
    </template>
    <button v-else-if="!busy" class="account-button" @click="$emit('sign-in')">先登录账号与同步</button>
  </section>
</template>

<style scoped>
.agent-settings { color: #303640; font-size: 13px; letter-spacing: 0; }
.agent-heading, .manage-heading { display: flex; align-items: center; justify-content: space-between; gap: 14px; }
.agent-heading h2 { margin: 0; font-size: 16px; font-weight: 650; }
.agent-heading p { margin: 5px 0 0; color: #687486; font-size: 12px; line-height: 1.5; }
.connection-list { margin-top: 20px; border-top: 1px solid #e5e9ee; }
.connection-row { display: flex; align-items: center; gap: 12px; min-height: 66px; border-bottom: 1px solid #e5e9ee; }
.assistant-icon { display: grid; place-items: center; width: 32px; height: 32px; flex: none; border-radius: 50%; color: #256b55; background: #eaf5ef; }
.connection-main { display: grid; gap: 4px; flex: 1; min-width: 0; }
.connection-main strong { font-size: 14px; font-weight: 600; overflow-wrap: anywhere; }
.connection-main small { color: #788395; font-size: 11px; }
.connect-button { margin-top: 20px; }
.primary, .secondary, .danger-button, .account-button { display: inline-flex; align-items: center; justify-content: center; gap: 6px; min-height: 34px; padding: 7px 11px; box-sizing: border-box; border-radius: 5px; font: inherit; cursor: pointer; white-space: nowrap; }
.primary { border: 1px solid #256b55; background: #256b55; color: #fff; }
.secondary { border: 1px solid #d3dce3; background: #fff; color: #46586a; }
.danger-button { border: 1px solid #e4b8b2; background: #fff8f6; color: #a7473f; }
.account-button { margin-top: 16px; border: 1px solid #376fe8; background: #376fe8; color: #fff; }
.icon-button { width: 32px; height: 32px; display: grid; place-items: center; flex: none; border: 0; border-radius: 4px; background: transparent; color: #687486; cursor: pointer; font-size: 20px; }
.icon-button:hover { background: #edf2f5; }
.pairing-panel { margin-top: 20px; padding: 18px; border: 1px solid #c8ddd2; border-radius: 6px; background: #f3f9f6; }
.pairing-title { display: flex; align-items: center; gap: 8px; color: #256b55; }
.pairing-title h3 { margin: 0; font-size: 14px; }
.pairing-panel p { margin: 9px 0 14px; color: #587066; line-height: 1.6; }
.pairing-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.manage-panel { margin-top: 22px; padding-top: 18px; border-top: 1px solid #dfe5e8; }
.manage-panel h3 { margin: 0; font-size: 14px; }
.manage-panel > label, fieldset legend { display: block; margin: 16px 0 7px; color: #687486; font-size: 12px; }
.inline-action { display: flex; gap: 8px; }
.inline-action input { min-width: 0; flex: 1; height: 34px; padding: 0 9px; border: 1px solid #d6dde6; border-radius: 4px; font: inherit; }
fieldset { min-width: 0; margin: 0; padding: 0; border: 0; }
fieldset > button { margin-top: 10px; }
.scope-grid { display: grid; grid-template-columns: repeat(3, minmax(0, 1fr)); gap: 9px 8px; }
.scope-grid label { display: flex; align-items: center; gap: 5px; color: #4c5e6c; font-size: 12px; }
input[type="checkbox"] { width: 14px; height: 14px; margin: 0; accent-color: #256b55; }
.manage-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 20px; }
.advanced-help { margin-top: 22px; color: #687486; font-size: 12px; }
.advanced-help summary { cursor: pointer; }
.advanced-help p { line-height: 1.6; }
.advanced-help label { display: block; margin: 12px 0; }
.advanced-help input { display: block; width: 100%; min-width: 0; height: 32px; margin-top: 6px; padding: 0 8px; box-sizing: border-box; border: 1px solid #d6dde6; border-radius: 4px; color: #687486; font: 11px Consolas, monospace; }
.advanced-help textarea { width: 100%; margin-top: 10px; padding: 10px; box-sizing: border-box; border: 1px solid #d6dde6; border-radius: 4px; font: 12px/1.5 Consolas, monospace; resize: vertical; }
.empty-state { padding: 18px 0; color: #788395; }
.empty-state p { margin: 0; line-height: 1.6; }
.feedback { margin: 14px 0; padding: 10px 12px; border-radius: 5px; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.feedback.error { color: #a53e36; background: #fff0ed; }
.feedback.success { color: #27755b; background: #edf7f2; }
.loading { color: #687486; }
button:disabled { opacity: .5; cursor: not-allowed; }
button:focus-visible, input:focus-visible, summary:focus-visible, textarea:focus-visible { outline: 2px solid #568c76; outline-offset: 2px; }
.modal-backdrop { position: fixed; inset: 0; z-index: 50; display: grid; place-items: center; padding: 24px; background: rgba(15, 23, 42, .45); }
.copy-modal { width: min(640px, 100%); max-height: 88vh; overflow: auto; padding: 22px 24px; box-sizing: border-box; border-radius: 12px; background: #fff; box-shadow: 0 18px 48px rgba(15, 23, 42, .25); }
.copy-modal h3 { margin: 0 0 8px; font-size: 16px; }
.copy-modal p { margin: 6px 0; color: #46586a; }
.copy-modal textarea { width: 100%; margin: 12px 0 4px; padding: 10px; box-sizing: border-box; border: 1px solid #d3dce3; border-radius: 6px; font: 12px/1.5 Consolas, monospace; resize: vertical; }
.copy-hint { font-size: 12px; color: #687486; }
.copy-hint.ok { color: #256b55; font-weight: 600; }
.modal-actions { display: flex; align-items: center; gap: 10px; margin-top: 14px; }
.modal-note { font-size: 11px; color: #8a94a3; }
@media (max-width: 620px) { .scope-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); } .connection-row { flex-wrap: wrap; } .connection-row > .secondary { margin-left: auto; } }
</style>
