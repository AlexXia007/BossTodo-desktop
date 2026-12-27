const crypto = require('node:crypto');
const os = require('node:os');
const SyncClient = require('../../infrastructure/sync/sync-client');
const CloudRecoveryController = require('./cloud-recovery-controller');
const { requireSync } = require('../../shared/sync-contract');
const { profileIdFor, LOCAL_PROFILE_ID } = require('./profile-manager');
const { trustedUrl } = require('./oidc-login');

class CloudController {
  constructor({ profiles, vault, login, getRepository, runExclusive, switchWorkspace = async () => {},
    onIdentityChanged = () => {}, onState, onChanged,
    onReminderPolicyChanged = async () => {}, defaultServerUrl = '', getNetworkOnline = () => true,
    getClientTelemetry = () => null }) {
    Object.assign(this, { profiles, vault, login, getRepository, runExclusive, onIdentityChanged,
      switchWorkspace, onState, onChanged, onReminderPolicyChanged, defaultServerUrl, getNetworkOnline, getClientTelemetry });
    this.sessions = new Map();
    this.refreshing = new Map();
    this.sessionEpochs = new Map();
    this.conflictPreviews = new Map();
    this.engine = null;
    this.selectedId = null;
    this.busy = false;
    this.loggingIn = false;
    this.error = '';
    this.accountConnected = false;
    this.recovery = new CloudRecoveryController(this);
  }

  async initialize() {
    for (const profile of Object.values(this.profiles.state.profiles)) {
      try {
        const session = await this.vault.load(profile.id);
        if (session && profileIdFor(session) === profile.id) this.sessions.set(profile.id, session);
      } catch { /* A locked system vault must not prevent opening local data. */ }
    }
    const binding = await this.getRepository().sync.binding();
    const connected = binding && Object.values(this.profiles.state.profiles)
      .find((profile) => this.profiles.bindingMatchesProfile(binding, profile));
    if (connected) {
      this.profiles.state.activeId = connected.id;
      await this.profiles.save();
    } else if (!binding) {
      this.profiles.state.activeId = LOCAL_PROFILE_ID;
      await this.profiles.save();
    }
    this.accountConnected = Boolean(connected?.initialized);
    // Resume a first login that already passed authentication and device
    // registration but was interrupted before the local binding committed.
    // Never import the guest workspace or choose between multiple accounts.
    if (!binding && this.getNetworkOnline()) {
      const pending = Object.values(this.profiles.state.profiles).filter(profile =>
        !profile.initialized && profile.remindersBlocked === false && this.sessions.has(profile.id));
      if (pending.length === 1) {
        try {
          await this.switchWorkspace(pending[0].id);
          await this.connectAccount(pending[0].id);
        } catch (error) {
          await this.engine?.stop();
          this.engine = null;
          this.accountConnected = false;
          await this.switchWorkspace(LOCAL_PROFILE_ID);
          this.error = error.message || '账号连接未完成，请重新登录';
        }
      }
    }
    await this.startEngine();
    this.emit();
  }

  accessState() {
    const id = this.profiles.state.activeId;
    if (id === LOCAL_PROFILE_ID) {
      return { allowed: true, reason: this.getNetworkOnline() ? 'guest' : 'offline', guest: true };
    }
    const profile = this.profiles.state.profiles[id];
    if (!this.accountConnected || !profile?.initialized) return { allowed: false, reason: 'first_login' };
    // A cached session permits offline work. Explicit logout/revocation does not.
    if (!this.sessions.has(id) || profile.remindersBlocked || this.engine?.state?.phase === 'signed_out') {
      return { allowed: false, reason: 'signed_out' };
    }
    return { allowed: true, reason: this.getNetworkOnline() ? 'signed_in' : 'offline' };
  }

  assertAccountAccess() {
    requireSync(this.accessState().allowed, 'LOGIN_REQUIRED', '请先登录当前账号，再查看或修改事项；已登录后断网仍可使用');
  }

  async agentConnection() {
    this.assertAccountAccess();
    const profile = this.profiles.state.profiles[this.profiles.state.activeId];
    requireSync(profile && this.sessions.has(profile.id), 'LOGIN_REQUIRED', '请先登录当前账号，再连接 Agent');
    const metadata = await this.login.json(`${profile.serverUrl}/.well-known/bosstodo`);
    requireSync(metadata.agentTransport === 'mcp' && typeof metadata.mcpUrl === 'string',
      'MCP_UNAVAILABLE', '当前云服务尚未提供 MCP 接口，请更新云端服务');
    const mcpUrl = trustedUrl(metadata.mcpUrl, { allowLoopback: this.login.allowLoopback });
    return {
      mcpUrl: mcpUrl.href,
      account: profile.email || profile.displayName || profile.username,
      skills: metadata.agentSkills || null
    };
  }

