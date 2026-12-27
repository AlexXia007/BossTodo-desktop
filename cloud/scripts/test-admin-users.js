const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const AdminUsers = require('../src/admin/users');
const { accountId } = require('../src/auth');
const { startAdminUserFixture } = require('./lib/admin-user-fixture');

const issuer = 'https://identity.example.test/realms/bosstodo';
const at = value => new Date(value);
let activeFixture;

function fakeIdentity(initialUsers, managementSubject = 'test-service-account') {
  const users = new Map(initialUsers.map(user => [user.id, structuredClone(user)]));
  const sessions = new Map([...users.keys()].map(subject => [subject, [{ id: `sid-${subject}`, ipAddress: '127.0.0.1' }]]));
  const calls = { resets: [], updates: [], logouts: [] };
  let failAfterNextUpdate = false;
  return {
    users, sessions, calls,
    async managementSubject() { return managementSubject; },
    async countUsers({ search = '' } = {}) { return this.match(search).length; },
    match(search) {
      const needle = String(search).toLowerCase();
      return [...users.values()].filter(user => !needle
        || [user.username, user.email, user.firstName, user.lastName].some(value => String(value || '').toLowerCase().includes(needle)));
    },
    async listUsers({ search, first, max }) { return this.match(search).slice(first, first + max); },
    async getUser(subject) {
      const user = users.get(subject);
      if (!user) throw Object.assign(new Error('missing'), { statusCode: 404 });
      return structuredClone(user);
    },
    async updateUser(subject, patch) {
      const current = users.get(subject);
      if (!current) throw Object.assign(new Error('missing'), { statusCode: 404 });
      Object.assign(current, structuredClone(patch));
      calls.updates.push({ subject, patch: structuredClone(patch) });
      if (failAfterNextUpdate) {
        failAfterNextUpdate = false;
        throw new Error('simulated identity response loss after commit');
      }
      return structuredClone(current);
    },
    async resetPassword(subject, password, temporary) {
      calls.resets.push({ subject, password, temporary });
      const user = users.get(subject);
      user.temporaryPassword = temporary;
      user.password = password;
    },
    async logoutUser(subject) { calls.logouts.push(subject); sessions.set(subject, []); },
    async listSessions(subject) { return structuredClone(sessions.get(subject) || []); },
    failAfterNextUpdate() { failAfterNextUpdate = true; }
  };
}

