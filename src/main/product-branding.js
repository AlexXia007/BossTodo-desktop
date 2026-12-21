'use strict';
const path = require('node:path');

function resolveUserData(appData, override) {
  return override ? path.resolve(override) : path.join(appData, 'BossTodo', 'profiles-v3');
}

function taskIdFromLink(value) {
  try {
    const url = new URL(value);
    if (url.protocol !== 'bosstodo:' || url.hostname !== 'task'
      || url.search || url.hash || url.username || url.password) return null;
    const id = decodeURIComponent(url.pathname.slice(1));
    return /^[a-zA-Z0-9_-]{1,120}$/.test(id) ? id : null;
  } catch { return null; }
}
module.exports = { resolveUserData, taskIdFromLink };
