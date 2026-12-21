const path = require('path');
const { app, safeStorage, shell, BrowserWindow, net, powerMonitor, dialog } = require('electron');
const { installSafeProcessLogging } = require('./safe-process-logging');
const WindowManager = require('./window-manager');
const IpcHandlers = require('./ipc-handlers');
const LocalApiServer = require('./local-api-server');
const BossTodoRepository = require('../infrastructure/persistence/bosstodo-repository');
const BossTodoService = require('../domain/services/bosstodo-service');
const BossTodoReminderScheduler = require('../infrastructure/notification/bosstodo-reminder-scheduler');
const MutationQueue = require('./mutation-queue');
const PomodoroService = require('./pomodoro-service');
const { ProfileManager } = require('./cloud/profile-manager');
const SecureSessionStore = require('./cloud/secure-session-store');
const { OidcLogin } = require('./cloud/oidc-login');
const CloudController = require('./cloud/cloud-controller');
const CloudReminderInbox = require('./cloud/cloud-reminder-inbox');
const { DesktopUpdateService } = require('./desktop-update-service');
const crypto = require('node:crypto');

const { resolveUserData, taskIdFromLink } = require('./product-branding');
app.setName('BossTodo');
app.setPath('userData', resolveUserData(app.getPath('appData'), process.env.BOSSTODO_USER_DATA_DIR));
if (process.env.BOSSTODO_CACHE_DIR) {
  app.setPath('cache', path.resolve(process.env.BOSSTODO_CACHE_DIR));
}
if (process.env.BOSSTODO_E2E_DISABLE_GPU === '1') {
  app.commandLine.appendSwitch('disable-gpu');
  app.commandLine.appendSwitch('disable-gpu-compositing');
  app.disableHardwareAcceleration();
}

installSafeProcessLogging();

class BossTodoApp {
  constructor() {
    this.repository = null;
    this.taskService = null;
    this.reminderScheduler = null;
    this.windowManager = null;
    this.localApiServer = null;
    this.ipcHandlers = null;
    this.pomodoroService = null;
    this.mutationQueue = new MutationQueue();
    this.isQuitting = false;
    this.profileEpoch = 0;
    this.profileContextId = crypto.randomUUID();
    this.activeProfileId = 'local';
    this.cloud = null;
    this.remindersInitialized = false;
    this.startHidden = process.argv.includes('--bosstodo-start-hidden');
    this.desktopRecoveryTimer = null;
  }

  createReminderScheduler() {
    return new BossTodoReminderScheduler(this.repository, async (reminder) => {
      this.ipcHandlers?.notifyReminder(reminder);
    }, {
      isBlocked: () => this.isQuitting || !this.remindersInitialized || !this.cloud?.accessState().allowed,
      isCloudAuthoritative: () => Boolean(this.cloudReminderInbox?.isAuthoritative())
    });
  }