async function testUserMetadata(fixture, passed) {
  const metadataIssuer = `${issuer}/metadata`;
  const registeredAt = Date.parse('2025-01-01T00:00:00Z');
  const managementUsername = 'management@login.example.test';
  const identity = fakeIdentity([
    { id: 'sort-case-z', username: 'stale-z', email: 'stale-z@example.test', firstName: 'Stale', emailVerified: true, createdTimestamp: registeredAt },
    { id: 'sort-case-a', username: 'stale-a', email: 'stale-a@example.test', firstName: 'Stale', emailVerified: true, createdTimestamp: String(registeredAt) },
    { id: 'sort-case-agent', username: 'stale-agent', email: 'stale-agent@example.test', emailVerified: true },
    { id: 'sort-case-null', username: '', email: '', emailVerified: false, createdTimestamp: 'invalid' },
    { id: 'metadata-first', username: 'first', email: 'first@example.test', emailVerified: true, createdTimestamp: 0 },
    { id: 'metadata-materialized', username: 'materialized', email: 'materialized@example.test', emailVerified: true },
    { id: 'metadata-required', username: 'required', email: 'required@example.test', emailVerified: true, requiredActions: ['UPDATE_PASSWORD'] },
    { id: 'metadata-verify', username: 'verify', email: 'verify@example.test', emailVerified: true, requiredActions: ['VERIFY_EMAIL'] },
    { id: 'metadata-service', username: managementUsername, email: 'service@example.test', emailVerified: true },
    { id: 'metadata-lookalike', username: 'ordinary-user', email: managementUsername, emailVerified: true }
  ], 'metadata-service');
  const service = new AdminUsers({ store: fixture.store, identity, issuer: metadataIssuer });
  const id = subject => accountId(metadataIssuer, subject);
  const createdAt = '2024-01-01T00:00:00.000Z';
  const lastSeenAt = '2026-11-09T10:00:00.000Z';
  const privateBody = 'PRIVATE-BODY-MUST-NOT-BE-READ';

  for (const [subject, username, displayName, email, hasSpace] of [
    ['sort-case-z', 'b-sort', 'Same', 'a-sort@example.test', true],
    ['sort-case-a', 'a-sort', 'Same', 'z-sort@example.test', true],
    ['sort-case-agent', 'c-sort', 'Alpha', 'm-sort@example.test', true],
    ['metadata-materialized', 'materialized-local', 'Materialized', 'materialized-local@example.test', false],
    ['metadata-required', 'required-local', 'Required', 'required-local@example.test', true],
    ['metadata-service', 'local-service-alias', 'Service', 'local-service@example.test', true],
    ['metadata-orphan', 'orphan-local', 'Orphan', 'orphan-local@example.test', true]
  ]) {
    await fixture.store.scoped(id(subject), async db => {
      await db.query('INSERT INTO accounts(account_id,issuer,subject,email,created_at) VALUES ($1,$2,$3,$4,$5)',
        [id(subject), metadataIssuer, subject, email, createdAt]);
      await db.query(`INSERT INTO account_profiles(account_id,username,display_name,email,email_verified_at)
        VALUES ($1,$2,$3,$4,$5)`, [id(subject), username, displayName, email, createdAt]);
      if (hasSpace) await db.query('INSERT INTO spaces(account_id,id,created_at) VALUES ($1,$2,$3)', [id(subject), `space-${subject}`, createdAt]);
    });
  }
  for (const [subject, deviceId, seen] of [
    ['sort-case-z', 'z-older', '2026-11-09T08:00:00Z'], ['sort-case-z', 'z-latest', lastSeenAt],
    ['sort-case-a', 'a-device', '2026-11-09T09:00:00Z']
  ]) await fixture.store.scoped(id(subject), db => db.query(`INSERT INTO devices(account_id,space_id,id,session_id,name,last_seen_at)
    VALUES ($1,$2,$3,$3,$3,$4)`, [id(subject), `space-${subject}`, deviceId, seen]));
  for (const [subject, agentId, used] of [
    ['sort-case-z', 'z-agent', '2026-11-09T09:30:00Z'], ['sort-case-z', 'z-unused', null],
    ['sort-case-a', 'a-agent', lastSeenAt], ['sort-case-agent', 'only-agent', '2026-11-09T11:00:00Z']
  ]) await fixture.store.scoped(id(subject), db => db.query(`INSERT INTO agent_authorizations(account_id,agent_id,client_id,last_used_at)
    VALUES ($1,$2,$2,$3)`, [id(subject), agentId, used]));

  const foreignIssuer = `${metadataIssuer}/other-realm`;
  const foreignId = accountId(foreignIssuer, 'sort-case-z');
  await fixture.store.scoped(foreignId, async db => {
    await db.query('INSERT INTO accounts(account_id,issuer,subject,email) VALUES ($1,$2,$3,$4)',
      [foreignId, foreignIssuer, 'sort-case-z', 'foreign@example.test']);
    await db.query("INSERT INTO spaces(account_id,id) VALUES ($1,'space-foreign')", [foreignId]);
    await db.query(`INSERT INTO devices(account_id,space_id,id,session_id,name,last_seen_at)
      VALUES ($1,'space-foreign','foreign-device','foreign-session','Foreign','2099-01-01')`, [foreignId]);
  });

  const list = await service.list({ max: 100 });
  assert.equal(list.total, 10);
  assert(!list.items.some(user => user.subject === 'metadata-service'));
  assert(list.items.some(user => user.subject === 'metadata-lookalike'), 'ordinary users must not be excluded by email');
  assert.equal((await service.list({ search: 'local-service' })).total, 0, 'account merge must not reintroduce the management subject');
  assert.equal((await service.list({ search: managementUsername })).items[0].subject, 'metadata-lookalike');
  await assert.rejects(service.detail('metadata-service'), { code: 'USER_NOT_FOUND' });
  passed.push('management client exclusion, local merge protection and ordinary email preservation');

  const clientIdentity = fakeIdentity([
    { id: 'explicit-service', username: 'renamed-management-service', serviceAccountClientId: 'bosstodo-admin-api' },
    { id: 'ordinary-service-email', username: 'ordinary', email: 'service-account-bosstodo-admin-api' },
    { id: 'ordinary-prefix', username: 'service-account-bosstodo-admin-api-user' },
    { id: 'other-client', username: 'service-account-bosstodo-admin-api', serviceAccountClientId: 'other-client' }
  ], 'explicit-service');
  const clientUsers = new AdminUsers({ store: fixture.store, identity: clientIdentity, issuer: `${metadataIssuer}/service-clients` });
  assert.deepEqual((await clientUsers.list()).items.map(user => user.subject), ['ordinary-prefix', 'ordinary-service-email', 'other-client']);
  assert.equal((await clientUsers.list({ search: 'bosstodo-admin-api' })).total, 3);
  passed.push('management subject exclusion and ordinary usernames, emails and other-client preservation');

  const bySubject = new Map(list.items.map(user => [user.subject, user]));
  assert.equal(bySubject.get('sort-case-z').registrationState, 'ready');
  assert.equal(bySubject.get('metadata-orphan').identityMissing, true);
  assert.equal(bySubject.get('metadata-orphan').registrationState, 'ready');
  for (const subject of ['metadata-first', 'metadata-materialized', 'metadata-required']) {
    assert.equal(bySubject.get(subject).registrationState, 'first_login_pending');
  }
  for (const subject of ['sort-case-null', 'metadata-verify']) assert.equal(bySubject.get(subject).registrationState, 'email_unverified');
  assert.equal(bySubject.get('metadata-first').createdAt, '1970-01-01T00:00:00.000Z');
  assert.equal(bySubject.get('sort-case-null').createdAt, null);
  assert.equal(bySubject.get('sort-case-z').createdAt, new Date(registeredAt).toISOString());
  assert.equal(bySubject.get('sort-case-agent').createdAt, createdAt);
  for (const registrationState of ['email_unverified', 'first_login_pending', 'ready']) {
    const filtered = await service.list({ registrationState, max: 1 });
    assert.equal(filtered.total, list.items.filter(user => user.registrationState === registrationState).length);
    assert.equal(filtered.items[0].registrationState, registrationState);
  }
  assert.equal((await service.list({ registrationState: 'ready', status: 'disabled' })).total, 0);
  passed.push('registration state from email verification, pending actions and real first-login space; ISO provider and database dates');

  assert.equal(bySubject.get('sort-case-z').stats.lastSeenAt, lastSeenAt);
  assert.equal(bySubject.get('sort-case-a').stats.lastSeenAt, lastSeenAt);
  assert.equal(bySubject.get('sort-case-agent').stats.lastSeenAt, '2026-11-09T11:00:00.000Z');
  assert.equal(bySubject.get('sort-case-null').stats.lastSeenAt, null);
  const prefix = subjects => subjects.map(suffix => `sort-case-${suffix}`);
  for (const [sort, ascending, descending] of [
    ['profile.displayName', ['agent', 'a', 'z', 'null'], ['a', 'z', 'agent', 'null']],
    ['username', ['a', 'z', 'agent', 'null'], ['agent', 'z', 'a', 'null']],
    ['profile.email', ['z', 'agent', 'a', 'null'], ['a', 'agent', 'z', 'null']],
    ['createdAt', ['agent', 'a', 'z', 'null'], ['a', 'z', 'agent', 'null']],
    ['stats.lastSeenAt', ['a', 'z', 'agent', 'null'], ['agent', 'a', 'z', 'null']]
  ]) {
    for (const [order, expected] of [['asc', ascending], ['desc', descending]]) {
      const result = await service.list({ search: 'sort-case-', sort, order });
      assert.deepEqual(result.items.map(user => user.subject), prefix(expected), `${sort} ${order}`);
    }
  }
  const page1 = await service.list({ search: 'sort-case-', sort: 'stats.lastSeenAt', order: 'asc', page: 1, pageSize: 1 });
  const page2 = await service.list({ search: 'sort-case-', sort: 'stats.lastSeenAt', order: 'asc', page: 2, pageSize: 1 });
  assert.equal(page1.items[0].subject, 'sort-case-a');
  assert.equal(page2.items[0].subject, 'sort-case-z');
  assert.equal(page2.total, 4);
  assert.equal((await service.list({ sort: '', order: 'desc', max: 1 })).total, 10);
  for (const invalid of [{ sort: 'created_at' }, { sort: 'toString' }, { sort: {} }, { order: 'descending' }, { registrationState: 'pending' }]) {
    await assert.rejects(service.list(invalid), error => error.code === 'INVALID_QUERY');
  }
  passed.push('five validated sort fields, both directions, stable tie pagination, nulls last and issuer-scoped desktop/Agent activity');

  for (const [account, space] of [[id('sort-case-z'), 'space-sort-case-z'], [foreignId, 'space-foreign']]) {
    await fixture.store.scoped(account, async db => {
      const task = {
        account_id: account, space_id: space, id: 'visible-task', title: privateBody, detail: privateBody,
        detail_mode: 'text', detail_items: '[]', status: 'todo', list_id: 'inbox', sort_order: 0,
        schedule_mode: 'none', repeat_rule: '', expected_result: '', owner_type: 'self', is_required: 0,
        acceptance_required: 0, acceptance_status: 'none', needs_codex_attention: 0, codex_attention_reason: '',
        is_abandoned: 0, is_pinned: 0, is_deleted: 0, created_at: createdAt, updated_at: createdAt
      };
      for (const record of [task, { ...task, id: 'deleted-task', is_deleted: 1 }]) {
        await db.query('INSERT INTO tasks SELECT * FROM jsonb_populate_record(NULL::tasks,$1::jsonb)', [JSON.stringify(record)]);
      }
      const contact = { account_id: account, space_id: space, id: 'contact', created_at: createdAt, updated_at: createdAt,
        ...Object.fromEntries(['name', 'nickname', 'aliases', 'relation_type', 'relation_tags', 'organization', 'department',
          'title', 'responsibilities', 'common_tasks', 'phone', 'email', 'wechat', 'notes'].map(field => [field, privateBody])) };
      await db.query('INSERT INTO contacts SELECT * FROM jsonb_populate_record(NULL::contacts,$1::jsonb)', [JSON.stringify(contact)]);
      await db.query(`INSERT INTO secretary_memories(account_id,space_id,memory_id,memory_key,content)
        VALUES ($1,$2,'memory-1','key-1',$3),($1,$2,'memory-2','key-2',$3)`, [account, space, { text: privateBody }]);
      await db.query(`INSERT INTO wechat_identities(id,account_id,provider,wx_openid,wx_unionid,wx_nickname,created_at,updated_at)
        VALUES ($1,$2,'wechat',$3,$3,'Previous','2020-01-01T00:00:00Z','2020-01-01T00:00:00Z'),
          ($4,$2,'wechat_work',$5,$5,'Current','2025-01-01T00:00:00Z','2030-01-01T00:00:00Z')`,
      [`old-${account}`, account, `private-old-${account}`, `new-${account}`, `private-new-${account}`]);
    });
  }
  await fixture.owner.query(`REVOKE SELECT ON tasks,contacts,secretary_memories,wechat_identities FROM bosstodo_admin_fixture;
    GRANT SELECT(account_id,space_id,is_deleted) ON tasks TO bosstodo_admin_fixture;
    GRANT SELECT(account_id,space_id) ON contacts,secretary_memories TO bosstodo_admin_fixture;
    GRANT SELECT(account_id,id,provider,wx_nickname,created_at,updated_at) ON wechat_identities TO bosstodo_admin_fixture`);
  await assert.rejects(fixture.store.scoped(id('sort-case-z'), db => db.query('SELECT title FROM tasks WHERE account_id=$1', [id('sort-case-z')])),
    error => error.code === '42501');
  assert.equal((await fixture.pool.query('SELECT count(*)::int AS total FROM tasks')).rows[0].total, 0, 'unscoped role must not see business rows');
  identity.sessions.set('sort-case-z', [{ id: 'epoch-session', start: 1735689600, lastAccess: 1735689660000 }]);
  const detail = await service.detail(id('sort-case-z'));
  assert.deepEqual(detail.space, { id: 'space-sort-case-z', name: '\u6211\u7684\u7a7a\u95f4', createdAt });
  assert.deepEqual(detail.stats, { lastSeenAt, taskCount: 1, contactCount: 1, memoryCount: 2, deviceCount: 2, agentCount: 2 });
  assert.equal(detail.wechat.nickname, 'Current');
  assert.equal(detail.wechat.status, 'bound');
  assert.equal(detail.wechat.provider, 'wechat_work');
  assert.equal(detail.wechat.linkedAt, '2025-01-01T00:00:00.000Z');
  assert.equal(detail.wechat.updatedAt, '2030-01-01T00:00:00.000Z');
  assert.equal(detail.wechat.lastSeenAt, null, 'binding update time is not an observed login');
  assert.equal(detail.sessions[0].start, '2025-01-01T00:00:00.000Z');
  assert.equal(detail.sessions[0].lastAccess, '2025-01-01T00:01:00.000Z');
  assert(!JSON.stringify(detail).includes(privateBody));
  assert(!JSON.stringify(detail.wechat).includes('private-'));
  const noSpace = await service.detail(id('metadata-materialized'));
  assert.equal(noSpace.space, null);
  assert.equal(noSpace.wechat, null);
  assert.deepEqual(noSpace.stats, { lastSeenAt: null, taskCount: 0, contactCount: 0, memoryCount: 0, deviceCount: 0, agentCount: 0 });
  const notOnboarded = await service.detail(id('metadata-first'));
  assert.equal(notOnboarded.onboarded, false);
  assert.equal(notOnboarded.space, null);
  assert.equal(notOnboarded.registrationState, 'first_login_pending');
  assert.equal(notOnboarded.profile.emailVerifiedAt, null, 'identity has no verification timestamp to invent');
  assert.equal(notOnboarded.profile.emailVerified, true);
  passed.push('real default space, scoped aggregate counts excluding deleted tasks, minimal WeChat binding and denied body-column access');

  await fixture.store.scoped(id('sort-case-z'), db => db.query(`UPDATE account_profiles SET email_verified_at=NULL,identity_managed_at=now()
    WHERE account_id=$1`, [id('sort-case-z')]));
  assert.equal((await service.detail(id('sort-case-z'))).registrationState, 'email_unverified');
  const pending = await service.list({ registrationState: 'email_unverified', search: 'sort-case-z' });
  assert.equal(pending.total, 1, 'stale verified identity must not override an admin-cleared verification');
  passed.push('admin-managed verification remains authoritative for registration state with stale identity claims');
}

