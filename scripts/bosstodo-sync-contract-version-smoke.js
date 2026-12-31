'use strict';
const assert = require('node:assert/strict');
const {
  PROTOCOL_VERSION, MIN_CLIENT_VERSION, REQUIRED_CAPABILITIES, MAX_OPERATION_BYTES, MAX_CHANGES,
  compareVersions, validateCapabilities, validateRow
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

const task = {
  id: 'task_contract_check', title: '状态合同', detail: '', detail_mode: 'text', detail_items: '[]',
  status: 'paused', status_before_done: null, parent_task_id: null, list_id: 'inbox', sort_order: 0,
  schedule_mode: 'none', repeat_rule: '{}', due_at: null, start_at: null, end_at: null, expected_result: '',
  owner_type: 'boss', owner_contact_id: null, is_required: 1, acceptance_required: 0, acceptance_status: 'none',
  needs_codex_attention: 0, codex_attention_reason: '', is_abandoned: 0, is_pinned: 0, is_deleted: 0,
  completed_at: null, created_at: '2026-12-31T00:00:00.000Z', updated_at: '2026-12-31T00:00:00.000Z'
};
// Historical wire records remain readable; the domain service rejects new paused tasks.
assert.doesNotThrow(() => validateRow('tasks', task));
assert.throws(() => validateRow('tasks', { ...task, status: 'unknown' }), (error) => error.code === 'INVALID_TASK_STATE');
assert.doesNotThrow(() => validateRow('tasks', { ...task, status: 'todo' }));

console.log(JSON.stringify({ ok: true, minClientVersion: MIN_CLIENT_VERSION,
  stableAcceptedOverPrerelease: true, prereleaseRejectedBelowMinimum: true, legacyPausedWireReadable: true }));
