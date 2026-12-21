'use strict';

// Windows can briefly deny truncation of a newly renamed EXE while scanning it.
// Keep electron-builder's integrity/signing content intact; retry only that transient file-open failure.
const fs = require('node:fs');
const path = require('node:path');
const { syncBuiltinESMExports } = require('node:module');
const output = process.env.BOSSTODO_BUILD_OUTPUT_DIR;
if (process.platform === 'win32' && output) {
  const root = path.resolve(output);
  const original = fs.promises.writeFile.bind(fs.promises);
  fs.promises.writeFile = async (filename, data, options) => {
    const target = typeof filename === 'string' ? path.resolve(filename) : null;
    const relative = target ? path.relative(root, target) : null;
    const permitted = relative && !relative.startsWith('..') && !path.isAbsolute(relative)
      && path.extname(target).toLowerCase() === '.exe';
    for (let attempt = 0; ; attempt++) {
      try { return await original(filename, data, options); } catch (error) {
        if (!permitted || !['UNKNOWN', 'EBUSY', 'EPERM', 'EACCES'].includes(error.code) || attempt >= 30) throw error;
        await new Promise(resolve => setTimeout(resolve, 200));
      }
    }
  };
  syncBuiltinESMExports();
}
