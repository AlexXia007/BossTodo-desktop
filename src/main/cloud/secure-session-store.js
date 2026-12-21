const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

class SecureSessionStore {
  constructor(directory, safeStorage) {
    this.directory = directory;
    this.safeStorage = safeStorage;
  }

  filename(profileId) {
    if (!/^[a-f0-9]{64}$/.test(profileId)) throw new Error('账号资料标识无效');
    return path.join(this.directory, `${profileId}.bin`);
  }

  assertAvailable() {
    if (!this.safeStorage.isEncryptionAvailable()
      || this.safeStorage.getSelectedStorageBackend?.() === 'basic_text') {
      throw new Error('系统安全存储不可用，暂时不能保存登录凭证。本地资料仍可使用。');
    }
  }

  async save(profileId, session) {
    this.assertAvailable();
    await fs.mkdir(this.directory, { recursive: true });
    const target = this.filename(profileId);
    const temporary = `${target}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, this.safeStorage.encryptString(JSON.stringify(session)), { mode: 0o600, flag: 'wx' });
      await fs.rename(temporary, target);
    } finally {
      await fs.unlink(temporary).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    }
  }

  async load(profileId) {
    this.assertAvailable();
    let encrypted;
    try { encrypted = await fs.readFile(this.filename(profileId)); } catch (error) {
      if (error.code === 'ENOENT') return null;
      throw error;
    }
    try {
      return JSON.parse(this.safeStorage.decryptString(encrypted));
    } catch {
      throw new Error('无法读取此账号的安全凭证，请重新登录；本地资料未受影响。');
    }
  }

  async remove(profileId) {
    await fs.unlink(this.filename(profileId)).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  }
}

module.exports = SecureSessionStore;
