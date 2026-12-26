<script setup>
import { onBeforeUnmount, onMounted, ref } from 'vue'
import { Check, Copy, Download, KeyRound, Plus, RefreshCw, ShieldCheck } from 'lucide-vue-next'
import { agentSetup, skillsUrl } from '@/utils/agent-setup'

const api = window.bosstodo
defineEmits(['sign-in'])
const connection = ref(null)
const agents = ref([])
const busy = ref(false)
const saving = ref(false)
const error = ref('')
const notice = ref('')
const copiedTarget = ref('')
const newName = ref('Codex')
const editingId = ref('')
const editingName = ref('')
let unsubscribe
let version = 0

const scopeLabels = {
  'tasks:read': '查看事项', 'tasks:write': '修改事项', 'contacts:read': '查看联系人', 'contacts:write': '修改联系人',
  'reminders:read': '查看提醒', 'reminders:write': '修改提醒', 'memory:read': '读取记忆', 'memory:write': '保存记忆', 'audit:read': '查看操作记录'
}
const scopes = ref(Object.keys(scopeLabels))

function messageOf(cause, fallback = '暂时无法连接云端，请检查账号与网络') {
  const message = String(cause?.message || '').replace(/^Error invoking remote method '[^']+': /, '')
    .replace(/^(?:(?:Error|SyncError):\s*)+/, '')
  return /[\u4e00-\u9fff]/.test(message) ? message : fallback
}

function clientIdFor(name) {
  const slug = name.trim().toLowerCase().replace(/[^a-z0-9_.-]+/g, '-').replace(/^-+|-+$/g, '') || 'agent'
  const suffix = crypto.randomUUID().slice(0, 8)
  return `bosstodo-${slug}-${suffix}`.slice(0, 100)
}

function rememberTokens(previous, next) {
  const tokens = new Map(previous.map(agent => [agent.agent_id, agent.token]).filter(([, token]) => token))
  return next.map(agent => ({ ...agent, token: tokens.get(agent.agent_id) || '' }))
}

async function refresh() {
  const requestVersion = ++version
  busy.value = true
  error.value = ''
  notice.value = ''
  try {
    const previous = agents.value
    const [value, result] = await Promise.all([api.cloud.agentConnection(), api.cloud.agentList()])
    if (version !== requestVersion) return
    connection.value = value
    agents.value = rememberTokens(previous, (Array.isArray(result?.agents) ? result.agents : [])
      .filter(agent => agent.status === 'active'))
  } catch (cause) {
    if (version === requestVersion) {
      connection.value = null
      agents.value = []
      error.value = messageOf(cause)
    }
  } finally {
    if (version === requestVersion) busy.value = false
  }
}

async function copyText(value, target, success) {
  error.value = ''
  notice.value = ''
  copiedTarget.value = ''
  try {
    await api.clipboard.writeText(value)
    copiedTarget.value = target
    notice.value = success
    window.setTimeout(() => {
      if (copiedTarget.value === target) copiedTarget.value = ''
    }, 1800)
  } catch {
    error.value = '复制失败，请重试。剪贴板里仍可能是上次的内容。'
  }
}

function copyAddress() {
  return copyText(connection.value.mcpUrl, 'address', 'MCP 地址已复制')
}

function copyAgent() {
  try {
    return copyText(agentSetup(connection.value.mcpUrl), 'setup', '已复制 MCP 接入配置与 Skill 安装指令，可发给 Agent，不含密钥。')
  } catch {
    error.value = '请先核对 MCP 地址，复制指令不包含私密参数。'
  }
}

async function downloadSkills() {
  try { await api.app.openExternal(skillsUrl) }
  catch { error.value = '无法打开浏览器，请从 BossTodo 的 GitHub 发布页下载 Skill 包。' }
}

function copyToken(agent) {
  if (!agent.token) {
    notice.value = '这个 Key 只在创建时显示；如需接入，请重新创建连接'
    return
  }
  return copyText(agent.token, `token-${agent.agent_id}`, '已复制密钥。请仅粘贴到助手的密钥设置，不要发送到对话中。')
}