  async initialize() {
    await app.whenReady();
    if (!process.env.BOSSTODO_E2E_SKIP_SINGLE_INSTANCE && !app.requestSingleInstanceLock()) {
      app.quit();
      return;
    }

    if (app.isPackaged) {
      app.setAppUserModelId('com.BossTodo.app');
      app.setAsDefaultProtocolClient('bosstodo');
    }
    this.profiles = new ProfileManager(app.getPath('userData'));
    await this.profiles.initialize();
    this.activeProfileId = this.profiles.state.activeId;
    const dbPath = this.profiles.dbPath(this.activeProfileId);
    this.repository = new BossTodoRepository(dbPath);
    await this.repository.initialize();
    // A stale registry entry must never make an unbound account workspace look
    // like the active account. Start it as the isolated guest workspace; a
    // real account workspace is selected only after its database is bound.
    if (this.activeProfileId !== 'local' && !(await this.repository.sync.binding())) {
      await this.repository.close();
      this.profiles.state.activeId = 'local';
      await this.profiles.save();
      this.activeProfileId = 'local';
      this.repository = new BossTodoRepository(this.profiles.dbPath(this.activeProfileId));
      await this.repository.initialize();
    }
    this.taskService = new BossTodoService(this.repository);

    this.windowManager = new WindowManager(this);
    this.windowManager.taskService = this.taskService;
    await this.windowManager.initialize();
    // 开机自启只打开悬浮入口和托盘，不抢占老板当前桌面；用户双击入口即可打开任务管理。
    if (!this.startHidden) this.windowManager.createTaskManagerWindow({ timeFilter: 'all' });
    this.windowManager.syncAutoStart?.();

    this.reminderScheduler = this.createReminderScheduler();

    const broadcastChanged = async () => {
      this.ipcHandlers?.broadcast('bosstodo:changed');
      this.cloud?.changed();
      await this.windowManager.updateTrayMenu().catch(() => {});
    };
    this.localApiServer = new LocalApiServer({ windowManager: this.windowManager });
    await this.localApiServer.initialize();

    this.pomodoroService = new PomodoroService({
      windowManager: this.windowManager,
      broadcast: (channel, payload) => {
        if (channel === 'bosstodo:pomodoro-alert') this.ipcHandlers?.notifyPomodoroAlert(payload);
        else this.ipcHandlers?.broadcast(channel, payload);
      }
    });
    this.cloud = new CloudController({
      profiles: this.profiles,
      vault: new SecureSessionStore(path.join(app.getPath('userData'), 'secure-sessions'), safeStorage),
      login: new OidcLogin({
        openExternal: (url) => shell.openExternal(url),
        // 开发环境允许本机 Docker 云服务使用 HTTP；正式构建仍只接受 HTTPS。
        allowLoopback: process.env.BOSSTODO_ALLOW_LOOPBACK_CLOUD === '1'
          || process.env.NODE_ENV === 'development'
      }),
      getRepository: () => this.repository,
      switchWorkspace: (profileId) => this.switchWorkspace(profileId),
      runExclusive: (operation) => this.mutationQueue.run(operation),
      onIdentityChanged: () => this.invalidateProfileContext(),
      onState: (state) => {
        this.ipcHandlers?.broadcast('bosstodo:cloud-state', state)
        if (state?.phase === 'synced') this.cloud?.syncPersonalization?.().catch(() => {})
        const previousFeed = this.updaterService?.feedUrl?.href
        this.updaterService?.refreshFeed().then((enabled) => {
          if (enabled && previousFeed !== this.updaterService.feedUrl?.href) void this.updaterService.checkNow()
        }).catch(() => {})
      },
      onChanged: async () => {
        await this.refreshAfterSync();
        await broadcastChanged();
      },
      onReminderPolicyChanged: () => this.refreshReminderPolicy(),
      getNetworkOnline: () => net.isOnline(),
      getClientTelemetry: () => this.windowManager.getConfig().updateTelemetryEnabled
        ? { version: app.getVersion(), platform: process.platform, arch: process.arch }
        : null,
      defaultServerUrl: process.env.BOSSTODO_CLOUD_ORIGIN || (process.env.NODE_ENV === 'development' ? 'http://127.0.0.1:14318' : '')
    });
    this.updaterService = new DesktopUpdateService({
      app, dialog,
      onState: (state) => this.ipcHandlers?.broadcast('bosstodo:update-state', state),
      getCloudBaseUrl: () => {
        const activeId = this.profiles.state.activeId
        return activeId === 'local'
          ? this.cloud?.defaultServerUrl || ''
          : this.profiles.state.profiles[activeId]?.serverUrl || this.cloud?.defaultServerUrl || ''
      },
      getTelemetry: () => Boolean(this.windowManager.getConfig().updateTelemetryEnabled),
      getSyncState: () => this.cloud?.engine?.state || {}
    });
    this.ipcHandlers = new IpcHandlers({
      service: this.taskService,
      repository: this.repository,
      reminderScheduler: this.reminderScheduler,
      windowManager: this.windowManager,
      localApiServer: this.localApiServer,
      pomodoroService: this.pomodoroService,
      cloud: this.cloud,
      updaterService: this.updaterService,
      getProfileEpoch: () => this.profileEpoch,
      runMutation: (operation) => this.mutationQueue.run(operation)
    });
    this.ipcHandlers.initialize();
    this.pomodoroService.broadcast = (channel, payload) => this.ipcHandlers.broadcast(channel, payload);
    void this.updaterService.start();
    await this.cloud.initialize();
    this.activeProfileId = this.profiles.state.activeId;
    this.cloudReminderInbox = new CloudReminderInbox({cloud:this.cloud,getRepository:()=>this.repository,
      scheduler:this.reminderScheduler,runExclusive:operation=>this.mutationQueue.run(operation)});
    this.setupNetworkEvents();
    this.setupAppEvents();
    await this.cloudReminderInbox.start();
    this.remindersInitialized = true;
    await this.reminderScheduler.refresh();
    await this.reminderScheduler.restoreFired({ cloud: true });
    console.log(`[BossTodo] V2 启动完成，数据库: ${dbPath}`);
  }

  async switchWorkspace(profileId) {
    if (profileId === this.profiles.state.activeId && this.repository?.db) return;
    await this.cloudReminderInbox?.stop();
    this.cloudReminderInbox = null;
    this.reminderScheduler?.clear();
    await this.mutationQueue.tail;
    await this.repository?.close();

    this.profiles.state.activeId = profileId;
    await this.profiles.save();
    const nextRepository = new BossTodoRepository(this.profiles.dbPath(profileId));
    await nextRepository.initialize();
    this.repository = nextRepository;
    this.taskService = new BossTodoService(nextRepository);
    this.windowManager.taskService = this.taskService;
    this.reminderScheduler = this.createReminderScheduler();
    this.ipcHandlers?.replaceWorkspace({
      service: this.taskService,
      repository: this.repository,
      reminderScheduler: this.reminderScheduler
    });
    this.cloudReminderInbox = new CloudReminderInbox({
      cloud: this.cloud,
      getRepository: () => this.repository,
      scheduler: this.reminderScheduler,
      runExclusive: (operation) => this.mutationQueue.run(operation)
    });
    this.cloudReminderInbox.start();
    this.activeProfileId = profileId;
    this.invalidateProfileContext();
  }

