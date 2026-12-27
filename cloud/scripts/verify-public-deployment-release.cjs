'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

async function main() {
  const origin = 'https://ai.zhongcaowa.cn/bosstodo';
  const version = process.env.BOSSTODO_RELEASE_VERSION || '3.0.1';
  const expectedInstallerSha256 = process.env.BOSSTODO_RELEASE_SHA256
    || '2f91e2847d7f1407ba6a84951d09bd42a1badf1c59652d4a08ae4d9983bcff9c';
  const manifest = await fetch(origin + '/releases/windows-x64/latest.yml', { signal: AbortSignal.timeout(20000) });
  assert.equal(manifest.status, 200);
  const yaml = await manifest.text();
  assert(yaml.includes(`version: "${version}"`));
  const files = [...yaml.matchAll(/  - url: "([^"]+)"\n    sha512: "([^"]+)"\n    size: (\d+)/g)];
  assert.equal(files.length, 2);
  const checks = [];
  for (const [, url, sha512, sizeText] of files) {
    assert(url.startsWith(origin + '/releases/files/'));
    const head = await fetch(url, { method: 'HEAD', signal: AbortSignal.timeout(20000) });
    assert.equal(head.status, 200);
    assert.equal(Number(head.headers.get('content-length')), Number(sizeText));
    const ranged = await fetch(url, { headers: { range: 'bytes=0-15' }, signal: AbortSignal.timeout(20000) });
    assert.equal(ranged.status, 206);
    assert.equal((await ranged.arrayBuffer()).byteLength, 16);
    const response = await fetch(url, { signal: AbortSignal.timeout(600000) });
    assert.equal(response.status, 200);
    const sha256 = crypto.createHash('sha256'), full = crypto.createHash('sha512');
    let bytes = 0, nextProgress = 20 * 1024 * 1024;
    for await (const chunk of response.body) {
      bytes += chunk.length; sha256.update(chunk); full.update(chunk);
      if (bytes >= nextProgress) { console.log(`Verified download progress: ${bytes}/${sizeText} bytes`); nextProgress += 20 * 1024 * 1024; }
    }
    assert.equal(bytes, Number(sizeText));
    assert.equal(full.digest('base64'), sha512);
    const hash = sha256.digest('hex');
    if (url.endsWith('.exe')) assert.equal(hash, expectedInstallerSha256);
    checks.push({ name: decodeURIComponent(new URL(url).pathname.split('/').pop()), bytes, sha256: hash,
      head: true, range: true, fullDownload: true, sha512MatchesManifest: true });
  }
  const report = { status: 'passed', version, checks, completedAt: new Date().toISOString() };
  const folder = path.resolve(__dirname, '../output/production-admin');
  await fs.mkdir(folder, { recursive: true });
  await fs.writeFile(path.join(folder, 'published-release.json'), JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(report));
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
