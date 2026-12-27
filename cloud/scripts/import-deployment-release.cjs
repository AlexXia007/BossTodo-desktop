'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { Pool } = require('pg');
const { AdminStore } = require('../src/admin/store');
const { AdminReleases } = require('../src/admin/releases');

async function main() {
  assert(process.argv.includes('--publish'), 'Deployment publication requires --publish');
  const version = process.env.DEPLOYMENT_RELEASE_VERSION;
  const expected = process.env.DEPLOYMENT_INSTALLER_SHA256;
  const deployment = process.env.DEPLOYMENT_RELEASE_ID;
  assert(/^\d+\.\d+\.\d+$/.test(version || ''));
  assert(/^[0-9a-f]{64}$/.test(expected || ''));
  assert(/^[a-zA-Z0-9-]{8,80}$/.test(deployment || ''));
  const name = `BossTodo Setup ${version}.exe`;
  const filename = path.join('/artifacts', name);
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(filename)) hash.update(chunk);
  assert.equal(hash.digest('hex'), expected, 'Deployment installer checksum mismatch');
  await fsp.access(filename + '.blockmap');
  const pool = new Pool({ connectionString: process.env.ADMIN_DATABASE_URL, max: 2 });
  try {
    const store = new AdminStore(pool);
    const releases = new AdminReleases({ store, directory: process.env.ADMIN_RELEASE_DIR,
      publicOrigin: process.env.ADMIN_RELEASE_PUBLIC_ORIGIN });
    const actor = `deployment:${deployment}`;
    const existing = (await pool.query('SELECT id,status,created_by FROM admin.releases WHERE version=$1', [version])).rows[0];
    if (existing?.status === 'published') {
      const current = await releases.current();
      assert.equal(current?.version, version);
      const artifact = await releases.file(existing.id, name);
      assert.equal(artifact?.sha256, expected);
      console.log(JSON.stringify({ alreadyPublished: true, id: existing.id, version }));
      return;
    }
    if (existing) assert(existing.status === 'draft' && existing.created_by === actor, 'Release is owned by another publication');
    const draft = existing || await releases.create(actor, { version,
      notes: '\u65b0\u589e\u8f6f\u4ef6\u5185\u81ea\u52a8\u66f4\u65b0\uff0c\u4e0b\u8f7d\u5b8c\u6210\u540e\u53ef\u9009\u62e9\u91cd\u542f\u5b89\u88c5\u3002\u4fdd\u7559\u8d26\u53f7\u8d44\u6599\u548c\u672c\u5730\u5f85\u540c\u6b65\u4fee\u6539\u3002' });
    for (const artifactName of [name, name + '.blockmap']) {
      const uploaded = await pool.query('SELECT 1 FROM admin.release_files WHERE release_id=$1 AND name=$2', [draft.id, artifactName]);
      if (!uploaded.rowCount) await releases.upload(actor, draft.id, artifactName, fs.createReadStream(path.join('/artifacts', artifactName)));
    }
    await releases.publish(actor, draft.id);
    const result = await releases.current();
    assert.equal(result.version, version);
    console.log(JSON.stringify({ published: true, id: draft.id, version, expectedSha256: expected, actor }));
  } finally { await pool.end(); }
}
main().catch(error => { console.error(JSON.stringify({ code: error.code || 'DEPLOYMENT_RELEASE_FAILED', message: error.message })); process.exitCode = 1; });