  invalidateProfileContext() {
    this.profileEpoch++;
    this.profileContextId = crypto.randomUUID();
    this.activeProfileId = this.profiles.state.activeId;
    this.cloudReminderInbox?.resetAuthority();
    // Recreate renderer contexts instead of letting stale dialogs adopt a new identity.
    this.windowManager.taskPanelWindow?.destroy();
    this.windowManager.taskPanelOptions = {};
    for (const window of [this.windowManager.taskManagerWindow, this.windowManager.floatingWindow]) {
      if (window && !window.isDestroyed()) window.webContents.reload();
    }
    this.windowManager.updateTrayMenu?.().catch(() => {});
  }

  async refreshAfterSync() {
    // Existing fired reminders are restored only on startup/profile activation, not every pull.
    await this.reminderScheduler.refresh();
    await this.cloud?.syncPersonalization?.().catch(() => {});
  }

  async refreshReminderPolicy() {
    await this.reminderScheduler.refresh();
    const state = await this.reminderScheduler.presentationState();
    this.ipcHandlers?.broadcast('bosstodo:reminder-policy-changed', state);
    if (!state.allowed && state.reason !== 'cloud_delivery' && this.windowManager.taskPanelOptions?.mode === 'reminder') {
      this.windowManager.taskPanelWindow?.destroy();
      this.windowManager.taskPanelOptions = {};
    }
  }

  setupNetworkEvents() {
    this.networkOnlineHandler = () => this.cloud?.setNetworkOnline(true);
    this.networkOfflineHandler = () => this.cloud?.setNetworkOnline(false);
    net.on?.('online', this.networkOnlineHandler);
    net.on?.('offline', this.networkOfflineHandler);
    this.cloud?.setNetworkOnline(net.isOnline());
  }

  setupAppEvents() {
    app.on('window-all-closed', (event) => {
      if (!this.isQuitting) event.preventDefault();
    });
    app.on('activate', () => {
      if (!this.windowManager.hasWindows()) this.windowManager.createFloatingWindow();
    });
    const openTaskLink = value => {
      const taskId = taskIdFromLink(value);
      if (taskId) this.windowManager.createTaskManagerWindow({ timeFilter: 'all', taskId });
    };
    app.on('open-url', (event, url) => { event.preventDefault(); openTaskLink(url); });
    process.argv.forEach(openTaskLink);
    app.on('second-instance', (_event, argv) => {
      const link = argv.find(value => taskIdFromLink(value));
      if (link) { openTaskLink(link); return; }
      if (this.windowManager.taskManagerWindow && !this.windowManager.taskManagerWindow.isDestroyed()) {
        this.windowManager.taskManagerWindow.show();
        this.windowManager.taskManagerWindow.focus();
      } else {
        this.windowManager.createTaskManagerWindow();
      }
    });
    this.powerResumeHandler = () => this.scheduleDesktopRecovery('resume');
    this.powerUnlockHandler = () => this.scheduleDesktopRecovery('unlock-screen');
    powerMonitor.on?.('resume', this.powerResumeHandler);
    powerMonitor.on?.('unlock-screen', this.powerUnlockHandler);
    app.on('before-quit', (event) => {
      if (this.shutdownComplete) return;
      event.preventDefault();
      if (this.isShuttingDown) return;
      this.isShuttingDown = true;
      this.isQuitting = true;
      this.reminderScheduler?.clear();
      this.updaterService?.dispose();
      (async () => {
        clearTimeout(this.desktopRecoveryTimer);
        powerMonitor.removeListener?.('resume', this.powerResumeHandler);
        powerMonitor.removeListener?.('unlock-screen', this.powerUnlockHandler);
        await this.cloudReminderInbox?.stop();
        net.removeListener?.('online', this.networkOnlineHandler);
        net.removeListener?.('offline', this.networkOfflineHandler);
        await this.cloud?.dispose();
        await this.localApiServer?.dispose();
        await this.mutationQueue.tail;
        await this.repository?.close();
        this.windowManager?.cleanup();
      })().catch(() => {}).finally(() => {
        this.shutdownComplete = true;
        app.quit();
      });
    });
  }

  scheduleDesktopRecovery(reason) {
    if (this.isQuitting) return;
    clearTimeout(this.desktopRecoveryTimer);
    this.desktopRecoveryTimer = setTimeout(() => {
      this.desktopRecoveryTimer = null;
      this.windowManager?.recoverAfterSystemResume?.(reason);
    }, 700);
  }

  quit() {
    this.isQuitting = true;
    app.quit();
  }
}

if (require.main === module || process.type === 'browser') {
  new BossTodoApp().initialize().catch((error) => {
    console.error('[BossTodo] 启动失败:', error);
    app.quit();
  });
}

module.exports = BossTodoApp;
