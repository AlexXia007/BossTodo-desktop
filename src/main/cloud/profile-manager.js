const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const LOCAL_PROFILE_ID = 'local';
const PERSONALIZATION_DEFAULTS = Object.freeze({
  version: 1,
  cloudVersion: 0,
  pending: false,
  conflict: false,
  updatedAt: null,
  fields: { preferredName: '', personalInfo: '', schedulingHabits: '', assistantSettings: '' }
});

function profileIdFor(identity) {
  return crypto.createHash('sha256')
    .update(JSON.stringify([identity.serverUrl, identity.issuer, identity.subject, identity.spaceId])).digest('hex');
}

class ProfileManager {
  constructor(userDataDir) {
    this.root = path.resolve(userDataDir);
    this.registryPath = path.join(this.root, 'cloud-profiles.json');
    this.workspacesRoot = path.join(this.root, 'accounts');
    this.state = { version: 2, activeId: LOCAL_PROFILE_ID, profiles: {} };
  }

  workspacePath(id = this.state.activeId) {
    const value = id === LOCAL_PROFILE_ID ? 'guest' : String(id || '');
    if (!/^(guest|[a-f0-9]{64})$/.test(value)) throw new Error('账号资料目录标识无效');
    return path.join(this.workspacesRoot, value);
  }

  dbPath(id = this.state.activeId) {
    return path.join(this.workspacePath(id), 'bosstodo-v2.db');
  }

  personalizationPath(id = this.state.activeId) {
    return path.join(this.workspacePath(id), 'secretary-personalization.json');
  }

  async readUserAddress(id = this.state.activeId) {
    const file = path.join(this.workspacePath(id), 'user-address.json');
    try {
      const { address } = JSON.parse(await fs.readFile(file, 'utf8'));
      return typeof address === 'string' && address.trim() ? address.trim() : '老板';
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return '老板';
    }
  }

