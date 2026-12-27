const crypto = require('node:crypto');
const { accountId } = require('../auth');

const fail = (code, message, statusCode = 400) => Object.assign(new Error(message), { code, statusCode });
const own = (object, key) => Object.prototype.hasOwnProperty.call(object, key);
const firstAttribute = (user, key) => {
  const value = user?.attributes?.[key];
  return Array.isArray(value) ? String(value[0] || '') : String(value || '');
};
const normalize = (kind, value) => kind === 'phone' ? value.replace(/[^\d+]/g, '') : value.trim().toLowerCase();
const isMissing = error => error?.statusCode === 404 || error?.status === 404;
const isoDate = (value, seconds = false) => {
  if (value === undefined || value === null || value === '') return null;
  const numeric = typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value));
  const date = new Date(numeric ? Number(value) * (seconds && Math.abs(Number(value)) < 1e11 ? 1000 : 1) : value);
  return Number.isFinite(date.getTime()) ? date.toISOString() : null;
};
const registrationStates = ['email_unverified', 'first_login_pending', 'ready'];

function userSort(query) {
  const fields = {
    'profile.displayName': user => user.profile.displayName || null,
    username: user => user.username || null,
    'profile.email': user => user.profile.email || null,
    createdAt: user => user.createdAt === null ? null : Date.parse(user.createdAt),
    'stats.lastSeenAt': user => user.stats.lastSeenAt === null ? null : Date.parse(user.stats.lastSeenAt)
  };
  const sort = query.sort ?? '';
  const order = query.order ?? 'asc';
  if (typeof sort !== 'string' || (sort !== '' && !own(fields, sort)) || !['asc', 'desc'].includes(order)) {
    throw fail('INVALID_QUERY', 'Invalid user sorting');
  }
  return (a, b) => {
    if (sort !== '') {
      const left = fields[sort](a), right = fields[sort](b);
      if (left === null && right !== null) return 1;
      if (right === null && left !== null) return -1;
      if (left !== null && right !== null) {
        const compared = typeof left === 'number' ? Math.sign(left - right) : left.localeCompare(right, 'en');
        if (compared) return order === 'desc' ? -compared : compared;
      }
    }
    return a.subject < b.subject ? -1 : a.subject > b.subject ? 1 : 0;
  };
}

function text(value, name, max, { empty = true } = {}) {
  if (typeof value !== 'string' || value.length > max || /[\u0000-\u001f\u007f]/.test(value)) {
    throw fail('INVALID_INPUT', `Invalid ${name}`);
  }
  const result = value.trim();
  if (!empty && !result) throw fail('INVALID_INPUT', `Missing ${name}`);
  return result;
}

function page(query = {}) {
  const integer = (value, fallback, min, max) => {
    if (value === undefined) return fallback;
    if (!/^\d+$/.test(String(value))) throw fail('INVALID_QUERY', 'Invalid pagination');
    const result = Number(value);
    if (!Number.isSafeInteger(result) || result < min || result > max) throw fail('INVALID_QUERY', 'Invalid pagination');
    return result;
  };
  const pageNumber = integer(query.page, 1, 1, 1_000_000);
  const pageSize = integer(query.pageSize ?? query.max ?? query.limit, 25, 1, 100);
  const first = query.first !== undefined || query.offset !== undefined
    ? integer(query.first ?? query.offset, 0, 0, 1_000_000) : (pageNumber - 1) * pageSize;
  const max = integer(query.max ?? query.limit ?? query.pageSize, pageSize, 1, 100);
  return {
    first, max, page: pageNumber, pageSize: pageSize,
    search: query.search === undefined ? '' : text(query.search, 'search', 200)
  };
}

function identityProfile(user = {}) {
  return {
    username: user.username || '', email: user.email || '',
    displayName: [user.firstName, user.lastName].filter(Boolean).join(' '),
    avatarUrl: firstAttribute(user, 'picture'),
    phone: firstAttribute(user, 'phone_number'),
    timezone: firstAttribute(user, 'zoneinfo') || 'Asia/Shanghai',
    emailVerified: user.emailVerified === true,
    phoneVerified: firstAttribute(user, 'phone_number_verified') === 'true',
    emailVerifiedAt: null, phoneVerifiedAt: null
  };
}

const profileColumns = `p.username, p.display_name AS "displayName", p.avatar_url AS "avatarUrl",
  p.phone, p.email AS "profileEmail", p.timezone, p.email_verified_at AS "emailVerifiedAt",
  p.phone_verified_at AS "phoneVerifiedAt", p.identity_managed_at AS "identityManagedAt"`;
