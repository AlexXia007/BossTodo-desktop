import { computed, onBeforeUnmount, ref } from 'vue'
import { agentSetup } from '@/utils/agent-setup'

export const agentScopeLabels = {
  'tasks:read': '查看事项', 'tasks:write': '修改事项', 'contacts:read': '查看联系人', 'contacts:write': '修改联系人',
  'reminders:read': '查看提醒', 'reminders:write': '修改提醒', 'memory:read': '读取记忆', 'memory:write': '保存记忆', 'audit:read': '查看操作记录'
}

export function useAgentConnections({ onConnected } = {}) {
  const api = window.bosstodo
  const connection = ref(null)
  const agents = ref([])
  const pairing = ref(null)
  const busy = ref(false)
  const saving = ref(false)
  const error = ref('')
  const notice = ref('')
  const scopes = ref(Object.keys(agentScopeLabels))
  const connected = computed(() => agents.value.length > 0)
  let timer
  let expiryTimer
  let version = 0
  let pollFailures = 0

  function messageOf(cause, fallback = '暂时无法连接云端，请检查账号与网络') {
    const message = String(cause?.message || '').replace(/^Error invoking remote method '[^']+': /, '')
      .replace(/^(?:(?:Error|SyncError):\s*)+/, '')
    return /[\u4e00-\u9fff]/.test(message) ? message : fallback
  }

  function stopPolling() {
    clearTimeout(timer)
    clearTimeout(expiryTimer)
  }

  function showError(message) {
    notice.value = ''
    error.value = message
  }

  function showNotice(message) {
    error.value = ''
    notice.value = message
  }

  async function refresh() {
    const requestVersion = ++version
    busy.value = true
    error.value = ''
    try {
      const [value, result] = await Promise.all([api.cloud.agentConnection(), api.cloud.agentList()])
      if (requestVersion !== version) return
      connection.value = value
      agents.value = (Array.isArray(result?.agents) ? result.agents : []).filter(agent => agent.status === 'active')
    } catch (cause) {
      if (requestVersion === version) {
        connection.value = null
        agents.value = []
        showError(messageOf(cause))
      }
    } finally {
      if (requestVersion === version) busy.value = false
    }
  }

  async function copyPairing() {
    if (!pairing.value || !connection.value) return false
    error.value = ''
    notice.value = ''
    try {
      const text = agentSetup(pairing.value, connection.value.mcpUrl)
      await api.clipboard.writeText(text)
      showNotice('已复制。把内容发给你常用的 AI 助手，它会完成接入。')
      return true
    } catch (cause) {
      showError(messageOf(cause, '复制未完成，请检查云服务后重试。'))
      return false
    }
  }

  async function poll(pairingId) {
    if (pairing.value?.pairingId !== pairingId) return
    try {
      const result = await api.cloud.agentPairingStatus(pairingId)
      if (pairing.value?.pairingId !== pairingId) return
      pollFailures = 0
      // Keep the one-time instructions from the create response. Status polling
      // must not erase pairingCode/accountId/setupInstructions, or "copy again"
      // would fail while the pairing is still pending.
      pairing.value = { ...pairing.value, ...result }
      if (result.status === 'consumed') {
        if (!result.verified) {
          if (new Date(result.consumedAt || result.expiresAt).getTime() + 120000 <= Date.now()) {
            stopPolling()
            showError('助手已完成配对，但连接验证尚未完成。请让它检查 MCP 并调用 get_context。')
            return
          }
          showNotice('助手已完成配对，正在验证连接……')
          timer = setTimeout(() => void poll(pairingId), 2000)
          return
        }
        stopPolling()
        await refresh()
        showNotice('你的 AI 秘书已连接。')
        onConnected?.(result)
        return
      }
      if (result.status === 'cancelled') {
        stopPolling()
        pairing.value = null
        showNotice('已取消配对。')
        return
      }
      if (new Date(result.expiresAt).getTime() <= Date.now()) {
        stopPolling()
        showError('配对已过期，请重新复制给 AI 助手。')
        return
      }
      error.value = ''
      timer = setTimeout(() => void poll(pairingId), 2000)
    } catch (cause) {
      if (pairing.value?.pairingId !== pairingId) return
      if (++pollFailures >= 3) showError(`${messageOf(cause)} 正在自动重试。`)
      timer = setTimeout(() => void poll(pairingId), 2000)
    }
  }

  async function startPairing({ agentId, reconnect = false } = {}) {
    if (saving.value || !scopes.value.length) return
    saving.value = true
    error.value = ''
    notice.value = ''
    stopPolling()
    try {
      if (!connection.value) {
        const value = await api.cloud.agentConnection()
        connection.value = value
      }
      const result = await api.cloud.agentPairingCreate({ agentId, scopes: [...scopes.value] })
      pairing.value = result
      pollFailures = 0
      const copied = await copyPairing()
      if (!copied) throw new Error('配对已创建，但复制失败。请点击“重新复制”。')
      showNotice(reconnect ? '已复制重新配对指令。原连接在助手完成配对前仍可使用。' : '已复制。把内容发给你常用的 AI 助手。')
      const pairingId = result.pairingId
      expiryTimer = setTimeout(() => {
        if (pairing.value?.pairingId === pairingId && pairing.value.status === 'pending') {
          stopPolling()
          pairing.value = { ...pairing.value, status: 'expired' }
          showError('配对已过期，请重新复制给 AI 助手。')
        }
      }, Math.max(0, new Date(result.expiresAt).getTime() - Date.now()))
      timer = setTimeout(() => void poll(pairingId), 1200)
    } catch (cause) {
      showError(messageOf(cause, '配对未完成，请稍后重试。'))
    } finally {
      saving.value = false
    }
  }

  async function cancelPairing() {
    const current = pairing.value
    stopPolling()
    pairing.value = null
    if (current?.status !== 'pending') return
    saving.value = true
    try {
      await api.cloud.agentPairingCancel(current.pairingId)
      showNotice('已取消配对。')
    } catch (cause) {
      showError(messageOf(cause))
    } finally {
      saving.value = false
    }
  }

  async function renameAgent(agent, name) {
    await api.cloud.agentRename(agent.agent_id, name)
    await refresh()
    showNotice('连接名称已更新。')
  }

  async function updateAgent(agent, nextScopes) {
    const added = nextScopes.filter(scope => !agent.scopes?.includes(scope))
    await api.cloud.agentUpdate(agent.agent_id, { scopes: nextScopes })
    await refresh()
    showNotice(added.length ? '访问权限已更新。新增权限需要重新配对后生效。' : '访问权限已更新。')
  }

  async function revokeAgent(agent) {
    await api.cloud.agentRevoke(agent.agent_id)
    await refresh()
    showNotice(`已断开“${agent.display_name}”，其他助手不受影响。`)
  }

  function useAgentScopes(agent) {
    scopes.value = [...(agent.scopes || Object.keys(agentScopeLabels))]
  }

  onBeforeUnmount(() => {
    version++
    stopPolling()
  })

  return {
    connection, agents, pairing, busy, saving, error, notice, scopes, connected,
    refresh, startPairing, cancelPairing, copyPairing, renameAgent, updateAgent, revokeAgent, useAgentScopes
  }
}

export function recentUse(value) {
  if (!value) return '尚未使用'
  const minutes = Math.max(0, Math.round((Date.now() - new Date(value).getTime()) / 60000))
  if (minutes < 1) return '刚刚'
  if (minutes < 60) return `${minutes} 分钟前`
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} 小时前`
  return `${Math.round(minutes / (24 * 60))} 天前`
}
