const { BrowserWindow, Menu, Tray, app, nativeImage, screen } = require('electron');
const path = require('path');
const fs = require('fs');
const Store = require('electron-store');

class WindowManager {
  constructor(appInstance = null) {
    this.appInstance = appInstance;
    this.taskService = null;
    this.floatingWindow = null;
    this.pomodoroDisplay = 'normal';
    this.taskManagerWindow = null;
    this.settingsWindow = null;
    this.taskPanelWindow = null;
    this.taskPanelOptions = {};
    this.tray = null;
    this.isPanelPinned = false;
    this.pomodoroRestoreWindow = null;
    this.devPort = process.env.VITE_DEV_PORT || '5185';
    this.devBaseUrl = `http://127.0.0.1:${this.devPort}`;
    this.displayMetricsHandler = null;
    this.configStore = new Store({
      name: 'bosstodo-v2-config',
      defaults: {
        floatingIcon: { x: 100, y: 100, size: 50, opacity: 100, visible: true },
        autoStart: false,
        notificationSound: { enabled: true, soundFile: 'ding-126626.mp3', volume: 50 },
        apiServer: { enabled: true, host: '127.0.0.1', port: 12549 },
        schedule: { defaultDateReminderTime: '09:00' },
        pomodoro: { focusMinutes: 50, shortBreakMinutes: 2, longBreakMinutes: 20, longBreakEvery: 4, autoStartNext: false, autoBreak: false }
      }
    });
  }

  async initialize() {
    this.createFloatingWindow();
    this.createTray();
    this.displayMetricsHandler = () => this.recoverAfterSystemResume('display-metrics-changed');
    screen.on('display-metrics-changed', this.displayMetricsHandler);
  }

  rendererFile() {
    return path.join(__dirname, '../renderer/dist/index.html');
  }

  loadRoute(window, route = '') {
    if (process.env.NODE_ENV === 'development') {
      // Vite 当前以 src/renderer 作为 root，开发服务器稳定提供的是
      // /index.html；直接请求 / 在部分 Windows 环境会返回 404。
      return window.loadURL(`${this.devBaseUrl}/index.html#/${route}`);
    }
    return window.loadFile(this.rendererFile(), { hash: route });
  }

  attachLoadDiagnostics(window, name) {
    window.webContents.on('did-fail-load', (event, code, description, validatedURL, isMainFrame) => {
      if (!isMainFrame) return;
      console.error(`[${name}] 页面加载失败`, {
        code,
        description,
        validatedURL,
        rendererFile: this.rendererFile()
      });
    });
    window.webContents.on('did-finish-load', () => {
      console.log(`[${name}] 页面加载完成`, {
        url: window.webContents.getURL(),
        rendererFile: this.rendererFile()
      });
    });
    window.webContents.on('render-process-gone', (event, details) => {
      console.error(`[${name}] 渲染进程退出`, details);
      if (this.appInstance?.isQuitting || details.reason === 'clean-exit' || window.isDestroyed()) return;
      // Windows 从休眠恢复时 Chromium 可能只丢渲染进程，主进程和窗口句柄仍在。
      // 自动重载可以保留窗口位置，避免用户只能去托盘重新启动程序。
      if (window.__bosstodoRecoveryScheduled) return;
      window.__bosstodoRecoveryScheduled = true;
      setTimeout(() => {
        window.__bosstodoRecoveryScheduled = false;
        if (!window.isDestroyed() && !this.appInstance?.isQuitting) window.reload();
      }, 350);
    });
    window.webContents.on('console-message', (event, level, message, line, sourceId) => {
      if (level >= 2) {
        console.error(`[${name}] renderer console`, { level, message, line, sourceId });
      }
    });
  }

  webPreferences() {
    return {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    };
  }

