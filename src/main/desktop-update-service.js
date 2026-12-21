const { trustedUrl } = require('./cloud/oidc-login');
const semver = require('semver');

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const FEED_PATH = 'releases/windows-x64/';

function safeReleaseFiles(info, feedUrl) {
  if (!feedUrl || !Array.isArray(info?.files) || !info.files.length) return [];
  const filesPrefix = feedUrl.pathname.replace(/releases\/windows-x64\/$/, 'releases/files/');
  const files = [];
  for (const file of info.files) {
    const raw = file.url || file.path;
    if (typeof raw !== 'string' || !raw) return [];
    let url;
    try { url = new URL(raw, feedUrl); } catch { return []; }
    if (!url.pathname.startsWith(filesPrefix)) return [];
    const segments = url.pathname.slice(filesPrefix.length).split('/');
    if (url.origin !== feedUrl.origin || url.protocol !== feedUrl.protocol
      || segments.length !== 2 || !segments[0] || !segments[1]
      || url.search || url.hash) return [];
    let name;
    let releaseId;
    try {
      name = decodeURIComponent(segments[1]);
      releaseId = decodeURIComponent(segments[0]);
    } catch { return []; }
    if (!name || /[\\/]/.test(name) || name === '.' || name === '..'
      || !/^[a-zA-Z0-9 .()+_-]{1,220}$/.test(name)
      || !/^[a-zA-Z0-9._-]{1,128}$/.test(releaseId)) return [];
    files.push({ name, releaseId, url: url.href, sha512: file.sha512 || null, size: file.size || null });
  }
  return files;
}

function compareVersions(left, right) {
  if (!semver.valid(left) || !semver.valid(right)) return null;
  return semver.compare(left, right);
}

class DesktopUpdateService {
  constructor({ app, dialog, getCloudBaseUrl, getTelemetry = () => false, getSyncState = () => ({}),
    updater, fetchImpl = globalThis.fetch, platform = process.platform,
    arch = process.arch, onState = () => {} }) {
    updater ||= require('electron-updater').autoUpdater;
    Object.assign(this, { app, dialog, getCloudBaseUrl, getTelemetry, getSyncState, updater, fetch: fetchImpl,
      platform, arch, onState });
    this.state = { status: 'idle', currentVersion: app.getVersion(), availableVersion: null,
      progress: 0, error: '', checkedAt: null };
    this.feedUrl = null;
    this.pendingInfo = null;
    this.downloadedVersion = null;
    this.promptOpen = false;
    this.disposed = false;
    this.onAvailable = (info) => this.handleAvailable(info);
    this.onProgress = (progress) => this.setState({ status: 'downloading', progress: Number(progress.percent) || 0 });
    this.onDownloaded = (info) => { void this.handleDownloaded(info); };
    this.onError = (error) => {
      if (/checksum|sha512|sha256|integrity/i.test(String(error?.message || ''))) this.pendingInfo = null;
      this.setState({ status: 'error', error: this.errorMessage(error) });
    };
  }

  getState() { return { ...this.state }; }

  setState(patch) {
    this.state = { ...this.state, ...patch };
    this.onState(this.getState());
    this.updater.emit('bosstodo:update-state', this.getState());
  }

