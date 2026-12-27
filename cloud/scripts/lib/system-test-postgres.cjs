'use strict';
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const fs = require('node:fs/promises');
const path = require('node:path');
const execute = promisify(execFile);

// Isolated Linux container fallback when embedded-postgres binaries are not
// installed. Never accepts an existing database or connection string.
class SystemTestPostgres {
  constructor(options) {
    if (process.platform !== 'linux' || process.getuid() === 0) {
      throw new Error('System test PostgreSQL requires an unprivileged Linux test container');
    }
    this.options = options;
    this.started = false;
  }
  async initialise() {
    const { databaseDir, user, password, authMethod, initdbFlags } = this.options;
    await fs.mkdir(path.dirname(databaseDir), { recursive: true });
    const passwordFile = `${databaseDir}.test-password`;
    await fs.writeFile(passwordFile, `${password}\n`, { mode: 0o600 });
    try {
      await execute('initdb', ['-D', databaseDir, '-U', user, `--auth=${authMethod}`, `--pwfile=${passwordFile}`, ...initdbFlags], { timeout: 30000 });
    } finally { await fs.rm(passwordFile, { force: true }); }
  }
  async start() {
    const { databaseDir, port } = this.options;
    await execute('pg_ctl', ['-D', databaseDir, '-l', `${databaseDir}.log`, '-o', `-h 127.0.0.1 -p ${port} -k ${path.dirname(databaseDir)}`, '-w', 'start'], { timeout: 30000 });
    this.started = true;
  }
  async stop() {
    if (!this.started) return;
    await execute('pg_ctl', ['-D', this.options.databaseDir, '-m', 'immediate', '-w', 'stop'], { timeout: 30000 });
    this.started = false;
  }
}

module.exports = SystemTestPostgres;
