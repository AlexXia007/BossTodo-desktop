import { computed, onBeforeUnmount, onMounted, shallowRef } from 'vue'

export function useCloudSettings() {
  const api = window.bosstodo.cloud
  const state = shallowRef(null)
  const serverUrl = shallowRef('')
  const developmentHelp = computed(() => state.value?.defaultServerUrl?.startsWith('http://127.0.0.1:')
    ? `开发环境 Docker 登录入口：${state.value.defaultServerUrl}。本机 PostgreSQL 数据库端口 15432 不是登录地址。`
    : '正式云服务请使用 HTTPS，可带部署路径。')
  const error = shallowRef('')
  const notice = shallowRef('')
  const working = shallowRef(false)
  const devices = shallowRef([])
  const deletionStatuses = shallowRef({})
  const deviceProfileId = shallowRef(null)
  const conflictPreview = shallowRef(null)
  const reminderEditor = shallowRef(null)
  let unsubscribe
  const busy = computed(() => working.value || state.value?.busy)
  const activeProfile = computed(() => state.value?.profiles.find((profile) => profile.id === state.value.activeId))
  const historyNotice = computed(() => ({
    SYNC_HISTORY_CHANGED: '云端历史与这台电脑不一致，已停止传输。本地事项和未上传修改仍保留，可以继续本地编辑。请先核对恢复方案，不要清空资料或重新导入。',
    HISTORY_PROOF_REQUIRED: '当前资料库缺少同步历史校验信息，已停止传输。请核对客户端升级方案，不要删除本地资料。',
    RECOVERY_GENERATION_CHANGED: '云端已经生成新的恢复版本，本机资料尚未接入。请先完成恢复核对。',
    RECOVERY_REQUIRED: '本机还没有接入云端恢复结果，普通同步已暂停。请先完成恢复核对。'
  })[state.value?.sync?.errorCode] || '')
  const syncPhase = computed(() => {
    const sync = state.value?.sync
    if (historyNotice.value || sync?.recoveryRequired) return 'recovery'
    return sync?.phase === 'synced' && sync.pending > 0 ? 'pending' : sync?.phase
  })
  const accountStatus = computed(() => syncPhase.value === 'signed_out' ? '登录已失效'
    : activeProfile.value?.signedIn ? '账号已登录' : '未登录')
  const syncProblem = computed(() => ({
    INVALID_REMINDER_TIME: '事项日期与相对提醒时间不一致，云端未接收这批修改。',
    INVALID_SCHEDULE: '待上传事项的开始或结束时间无效，云端未接收这批修改。',
    INVALID_REFERENCE: '待上传资料缺少关联事项，云端未接收这批修改。',
    RATE_LIMIT: '云服务请求较频繁，请稍后重试。',
    DEVICE_REVOKED: '这台设备的云端访问已被撤销，请重新登录。',
    DEVICE_UNAUTHORIZED: '这台设备尚未获得云端授权，请重新登录。',
    PROTOCOL_VERSION: '客户端与云端同步版本不兼容，请更新客户端。',
    CLOUD_UNAVAILABLE: '云服务暂时不可用，请稍后重试。'
  })[state.value?.sync?.errorCode] || '')
  const canSync = computed(() => Boolean(activeProfile.value?.signedIn)
    && !['unbound', 'disabled', 'signed_out', 'syncing', 'conflict', 'recovery'].includes(syncPhase.value))
  const reminderLabel = computed(() => {
    const settings = state.value?.reminderSettings
    if (activeProfile.value?.remindersBlocked || settings?.blocked) return '请重新登录并连接设备'
    if (!settings?.policy) return '等待获取提醒设备设置'
    if (settings.policy.mode === 'all') return '所有已授权设备'
    if (!settings.policy.deviceAvailable) return `${settings.policy.deviceName || '指定设备'}已撤销，请重新选择`
    return settings.policy.deviceId === activeProfile.value?.deviceId ? '这台电脑' : settings.policy.deviceName
  })
  const phaseLabel = computed(() => historyNotice.value ? '需要处理同步差异' : ({
    unbound: '尚未登录', disabled: '尚未登录', paused: '同步已暂停', syncing: '正在同步', pending: '有待上传修改', offline: '离线，联网后自动同步',
    synced: '已同步', signed_out: '请重新登录', conflict: '需要处理同步差异',
    recovery: '需要处理同步差异', error: '同步暂时失败'
  })[syncPhase.value] || '正在读取')
  const syncSummary = computed(() => {
    const sync = state.value?.sync && { ...state.value.sync, phase: syncPhase.value }
    if (!sync || state.value?.activeId === 'local' || ['unbound','disabled'].includes(sync.phase)) return '尚未登录，暂不连接云端'
    if (historyNotice.value || sync.phase === 'recovery' || sync.recoveryRequired) return '需要处理同步差异，传输已暂停，本机修改仍保留'
    if (sync.phase === 'offline') return sync.pending ? '离线，修改已保存在本机，联网后自动上传' : '当前离线，联网后自动检查'
    if (sync.phase === 'syncing') return '正在同步本地与云端修改'
    if (sync.phase === 'pending') return `有 ${sync.pending} 批修改正在自动同步`
    if (sync.phase === 'error') return '同步未完成，本机修改已保留'
    if (sync.phase === 'conflict') return '发现需要核对的同步差异'
    if (sync.phase === 'signed_out') return '账号已失效，请重新登录'
    if (sync.phase === 'paused') return '正在恢复自动同步'
    if (sync.phase === 'synced') return '本机与云端已同步'
    return '正在检查同步状态'
  })
  const syncHint = computed(() => {
    const sync = state.value?.sync && { ...state.value.sync, phase: syncPhase.value }
    if (!sync || state.value?.activeId === 'local') return '首次使用请先登录。账号连接后，断网期间的修改会保留并自动补传。'
    if (historyNotice.value || sync.phase === 'recovery' || sync.recoveryRequired) return '请先查看恢复差异并确认，本机修改不会被自动覆盖。'
    if (sync.phase === 'error' && syncProblem.value) return syncProblem.value
    if (sync.phase === 'synced') return '这台电脑当前任务与云端一致，后续修改会自动同步。'
    if (sync.phase === 'syncing') return '正在把本机与云端的修改合并到同一份资料。'
    if (sync.phase === 'offline') return '当前没有网络，修改会先保存在本机，联网后自动同步。'
    if (sync.phase === 'paused') return '正在恢复自动同步，本机修改会继续保留。'
    if (sync.phase === 'pending') return '本机有修改等待上传，程序会自动继续处理。'
    if (sync.phase === 'conflict') return '发现两边同时修改的内容，需要你确认保留哪一份。'
    return '同步出现异常，本机资料仍然保留。'
  })

  async function refresh() {
    state.value = await api.state()
    if (activeProfile.value?.signedIn && activeProfile.value.serverUrl) {
      serverUrl.value = activeProfile.value.serverUrl
    } else if (!serverUrl.value) {
      serverUrl.value = state.value.defaultServerUrl
    }
    const entries = await Promise.all(state.value.profiles.filter((profile) => profile.signedIn).map(async (profile) => {
      try { return [profile.id, await api.deletionStatus(profile.id)] } catch { return [profile.id, null] }
    }))
    deletionStatuses.value = Object.fromEntries(entries)
  }
  async function run(operation) {
    if (busy.value) return
    working.value = true
    error.value = ''
    notice.value = ''
    try {
      return await operation()
    } catch (cause) {
      const message = (cause.message || '').replace(/^Error invoking remote method '[^']+': /, '')
        .replace(/^(?:(?:Error|SyncError):\s*)+/, '')
      error.value = /[\u4e00-\u9fff]/.test(message) ? message : '操作未完成，请稍后重试。本地资料已保留。'
    } finally {
      working.value = false
      await refresh().catch(() => {})
    }
  }
  const login = () => run(async () => { await api.login(serverUrl.value.trim()) })
  const exportAccount = (id) => run(async () => {
    const result = await api.export(id)
    if (!result?.canceled) notice.value = '账号资料已导出。'
  })
  const logout = (id) => run(async () => {
    const result = await api.logout(id)
    notice.value = result.cloudRevoked ? '已退出，当前任务仍保留在这台电脑；重新登录同一账号后会继续同步。'
      : '已在本机退出；云端暂不可达，其他设备中的会话可在设备管理中撤销。'
  })
  const switchToLogin = (id) => run(async () => {
    await api.switchToLogin(id)
    notice.value = '已切换到访客空间。原账号资料仍保存在本机，登录其他账号后会打开它自己的资料。'
  })
  const sync = () => run(() => api.sync())
  const showConflicts = () => run(async () => {
    conflictPreview.value = await api.conflictPreview()
  })
  const resolveConflicts = ({ choices, removeRelations, referenceChoices, stateChoices, orderingChoices }) => run(async () => {
    const result = await api.resolveConflict({ previewId: conflictPreview.value.previewId, choices, removeRelations, referenceChoices, stateChoices, orderingChoices })
    if (result.phase === 'review') {
      conflictPreview.value = result.preview
      return
    }
    conflictPreview.value = null
    notice.value = result.phase === 'synced' ? '已保存选择，资料已同步。'
      : '本组选择已保存，后续修改仍在队列中，请继续检查同步状态。'
  })
  const showReminderSettings = () => run(async () => {
    const id = state.value.activeId
    reminderEditor.value = { ...await api.reminderSettings(id), profileId: id }
  })
  const saveReminderSettings = (input) => run(async () => {
    const policy = await api.setReminderPolicy(reminderEditor.value.profileId, input)
    reminderEditor.value = { ...reminderEditor.value, policy }
    notice.value = '提醒设备设置已保存。其他在线设备将在同步后生效。'
  })
  const showDevices = (id) => run(async () => {
    devices.value = await api.devices(id)
    deviceProfileId.value = id
  })
  const revoke = (device) => run(async () => {
    if (!window.confirm(`撤销“${device.name}”的云端访问权限？这不会删除该设备已经下载的离线资料。`)) return
    await api.revokeDevice(deviceProfileId.value, device.id)
    devices.value = await api.devices(deviceProfileId.value).catch(() => [])
  })
  const requestDeletion = (id) => run(async () => {
    const confirmation = window.prompt('注销将撤销全部设备的云端访问，云端资料将在 30 天后清理。请输入：注销我的 BossTodo 账号')
    if (confirmation === null) return
    const result = await api.requestDeletion(id, confirmation)
    notice.value = `账号已进入注销保留期，将于 ${new Date(result.scheduledAt).toLocaleString()} 清理。当前任务仍保留在这台电脑。`
  })
  const cancelDeletion = (id) => run(async () => {
    const confirmation = window.prompt('请输入：取消注销我的 BossTodo 账号')
    if (confirmation === null) return
    await api.cancelDeletion(id, confirmation)
    notice.value = '注销申请已取消，账号和云端资料已恢复。'
  })
  onMounted(async () => {
    unsubscribe = window.bosstodo.events.onCloudState((value) => {
      if (state.value?.activeId !== value.activeId) {
        conflictPreview.value = null
        reminderEditor.value = null
      }
      state.value = value
    })
    await refresh().catch(() => { error.value = '暂时无法读取账号状态，请重新打开设置。' })
  })
  onBeforeUnmount(() => unsubscribe?.())
  return {
    state, serverUrl, developmentHelp, error, notice, busy, devices, deviceProfileId, deletionStatuses,
    activeProfile, accountStatus, syncPhase, canSync, phaseLabel, syncSummary, syncHint, login, logout, switchToLogin, sync,
    showDevices, revoke, requestDeletion, cancelDeletion, exportAccount, cancelLogin: () => api.cancelLogin(),
    conflictPreview, showConflicts, resolveConflicts,
    reminderEditor, reminderLabel, showReminderSettings, saveReminderSettings, historyNotice
  }
}
