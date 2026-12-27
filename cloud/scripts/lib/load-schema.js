const fs = require('node:fs/promises');
const path = require('node:path');

function loadSchema(filename = path.resolve(__dirname, '../../src/schema.sql')) {
  return fs.readFile(filename, 'utf8');
}

module.exports = { loadSchema };