  async saveUserAddress(id, input) {
    if (id !== this.state.activeId) throw new Error('当前账号已变化，请重新读取用户称呼');
    if (typeof input !== 'string' || input.trim().length > 24 || /[\r\n\t]/.test(input)) {
      throw new Error('用户称呼限一行，最多 24 个字符');
    }
    const file = path.join(this.workspacePath(id), 'user-address.json');
    const temporary = `${file}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify({ address: input.trim() || '老板' }), { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      await fs.rename(temporary, file);
    } finally {
      await fs.unlink(temporary).catch(error => { if (error.code !== 'ENOENT') throw error; });
    }
    return this.readUserAddress(id);
  }

  async readPersonalization(id = this.state.activeId) {
    const filename = this.personalizationPath(id);
    try {
      const value = JSON.parse(await fs.readFile(filename, 'utf8'));
      const fields = value?.fields && typeof value.fields === 'object' ? value.fields : {};
      return {
        ...PERSONALIZATION_DEFAULTS,
        ...value,
        cloudVersion: Number.isSafeInteger(Number(value.cloudVersion)) ? Number(value.cloudVersion) : 0,
        pending: Boolean(value.pending),
        conflict: Boolean(value.conflict),
        fields: {
          preferredName: String(fields.preferredName || ''),
          personalInfo: String(fields.personalInfo || ''),
          schedulingHabits: String(fields.schedulingHabits || ''),
          assistantSettings: String(fields.assistantSettings || '')
        }
      };
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      return JSON.parse(JSON.stringify(PERSONALIZATION_DEFAULTS));
    }
  }

  async writePersonalization(id = this.state.activeId, value = {}) {
    const current = await this.readPersonalization(id);
    const next = {
      ...current,
      ...value,
      fields: { ...current.fields, ...(value.fields || {}) }
    };
    const filename = this.personalizationPath(id);
    const temporary = `${filename}.${crypto.randomUUID()}.tmp`;
    await fs.writeFile(temporary, JSON.stringify(next, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try { await fs.rename(temporary, filename); } finally {
      await fs.unlink(temporary).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    }
    return next;
  }

  bindingMatchesProfile(binding, profile) {
    return Boolean(binding
      && binding.server_url === profile.serverUrl
      && binding.issuer === profile.issuer
      && binding.subject === profile.subject
      && binding.account_id === profile.accountId
      && binding.space_id === profile.spaceId
      && binding.device_id === profile.deviceId);
  }

  async initialize() {
    await fs.mkdir(path.join(this.root, 'backups'), { recursive: true });
    await fs.mkdir(this.workspacePath(LOCAL_PROFILE_ID), { recursive: true });
    let loaded = null;
    try {
      loaded = JSON.parse(await fs.readFile(this.registryPath, 'utf8'));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    if (loaded) {
      if (!loaded.profiles || typeof loaded.profiles !== 'object') throw new Error('资料库索引格式无效');
      this.state = {
        version: 2,
        activeId: loaded.activeId || LOCAL_PROFILE_ID,
        profiles: loaded.profiles
      };
      if (this.state.activeId !== LOCAL_PROFILE_ID && !this.state.profiles[this.state.activeId]) {
        this.state.activeId = LOCAL_PROFILE_ID;
      }
      for (const [id, profile] of Object.entries(this.state.profiles)) {
        if (profileIdFor(profile) !== id) throw new Error('账号索引校验失败');
      }
    }
    await this.save();
  }

  async save() {
    const temporary = `${this.registryPath}.${crypto.randomUUID()}.tmp`;
    try {
      await fs.writeFile(temporary, JSON.stringify(this.state, null, 2), { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await fs.rename(temporary, this.registryPath);
    } finally {
      await fs.unlink(temporary).catch((error) => { if (error.code !== 'ENOENT') throw error; });
    }
  }

  async remember(session) {
    if (typeof session?.accountId !== 'string' || !session.accountId.trim()) {
      throw new Error('云端账号缺少账号标识');
    }
    const id = profileIdFor(session);
    await fs.mkdir(this.workspacePath(id), { recursive: true });
    const existing = this.state.profiles[id] || {};
    this.state.profiles = {
      ...this.state.profiles,
      [id]: {
        ...existing, id, serverUrl: session.serverUrl, issuer: session.issuer, subject: session.subject,
        accountId: session.accountId,
        spaceId: session.spaceId, email: session.email, username: session.username || existing.username || '',
        displayName: session.displayName || existing.displayName || '',
        avatarUrl: session.avatarUrl || existing.avatarUrl || '',
        phone: session.phone || existing.phone || '',
        timezone: session.timezone || existing.timezone || 'Asia/Shanghai',
        region: session.region,
        serviceName: session.serviceName, deviceId: existing.deviceId || crypto.randomUUID(),
        initialized: Boolean(existing.initialized)
      }
    };
    await this.save();
    return this.state.profiles[id];
  }

  async setRemindersBlocked(id, blocked) {
    const profile = this.state.profiles[id];
    if (!profile) throw new Error('账号不存在');
    const previous = profile.remindersBlocked;
    profile.remindersBlocked = Boolean(blocked);
    try { await this.save(); } catch (error) {
      profile.remindersBlocked = previous;
      throw error;
    }
  }

  async backup(repository, name = 'backup') {
    const folder = path.join(this.root, 'backups');
    await fs.mkdir(folder, { recursive: true });
    const filename = path.join(folder, `${name}-${Date.now()}-${crypto.randomUUID()}.db`);
    await repository.transactionTail;
    await new Promise((resolve, reject) => {
      const backup = repository.db.getDatabaseInstance().backup(filename);
      backup.step(-1, (error) => {
        backup.finish((finishError) => error || finishError ? reject(error || finishError) : resolve());
      });
    });
    return filename;
  }

  async initializeAccount(id, { repository, restoreGeneration = 0 }) {
    const profile = this.state.profiles[id];
    if (!profile) throw new Error('请先登录此账号');
    if (!repository) throw new Error('当前资料库不可用');

    const binding = await repository.sync.binding();
    if (binding) {
      if (!this.bindingMatchesProfile(binding, profile)) {
        throw new Error('当前这份任务已连接其他账号，不能切换到另一套账号资料');
      }
      await repository.sync.refreshAccountIdentity({
        serverUrl: profile.serverUrl, accountId: profile.accountId, issuer: profile.issuer,
        subject: profile.subject, spaceId: profile.spaceId, deviceId: profile.deviceId,
        profile: {
          username: profile.username,
          displayName: profile.displayName,
          avatarUrl: profile.avatarUrl,
          phone: profile.phone,
          email: profile.email,
          timezone: profile.timezone
        }
      });
      await this.recordInitialized(id);
      return;
    }

    await repository.sync.bind({
      serverUrl: profile.serverUrl, accountId: profile.accountId, issuer: profile.issuer, subject: profile.subject,
      spaceId: profile.spaceId, deviceId: profile.deviceId, restoreGeneration,
      profile: {
        username: profile.username,
        displayName: profile.displayName,
        avatarUrl: profile.avatarUrl,
        phone: profile.phone,
        email: profile.email,
        timezone: profile.timezone
      }
    }, { consent: true, uploadExisting: false });
    await this.recordInitialized(id);
  }

  async recordInitialized(id) {
    const previous = this.state.profiles[id];
    const previousActiveId = this.state.activeId;
    this.state.profiles[id] = { ...previous, initialized: true, consentAt: new Date().toISOString() };
    this.state.activeId = id;
    try { await this.save(); } catch (error) {
      this.state.profiles[id] = previous;
      this.state.activeId = previousActiveId;
      throw error;
    }
  }

  publicProfiles() {
    return Object.values(this.state.profiles).map(({ subject, issuer, ...profile }) => profile);
  }
}

module.exports = { ProfileManager, profileIdFor, LOCAL_PROFILE_ID };