async function createAgent() {
  if (saving.value || !scopes.value.length) return
  const name = newName.value.trim()
  if (!name) {
    error.value = '请先填写 Agent 名称'
    return
  }
  if (agents.value.some(agent => (agent.display_name || '').trim().toLocaleLowerCase() === name.toLocaleLowerCase())) {
    error.value = '这个名称已经存在，请换一个名称'
    return
  }
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    const result = await api.cloud.agentCreate({
      name,
      clientId: clientIdFor(name),
      scopes: [...scopes.value]
    })
    const id = result.agentId
    if (!id || !result.token) throw new Error('未收到密钥，请刷新查看授权状态')
    if (!connection.value) return
    agents.value = [{
      agent_id: id, client_id: result.clientId || '', display_name: name, status: 'active', token: result.token
    }, ...agents.value.filter(agent => agent.agent_id !== id)]
    newName.value = ''
    notice.value = '已授权。先保存新密钥，再复制安装指令给 Agent。'
  } catch (cause) {
    error.value = messageOf(cause, '创建 Agent Key 未完成，请稍后重试')
  } finally {
    saving.value = false
  }
}

function beginRename(agent) {
  editingId.value = agent.agent_id
  editingName.value = agent.display_name || ''
  error.value = ''
  notice.value = ''
}

function cancelRename() {
  editingId.value = ''
  editingName.value = ''
}

async function saveRename(agent) {
  const name = editingName.value.trim()
  if (!name) {
    error.value = '请填写连接名称'
    return
  }
  if (agents.value.some(item => item.agent_id !== agent.agent_id
    && (item.display_name || '').trim().toLocaleLowerCase() === name.toLocaleLowerCase())) {
    error.value = '这个名称已经存在，请换一个名称'
    return
  }
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    await api.cloud.agentRename(agent.agent_id, name)
    await refresh()
    cancelRename()
    notice.value = '连接名称已更新'
  } catch (cause) {
    error.value = messageOf(cause, '名称未更新，请换一个名称')
  } finally {
    saving.value = false
  }
}

async function deleteAgent(agent) {
  if (!window.confirm(`删除“${agent.display_name || agent.client_id}”这个连接？删除后它将不能再访问 BossTodo。`)) return
  saving.value = true
  error.value = ''
  notice.value = ''
  try {
    await api.cloud.agentRevoke(agent.agent_id)
    agents.value = agents.value.filter(item => item.agent_id !== agent.agent_id)
    notice.value = '连接已删除'
  } catch (cause) {
    error.value = messageOf(cause, '连接未删除，请稍后重试')
  } finally {
    saving.value = false
  }
}

onMounted(() => {
  void refresh()
  unsubscribe = api.events.onCloudState(state => {
    if (!state.access?.allowed || state.access.guest) {
      version++
      connection.value = null
      agents.value = []
      busy.value = false
      error.value = '请先登录账号'
    }
  })
})

onBeforeUnmount(() => { version++; unsubscribe?.() })
</script>