  createFloatingWindow() {
    if (this.floatingWindow && !this.floatingWindow.isDestroyed()) return this.floatingWindow;
    const config = this.configStore.get('floatingIcon');
    const size = Math.max(40, Number(config.size || 50));
    const saved = { x: Number(config.x), y: Number(config.y) };
    const displays = screen.getAllDisplays();
    const savedDisplay = displays.find((display) => {
      const area = display.workArea;
      return Number.isFinite(saved.x) && Number.isFinite(saved.y)
        && saved.x < area.x + area.width && saved.x + size > area.x
        && saved.y < area.y + area.height && saved.y + size > area.y;
    }) || screen.getPrimaryDisplay();
    const area = savedDisplay.workArea;
    const margin = 16;
    const maxX = area.x + area.width - size - margin;
    const maxY = area.y + area.height - size - margin;
    const x = Number.isFinite(saved.x) ? Math.min(Math.max(saved.x, area.x), maxX) : maxX;
    const y = Number.isFinite(saved.y) ? Math.min(Math.max(saved.y, area.y), maxY) : maxY;
    // A monitor can disappear or change scaling between launches. Keep the
    // saved position when it is usable, otherwise repair it to the primary
    // display instead of creating an invisible entry point.
    if (x !== saved.x || y !== saved.y) {
      this.configStore.set('floatingIcon.x', x);
      this.configStore.set('floatingIcon.y', y);
    }
    this.floatingWindow = new BrowserWindow({
      width: size,
      height: size,
      x,
      y,
      frame: false,
      transparent: false,
      // 透明小窗在部分 Windows 桌面合成路径下会丢失网页内容；
      // 给窗口一个明确底色，确保悬浮入口在桌面层始终可见。
      backgroundColor: '#376fe8',
      opacity: 1,
      hasShadow: true,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: false,
      movable: false,
      minimizable: false,
      maximizable: false,
      closable: false,
      show: false,
      webPreferences: this.webPreferences()
    });
    this.attachLoadDiagnostics(this.floatingWindow, 'FloatingWindow');
    this.loadRoute(this.floatingWindow).catch(console.error);
    this.floatingWindow.once('ready-to-show', () => this.applyFloatingIconConfig());
    // 某些 Windows 桌面合成路径不会触发 ready-to-show，但页面已经完成加载。
    // 这里用 did-finish-load 兜底，确保入口不会停留在“窗口存在但不可见”的状态。
    this.floatingWindow.webContents.once('did-finish-load', () => {
      setTimeout(() => this.applyFloatingIconConfig(), 0);
    });
    this.floatingWindow.on('moved', () => {
      const [x, y] = this.floatingWindow.getPosition();
      this.configStore.set('floatingIcon.x', x);
      this.configStore.set('floatingIcon.y', y);
    });
    this.floatingWindow.on('closed', () => { this.floatingWindow = null; });
    return this.floatingWindow;
  }

  createTaskManagerWindow(options = {}) {
    if (this.pomodoroDisplay !== 'normal') this.appInstance?.pomodoroService?.setDisplay('normal');
    const timeFilter = ['today', 'all'].includes(options.timeFilter) ? options.timeFilter : null;
    const taskId = options.taskId ? String(options.taskId) : null;
    const section = options.section === 'workbench' ? 'workbench' : 'tasks';
    if (this.taskManagerWindow && !this.taskManagerWindow.isDestroyed()) {
      if (this.taskManagerWindow.isMinimized()) this.taskManagerWindow.restore();
      this.taskManagerWindow.show();
      this.taskManagerWindow.focus();
      this.taskManagerWindow.webContents.send('task-manager-open', { timeFilter, taskId, section });
      return this.taskManagerWindow;
    }
    this.taskManagerWindow = new BrowserWindow({
      width: 1320,
      height: 820,
      minWidth: 1120,
      minHeight: 620,
      title: 'BossTodo - 任务管理',
      icon: this.getCurrentAppIcon(),
      frame: false,
      titleBarStyle: process.platform === 'darwin' ? 'hiddenInset' : 'hidden',
      show: true,
      transparent: false,
      backgroundColor: '#F5F6F8',
      webPreferences: this.webPreferences()
    });
    this.attachLoadDiagnostics(this.taskManagerWindow, 'TaskManagerWindow');
    this.taskManagerWindow.webContents.on('before-input-event', (event, input) => {
      if (input.type === 'keyDown' && input.key === 'Escape' && this.pomodoroDisplay === 'immersive') {
        event.preventDefault();
        this.appInstance?.pomodoroService?.setDisplay('normal');
      }
    });
    const query = new URLSearchParams();
    if (timeFilter) query.set('timeFilter', timeFilter);
    if (taskId) query.set('taskId', taskId);
    if (section === 'workbench') query.set('section', section);
    const route = `task-manager${query.toString() ? `?${query}` : ''}`;
    this.loadRoute(this.taskManagerWindow, route).catch((error) => console.error('[TaskManagerWindow] 页面加载失败:', error));
    this.taskManagerWindow.on('closed', () => {
      this.taskManagerWindow = null;
      this.pomodoroRestoreWindow = null;
      if (this.pomodoroDisplay !== 'normal') this.appInstance?.pomodoroService?.setDisplay('normal');
    });
    return this.taskManagerWindow;
  }

