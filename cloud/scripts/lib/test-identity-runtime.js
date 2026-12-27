const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { spawn, execFile } = require('node:child_process');
const { freePort } = require('./test-cloud-runtime');

async function startIdentity({ smtpServer, seedUsers = true, mailTokenSeconds } = {}) {
  const runtime = path.resolve(__dirname, '../../.runtime');
  const keycloak = path.join(runtime, 'keycloak-26.7.4');
  const java = (await fs.readdir(path.join(runtime, 'java'), { withFileTypes: true })).find((entry) => entry.isDirectory());
  assert(java, 'Install the verified identity runtime first');
  const port = await freePort();
  const managementPort = await freePort();
  const realm = `bosstodo-${crypto.randomBytes(5).toString('hex')}`;
  const issuer = `http://127.0.0.1:${port}/realms/${realm}`;
  const clientId = 'bosstodo-desktop';
  const password = crypto.randomBytes(24).toString('base64url');
  const importDir = path.join(keycloak, 'data/import');
  await fs.mkdir(importDir, { recursive: true });
  const importFile = path.join(importDir, `${realm}-realm.json`);
  const policy = JSON.parse(await fs.readFile(path.resolve(__dirname, '../../config/identity-realm.json'), 'utf8'));
  await fs.writeFile(importFile, JSON.stringify({
    ...policy, realm, sslRequired: 'none', accessTokenLifespan: 60,
    ...(mailTokenSeconds ? { actionTokenGeneratedByUserLifespan: mailTokenSeconds } : {}),
    ...(smtpServer ? { smtpServer } : {}),
    users: seedUsers ? ['alice', 'bob'].map((name) => ({
      username: name, email: `${name}@example.test`, firstName: name, lastName: 'Test', enabled: true,
      emailVerified: true, realmRoles: ['offline_access'], credentials: [{ type: 'password', value: password, temporary: false }]
    })) : []
  }), 'utf8');
  const command = `"${path.join(keycloak, 'bin/kc.bat')}" start-dev --http-host=127.0.0.1 --http-port=${port} --http-management-host=127.0.0.1 --http-management-port=${managementPort} --db=dev-mem --import-realm`;
  const child = spawn(process.env.ComSpec || 'cmd.exe', ['/d', '/s', '/c', `"${command}"`], {
    cwd: keycloak, windowsHide: true, env: { ...process.env, JAVA_HOME: path.join(runtime, 'java', java.name) },
    stdio: ['ignore', 'pipe', 'pipe'], windowsVerbatimArguments: true
  });
  let tail = '';
  child.stdout.on('data', (data) => { tail = (tail + data.toString()).slice(-12_000); });
  child.stderr.on('data', (data) => { tail = (tail + data.toString()).slice(-12_000); });
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    if (child.exitCode === null) {
      await new Promise((resolve) => execFile('taskkill.exe', ['/pid', String(child.pid), '/t', '/f'],
        { windowsHide: true }, resolve));
    }
    await fs.unlink(importFile).catch(() => {});
  };
  try {
    const deadline = Date.now() + 150_000;
    while (Date.now() < deadline) {
      if (child.exitCode !== null) throw new Error('Identity process exited before discovery');
      try {
        const response = await fetch(`${issuer}/.well-known/openid-configuration`, { signal: AbortSignal.timeout(2000) });
        if (response.ok) return { issuer, clientId, password, close };
      } catch {}
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
    throw new Error('Real Keycloak discovery timed out');
  } catch (error) {
    await close();
    throw new Error(`${error.message}\n${tail}`);
  }
}

module.exports = { startIdentity };