<template>
  <section class="agent-settings" aria-label="Agent Key 管理">
    <header class="agent-heading">
      <div><h2>Agent 连接</h2><p>用 Codex、Claude Code、WorkBuddy 等兼容助手安排会议、跟进交付。</p></div>
      <button class="icon-button" title="重新检查" :disabled="busy || saving" @click="refresh"><RefreshCw :size="17" /></button>
    </header>
    <p v-if="error" class="feedback error" role="alert">{{ error }}</p>
    <p v-if="notice" class="feedback success" role="status">{{ notice }}</p>
    <p v-if="busy" class="loading" role="status">正在读取云端授权…</p>

    <div v-for="agent in agents.filter(item => item.token)" :key="agent.agent_id" class="token-box">
      <span>{{ agent.display_name }} 的密钥仅本次可取。请保存到助手的安全设置或 BOSSTODO_MCP_TOKEN，勿发到对话中。</span>
      <button class="secondary" @click="copyToken(agent)"><component :is="copiedTarget === `token-${agent.agent_id}` ? Check : Copy" :size="15" />复制密钥</button>
    </div>
    <div class="setup-actions">
      <button v-if="connection && agents.length" class="primary" @click="copyAgent">
        <component :is="copiedTarget === 'setup' ? Check : Copy" :size="15" />{{ copiedTarget === 'setup' ? '指令已复制' : '复制给 Agent' }}
      </button>
      <button class="secondary" @click="downloadSkills"><Download :size="15" />下载秘书 Skill 包</button>
    </div>
    <p class="security-note">{{ agents.length ? '把指令发给助手，让它安装两份 Skill、配置 MCP 并验证连接。指令不含密钥。' : '安装包已附带两份 Skill。授权后，可复制指令让助手帮你安装并连接。' }}</p>

    <template v-if="connection">
      <div class="account-row"><ShieldCheck :size="20" /><strong>{{ connection.account }}</strong><span>账号已登录</span></div>

      <section class="endpoint-section" aria-label="MCP 服务地址">
        <label for="agent-mcp-endpoint">MCP 服务地址</label>
        <div class="endpoint-row">
          <input id="agent-mcp-endpoint" :value="connection.mcpUrl" readonly />
          <button class="icon-button" :title="copiedTarget === 'address' ? '已复制' : '复制地址'" @click="copyAddress">
            <component :is="copiedTarget === 'address' ? Check : Copy" :size="17" />
          </button>
        </div>
      </section>

      <section class="create-section" aria-label="创建 Agent Key">
        <div class="section-heading"><div><h2>新建连接</h2><p>每个 Agent 使用独立连接，可分别命名和删除。</p></div><KeyRound :size="18" /></div>
        <form class="create-form" @submit.prevent="createAgent()">
          <label for="agent-name">Agent 名称</label>
          <div class="create-row">
            <input id="agent-name" v-model="newName" maxlength="100" placeholder="例如：Codex、豆包秘书" :disabled="saving" />
            <button class="primary" :disabled="busy || saving || !newName.trim() || !scopes.length"><Plus :size="16" />创建连接</button>
          </div>
          <details class="permissions">
            <summary>允许访问 · 已选 {{ scopes.length }} / {{ Object.keys(scopeLabels).length }} 项</summary>
            <div><label v-for="(label, scope) in scopeLabels" :key="scope"><input v-model="scopes" type="checkbox" :value="scope" :disabled="saving" />{{ label }}</label></div>
          </details>
          <p class="security-note">{{ !scopes.length ? '请至少选择一项权限。' : '默认可读写事项、联系人、提醒和秘书记忆，并查看操作记录。可在授权前调整。' }}</p>
        </form>
      </section>

      <section class="keys-section" aria-label="已创建的 Agent Key">
        <div class="section-heading"><div><h2>已有连接</h2><p v-if="agents.length">{{ agents.length }} 个连接</p></div></div>
        <div v-if="!agents.length" class="empty-state"><KeyRound :size="18" /><span>还没有连接，先为你的秘书 Agent 新建一个。</span></div>
        <article v-for="agent in agents" :key="agent.agent_id" class="key-row" :data-status="agent.status">
          <div class="key-main">
            <div v-if="editingId === agent.agent_id" class="rename-row">
              <input v-model="editingName" maxlength="100" aria-label="连接名称" @keydown.enter.prevent="saveRename(agent)" @keydown.esc="cancelRename" />
              <button class="secondary" :disabled="saving" @click="saveRename(agent)">保存</button>
              <button class="icon-button" title="取消改名" :disabled="saving" @click="cancelRename">×</button>
            </div>
            <div v-else class="key-title"><strong>{{ agent.display_name || '未命名连接' }}</strong><span class="status active">已授权</span></div>
            <small v-if="agent.created_at">创建于 {{ new Date(agent.created_at).toLocaleString('zh-CN', { hour12: false }) }}</small>
          </div>
          <div class="key-actions">
            <button class="secondary" :disabled="saving || editingId === agent.agent_id" @click="beginRename(agent)">命名</button>
            <button class="danger-button" :disabled="saving || editingId === agent.agent_id" @click="deleteAgent(agent)"><Trash2 :size="15" />删除</button>
          </div>
        </article>
      </section>
    </template>
    <button v-else-if="!busy" class="account-button" @click="$emit('sign-in')">先登录账号与同步</button>
  </section>
</template>

