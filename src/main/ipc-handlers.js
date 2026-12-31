const { ipcMain, BrowserWindow, app, shell, dialog, clipboard } = require('electron');
const path = require('path');
const fs = require('node:fs/promises');
const { AsyncLocalStorage } = require('node:async_hooks');
const { fileURLToPath } = require('node:url');

class IpcHandlers {
  constructor({ service, repository, reminderScheduler, windowManager, localApiServer, pomodoroService, runMutation, cloud, updaterService, getProfileEpoch = () => 0 }) {
    this.service = service;
    this.repository = repository;
    this.reminderScheduler = reminderScheduler;
    this.windowManager = windowManager;
    this.localApiServer = localApiServer;
    this.pomodoroService = pomodoroService;
    this.cloud = cloud;
    this.updaterService = updaterService;
    this.getProfileEpoch = getProfileEpoch;
    this.requestContext = new AsyncLocalStorage();
    this.runMutation = runMutation || ((operation) => operation());
  }

  initialize() {
    this.setupDataHandlers();
    this.setupWindowHandlers();
    this.setupConfigHandlers();
    this.setupUtilityHandlers();
    this.setupCloudHandlers();
  }

  handle(channel, handler) {
    ipcMain.removeHandler(channel);
    ipcMain.handle(channel, async (event, context, ...args) => {
      this.assertSender(event);
      const globalChannel = !channel.startsWith('bosstodo:cloud:recovery-')
        && /^bosstodo:(cloud:|config:|window:|drag:|app:|clipboard:|local-api:|log$|resource-path$)/.test(channel);
      if (!globalChannel && context?.profileEpoch !== this.getProfileEpoch()) throw new Error('登录账号或运行上下文已变化，请重新读取后操作');
      if (!globalChannel) this.cloud?.assertAccountAccess();
      return this.requestContext.run({ epoch: context?.profileEpoch }, async () => {
        const result = await handler(event, ...args);
        if (!globalChannel) this.cloud?.assertAccountAccess();
        if (!globalChannel && context?.profileEpoch !== this.getProfileEpoch()) throw new Error('登录账号或运行上下文已变化，旧窗口结果不再显示');
        return result;
      });
    });
  }

  replaceWorkspace({ service, repository, reminderScheduler }) {
    this.service = service;
    this.repository = repository;
    this.reminderScheduler = reminderScheduler;
  }

  assertSender(event) {
    if (!BrowserWindow.fromWebContents(event.sender) || event.senderFrame?.parent) throw new Error('不允许的窗口请求');
    const url = new URL(event.senderFrame?.url || event.sender.getURL());
    const localFile = url.protocol === 'file:' && path.resolve(fileURLToPath(url)) === path.resolve(this.windowManager.rendererFile());
    const development = process.env.NODE_ENV === 'development' && url.origin === this.windowManager.devBaseUrl;
    if (!localFile && !development) throw new Error('不允许的窗口来源');
  }

