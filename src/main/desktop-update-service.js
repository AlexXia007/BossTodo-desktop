const { trustedUrl } = require('./cloud/oidc-login');
const semver = require('semver');
const fs = require('node:fs/promises');
const path = require('node:path');

const CHECK_INTERVAL_MS = 4 * 60 * 60 * 1000;
const FEED_PATH = 'releases/windows-x64/';

function safeReleaseFiles(info, feedUrl) {
  if (!feedUrl || !Array.isArray(info?.files) || !info.files.length) return [];
  const prefix = feedUrl.pathname.replace(/releases\/windows-x64\/$/, 'releases/files/');
  const files = [];
  for (const file of info.files) {
    const raw = file?.url || file?.path;
    if (typeof raw !== 'string' || !raw) return [];
    let url;
    try { url = new URL(raw, feedUrl); } catch { return []; }
    if (!url.pathname.startsWith(prefix) || url.origin !== feedUrl.origin
      || url.protocol !== feedUrl.protocol || url.search || url.hash || url.username || url.password) return [];
    const parts = url.pathname.slice(prefix.length).split('/');
    if (parts.length !== 2) return [];
    let name, releaseId;
    try { [releaseId, name] = parts.map(decodeURIComponent); } catch { return []; }
    if (!/^[a-zA-Z0-9._-]{1,128}$/.test(releaseId) || ['.', '..'].includes(releaseId)
      || !/^[a-zA-Z0-9 .()+_-]{1,220}$/.test(name) || ['.', '..'].includes(name)) return [];
    files.push({ name, releaseId, url: url.href, sha512: file.sha512 || null,
      size: file.size == null ? null : Number(file.size) });
  }
  return files;
}

function compareVersions(left, right) {
  return semver.valid(left) && semver.valid(right) ? semver.compare(left, right) : null;
}

class DesktopUpdateService {
  constructor({ app, dialog, getCloudBaseUrl, getTelemetry = () => false, getSyncState = () => ({}),
    updater, fetchImpl = globalThis.fetch, platform = process.platform, arch = process.arch,
    onState = () => {} }) {
    updater ||= require('electron-updater').autoUpdater;
    Object.assign(this, { app, dialog, getCloudBaseUrl, getTelemetry, getSyncState, updater,
      fetch: fetchImpl, platform, arch, onState });
    this.state = { status: 'idle', currentVersion: app.getVersion(), availableVersion: null,
      progress: 0, error: '', checkedAt: null, downloadedAt: null, automatic: true };
    this.feedUrl = null;
    this.pendingInfo = null;
    this.downloadedVersion = null;
    this.downloadedInfo = null;
    this.disposed = false;
    this.attached = false;
    this.started = false;
    this.promptOpen = false;
    this.checkInFlight = null;
    this.downloadInFlight = null;
    this.generation = 0;
    this.onAvailable = info => this.handleAvailable(info);
    this.onProgress = progress => {
      if (!this.disposed && this.pendingInfo && !this.downloadedInfo) this.setState({ status: 'downloading',
        progress: Math.min(100, Math.max(0, Number(progress.percent) || 0)), error: '' });
    };
    this.onDownloaded = info => { void this.handleDownloaded(info); };
    this.onError = error => {
      if (this.disposed) return;
      this.generation++;
      this.pendingInfo = this.downloadedInfo = null;
      this.downloadedVersion = null;
      this.setState({ status: 'error', availableVersion: null, progress: 0, downloadedAt: null,
        error: this.errorMessage(error) });
    };
  }