<style scoped>
.agent-settings { color: #303640; font-size: 14px; letter-spacing: 0; }
.setup-actions { display: flex; gap: 8px; flex-wrap: wrap; margin-top: 16px; }
.permissions { color: #536075; font-size: 12px; }
.permissions summary { cursor: pointer; padding-top: 6px; }
.permissions div { display: grid; grid-template-columns: repeat(auto-fit,minmax(130px,1fr)); gap: 8px; margin-top: 10px; }
.permissions label { display: flex; align-items: center; gap: 5px; }
.permissions input { accent-color: #376fe8; }
.agent-heading, .section-heading { display: flex; align-items: center; justify-content: space-between; gap: 14px; }
.agent-heading h2 { margin: 0; font-size: 16px; font-weight: 650; }
.agent-heading p, .section-heading p { margin: 5px 0 0; color: #788395; font-size: 12px; line-height: 1.5; }
.account-row { display: flex; align-items: center; gap: 11px; padding: 22px 0 18px; border-bottom: 1px solid #e5e9ee; }
.account-row > svg, .section-heading > svg { color: #348268; flex-shrink: 0; }
.account-row strong { flex: 1; min-width: 0; overflow-wrap: anywhere; font-weight: 600; }
.account-row span { color: #278062; font-size: 12px; white-space: nowrap; }
.endpoint-section { margin-top: 22px; }
.endpoint-section > label { display: block; margin-bottom: 8px; color: #687486; font-size: 12px; }
.endpoint-row { display: flex; align-items: center; gap: 8px; }
.endpoint-row input { flex: 1; min-width: 0; height: 36px; padding: 0 10px; border: 1px solid #d6dde6; border-radius: 5px; background: #f9fafb; color: #536075; font: 12px Consolas, monospace; }
.create-section, .keys-section { margin-top: 28px; padding-top: 22px; border-top: 1px solid #e5e9ee; }
.section-heading h2 { margin: 0; font-size: 15px; font-weight: 650; }
.create-form { display: grid; gap: 8px; margin-top: 17px; }
.create-form > label { color: #687486; font-size: 12px; }
.create-row { display: flex; gap: 8px; }
.create-row input { flex: 1; min-width: 0; height: 36px; padding: 0 10px; border: 1px solid #d6dde6; border-radius: 5px; color: inherit; font: inherit; }
.security-note { margin: 10px 0 0; color: #788395; font-size: 12px; line-height: 1.6; }
.keys-section > .section-heading { margin-bottom: 13px; }
.key-row { display: grid; gap: 14px; padding: 15px 0; border-top: 1px solid #e5e9ee; }
.key-main { display: grid; gap: 5px; min-width: 0; }
.rename-row { display: flex; align-items: center; gap: 7px; }
.rename-row input { min-width: 0; flex: 1; height: 32px; padding: 0 8px; border: 1px solid #d6dde6; border-radius: 5px; color: inherit; font: inherit; }
.key-title { display: flex; align-items: center; gap: 8px; min-width: 0; }
.key-title strong { min-width: 0; overflow-wrap: anywhere; font-weight: 600; }
.key-main small { color: #788395; font-size: 11px; overflow-wrap: anywhere; }
.status { padding: 2px 6px; border-radius: 4px; font-size: 11px; white-space: nowrap; }
.status.active { color: #27755b; background: #edf7f2; }
.status.revoked { color: #a7473f; background: #fff0ed; }
.token-box { display: grid; gap: 7px; padding: 11px; margin-top: 12px; overflow-wrap: anywhere; border: 1px solid #b9dcca; border-radius: 5px; background: #f3fbf6; }
.token-box > span { color: #27755b; font-size: 12px; }
.token-box button { justify-self: start; }
.key-actions { display: flex; gap: 7px; flex-wrap: wrap; justify-content: flex-end; }
.primary, .secondary, .danger-button, .account-button { min-height: 33px; padding: 7px 10px; display: inline-flex; align-items: center; justify-content: center; gap: 6px; border-radius: 5px; font: inherit; cursor: pointer; white-space: nowrap; }
.primary { border: 1px solid #376fe8; background: #376fe8; color: #fff; }
.secondary { border: 1px solid #d6dde6; background: #fff; color: #536075; }
.danger-button { border: 1px solid #e4b8b2; background: #fff8f6; color: #a7473f; }
.danger-button:hover { background: #ffefec; }
.icon-button { width: 34px; height: 34px; display: grid; place-items: center; flex-shrink: 0; border: 0; border-radius: 5px; background: transparent; color: #687486; cursor: pointer; }
.icon-button:hover { background: #eef3fa; }
.account-button { margin-top: 22px; border: 0; background: #376fe8; color: #fff; }
.empty-state { display: flex; align-items: center; gap: 8px; padding: 18px 0; color: #788395; font-size: 12px; }
.feedback { margin: 14px 0; padding: 10px 12px; border-radius: 5px; font-size: 12px; line-height: 1.6; overflow-wrap: anywhere; }
.feedback.error { color: #a53e36; background: #fff0ed; }
.feedback.success { color: #27755b; background: #edf7f2; }
.loading { color: #687486; margin: 22px 0 0; }
button:disabled { opacity: .5; cursor: not-allowed; }
button:focus-visible, input:focus-visible { outline: 2px solid #7a9eea; outline-offset: 2px; }
@media (max-width: 700px) { .create-row { align-items: stretch; flex-direction: column; } .key-actions { justify-content: flex-start; } }
</style>
