'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { createAdminApp } = require('../src/admin/app');

async function main() {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-download-'));
  const filename = path.join(directory, 'BossTodo Setup 2.0.2.exe');
  const bytes = Buffer.from('MZ-real-download-fixture-0123456789');
  await fs.writeFile(filename, bytes);
  const app = createAdminApp({ pool: { end: async () => {} }, auth: {}, users: {}, publicOrigin: 'http://127.0.0.1',
    releases: { file: async () => ({ name: path.basename(filename), path: filename, size: bytes.length, sha512: 'fixture' }) } });
  const url = '/releases/files/abcdef/BossTodo%20Setup%202.0.2.exe';
  try {
    const head = await app.inject({ method: 'HEAD', url });
    assert.equal(head.statusCode, 200);
    assert.equal(Number(head.headers['content-length']), bytes.length);
    assert.equal(head.rawPayload.length, 0);
    const get = await app.inject({ method: 'GET', url });
    assert.equal(get.statusCode, 200);
    assert.deepEqual(get.rawPayload, bytes);
    for (const method of ['GET', 'HEAD']) {
      const partial = await app.inject({ method, url, headers: { range: 'bytes=2-7' } });
      assert.equal(partial.statusCode, 206);
      assert.equal(partial.headers['content-range'], `bytes 2-7/${bytes.length}`);
      assert.equal(partial.headers['content-length'], '6');
      assert.deepEqual(partial.rawPayload, method === 'GET' ? bytes.subarray(2, 8) : Buffer.alloc(0));
    }
    const invalid = await app.inject({ method: 'GET', url, headers: { range: 'bytes=1000-' } });
    assert.equal(invalid.statusCode, 416);
    console.log('PASS real admin file handler: GET, HEAD size, ranged GET/HEAD, invalid range');
  } finally { await app.close(); await fs.rm(directory, { recursive: true, force: true }); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
