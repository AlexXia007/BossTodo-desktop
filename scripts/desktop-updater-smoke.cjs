const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const { DesktopUpdateService, safeReleaseFiles, compareVersions, CHECK_INTERVAL_MS } = require('../src/main/desktop-update-service');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const build = require('../package.json').build;

assert.equal(build.nsis.deleteAppDataOnUninstall, false);
assert.equal(compareVersions('2.0.5', '2.0.4'), 1);
assert.equal(compareVersions('2.0.2', '2.0.3'), -1);
assert.equal(compareVersions('3.0.0-dev.1', '3.0.0-dev.2'), -1);
assert.equal(compareVersions('3.0.0', '3.0.0-dev.2'), 1);
assert.equal(compareVersions('3.0.0-dev.2', '3.0.0-rc.1'), -1);
assert.equal(compareVersions('3.0.0-rc.1', '3.0.0'), -1);
assert.equal(compareVersions('2.0', '3.0.0'), null);
if (build.publish) {
  assert(build.publish.some(provider => provider.provider === 'generic'
    && provider.url === 'https://ai.zhongcaowa.cn/bosstodo/releases/windows-x64/'
    && provider.updaterCacheDirName === 'bosstodo-updater'),
  'Production packages must generate app-update.yml for electron-updater download caching');
}

const base = 'https://updates.example.test';
const releaseId = '6f2c4fb4-64b1-47a4-8b7c-722ff27ad6f0';
const installerName = 'BossTodo Setup 2.0.3.exe';
const releaseFiles = [
  { url: `${base}/releases/files/${releaseId}/${encodeURIComponent(installerName)}`, size: 420, sha512: 'installer-hash' },
  { url: `${base}/releases/files/${releaseId}/${encodeURIComponent(`${installerName}.blockmap`)}`, size: 36, sha512: 'blockmap-hash' }
];
const releaseInfo = { version: '2.0.3', files: releaseFiles };
const currentRelease = {
  version: '2.0.3', published: '2026-11-09T00:00:00.000Z',
  files: releaseFiles.map(file => ({
    name: decodeURIComponent(new URL(file.url).pathname.split('/').pop()),
    releaseId, size: file.size, sha512: file.sha512
  }))
};

function createService({ current = currentRelease, fetchImpl, response = { response: 1 }, telemetry = false, cloudBase = base } = {}) {
  const updater = new EventEmitter();
  updater.setFeedURL = (value) => { updater.feed = value; };
  let checkCount = 0;
  updater.checkForUpdates = async () => { checkCount += 1; return { updateInfo: { version: '2.0.2' } }; };
  updater.quitAndInstall = (...args) => { updater.installCall = args; };
  const prompts = [];
  const service = new DesktopUpdateService({
    app: { getVersion: () => '2.0.2' },
    dialog: { showMessageBox: async options => { prompts.push(options); return response; } },
    getCloudBaseUrl: () => cloudBase,
    getTelemetry: () => telemetry,
    getSyncState: () => ({ phase: 'synced', pending: 0, lastSyncedAt: '2026-11-09T00:00:00Z' }),
    updater, platform: 'win32', arch: 'x64',
    fetchImpl: fetchImpl || (async () => ({ ok: true, json: async () => current }))
  });
  return { service, updater, prompts, getCheckCount: () => checkCount };
}

