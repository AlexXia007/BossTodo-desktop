'use strict';

const fs = require('node:fs');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const { AdminStore } = require('../src/admin/store');
const { AdminReleases } = require('../src/admin/releases');

const version = process.env.RELEASE_VERSION;
const actor = process.env.RELEASE_ACTOR;
const artifactDir = process.env.RELEASE_ARTIFACT_DIR;
if (!/^\d+\.\d+\.\d+$/.test(version || '') || !actor || !artifactDir) throw new Error('Release draft inputs are incomplete');

async function sha256(filename) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filename)) hash.update(chunk);
  return hash.digest('hex');
}

async function main() {
  const pool = new Pool({ connectionString: process.env.ADMIN_DATABASE_URL, max: 2 });
  try {
    const store = new AdminStore(pool);
    const releases = new AdminReleases({
      store,
      directory: process.env.ADMIN_RELEASE_DIR,
      publicOrigin: process.env.ADMIN_RELEASE_PUBLIC_ORIGIN
    });
    const installer = `BossTodo Setup ${version}.exe`;
    const files = [installer, `${installer}.blockmap`];
    const existing = (await pool.query('SELECT id,status,created_by FROM admin.releases WHERE version=$1', [version])).rows[0];
    if (existing?.status === 'published') throw new Error('This version is already published');
    if (existing && existing.created_by !== actor) throw new Error('This draft belongs to another actor');
    const draft = existing || await releases.create(actor, {
      version,
      notes: '2.0.5 候选版本：修复桌面自动更新检查与任务准时提醒。等待负责人确认后发布。'
    });
    for (const name of files) {
      const uploaded = await pool.query('SELECT 1 FROM admin.release_files WHERE release_id=$1 AND name=$2', [draft.id, name]);
      if (!uploaded.rowCount) {
        await releases.upload(actor, draft.id, name, fs.createReadStream(`${artifactDir}/${name}`));
      }
    }
    const stored = await releases.filesFor(draft.id);
    const installerPath = `${artifactDir}/${installer}`;
    console.log(JSON.stringify({
      id: draft.id,
      version,
      status: 'draft',
      published: false,
      installerSha256: await sha256(installerPath),
      files: stored.map(file => ({ name: file.name, size: file.size, sha512: file.sha512, sha256: file.sha256 }))
    }, null, 2));
  } finally {
    await pool.end();
  }
}

main().catch(error => {
  console.error(JSON.stringify({ code: error.code || 'RELEASE_DRAFT_FAILED', message: error.message }));
  process.exitCode = 1;
});