  errorMessage(error) {
    if (error?.code === 'NETWORK_OFFLINE' || !this.fetch) return '当前无法连接更新服务，联网后会自动重试。';
    if (error?.code === 'UPDATE_FEED_UNAVAILABLE') return '更新服务暂时不可用，请稍后重试。';
    if (error?.code === 'UPDATE_FEED_INVALID') return '更新服务返回的信息不完整，暂未安装更新。';
    if (error?.code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND') return '更新清单尚未发布完成，请稍后重试。';
    const message = String(error?.message || '');
    return /checksum|sha512|sha256|integrity/i.test(message)
      ? '更新文件校验未通过，已阻止安装。'
      : '暂时无法检查更新，联网后会自动重试。';
  }

  telemetryHeaders() {
    if (!this.getTelemetry()) return {};
    let sync = {};
    try { sync = this.getSyncState?.() || {}; } catch {}
    return {
      'X-BossTodo-Client-Version': this.app.getVersion(),
      'X-BossTodo-Client-Platform': this.platform,
      'X-BossTodo-Client-Arch': this.arch,
      ...(sync.phase ? { 'X-BossTodo-Sync-Phase': String(sync.phase).slice(0, 32) } : {}),
      ...(Number.isFinite(Number(sync.pending)) ? { 'X-BossTodo-Sync-Pending': String(Math.max(0, Number(sync.pending))) } : {}),
      ...(sync.lastSyncedAt ? { 'X-BossTodo-Sync-Last-Reported': String(sync.lastSyncedAt).slice(0, 40) } : {})
    };
  }

  async refreshFeed() {
    if (this.platform !== 'win32' || this.arch !== 'x64') {
      this.setState({ status: 'unsupported', error: '自动更新暂支持 Windows x64。' });
      return false;
    }
    let configured;
    try { configured = await this.getCloudBaseUrl?.(); } catch {}
    if (!configured) {
      this.feedUrl = null;
      this.setState({ status: 'unconfigured', error: '登录已配置的云服务后可检查更新。' });
      return false;
    }
    const base = trustedUrl(String(configured), {
      allowLoopback: process.env.BOSSTODO_ALLOW_LOOPBACK_CLOUD === '1' || process.env.NODE_ENV === 'development'
    });
    if (base.protocol !== 'https:' && !(base.protocol === 'http:' && base.hostname === '127.0.0.1')) {
      throw new Error('更新服务仅允许 HTTPS');
    }
    const serviceBase = new URL(`${base.href.replace(/\/$/, '')}/`);
    const feed = new URL(FEED_PATH, serviceBase);
    if (this.feedUrl?.href !== feed.href) {
      this.pendingInfo = null;
      this.downloadedVersion = null;
      this.updater.setFeedURL({ provider: 'generic', url: feed.href });
      this.feedUrl = feed;
    }
    this.updater.requestHeaders = this.telemetryHeaders();
    this.updater.allowDowngrade = false;
    this.updater.autoInstallOnAppQuit = false;
    this.updater.autoDownload = true;
    return true;
  }

  attach() {
    this.updater.on('update-available', this.onAvailable);
    this.updater.on('download-progress', this.onProgress);
    this.updater.on('update-downloaded', this.onDownloaded);
    this.updater.on('error', this.onError);
  }

  async start() {
    if (this.platform !== 'win32' || this.arch !== 'x64') {
      await this.refreshFeed();
      return;
    }
    this.attach();
    await this.checkNow();
    this.timer = setInterval(() => { void this.checkNow(); }, CHECK_INTERVAL_MS);
    this.timer.unref?.();
  }

  async checkNow() {
    if (this.disposed) return this.getState();
    try {
      if (!await this.refreshFeed()) return this.getState();
      if (this.pendingInfo && this.downloadedVersion === this.pendingInfo.version
        && ['withdrawn', 'error', 'downloaded'].includes(this.state.status)) {
        await this.handleDownloaded({ version: this.pendingInfo.version });
        return this.getState();
      }
      const published = await this.readPublishedRelease();
      const relation = compareVersions(published.version, this.app.getVersion());
      if (relation !== null && relation <= 0) {
        this.setState({ status: 'current', availableVersion: null, progress: 0, error: '' });
        return this.getState();
      }
      this.setState({ status: 'checking', error: '', checkedAt: new Date().toISOString() });
      const result = await this.updater.checkForUpdates();
      if (!result?.updateInfo || result.updateInfo.version === this.app.getVersion()) {
        this.setState({ status: 'current', availableVersion: null, progress: 0, error: '' });
      }
    } catch (error) {
      this.setState({ status: 'error', error: this.errorMessage(error) });
    }
    return this.getState();
  }

  async readPublishedRelease() {
    if (!this.feedUrl || !this.fetch) throw Object.assign(new Error('更新地址未配置'), { code: 'UPDATE_FEED_UNAVAILABLE' });
    let response;
    try {
      response = await this.fetch(new URL('current', this.feedUrl), {
        method: 'GET', redirect: 'error', headers: this.telemetryHeaders(), signal: AbortSignal.timeout(12_000)
      });
    } catch (error) {
      if (error?.code === 'NETWORK_OFFLINE') throw error;
      throw Object.assign(new Error('更新服务不可达'), { code: 'UPDATE_FEED_UNAVAILABLE', cause: error });
    }
    if (!response.ok) throw Object.assign(new Error(`更新服务返回 ${response.status}`), { code: 'UPDATE_FEED_UNAVAILABLE' });
    let envelope;
    try { envelope = await response.json(); } catch (error) {
      throw Object.assign(new Error('更新服务响应不是有效 JSON'), { code: 'UPDATE_FEED_INVALID', cause: error });
    }
    const release = envelope?.code === 'OK' ? envelope.data : envelope;
    if (!release || !release.published || !release.version || !Array.isArray(release.files) || !release.files.length) {
      throw Object.assign(new Error('正式版本信息不完整'), { code: 'UPDATE_FEED_INVALID' });
    }
    return release;
  }

  handleAvailable(info) {
    const files = safeReleaseFiles(info, this.feedUrl);
    if (!this.feedUrl || !files.length || !info?.version) {
      this.updater.autoDownload = false;
      this.setState({ status: 'error', availableVersion: null, error: '更新来源校验未通过，已阻止下载。' });
      return;
    }
    this.pendingInfo = { version: String(info.version), files };
    this.setState({ status: 'available', availableVersion: String(info.version), progress: 0, error: '' });
  }

  async verifyCurrentRelease(info) {
    const feed = this.feedUrl;
    if (!feed || !info?.version || !info.files?.length) return false;
    const url = new URL('current', feed);
    const response = await this.fetch(url, { method: 'GET', redirect: 'error',
      headers: this.telemetryHeaders(), signal: AbortSignal.timeout(12_000) });
    if (!response.ok) return false;
    const envelope = await response.json();
    const current = envelope?.code === 'OK' ? envelope.data : envelope;
    if (!current || current.withdrawn === true || String(current.version) !== String(info.version)
      || !current.published || !Number.isFinite(Date.parse(current.publishedAt || current.published))
      || !Array.isArray(current.files) || !current.files.length) return false;
    return info.files.every((download) => current.files.some((entry) => {
      if (!entry || typeof entry !== 'object' || entry.name !== download.name
        || (entry.releaseId || current.releaseId) !== download.releaseId
        || !entry.sha512 || entry.sha512 !== download.sha512) return false;
      if (typeof entry === 'object' && entry?.size != null && download.size != null
        && Number(entry.size) !== Number(download.size)) return false;
      return true;
    }));
  }

  async handleDownloaded(info) {
    const pending = this.pendingInfo;
    if (!pending || String(info?.version) !== pending.version) return;
    this.downloadedVersion = pending.version;
    const candidate = { version: pending.version, files: pending.files };
    let active;
    try { active = await this.verifyCurrentRelease(candidate); } catch { active = false; }
    if (!active) {
      this.setState({ status: 'withdrawn', availableVersion: null, error: '此版本已撤回或无法核验，未安装。' });
      return;
    }
    this.setState({ status: 'downloaded', availableVersion: pending.version, progress: 100, error: '' });
    if (this.promptOpen || this.disposed) return;
    this.promptOpen = true;
    try {
      const choice = await this.dialog.showMessageBox({ type: 'info', title: 'BossTodo 更新已就绪',
        message: `版本 ${pending.version} 已下载。`, detail: '现在重启并安装，或稍后再安装。',
        buttons: ['重启并安装', '稍后'], defaultId: 0, cancelId: 1, noLink: true });
      if (choice.response !== 0) return;
      if (!await this.verifyCurrentRelease(candidate)) {
        this.setState({ status: 'withdrawn', availableVersion: null, error: '此版本已撤回或无法核验，未安装。' });
        return;
      }
      this.updater.quitAndInstall(false, true);
    } catch (error) {
      this.setState({ status: 'error', error: this.errorMessage(error) });
    } finally {
      this.promptOpen = false;
    }
  }

  dispose() {
    this.disposed = true;
    clearInterval(this.timer);
    this.updater.removeListener('update-available', this.onAvailable);
    this.updater.removeListener('download-progress', this.onProgress);
    this.updater.removeListener('update-downloaded', this.onDownloaded);
    this.updater.removeListener('error', this.onError);
  }
}

module.exports = { DesktopUpdateService, safeReleaseFiles, compareVersions, CHECK_INTERVAL_MS };