  createSettingsWindow(options = {}) {
    const tabs = new Set(['general', 'personalization', 'account', 'focus', 'data']);
    const sections = new Set(['profile', 'security', 'sync', 'agent']);
    const tab = tabs.has(options.tab) ? options.tab : 'general';
    const requestedSection = options.section;
    const section = tab === 'general' && requestedSection === 'update' ? 'update'
      : tab === 'account' && sections.has(requestedSection) ? requestedSection : '';
    const route = tab === 'general' && !section
      ? 'settings'
      : `settings?tab=${encodeURIComponent(tab)}${section ? `&section=${encodeURIComponent(section)}` : ''}`;
    if (this.settingsWindow && !this.settingsWindow.isDestroyed()) {
      this.settingsWindow.show();
      this.settingsWindow.focus();
      this.loadRoute(this.settingsWindow, route).catch(console.error);
      return this.settingsWindow;
    }
    this.settingsWindow = new BrowserWindow({
      width: 900,
      height: 650,
      minWidth: 760,
      minHeight: 560,
      title: 'BossTodo - 设置',
      icon: this.getCurrentAppIcon(),
      frame: false,
      show: true,
      backgroundColor: '#F5F6F8',
      webPreferences: this.webPreferences()
    });
    this.loadRoute(this.settingsWindow, route).catch(console.error);
    this.settingsWindow.on('closed', () => { this.settingsWindow = null; });
    return this.settingsWindow;
  }

  createTaskPanel(options = {}) {
    this.taskPanelOptions = options;
    if (options.pinned === true) this.isPanelPinned = true;
    if (this.taskPanelWindow && !this.taskPanelWindow.isDestroyed()) {
      this.taskPanelWindow.show();
      this.taskPanelWindow.focus();
      this.taskPanelWindow.webContents.send('task-panel-open-options', options);
      return this.taskPanelWindow;
    }
    const floatingBounds = this.floatingWindow?.getBounds() || { x: 100, y: 100, width: 50, height: 50 };
    const display = screen.getDisplayNearestPoint({ x: floatingBounds.x, y: floatingBounds.y });
    const width = Math.min(440, display.workArea.width - 24);
    const reminderMode = options.mode === 'reminder' || options.mode === 'pomodoro-alert';
    const preferredHeight = options.mode === 'reminder' ? 230 : reminderMode ? 500 : Math.max(520, Math.floor(display.workArea.height * 0.76));
    const height = Math.min(reminderMode ? 500 : 680, preferredHeight, display.workArea.height - 24);
    let x = floatingBounds.x + floatingBounds.width + 10;
    if (x + width > display.workArea.x + display.workArea.width) x = floatingBounds.x - width - 10;
    let y = Math.min(floatingBounds.y, display.workArea.y + display.workArea.height - height);
    y = Math.max(y, display.workArea.y);
    // The reminder popup is sized by its content. A thick frame adds invisible resize borders
    // and Windows snap-to-edge resizing, which made the popup "grow" while it was dragged.
    const reminderOnly = options.mode === 'reminder';
    this.taskPanelWindow = new BrowserWindow({
      width,
      height,
      minWidth: Math.floor(width * 0.8),
      minHeight: Math.min(height, options.mode === 'reminder' ? 120 : reminderMode ? 420 : 480),
      x,
      y,
      frame: false,
      show: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      resizable: !reminderOnly,
      maximizable: false,
      thickFrame: !reminderOnly,
      backgroundColor: options.mode === 'reminder' ? '#FFFFFF' : '#1D2025',
      webPreferences: this.webPreferences()
    });
    // Never derive the width from getBounds() again: on fractional Windows scaling the
    // read-back value is rounded and writing it back ratchets the window wider on every fit.
    this.taskPanelWidth = width;
    const route = `task-panel?mode=${encodeURIComponent(options.mode || 'tasks')}`;
    this.loadRoute(this.taskPanelWindow, route).catch(console.error);
    this.taskPanelWindow.once('ready-to-show', () => {
      this.taskPanelWindow.show();
      this.taskPanelWindow.webContents.send('task-panel-open-options', options);
    });
    this.taskPanelWindow.on('blur', () => {
      setTimeout(() => {
        if (!this.isPanelPinned && this.taskPanelWindow && !this.taskPanelWindow.isDestroyed()) {
          const point = screen.getCursorScreenPoint();
          const bounds = this.taskPanelWindow.getBounds();
          const inside = point.x >= bounds.x - 10 && point.x <= bounds.x + bounds.width + 10
            && point.y >= bounds.y - 10 && point.y <= bounds.y + bounds.height + 10;
          if (!inside) this.taskPanelWindow.close();
        }
      }, 140);
    });
    this.taskPanelWindow.on('closed', () => {
      this.taskPanelWindow = null;
      this.taskPanelOptions = {};
      this.isPanelPinned = false;
      this.applyFloatingIconConfig();
    });
    return this.taskPanelWindow;
  }

