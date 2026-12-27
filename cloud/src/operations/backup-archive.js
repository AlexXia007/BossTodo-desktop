const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const { pipeline } = require('node:stream/promises');
const { Readable, Writable, Transform } = require('node:stream');
const { fail, TABLES } = require('./backup-inventory');

const MAGIC = Buffer.from('BOSSBK01');
const MAX_HEADER = 64 * 1024;
const TAG_BYTES = 16;
// Stay comfortably below the per-invocation AES-GCM plaintext limit.
const MAX_ARCHIVE_BYTES = 32 * 1024 * 1024 * 1024;
const options = { authTagLength: TAG_BYTES };

function validateKey(key) {
  if (!Buffer.isBuffer(key) || key.length !== 32) throw fail('BACKUP_KEY_INVALID');
}

async function readKey(filename) {
  const stat = await fsp.lstat(filename);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024
    || (process.platform !== 'win32' && (stat.mode & 0o077))) {
    throw fail('BACKUP_KEY_PERMISSIONS');
  }
  const text = (await fsp.readFile(filename, 'utf8')).trim();
  if (!/^[A-Za-z0-9+/]{43}=$/.test(text)) throw fail('BACKUP_KEY_INVALID');
  const key = Buffer.from(text, 'base64');
  validateKey(key);
  return key;
}

async function encryptStream(readable, filename, key, manifest) {
  validateKey(key);
  if (!/^[a-zA-Z0-9_-]{1,80}$/.test(manifest.keyId)) throw fail('BACKUP_KEY_ID_INVALID');
  if (!/^[a-zA-Z0-9_-]{8,100}$/.test(manifest.backupSetId || '')) throw fail('BACKUP_SET_ID_INVALID');
  const iv = crypto.randomBytes(12);
  const body = Buffer.from(JSON.stringify({ ...manifest, format: 1, cipher: 'aes-256-gcm', iv: iv.toString('base64') }));
  if (body.length > MAX_HEADER) throw fail('BACKUP_HEADER_TOO_LARGE');
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length);
  const header = Buffer.concat([MAGIC, length, body]);
  const handle = await fsp.open(filename, 'wx', 0o600);
  try {
    await handle.write(header);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv, options);
    cipher.setAAD(header);
    let size = 0;
    const bounded = new Transform({ transform(chunk, _encoding, callback) {
      size += chunk.length;
      callback(size > MAX_ARCHIVE_BYTES ? fail('BACKUP_TOO_LARGE') : null, chunk);
    } });
    await pipeline(readable, bounded, cipher, fs.createWriteStream(filename, {
      fd: handle.fd, autoClose: false, start: header.length
    }));
    const stat = await handle.stat();
    await handle.write(cipher.getAuthTag(), 0, TAG_BYTES, stat.size);
    await handle.sync();
  } finally { await handle.close(); }
}

function validateManifest(manifest) {
  const tableNames = Object.keys(manifest?.inventory?.tables || {}).sort();
  const supportedTables = manifest?.scope === 'system-database-v1'
    ? tableNames.length > 0 && tableNames.length <= 500
      && tableNames.every(name => /^(public|admin)\.[a-zA-Z_][a-zA-Z0-9_]*$/.test(name))
    : JSON.stringify(tableNames) === JSON.stringify(TABLES);
  if (!manifest || typeof manifest !== 'object' || manifest.format !== 1 || manifest.cipher !== 'aes-256-gcm'
    || !/^[a-zA-Z0-9_-]{1,80}$/.test(manifest.keyId || '')
    || !/^[a-zA-Z0-9_-]{8,100}$/.test(manifest.backupSetId || '')
    || !/^[a-f0-9]{64}$/.test(manifest.inventory?.schemaSha256 || '')
    || !supportedTables
    || Object.values(manifest.inventory.tables).some((table) => !table || !Number.isSafeInteger(table.count)
      || table.count < 0 || !/^[a-f0-9]{64}$/.test(table.sha256))
    || !Number.isSafeInteger(manifest.serverMajor) || manifest.serverMajor < 14
    || !Number.isFinite(Date.parse(manifest.createdAt))
    || !Number.isSafeInteger(manifest.protocolVersion)) throw fail('BACKUP_FORMAT_INVALID');
  const iv = Buffer.from(manifest.iv || '', 'base64');
  if (iv.length !== 12 || iv.toString('base64') !== manifest.iv) throw fail('BACKUP_FORMAT_INVALID');
}