const accountColumns = `a.*, ${profileColumns}, s.id AS "spaceId",
  GREATEST(d.last_seen_at, g.last_used_at) AS "lastSeenAt"`;
const accountJoins = `LEFT JOIN account_profiles p USING (account_id)
  LEFT JOIN spaces s USING (account_id)
  LEFT JOIN (SELECT account_id, max(last_seen_at) AS last_seen_at FROM devices GROUP BY account_id) d USING (account_id)
  LEFT JOIN (SELECT account_id, max(last_used_at) AS last_used_at FROM agent_authorizations GROUP BY account_id) g USING (account_id)`;

class AdminUsers {
  constructor({ store, identity, issuer, now = () => new Date() }) {
    if (!store?.pool || typeof store.scoped !== 'function' || !identity || !issuer) {
      throw new TypeError('AdminUsers requires store, identity and issuer');
    }
    this.store = store;
    this.identity = identity;
    this.issuer = issuer;
    this.now = now;
  }

  async _identityUser(subject) {
    try { return await this.identity.getUser(subject); } catch (error) {
      if (isMissing(error)) return null;
      throw error;
    }
  }

  async _registered(search = '') {
    const users = new Map();
    const expected = Number(await this.identity.countUsers({ search }));
    if (!Number.isSafeInteger(expected) || expected < 0) throw fail('IDENTITY_INVALID_RESPONSE', 'Invalid identity user count', 502);
    // Local profile changes must remain searchable even while identity claims are stale.
    for (let first = 0; ; first += 100) {
      const batch = await this.identity.listUsers({ search, first, max: 100 });
      if (!Array.isArray(batch)) throw fail('IDENTITY_INVALID_RESPONSE', 'Invalid identity user list', 502);
      let added = 0;
      for (const user of batch) {
        if (typeof user.id !== 'string' || !user.id) throw fail('IDENTITY_INVALID_RESPONSE', 'Missing identity subject', 502);
        if (!users.has(user.id)) added++;
        users.set(user.id, user);
      }
      if (batch.length < 100) break;
      if (!added) throw fail('IDENTITY_INVALID_RESPONSE', 'Identity pagination did not advance', 502);
    }
    if (users.size < expected) throw fail('IDENTITY_PAGINATION_INCOMPLETE', 'Identity user list was incomplete', 502);
    return [...users.values()];
  }

  _view(row, identity) {
    const subject = row?.subject || identity.id;
    const profile = row?.username !== null && row?.username !== undefined ? {
      username: row.username, displayName: row.displayName, avatarUrl: row.avatarUrl,
      phone: row.phone, email: row.profileEmail, timezone: row.timezone,
      emailVerified: Boolean(row.emailVerifiedAt), phoneVerified: Boolean(row.phoneVerifiedAt),
      emailVerifiedAt: isoDate(row.emailVerifiedAt), phoneVerifiedAt: isoDate(row.phoneVerifiedAt),
      identityManagedAt: isoDate(row.identityManagedAt)
    } : identityProfile(identity || {});
    const requiredActions = Array.isArray(identity?.requiredActions) ? identity.requiredActions : [];
    const emailVerified = row?.identityManagedAt || !identity ? Boolean(profile.emailVerifiedAt) : identity.emailVerified === true;
    const registrationState = !emailVerified || requiredActions.includes('VERIFY_EMAIL') ? 'email_unverified'
      : !row?.spaceId || requiredActions.length ? 'first_login_pending' : 'ready';
    return {
      id: accountId(this.issuer, subject), accountId: accountId(this.issuer, subject),
      issuer: this.issuer, subject, onboarded: Boolean(row),
      status: row?.status || (identity?.enabled === false ? 'disabled' : 'active'), registrationState,
      identityEnabled: identity ? identity.enabled !== false : null,
      identityMissing: !identity, createdAt: isoDate(identity?.createdTimestamp ?? row?.created_at),
      disabledAt: isoDate(row?.disabled_at), notificationResumeAfter: isoDate(row?.notification_resume_after),
      stats: { lastSeenAt: isoDate(row?.lastSeenAt) },
      email: profile.email || row?.email || '', username: profile.username || '',
      displayName: profile.displayName || '', profile
    };
  }