  fitReminder(requested) {
    const win = this.taskPanelWindow;
    if (!win || win.isDestroyed() || (requested !== null && !Number.isFinite(requested))) return;
    const bounds = win.getBounds();
    const work = screen.getDisplayMatching(bounds).workArea;
    const maxHeight = Math.max(1, work.height - 16);
    const focus = this.taskPanelOptions.mode === 'pomodoro-alert';
    const minHeight = Math.min(maxHeight, requested !== null ? 120 : focus ? 420 : 480);
    const natural = requested === null ? (focus ? 500 : Math.min(680, Math.max(520, work.height * 0.76)))
      : requested + bounds.height - win.getContentBounds().height;
    const height = Math.min(maxHeight, Math.max(minHeight, Math.ceil(natural)));
    const [minWidth, previousMin] = win.getMinimumSize();
    if (previousMin !== minHeight) win.setMinimumSize(minWidth, minHeight);
    const y = Math.max(work.y, Math.min(bounds.y, work.y + work.height - height));
    const width = Math.min(this.taskPanelWidth || bounds.width, work.width - 16);
    const x = Math.max(work.x, Math.min(bounds.x, work.x + work.width - width));
    if (height !== bounds.height || y !== bounds.y || width !== bounds.width) {
      win.setBounds({ x, y, width, height });
    }
  }

  setPanelPinned(pinned) {
    this.isPanelPinned = Boolean(pinned);
    if (this.isPanelPinned) this.floatingWindow?.hide();
    else this.applyFloatingIconConfig();
  }

  createTray() {
    const iconPath = this.resolveResource('resources/tray-icon.png');
    if (!fs.existsSync(iconPath)) return;
    const image = nativeImage.createFromPath(iconPath);
    if (image.isEmpty()) return;
    this.tray = new Tray(image.resize({ width: 16, height: 16 }));
    this.tray.setToolTip('BossTodo');
    this.updateTrayMenu().catch(console.error);
    // 单击弹菜单前先等满系统双击间隔。直接弹菜单会吞掉稍慢的第二下点击，双击就失效了。
    const doubleClickWindow = process.platform === 'win32' ? 500 : 220;
    let clickTimer = null;
    this.tray.on('click', () => {
      clearTimeout(clickTimer);
      clickTimer = setTimeout(() => {
        clickTimer = null;
        this.tray?.popUpContextMenu();
      }, doubleClickWindow);
    });
    // 右键直接弹菜单，不用等双击判定。
    this.tray.on('right-click', () => {
      clearTimeout(clickTimer);
      clickTimer = null;
      this.tray?.popUpContextMenu();
    });
    // 双击把任务管理窗口显示到前台，不改变窗口里当前的筛选。
    this.tray.on('double-click', () => {
      clearTimeout(clickTimer);
      clickTimer = null;
      this.createTaskManagerWindow();
    });
  }

  async updateTrayMenu() {
    if (!this.tray) return;
    let count = 0;
    try {
      const snapshot = this.appInstance?.cloud?.accessState().allowed ? await this.taskService?.getSnapshot() : null;
      count = snapshot?.counts?.today || 0;
    } catch {}
    const visible = this.configStore.get('floatingIcon.visible', true);
    // 菜单顺序固定：打开任务管理 → 悬浮入口 → 设置 → 退出。
    this.tray.setContextMenu(Menu.buildFromTemplate([
      { label: count ? `打开任务管理（今天 ${count}）` : '打开任务管理', click: () => this.createTaskManagerWindow({ timeFilter: 'today' }) },
      { label: visible ? '隐藏悬浮入口' : '显示悬浮入口', click: () => {
        this.updateConfig('floatingIcon.visible', !visible);
        this.updateTrayMenu().catch(console.error);
      } },
      { label: '设置', click: () => this.createSettingsWindow() },
      { type: 'separator' },
      { label: '退出 BossTodo', click: () => this.quit() }
    ]));
  }