async function testProfileReadback(fixture, passed) {
  const profileIssuer = `${issuer}/profile-readback`;
  const subject = 'profile-readback-user';
  const id = accountId(profileIssuer, subject);
  const identity = fakeIdentity([{ id: subject, username: 'profile-readback@example.test', email: 'profile-readback@example.test',
    emailVerified: true, firstName: 'Before', lastName: 'Change', enabled: true, attributes: {} }]);
  const originalUpdate = identity.updateUser.bind(identity);
  identity.updateUser = async (subject, patch) => {
    await originalUpdate(subject, patch);
    if (patch.firstName === '') delete identity.users.get(subject).firstName;
    if (patch.lastName === '') delete identity.users.get(subject).lastName;
  };
  const service = new AdminUsers({ store: fixture.store, identity, issuer: profileIssuer });
  const result = await service.updateProfile({ id: 'profile-readback-admin' }, id, { displayName: '' });
  assert.equal(result.profile.displayName, '');
  assert.equal(identity.users.get(subject).firstName, undefined);
  assert.equal((await fixture.pool.query('SELECT status FROM admin.operations WHERE id=$1', [result.operationId])).rows[0].status, 'succeeded');
  passed.push('cleared optional identity name readback accepts omitted empty names without inventing profile values');

  identity.updateUser = async (subject, patch) => {
    await originalUpdate(subject, patch);
    identity.users.get(subject).attributes = {};
  };
  let failed;
  await assert.rejects(service.updateProfile({ id: 'profile-readback-admin' }, id, { phone: '+12025550000', displayName: 'Must roll back' }), error => {
    failed = error;
    return error.code === 'IDENTITY_READBACK_FAILED';
  });
  const profile = (await fixture.pool.query('SELECT display_name,phone FROM account_profiles WHERE account_id=$1', [id])).rows[0];
  assert.deepEqual(profile, { display_name: '', phone: '' });
  const operation = (await fixture.pool.query('SELECT status,error_code FROM admin.operations WHERE id=$1', [failed.operationId])).rows[0];
  assert.deepEqual(operation, { status: 'failed', error_code: 'IDENTITY_READBACK_FAILED' });
  assert.equal(identity.users.get(subject).firstName, 'Must roll back', 'provider may commit core fields while discarding attributes');
  passed.push('discarded identity attributes cause strict readback failure, business rollback and failed operation journal');
}