  async _resolve(id) {
    text(id, 'user id', 1024, { empty: false });
    if (/@[^\s@]+\.[^\s@]+$/.test(id)) throw fail('INVALID_USER_ID', 'Use an account id or identity subject, not an email address');
    const result = await this.store.pool.query(
      `SELECT ${accountColumns} FROM accounts a ${accountJoins}
       WHERE a.issuer=$1 AND (a.account_id=$2 OR a.subject=$2)`, [this.issuer, id]);
    if (result.rowCount > 1) throw fail('AMBIGUOUS_USER', 'Ambiguous user id', 409);
    const row = result.rows[0];
    let identity;
    if (row) identity = await this._identityUser(row.subject);
    else if (/^[a-f0-9]{64}$/.test(id)) {
      identity = (await this._registered()).find(user => accountId(this.issuer, user.id) === id);
    } else identity = await this._identityUser(id);
    if ((!row && !identity) || (row?.subject ?? identity.id) === await this.identity.managementSubject()) {
      throw fail('USER_NOT_FOUND', 'User not found', 404);
    }
    if (row && row.account_id !== accountId(this.issuer, row.subject)) {
      throw fail('ACCOUNT_ID_MISMATCH', 'Account identity does not match its issuer and subject', 409);
    }
    return { row, identity, ...this._view(row, identity) };
  }

  async list(query = {}) {
    const pagination = page(query);
    const compare = userSort(query);
    if (query.status !== undefined && !['active', 'disabled', 'deletion_pending', 'deleted'].includes(query.status)) {
      throw fail('INVALID_QUERY', 'Invalid status');
    }
    if (query.registrationState !== undefined && !registrationStates.includes(query.registrationState)) {
      throw fail('INVALID_QUERY', 'Invalid registration state');
    }
    const rows = (await this.store.pool.query(
      `SELECT ${accountColumns} FROM accounts a ${accountJoins}
       WHERE a.issuer=$1`, [this.issuer])).rows;
    const bySubject = new Map(rows.map(row => [row.subject, row]));
    const merged = new Map();
    const managementSubject = await this.identity.managementSubject();
    // Fetch all subjects before filtering so a local profile cannot hide the management identity or appear missing.
    for (const identity of await this._registered()) {
      if (identity.id === managementSubject) continue;
      merged.set(identity.id, this._view(bySubject.get(identity.id), identity));
    }
    for (const row of rows) if (!merged.has(row.subject) && row.subject !== managementSubject) merged.set(row.subject, this._view(row, null));
    const needle = pagination.search.toLowerCase();
    const users = [...merged.values()].filter(user =>
      (!query.status || user.status === query.status)
      && (!query.registrationState || user.registrationState === query.registrationState)
      && (!needle || [user.accountId, user.subject, user.email, user.username, user.displayName, user.profile.phone]
        .some(value => String(value || '').toLowerCase().includes(needle))));
    users.sort(compare);
    return { items: users.slice(pagination.first, pagination.first + pagination.max), total: users.length,
      page: pagination.page, pageSize: pagination.pageSize };
  }

  async detail(id) {
    const user = await this._resolve(id);
    const devices = await this.listDevices({ accountId: user.accountId, max: 100 });
    const agents = await this.listAgents({ accountId: user.accountId, max: 100 });
    const sessions = user.identity ? await this.identity.listSessions(user.subject) : [];
    const metadata = await this.store.scoped(user.accountId, async db => {
      const space = (await db.query('SELECT id,created_at AS "createdAt" FROM spaces WHERE account_id=$1', [user.accountId])).rows[0];
      const stats = (await db.query(`SELECT
        (SELECT count(*)::int FROM tasks WHERE account_id=$1 AND space_id=$2 AND is_deleted=0) AS "taskCount",
        (SELECT count(*)::int FROM contacts WHERE account_id=$1 AND space_id=$2) AS "contactCount",
        (SELECT count(*)::int FROM secretary_memories WHERE account_id=$1 AND space_id=$2) AS "memoryCount"`,
      [user.accountId, space?.id || null])).rows[0];
      const wechat = (await db.query(`SELECT provider,wx_nickname AS nickname,created_at AS "linkedAt",updated_at AS "updatedAt"
        FROM wechat_identities WHERE account_id=$1 ORDER BY updated_at DESC,id LIMIT 1`, [user.accountId])).rows[0];
      return {
        space: space ? { id: space.id, name: '\u6211\u7684\u7a7a\u95f4', createdAt: isoDate(space.createdAt) } : null,
        stats,
        wechat: wechat ? { ...wechat, status: 'bound', linkedAt: isoDate(wechat.linkedAt), updatedAt: isoDate(wechat.updatedAt), lastSeenAt: null } : null
      };
    });
    const { row, identity, ...view } = user;
    return { ...view, ...metadata, stats: { ...view.stats, ...metadata.stats, deviceCount: devices.total, agentCount: agents.total },
      devices: devices.items, deviceCount: devices.total, agents: agents.items, agentCount: agents.total,
      sessions: sessions.map(session => ({ id: session.id, start: isoDate(session.start, true), lastAccess: isoDate(session.lastAccess, true),
        ipAddress: session.ipAddress, clients: session.clients })) };
  }

