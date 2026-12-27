'use strict';
const assert = require('node:assert/strict');
const {
  PROTOCOL_VERSION, MIN_CLIENT_VERSION, REQUIRED_CAPABILITIES, MAX_OPERATION_BYTES, MAX_CHANGES,
  compareVersions, validateCapabilities
} = require('../src/shared/sync-contract');

// A stable release must never be rejected by a server whose minimum client version is a
// prerelease of the same core version (for example 3.0.0 against 3.0.0-dev.1).
assert.equal(compareVersions('3.0.0', '3.0.0-dev.1'), 1);
assert.equal(compareVersions('3.0.0-rc.3', '3.0.0'), -1);
assert.equal(compareVersions('3.0.1-dev.1', '3.0.1'), -1);
assert.equal(compareVersions('3.0.1-dev.2', '3.0.1-dev.10'), -1);
assert.equal(compareVersions('3.0.0', '3.0.0'), 0);
assert.equal(compareVersions('3.0.0', '2.9.9'), 1);
assert.equal(MIN_CLIENT_VERSION, '3.0.0');

const capabilities = (minClientVersion) => ({
  protocolVersion: PROTOCOL_VERSION,
  minClientVersion,
  maxOperationBytes: MAX_OPERATION_BYTES,
  maxBatchChanges: MAX_CHANGES,
  capabilities: [...REQUIRED_CAPABILITIES]
});

assert.doesNotThrow(() => validateCapabilities(capabilities('3.0.0-dev.1'), '3.0.0'));
assert.doesNotThrow(() => validateCapabilities(capabilities('3.0.0'), '3.0.1'));
assert.throws(() => validateCapabilities(capabilities('3.0.1'), '3.0.0'),
  (error) => error.code === 'CLIENT_VERSION');
assert.throws(() => validateCapabilities(capabilities('3.0.1'), '3.0.1-dev.1'),
  (error) => error.code === 'CLIENT_VERSION');

console.log(JSON.stringify({ ok: true, minClientVersion: MIN_CLIENT_VERSION,
  stableAcceptedOverPrerelease: true, prereleaseRejectedBelowMinimum: true }));
