const path = require('node:path');
const { createRequire } = require('node:module');
const desktop = process.env.BOSSTODO_DESKTOP_ROOT;
if (!desktop || !process.env.BOSSTODO_USER_DATA_DIR) throw new Error('Isolated desktop paths are required');
globalThis.testRequire = createRequire(path.join(desktop, 'package.json'));
if (process.env.BOSSTODO_TEST_OFFLINE === '1') {
  const { net } = require('electron');
  const original = net.isOnline;
  net.isOnline = () => false;
  globalThis.testRestoreNetwork = () => { net.isOnline = original; };
}
require(path.join(desktop, 'src/main/main.js'));
