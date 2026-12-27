'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { createReadStream, createWriteStream } = require('node:fs');
const { Transform } = require('node:stream');
const { pipeline } = require('node:stream/promises');
const { gunzipSync } = require('node:zlib');
const semver = require('semver');
const { fail, pagination } = require('./store');

const MAX_FILE_BYTES = 400 * 1024 * 1024;
const MAX_BLOCKMAP_BYTES = 32 * 1024 * 1024;
const MAX_BLOCKMAP_JSON_BYTES = 64 * 1024 * 1024;
const MAX_ASAR_HEADER_BYTES = 16 * 1024 * 1024;
const MAX_PACKAGE_JSON_BYTES = 64 * 1024;
const INSPECTION_TIMEOUT_MS = 120_000;
const CHANNEL = 'stable';
const PLATFORM = 'windows-x64';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function actorId(actor) {
  const value = typeof actor === 'string' ? actor : actor?.id || actor?.subject;
  if (typeof value !== 'string' || !value.trim()) throw fail('INVALID_ACTOR', 'A release actor is required', 400);
  return value.trim();
}

function releaseVersion(value) {
  if (typeof value !== 'string' || value.length > 128 || !semver.valid(value)) {
    throw fail('INVALID_RELEASE_VERSION', 'A valid semantic version is required', 400);
  }
  return semver.valid(value);
}

function releaseView(row, files = []) {
  if (!row) return null;
  return {
    id: row.id,
    version: row.version,
    notes: row.notes,
    status: row.status,
    platform: row.platform,
    createdAt: row.created_at,
    publishedAt: row.published_at,
    withdrawnAt: row.withdrawn_at,
    createdBy: row.created_by,
    files: files.map((file) => ({
      name: file.name,
      kind: file.kind,
      size: Number(file.size),
      sha512: file.sha512,
      sha256: file.sha256
    }))
  };
}

function yamlString(value) {
  return JSON.stringify(String(value));
}