  async _operation(actor, kind, user, input, execute) {
    if (typeof this.store.runOperation !== 'function') {
      throw fail('ADMIN_OPERATION_UNAVAILABLE', 'Persistent admin operation journal is required', 503);
    }
    return this.store.runOperation(actor, kind, user.accountId, input, execute);
  }

  async _step(op, name, execute) {
    return typeof op?.step === 'function' ? op.step(name, execute) : execute();
  }

  async _materialize(db, user) {
    if (!user.identity) throw fail('IDENTITY_USER_NOT_FOUND', 'Identity user no longer exists', 409);
    await db.query(`INSERT INTO accounts(account_id,issuer,subject,email,status)
      VALUES ($1,$2,$3,$4,$5) ON CONFLICT(account_id) DO NOTHING`,
    [user.accountId, this.issuer, user.subject, user.profile.email, user.status]);
    const result = await db.query('SELECT * FROM accounts WHERE account_id=$1 FOR UPDATE', [user.accountId]);
    const row = result.rows[0];
    if (!row || !['active', 'disabled'].includes(row.status)) throw fail('ACCOUNT_UNAVAILABLE', 'Account cannot be administratively changed', 409);
    return row;
  }

  _profileInput(input) {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw fail('INVALID_PROFILE', 'Invalid profile');
    const limits = { username: 254, email: 254, displayName: 120, phone: 32, avatarUrl: 2048, timezone: 80 };
    const patch = {};
    for (const key of Object.keys(input)) {
      if (['operationId', 'idempotencyKey', 'reason'].includes(key)) continue;
      if (!own(limits, key)) throw fail('INVALID_PROFILE', `Unsupported profile field: ${key}`);
      patch[key] = text(input[key], key, limits[key]);
    }
    if (!Object.keys(patch).length) throw fail('INVALID_PROFILE', 'No profile changes');
    if (own(patch, 'email')) {
      patch.email = normalize('email', patch.email);
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(patch.email)) throw fail('INVALID_PROFILE', 'Invalid email');
    }
    if (patch.phone && !/^\+?\d{7,15}$/.test(normalize('phone', patch.phone))) throw fail('INVALID_PROFILE', 'Invalid phone');
    if (own(patch, 'username') && !patch.username) throw fail('INVALID_PROFILE', 'Username cannot be empty');
    if (own(patch, 'timezone')) {
      try { new Intl.DateTimeFormat('en', { timeZone: patch.timezone }); } catch { throw fail('INVALID_PROFILE', 'Invalid timezone'); }
    }
    if (patch.avatarUrl) {
      let url;
      try { url = new URL(patch.avatarUrl); } catch { throw fail('INVALID_PROFILE', 'Invalid avatar URL'); }
      if (!['https:', 'http:'].includes(url.protocol)) throw fail('INVALID_PROFILE', 'Invalid avatar URL');
    }
    return patch;
  }

  async updateProfile(actor, id, input) {
    const patch = this._profileInput(input);
    const user = await this._resolve(id);
    const operationInput = {
      fields: Object.keys(patch).sort(),
      ...(input.operationId ? { operationId: input.operationId } : {}),
      ...(input.idempotencyKey ? { idempotencyKey: input.idempotencyKey } : {})
    };
    const result = await this._operation(actor, 'user.profile.update', user, operationInput, async op => {
      await this._step(op, 'business.profile', () => this.store.scoped(user.accountId, async db => {
        await this._materialize(db, user);
        const existing = (await db.query(`SELECT username, display_name AS "displayName", avatar_url AS "avatarUrl",
          phone,email,timezone,email_verified_at AS "emailVerifiedAt",phone_verified_at AS "phoneVerifiedAt"
          FROM account_profiles WHERE account_id=$1 FOR UPDATE`, [user.accountId])).rows[0];
        const base = existing || { ...user.profile,
          emailVerifiedAt: user.identity.emailVerified ? this.now() : null,
          phoneVerifiedAt: firstAttribute(user.identity, 'phone_number_verified') === 'true' ? this.now() : null };
        const next = { ...base, ...patch };
        if (own(patch, 'email') && !own(patch, 'username')) {
          next.username = next.email;
        }
        if (next.email !== base.email) next.emailVerifiedAt = null;
        if (next.phone !== base.phone) next.phoneVerifiedAt = null;
        try {
          await db.query(`INSERT INTO account_profiles(account_id,username,display_name,avatar_url,phone,email,timezone,
              email_verified_at,phone_verified_at,identity_managed_at,updated_at)
            VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$10)
            ON CONFLICT(account_id) DO UPDATE SET username=excluded.username,display_name=excluded.display_name,
              avatar_url=excluded.avatar_url,phone=excluded.phone,email=excluded.email,timezone=excluded.timezone,
              email_verified_at=excluded.email_verified_at,phone_verified_at=excluded.phone_verified_at,
              identity_managed_at=excluded.identity_managed_at,updated_at=excluded.updated_at`,
          [user.accountId, next.username, next.displayName, next.avatarUrl, next.phone, next.email, next.timezone,
            next.emailVerifiedAt, next.phoneVerifiedAt, this.now()]);
          await db.query('UPDATE accounts SET email=$2 WHERE account_id=$1', [user.accountId, next.email]);
          for (const kind of ['username', 'email', 'phone']) {
            const value = normalize(kind, next[kind]);
            if (!value) {
              await db.query('DELETE FROM account_login_identifiers WHERE account_id=$1 AND kind=$2', [user.accountId, kind]);
              continue;
            }
            await db.query(`INSERT INTO account_login_identifiers(account_id,kind,value_normalized,value_display,verified_at,is_primary)
              VALUES ($1,$2,$3,$4,$5,1) ON CONFLICT(account_id,kind) DO UPDATE SET
              value_normalized=excluded.value_normalized,value_display=excluded.value_display,
              verified_at=excluded.verified_at,is_primary=1,updated_at=now()`,
            [user.accountId, kind, value, next[kind], kind === 'email' ? next.emailVerifiedAt : kind === 'phone' ? next.phoneVerifiedAt : null]);
          }
        } catch (error) {
          if (error.code === '23505') throw fail('IDENTIFIER_EXISTS', 'Username, email or phone is already in use', 409);
          throw error;
        }
        const current = await this._identityUser(user.subject);
        if (!current) throw fail('IDENTITY_USER_NOT_FOUND', 'Identity user no longer exists', 409);
        const attributes = { ...(current.attributes || {}), phone_number: [next.phone],
          phone_number_verified: [next.phoneVerifiedAt ? 'true' : 'false'], zoneinfo: [next.timezone], picture: [next.avatarUrl] };
        const identityPatch = { email: next.email, username: next.email,
          emailVerified: Boolean(next.emailVerifiedAt), firstName: next.displayName, lastName: '', attributes };
        await this.identity.updateUser(user.subject, identityPatch);
        const saved = await this._identityUser(user.subject);
        if (!saved || saved.email !== next.email || saved.username !== next.email
          || saved.emailVerified !== Boolean(next.emailVerifiedAt)
          || (saved.firstName || '') !== next.displayName || (saved.lastName || '') !== ''
          || firstAttribute(saved, 'phone_number') !== next.phone
          || firstAttribute(saved, 'phone_number_verified') !== (next.phoneVerifiedAt ? 'true' : 'false')
          || firstAttribute(saved, 'zoneinfo') !== next.timezone
          || firstAttribute(saved, 'picture') !== next.avatarUrl) {
          throw fail('IDENTITY_READBACK_FAILED', 'Identity profile update was not confirmed', 502);
        }
        return { updated: true };
      }));
      return { accountId: user.accountId, verified: true };
    });
    const current = await this._resolve(user.accountId);
    return { ...result, profile: current.profile };
  }

  async _revokeDesktop(db, user, sessions = []) {
    await db.query(`INSERT INTO revoked_sessions(account_id,session_id,revoked_at)
      SELECT account_id,session_id,$2 FROM devices WHERE account_id=$1 ON CONFLICT DO NOTHING`, [user.accountId, this.now()]);
    for (const session of sessions) {
      if (typeof session.id === 'string' && session.id) await db.query(
        'INSERT INTO revoked_sessions(account_id,session_id,revoked_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
        [user.accountId, session.id, this.now()]);
    }
    await db.query('UPDATE devices SET revoked_at=$2 WHERE account_id=$1 AND revoked_at IS NULL', [user.accountId, this.now()]);
    await db.query('UPDATE spaces SET reminder_policy_version=reminder_policy_version+1 WHERE account_id=$1', [user.accountId]);
  }

  async resetPassword(actor, id, options = {}) {
    const user = await this._resolve(id);
    let password;
    const result = await this._operation(actor, 'user.password.reset', user, options, async op => {
      const sessions = await this._step(op, 'identity.sessions', async () => {
        if (!user.identity) throw fail('IDENTITY_USER_NOT_FOUND', 'Identity user no longer exists', 409);
        return (await this.identity.listSessions(user.subject)).map(session => ({ id: session.id }));
      });
      await this._step(op, 'business.sessions.revoke', () => this.store.scoped(user.accountId, async db => {
        await this._materialize(db, user);
        await this._revokeDesktop(db, user, sessions);
        return { revoked: true };
      }));
      // Never checkpoint the password. An incomplete retry rotates it again before disclosing it.
      const temporaryPassword = `Aa1!${crypto.randomBytes(18).toString('base64url')}`;
      await this.identity.resetPassword(user.subject, temporaryPassword, true);
      await this.identity.logoutUser(user.subject);
      const remaining = await this.identity.listSessions(user.subject);
      if (remaining.length) throw fail('IDENTITY_LOGOUT_UNCONFIRMED', 'Identity sessions remain active', 502);
      password = temporaryPassword;
      return { accountId: user.accountId, forcePasswordChange: true, sessionsRevoked: true, verified: true };
    });
    return password ? { ...result, temporaryPassword: password, temporaryPasswordAvailable: true }
      : { ...result, temporaryPasswordAvailable: false };
  }

  async _cancelDeliveries(db, id, { deviceId, cutoff } = {}) {
    await db.query(`UPDATE cloud_reminder_deliveries d SET state='cancelled',lease_owner=NULL,lease_expires_at=NULL,
        updated_at=$2,last_error='admin_revoked'
      WHERE d.account_id=$1 AND d.state IN ('scheduled','dispatching','snoozed')
        AND ($3::text IS NULL OR EXISTS (SELECT 1 FROM cloud_reminder_subscriptions s
          WHERE s.account_id=d.account_id AND s.space_id=d.space_id AND s.subscription_id=d.subscription_id AND s.device_id=$3))
        AND ($4::timestamptz IS NULL OR EXISTS (SELECT 1 FROM cloud_reminder_occurrences o
          WHERE o.account_id=d.account_id AND o.space_id=d.space_id AND o.occurrence_id=d.occurrence_id AND o.remind_at<=$4))`,
    [id, this.now(), deviceId || null, cutoff || null]);
  }

  async setStatus(actor, id, input = {}) {
    if (!input || !['active', 'disabled'].includes(input.status)) throw fail('INVALID_STATUS', 'Status must be active or disabled');
    const reason = text(input.reason || '', 'reason', 1000, { empty: input.status !== 'disabled' });
    const user = await this._resolve(id);
    if (!['active', 'disabled'].includes(user.status)) throw fail('ACCOUNT_UNAVAILABLE', 'Account cannot be reactivated', 409);
    return this._operation(actor, 'user.status.update', user, { ...input, reason }, async op => {
      const identityStatus = () => this._step(op, 'identity.status', async () => {
        if (!user.identity) throw fail('IDENTITY_USER_NOT_FOUND', 'Identity user no longer exists', 409);
        await this.identity.updateUser(user.subject, { enabled: input.status === 'active' });
        const saved = await this._identityUser(user.subject);
        if (!saved || saved.enabled !== (input.status === 'active')) throw fail('IDENTITY_READBACK_FAILED', 'Identity status update was not confirmed', 502);
        return { verified: true };
      });
      if (input.status === 'active') await identityStatus();
      const sessions = input.status === 'disabled'
        ? await this._step(op, 'identity.sessions', async () => {
          if (!user.identity) throw fail('IDENTITY_USER_NOT_FOUND', 'Identity user no longer exists', 409);
          return (await this.identity.listSessions(user.subject)).map(session => ({ id: session.id }));
        }) : [];
      await this._step(op, 'business.status', () => this.store.scoped(user.accountId, async db => {
        const previous = await this._materialize(db, user);
        const timestamp = this.now();
        if (input.status === 'disabled' && previous.status !== 'disabled') {
          await db.query(`UPDATE accounts SET status='disabled',
            disabled_at=CASE WHEN status<>'disabled' OR disabled_at IS NULL THEN $2 ELSE disabled_at END WHERE account_id=$1`, [user.accountId, timestamp]);
          await this._revokeDesktop(db, user, sessions);
          await this._cancelDeliveries(db, user.accountId);
        } else if (input.status === 'active' && previous.status === 'disabled') {
          await db.query("UPDATE accounts SET status='active',notification_resume_after=$2 WHERE account_id=$1", [user.accountId, timestamp]);
          await this._cancelDeliveries(db, user.accountId, { cutoff: timestamp });
        }
        return { status: input.status };
      }));
      if (input.status === 'disabled') {
        await identityStatus();
        await this._step(op, 'identity.logout', async () => {
          await this.identity.logoutUser(user.subject);
          if ((await this.identity.listSessions(user.subject)).length) throw fail('IDENTITY_LOGOUT_UNCONFIRMED', 'Identity sessions remain active', 502);
          return { revoked: true };
        });
      }
      return { accountId: user.accountId, status: input.status, verified: true };
    });
  }

  async revokeDevice(actor, id, deviceId) {
    text(deviceId, 'device id', 200, { empty: false });
    const user = await this._resolve(id);
    return this._operation(actor, 'user.device.revoke', user, { deviceId }, async op => {
      const result = await this._step(op, 'business.device.revoke', () => this.store.scoped(user.accountId, async db => {
        const device = (await db.query('SELECT session_id FROM devices WHERE account_id=$1 AND id=$2 FOR UPDATE', [user.accountId, deviceId])).rows[0];
        if (!device) throw fail('DEVICE_NOT_FOUND', 'Device not found for this account', 404);
        await db.query('INSERT INTO revoked_sessions(account_id,session_id,revoked_at) VALUES ($1,$2,$3) ON CONFLICT DO NOTHING',
          [user.accountId, device.session_id, this.now()]);
        const revoked = (await db.query(`UPDATE devices SET revoked_at=COALESCE(revoked_at,$3)
          WHERE account_id=$1 AND session_id=$2 RETURNING id`, [user.accountId, device.session_id, this.now()])).rows;
        for (const row of revoked) {
          await db.query(`UPDATE cloud_reminder_subscriptions SET status='revoked',revoked_at=COALESCE(revoked_at,$3),updated_at=$3
            WHERE account_id=$1 AND device_id=$2`, [user.accountId, row.id, this.now()]);
          await this._cancelDeliveries(db, user.accountId, { deviceId: row.id });
        }
        await db.query(`UPDATE spaces SET reminder_policy_version=reminder_policy_version+1
          WHERE account_id=$1 AND reminder_device_id IN (SELECT id FROM devices WHERE account_id=$1 AND session_id=$2)`,
        [user.accountId, device.session_id]);
        return { accountId: user.accountId, deviceId, revoked: true, verified: true };
      }));
      return result;
    });
  }

  async revokeAgent(actor, id, agentId) {
    text(agentId, 'agent id', 200, { empty: false });
    const user = await this._resolve(id);
    return this._operation(actor, 'user.agent.revoke', user, { agentId }, async op => {
      return this._step(op, 'business.agent.revoke', () => this.store.scoped(user.accountId, async db => {
        const result = await db.query(`UPDATE agent_authorizations SET status='revoked',
          token_version=CASE WHEN status='active' THEN token_version+1 ELSE token_version END,
          revoked_at=COALESCE(revoked_at,$3),updated_at=$3 WHERE account_id=$1 AND agent_id=$2 RETURNING agent_id`,
        [user.accountId, agentId, this.now()]);
        if (!result.rowCount) throw fail('AGENT_NOT_FOUND', 'Agent not found for this account', 404);
        await db.query("UPDATE agent_plan_confirmations SET status='expired' WHERE account_id=$1 AND agent_id=$2 AND status='draft'", [user.accountId, agentId]);
        return { accountId: user.accountId, agentId, revoked: true, verified: true };
      }));
    });
  }

  async _inventory(kind, query = {}) {
    const pagination = page(query);
    if (query.status !== undefined && !['active', 'revoked'].includes(query.status)) throw fail('INVALID_QUERY', 'Invalid inventory status');
    const agent = kind === 'agents';
    // Devices have no registration timestamp in the current schema.
    const sortFields = agent ? { lastUsedAt: 'i.last_used_at', createdAt: 'i.created_at' }
      : { lastSeenAt: 'i.last_seen_at', createdAt: 'NULL::timestamptz' };
    const sort = query.sort ?? '';
    const order = query.order ?? 'asc';
    if (typeof sort !== 'string' || (sort !== '' && !own(sortFields, sort)) || !['asc', 'desc'].includes(order)) {
      throw fail('INVALID_QUERY', 'Invalid inventory sorting');
    }
    const orderBy = `${sort ? `${sortFields[sort]} ${order === 'desc' ? 'DESC' : 'ASC'} NULLS LAST,` : ''}
      i.account_id,${agent ? 'i.agent_id' : 'i.id'}`;
    const fields = agent ? `i.agent_id AS "agentId",i.client_id AS "clientId",i.display_name AS "displayName",i.status,
      i.token_version AS "tokenVersion",i.created_at AS "createdAt",i.last_used_at AS "lastUsedAt",i.revoked_at AS "revokedAt",
      COALESCE((SELECT json_agg(s.scope ORDER BY s.scope) FROM agent_authorization_scopes s
        WHERE s.account_id=i.account_id AND s.agent_id=i.agent_id),'[]') AS scopes`
      : `i.id AS "deviceId",i.name,i.space_id AS "spaceId",i.last_seen_at AS "lastSeenAt",i.revoked_at AS "revokedAt",
        i.platform,i.architecture,i.app_version AS "appVersion",i.last_sync_at AS "lastSyncAt",
        i.sync_status AS "syncStatus",i.pending_changes AS "pendingChanges",NULL::timestamptz AS "createdAt",
        CASE WHEN i.revoked_at IS NULL THEN 'active' ELSE 'revoked' END AS status`;
    const parameters = [this.issuer, query.accountId || null, query.status || null, pagination.search.toLowerCase()];
    const where = `a.issuer=$1 AND ($2::text IS NULL OR i.account_id=$2)
      AND ($3::text IS NULL OR ${agent ? 'i.status' : "CASE WHEN i.revoked_at IS NULL THEN 'active' ELSE 'revoked' END"}=$3)
      AND ($4='' OR position($4 in lower(a.subject))>0 OR position($4 in lower(i.account_id))>0
        OR ${agent ? "position($4 in lower(i.agent_id))>0 OR position($4 in lower(i.client_id))>0 OR position($4 in lower(i.display_name))>0"
        : "position($4 in lower(i.id))>0 OR position($4 in lower(i.name))>0"})`;
    const source = agent ? 'agent_authorizations' : 'devices';
    const read = async db => {
      const count = await db.query(`SELECT count(*)::int AS total FROM ${source} i
        JOIN accounts a USING(account_id) WHERE ${where}`, parameters);
      const rows = await db.query(`SELECT i.account_id AS "accountId",a.subject,${fields}
        FROM ${source} i JOIN accounts a USING(account_id) WHERE ${where}
        ORDER BY ${orderBy} OFFSET $5 LIMIT $6`,
      [...parameters, pagination.first, pagination.max]);
      const items = rows.rows.map(row => ({ ...row, ...(agent
        ? { createdAt: isoDate(row.createdAt), lastUsedAt: isoDate(row.lastUsedAt), revokedAt: isoDate(row.revokedAt) }
        : { createdAt: null, lastSeenAt: isoDate(row.lastSeenAt), lastSyncAt: isoDate(row.lastSyncAt), revokedAt: isoDate(row.revokedAt) }) }));
      return { items, total: count.rows[0].total,
        page: pagination.page, pageSize: pagination.pageSize };
    };
    return query.accountId ? this.store.scoped(query.accountId, read) : read(this.store.pool);
  }

  async listDevices(query = {}) { return this._inventory('devices', query); }
  async listAgents(query = {}) { return this._inventory('agents', query); }

  async userAudit(id, query = {}) {
    const user = await this._resolve(id);
    const pagination = page(query);
    const count = await this.store.pool.query('SELECT count(*)::int AS total FROM admin.audit WHERE target=$1', [user.accountId]);
    const rows = await this.store.pool.query(`SELECT id,actor,action,target,outcome,details,created_at AS "createdAt"
      FROM admin.audit WHERE target=$1 ORDER BY created_at DESC,id DESC OFFSET $2 LIMIT $3`,
    [user.accountId, pagination.first, pagination.max]);
    return { items: rows.rows.map(row => ({ ...row, createdAt: isoDate(row.createdAt) })),
      total: count.rows[0].total, page: pagination.page, pageSize: pagination.pageSize };
  }
}

module.exports = AdminUsers;
module.exports.AdminUsers = AdminUsers;
