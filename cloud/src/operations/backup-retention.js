const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { createReadStream } = require('node:fs');
const { openVerifiedArchive } = require('./backup-archive');
const { fail } = require('./backup-inventory');

const ARCHIVE_NAME = /^bosstodo-[a-f0-9-]{36}\.bossbak$/;
const DAY = 86400000;

async function digestFile(filename) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

async function retentionPlan({ outputDir, workDir, key, keyId, backupSetId,
  keepLatest = 7, keepDays = 30, now = Date.now() }) {
  if (!Number.isSafeInteger(keepLatest) || keepLatest < 3
    || !Number.isSafeInteger(keepDays) || keepDays < 7
    || !Number.isFinite(now) || !/^[a-zA-Z0-9_-]{8,100}$/.test(backupSetId || '')) {
    throw fail('RETENTION_POLICY_INVALID');
  }
  const root = await fs.realpath(outputDir);
  const entries = await fs.readdir(root, { withFileTypes: true });
  const backups = [];
  for (const entry of entries) {
    if (!ARCHIVE_NAME.test(entry.name)) continue;
    if (!entry.isFile() || entry.isSymbolicLink()) throw fail('RETENTION_UNSAFE_PATH');
    const filename = path.join(root, entry.name);
    if (path.dirname(await fs.realpath(filename)) !== root) throw fail('RETENTION_UNSAFE_PATH');
    const archive = await openVerifiedArchive(filename, key, workDir, keyId);
    let manifest;
    try { manifest = archive.manifest; } finally { await archive.close(); }
    // Each backup set gets its own protected directory. Never silently prune
    // another environment, key generation, malformed or unreadable archive.
    if (manifest.backupSetId !== backupSetId) throw fail('BACKUP_SET_MISMATCH');
    const created = Date.parse(manifest.createdAt);
    if (created > now + 5 * 60_000) throw fail('RETENTION_CLOCK_INVALID');
    backups.push({ name: entry.name, createdAt: manifest.createdAt, sha256: await digestFile(filename) });
  }
  backups.sort((a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.name.localeCompare(b.name));
  const keep = [], remove = [];
  backups.forEach((item, index) => {
    if (index < keepLatest || Date.parse(item.createdAt) >= now - keepDays * DAY) keep.push(item);
    else remove.push(item);
  });
  const result = { root, backupSetId, keyId, keepLatest, keepDays, keep, remove };
  return { ...result, confirmation: crypto.createHash('sha256').update(JSON.stringify(result)).digest('hex') };
}

async function applyRetention(input) {
  if (!/^[a-f0-9]{64}$/.test(input.confirmation || '')) throw fail('RETENTION_CONFIRMATION_REQUIRED');
  const root = await fs.realpath(input.outputDir);
  const lockFile = path.join(root, '.bosstodo-retention.lock');
  let lock;
  try { lock = await fs.open(lockFile, 'wx', 0o600); } catch (error) {
    if (error.code === 'EEXIST') throw fail('RETENTION_ALREADY_RUNNING');
    throw error;
  }
  try {
    const plan = await retentionPlan(input);
    if (plan.confirmation !== input.confirmation) throw fail('RETENTION_PLAN_CHANGED');
    for (const item of plan.remove) {
      const target = path.join(root, item.name);
      const stat = await fs.lstat(target);
      if (!stat.isFile() || stat.isSymbolicLink() || path.dirname(await fs.realpath(target)) !== root
        || await digestFile(target) !== item.sha256) throw fail('RETENTION_PLAN_CHANGED');
      // Only a single already-verified archive in this exact directory.
      // Never recurse, follow links, or delete unrelated files/partial backups.
      await fs.unlink(target);
    }
    return { removed: plan.remove.map((item) => item.name), retained: plan.keep.length };
  } finally { await lock.close(); await fs.unlink(lockFile); }
}

module.exports = { retentionPlan, applyRetention, digestFile };
