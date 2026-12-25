const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { ProfileManager, profileIdFor } = require('../../src/main/cloud/profile-manager');
const CloudController = require('../../src/main/cloud/cloud-controller');

// Called by the private-cloud isolated test; credentials and data are synthetic.
module.exports = async function verifyAutomaticMemoryDesktop({ origin, directory, expected, writeCloudPreference, readAgentPreference }) {
  const profiles = new ProfileManager(path.join(directory, 'desktop-profile'));
  await profiles.initialize();
  const addProfile = async (subject, accessToken) => {
    const identity = { serverUrl: origin, issuer: 'https://isolated-memory.example.test', subject, spaceId: subject };
    const id = profileIdFor(identity);
    profiles.state.profiles[id] = { ...identity, id, initialized: true };
    await fs.mkdir(profiles.workspacePath(id), { recursive: true });
    return { id, session: { ...identity, accessToken, expiresAt: Date.now() + 600_000 } };
  };
  const alice = await addProfile('alice', 'owner'), bob = await addProfile('bob', 'bob-owner');
  let online = true;
  const controller = new CloudController({ profiles, getNetworkOnline: () => online,
    getRepository: () => ({ sync: { blockReminderDelivery: async () => {} } }),
    login: { json: async (url, options) => {
      const response = await fetch(url, options), body = await response.json();
      assert.equal(response.status, 200, JSON.stringify(body));
      return body;
    } }
  });
  for (const profile of [alice, bob]) controller.sessions.set(profile.id, profile.session);
  controller.accountConnected = true;
  profiles.state.activeId = alice.id;
  const downloaded = await controller.personalization();
  assert.equal(downloaded.syncState, 'synced');
  assert.equal(downloaded.cloudVersion, expected.version);
  assert.deepEqual(downloaded.fields, expected.fields);
  const onDisk = JSON.parse(await fs.readFile(profiles.personalizationPath(alice.id), 'utf8'));
  assert.deepEqual(onDisk.fields, expected.fields);
  online = false;
  assert.deepEqual((await controller.personalization()).fields, expected.fields);
  online = true;
  profiles.state.activeId = bob.id;
  const otherAccount = await controller.personalization();
  assert.equal(otherAccount.cloudVersion, 0);
  assert.deepEqual(otherAccount.fields, { preferredName: '', personalInfo: '', schedulingHabits: '', assistantSettings: '' });
  profiles.state.activeId = alice.id;
  const pending = { ...expected.fields, assistantSettings: '本机离线修改，等待用户处理差异' };
  await profiles.writePersonalization(alice.id, { fields: pending, pending: true });
  await writeCloudPreference();
  const conflict = await controller.syncPersonalization();
  assert.equal(conflict.syncState, 'conflict');
  assert.equal(conflict.pending, true);
  assert.deepEqual(conflict.fields, pending);
  assert.equal(conflict.cloud.version, expected.version + 1);
  assert.notDeepEqual(conflict.cloud.fields, pending);
  // Resolve only this isolated fixture after verifying conflict preservation.
  // Exercise the same save method as the settings page, then verify via MCP.
  await profiles.saveUserAddress(alice.id, '我');
  await profiles.writePersonalization(alice.id, { fields: conflict.cloud.fields,
    cloudVersion: conflict.cloud.version, pending: false, conflict: false });
  const named = await controller.savePersonalization({ ...conflict.cloud.fields, preferredName: '测试夏总' });
  assert.equal(named.syncState, 'synced');
  assert.equal(named.fields.preferredName, '测试夏总');
  assert.equal(await profiles.readUserAddress(alice.id), '我');
  const ownerResponse = await fetch(`${origin}/v1/account/personalization`, { headers: { authorization: 'Bearer owner' } });
  assert.equal((await ownerResponse.json()).fields.preferredName, '测试夏总');
  if (readAgentPreference) assert.equal((await readAgentPreference()).fields.preferredName, '测试夏总');
  return { passed: true, realDesktopController: true, realProfileFiles: true,
    guiEvaluated: false, checks: ['cloud download', 'per-account cache', 'offline read', 'pending edit conflict preserved', 'secretary name save sync and MCP readback independent of UI name'] };
};