  async agentList() {
    this.assertAccountAccess();
    const id = this.profiles.state.activeId;
    requireSync(id && id !== LOCAL_PROFILE_ID, 'LOGIN_REQUIRED', '请先登录当前账号');
    const result = await this.accountRequest(id, '/v1/agents');
    return { agents: Array.isArray(result?.agents) ? result.agents : [] };
  }

  async agentPairingCreate(input = {}) {
    return this.action(async () => {
      this.assertAccountAccess();
      const id = this.profiles.state.activeId;
      requireSync(id && id !== LOCAL_PROFILE_ID, 'LOGIN_REQUIRED', '请先登录当前账号');
      const scopes = Array.isArray(input.scopes) ? [...new Set(input.scopes.map(String))] : [];
      requireSync(scopes.length > 0 && scopes.length <= 20, 'INVALID_GRANT', '至少选择一项 Agent 权限');
      const agentId = input.agentId ? String(input.agentId) : undefined;
      requireSync(!agentId || /^[a-f0-9-]{36}$/.test(agentId), 'AGENT_NOT_FOUND', '请选择要重新配对的助手');
      return this.accountRequest(id, '/v1/agent-pairings', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ agentId, scopes })
      });
    });
  }

  async agentPairingStatus(pairingId) {
    this.assertAccountAccess();
    const id = this.profiles.state.activeId;
    requireSync(id && id !== LOCAL_PROFILE_ID && /^[a-f0-9-]{36}$/.test(pairingId || ''),
      'PAIRING_NOT_FOUND', '请重新发起配对');
    return this.accountRequest(id, `/v1/agent-pairings/${encodeURIComponent(pairingId)}`);
  }

  async agentPairingCancel(pairingId) {
    this.assertAccountAccess();
    const id = this.profiles.state.activeId;
    requireSync(id && id !== LOCAL_PROFILE_ID && /^[a-f0-9-]{36}$/.test(pairingId || ''),
      'PAIRING_NOT_FOUND', '请重新发起配对');
    return this.accountRequest(id, `/v1/agent-pairings/${encodeURIComponent(pairingId)}`, { method: 'DELETE' });
  }

  async agentUpdate(agentId, input = {}) {
    return this.action(async () => {
      this.assertAccountAccess();
      const id = this.profiles.state.activeId;
      requireSync(id && id !== LOCAL_PROFILE_ID && /^[a-f0-9-]{36}$/.test(agentId || ''),
        'AGENT_NOT_FOUND', '请选择要管理的 AI 助手');
      const scopes = Array.isArray(input.scopes) ? [...new Set(input.scopes.map(String))] : [];
      requireSync(scopes.length > 0 && scopes.length <= 20, 'INVALID_GRANT', '至少选择一项访问权限');
      return this.accountRequest(id, `/v1/agents/${encodeURIComponent(agentId)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scopes })
      });
    });
  }

  async agentRevoke(agentId) {
    return this.action(async () => {
      this.assertAccountAccess();
      const id = this.profiles.state.activeId;
      requireSync(id && id !== LOCAL_PROFILE_ID, 'LOGIN_REQUIRED', '请先登录当前账号');
      requireSync(typeof agentId === 'string' && agentId.trim(), 'AGENT_NOT_FOUND', '请选择要撤销的 Agent Key');
      return this.accountRequest(id, `/v1/agents/${encodeURIComponent(agentId)}`, { method: 'DELETE' });
    });
  }

  async agentRename(agentId, name) {
    return this.action(async () => {
      this.assertAccountAccess();
      const id = this.profiles.state.activeId;
      requireSync(id && id !== LOCAL_PROFILE_ID, 'LOGIN_REQUIRED', '请先登录当前账号');
      requireSync(typeof agentId === 'string' && agentId.trim(), 'AGENT_NOT_FOUND', '请选择要修改的 Agent 连接');
      requireSync(typeof name === 'string' && name.trim() && name.trim().length <= 100, 'INVALID_AGENT_NAME', '请填写 Agent 名称（不超过 100 个字）');
      return this.accountRequest(id, `/v1/agents/${encodeURIComponent(agentId)}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim() })
      });
    });
  }

  async accountProfile() {
    this.assertAccountAccess();
    const id = this.profiles.state.activeId;
    requireSync(id && id !== LOCAL_PROFILE_ID, 'LOGIN_REQUIRED', '请先登录当前账号');
    const result = await this.accountRequest(id, '/v1/account/profile');
    return this.mapAccountProfileRow(result);
  }

  mapAccountProfileRow(row) {
    return {
      accountId: row.account_id,
      username: row.username,
      displayName: row.display_name,
      avatarUrl: row.avatar_url,
      phone: row.phone,
      email: row.email,
      timezone: row.timezone,
      emailVerifiedAt: row.email_verified_at,
      phoneVerifiedAt: row.phone_verified_at,
      createdAt: row.created_at,
      updatedAt: row.updated_at
    };
  }

  async personalization() {
    const id = this.profiles.state.activeId;
    const local = await this.profiles.readPersonalization(id);
    if (id === LOCAL_PROFILE_ID || !this.accountConnected || !this.sessions.has(id) || !this.getNetworkOnline()) {
      return { ...local, syncState: local.pending ? 'pending' : 'local' };
    }
    return this.syncPersonalization();
  }

  async syncPersonalization() {
    const id = this.profiles.state.activeId;
    const local = await this.profiles.readPersonalization(id);
    if (id === LOCAL_PROFILE_ID || !this.accountConnected || !this.sessions.has(id)) return local;
    const cloud = await this.accountRequest(id, '/v1/account/personalization');
    if (local.pending) {
      if (Number(cloud.version) !== Number(local.cloudVersion)) {
        const conflict = await this.profiles.writePersonalization(id, { conflict: true });
        return { ...conflict, syncState: 'conflict', cloud };
      }
      const pushed = await this.accountRequest(id, '/v1/account/personalization', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields: local.fields, expectedVersion: local.cloudVersion })
      });
      const saved = await this.profiles.writePersonalization(id, {
        fields: pushed.fields, cloudVersion: Number(pushed.version), pending: false, conflict: false,
        updatedAt: pushed.updatedAt || null
      });
      return { ...saved, syncState: 'synced' };
    }
    const saved = await this.profiles.writePersonalization(id, {
      fields: cloud.fields || {}, cloudVersion: Number(cloud.version) || 0,
      pending: false, conflict: false, updatedAt: cloud.updatedAt || null
    });
    return { ...saved, syncState: 'synced' };
  }

  async savePersonalization(input = {}) {
    return this.action(async () => {
      const id = this.profiles.state.activeId;
      const current = await this.profiles.readPersonalization(id);
      const fields = {
        preferredName: String(input.preferredName ?? '').trim(),
        personalInfo: String(input.personalInfo ?? '').trim(),
        schedulingHabits: String(input.schedulingHabits ?? '').trim(),
        assistantSettings: String(input.assistantSettings ?? '').trim()
      };
      requireSync(!/[\r\n\t\x00-\x1f\x7f]/.test(fields.preferredName), 'INVALID_PERSONALIZATION', '秘书称呼只能填写一行');
      const limits = { preferredName: 24, personalInfo: 1200, schedulingHabits: 1600, assistantSettings: 1600 };
      for (const [key, limit] of Object.entries(limits)) requireSync(fields[key].length <= limit, 'PERSONALIZATION_TOO_LONG', `${key} 不能超过 ${limit} 字`);
      await this.profiles.writePersonalization(id, { fields, pending: true, conflict: false });
      if (id === LOCAL_PROFILE_ID || !this.accountConnected || !this.sessions.has(id) || !this.getNetworkOnline()) {
        return { ...(await this.profiles.readPersonalization(id)), syncState: 'pending' };
      }
      const saved = await this.accountRequest(id, '/v1/account/personalization', {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fields, expectedVersion: current.cloudVersion })
      });
      const result = await this.profiles.writePersonalization(id, {
        fields: saved.fields, cloudVersion: Number(saved.version), pending: false, conflict: false,
        updatedAt: saved.updatedAt || null
      });
      this.emit();
      return { ...result, syncState: 'synced' };
    });
  }

  async updateAccountProfile(input = {}) {
    return this.action(async () => {
      this.assertAccountAccess();
      const id = this.profiles.state.activeId;
      requireSync(id && id !== LOCAL_PROFILE_ID, 'LOGIN_REQUIRED', '请先登录当前账号');
      const displayName = String(input.displayName || '').trim();
      const email = String(input.email || '').trim();
      const phone = String(input.phone || '').trim();
      requireSync(displayName.length <= 120, 'INVALID_PROFILE', '昵称不能超过 120 个字');
      requireSync(email.length <= 254 && (!email || /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)),
        'INVALID_PROFILE', '请输入有效的邮箱地址');
      requireSync(phone.length <= 32 && /^[0-9+()\-\s]*$/.test(phone), 'INVALID_PROFILE', '手机号格式无效');
      const profile = await this.accountRequest(id, '/v1/account/profile', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ displayName, email, phone, ...(input.currentPassword ? { currentPassword: String(input.currentPassword) } : {}) })
      });
      const normalized = this.mapAccountProfileRow(profile);
      const cached = this.profiles.state.profiles[id];
      if (cached) {
        cached.displayName = normalized.displayName ?? displayName;
        cached.email = normalized.email ?? cached.email;
        cached.phone = normalized.phone ?? '';
        await this.profiles.save();
      }
      this.emit();
      return normalized;
    });
  }

  async updatePassword(input = {}) {
    return this.action(async () => {
      this.assertAccountAccess();
      const id = this.profiles.state.activeId;
      requireSync(id && id !== LOCAL_PROFILE_ID, 'LOGIN_REQUIRED', '请先登录当前账号');
      const currentPassword = String(input.currentPassword || '');
      const newPassword = String(input.newPassword || '');
      const confirmation = String(input.confirmation || '');
      requireSync(currentPassword && newPassword && confirmation, 'INVALID_PASSWORD', '请完整填写密码');
      requireSync(newPassword.length >= 8 && newPassword.length <= 128, 'INVALID_PASSWORD', '新密码长度应为 8 到 128 位');
      requireSync(newPassword === confirmation, 'INVALID_PASSWORD', '两次输入的新密码不一致');
      const result = await this.accountRequest(id, '/v1/account/password', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ currentPassword, newPassword, confirmation })
      });
      this.emit();
      return result;
    });
  }

  async state() {
    const repository = this.getRepository();
    const pending = (await repository.sync.pending(1000)).length;
    const activeProfile = this.profiles.state.profiles[this.profiles.state.activeId];
    const access = this.accessState();
    return {
      activeId: this.profiles.state.activeId,
      access,
      selectedId: this.selectedId,
      defaultServerUrl: this.defaultServerUrl,
      busy: this.busy, loggingIn: this.loggingIn, error: this.error,
      // The desktop has one active account binding. Do not expose historical
      // profile entries to the renderer as a multi-account switcher.
      profiles: (activeProfile ? [activeProfile] : []).map((profile) => ({
        ...profile,
        serverUrl: profile.serverUrl,
        serviceName: 'BossTodo Cloud',
        // A cached session is not enough to present the account as signed in:
        // a rejected token or revoked device must immediately gate account UI.
        signedIn: Boolean(access.allowed && !access.guest && this.sessions.has(profile.id))
      })),
      sync: this.engine ? {
        ...this.engine.state,
        pending,
        recoveryRequired: Boolean((await repository.sync.binding())?.recovery_required)
      } : {
        phase: this.profiles.state.activeId === LOCAL_PROFILE_ID
          ? 'unbound'
          : (this.sessions.has(this.profiles.state.activeId) ? 'error' : 'signed_out'),
        pending,
        online: this.getNetworkOnline(),
        recoveryRequired: Boolean((await repository.sync.binding())?.recovery_required)
      },
      conflictCount: (await repository.sync.conflicts()).length,
      reminderSettings: await repository.sync.reminderPolicy()
    };
  }

  emit() {
    this.state().then((state) => this.onState?.(state)).catch(() => {});
  }

  async action(operation) {
    requireSync(!this.busy, 'ACCOUNT_BUSY', '账号操作进行中，请稍候');
    this.busy = true;
    this.error = '';
    this.emit();
    try {
      const result = await operation();
      return result;
    } catch (error) {
      this.error = error.message || '账号操作未完成';
      throw error;
    } finally {
      this.busy = false;
      this.emit();
    }
  }

  async signIn(serverUrl) {
    return this.action(async () => {
      this.loggingIn = true;
      this.emit();
      try {
        this.vault.assertAvailable();
        const session = await this.login.login(serverUrl);
        const candidateId = profileIdFor(session);
        const profile = await this.profiles.remember(session);
        await this.refreshing.get(profile.id)?.catch(() => {});
        this.sessionEpochs.set(profile.id, (this.sessionEpochs.get(profile.id) || 0) + 1);
        await this.vault.save(profile.id, session);
        this.sessions.set(profile.id, session);
        this.selectedId = profile.id;
        if (this.profiles.state.activeId !== candidateId) {
          await this.engine?.stop();
          this.engine = null;
          this.accountConnected = false;
          await this.switchWorkspace(candidateId);
        }
        await this.connectAccount(profile.id);
        return { profileId: profile.id };
      } finally {
        this.loggingIn = false;
      }
    });
  }

  async sessionFor(id) {
    const session = this.sessions.get(id);
    if (!session) return null;
    if (session.expiresAt > Date.now() + 30_000) return session;
    if (!this.refreshing.has(id)) {
      const epoch = this.sessionEpochs.get(id) || 0;
      this.refreshing.set(id, (async () => {
        const refreshed = await this.login.refresh(session);
        requireSync((this.sessionEpochs.get(id) || 0) === epoch && this.sessions.has(id),
          'SIGNED_OUT', '账号已退出，不再保存刷新凭证');
        await this.vault.save(id, refreshed);
        requireSync((this.sessionEpochs.get(id) || 0) === epoch && this.sessions.has(id),
          'SIGNED_OUT', '账号已退出，不再使用刷新凭证');
        this.sessions.set(id, refreshed);
        return refreshed;
      })().finally(() => this.refreshing.delete(id)));
    }
    return this.refreshing.get(id);
  }

  async accountRequest(id, route, options = {}) {
    try {
      const session = await this.sessionFor(id);
      requireSync(session, 'SIGNED_OUT', '请先登录这个账号');
      return await this.login.json(`${session.serverUrl}${route}`, {
        ...options,
        headers: { ...options.headers, Authorization: `Bearer ${session.accessToken}` }
      });
    } catch (error) {
      if (id === this.profiles.state.activeId
        && ['SIGNED_OUT', 'DEVICE_UNAUTHORIZED', 'DEVICE_REVOKED'].includes(error.code)) {
        await this.getRepository().sync.blockReminderDelivery();
        await this.onReminderPolicyChanged();
      }
      throw error;
    }
  }

  async connectAccount(id) {
    const profile = this.profiles.state.profiles[id];
    requireSync(profile && this.sessions.has(id), 'SIGNED_OUT', '请先登录这个账号');
    const account = await this.accountRequest(id, '/v1/account');
    requireSync(account.accountId === profile.accountId
      && account.subject === profile.subject && account.spaceId === profile.spaceId && account.issuer === profile.issuer,
      'ACCOUNT_MISMATCH', '登录账号与云端空间不一致');
    const current = await this.profiles.remember({
      ...profile,
      accountId: account.accountId,
      username: account.profile?.username || profile.username,
      displayName: account.profile?.displayName ?? profile.displayName,
      avatarUrl: account.profile?.avatarUrl || profile.avatarUrl,
      phone: account.profile?.phone ?? profile.phone,
      timezone: account.profile?.timezone || profile.timezone
    });
    const binding = await this.getRepository().sync.binding();
    requireSync(!binding || this.profiles.bindingMatchesProfile(binding, current),
      'PROFILE_MISMATCH', '当前这份任务已连接其他账号，请先登录原账号');
    await this.register(id);
    await this.runExclusive(async () => {
      await this.profiles.initializeAccount(id, {
        repository: this.getRepository(),
        restoreGeneration: account.restoreGeneration || 0
      });
    });
    this.profiles.state.activeId = current.id;
    await this.profiles.save();
    this.accountConnected = true;
    this.onIdentityChanged(id);
    await this.startEngine();
    return { connected: true, profileId: id };
  }

  async exportAccount(id) {
    return this.action(async () => {
      const profile = this.profiles.state.profiles[id];
      requireSync(profile && this.sessions.has(id), 'SIGNED_OUT', '请先登录这个账号');
      const exportData = await this.accountRequest(id, '/v1/account/export');
      requireSync(exportData?.format === 'bosstodo-account-export-v1'
        && exportData.account?.spaceId === profile.spaceId
        && exportData.account?.issuer === profile.issuer
        && exportData.account?.subject === profile.subject,
        'ACCOUNT_MISMATCH', '导出的账号与当前资料库不一致');
      return exportData;
    });
  }

  async register(id) {
    const profile = this.profiles.state.profiles[id];
    await this.accountRequest(id, `/v1/spaces/${encodeURIComponent(profile.spaceId)}/devices`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: profile.deviceId, name: os.hostname(), reauthorize: true,
        ...(this.getClientTelemetry() || {}) })
    });
    await this.profiles.setRemindersBlocked(id, false);
  }

  async startEngine() {
    await this.engine?.stop();
    this.engine = null;
    const id = this.profiles.state.activeId;
    const profile = this.profiles.state.profiles[id];
    const binding = await this.getRepository().sync.binding();
    if (!profile?.initialized || binding?.recovery_required || !this.sessions.has(id)) return;
    this.engine = new SyncClient({
      repository: this.getRepository(),
      getSession: () => this.sessionFor(id),
      onState: () => this.emit(),
      onChanged: this.onChanged,
      onReminderPolicyChanged: this.onReminderPolicyChanged,
      getOnline: this.getNetworkOnline,
      getClientTelemetry: this.getClientTelemetry
    });
    this.engine.start();
    await this.syncPersonalization().catch(() => {});
  }

  changed() {
    // Local writes should pre-empt the periodic poll. The normal path is automatic;
    // the settings button is only a diagnostic/manual retry entry point.
    this.engine?.schedule(300, { force: true });
    this.emit();
  }

  setNetworkOnline(online) {
    this.engine?.setOnline(online);
    this.emit();
  }

  async syncNow() {
    requireSync(!this.busy, 'ACCOUNT_BUSY', '账号操作进行中，请稍候');
    const binding = await this.getRepository().sync.binding();
    requireSync(!binding?.recovery_required, 'RECOVERY_REQUIRED',
      '云端恢复版本已生成，请先完成恢复核对，不能直接继续同步');
    if (!this.engine) await this.startEngine();
    return this.engine ? this.engine.syncOnce() : { phase: 'paused' };
  }

  async withConflictClient(callback) {
    return this.action(async () => {
      const id = this.profiles.state.activeId;
      requireSync(id !== LOCAL_PROFILE_ID && this.sessions.has(id), 'SIGNED_OUT', '请登录当前账号后处理冲突');
      await this.engine?.stop();
      const client = new SyncClient({
        repository: this.getRepository(), getSession: () => this.sessionFor(id),
        onState: () => this.emit(), onChanged: this.onChanged, onReminderPolicyChanged: this.onReminderPolicyChanged,
        getOnline: this.getNetworkOnline,
        getClientTelemetry: this.getClientTelemetry
      });
      this.engine = client;
      try {
        return await callback(client, id);
      } finally {
        await client.stop();
        this.engine = null;
        await this.startEngine();
      }
    });
  }

  async previewConflict() {
    return this.withConflictClient(async (client, id) => {
      const store = this.getRepository().sync;
      requireSync(!(await store.resolution()), 'RESOLUTION_PENDING', '上一次处理等待云端确认，请先点击立即同步');
      const conflict = (await store.conflicts())[0];
      requireSync(conflict, 'CONFLICT_NOT_FOUND', '当前没有待处理冲突');
      const value = await client.previewConflict(conflict.operationId);
      const previewId = crypto.randomUUID();
      this.conflictPreviews.clear();
      this.conflictPreviews.set(previewId, {
        profileId: id, operationId: value.operationId, revision: value.revision, expiresAt: Date.now() + 600_000
      });
      return { ...value, previewId, laterChanges: Math.max(0, (await store.pending(1000)).length - 1) };
    });
  }

  async resolveConflict({ previewId, choices, removeRelations = [], referenceChoices = [], stateChoices = [], orderingChoices = [] }) {
    return this.withConflictClient(async (client, id) => {
      const preview = this.conflictPreviews.get(previewId);
      requireSync(preview?.profileId === id && preview.expiresAt > Date.now(),
        'PREVIEW_CHANGED', '预览已过期或登录账号已变化，请重新查看差异');
      requireSync(!preview.selectedChoices || JSON.stringify(preview.selectedChoices) === JSON.stringify(choices),
        'PREVIEW_CHANGED', '内容选择已变化，请重新检查关系');
      requireSync(!preview.selectedReferenceChoices?.length
        || JSON.stringify(preview.selectedReferenceChoices) === JSON.stringify(referenceChoices),
      'PREVIEW_CHANGED', '关联恢复选择已变化，请重新检查关系');
      requireSync(!preview.selectedRemoveRelations?.length
        || JSON.stringify(preview.selectedRemoveRelations) === JSON.stringify(removeRelations),
      'PREVIEW_CHANGED', '关系选择已变化，请重新核对');
      requireSync(!preview.selectedOrderingChoices?.length
        || JSON.stringify(preview.selectedOrderingChoices) === JSON.stringify(orderingChoices),
      'PREVIEW_CHANGED', '任务顺序选择已变化，请重新核对');
      requireSync(!preview.selectedStateChoices?.length
        || JSON.stringify(preview.selectedStateChoices) === JSON.stringify(stateChoices),
      'PREVIEW_CHANGED', '事项状态选择已变化，请重新核对');
      const request = {
        operationId: preview.operationId, resolutionId: crypto.randomUUID(),
        revision: preview.revision, choices, removeRelations, referenceChoices, stateChoices, orderingChoices
      };
      await this.getRepository().sync.stageResolution(request);
      this.conflictPreviews.delete(previewId);
      const state = await client.syncOnce();
      if (client.conflictReview) {
        const nextPreviewId = crypto.randomUUID();
        this.conflictPreviews.set(nextPreviewId, {
          profileId: id, operationId: preview.operationId, revision: preview.revision,
          selectedChoices: choices, selectedReferenceChoices: referenceChoices,
          selectedRemoveRelations: removeRelations, selectedOrderingChoices: orderingChoices, selectedStateChoices: stateChoices,
          expiresAt: Date.now() + 600_000
        });
        return { phase: 'review', preview: { ...client.conflictReview, previewId: nextPreviewId,
          laterChanges: Math.max(0, (await this.getRepository().sync.pending(1000)).length - 1) } };
      }
      if (state.phase === 'error' || state.phase === 'signed_out') {
        const message = {
          SYNC_HISTORY_CHANGED: '云端历史与这台电脑不一致，本地资料与选择已保留，请先核对恢复方案，不要清空资料',
          HISTORY_PROOF_REQUIRED: '此资料库缺少同步历史凭据，请核对升级方案，不要删除本地资料',
          CLIENT_VERSION: '当前客户端版本过低，请更新 BossTodo 后再同步',
          MISSING_CAPABILITY: '云端缺少当前同步所需能力，已停止同步，本地修改已保留',
          CAPABILITY_LIMIT: '云端同步限制不兼容，已停止同步，请更新客户端或服务端',
          INVALID_CAPABILITIES: '云端能力信息无效，已停止同步，本地修改已保留',
          CONFLICT_PREVIEW_CHANGED: '云端资料又有更新，请刷新差异后重新选择',
          INVALID_REFERENCE: '这些选择会使关联事项缺失，请刷新后重新核对整组选择',
          INVALID_SCHEDULE: '事项时间段无效，请刷新后重新核对开始和结束时间',
          INVALID_REMINDER_TIME: '事项时间与相对提醒不一致，请刷新后一起核对时间和提醒的保留方案',
          DEPENDENCY_CYCLE: '这些选择会使任务形成循环依赖，请刷新后重新核对整组选择',
          INVALID_STRUCTURE_CHOICE: '这条关系已变化，请刷新差异后重新选择',
          INVALID_REFERENCE_CHOICE: '关联资料的处理选择不一致，请刷新后重新核对',
          REFERENCE_REPAIR_TOO_LARGE: '关联恢复资料过大，本机修改已保留，请先单独恢复关联资料',
          TASK_STATE_CONFLICT: '主事项与子事项状态仍不一致，请刷新后重新核对',
          INVALID_TASK_STATE_CHOICE: '事项状态处理选择已变化，请刷新后重新核对',
          TASK_STATE_REPAIR_TOO_LARGE: '状态调整涉及的资料过多，本机修改已保留，请先单独处理相关事项',
          ORDERING_CONFLICT: '任务顺序同时被修改，请刷新后重新核对',
          INVALID_ORDERING_CHOICE: '任务顺序选择已变化，请刷新后重新核对',
          INCOMPLETE_ORDERING_RESOLUTION: '请为每组任务顺序选择保留方案',
          ORDERING_REPAIR_TOO_LARGE: '任务顺序调整涉及的资料过多，请先拆分操作'
        }[state.errorCode] || '处理尚未完成，本地修改和选择已保留。请重新登录或重试同步。';
        throw new Error(message);
      }
      return { phase: state.phase };
    });
  }

  async signOut(id) {
    return this.action(async () => {
      const session = this.sessions.get(id);
      if (this.profiles.state.activeId === id) {
        await this.engine?.stop();
        this.engine = null;
      }
      await this.profiles.setRemindersBlocked(id, true);
      this.sessionEpochs.set(id, (this.sessionEpochs.get(id) || 0) + 1);
      this.sessions.delete(id);
      // Invalidate the session before waiting for an in-flight refresh. The
      // refresh promise must observe the new epoch and reject instead of
      // restoring credentials after sign-out.
      await this.refreshing.get(id)?.catch(() => {});
      this.sessions.delete(id);
      await this.vault.remove(id);
      if (this.profiles.state.activeId === id) {
        this.accountConnected = false;
        await this.switchWorkspace(LOCAL_PROFILE_ID);
      }
      return session ? this.login.logout(session) : { cloudRevoked: false, identityRevoked: false };
    });
  }

  async switchToLogin(id) {
    return this.action(async () => {
      requireSync(id === this.profiles.state.activeId && id !== LOCAL_PROFILE_ID,
        'PROFILE_CHANGED', '当前账号已变化，请重新读取账号状态');
      await this.engine?.stop();
      this.engine = null;
      await this.profiles.setRemindersBlocked(id, true);
      this.accountConnected = false;
      await this.switchWorkspace(LOCAL_PROFILE_ID);
      return { switchedToGuest: true };
    });
  }

  async deletionStatus(id) {
    const profile = this.profiles.state.profiles[id];
    requireSync(profile, 'PROFILE_NOT_FOUND', '账号不存在');
    return this.accountRequest(id, '/v1/account/deletion');
  }

  async requestDeletion(id, confirmation) {
    return this.action(async () => {
      const profile = this.profiles.state.profiles[id];
      requireSync(profile, 'PROFILE_NOT_FOUND', '账号不存在');
      const requestId = crypto.randomUUID().replace(/-/g, '');
      const result = await this.accountRequest(id, '/v1/account/deletion', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ requestId, confirmation })
      });
      await this.profiles.setRemindersBlocked(id, true);
      this.sessions.delete(id);
      await this.vault.remove(id);
      if (this.profiles.state.activeId === id) {
        await this.engine?.stop();
        this.engine = null;
        this.onIdentityChanged(id);
      }
      return result;
    });
  }

  async cancelDeletion(id, confirmation) {
    return this.action(async () => {
      const profile = this.profiles.state.profiles[id];
      requireSync(profile, 'PROFILE_NOT_FOUND', '账号不存在');
      const result = await this.accountRequest(id, '/v1/account/deletion/cancel', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ confirmation })
      });
      await this.register(id);
      await this.profiles.setRemindersBlocked(id, false);
      return result;
    });
  }

  async devices(id) {
    const profile = this.profiles.state.profiles[id];
    requireSync(profile, 'PROFILE_NOT_FOUND', '账号不存在');
    return this.accountRequest(id, `/v1/spaces/${encodeURIComponent(profile.spaceId)}/devices`);
  }

  async reminderSettings(id) {
    return this.action(async () => {
      requireSync(id === this.profiles.state.activeId && id !== LOCAL_PROFILE_ID,
        'PROFILE_CHANGED', '当前账号已变化，请重新打开提醒设备设置');
      const profile = this.profiles.state.profiles[id];
      const route = `/v1/spaces/${encodeURIComponent(profile.spaceId)}/reminder-policy`;
      const policy = await this.accountRequest(id, route, { headers: { 'X-Device-Id': profile.deviceId } });
      const devices = await this.devices(id);
      if (await this.getRepository().sync.saveReminderPolicy(policy)) await this.onReminderPolicyChanged();
      return { policy, devices };
    });
  }

  async setReminderPolicy(id, input) {
    return this.action(async () => {
      requireSync(id === this.profiles.state.activeId && id !== LOCAL_PROFILE_ID,
        'PROFILE_CHANGED', '当前账号已变化，请重新打开提醒设备设置');
      const profile = this.profiles.state.profiles[id];
      const result = await this.accountRequest(id, `/v1/spaces/${encodeURIComponent(profile.spaceId)}/reminder-policy`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Device-Id': profile.deviceId },
        body: JSON.stringify({ mode: input.mode, deviceId: input.mode === 'all' ? null : input.deviceId,
          expectedVersion: input.expectedVersion, operationId: crypto.randomUUID() })
      });
      if (await this.getRepository().sync.saveReminderPolicy(result.policy)) await this.onReminderPolicyChanged();
      return result.policy;
    });
  }

  async revokeDevice(id, deviceId) {
    return this.action(async () => {
      const profile = this.profiles.state.profiles[id];
      requireSync(profile, 'PROFILE_NOT_FOUND', '账号不存在');
      const result = await this.accountRequest(id,
        `/v1/spaces/${encodeURIComponent(profile.spaceId)}/devices/${encodeURIComponent(deviceId)}`, { method: 'DELETE' });
      if (profile.deviceId === deviceId) {
        await this.profiles.setRemindersBlocked(id, true);
        this.sessions.delete(id);
        this.sessionEpochs.set(id, (this.sessionEpochs.get(id) || 0) + 1);
        await this.vault.remove(id);
        await this.engine?.stop();
        this.engine = null;
        if (this.profiles.state.activeId === id) {
          await this.getRepository().sync.blockReminderDelivery();
          this.onIdentityChanged(id);
          await this.onReminderPolicyChanged();
        }
      }
      return result;
    });
  }

  async dispose() {
    this.login.cancel();
    await this.recovery.dispose();
    await this.engine?.stop();
  }
}

module.exports = CloudController;
