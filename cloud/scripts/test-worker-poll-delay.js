'use strict';
const assert = require('node:assert/strict');
const { nextPollDelay } = require('../src/reminder-worker');
assert.equal(nextPollDelay({ claimed: 1 }), 1000);
assert.equal(nextPollDelay({ claimed: 100 }), 1000);
assert.equal(nextPollDelay({ claimed: 0 }), 5000);
assert.equal(nextPollDelay({}), 5000);
console.log('Worker poll delay passed: 1s when active, 5s when idle');