  setupCloudHandlers() {
    ipcMain.removeHandler('bosstodo:profile:context');
    ipcMain.handle('bosstodo:profile:context', (event) => {
      this.assertSender(event);
      return { profileEpoch: this.getProfileEpoch() };
    });
    if (!this.cloud) return;
    this.handle('bosstodo:cloud:state', () => this.cloud.state());
    this.handle('bosstodo:cloud:user-address', async () => {
      this.cloud.assertAccountAccess();
      const profileId = this.cloud.profiles.state.activeId;
      const address = await this.cloud.profiles.readUserAddress(profileId);
      this.cloud.assertAccountAccess();
      if (profileId !== this.cloud.profiles.state.activeId) throw new Error('当前账号已变化');
      return { profileId, address };
    });
    this.handle('bosstodo:cloud:save-user-address', async (_event, profileId, input) => {
      this.cloud.assertAccountAccess();
      const address = await this.cloud.profiles.saveUserAddress(profileId, input);
      this.broadcast('bosstodo:user-address-changed');
      return address;
    });
    this.handle('bosstodo:cloud:agent-connection', () => this.cloud.agentConnection());
    this.handle('bosstodo:cloud:agent-list', () => this.cloud.agentList());
    this.handle('bosstodo:cloud:agent-pairing-create', (_event, input) => this.cloud.agentPairingCreate(input));
    this.handle('bosstodo:cloud:agent-pairing-status', (_event, pairingId) => this.cloud.agentPairingStatus(pairingId));
    this.handle('bosstodo:cloud:agent-pairing-cancel', (_event, pairingId) => this.cloud.agentPairingCancel(pairingId));
    this.handle('bosstodo:cloud:agent-update', (_event, agentId, input) => this.cloud.agentUpdate(agentId, input));
    this.handle('bosstodo:cloud:agent-rename', (_event, agentId, name) => this.cloud.agentRename(agentId, name));
    this.handle('bosstodo:cloud:agent-revoke', (_event, agentId) => this.cloud.agentRevoke(agentId));
    this.handle('bosstodo:cloud:account-profile', () => this.cloud.accountProfile());
    this.handle('bosstodo:cloud:personalization', () => this.cloud.personalization());
    this.handle('bosstodo:cloud:save-personalization', (_event, input) => this.cloud.savePersonalization(input));
    this.handle('bosstodo:cloud:update-account-profile', (_event, input) => this.cloud.updateAccountProfile(input));
    this.handle('bosstodo:cloud:update-password', (_event, input) => this.cloud.updatePassword(input));
    this.handle('bosstodo:cloud:login', (_event, serverUrl) => this.cloud.signIn(serverUrl));
    this.handle('bosstodo:cloud:cancel-login', () => this.cloud.login.cancel());
    this.handle('bosstodo:cloud:export', async (event, id) => {
      const data = await this.cloud.exportAccount(id);
      const window = BrowserWindow.fromWebContents(event.sender);
      const result = await dialog.showSaveDialog(window, {
        title: '导出 BossTodo 账号资料',
        defaultPath: path.join(app.getPath('documents'), `bosstodo-account-${new Date().toISOString().slice(0, 10)}.json`),
        filters: [{ name: 'BossTodo 资料', extensions: ['json'] }],
        properties: ['createDirectory', 'showOverwriteConfirmation']
      });
      if (result.canceled || !result.filePath) return { canceled: true };
      const content = JSON.stringify(data, null, 2);
      try {
        await fs.writeFile(result.filePath, content, { encoding: 'utf8', flag: 'wx' });
      } catch (error) {
        if (error.code !== 'EEXIST') throw error;
        await fs.writeFile(result.filePath, content, { encoding: 'utf8' });
      }
      return { canceled: false, filePath: result.filePath };
    });
    this.handle('bosstodo:cloud:logout', (_event, id) => this.cloud.signOut(id));
    this.handle('bosstodo:cloud:switch-to-login', (_event, id) => this.cloud.switchToLogin(id));
    this.handle('bosstodo:cloud:deletion-status', (_event, id) => this.cloud.deletionStatus(id));
    this.handle('bosstodo:cloud:request-deletion', (_event, id, confirmation) =>
      this.cloud.requestDeletion(id, confirmation));
    this.handle('bosstodo:cloud:cancel-deletion', (_event, id, confirmation) =>
      this.cloud.cancelDeletion(id, confirmation));
    this.handle('bosstodo:cloud:sync', () => this.cloud.syncNow());
    this.handle('bosstodo:cloud:conflict-preview', () => this.cloud.previewConflict());
    this.handle('bosstodo:cloud:conflict-resolve', (_event, input) => this.cloud.resolveConflict(input));
    this.handle('bosstodo:cloud:recovery-open', (_event, id, options) => this.cloud.recovery.open(id, options));
    this.handle('bosstodo:cloud:recovery-page', (_event, id, reviewId, options) => this.cloud.recovery.page(id, reviewId, options));
     this.handle('bosstodo:cloud:recovery-choose', (_event, id, reviewId, input) => this.cloud.recovery.choose(id, reviewId, input));
     this.handle('bosstodo:cloud:recovery-validate', (_event, id, reviewId) => this.cloud.recovery.validate(id, reviewId));
     this.handle('bosstodo:cloud:recovery-commit', (_event, id, reviewId) => this.cloud.recovery.commit(id, reviewId));
     this.handle('bosstodo:cloud:recovery-cancel', (_event, id) => this.cloud.recovery.cancel(id));
    this.handle('bosstodo:cloud:reminder-settings', (_event, id) => this.cloud.reminderSettings(id));
    this.handle('bosstodo:cloud:reminder-policy', (_event, id, input) => this.cloud.setReminderPolicy(id, input));
    this.handle('bosstodo:cloud:devices', (_event, id) => this.cloud.devices(id));
    this.handle('bosstodo:cloud:revoke-device', (_event, id, deviceId) => this.cloud.revokeDevice(id, deviceId));
  }