async function main() {
  assert.equal(CHECK_INTERVAL_MS, 24 * 60 * 60 * 1000);
  assert.equal(safeReleaseFiles(releaseInfo, new URL(`${base}/releases/windows-x64/`)).length, 2);
  assert.equal(safeReleaseFiles({ version: '2.0.3', files: [{ url: 'https://other.example/installer.exe' }] },
    new URL(`${base}/releases/windows-x64/`)).length, 0, 'foreign release file URLs are rejected');

  const offline = createService({ fetchImpl: async () => { throw Object.assign(new Error('offline'), { code: 'NETWORK_OFFLINE' }); } });
  offline.updater.checkForUpdates = async () => { throw Object.assign(new Error('offline'), { code: 'NETWORK_OFFLINE' }); };
  const offlineState = await offline.service.checkNow();
  assert.equal(offlineState.status, 'error');
  assert.equal(offline.updater.allowDowngrade, false);
  assert.equal(offline.updater.autoInstallOnAppQuit, false);
  assert.equal(offline.updater.autoDownload, true);
  assert.match(offlineState.error, /联网/);
  offline.service.dispose();

  const emptyChannel = { code: 'OK', message: '完成', data: null };
  const empty = createService({ current: emptyChannel });
  await empty.service.start();
  assert.equal(empty.service.timer._idleTimeout, CHECK_INTERVAL_MS, 'Running clients recheck every 24 hours');
  const dailyTimer = empty.service.timer;
  await empty.service.start();
  assert.equal(empty.service.timer, dailyTimer, 'Repeated starts do not create duplicate timers');
  assert.equal(empty.service.getState().status, 'no_release');
  const checked = await empty.service.checkNow();
  assert.equal(checked.status, 'no_release');
  assert.equal(checked.error, '');
  assert.equal(checked.availableVersion, null);
  assert.equal(empty.getCheckCount(), 0, 'An empty channel has no manifest to download');
  empty.service.dispose();

  for (const current of [null, {}, { code: 'OK' }, { code: 'ERROR', data: null },
    { code: 'OK', data: { ...currentRelease, files: [] } }]) {
    const invalid = createService({ current });
    assert.equal((await invalid.service.checkNow()).status, 'error');
    assert.equal(invalid.getCheckCount(), 0);
    invalid.service.dispose();
  }

  const removed = createService({ current: emptyChannel });
  await removed.service.refreshFeed();
  removed.service.handleAvailable(releaseInfo);
  await removed.service.handleDownloaded(releaseInfo);
  assert.equal(removed.service.getState().status, 'withdrawn');
  assert.equal(removed.prompts.length, 0);
  assert.equal(removed.updater.installCall, undefined);
  removed.service.dispose();

  const alreadyCurrent = createService({ current: { ...currentRelease, version: '2.0.1' } });
  const alreadyCurrentState = await alreadyCurrent.service.checkNow();
  assert.equal(alreadyCurrentState.status, 'current');
  assert.equal(alreadyCurrent.getCheckCount(), 0, 'older published versions are treated as current without invoking the updater');
  alreadyCurrent.service.dispose();

  const corrupt = createService();
  await corrupt.service.refreshFeed();
  corrupt.service.attach();
  corrupt.service.handleAvailable(releaseInfo);
  corrupt.updater.emit('error', new Error('SHA512 checksum mismatch'));
  assert.equal(corrupt.service.getState().status, 'error');
  assert.match(corrupt.service.getState().error, /校验未通过/);
  assert.equal(corrupt.service.pendingInfo, null);
  assert.equal(corrupt.updater.installCall, undefined);
  corrupt.service.dispose();

  const withdrawn = createService({ current: { ...currentRelease, version: '2.0.4' } });
  await withdrawn.service.refreshFeed();
  withdrawn.service.attach();
  withdrawn.service.handleAvailable(releaseInfo);
  await withdrawn.service.handleDownloaded(releaseInfo);
  assert.equal(withdrawn.service.getState().status, 'withdrawn');
  assert.equal(withdrawn.prompts.length, 0);
  assert.equal(withdrawn.updater.installCall, undefined);
  withdrawn.service.dispose();

  const recheckSequence = [currentRelease, { ...currentRelease, withdrawn: true }];
  let recheckCount = 0;
  const recheck = createService({ response: { response: 0 }, fetchImpl: async () => ({
    ok: true, json: async () => recheckSequence[recheckCount++]
  }) });
  await recheck.service.refreshFeed();
  recheck.service.attach();
  recheck.service.handleAvailable(releaseInfo);
  await recheck.service.handleDownloaded(releaseInfo);
  assert.equal(recheck.service.getState().status, 'downloaded');
  assert.equal(recheckCount, 1);
  await recheck.service.installDownloaded();
  assert.equal(recheck.service.getState().status, 'withdrawn');
  assert.equal(recheck.prompts.length, 0);
  assert.equal(recheckCount, 2, 'release is checked again immediately before install');
  assert.equal(recheck.updater.installCall, undefined);
  recheck.service.dispose();

  const valid = createService({ telemetry: true, response: { response: 0 } });
  await valid.service.refreshFeed();
  valid.service.attach();
  valid.service.handleAvailable(releaseInfo);
  await valid.service.handleDownloaded(releaseInfo);
  assert.equal(valid.updater.installCall, undefined, 'Downloading does not install');
  assert.equal(valid.prompts.length, 0, 'Downloading stays silent');
  await valid.service.installDownloaded();
  assert.deepEqual(valid.updater.installCall, [false, true]);
  assert.equal(valid.prompts.length, 0);
  assert.equal(valid.updater.requestHeaders['X-BossTodo-Client-Platform'], 'win32');
  assert.equal(valid.updater.requestHeaders['X-BossTodo-Sync-Phase'], 'synced');
  valid.service.dispose();

  const later = createService({ response: { response: 1 } });
  await later.service.refreshFeed();
  later.service.attach();
  later.service.handleAvailable(releaseInfo);
  await later.service.handleDownloaded(releaseInfo);
  assert.equal(later.service.getState().status, 'downloaded');
  assert.equal(later.prompts.length, 0);
  await later.service.handleDownloaded(releaseInfo);
  assert.equal(later.prompts.length, 0, 'Duplicate download events stay silent.');
  await later.service.checkNow({ automatic: true });
  await later.service.checkNow();
  assert.equal(later.prompts.length, 0, 'Manual and automatic checks never prompt to install');
  assert.equal(later.updater.installCall, undefined);
  later.service.dispose();

  let latestPublished = currentRelease;
  const newer = createService({ fetchImpl: async () => ({ ok: true, json: async () => latestPublished }) });
  await newer.service.refreshFeed();
  newer.service.handleAvailable(releaseInfo);
  await newer.service.handleDownloaded(releaseInfo);
  latestPublished = { ...currentRelease, version: '2.0.4' };
  const newerInfo = { ...releaseInfo, version: '2.0.4' };
  newer.updater.checkForUpdates = async () => {
    newer.service.handleAvailable(newerInfo);
    return { updateInfo: newerInfo };
  };
  await newer.service.checkNow({ automatic: true });
  assert.equal(newer.service.getState().availableVersion, '2.0.4', 'Daily checks replace an older downloaded candidate immediately');
  assert.equal(newer.updater.installCall, undefined);
  newer.service.dispose();

  let unblock;
  let requests = 0;
  const waiting = new Promise(resolve => { unblock = resolve; });
  const concurrent = createService({ fetchImpl: async () => {
    requests++;
    await waiting;
    return { ok: true, json: async () => ({ ...currentRelease, version: '2.0.2' }) };
  } });
  const first = concurrent.service.checkNow();
  const second = concurrent.service.checkNow();
  unblock();
  await Promise.all([first, second]);
  assert.equal(requests, 1, 'Concurrent checks use a single request');
  concurrent.service.dispose();

  const configuration = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-updater-config-'));
  const packaged = createService();
  try {
    packaged.service.app = { isPackaged: true, getVersion: () => '2.0.2', getPath: () => configuration };
    packaged.updater.app = { appUpdateConfigPath: path.join(configuration, 'packaged-update.yml') };
    await packaged.service.refreshFeed();
    const generated = await fs.readFile(packaged.updater.updateConfigPath, 'utf8');
    assert.match(generated, /updaterCacheDirName: bosstodo-updater/);
    assert(generated.includes(`${base}/releases/windows-x64/`));
    const preserved = 'publisherName: Example Publisher\nupdaterCacheDirName: official-cache\n';
    await fs.writeFile(packaged.updater.app.appUpdateConfigPath, preserved);
    packaged.updater.updateConfigPath = packaged.updater.app.appUpdateConfigPath;
    await packaged.service.refreshFeed();
    assert.equal(await fs.readFile(packaged.updater.app.appUpdateConfigPath, 'utf8'), preserved,
      'Existing packaged signing configuration remains intact');
  } finally {
    packaged.service.dispose();
    await fs.rm(configuration, { recursive: true, force: true });
  }

  const noTelemetry = createService();
  await noTelemetry.service.refreshFeed();
  assert.deepEqual(noTelemetry.updater.requestHeaders, {});
  noTelemetry.service.dispose();

  const subpath = `${base}/bosstodo`;
  const prefixedInfo = { version: '2.0.3', files: releaseFiles.map(file => ({ ...file,
    url: file.url.replace(base, subpath) })) };
  const cloudContract = { code: 'OK', data: { ...currentRelease, published: true,
    publishedAt: currentRelease.published, releaseId,
    files: currentRelease.files.map(({ releaseId, ...file }) => file) } };
  let verificationUrl;
  const prefixed = createService({ cloudBase: subpath, response: { response: 0 }, fetchImpl: async url => {
    verificationUrl = String(url);
    return { ok: true, json: async () => cloudContract };
  } });
  await prefixed.service.refreshFeed();
  assert.equal(prefixed.updater.feed.url, `${subpath}/releases/windows-x64/`);
  assert.equal(safeReleaseFiles(prefixedInfo, prefixed.service.feedUrl).length, 2);
  assert.equal(safeReleaseFiles(releaseInfo, prefixed.service.feedUrl).length, 0);
  prefixed.service.handleAvailable(prefixedInfo);
  await prefixed.service.handleDownloaded(prefixedInfo);
  await prefixed.service.installDownloaded();
  assert.equal(verificationUrl, `${subpath}/releases/windows-x64/current`);
  assert.deepEqual(prefixed.updater.installCall, [false, true]);
  prefixed.service.dispose();

  const failedDownload = createService();
  await failedDownload.service.refreshFeed();
  failedDownload.service.handleAvailable(releaseInfo);
  failedDownload.service.setState({ status: 'error' });
  await failedDownload.service.checkNow();
  assert.equal(failedDownload.prompts.length, 0, 'failed download must not be treated as downloaded');
  failedDownload.service.dispose();

  const premature = createService();
  await premature.service.installDownloaded();
  await premature.service.refreshFeed();
  premature.service.handleAvailable(releaseInfo);
  await premature.service.installDownloaded();
  assert.equal(premature.updater.installCall, undefined, 'Installation requires a verified download');
  premature.service.dispose();

  const repeated = createService();
  await repeated.service.refreshFeed();
  repeated.service.handleAvailable(releaseInfo);
  await repeated.service.handleDownloaded(releaseInfo);
  let installs = 0;
  repeated.updater.quitAndInstall = () => installs++;
  await Promise.all([repeated.service.installDownloaded(), repeated.service.installDownloaded()]);
  await repeated.service.installDownloaded();
  assert.equal(installs, 1, 'Repeated clicks dispatch installation once');
  repeated.service.dispose();

  const disposed = createService();
  await disposed.service.refreshFeed();
  disposed.service.handleAvailable(releaseInfo);
  await disposed.service.handleDownloaded(releaseInfo);
  disposed.service.dispose();
  await disposed.service.installDownloaded();
  assert.equal(disposed.updater.installCall, undefined, 'Disposed services do not install');

  console.log('PASS updater smoke: daily checks, quiet download, explicit installation, revalidation, duplicate clicks, trusted URLs, offline, corruption, withdrawal and packaged cache configuration');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