  loginItemOptions() {
    return {
      name: 'BossTodo',
      path: process.execPath,
      args: process.defaultApp && !app.isPackaged
        ? [app.getAppPath(), '--bosstodo-start-hidden']
        : ['--bosstodo-start-hidden']
    };
  }

  syncAutoStart() {
    if (process.platform !== 'win32' || !app.isPackaged) {
      console.log('[BossTodo] 开机启动未注册：当前不是 Windows 正式安装包');
      return { supported: false, enabled: Boolean(this.configStore.get('autoStart')) };
    }
    const enabled = Boolean(this.configStore.get('autoStart'));
    // Remove the old Run entry before registering the same preference under the new product name.
    app.setLoginItemSettings({ openAtLogin: false, name: 'BossTodo' });
    app.setLoginItemSettings({ openAtLogin: enabled, ...this.loginItemOptions() });
    return { supported: true, enabled, settings: app.getLoginItemSettings?.() };
  }

  recoverAfterSystemResume(reason = 'resume') {
    if (this.appInstance?.isQuitting) return;
    if (!this.tray) this.createTray();
    else if (reason === 'resume' || reason === 'unlock-screen') {
      // Explorer 重启或睡眠恢复后，旧 Tray 句柄可能还在但图标已从通知区域消失。
      try { this.tray.destroy(); } catch {}
      this.tray = null;
      this.createTray();
    }
    if (!this.floatingWindow || this.floatingWindow.isDestroyed()) this.createFloatingWindow();
    this.ensureFloatingWindowOnScreen();
    const floating = this.floatingWindow;
    if (floating && !floating.isDestroyed()) {
      if (floating.webContents.isCrashed?.()) floating.webContents.reload();
      setTimeout(() => this.applyFloatingIconConfig(), 0);
    }
    for (const window of [this.taskManagerWindow, this.settingsWindow, this.taskPanelWindow]) {
      if (window && !window.isDestroyed() && window.webContents.isCrashed?.()) window.webContents.reload();
    }
  }

  ensureFloatingWindowOnScreen() {
    const window = this.floatingWindow;
    if (!window || window.isDestroyed()) return;
    const bounds = window.getBounds();
    const display = screen.getDisplayMatching(bounds) || screen.getPrimaryDisplay();
    const area = display.workArea;
    const margin = 16;
    const width = Math.max(40, Math.min(bounds.width, area.width - margin * 2));
    const height = Math.max(40, Math.min(bounds.height, area.height - margin * 2));
    const x = Math.min(Math.max(bounds.x, area.x + margin), area.x + area.width - width - margin);
    const y = Math.min(Math.max(bounds.y, area.y + margin), area.y + area.height - height - margin);
    if (x !== bounds.x || y !== bounds.y || width !== bounds.width || height !== bounds.height) {
      window.setBounds({ x, y, width, height }, false);
      this.configStore.set('floatingIcon.x', x);
      this.configStore.set('floatingIcon.y', y);
    }
  }

  resolveResource(resource) {
    const developmentPath = path.join(__dirname, '../../', resource);
    if (process.env.NODE_ENV === 'development') return developmentPath;

    // electron-builder keeps application files inside app.asar. Static files
    // under the project's resources/ folder are copied into the renderer
    // bundle, so process.resourcesPath/resources/... is not a valid packaged
    // path. Prefer an unpacked file when one exists, then the asar bundle.
    const unpackedPath = path.join(process.resourcesPath, resource);
    if (fs.existsSync(unpackedPath)) return unpackedPath;
    const bundledName = path.basename(resource);
    const bundledPath = path.join(__dirname, '../renderer/dist', bundledName);
    if (fs.existsSync(bundledPath)) return bundledPath;
    return developmentPath;
  }

  getCurrentAppIcon() {
    const file = this.resolveResource('resources/icon-3.png');
    return fs.existsSync(file) ? nativeImage.createFromPath(file) : null;
  }

  getConfig() {
    return this.configStore.store;
  }

  updateConfig(key, value) {
    this.configStore.set(key, value);
    if (key.startsWith('floatingIcon.')) this.applyFloatingIconConfig();
    return this.configStore.get(key);
  }