  async changed({ refreshReminders = true } = {}) {
    if (refreshReminders) await this.reminderScheduler.refresh();
    this.broadcast('bosstodo:changed');
    this.cloud?.changed();
    await this.windowManager.updateTrayMenu().catch(() => {});
  }

  broadcast(channel, payload = {}) {
    for (const window of BrowserWindow.getAllWindows()) {
      if (!window.isDestroyed()) window.webContents.send(channel, payload);
    }
  }

  notifyPomodoroAlert(alert) {
    this.broadcast('bosstodo:pomodoro-alert', alert);
    this.windowManager.createTaskPanel({ mode: 'pomodoro-alert', pomodoroAlert: alert });
  }

  notifyReminder(reminder) {
    this.broadcast('bosstodo:reminder', reminder);
    this.windowManager.createTaskPanel({ mode: 'reminder', reminder });
  }

  setupDataHandlers() {
    this.handle('bosstodo:snapshot', (event, options = {}) => this.service.getSnapshot(options));
    this.handle('bosstodo:task:get', (event, id) => this.service.getTask(id));
    this.handle('bosstodo:task:create', async (event, input) => this.mutate(() => this.service.createTask(input)));
    this.handle('bosstodo:task-plan:create', async (event, plan) => this.mutate(() => this.service.createTaskPlan(plan)));
    this.handle('bosstodo:task:update', async (event, id, patch) => this.mutate(
      () => this.service.updateTask(id, patch),
      { refreshReminders: ['reminders', 'isDeleted', 'isAbandoned'].some((key) => Object.prototype.hasOwnProperty.call(patch, key)) }
    ));
    this.handle('bosstodo:task:schedule-shift', async (event, id, options = {}) => this.mutate(
      () => this.service.shiftTaskSchedule(id, options)
    ));
    this.handle('bosstodo:task:reschedule-overdue', async (event, taskIds = []) => this.mutate(
      () => this.service.rescheduleOverdueTasksToToday(taskIds)
    ));
    this.handle('bosstodo:task:move', async (event, input) => this.mutate(() => this.service.moveTask(input), { refreshReminders: false }));
    this.handle('bosstodo:task-group:move', async (event, input) => this.mutate(() => this.service.moveTaskGroup(input), { refreshReminders: false }));
    this.handle('bosstodo:task-chain:reorder', async (event, input) => this.mutate(() => this.service.reorderDependencyChain(input), { refreshReminders: false }));
    this.handle('bosstodo:task-chain:insert', async (event, input) => this.mutate(() => this.service.insertTaskIntoDependencyChain(input), { refreshReminders: false }));
    this.handle('bosstodo:task:start', async (event, id) => this.mutate(() => this.service.startTask(id), { refreshReminders: false }));
    this.handle('bosstodo:task:pause', async (event, id) => this.mutate(() => this.service.pauseTask(id), { refreshReminders: false }));
    this.handle('bosstodo:task:complete', async (event, id, note = '') => this.mutate(() => this.service.completeTask(id, note)));
    this.handle('bosstodo:task:reopen', async (event, id) => this.mutate(() => this.service.reopenTask(id)));
    this.handle('bosstodo:task:review', async (event, id, input) => this.mutate(() => this.service.reviewTask(id, input)));
    this.handle('bosstodo:task:progress', async (event, id, input) => this.mutate(() => this.service.addProgress(id, input), { refreshReminders: false }));
    this.handle('bosstodo:task:abandon', async (event, id, note = '') => this.mutate(() => this.service.abandonTask(id, note)));
    this.handle('bosstodo:task:delete', async (event, id) => this.mutate(() => this.service.deleteTask(id)));
    this.handle('bosstodo:task:restore', async (event, id) => this.mutate(() => this.service.restoreTask(id)));
    this.handle('bosstodo:task:purge', async (event, id) => this.mutate(() => this.service.permanentlyDeleteTask(id)));

    this.handle('bosstodo:workbench', () => this.service.getWorkbench());
    this.handle('bosstodo:contacts:list', () => this.repository.listContacts());
    this.handle('bosstodo:contacts:save', async (event, input) => this.mutate(() => this.service.saveContact(input), { refreshReminders: false }));
    this.handle('bosstodo:contacts:delete', async (event, id) => this.mutate(() => this.service.deleteContact(id), { refreshReminders: false }));
    this.handle('bosstodo:lists:list', () => this.repository.listLists());
    this.handle('bosstodo:lists:save', async (event, input) => this.mutate(() => this.repository.saveList(input), { refreshReminders: false }));
    this.handle('bosstodo:lists:delete', async (event, id) => this.mutate(() => this.repository.deleteList(id), { refreshReminders: false }));
    this.handle('bosstodo:lists:reorder', async (event, orderedIds) => this.mutate(() => this.repository.reorderLists(orderedIds), { refreshReminders: false }));
    this.handle('bosstodo:reminder:resolve', async (event, id, action, options = {}) => this.mutate(() => this.service.resolveReminder(id, action, options)));
    this.handle('bosstodo:reminder:delivery-state', () => this.reminderScheduler.presentationState());
    this.handle('bosstodo:reminder:draft', (event, id, interactionState = {}) =>
      this.mutate(() => this.service.saveReminderDraft(id, interactionState), { refreshReminders: false }));
    this.handle('bosstodo:data:clear', async () => this.mutate(() => this.repository.clearAllData()));
  }