  getState() { return { ...this.state }; }
  setState(patch) {
    if (this.disposed) return;
    this.state = { ...this.state, ...patch };
    this.onState(this.getState());
    this.updater.emit('bosstodo:update-state', this.getState());
  }
  errorMessage(error) {
    if (error?.code === 'NETWORK_OFFLINE' || !this.fetch) return '当前无法连接更新服务，联网后会自动重试。';
    if (error?.code === 'UPDATE_FEED_UNAVAILABLE') return '更新服务暂时不可用，请稍后重试。';
    if (error?.code === 'UPDATE_FEED_INVALID') return '更新服务返回的信息不完整，暂未安装更新。';
    if (error?.code === 'ERR_UPDATER_CHANNEL_FILE_NOT_FOUND') return '更新清单尚未发布完成，请稍后重试。';
    return /checksum|sha512|sha256|integrity|signature/i.test(String(error?.message || ''))
      ? '更新文件校验未通过，已阻止安装。' : '暂时无法检查更新，联网后会自动重试。';
  }
  telemetryHeaders() {
    if (!this.getTelemetry()) return {};
    let sync = {};
    try { sync = this.getSyncState?.() || {}; } catch {}
    return {
      'X-BossTodo-Client-Version': this.app.getVersion(), 'X-BossTodo-Client-Platform': this.platform,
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
      if (this.feedUrl) this.generation++;
      this.feedUrl = this.pendingInfo = this.downloadedInfo = null;
      this.downloadedVersion = null;
      this.setState({ status: 'unconfigured', availableVersion: null, progress: 0,
        downloadedAt: null, error: '配置云服务地址后可检查更新。' });
      return false;
    }
    const base = trustedUrl(String(configured), { allowLoopback:
      process.env.BOSSTODO_ALLOW_LOOPBACK_CLOUD === '1' || process.env.NODE_ENV === 'development' });
    if (base.protocol !== 'https:' && !(base.protocol === 'http:' && base.hostname === '127.0.0.1')) {
      throw new Error('更新服务仅允许 HTTPS');
    }
    const feed = new URL(FEED_PATH, `${base.href.replace(/\/$/, '')}/`);
    if (this.feedUrl?.href !== feed.href) {
      this.generation++;
      this.pendingInfo = this.downloadedInfo = null;
      this.downloadedVersion = null;
      await this.ensurePackagedUpdateConfig(feed);
      this.updater.setFeedURL({ provider: 'generic', url: feed.href });
      this.feedUrl = feed;
      this.setState({ status: 'idle', availableVersion: null, progress: 0, downloadedAt: null, error: '' });
    }
    this.updater.requestHeaders = this.telemetryHeaders();
    this.updater.allowDowngrade = false;
    this.updater.autoInstallOnAppQuit = false;
    this.updater.autoDownload = true;
    return true;
  }
  async ensurePackagedUpdateConfig(feed) {
    if (!this.app.isPackaged || typeof this.app.getPath !== 'function') return;
    const original = this.updater.app?.appUpdateConfigPath || path.join(process.resourcesPath, 'app-update.yml');
    try { await fs.access(original); return; } catch (error) { if (error.code !== 'ENOENT') throw error; }
    // Curated builds may configure the feed at runtime. electron-updater still
    // needs its cache name on disk. Preserve any packaged signing configuration.
    const directory = path.join(this.app.getPath('userData'), 'update-config');
    await fs.mkdir(directory, { recursive: true });
    const target = path.join(directory, 'app-update.yml');
    await fs.writeFile(target, `provider: generic\nurl: ${JSON.stringify(feed.href)}\nupdaterCacheDirName: bosstodo-updater\n`, 'utf8');
    this.updater.updateConfigPath = target;
  }
  attach() {
    if (this.attached || this.disposed) return;
    this.attached = true;
    this.updater.on('update-available', this.onAvailable);
    this.updater.on('download-progress', this.onProgress);
    this.updater.on('update-downloaded', this.onDownloaded);
    this.updater.on('error', this.onError);
  }
  async start() {
    if (this.started || this.disposed) return;
    this.started = true;
    this.attach();
    if (this.platform === 'win32' && this.arch === 'x64') {
      this.timer = setInterval(() => { void this.checkNow({ automatic: true }); }, CHECK_INTERVAL_MS);
      this.timer.unref?.();
    }
    await this.checkNow({ automatic: true });
  }
  async checkNow({ automatic = false } = {}) {
    if (this.disposed) return this.getState();
    if (this.checkInFlight) return this.checkInFlight;
    const work = this.performCheck(automatic);
    this.checkInFlight = work;
    try { return await work; }
    finally { if (this.checkInFlight === work) this.checkInFlight = null; }
  }
  async performCheck(automatic) {
    try {
      if (!await this.refreshFeed() || this.disposed) return this.getState();
      if (this.downloadInFlight || this.state.status === 'downloading') return this.getState();
      const generation = this.generation;
      if (this.downloadedInfo && this.state.status === 'downloaded') {
        const candidate = this.downloadedInfo;
        let valid = false;
        try { valid = await this.verifyCurrentRelease(candidate); } catch {}
        if (this.disposed || generation !== this.generation) return this.getState();
        if (!valid) this.invalidateDownload();
        else if (!automatic) await this.offerInstall(candidate, generation);
        return this.getState();
      }
      this.setState({ status: 'checking', availableVersion: null, progress: 0, error: '',
        checkedAt: new Date().toISOString() });
      const published = await this.readPublishedRelease();
      if (this.disposed || generation !== this.generation) return this.getState();
      if (published === null) {
        this.pendingInfo = this.downloadedInfo = null;
        this.downloadedVersion = null;
        this.setState({ status: 'no_release', availableVersion: null, progress: 0, downloadedAt: null, error: '' });
        return this.getState();
      }
      const relation = compareVersions(published.version, this.app.getVersion());
      if (relation === null) throw Object.assign(new Error('Invalid release version'), { code: 'UPDATE_FEED_INVALID' });
      if (relation <= 0) {
        this.pendingInfo = this.downloadedInfo = null;
        this.downloadedVersion = null;
        this.setState({ status: 'current', availableVersion: null, progress: 0, downloadedAt: null, error: '' });
        return this.getState();
      }
      const result = await this.updater.checkForUpdates();
      // electron-updater verifies the SHA-512 while downloading. Keep any
      // async download rejection handled even after checkForUpdates returns.
      result?.downloadPromise?.catch(error => {
        if (!this.disposed && generation === this.generation) this.onError(error);
      });
      if (this.disposed || generation !== this.generation) return this.getState();
      if (!result) this.setState({ status: 'development', availableVersion: null,
        error: '开发版仅检查更新信息；安装版会自动下载并提示安装。' });
      else {
        const resultRelation = compareVersions(result.updateInfo?.version, this.app.getVersion());
        if (resultRelation === null) throw Object.assign(new Error('Invalid updater release'), { code: 'UPDATE_FEED_INVALID' });
        if (resultRelation <= 0) this.setState({ status: 'current', availableVersion: null,
          progress: 0, downloadedAt: null, error: '' });
      }
    } catch (error) { this.onError(error); }
    return this.getState();
  }
  async readPublishedRelease() {
    if (!this.feedUrl || !this.fetch) throw Object.assign(new Error('Missing update feed'), { code: 'UPDATE_FEED_UNAVAILABLE' });
    let response;
    try {
      response = await this.fetch(new URL('current', this.feedUrl), { method: 'GET', redirect: 'error',
        headers: this.telemetryHeaders(), signal: AbortSignal.timeout(12_000) });
    } catch (error) {
      if (error?.code === 'NETWORK_OFFLINE') throw error;
      throw Object.assign(new Error('Update service unavailable'), { code: 'UPDATE_FEED_UNAVAILABLE' });
    }
    if (!response.ok) throw Object.assign(new Error('Update service unavailable'), { code: 'UPDATE_FEED_UNAVAILABLE' });
    let envelope;
    try { envelope = await response.json(); } catch { throw Object.assign(new Error('Invalid JSON'), { code: 'UPDATE_FEED_INVALID' }); }
    // The cloud returns an explicit null for an empty or withdrawn channel.
    if (envelope?.code === 'OK' && envelope.data === null) return null;
    const release = envelope?.code === 'OK' ? envelope.data : envelope;
    if (!release?.published || release.withdrawn || !semver.valid(release.version)
      || !Array.isArray(release.files) || !release.files.length) {
      throw Object.assign(new Error('Invalid published release'), { code: 'UPDATE_FEED_INVALID' });
    }
    return release;
  }
  handleAvailable(info) {
    if (this.disposed) return;
    const files = safeReleaseFiles(info, this.feedUrl);
    if (!files.length || compareVersions(info?.version, this.app.getVersion()) !== 1
      || files.some(file => !file.sha512 || !Number.isFinite(file.size) || file.size <= 0)) {
      this.updater.autoDownload = false;
      this.pendingInfo = this.downloadedInfo = null;
      this.setState({ status: 'error', availableVersion: null, progress: 0,
        error: '更新来源校验未通过，已阻止下载。' });
      return;
    }
    this.pendingInfo = { version: String(info.version), files, feed: this.feedUrl.href };
    this.setState({ status: 'available', availableVersion: info.version, progress: 0, downloadedAt: null, error: '' });
  }
  async verifyCurrentRelease(info) {
    if (!info?.version || !info.files?.length || !this.feedUrl || (info.feed && info.feed !== this.feedUrl.href)) return false;
    const release = await this.readPublishedRelease();
    if (!release || release.version !== info.version || !Number.isFinite(Date.parse(release.publishedAt || release.published))) return false;
    return info.files.every(file => release.files.some(entry => entry?.name === file.name
      && (entry.releaseId || release.releaseId) === file.releaseId && entry.sha512 === file.sha512
      && Number(entry.size) === file.size));
  }
  async handleDownloaded(info) {
    if (this.disposed || this.downloadInFlight) return this.downloadInFlight;
    const pending = this.pendingInfo;
    if (!pending || info?.version !== pending.version || this.downloadedInfo === pending) return;
    const actualFiles = safeReleaseFiles(info, this.feedUrl);
    if (actualFiles.length !== pending.files.length || !pending.files.every(file => actualFiles.some(actual =>
      actual.name === file.name && actual.releaseId === file.releaseId
      && actual.sha512 === file.sha512 && actual.size === file.size))) return;
    const work = this.verifyDownloadedAndPrompt(pending, this.generation);
    this.downloadInFlight = work;
    try { return await work; }
    finally { if (this.downloadInFlight === work) this.downloadInFlight = null; }
  }
  async verifyDownloadedAndPrompt(candidate, generation) {
    let valid = false;
    try { valid = await this.verifyCurrentRelease(candidate); } catch {}
    if (this.disposed || generation !== this.generation || this.pendingInfo !== candidate) return;
    if (!valid) { this.invalidateDownload(); return; }
    this.downloadedInfo = candidate;
    this.downloadedVersion = candidate.version;
    this.setState({ status: 'downloaded', availableVersion: candidate.version, progress: 100,
      downloadedAt: new Date().toISOString(), error: '' });
    await this.offerInstall(candidate, generation);
  }
  invalidateDownload() {
    this.pendingInfo = this.downloadedInfo = null;
    this.downloadedVersion = null;
    this.setState({ status: 'withdrawn', availableVersion: null, progress: 0, downloadedAt: null,
      error: '此版本已撤回或无法核验，未安装。' });
  }
  async offerInstall(candidate, generation = this.generation) {
    if (this.promptOpen || this.disposed || generation !== this.generation) return;
    this.promptOpen = true;
    try {
      const choice = await this.dialog.showMessageBox({ type: 'info', title: 'BossTodo 更新已就绪',
        message: `版本 ${candidate.version} 已下载并校验。`,
        detail: '现在重启并安装，或选择稍后继续使用。你的资料会保留。',
        buttons: ['重启并安装', '稍后'], defaultId: 1, cancelId: 1, noLink: true });
      if (choice.response !== 0 || this.disposed || generation !== this.generation) return;
      let valid = false;
      try { valid = await this.verifyCurrentRelease(candidate); } catch {}
      if (this.disposed || generation !== this.generation) return;
      if (!valid) { this.invalidateDownload(); return; }
      this.setState({ status: 'installing', error: '' });
      this.updater.quitAndInstall(false, true);
    } catch (error) { this.onError(error); }
    finally { this.promptOpen = false; }
  }
  dispose() {
    this.disposed = true;
    this.generation++;
    clearInterval(this.timer);
    this.updater.removeListener('update-available', this.onAvailable);
    this.updater.removeListener('download-progress', this.onProgress);
    this.updater.removeListener('update-downloaded', this.onDownloaded);
    this.updater.removeListener('error', this.onError);
  }
}

module.exports = { DesktopUpdateService, safeReleaseFiles, compareVersions, CHECK_INTERVAL_MS };