function validatePublicOrigin(value) {
  let parsed;
  try { parsed = new URL(value); } catch { throw fail('INVALID_PUBLIC_ORIGIN', 'A valid public origin is required', 500); }
  if (!['https:', 'http:'].includes(parsed.protocol) || parsed.username || parsed.password
    || parsed.search || parsed.hash || !/^\/(?:[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*)?$/.test(parsed.pathname)) {
    throw fail('INVALID_PUBLIC_ORIGIN', 'publicOrigin must be an HTTP(S) base path without query or fragment', 500);
  }
  return `${parsed.origin}${parsed.pathname === '/' ? '' : parsed.pathname}`;
}

function validateName(name, version) {
  if (typeof name !== 'string' || name.length > 220 || name.includes('/') || name.includes('\\')
    || name === '.' || name === '..' || !/^[A-Za-z0-9 .()+_-]+(?:\.exe(?:\.blockmap)?)$/i.test(name)) {
    throw fail('INVALID_RELEASE_FILE', 'Release filename is not allowed', 400);
  }
  const installer = `BossTodo Setup ${version}.exe`;
  if (name === installer) return { kind: 'installer', installer };
  if (name === `${installer}.blockmap`) return { kind: 'blockmap', installer };
  throw fail('RELEASE_FILE_VERSION_MISMATCH', 'Filename must match the release version', 400);
}

function peMachine(header, fileSize) {
  const invalid = () => fail('INVALID_WINDOWS_INSTALLER', 'A valid Windows PE executable is required', 400);
  if (header.length < 64 || header.toString('ascii', 0, 2) !== 'MZ') throw invalid();
  const offset = header.readUInt32LE(0x3c);
  if (offset < 64 || offset + 26 > header.length
    || header.toString('ascii', offset, offset + 4) !== 'PE\0\0') throw invalid();
  const machine = header.readUInt16LE(offset + 4);
  const magic = header.readUInt16LE(offset + 24);
  if (!((machine === 0x14c && magic === 0x10b)
    || ([0x8664, 0xaa64].includes(machine) && magic === 0x20b))) throw invalid();
  const sections = header.readUInt16LE(offset + 6);
  const optionalSize = header.readUInt16LE(offset + 20);
  const characteristics = header.readUInt16LE(offset + 22);
  const sectionTable = offset + 24 + optionalSize;
  if (sections < 1 || sections > 96 || optionalSize < (magic === 0x10b ? 224 : 240)
    || sectionTable + sections * 40 > header.length || !(characteristics & 2) || characteristics & 0x2000) throw invalid();
  for (let index = 0; index < sections; index++) {
    const section = sectionTable + index * 40;
    const rawSize = header.readUInt32LE(section + 16);
    const rawOffset = header.readUInt32LE(section + 20);
    if (rawSize > 0 && (rawOffset < sectionTable + sections * 40 || rawOffset + rawSize > fileSize)) throw invalid();
  }
  return machine;
}

async function inspectPeFile(filePath) {
  const handle = await fs.open(filePath, 'r');
  try {
    const header = Buffer.alloc(64 * 1024);
    const { bytesRead } = await handle.read(header, 0, header.length, 0);
    return peMachine(header.subarray(0, bytesRead), (await handle.stat()).size);
  } finally {
    await handle.close();
  }
}

// A full 7-Zip build is required: 7za can silently find an embedded 7z while
// skipping the NSIS container, so every archive operation pins its format.
async function run7zip(args, { maxBytes = 4 * 1024 * 1024, outputPath, prefixBytes, onChunk } = {}) {
  const candidates = process.env.BOSSTODO_RELEASE_7ZIP ? [process.env.BOSSTODO_RELEASE_7ZIP]
    : process.platform === 'win32'
      ? [path.join(process.env.ProgramFiles || 'C:/Program Files', '7-Zip/7z.exe'), '7z.exe', '7zz.exe']
      : ['7zz', '7z'];
  for (const executable of candidates) {
    const child = spawn(executable, args, { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'] });
    const completed = new Promise((resolve) => {
      child.once('error', (error) => resolve({ error }));
      child.once('close', (code) => resolve({ code }));
    });
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill(); }, INSPECTION_TIMEOUT_MS);
    // Drain stderr without retaining attacker-controlled diagnostics or paths.
    child.stderr.resume();
    let total = 0;
    let retained = 0;
    const parts = [];
    let streamError;
    try {
      const budget = new Transform({
        transform(chunk, _encoding, callback) {
          const position = total;
          total += chunk.length;
          if (total > maxBytes) return callback(fail('INVALID_NSIS_INSTALLER', 'Installer extraction exceeds its size limit', 400));
          try {
            onChunk?.(chunk, position);
            callback(null, chunk);
          } catch (error) { callback(error); }
        }
      });
      if (outputPath) {
        await pipeline(child.stdout, budget, createWriteStream(outputPath, { flags: 'wx', mode: 0o600 }));
      } else {
        await pipeline(child.stdout, budget, new Transform({
          transform(chunk, _encoding, callback) {
            const count = Math.min(chunk.length, (prefixBytes ?? maxBytes) - retained);
            if (count > 0) { parts.push(Buffer.from(chunk.subarray(0, count))); retained += count; }
            callback();
          }
        }));
      }
    } catch (error) {
      streamError = error;
      child.kill();
    }
    const result = await completed;
    clearTimeout(timer);
    if (result.error?.code === 'ENOENT') {
      if (outputPath) await fs.unlink(outputPath).catch(() => {});
      continue;
    }
    if (result.error || timedOut) {
      throw fail('RELEASE_INSPECTOR_UNAVAILABLE', '7-Zip could not inspect the release; install a full NSIS-capable 7zip build', 503);
    }
    if (streamError) throw streamError;
    if (result.code !== 0) throw fail('INVALID_NSIS_INSTALLER', 'Release archive is corrupt or does not have the required format', 400);
    return { bytes: total, buffer: Buffer.concat(parts) };
  }
  throw fail('RELEASE_INSPECTOR_UNAVAILABLE', 'Install full 7zip (7zz/7z) or set BOSSTODO_RELEASE_7ZIP', 503);
}

async function archiveEntries(filePath, format) {
  const { buffer } = await run7zip(['l', '-slt', '-sccUTF-8', '-bd', `-t${format}`, '--', filePath]);
  const text = buffer.toString('utf8').replace(/\r\n/g, '\n');
  const separator = text.indexOf('\n----------\n');
  if (separator < 0 || !text.slice(0, separator).split('\n').includes(`Type = ${format}`)) {
    throw fail('INVALID_NSIS_INSTALLER', 'Installer archive format could not be verified', 400);
  }
  const records = text.slice(separator + 12).trim().split(/\n\s*\n/).map((record) => {
    const properties = {};
    for (const line of record.split('\n')) {
      const split = line.indexOf(' = ');
      if (split < 0) throw fail('INVALID_NSIS_INSTALLER', 'Invalid archive listing', 400);
      const key = line.slice(0, split);
      if (Object.hasOwn(properties, key)) throw fail('INVALID_NSIS_INSTALLER', 'Ambiguous archive entry', 400);
      properties[key] = line.slice(split + 3);
    }
    return { ...properties, path: (properties.Path || '').replace(/\\/g, '/') };
  });
  const seen = new Set();
  for (const entry of records) {
    if (!entry.path || entry.path.startsWith('/') || entry.path.includes(':')
      || entry.path.split('/').some((part) => !part || part === '.' || part === '..')
      || seen.has(entry.path.toLowerCase()) || entry.Encrypted === '+'
      || entry['Symbolic Link'] || entry['Hard Link']) {
      throw fail('INVALID_NSIS_INSTALLER', 'Unsafe or ambiguous archive entries', 400);
    }
    seen.add(entry.path.toLowerCase());
  }
  return records;
}

function entrySize(entry) {
  const size = Number(entry?.Size);
  if (!entry || !/^[1-9][0-9]*$/.test(entry.Size) || !Number.isSafeInteger(size) || size > MAX_FILE_BYTES
    || entry.Folder === '+' || /D/.test(entry.Attributes || '')) {
    throw fail('INVALID_NSIS_INSTALLER', 'Required release payload is missing or exceeds its size limit', 400);
  }
  return size;
}

function asarPackageReader(expectedSize, version) {
  const sizeBytes = Buffer.alloc(8);
  let header;
  let headerEnd;
  let packageStart;
  let packageEnd;
  let packageBytes;
  let packageLength = 0;
  return {
    chunk(chunk, position) {
      const end = position + chunk.length;
      if (position < 8) {
        chunk.copy(sizeBytes, position, 0, Math.min(chunk.length, 8 - position));
        if (end < 8) return;
        const headerSize = sizeBytes.readUInt32LE(4);
        if (sizeBytes.readUInt32LE(0) !== 4 || headerSize < 8 || headerSize > MAX_ASAR_HEADER_BYTES || 8 + headerSize > expectedSize) {
          throw fail('INVALID_NSIS_INSTALLER', 'Invalid Electron ASAR header', 400);
        }
        header = Buffer.alloc(headerSize);
        headerEnd = 8 + headerSize;
      }
      if (position < headerEnd) {
        const start = Math.max(position, 8);
        const stop = Math.min(end, headerEnd);
        chunk.copy(header, start - 8, start - position, stop - position);
        if (end >= headerEnd) {
          const jsonSize = header.readUInt32LE(4);
          let entry;
          try {
            if (jsonSize > header.length - 8 || header.readUInt32LE(0) !== header.length - 4) throw new Error('Invalid ASAR pickle');
            entry = JSON.parse(header.toString('utf8', 8, 8 + jsonSize)).files?.['package.json'];
          } catch { throw fail('INVALID_NSIS_INSTALLER', 'Invalid Electron ASAR metadata', 400); }
          if (!entry || entry.unpacked || entry.link || !/^(0|[1-9][0-9]*)$/.test(entry.offset)
            || !Number.isSafeInteger(entry.size) || entry.size < 1 || entry.size > MAX_PACKAGE_JSON_BYTES) {
            throw fail('INVALID_NSIS_INSTALLER', 'Electron package.json is missing or invalid', 400);
          }
          packageStart = headerEnd + Number(entry.offset);
          packageEnd = packageStart + entry.size;
          if (!Number.isSafeInteger(packageEnd) || packageEnd > expectedSize) {
            throw fail('INVALID_NSIS_INSTALLER', 'Electron package.json is outside the ASAR archive', 400);
          }
          packageBytes = Buffer.alloc(entry.size);
        }
      }
      if (packageBytes && end > packageStart && position < packageEnd) {
        const start = Math.max(position, packageStart);
        const stop = Math.min(end, packageEnd);
        chunk.copy(packageBytes, start - packageStart, start - position, stop - position);
        packageLength += stop - start;
      }
    },
    finish() {
      let metadata;
      try {
        if (!packageBytes || packageLength !== packageBytes.length) throw new Error('Incomplete package.json');
        metadata = JSON.parse(packageBytes.toString('utf8'));
      } catch { throw fail('INVALID_NSIS_INSTALLER', 'Electron package.json could not be verified', 400); }
      if (!metadata || typeof metadata !== 'object' || metadata.name !== 'boss-todo' || semver.valid(metadata.version) !== version) {
        throw fail('RELEASE_FILE_VERSION_MISMATCH', 'Embedded Electron application name/version does not match the release', 400);
      }
    }
  };
}

async function inspectWindowsNsisInstaller(filePath, { version }) {
  const shellMachine = await inspectPeFile(filePath);
  const entries = await archiveEntries(filePath, 'Nsis');
  const payloads = entries.filter((entry) => /(?:^|\/)app-(?:32|64|arm64)\.7z$/i.test(entry.path));
  if (payloads.length !== 1 || payloads[0].path !== '$PLUGINSDIR/app-64.7z') {
    throw fail('INVALID_WINDOWS_ARCHITECTURE', 'Installer must contain exactly one Windows x64 app-64.7z payload', 400);
  }
  const payloadSize = entrySize(payloads[0]);
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-nsis-inspect-'));
  try {
    const payloadPath = path.join(directory, 'app-64.7z');
    const payload = await run7zip(['x', '-so', '-spd', '-bd', '-tNsis', '--', filePath, payloads[0].Path],
      { maxBytes: payloadSize, outputPath: payloadPath });
    if (payload.bytes !== payloadSize) throw fail('INVALID_NSIS_INSTALLER', 'Embedded application archive is incomplete', 400);
    const files = await archiveEntries(payloadPath, '7z');
    const applications = files.filter((file) => file.path === 'BossTodo.exe');
    if (applications.length !== 1) {
      throw fail('INVALID_NSIS_INSTALLER', 'Installer must contain exactly one approved BossTodo application executable', 400);
    }
    const [app] = applications;
    const asar = files.find((file) => file.path === 'resources/app.asar');
    const appSize = entrySize(app);
    const asarSize = entrySize(asar);
    const executable = await run7zip(['x', '-so', '-spd', '-bd', '-t7z', '--', payloadPath, app.Path],
      { maxBytes: appSize, prefixBytes: 64 * 1024 });
    if (executable.bytes !== appSize) throw fail('INVALID_NSIS_INSTALLER', 'Embedded executable is incomplete', 400);
    const payloadMachine = peMachine(executable.buffer, appSize);
    if (payloadMachine !== 0x8664) {
      throw fail('INVALID_WINDOWS_ARCHITECTURE', 'Embedded BossTodo application must be an AMD64 PE32+ executable', 400);
    }
    const metadata = asarPackageReader(asarSize, version);
    const archive = await run7zip(['x', '-so', '-spd', '-bd', '-t7z', '--', payloadPath, asar.Path],
      { maxBytes: asarSize, prefixBytes: 0, onChunk: metadata.chunk });
    if (archive.bytes !== asarSize) throw fail('INVALID_NSIS_INSTALLER', 'Embedded ASAR archive is incomplete', 400);
    metadata.finish();
    return { format: 'nsis', platform: PLATFORM, shellMachine, payloadMachine, executable: app.path, version };
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function inspectBlockmap(filePath, installerSize) {
  const stat = await fs.lstat(filePath);
  if (!stat.isFile() || stat.size < 1 || stat.size > MAX_BLOCKMAP_BYTES) {
    throw fail('INVALID_BLOCKMAP', 'Blockmap size is outside the accepted range', 400);
  }
  let parsed;
  try {
    const compressed = await fs.readFile(filePath);
    const json = gunzipSync(compressed, { maxOutputLength: MAX_BLOCKMAP_JSON_BYTES });
    parsed = JSON.parse(json.toString('utf8'));
  } catch {
    throw fail('INVALID_BLOCKMAP', 'Blockmap must be gzip-compressed NSIS blockmap JSON', 400);
  }
  if (!parsed || !['1', '2'].includes(String(parsed.version)) || !Array.isArray(parsed.files)
    || parsed.files.length !== 1) {
    throw fail('INVALID_BLOCKMAP', 'Blockmap does not match the supported NSIS format', 400);
  }
  const [file] = parsed.files;
  if (file.name !== 'file' || file.offset !== 0 || !Array.isArray(file.sizes) || !file.sizes.length
    || !Array.isArray(file.checksums) || file.checksums.length !== file.sizes.length
    || file.sizes.some((size) => !Number.isSafeInteger(size) || size < 1)
    || file.checksums.some((checksum) => typeof checksum !== 'string'
      || !/^[A-Za-z0-9+/]{24}$/.test(checksum) || Buffer.from(checksum, 'base64').length !== 18)) {
    throw fail('INVALID_BLOCKMAP', 'Blockmap chunk metadata is invalid', 400);
  }
  const total = file.sizes.reduce((sum, size) => sum + size, 0);
  if (!Number.isSafeInteger(total) || total !== installerSize) {
    throw fail('INVALID_BLOCKMAP', 'Blockmap size does not match the installer', 400);
  }
}

async function hashFile(filePath, expectedSize) {
  const stat = await fs.lstat(filePath);
  if (!stat.isFile()) throw fail('RELEASE_FILE_INTEGRITY_FAILED', 'Release path is not a regular file', 409);
  const sha512 = crypto.createHash('sha512');
  const sha256 = crypto.createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(filePath)) {
    size += chunk.length;
    sha512.update(chunk);
    sha256.update(chunk);
  }
  if (size !== Number(expectedSize)) throw fail('RELEASE_FILE_INTEGRITY_FAILED', 'Stored release file size changed', 409);
  return { size, sha512: sha512.digest('base64'), sha256: sha256.digest('hex') };
}

class AdminReleases {
  constructor({ store, directory, publicOrigin }) {
    if (!store?.pool || typeof store.audit !== 'function') throw new TypeError('store must provide pool and audit');
    if (!directory) throw new TypeError('directory is required');
    this.store = store;
    this.pool = store.pool;
    this.directory = path.resolve(directory);
    this.publicOrigin = validatePublicOrigin(publicOrigin);
  }

  async transaction(fn) {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally {
      client.release();
    }
  }

  fileUrl(id, name) {
    return `${this.publicOrigin}/releases/files/${id}/${encodeURIComponent(name)}`;
  }

  async filesFor(id, { includeUrl = false } = {}) {
    const result = await this.pool.query(
      `SELECT name, storage_name, size, sha512, sha256, kind FROM admin.release_files WHERE release_id=$1
       ORDER BY CASE kind WHEN 'installer' THEN 0 ELSE 1 END`, [id]
    );
    return result.rows.map((file) => ({
      name: file.name,
      kind: file.kind,
      size: Number(file.size),
      sha512: file.sha512,
      sha256: file.sha256,
      ...(includeUrl ? { url: this.fileUrl(id, file.name) } : {}),
      storageName: file.storage_name
    }));
  }

  async get(id) {
    if (!UUID_RE.test(id || '')) throw fail('RELEASE_NOT_FOUND', 'Release was not found', 404);
    const result = await this.pool.query('SELECT * FROM admin.releases WHERE id=$1', [id]);
    return result.rows[0] || null;
  }

  async list(query = {}) {
    const { page, pageSize, offset } = pagination(query);
    const where = [];
    const values = [];
    const add = (sql, value) => { values.push(value); where.push(sql.replace('?', `$${values.length}`)); };
    if (query.status) {
      if (!['draft', 'published', 'withdrawn'].includes(query.status)) throw fail('INVALID_RELEASE_STATUS', 'Invalid release status');
      add('status=?', query.status);
    }
    if (query.platform) {
      if (query.platform !== PLATFORM) throw fail('INVALID_RELEASE_PLATFORM', 'Invalid release platform');
      add('platform=?', query.platform);
    }
    if (query.search) {
      const search = String(query.search).trim().slice(0, 120);
      if (search) {
        values.push(`%${search}%`);
        where.push(`(version ILIKE $${values.length} OR notes ILIKE $${values.length})`);
      }
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';
    const count = await this.pool.query(`SELECT count(*)::int AS total FROM admin.releases ${clause}`, values);
    const rows = await this.pool.query(
      `SELECT * FROM admin.releases ${clause} ORDER BY created_at DESC, id LIMIT $${values.length + 1} OFFSET $${values.length + 2}`,
      [...values, pageSize, offset]
    );
    const items = await Promise.all(rows.rows.map(async (row) => releaseView(row, await this.filesFor(row.id))));
    return { items, page, pageSize, total: count.rows[0].total };
  }

  async create(actor, input = {}) {
    const createdBy = actorId(actor);
    const version = releaseVersion(input.version);
    const notes = input.notes == null ? '' : input.notes;
    if (typeof notes !== 'string' || notes.length > 64_000) throw fail('INVALID_RELEASE_NOTES', 'Release notes must be at most 64000 characters');
    if (input.platform != null && input.platform !== PLATFORM) throw fail('INVALID_RELEASE_PLATFORM', 'Only windows-x64 releases are supported');
    const id = crypto.randomUUID();
    let result;
    try {
      result = await this.pool.query(
        "INSERT INTO admin.releases(id,version,notes,status,platform,created_by) VALUES($1,$2,$3,'draft',$4,$5) RETURNING *",
        [id, version, notes, PLATFORM, createdBy]
      );
    } catch (error) {
      if (error.code === '23505') throw fail('RELEASE_VERSION_EXISTS', 'A release with this version already exists', 409);
      throw error;
    }
    await this.store.audit(actor, 'release.create', id, { version, platform: PLATFORM });
    return releaseView(result.rows[0]);
  }

  async upload(actor, id, name, stream) {
    actorId(actor);
    const release = await this.get(id);
    if (!release) throw fail('RELEASE_NOT_FOUND', 'Release was not found', 404);
    if (release.status !== 'draft') throw fail('RELEASE_IMMUTABLE', 'Only draft releases accept uploads', 409);
    const { kind, installer: matchingInstaller } = validateName(name, release.version);
    if (!stream || typeof stream.pipe !== 'function') throw fail('INVALID_UPLOAD_STREAM', 'A readable upload stream is required');

    const releaseDirectory = path.join(this.directory, id);
    await fs.mkdir(releaseDirectory, { recursive: true, mode: 0o700 });
    const extension = kind === 'installer' ? '.exe' : '.blockmap';
    const storageName = `${id}/${crypto.randomUUID()}${extension}`;
    const finalPath = path.join(this.directory, storageName);
    const tempPath = path.join(releaseDirectory, `.${crypto.randomUUID()}.upload`);
    const sha512 = crypto.createHash('sha512');
    const sha256 = crypto.createHash('sha256');
    let size = 0;
    const digest = new Transform({
      transform(chunk, _encoding, callback) {
        size += chunk.length;
        if (size > MAX_FILE_BYTES) return callback(fail('RELEASE_FILE_TOO_LARGE', 'Release files may not exceed 400 MiB', 413));
        sha512.update(chunk);
        sha256.update(chunk);
        callback(null, chunk);
      }
    });
    let linked = false;
    try {
      await pipeline(stream, digest, createWriteStream(tempPath, { flags: 'wx', mode: 0o600 }));
      if (!size) throw fail('EMPTY_RELEASE_FILE', 'Release files may not be empty');
      if (kind === 'installer') await inspectWindowsNsisInstaller(tempPath, { version: release.version });
      else {
        const installer = await this.pool.query(
          'SELECT storage_name, size FROM admin.release_files WHERE release_id=$1 AND name=$2',
          [id, matchingInstaller]
        );
        if (!installer.rows[0]) throw fail('INSTALLER_REQUIRED', 'Upload the matching installer before its blockmap', 409);
        await inspectBlockmap(tempPath, Number(installer.rows[0].size));
      }
      await fs.link(tempPath, finalPath);
      linked = true;
      await fs.unlink(tempPath);

      await this.transaction(async (db) => {
        const locked = await db.query('SELECT status FROM admin.releases WHERE id=$1 FOR UPDATE', [id]);
        if (!locked.rows[0]) throw fail('RELEASE_NOT_FOUND', 'Release was not found', 404);
        if (locked.rows[0].status !== 'draft') throw fail('RELEASE_IMMUTABLE', 'Only draft releases accept uploads', 409);
        await db.query(`INSERT INTO admin.release_files(release_id,name,storage_name,size,sha512,sha256,kind)
          VALUES($1,$2,$3,$4,$5,$6,$7)`,
        [id, name, storageName, size, sha512.digest('base64'), sha256.digest('hex'), kind]);
      });
    } catch (error) {
      await fs.unlink(tempPath).catch(() => {});
      if (linked) await fs.unlink(finalPath).catch(() => {});
      if (error.code === '23505') throw fail('RELEASE_FILE_EXISTS', 'This release filename has already been uploaded', 409);
      throw error;
    }
    await this.store.audit(actor, 'release.upload', id, { name, kind, size });
    return (await this.filesFor(id)).find((file) => file.name === name);
  }

  async verifiedFiles(db, release) {
    const result = await db.query(
      `SELECT name, storage_name, size, sha512, sha256, kind FROM admin.release_files WHERE release_id=$1
       ORDER BY CASE kind WHEN 'installer' THEN 0 ELSE 1 END`, [release.id]
    );
    const candidate = result.rows.find(file => file.kind === 'installer');
    const installerName = candidate && validateName(candidate.name, release.version).installer;
    if (result.rows.length !== 2
      || !result.rows.some((file) => file.name === installerName && file.kind === 'installer')
      || !result.rows.some((file) => file.name === `${installerName}.blockmap` && file.kind === 'blockmap')) {
      throw fail('RELEASE_ARTIFACTS_INCOMPLETE', 'A matching installer and blockmap are required before publishing', 409);
    }
    const files = [];
    for (const file of result.rows) {
      const expectedName = file.kind === 'installer' ? installerName : `${installerName}.blockmap`;
      if (file.name !== expectedName || !['installer', 'blockmap'].includes(file.kind)
        || !new RegExp(`^${release.id}/[0-9a-f-]+\\.(?:exe|blockmap)$`, 'i').test(file.storage_name)) {
        throw fail('RELEASE_FILE_INTEGRITY_FAILED', 'Release file metadata is invalid', 409);
      }
      const absolutePath = path.resolve(this.directory, file.storage_name);
      if (!absolutePath.startsWith(`${this.directory}${path.sep}`)) throw fail('RELEASE_FILE_INTEGRITY_FAILED', 'Release file path is invalid', 409);
      const hashes = await hashFile(absolutePath, file.size);
      if (hashes.sha512 !== file.sha512 || hashes.sha256 !== file.sha256) {
        throw fail('RELEASE_FILE_INTEGRITY_FAILED', 'Release file digest does not match its upload record', 409);
      }
      if (file.kind === 'installer') await inspectWindowsNsisInstaller(absolutePath, { version: release.version });
      else {
        const installer = result.rows.find((entry) => entry.kind === 'installer');
        await inspectBlockmap(absolutePath, Number(installer.size));
      }
      files.push({ ...file, size: Number(file.size), url: this.fileUrl(release.id, file.name) });
    }
    return files;
  }

  async publish(actor, id) {
    actorId(actor);
    const published = await this.transaction(async (db) => {
      await db.query("SELECT pg_advisory_xact_lock(hashtext('bosstodo-release-stable'))");
      const locked = await db.query('SELECT * FROM admin.releases WHERE id=$1 FOR UPDATE', [id]);
      const release = locked.rows[0];
      if (!release) throw fail('RELEASE_NOT_FOUND', 'Release was not found', 404);
      if (release.status !== 'draft') throw fail('RELEASE_NOT_DRAFT', 'Only draft releases can be published', 409);
      if (release.platform !== PLATFORM) throw fail('INVALID_RELEASE_PLATFORM', 'Only windows-x64 releases can be published', 409);
      const files = await this.verifiedFiles(db, release);
      const current = await db.query(`SELECT r.version FROM admin.release_channels c
        JOIN admin.releases r ON r.id=c.release_id WHERE c.channel=$1`, [CHANNEL]);
      if (current.rows[0] && !semver.gt(release.version, current.rows[0].version)) {
        throw fail('RELEASE_VERSION_NOT_NEWER', 'Published versions must increase monotonically, including after withdrawal', 409);
      }
      const updated = await db.query(
        "UPDATE admin.releases SET status='published',published_at=now() WHERE id=$1 RETURNING *", [id]
      );
      await db.query(`INSERT INTO admin.release_channels(channel,release_id,updated_at) VALUES($1,$2,now())
        ON CONFLICT(channel) DO UPDATE SET release_id=EXCLUDED.release_id,updated_at=EXCLUDED.updated_at`, [CHANNEL, id]);
      return releaseView(updated.rows[0], files);
    });
    await this.store.audit(actor, 'release.publish', id, { version: published.version, channel: CHANNEL });
    return published;
  }

  async withdraw(actor, id, { reason } = {}) {
    actorId(actor);
    if (typeof reason !== 'string' || !reason.trim() || reason.trim().length > 1000) {
      throw fail('INVALID_WITHDRAWAL_REASON', 'A withdrawal reason of 1 to 1000 characters is required');
    }
    const withdrawn = await this.transaction(async (db) => {
      const result = await db.query(
        "UPDATE admin.releases SET status='withdrawn',withdrawn_at=now() WHERE id=$1 AND status='published' RETURNING *", [id]
      );
      if (!result.rows[0]) {
        const existing = await db.query('SELECT id FROM admin.releases WHERE id=$1', [id]);
        if (!existing.rows[0]) throw fail('RELEASE_NOT_FOUND', 'Release was not found', 404);
        throw fail('RELEASE_NOT_PUBLISHED', 'Only published releases can be withdrawn', 409);
      }
      return result.rows[0];
    });
    await this.store.audit(actor, 'release.withdraw', id, { version: withdrawn.version, reason: reason.trim() });
    return releaseView(withdrawn, await this.filesFor(id));
  }

  async current() {
    const result = await this.pool.query(`SELECT r.* FROM admin.release_channels c
      JOIN admin.releases r ON r.id=c.release_id WHERE c.channel=$1`, [CHANNEL]);
    const row = result.rows[0];
    if (!row || row.status !== 'published') return null;
    const files = await this.filesFor(row.id, { includeUrl: true });
    return {
      version: row.version,
      published: true,
      releaseId: row.id,
      platform: row.platform,
      notes: row.notes,
      publishedAt: row.published_at,
      files: files.map(({ storageName, ...file }) => file)
    };
  }

  async manifest() {
    const current = await this.current();
    if (!current) return null;
    const installer = current.files.find((file) => file.kind === 'installer');
    const lines = [
      `version: ${yamlString(current.version)}`,
      'files:',
      ...current.files.map((file) => `  - url: ${yamlString(file.url)}\n    sha512: ${yamlString(file.sha512)}\n    size: ${file.size}`),
      `path: ${yamlString(installer.url)}`,
      `sha512: ${yamlString(installer.sha512)}`,
      `releaseDate: ${yamlString(new Date(current.publishedAt).toISOString())}`
    ];
    if (current.notes) lines.push(`releaseNotes: ${yamlString(current.notes)}`);
    return `${lines.join('\n')}\n`;
  }

  async file(id, name) {
    if (!UUID_RE.test(id || '')) throw fail('RELEASE_FILE_NOT_FOUND', 'Release file was not found', 404);
    if (typeof name !== 'string' || name.length > 220 || name.includes('/') || name.includes('\\')) {
      throw fail('RELEASE_FILE_NOT_FOUND', 'Release file was not found', 404);
    }
    const requested = await this.pool.query('SELECT version FROM admin.releases WHERE id=$1 AND status=\'published\'', [id]);
    if (!requested.rows[0]) throw fail('RELEASE_FILE_NOT_FOUND', 'Release file was not found', 404);
    const result = await this.pool.query(`SELECT r.id, r.version, r.status, f.name, f.storage_name, f.size, f.sha512, f.sha256, f.kind
      FROM admin.releases r JOIN admin.release_files f ON f.release_id=r.id
      WHERE r.id=$1 AND r.status='published' AND f.name=$2`, [id, name]);
    let row = result.rows[0];
    if (!row && name.endsWith('.exe.blockmap')) {
      const match = /^BossTodo Setup (.+)\.exe\.blockmap$/.exec(name);
      const requestedVersion = match && semver.valid(match[1]);
      if (requestedVersion) {
        const previous = await this.pool.query(`SELECT r.id, r.version, r.status, f.name, f.storage_name, f.size, f.sha512, f.sha256, f.kind
          FROM admin.releases r JOIN admin.release_files f ON f.release_id=r.id
          WHERE r.version=$1 AND r.status='published' AND f.name=$2 AND f.kind='blockmap'
          ORDER BY r.published_at DESC LIMIT 1`, [requestedVersion, name]);
        if (previous.rows[0] && semver.lt(requestedVersion, requested.rows[0].version)) {
          row = previous.rows[0];
        }
      }
    }
    if (!row) throw fail('RELEASE_FILE_NOT_FOUND', 'Release file was not found', 404);
    if (!new RegExp(`^${row.id}/[0-9a-f-]+\\.(?:exe|blockmap)$`, 'i').test(row.storage_name)) {
      throw fail('RELEASE_FILE_INTEGRITY_FAILED', 'Release file path is invalid', 409);
    }
    const absolutePath = path.resolve(this.directory, row.storage_name);
    if (!absolutePath.startsWith(`${path.join(this.directory, row.id)}${path.sep}`)) {
      throw fail('RELEASE_FILE_INTEGRITY_FAILED', 'Release file path is invalid', 409);
    }
    const stat = await fs.lstat(absolutePath).catch(() => null);
    if (!stat?.isFile() || stat.size !== Number(row.size)) throw fail('RELEASE_FILE_INTEGRITY_FAILED', 'Release file is unavailable or changed', 409);
    return {
      path: absolutePath,
      size: Number(row.size),
      mime: 'application/octet-stream',
      sha512: row.sha512,
      sha256: row.sha256,
      name: row.name,
      kind: row.kind
    };
  }
}

module.exports = { AdminReleases, MAX_FILE_BYTES, inspectWindowsNsisInstaller };
