'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { createReadStream } = require('node:fs');
const { Readable } = require('node:stream');
const { gzipSync } = require('node:zlib');
const semver = require('semver');
const { Pool } = require('pg');
const { AdminStore } = require('../src/admin/store');
const { AdminReleases, inspectWindowsNsisInstaller } = require('../src/admin/releases');
const { stopTestPostgres } = require('./lib/stop-test-postgres');

async function freePort() {
  const server = net.createServer();
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

const execute = promisify(execFile);

async function findTools() {
  const candidates = process.env.BOSSTODO_RELEASE_7ZIP ? [process.env.BOSSTODO_RELEASE_7ZIP] : [
    '7zz', '7z',
    path.join(process.env.ProgramFiles || 'C:/Program Files', '7-Zip/7z.exe'),
    path.join(process.env.ProgramFiles || 'C:/Program Files', 'NVIDIA Corporation/NVIDIA App/7z.exe')
  ];
  let sevenZip;
  for (const candidate of candidates) {
    try {
      const { stdout } = await execute(candidate, ['i'], { windowsHide: true, timeout: 10_000, encoding: 'utf8' });
      if (/\bNsis\s+nsis\b/.test(stdout)) { sevenZip = candidate; break; }
    } catch { /* Try the next full 7-Zip installation. */ }
  }
  if (!sevenZip) throw new Error('Tests require full 7zip with NSIS support; set BOSSTODO_RELEASE_7ZIP');
  const compilers = process.env.BOSSTODO_RELEASE_MAKENSIS ? [process.env.BOSSTODO_RELEASE_MAKENSIS] : [
    'makensis', path.join(process.env.LOCALAPPDATA || '', 'electron-builder/Cache/nsis/nsis-3.0.4.1/Bin/makensis.exe')
  ];
  for (const compiler of compilers) {
    try {
      await execute(compiler, [process.platform === 'win32' ? '/VERSION' : '-VERSION'], { windowsHide: true, timeout: 10_000 });
      return { sevenZip, compiler };
    } catch { /* Try the next NSIS compiler. */ }
  }
  throw new Error('Tests build real NSIS fixtures and require makensis; set BOSSTODO_RELEASE_MAKENSIS');
}

function peFixture({ machine = 0x8664, byte = 0x41 } = {}) {
  const buffer = Buffer.alloc(4096, byte);
  buffer.fill(0, 0, 512);
  buffer.write('MZ', 0, 'ascii');
  buffer.writeUInt32LE(128, 0x3c);
  buffer.write('PE\0\0', 128, 'binary');
  buffer.writeUInt16LE(machine, 132);
  buffer.writeUInt16LE(1, 134);
  const optionalSize = machine === 0x14c ? 224 : 240;
  buffer.writeUInt16LE(optionalSize, 148);
  buffer.writeUInt16LE(0x22, 150);
  buffer.writeUInt16LE(machine === 0x14c ? 0x10b : 0x20b, 152);
  const section = 152 + optionalSize;
  buffer.write('.text', section, 'ascii');
  buffer.writeUInt32LE(3584, section + 8);
  buffer.writeUInt32LE(0x1000, section + 12);
  buffer.writeUInt32LE(3584, section + 16);
  buffer.writeUInt32LE(512, section + 20);
  buffer.writeUInt32LE(0x60000020, section + 36);
  return buffer;
}

function asarFixture(version, name = 'boss-todo') {
  const metadata = Buffer.from(JSON.stringify({ name, version, main: 'index.js' }), 'utf8');
  const json = Buffer.from(JSON.stringify({ files: { 'package.json': { size: metadata.length, offset: '0' } } }), 'utf8');
  const headerSize = Math.ceil((8 + json.length) / 4) * 4;
  const header = Buffer.alloc(8 + headerSize);
  header.writeUInt32LE(4, 0);
  header.writeUInt32LE(headerSize, 4);
  header.writeUInt32LE(headerSize - 4, 8);
  header.writeUInt32LE(json.length, 12);
  json.copy(header, 16);
  return Buffer.concat([header, metadata]);
}

async function buildInstallerFixture(directory, tools, { version, machine = 0x8664, payloadName = 'app-64.7z',
  packageVersion = version, packageName = 'boss-todo', executableName = 'BossTodo.exe', extraExecutableName,
  missingAsar = false, invalidAsar = false, invalidPe = false } = {}) {
  const scratch = await fs.mkdtemp(path.join(directory, 'fixture-'));
  const files = path.join(scratch, 'application');
  await fs.mkdir(path.join(files, 'resources'), { recursive: true });
  const executable = peFixture({ machine });
  if (invalidPe) executable.writeUInt32LE(0x7fffffff, 152 + (machine === 0x14c ? 224 : 240) + 20);
  await fs.writeFile(path.join(files, executableName), executable);
  const members = [executableName];
  if (extraExecutableName) {
    await fs.writeFile(path.join(files, extraExecutableName), executable);
    members.push(extraExecutableName);
  }
  if (!missingAsar) {
    await fs.writeFile(path.join(files, 'resources/app.asar'), invalidAsar ? Buffer.from('not an ASAR') : asarFixture(packageVersion, packageName));
    members.push('resources/app.asar');
  }
  const payloadPath = path.join(scratch, payloadName);
  await execute(tools.sevenZip, ['a', '-t7z', '-mx=0', '-bd', '-y', '--', payloadPath, ...members],
    { cwd: files, windowsHide: true, timeout: 20_000 });
  const installerPath = path.join(scratch, 'setup.exe');
  const scriptPath = path.join(scratch, 'fixture.nsi');
  // The compiler creates a real x86 NSIS shell with an embedded 7z payload.
  const nsisString = (value) => value.replace(/\$/g, () => '$$').replace(/"/g, () => '$\\"');
  const source = [
    'Unicode true', 'Name "BossTodo"', `OutFile "${nsisString(installerPath)}"`,
    'RequestExecutionLevel user', 'SetCompressor zlib', 'SetCompress off', 'Section', 'InitPluginsDir',
    `File "/oname=$PLUGINSDIR\\${payloadName}" "${nsisString(payloadPath)}"`, 'SectionEnd', ''
  ].join('\n');
  await fs.writeFile(scriptPath, `\ufeff${source}`, 'utf8');
  await execute(tools.compiler, [process.platform === 'win32' ? '/V2' : '-V2', scriptPath],
    { cwd: scratch, windowsHide: true, timeout: 20_000 });
  return { buffer: await fs.readFile(installerPath), installerPath, payloadPath, files };
}

function blockmapFixture(size, { byte = 0x37, version = '2' } = {}) {
  const checksum = Buffer.alloc(18, byte).toString('base64');
  return gzipSync(Buffer.from(JSON.stringify({
    version,
    files: [{ name: 'file', offset: 0, sizes: [size], checksums: [checksum] }]
  })));
}

function chunked(buffer) {
  return Readable.from([buffer.subarray(0, 19), buffer.subarray(19, 2048), buffer.subarray(2048)]);
}

async function uploadPair(service, actor, id, version, fixture) {
  const installer = (await fixture(version)).buffer;
  const exeName = `BossTodo Setup ${version}.exe`;
  await service.upload(actor, id, exeName, chunked(installer));
  await service.upload(actor, id, `${exeName}.blockmap`, chunked(blockmapFixture(installer.length)));
}

async function main() {
  const EmbeddedPostgres = process.env.BOSSTODO_RELEASE_SYSTEM_POSTGRES === '1'
    ? require('./lib/system-test-postgres.cjs')
    : (await import('embedded-postgres')).default;
  const tools = await findTools();
  const previousSevenZip = process.env.BOSSTODO_RELEASE_7ZIP;
  process.env.BOSSTODO_RELEASE_7ZIP = tools.sevenZip;
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-release-test-'));
  const fixture = (version, options = {}) => buildInstallerFixture(directory, tools, { version, ...options });
  const dataDirectory = path.join(directory, 'release-files');
  const dbPassword = crypto.randomBytes(32).toString('hex');
  const port = await freePort();
  const postgres = new EmbeddedPostgres({
    databaseDir: path.join(directory, 'postgres'),
    user: 'bosstodo_release_test',
    password: dbPassword,
    port,
    persistent: true,
    authMethod: 'scram-sha-256',
    initdbFlags: ['--encoding=UTF8', '--locale=C'],
    postgresFlags: ['-h', '127.0.0.1'],
    onLog: () => {},
    onError: () => {}
  });
  let pool;
  let started = false;
  const checks = [];
  const pass = (label) => { checks.push(label); console.log(`PASS ${label}`); };

  try {
    await postgres.initialise();
    await postgres.start();
    started = true;
    pool = new Pool({ host: '127.0.0.1', port, database: 'postgres', user: 'bosstodo_release_test', password: dbPassword });
    await pool.query(`CREATE SCHEMA admin;
      CREATE TABLE admin.audit (
        id uuid PRIMARY KEY, actor text NOT NULL, action text NOT NULL, target text NOT NULL,
        outcome text NOT NULL, details jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now()
      );
      CREATE TABLE admin.releases (
        id uuid PRIMARY KEY, version text NOT NULL UNIQUE, notes text NOT NULL DEFAULT '',
        status text NOT NULL CHECK(status IN ('draft','published','withdrawn')),
        platform text NOT NULL DEFAULT 'windows-x64', created_at timestamptz NOT NULL DEFAULT now(),
        published_at timestamptz, withdrawn_at timestamptz, created_by text NOT NULL
      );
      CREATE TABLE admin.release_files (
        release_id uuid NOT NULL REFERENCES admin.releases(id) ON DELETE CASCADE,
        name text NOT NULL, storage_name text NOT NULL, size bigint NOT NULL CHECK(size > 0),
        sha512 text NOT NULL, sha256 text NOT NULL, kind text NOT NULL CHECK(kind IN ('installer','blockmap')),
        PRIMARY KEY(release_id,name), UNIQUE(release_id,kind)
      );
      CREATE TABLE admin.release_channels (
        channel text PRIMARY KEY, release_id uuid NOT NULL REFERENCES admin.releases(id), updated_at timestamptz NOT NULL DEFAULT now()
      );`);

    const store = new AdminStore(pool);
    const actor = { id: 'release-manager-test' };
    const service = new AdminReleases({ store, directory: dataDirectory, publicOrigin: 'https://updates.example.test' });
    const create = (version, notes = '') => service.create(actor, { version, notes });

    const branded = await create('0.9.0', 'BossTodo branding compatibility');
    const brandedFixture = await fixture('0.9.0', { packageName: 'boss-todo', executableName: 'BossTodo.exe' });
    const brandedName = 'BossTodo Setup 0.9.0.exe';
    await service.upload(actor, branded.id, brandedName, chunked(brandedFixture.buffer));
    await service.upload(actor, branded.id, `${brandedName}.blockmap`, chunked(blockmapFixture(brandedFixture.buffer.length)));
    await service.publish(actor, branded.id);
    assert((await service.manifest()).includes(encodeURIComponent(brandedName)));
    await service.withdraw(actor, branded.id, { reason: 'fixture complete' });
    pass('BossTodo 安装包通过真实 NSIS、ASAR、blockmap 与更新清单校验');

    const first = await create('1.0.0', 'First release\nChinese notes');
    await assert.rejects(service.publish(actor, first.id), { code: 'RELEASE_ARTIFACTS_INCOMPLETE' });
    await assert.rejects(service.upload(actor, first.id, 'Other Setup 1.0.0.exe', chunked(peFixture())),
      { code: 'RELEASE_FILE_VERSION_MISMATCH' });
    const rejectInstaller = (buffer, code) => assert.rejects(
      service.upload(actor, first.id, 'BossTodo Setup 1.0.0.exe', chunked(buffer)), { code });
    await rejectInstaller(peFixture(), 'INVALID_NSIS_INSTALLER');
    await rejectInstaller(peFixture({ machine: 0x14c }), 'INVALID_NSIS_INSTALLER');
    pass('普通 x64/x86 PE 不能冒充 NSIS 安装器');

    for (const machine of [0x14c, 0xaa64]) {
      const wrong = await fixture(first.version, { machine });
      await rejectInstaller(wrong.buffer, 'INVALID_WINDOWS_ARCHITECTURE');
    }
    const wrongLabel = await fixture(first.version, { payloadName: 'app-32.7z' });
    await rejectInstaller(wrongLabel.buffer, 'INVALID_WINDOWS_ARCHITECTURE');
    pass('真实 NSIS 外壳内的 x86/ARM64 主程序及错误架构归档均被拒绝');

    const wrongVersion = await fixture(first.version, { packageVersion: '9.9.9' });
    await rejectInstaller(wrongVersion.buffer, 'RELEASE_FILE_VERSION_MISMATCH');
    const wrongProduct = await fixture(first.version, { packageName: 'unrelated-app' });
    await rejectInstaller(wrongProduct.buffer, 'RELEASE_FILE_VERSION_MISMATCH');
    const missingAsar = await fixture(first.version, { missingAsar: true });
    await rejectInstaller(missingAsar.buffer, 'INVALID_NSIS_INSTALLER');
    const invalidAsar = await fixture(first.version, { invalidAsar: true });
    await rejectInstaller(invalidAsar.buffer, 'INVALID_NSIS_INSTALLER');
    const invalidPe = await fixture(first.version, { invalidPe: true });
    await rejectInstaller(invalidPe.buffer, 'INVALID_WINDOWS_INSTALLER');
    pass('ASAR 产品名、内部版本和结构均需真实匹配');

    const valid = await fixture(first.version);
    const firstInstaller = valid.buffer;
    const inspected = await inspectWindowsNsisInstaller(valid.installerPath, { version: first.version });
    assert.equal(inspected.shellMachine, 0x14c);
    assert.equal(inspected.payloadMachine, 0x8664);
    await rejectInstaller(firstInstaller.subarray(0, firstInstaller.length - 64), 'INVALID_NSIS_INSTALLER');
    // Raw 7z with an x64 executable must not pass even if renamed to .exe.
    await rejectInstaller(await fs.readFile(valid.payloadPath), 'INVALID_WINDOWS_INSTALLER');
    const fakeSfx = Buffer.concat([peFixture(), await fs.readFile(valid.payloadPath)]);
    await rejectInstaller(fakeSfx, 'INVALID_NSIS_INSTALLER');
    pass('x86 NSIS + x64 payload 通过，截断包和普通 7z/SFX 被拒绝');
    const firstName = `BossTodo Setup 1.0.0.exe`;
    await service.upload(actor, first.id, firstName, chunked(firstInstaller));
    await assert.rejects(service.upload(actor, first.id, `${firstName}.blockmap`, chunked(blockmapFixture(firstInstaller.length + 1))),
      { code: 'INVALID_BLOCKMAP' });
    await service.upload(actor, first.id, `${firstName}.blockmap`, chunked(blockmapFixture(firstInstaller.length)));
    const published = await service.publish(actor, first.id);
    assert.equal(published.status, 'published');
    const current = await service.current();
    assert.equal(current.version, '1.0.0');
    assert.equal(current.published, true);
    assert.equal(current.files.length, 2);
    assert.equal(current.files[0].kind, 'installer');
    assert.ok(current.files.every((file) => file.url.startsWith(`https://updates.example.test/releases/files/${first.id}/`)));
    const manifest = await service.manifest();
    assert.match(manifest, /version: "1\.0\.0"/);
    assert.match(manifest, /sha512:/);
    assert.match(manifest, /releaseNotes: "First release\\nChinese notes"/);
    const downloaded = await service.file(first.id, firstName);
    assert.equal(downloaded.size, firstInstaller.length);
    assert.equal(downloaded.sha512, crypto.createHash('sha512').update(firstInstaller).digest('base64'));
    assert.equal((await fs.readFile(downloaded.path)).compare(firstInstaller), 0);
    await assert.rejects(service.upload(actor, first.id, firstName, chunked(firstInstaller)), { code: 'RELEASE_IMMUTABLE' });
    pass('校验 NSIS blockmap，发布 latest.yml，并读取不可变安装文件');

    const next = await create('1.0.1', 'Current stable');
    await uploadPair(service, actor, next.id, next.version, fixture);
    await service.publish(actor, next.id);
    assert.equal((await service.current()).releaseId, next.id);
    const olderPublishedFile = await service.file(next.id, `BossTodo Setup ${next.version}.exe`);
    assert.equal(olderPublishedFile.kind, 'installer');
    const previousBlockmap = await service.file(next.id, `${firstName}.blockmap`);
    const firstBlockmap = (await service.filesFor(first.id)).find((file) => file.kind === 'blockmap');
    assert.equal(previousBlockmap.size, (await fs.stat(path.join(dataDirectory, firstBlockmap.storageName))).size);
    assert.equal(previousBlockmap.sha512, firstBlockmap.sha512);
    pass('更高版本恢复 stable 频道，旧版本 blockmap 路径可供差分更新读取');

    await service.withdraw(actor, next.id, { reason: 'Test withdrawal' });
    assert.equal(await service.current(), null);
    assert.equal(await service.manifest(), null);
    await assert.rejects(service.file(next.id, `BossTodo Setup ${next.version}.exe`), { code: 'RELEASE_FILE_NOT_FOUND' });
    const older = await create('0.9.9');
    await uploadPair(service, actor, older.id, older.version, fixture);
    await assert.rejects(service.publish(actor, older.id), { code: 'RELEASE_VERSION_NOT_NEWER' });
    pass('撤回后不回退，并拒绝低于已撤回版本的发布');

    const restored = await create('1.0.2', 'Restored stable');
    await uploadPair(service, actor, restored.id, restored.version, fixture);
    await service.publish(actor, restored.id);
    assert.equal((await service.current()).releaseId, restored.id);
    await assert.rejects(service.file(restored.id, `BossTodo Setup ${next.version}.exe.blockmap`),
      { code: 'RELEASE_FILE_NOT_FOUND' });

    const concurrent = await Promise.all(['1.0.3', '1.0.4'].map(async (version) => {
      const release = await create(version);
      await uploadPair(service, actor, release.id, version, fixture);
      return release;
    }));
    const concurrentResults = await Promise.allSettled(concurrent.map((release) => service.publish(actor, release.id)));
    assert.ok(concurrentResults.some((result) => result.status === 'fulfilled'));
    assert.equal((await service.current()).version, '1.0.4');
    await assert.rejects(create('1.0.4'), { code: 'RELEASE_VERSION_EXISTS' });
    pass('并发发布由 stable 频道锁序列化，最终版本不回退');

    const tampered = await create('1.0.5');
    await uploadPair(service, actor, tampered.id, tampered.version, fixture);
    const storedInstaller = (await service.filesFor(tampered.id)).find((file) => file.kind === 'installer');
    const tamperedPath = path.join(dataDirectory, storedInstaller.storageName);
    const changed = Buffer.from(await fs.readFile(tamperedPath));
    changed[changed.length - 1] ^= 1;
    await fs.writeFile(tamperedPath, changed);
    await assert.rejects(service.publish(actor, tampered.id), { code: 'RELEASE_FILE_INTEGRITY_FAILED' });
    const listing = await service.list({ status: 'draft', search: '1.0.5', page: 1, pageSize: 10 });
    assert.equal(listing.total, 1);
    assert.equal(listing.items[0].id, tampered.id);
    const audits = await pool.query("SELECT action FROM admin.audit WHERE actor=$1 ORDER BY created_at", [actor.id]);
    assert.ok(audits.rows.some((row) => row.action === 'release.create'));
    assert.ok(audits.rows.some((row) => row.action === 'release.publish'));
    assert.ok(audits.rows.some((row) => row.action === 'release.withdraw'));
    pass('发布重验文件哈希，列表筛选和审计记录落入真实 PostgreSQL');

    const acceptance = await create('1.0.6', 'Isolated acceptance product');
    const acceptanceName = `BossTodo Setup ${acceptance.version}.exe`;
    const rejectAcceptance = async (options, code) => {
      const candidate = await fixture(acceptance.version, options);
      await assert.rejects(service.upload(actor, acceptance.id, acceptanceName, chunked(candidate.buffer)), { code });
    };
    for (const machine of [0x14c, 0xaa64]) {
      await rejectAcceptance({ machine }, 'INVALID_WINDOWS_ARCHITECTURE');
    }
    await rejectAcceptance({ executableName: 'Unrelated.exe' }, 'INVALID_NSIS_INSTALLER');
    await rejectAcceptance({ executableName: 'MoliTodo.exe' }, 'INVALID_NSIS_INSTALLER');
    await rejectAcceptance({ packageName: 'moli-todo' }, 'RELEASE_FILE_VERSION_MISMATCH');
    await rejectAcceptance({ packageName: 'unrelated-app' }, 'RELEASE_FILE_VERSION_MISMATCH');
    await rejectAcceptance({ packageVersion: '9.9.9' }, 'RELEASE_FILE_VERSION_MISMATCH');
    const acceptanceFixture = await fixture(acceptance.version, { executableName: 'BossTodo.exe' });
    const acceptancePayload = await inspectWindowsNsisInstaller(acceptanceFixture.installerPath, { version: acceptance.version });
    assert.equal(acceptancePayload.shellMachine, 0x14c);
    assert.equal(acceptancePayload.payloadMachine, 0x8664);
    assert.equal(acceptancePayload.executable, 'BossTodo.exe');
    await service.upload(actor, acceptance.id, acceptanceName, chunked(acceptanceFixture.buffer));
    await service.upload(actor, acceptance.id, `${acceptanceName}.blockmap`, chunked(blockmapFixture(acceptanceFixture.buffer.length)));
    await service.publish(actor, acceptance.id);
    assert.equal((await service.current()).version, acceptance.version);
    assert.ok((await service.current()).files.some((file) => file.name === acceptanceName));
    pass('BossTodo.exe 使用正式文件名和 boss-todo 包名通过 PE64 校验，错误架构和产品仍被拒绝');

    const desktop = process.env.BOSSTODO_DESKTOP_ROOT || path.resolve(__dirname, '../../MoliTodo-source');
    // A path-delimited list also allows the isolated acceptance build directories.
    const realDirectories = process.env.BOSSTODO_RELEASE_TEST_INSTALLER_DIR
      ? process.env.BOSSTODO_RELEASE_TEST_INSTALLER_DIR.split(path.delimiter) : [path.join(desktop, 'dist')];
    const realInstallers = [];
    for (const realDirectory of realDirectories) {
      const artifacts = await fs.readdir(realDirectory).catch((error) => {
        if (error.code !== 'ENOENT' || process.env.BOSSTODO_RELEASE_TEST_INSTALLER_DIR) throw error;
        return [];
      });
      for (const name of artifacts.filter((item) => /^BossTodo Setup \d+\.\d+\.\d+\.exe$/.test(item))) {
        realInstallers.push({ name, installerPath: path.join(realDirectory, name), version: /^BossTodo Setup (.+)\.exe$/.exec(name)[1] });
      }
    }
    realInstallers.sort((left, right) => semver.compare(left.version, right.version));
    for (const { name, installerPath, version } of realInstallers) {
      const blockmapPath = `${installerPath}.blockmap`;
      const digest = async (filename) => {
        const hash = crypto.createHash('sha256');
        for await (const chunk of createReadStream(filename)) hash.update(chunk);
        return hash.digest('hex');
      };
      const before = { exe: await digest(installerPath), blockmap: await digest(blockmapPath) };
      const payload = await inspectWindowsNsisInstaller(installerPath, { version });
      assert.equal(payload.payloadMachine, 0x8664);
      const release = await create(version, 'Read-only real electron-builder NSIS regression');
      await service.upload(actor, release.id, name, createReadStream(installerPath));
      await service.upload(actor, release.id, `${name}.blockmap`, createReadStream(blockmapPath));
      const real = await service.publish(actor, release.id);
      assert.equal(real.status, 'published');
      assert.equal((await service.current()).version, version);
      assert.equal(await digest(installerPath), before.exe);
      assert.equal(await digest(blockmapPath), before.blockmap);
      pass(`真实 ${name} (${payload.executable}, PE64) 上传/发布通过，源 EXE 和 blockmap SHA256 保持不变`);
    }
    if (!realInstallers.length) console.log('No desktop dist installers found; compiled real NSIS fixtures were tested');

    process.env.BOSSTODO_RELEASE_7ZIP = path.join(directory, 'missing-7zip');
    const unavailable = await create('8.0.0');
    await assert.rejects(service.upload(actor, unavailable.id, 'BossTodo Setup 8.0.0.exe', chunked(firstInstaller)),
      { code: 'RELEASE_INSPECTOR_UNAVAILABLE', statusCode: 503 });
    process.env.BOSSTODO_RELEASE_7ZIP = tools.sevenZip;
    pass('缺少 NSIS 解包工具时明确拒绝，不绕过验证');

    console.log(`Release update checks: ${checks.length} passed`);
  } finally {
    await pool?.end();
    if (started) {
      if (process.env.BOSSTODO_RELEASE_SYSTEM_POSTGRES === '1') await postgres.stop();
      else await stopTestPostgres(postgres);
    }
    await fs.rm(directory, { recursive: true, force: true });
    if (previousSevenZip === undefined) delete process.env.BOSSTODO_RELEASE_7ZIP;
    else process.env.BOSSTODO_RELEASE_7ZIP = previousSevenZip;
  }
}

main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