// Copy only ciphertext into a private staging file, hold its descriptor, and
// authenticate the ENTIRE archive before a byte is passed to PostgreSQL.
async function openVerifiedArchive(filename, key, workDir, expectedKeyId) {
  validateKey(key);
  const directory = await fsp.mkdtemp(path.join(workDir, 'verify-'));
  await fsp.chmod(directory, 0o700);
  const staged = path.join(directory, 'archive.enc');
  let handle;
  const close = async () => {
    await handle?.close();
    await fsp.chmod(staged, 0o600).catch(() => {});
    await fsp.unlink(staged).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    await fsp.rmdir(directory);
  };
  try {
    const original = await fsp.lstat(filename);
    if (!original.isFile() || original.isSymbolicLink()) throw fail('BACKUP_FILE_INVALID');
    if (original.size > MAX_ARCHIVE_BYTES + MAX_HEADER + 12 + TAG_BYTES) throw fail('BACKUP_TOO_LARGE');
    await fsp.copyFile(filename, staged, fs.constants.COPYFILE_EXCL);
    await fsp.chmod(staged, 0o400);
    handle = await fsp.open(staged, 'r');
    const stat = await handle.stat();
    const prefix = Buffer.alloc(12);
    if ((await handle.read(prefix, 0, 12, 0)).bytesRead !== 12 || !prefix.subarray(0, 8).equals(MAGIC)) throw fail('BACKUP_FORMAT_INVALID');
    const length = prefix.readUInt32BE(8);
    if (length < 2 || length > MAX_HEADER || stat.size <= 12 + length + TAG_BYTES) throw fail('BACKUP_FORMAT_INVALID');
    const body = Buffer.alloc(length);
    if ((await handle.read(body, 0, length, 12)).bytesRead !== length) throw fail('BACKUP_FORMAT_INVALID');
    let manifest;
    try { manifest = JSON.parse(body.toString('utf8')); } catch { throw fail('BACKUP_FORMAT_INVALID'); }
    validateManifest(manifest);
    if (expectedKeyId && manifest.keyId !== expectedKeyId) throw fail('BACKUP_KEY_ID_MISMATCH');
    const tag = Buffer.alloc(TAG_BYTES);
    await handle.read(tag, 0, TAG_BYTES, stat.size - TAG_BYTES);
    const decryptTo = async (destination) => {
      const decipher = crypto.createDecipheriv('aes-256-gcm', key, Buffer.from(manifest.iv, 'base64'), options);
      decipher.setAAD(Buffer.concat([prefix, body]));
      decipher.setAuthTag(tag);
      // pg_restore --list may stop reading before EOF. A pipeline must not
      // close the pinned archive descriptor when its destination exits early.
      const source = Readable.from((async function* () {
        let position = 12 + length;
        const end = stat.size - TAG_BYTES;
        while (position < end) {
          const chunk = Buffer.alloc(Math.min(64 * 1024, end - position));
          const { bytesRead } = await handle.read(chunk, 0, chunk.length, position);
          if (!bytesRead) throw fail('BACKUP_FORMAT_INVALID');
          position += bytesRead;
          yield chunk.subarray(0, bytesRead);
        }
      })());
      await pipeline(source, decipher, destination);
    };
    try {
      await decryptTo(new Writable({ write(_chunk, _encoding, callback) { callback(); } }));
    } catch { throw fail('BACKUP_AUTHENTICATION_FAILED'); }
    return { manifest, decryptTo, close };
  } catch (error) {
    await close();
    throw error;
  }
}

module.exports = { encryptStream, openVerifiedArchive, readKey };