  applyFloatingIconConfig() {
    if (!this.floatingWindow || this.floatingWindow.isDestroyed()) return;
    if (this.pomodoroDisplay !== 'normal') return;
    const config = this.configStore.get('floatingIcon');
    const size = Number(config.size || 50);
    this.floatingWindow.setMinimumSize(size, size);
    this.floatingWindow.setMaximumSize(size, size);
    this.floatingWindow.setSize(size, size);
    this.floatingWindow.setBackgroundColor('#376fe8');
    this.floatingWindow.setAlwaysOnTop(true, 'floating');
    // 普通悬浮入口必须保持可辨识；透明度只允许作为轻微效果，不能让入口消失。
    this.floatingWindow.setOpacity(1);
    this.floatingWindow.setIgnoreMouseEvents(false);
    if (config.visible && !this.isPanelPinned) {
      this.floatingWindow.showInactive();
      this.floatingWindow.moveTop();
    }
    else this.floatingWindow.hide();
  }

  applyPomodoroDisplay(snapshot = {}) {
    const display = ['mini', 'immersive'].includes(snapshot.display) ? snapshot.display : 'normal';
    if (display === this.pomodoroDisplay) return;
    const win = this.createFloatingWindow();
    const manager = this.taskManagerWindow;
    const previous = this.pomodoroDisplay;
    this.pomodoroDisplay = display;

    if (previous === 'normal' && manager) {
      this.pomodoroRestoreWindow = {
        visible: manager.isVisible(), maximized: manager.isMaximized(), fullscreen: manager.isFullScreen(),
        bounds: manager.getNormalBounds()
      };
    }
    if (previous === 'immersive' && manager && !this.pomodoroRestoreWindow?.fullscreen) {
      const targetBounds = this.pomodoroRestoreWindow?.bounds;
      if (targetBounds) {
        manager.once('leave-full-screen', () => {
          if (!manager.isDestroyed() && !manager.isFullScreen() && !manager.isMaximized()) {
            manager.setBounds(targetBounds, false);
          }
        });
      }
      manager.setFullScreen(false);
    }
    if (display === 'mini') {
      manager?.hide();
      win.setMaximumSize(252, 68);
      win.setMinimumSize(252, 68);
      win.setSize(252, 68, false);
      this.ensureFloatingWindowOnScreen();
      win.setBackgroundColor('#f4f6f8');
      win.setAlwaysOnTop(true, 'floating');
      win.showInactive();
      return;
    }
    if (display === 'immersive') {
      win.hide();
      manager?.show();
      manager?.setFullScreen(true);
      manager?.focus();
      return;
    }

    const restore = this.pomodoroRestoreWindow;
    this.pomodoroRestoreWindow = null;
    if (manager && restore) {
      if (restore.fullscreen) manager.setFullScreen(true);
      else if (restore.maximized) manager.maximize();
      else {
        if (manager.isMaximized()) manager.unmaximize();
        manager.setBounds(restore.bounds);
      }
      if (restore.visible) manager.show();
      else manager.hide();
    }
    this.applyFloatingIconConfig();
  }

  getWindowByType(type) {
    return { taskManager: this.taskManagerWindow, settings: this.settingsWindow }[type] || null;
  }

  minimizeWindow(type) { this.getWindowByType(type)?.minimize(); }
  maximizeWindow(type) {
    const window = this.getWindowByType(type);
    if (!window) return;
    if (window.isMaximized()) window.unmaximize();
    else window.maximize();
  }
  closeWindow(type) { this.getWindowByType(type)?.close(); }
  isWindowMaximized(type) { return Boolean(this.getWindowByType(type)?.isMaximized()); }
  hasWindows() { return Boolean(this.floatingWindow || this.taskManagerWindow || this.settingsWindow || this.taskPanelWindow); }

  quit() {
    if (this.appInstance?.quit) this.appInstance.quit();
    else app.quit();
  }

  cleanup() {
    if (this.displayMetricsHandler) {
      screen.removeListener('display-metrics-changed', this.displayMetricsHandler);
      this.displayMetricsHandler = null;
    }
    if (this.taskManagerWindow && !this.taskManagerWindow.isDestroyed() && this.taskManagerWindow.isFullScreen()) {
      this.taskManagerWindow.setFullScreen(false);
    }
    for (const window of [this.taskPanelWindow, this.taskManagerWindow, this.settingsWindow]) {
      if (window && !window.isDestroyed()) window.close();
    }
    if (this.floatingWindow && !this.floatingWindow.isDestroyed()) {
      this.floatingWindow.setClosable(true);
      this.floatingWindow.close();
    }
    this.tray?.destroy();
    this.tray = null;
  }
}

module.exports = WindowManager;
