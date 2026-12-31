const { contextBridge, ipcRenderer: rawIpc } = require('electron');

let profileContext;
let recoveryContext;
async function recoveryInvoke(channel, ...args) {
  // Settings survives profile switches. Only explicitly opening a new review
  // obtains a fresh epoch; choices/pages must retain that review's epoch.
  if (channel === 'bosstodo:cloud:recovery-open') {
    recoveryContext = rawIpc.invoke('bosstodo:profile:context');
  }
  if (!recoveryContext) throw new Error('请先打开当前资料库的恢复核对');
  const context = await recoveryContext;
  return rawIpc.invoke(channel, context, ...args);
}
const ipcRenderer = {
  on: (...args) => rawIpc.on(...args),
  removeListener: (...args) => rawIpc.removeListener(...args),
  async invoke(channel, ...args) {
    profileContext ||= rawIpc.invoke('bosstodo:profile:context');
    return rawIpc.invoke(channel, await profileContext, ...args);
  }
};

function on(channel, callback) {
  const listener = (event, payload) => callback(payload);
  ipcRenderer.on(channel, listener);
  return () => ipcRenderer.removeListener(channel, listener);
}

const api = {
  cloud: {
    state: () => ipcRenderer.invoke('bosstodo:cloud:state'),
    agentConnection: () => ipcRenderer.invoke('bosstodo:cloud:agent-connection'),
    agentList: () => ipcRenderer.invoke('bosstodo:cloud:agent-list'),
    agentPairingCreate: (input) => ipcRenderer.invoke('bosstodo:cloud:agent-pairing-create', input),
    agentPairingStatus: (pairingId) => ipcRenderer.invoke('bosstodo:cloud:agent-pairing-status', pairingId),
    agentPairingCancel: (pairingId) => ipcRenderer.invoke('bosstodo:cloud:agent-pairing-cancel', pairingId),
    agentUpdate: (agentId, input) => ipcRenderer.invoke('bosstodo:cloud:agent-update', agentId, input),
    agentRename: (agentId, name) => ipcRenderer.invoke('bosstodo:cloud:agent-rename', agentId, name),
    agentRevoke: (agentId) => ipcRenderer.invoke('bosstodo:cloud:agent-revoke', agentId),
    accountProfile: () => ipcRenderer.invoke('bosstodo:cloud:account-profile'),
    personalization: () => ipcRenderer.invoke('bosstodo:cloud:personalization'),
    userAddress: () => ipcRenderer.invoke('bosstodo:cloud:user-address'),
    saveUserAddress: (profileId, input) => ipcRenderer.invoke('bosstodo:cloud:save-user-address', profileId, input),
    savePersonalization: (input) => ipcRenderer.invoke('bosstodo:cloud:save-personalization', input),
    updateAccountProfile: (input) => ipcRenderer.invoke('bosstodo:cloud:update-account-profile', input),
    updatePassword: (input) => ipcRenderer.invoke('bosstodo:cloud:update-password', input),
    login: (serverUrl) => ipcRenderer.invoke('bosstodo:cloud:login', serverUrl),
    cancelLogin: () => ipcRenderer.invoke('bosstodo:cloud:cancel-login'),
    export: (id) => ipcRenderer.invoke('bosstodo:cloud:export', id),
    logout: (id) => ipcRenderer.invoke('bosstodo:cloud:logout', id),
    switchToLogin: (id) => ipcRenderer.invoke('bosstodo:cloud:switch-to-login', id),
    deletionStatus: (id) => ipcRenderer.invoke('bosstodo:cloud:deletion-status', id),
    requestDeletion: (id, confirmation) => ipcRenderer.invoke('bosstodo:cloud:request-deletion', id, confirmation),
    cancelDeletion: (id, confirmation) => ipcRenderer.invoke('bosstodo:cloud:cancel-deletion', id, confirmation),
    sync: () => ipcRenderer.invoke('bosstodo:cloud:sync'),
    conflictPreview: () => ipcRenderer.invoke('bosstodo:cloud:conflict-preview'),
    resolveConflict: (input) => ipcRenderer.invoke('bosstodo:cloud:conflict-resolve', input),
    recoveryOpen: (id, options) => recoveryInvoke('bosstodo:cloud:recovery-open', id, options),
    recoveryPage: (id, reviewId, options) => recoveryInvoke('bosstodo:cloud:recovery-page', id, reviewId, options),
     recoveryChoose: (id, reviewId, input) => recoveryInvoke('bosstodo:cloud:recovery-choose', id, reviewId, input),
     recoveryValidate: (id, reviewId) => recoveryInvoke('bosstodo:cloud:recovery-validate', id, reviewId),
     recoveryCommit: (id, reviewId) => recoveryInvoke('bosstodo:cloud:recovery-commit', id, reviewId),
     recoveryCancel: (id) => recoveryInvoke('bosstodo:cloud:recovery-cancel', id),
    reminderSettings: (id) => ipcRenderer.invoke('bosstodo:cloud:reminder-settings', id),
    setReminderPolicy: (id, input) => ipcRenderer.invoke('bosstodo:cloud:reminder-policy', id, input),
    devices: (id) => ipcRenderer.invoke('bosstodo:cloud:devices', id),
    revokeDevice: (id, deviceId) => ipcRenderer.invoke('bosstodo:cloud:revoke-device', id, deviceId)
  },
  snapshot: (options = {}) => ipcRenderer.invoke('bosstodo:snapshot', options),
  tasks: {
    get: (id) => ipcRenderer.invoke('bosstodo:task:get', id),
    create: (input) => ipcRenderer.invoke('bosstodo:task:create', input),
    createPlan: (plan) => ipcRenderer.invoke('bosstodo:task-plan:create', plan),
    update: (id, patch) => ipcRenderer.invoke('bosstodo:task:update', id, patch),
    shiftSchedule: (id, options = {}) => ipcRenderer.invoke('bosstodo:task:schedule-shift', id, options),
    rescheduleOverdue: (taskIds = []) => ipcRenderer.invoke('bosstodo:task:reschedule-overdue', taskIds),
    move: (input) => ipcRenderer.invoke('bosstodo:task:move', input),
    moveGroup: (input) => ipcRenderer.invoke('bosstodo:task-group:move', input),
    reorderChain: (input) => ipcRenderer.invoke('bosstodo:task-chain:reorder', input),
    insertIntoChain: (input) => ipcRenderer.invoke('bosstodo:task-chain:insert', input),
    start: (id) => ipcRenderer.invoke('bosstodo:task:start', id),
    pause: (id) => ipcRenderer.invoke('bosstodo:task:pause', id),
    complete: (id, note = '') => ipcRenderer.invoke('bosstodo:task:complete', id, note),
    reopen: (id) => ipcRenderer.invoke('bosstodo:task:reopen', id),
    review: (id, input) => ipcRenderer.invoke('bosstodo:task:review', id, input),
    progress: (id, input) => ipcRenderer.invoke('bosstodo:task:progress', id, input),
    abandon: (id, note = '') => ipcRenderer.invoke('bosstodo:task:abandon', id, note),
    delete: (id) => ipcRenderer.invoke('bosstodo:task:delete', id),
    restore: (id) => ipcRenderer.invoke('bosstodo:task:restore', id),
    purge: (id) => ipcRenderer.invoke('bosstodo:task:purge', id)
  },
  workbench: () => ipcRenderer.invoke('bosstodo:workbench'),
  contacts: {
    list: () => ipcRenderer.invoke('bosstodo:contacts:list'),
    save: (input) => ipcRenderer.invoke('bosstodo:contacts:save', input),
    delete: (id) => ipcRenderer.invoke('bosstodo:contacts:delete', id)
  },
  lists: {
    list: () => ipcRenderer.invoke('bosstodo:lists:list'),
    save: (input) => ipcRenderer.invoke('bosstodo:lists:save', input),
    delete: (id) => ipcRenderer.invoke('bosstodo:lists:delete', id),
    reorder: (orderedIds) => ipcRenderer.invoke('bosstodo:lists:reorder', orderedIds)
  },
  reminders: {
    deliveryState: () => ipcRenderer.invoke('bosstodo:reminder:delivery-state'),
    resolve: (id, action, options = {}) => ipcRenderer.invoke('bosstodo:reminder:resolve', id, action, options),
    saveDraft: (id, interactionState = {}) => ipcRenderer.invoke('bosstodo:reminder:draft', id, interactionState)
  },
  config: {
    get: () => ipcRenderer.invoke('bosstodo:config:get'),
    set: (key, value) => ipcRenderer.invoke('bosstodo:config:set', key, value)
  },
  pomodoro: {
    get: () => ipcRenderer.invoke('bosstodo:pomodoro:get'),
    action: (name, payload = {}) => ipcRenderer.invoke('bosstodo:pomodoro:action', name, payload)
  },
  localApi: {
    getState: () => ipcRenderer.invoke('bosstodo:local-api:state'),
    sync: () => ipcRenderer.invoke('bosstodo:local-api:sync')
  },
  windows: {
    showTaskManager: (options = {}) => ipcRenderer.invoke('bosstodo:window:task-manager', options),
    showSettings: (options = {}) => ipcRenderer.invoke('bosstodo:window:settings', options),
    showTaskPanel: (options = {}) => ipcRenderer.invoke('bosstodo:window:task-panel', options),
    getTaskPanelOptions: () => ipcRenderer.invoke('bosstodo:window:task-panel-options'),
    fitReminder: (height) => ipcRenderer.invoke('bosstodo:window:fit-reminder', height),
    hideTaskPanel: () => ipcRenderer.invoke('bosstodo:window:task-panel-hide'),
    setPanelPinned: (pinned) => ipcRenderer.invoke('bosstodo:window:panel-pin', pinned),
    minimize: (type) => ipcRenderer.invoke('bosstodo:window:minimize', type),
    maximize: (type) => ipcRenderer.invoke('bosstodo:window:maximize', type),
    close: (type) => ipcRenderer.invoke('bosstodo:window:close', type),
    isMaximized: (type) => ipcRenderer.invoke('bosstodo:window:is-maximized', type)
  },
  drag: {
    getWindowPosition: () => ipcRenderer.invoke('bosstodo:drag:get-position'),
    dragWindow: (position) => ipcRenderer.invoke('bosstodo:drag:move', position),
    endDrag: () => ipcRenderer.invoke('bosstodo:drag:end')
  },
  data: {
    clear: () => ipcRenderer.invoke('bosstodo:data:clear')
  },
  app: {
    getVersion: () => ipcRenderer.invoke('bosstodo:app:version'),
    getInfo: () => ipcRenderer.invoke('bosstodo:app:info'),
    getUpdateState: () => ipcRenderer.invoke('bosstodo:app:update-state'),
    checkForUpdates: () => ipcRenderer.invoke('bosstodo:app:update-check'),
    installUpdate: () => ipcRenderer.invoke('bosstodo:app:update-install'),
    quit: () => ipcRenderer.invoke('bosstodo:app:quit'),
    openExternal: (url) => ipcRenderer.invoke('bosstodo:app:open-external', url),
    setAutoStart: (enabled) => ipcRenderer.invoke('bosstodo:app:auto-start', enabled)
  },
  clipboard: {
    writeText: (value) => ipcRenderer.invoke('bosstodo:clipboard:write-text', value)
  },
  utils: {
    log: (message, ...args) => ipcRenderer.invoke('bosstodo:log', message, ...args),
    getResourcePath: (resource) => ipcRenderer.invoke('bosstodo:resource-path', resource)
  },
  events: {
    onUpdateState: (callback) => on('bosstodo:update-state', callback),
    onCloudState: (callback) => on('bosstodo:cloud-state', callback),
    onUserAddressChanged: (callback) => on('bosstodo:user-address-changed', callback),
    onChanged: (callback) => on('bosstodo:changed', callback),
    onReminder: (callback) => on('bosstodo:reminder', callback),
    onReminderPolicy: (callback) => on('bosstodo:reminder-policy-changed', callback),
    onConfigChanged: (callback) => on('bosstodo:config-changed', callback),
    onTaskManagerOpen: (callback) => on('task-manager-open', callback),
    onTaskPanelOptions: (callback) => on('task-panel-open-options', callback),
    onPomodoro: (callback) => on('bosstodo:pomodoro', callback)
  }
};

contextBridge.exposeInMainWorld('bosstodo', api);