  async mutate(operation, options = {}) {
    const epoch = this.requestContext.getStore()?.epoch;
    return this.runMutation(async () => {
      if (epoch !== this.getProfileEpoch()) throw new Error('登录账号或运行上下文已变化，旧窗口的修改没有写入');
      this.cloud?.assertAccountAccess();
      const result = await operation();
      await this.changed(options);
      return result;
    });
  }

  setupConfigHandlers() {
    this.handle('bosstodo:config:get', () => this.windowManager.getConfig());
    this.handle('bosstodo:config:set', async (event, key, value) => {
      this.windowManager.updateConfig(key, value);
      if (key === 'apiServer' || key.startsWith('apiServer.')) {
        await this.localApiServer.applyConfig(this.windowManager.getConfig());
      }
      this.broadcast('bosstodo:config-changed', { key, value });
      return this.windowManager.getConfig();
    });
    this.handle('bosstodo:local-api:state', () => this.localApiServer.getState());
    this.handle('bosstodo:local-api:sync', () => this.localApiServer.applyConfig(this.windowManager.getConfig()));
    this.handle('bosstodo:pomodoro:get', () => this.pomodoroService.snapshot());
    this.handle('bosstodo:pomodoro:action', (event, name, payload = {}) => this.pomodoroService.action(name, payload));
  }