async function testInventoryMetadata(fixture, passed) {
  const inventoryIssuer = `${issuer}/inventory`;
  const account = accountId(inventoryIssuer, 'inventory-user');
  const otherAccount = accountId(inventoryIssuer, 'inventory-other');
  const service = new AdminUsers({ store: fixture.store, identity: fakeIdentity([]), issuer: inventoryIssuer });
  const early = '2025-01-01T00:00:00.000Z';
  const late = '2026-01-01T00:00:00.000Z';
  for (const [id, subject, space] of [[account, 'inventory-user', 'inventory-space'], [otherAccount, 'inventory-other', 'inventory-other-space']]) {
    await fixture.store.scoped(id, async db => {
      await db.query('INSERT INTO accounts(account_id,issuer,subject,email) VALUES ($1,$2,$3,$4)',
        [id, inventoryIssuer, subject, `${subject}@example.test`]);
      await db.query('INSERT INTO spaces(account_id,id) VALUES ($1,$2)', [id, space]);
      for (const [device, seen] of [['device-z', late], ['device-a', late], ['device-old', early]]) {
        await db.query(`INSERT INTO devices(account_id,space_id,id,session_id,name,last_seen_at)
          VALUES ($1,$2,$3,$4,$3,$5)`, [id, space, device, 'private-inventory-session', seen]);
      }
      for (const [agent, created, used] of [
        ['agent-z', late, late], ['agent-a', late, late], ['agent-old', early, early], ['agent-unused', early, null]
      ]) await db.query(`INSERT INTO agent_authorizations(account_id,agent_id,client_id,created_at,last_used_at)
        VALUES ($1,$2,$2,$3,$4)`, [id, agent, created, used]);
    });
  }
  await fixture.store.scoped(account, db => db.query(`UPDATE devices SET platform='win32',architecture='arm64',
    app_version='2.4.0',last_sync_at=$2,sync_status='idle',pending_changes=0 WHERE account_id=$1 AND id='device-a'`, [account, late]));
  const devices = await service.listDevices({ accountId: account });
  const complete = devices.items.find(device => device.deviceId === 'device-a');
  assert.deepEqual([complete.platform, complete.architecture, complete.appVersion, complete.lastSyncAt, complete.syncStatus, complete.pendingChanges],
    ['win32', 'arm64', '2.4.0', late, 'idle', 0]);
  const minimalReport = devices.items.find(device => device.deviceId === 'device-z');
  for (const field of ['platform', 'architecture', 'appVersion', 'lastSyncAt', 'syncStatus', 'pendingChanges', 'createdAt']) {
    assert.equal(minimalReport[field], null, `missing device ${field} must be explicit null`);
  }
  assert.equal(devices.total, 3);
  assert(devices.items.every(device => device.accountId === account));
  assert(!JSON.stringify(devices).includes('private-inventory-session'));
  passed.push('current device metadata, nullable optional reports, zero pending changes, ISO sync time and no session IDs');

  for (const [order, expected] of [
    ['asc', ['device-old', 'device-a', 'device-z']], ['desc', ['device-a', 'device-z', 'device-old']]
  ]) {
    assert.deepEqual((await service.listDevices({ accountId: account, sort: 'lastSeenAt', order })).items.map(device => device.deviceId), expected);
  }
  for (const order of ['asc', 'desc']) {
    const result = await service.listDevices({ accountId: account, sort: 'createdAt', order });
    assert.deepEqual(result.items.map(device => device.deviceId), ['device-a', 'device-old', 'device-z']);
    assert(result.items.every(device => device.createdAt === null), 'do not substitute activity or account dates for device registration');
  }
  for (const [page, expected] of [[1, 'device-a'], [2, 'device-z']]) {
    const result = await service.listDevices({ accountId: account, sort: 'lastSeenAt', order: 'desc', page, pageSize: 1 });
    assert.equal(result.items[0].deviceId, expected);
    assert.equal(result.total, 3);
  }
  passed.push('device activity sorting in both directions, stable tie pagination and truthful null registration dates');

  for (const [sort, order, expected] of [
    ['lastUsedAt', 'asc', ['agent-old', 'agent-a', 'agent-z', 'agent-unused']],
    ['lastUsedAt', 'desc', ['agent-a', 'agent-z', 'agent-old', 'agent-unused']],
    ['createdAt', 'asc', ['agent-old', 'agent-unused', 'agent-a', 'agent-z']],
    ['createdAt', 'desc', ['agent-a', 'agent-z', 'agent-old', 'agent-unused']]
  ]) {
    const result = await service.listAgents({ accountId: account, sort, order });
    assert.deepEqual(result.items.map(agent => agent.agentId), expected);
    assert(result.items.every(agent => agent.createdAt === early || agent.createdAt === late));
  }
  const allAgents = await service.listAgents({ sort: 'lastUsedAt', order: 'desc', max: 100 });
  assert.equal(allAgents.total, 8);
  const tiedAccounts = [account, otherAccount].sort();
  assert.deepEqual(allAgents.items.slice(0, 4).map(agent => [agent.accountId, agent.agentId]),
    tiedAccounts.flatMap(id => [[id, 'agent-a'], [id, 'agent-z']]));
  assert(allAgents.items.slice(-2).every(agent => agent.lastUsedAt === null));
  const allDevices = await service.listDevices({ sort: 'lastSeenAt', order: 'desc', max: 100 });
  assert.equal(allDevices.total, 6);
  assert.deepEqual(allDevices.items.slice(0, 4).map(device => [device.accountId, device.deviceId]),
    tiedAccounts.flatMap(id => [[id, 'device-a'], [id, 'device-z']]));
  const searched = await service.listAgents({ search: 'agent-unused', sort: 'lastUsedAt', order: 'desc' });
  assert.equal(searched.total, 2);
  assert(searched.items.every(agent => agent.lastUsedAt === null));
  passed.push('Agent activity and creation sorting with nulls last, cross-account stable ties and filtered totals');

  for (const [list, invalid] of [
    ['listDevices', { sort: 'lastUsedAt' }], ['listAgents', { sort: 'lastSeenAt' }],
    ['listDevices', { sort: 'i.last_seen_at DESC; SELECT 1' }], ['listAgents', { sort: 'toString' }],
    ['listDevices', { sort: {} }], ['listAgents', { order: 'DESC NULLS FIRST' }]
  ]) await assert.rejects(service[list](invalid), error => error.code === 'INVALID_QUERY');
  assert.equal((await service.listDevices({ sort: '', order: 'desc' })).total, 6);
  assert.equal((await service.listAgents({ sort: '', order: 'asc' })).total, 8);
  passed.push('inventory sort allowlists reject unknown fields and injected SQL while accepting cleared UI sorting');
}

