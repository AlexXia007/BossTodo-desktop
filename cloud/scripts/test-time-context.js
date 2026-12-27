const assert = require('node:assert/strict');
const timeContext = require('../src/time-context');
const utc = '2026-10-07T18:02:38.538Z';
assert.deepEqual(timeContext(utc,'Asia/Shanghai'), {
  now:utc, timezone:'Asia/Shanghai', localDate:'2026-10-08', localTime:'02:02:38'
});
assert.equal(timeContext('2026-01-01T01:00:00Z','Pacific/Honolulu').localDate,'2025-12-31');
assert.equal(timeContext('2026-03-29T00:59:00Z','Europe/Berlin').localTime,'01:59:00');
assert.equal(timeContext('2026-03-29T01:00:00Z','Europe/Berlin').localTime,'03:00:00');
assert.throws(()=>timeContext(utc,'Invalid/Timezone'),RangeError);
console.log('PASS MCP 本地日期：跨 UTC 午夜、跨年、夏令时和无效时区拒绝');