  setupWindowHandlers() {
    this.handle('bosstodo:window:task-manager', (event, options = {}) => {
      this.windowManager.createTaskManagerWindow(options);
      return { ok: true };
    });
    this.handle('bosstodo:window:settings', (_event, options = {}) => {
      this.windowManager.createSettingsWindow(options);
      return { ok: true };
    });
    this.handle('bosstodo:window:task-panel', (event, options = {}) => {
      this.windowManager.createTaskPanel(options);
      return { ok: true };
    });
    this.handle('bosstodo:window:task-panel-options', () => this.windowManager.taskPanelOptions || {});
    this.handle('bosstodo:window:fit-reminder', (event, height) => {
      if (event.sender === this.windowManager.taskPanelWindow?.webContents) this.windowManager.fitReminder(height);
    });
    this.handle('bosstodo:window:task-panel-hide', () => this.windowManager.taskPanelWindow?.close());
    this.handle('bosstodo:window:panel-pin', (event, pinned) => this.windowManager.setPanelPinned(pinned));
    this.handle('bosstodo:window:minimize', (event, type) => this.windowManager.minimizeWindow(type));
    this.handle('bosstodo:window:maximize', (event, type) => this.windowManager.maximizeWindow(type));
    this.handle('bosstodo:window:close', (event, type) => this.windowManager.closeWindow(type));
    this.handle('bosstodo:window:is-maximized', (event, type) => this.windowManager.isWindowMaximized(type));
  }

  setupUtilityHandlers() {
    this.handle('bosstodo:app:update-state', () => this.updaterService?.getState() || { status: 'unavailable' });
    this.handle('bosstodo:app:update-check', () => this.updaterService?.checkNow() || { status: 'unavailable' });
    this.handle('bosstodo:app:update-install', () => this.updaterService?.installDownloaded() || { status: 'unavailable' });
    this.handle('bosstodo:clipboard:write-text', (_event, value) => {
      if (typeof value !== 'string' || !value) throw new Error('复制内容为空');
      clipboard.writeText(value);
      return true;
    });
    this.handle('bosstodo:drag:get-position', (event) => {
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window || window.isDestroyed()) return { x: 0, y: 0 };
      const [x, y] = window.getPosition();
      return { x, y };
    });
    this.handle('bosstodo:drag:move', (event, position) => {
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window || window.isDestroyed()) return;
      if (Number.isFinite(position?.x) && Number.isFinite(position?.y)) {
        const x = Math.round(position.x);
        const y = Math.round(position.y);
        if (window === this.windowManager.floatingWindow) {
          // setPosition reads back the current bounds. On fractional Windows
          // scaling that can round the size up again on every mouse move.
          const mini = this.windowManager.pomodoroDisplay === 'mini';
          const size = Number(this.windowManager.getConfig().floatingIcon.size || 50);
          window.setBounds({ x, y, width: mini ? 252 : size, height: mini ? 68 : size }, false);
        } else {
          window.setPosition(x, y, false);
        }
      }
    });
    this.handle('bosstodo:drag:end', (event) => {
      const window = BrowserWindow.fromWebContents(event.sender);
      if (window === this.windowManager.floatingWindow && !window.isDestroyed()) {
        const [x, y] = window.getPosition();
        this.windowManager.updateConfig('floatingIcon.x', x);
        this.windowManager.updateConfig('floatingIcon.y', y);
      }
    });
    this.handle('bosstodo:app:version', () => app.getVersion());
    this.handle('bosstodo:app:info', () => ({ name: app.getName(), version: app.getVersion(), platform: process.platform }));
    this.handle('bosstodo:app:quit', () => this.windowManager.appInstance?.quit?.() || app.quit());
    this.handle('bosstodo:app:open-external', async (event, url) => {
      if (!/^https?:\/\//i.test(url)) throw new Error('只允许打开 http/https 链接');
      await shell.openExternal(url);
      return true;
    });
    this.handle('bosstodo:app:auto-start', (event, enabled) => {
      this.windowManager.updateConfig('autoStart', Boolean(enabled));
      return this.windowManager.syncAutoStart?.() || { supported: false, enabled: Boolean(enabled) };
    });
    this.handle('bosstodo:log', (event, message, ...args) => console.log(message, ...args));
    this.handle('bosstodo:resource-path', (event, resource) => process.env.NODE_ENV === 'development'
      ? path.join(__dirname, '../../', resource)
      : path.join(process.resourcesPath, resource));
  }
}

module.exports = IpcHandlers;