async function main() {
  const fixture = activeFixture = await startAdminUserFixture();
  const passed = [];
  let currentTime = at('2026-11-09T10:00:00Z');
  const identities = fakeIdentity([
    { id: 'subject-alice', username: 'alice@example.test', email: 'alice@example.test', emailVerified: true,
      enabled: true, firstName: 'Alice', lastName: '', attributes: { phone_number: ['+12025550101'], phone_number_verified: ['true'] } },
    { id: 'subject-unonboarded', username: 'new@example.test', email: 'new@example.test', emailVerified: false,
      enabled: true, firstName: 'New', lastName: '', attributes: {} },
    { id: 'subject-bob', username: 'bob@example.test', email: 'bob@example.test', emailVerified: true,
      enabled: true, firstName: 'Bob', lastName: '', attributes: {} }
  ]);
  const users = new AdminUsers({ store: fixture.store, identity: identities, issuer, now: () => new Date(currentTime) });
  const aliceId = accountId(issuer, 'subject-alice');
  const bobId = accountId(issuer, 'subject-bob');
  const admin = { id: 'admin-1', operationId: 'admin-op' };
  const spaceId = 'space-alice';

  const role = await fixture.pool.query('SELECT current_user, rolsuper, rolbypassrls FROM pg_roles WHERE rolname=current_user');
  assert.equal(role.rows[0].rolsuper, false);
  assert.equal(role.rows[0].rolbypassrls, false);
  await fixture.store.scoped(aliceId, async db => {
    await db.query("INSERT INTO accounts(account_id,issuer,subject,email) VALUES ($1,$2,$3,$4)", [aliceId, issuer, 'subject-alice', 'alice@example.test']);
    await db.query('INSERT INTO spaces(account_id,id) VALUES ($1,$2)', [aliceId, spaceId]);
    await db.query(`INSERT INTO account_profiles(account_id,username,display_name,phone,email,timezone,email_verified_at,phone_verified_at)
      VALUES ($1,$2,'Alice','+12025550101','alice@example.test','UTC',$3,$3)`, [aliceId, 'alice@example.test', currentTime]);
    await db.query(`INSERT INTO account_login_identifiers(account_id,kind,value_normalized,value_display,verified_at,is_primary)
      VALUES ($1,'username','alice@example.test','alice@example.test',NULL,1),
      ($1,'email','alice@example.test','alice@example.test',$2,1),
      ($1,'phone','+12025550101','+12025550101',$2,1)`, [aliceId, currentTime]);
  });
  await fixture.store.scoped(bobId, async db => {
    await db.query("INSERT INTO accounts(account_id,issuer,subject,email) VALUES ($1,$2,$3,$4)", [bobId, issuer, 'subject-bob', 'bob@example.test']);
    await db.query("INSERT INTO account_profiles(account_id,username,display_name,phone,email,timezone) VALUES ($1,'bob@example.test','Bob','','bob@example.test','UTC')", [bobId]);
    await db.query("INSERT INTO spaces(account_id,id) VALUES ($1,'space-bob')", [bobId]);
    await db.query("INSERT INTO devices(account_id,space_id,id,session_id,name) VALUES ($1,'space-bob','device-bob','sid-bob-device','Bob laptop')", [bobId]);
    await db.query("INSERT INTO agent_authorizations(account_id,agent_id,client_id,display_name,status) VALUES ($1,'agent-bob','codex-bob','Bob Agent','active')", [bobId]);
  });
  const listed = await users.list({ first: 0, max: 10 });
  assert.equal(listed.total, 3);
  assert.equal(listed.items.filter(user => user.subject === 'subject-alice').length, 1);
  assert.equal(listed.items.find(user => user.subject === 'subject-unonboarded').onboarded, false);
  assert.equal((await users.list({ search: 'alice@example.test' })).total, 1);
  await assert.rejects(users.detail('alice@example.test'), error => error.code === 'INVALID_USER_ID');
  passed.push('issuer+subject merge, onboarded identity and unonboarded identity listing');

  for (let index = 0; index < 105; index++) {
    const subject = `subject-page-${String(index).padStart(3, '0')}`;
    identities.users.set(subject, { id: subject, username: `${subject}@example.test`, email: `${subject}@example.test`,
      emailVerified: true, enabled: true, firstName: 'Paged', lastName: '', attributes: {} });
    identities.sessions.set(subject, []);
  }
  const secondPage = await users.list({ page: 2, pageSize: 25 });
  assert.equal(secondPage.total, 108);
  assert.equal(secondPage.page, 2);
  assert.equal(secondPage.items.length, 25);
  passed.push('identity pagination across multiple provider pages');

  const profilePatch = {
    displayName: 'Alice Admin', email: 'ALICE-ADMIN@example.test', phone: '+12025550999', timezone: 'America/New_York'
  };
  identities.failAfterNextUpdate();
  await assert.rejects(users.updateProfile(admin, aliceId, profilePatch));
  assert.equal((await fixture.pool.query('SELECT email FROM account_profiles WHERE account_id=$1', [aliceId])).rows[0].email,
    'alice@example.test');
  const updated = await users.updateProfile(admin, aliceId, profilePatch);
  assert.equal(updated.profile.email, 'alice-admin@example.test');
  assert.equal(updated.profile.username, 'alice-admin@example.test');
  assert.equal(updated.profile.emailVerifiedAt, null);
  assert.equal(updated.profile.phoneVerifiedAt, null);
  assert.equal(identities.users.get('subject-alice').username, 'alice-admin@example.test');
  assert.equal(identities.users.get('subject-alice').email, 'alice-admin@example.test');
  assert.equal(identities.users.get('subject-alice').emailVerified, false);
  assert.equal((await users.detail(aliceId)).profile.displayName, 'Alice Admin');
  const changed = await fixture.pool.query('SELECT email,identity_managed_at,email_verified_at,phone_verified_at FROM account_profiles WHERE account_id=$1', [aliceId]);
  assert.equal(changed.rows[0].email, 'alice-admin@example.test');
  assert(changed.rows[0].identity_managed_at instanceof Date);
  assert.equal(changed.rows[0].email_verified_at, null);
  assert.equal(changed.rows[0].phone_verified_at, null);
  const profileOperation = await fixture.pool.query("SELECT input,result FROM admin.operations WHERE target=$1 AND kind='user.profile.update' AND status='succeeded'", [aliceId]);
  assert(!JSON.stringify(profileOperation.rows).includes('alice-admin@example.test'));
  passed.push('normalized profile update, identity email/username coupling and verification clearing');

  await assert.rejects(users.updateProfile(admin, aliceId, { email: 'bob@example.test' }), error => error.code === 'IDENTIFIER_EXISTS');
  assert.equal((await users.detail(aliceId)).profile.email, 'alice-admin@example.test');
  passed.push('normalized global identifier collision rejection and rollback');

  const deviceId = 'device-alice';
  await fixture.store.scoped(aliceId, async db => {
    await db.query('INSERT INTO devices(account_id,space_id,id,session_id,name) VALUES ($1,$2,$3,$4,$5)', [aliceId, spaceId, deviceId, 'sid-desktop-alice', 'Alice laptop']);
    await db.query('INSERT INTO agent_authorizations(account_id,agent_id,client_id,display_name,status) VALUES ($1,$2,$3,$4,$5)', [aliceId, 'agent-alice', 'codex', 'Codex', 'active']);
    await db.query("INSERT INTO agent_authorizations(account_id,agent_id,client_id,display_name,status) VALUES ($1,'agent-preserved','codex-preserved','Separate Agent','active')", [aliceId]);
    await db.query("INSERT INTO agent_authorization_scopes(account_id,agent_id,scope) VALUES ($1,'agent-alice','tasks:read')", [aliceId]);
    await db.query('INSERT INTO agent_plan_confirmations(account_id,space_id,agent_id,confirmation_id,payload_hash,plan,expected_version) VALUES ($1,$2,$3,$4,$5,$6,0)',
      [aliceId, spaceId, 'agent-alice', 'draft-alice', 'hash', '{}']);
    await db.query(`INSERT INTO cloud_reminder_subscriptions(account_id,space_id,subscription_id,device_id,target_key)
      VALUES ($1,$2,'subscription-alice',$3,'target-alice')`, [aliceId, spaceId, deviceId]);
    await db.query(`INSERT INTO cloud_reminder_occurrences(account_id,space_id,occurrence_id,reminder_id,task_id,remind_at,source_status,source_updated_at,source)
      VALUES ($1,$2,'occurrence-alice','reminder-alice','task-alice',$3,'scheduled',$3,'{}')`, [aliceId, spaceId, at('2026-11-09T12:00:00Z')]);
    await db.query(`INSERT INTO cloud_reminder_deliveries(account_id,space_id,delivery_id,occurrence_id,subscription_id,idempotency_key,next_attempt_at)
      VALUES ($1,$2,'delivery-alice','occurrence-alice','subscription-alice','delivery-key-alice',$3)`, [aliceId, spaceId, at('2026-11-09T12:00:00Z')]);
  });
  assert.equal((await users.listDevices({ accountId: aliceId })).total, 1);
  assert.equal((await users.listAgents({ accountId: aliceId })).items[0].scopes[0], 'tasks:read');
  await users.revokeDevice(admin, aliceId, deviceId);
  const revokedDevice = await fixture.pool.query('SELECT revoked_at FROM devices WHERE account_id=$1 AND id=$2', [aliceId, deviceId]);
  assert(revokedDevice.rows[0].revoked_at);
  assert.equal((await users.listDevices({ accountId: aliceId, status: 'active' })).total, 0);
  await assert.rejects(users.revokeDevice(admin, aliceId, 'device-bob'), error => error.code === 'DEVICE_NOT_FOUND');
  assert.equal((await users.listDevices({ accountId: bobId, status: 'active' })).total, 1);
  passed.push('account-scoped device listing and session revocation');

  await users.revokeAgent(admin, aliceId, 'agent-alice');
  const revokedAgent = await fixture.pool.query('SELECT status,token_version FROM agent_authorizations WHERE account_id=$1 AND agent_id=$2', [aliceId, 'agent-alice']);
  assert.equal(revokedAgent.rows[0].status, 'revoked');
  assert.equal(revokedAgent.rows[0].token_version, 2);
  assert.equal((await users.listAgents({ accountId: aliceId, status: 'revoked' })).total, 1);
  const expiredDraft = await fixture.pool.query('SELECT status FROM agent_plan_confirmations WHERE account_id=$1 AND confirmation_id=$2', [aliceId, 'draft-alice']);
  assert.equal(expiredDraft.rows[0].status, 'expired');
  passed.push('Agent grant revocation, token version bump and pending draft expiry');

  currentTime = at('2026-11-09T10:05:00Z');
  identities.failAfterNextUpdate();
  await assert.rejects(users.setStatus(admin, aliceId, { status: 'disabled', reason: 'owner request', operationId: 'disable-alice' }));
  assert.equal((await fixture.pool.query('SELECT status FROM accounts WHERE account_id=$1', [aliceId])).rows[0].status, 'disabled');
  const firstDisableVersion = (await fixture.pool.query('SELECT reminder_policy_version FROM spaces WHERE account_id=$1', [aliceId])).rows[0].reminder_policy_version;
  const disabled = await users.setStatus(admin, aliceId, { status: 'disabled', reason: 'owner request', operationId: 'disable-alice' });
  assert.equal(disabled.status, 'disabled');
  assert.equal((await fixture.pool.query('SELECT status,disabled_at FROM accounts WHERE account_id=$1', [aliceId])).rows[0].status, 'disabled');
  assert.equal((await fixture.pool.query("SELECT state FROM cloud_reminder_deliveries WHERE account_id=$1 AND delivery_id='delivery-alice'", [aliceId])).rows[0].state, 'cancelled');
  assert.equal((await fixture.pool.query('SELECT count(*)::int AS total FROM revoked_sessions WHERE account_id=$1', [aliceId])).rows[0].total, 2);
  assert.equal((await fixture.pool.query('SELECT reminder_policy_version FROM spaces WHERE account_id=$1', [aliceId])).rows[0].reminder_policy_version, firstDisableVersion);
  assert.equal((await identities.listSessions('subject-alice')).length, 0);
  assert.equal((await users.list({ status: 'disabled' })).total, 1);
  currentTime = at('2026-11-09T11:00:00Z');
  await users.setStatus(admin, aliceId, { status: 'active', operationId: 'enable-alice' });
  const recovered = await fixture.pool.query('SELECT status,disabled_at,notification_resume_after FROM accounts WHERE account_id=$1', [aliceId]);
  assert.equal(recovered.rows[0].status, 'active');
  assert.equal(recovered.rows[0].disabled_at.toISOString(), '2026-11-09T10:05:00.000Z');
  assert.equal(recovered.rows[0].notification_resume_after.toISOString(), '2026-11-09T11:00:00.000Z');
  const statusAudit = await fixture.pool.query("SELECT outcome FROM admin.audit WHERE target=$1 AND action='user.status.update'", [aliceId]);
  assert(statusAudit.rows.some(entry => entry.outcome === 'failed'));
  assert(statusAudit.rows.some(entry => entry.outcome === 'succeeded'));
  passed.push('cross-system retry after lost identity response, delivery cancellation, logout and recovery timestamps');

  identities.sessions.set('subject-alice', [{ id: 'sid-after-disable' }]);
  const reset = await users.resetPassword({ ...admin, operationId: 'reset-alice' }, aliceId, { operationId: 'reset-alice' });
  assert.equal(reset.forcePasswordChange, true);
  assert.equal(reset.temporaryPasswordAvailable, true);
  assert(reset.temporaryPassword.length >= 12);
  assert.equal(identities.calls.resets.at(-1).temporary, true);
  assert.equal(identities.calls.resets.at(-1).password, reset.temporaryPassword);
  assert.equal((await identities.listSessions('subject-alice')).length, 0);
  assert.equal((await fixture.pool.query("SELECT status FROM agent_authorizations WHERE account_id=$1 AND agent_id='agent-alice'", [aliceId])).rows[0].status, 'revoked');
  assert.equal((await fixture.pool.query("SELECT status FROM agent_authorizations WHERE account_id=$1 AND agent_id='agent-bob'", [bobId])).rows[0].status, 'active');
  assert.equal((await fixture.pool.query("SELECT status FROM agent_authorizations WHERE account_id=$1 AND agent_id='agent-preserved'", [aliceId])).rows[0].status, 'active');
  const operationLog = await fixture.pool.query("SELECT input,result FROM admin.operations WHERE target=$1 AND kind='user.password.reset'", [aliceId]);
  const passwordAudit = await fixture.pool.query("SELECT details FROM admin.audit WHERE target=$1 AND action='user.password.reset'", [aliceId]);
  assert(!JSON.stringify(operationLog.rows).includes(reset.temporaryPassword));
  assert(!JSON.stringify(passwordAudit.rows).includes(reset.temporaryPassword));
  passed.push('one-time temporary password, forced change, session logout and secret-free persistent journal');

  const audit = await users.userAudit(aliceId, { max: 100 });
  assert(audit.items.some(item => item.action === 'user.password.reset' && item.outcome === 'succeeded'));
  assert(!JSON.stringify(audit).includes(reset.temporaryPassword));
  assert.equal(identities.calls.logouts.length, 2);
  passed.push('sanitized administrative audit readback');

  await testUserMetadata(fixture, passed);
  await testProfileReadback(fixture, passed);
  await testInventoryMetadata(fixture, passed);

  await fixture.close();
  console.log(JSON.stringify({ passed: passed.length, checks: passed }, null, 2));
}

main().catch(async error => {
  console.error(error);
  try { await activeFixture?.close(); } catch (closeError) { console.error(closeError); }
  process.exitCode = 1;
});
