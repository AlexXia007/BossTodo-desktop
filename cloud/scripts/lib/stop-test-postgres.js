const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');

async function stopTestPostgres(postgres) {
  if (!postgres?.process) return;
  if (process.platform !== 'win32') return postgres.stop();
  const child = postgres.process;
  const directory = path.resolve(postgres.options.databaseDir);
  if (path.basename(child.spawnfile).toLowerCase() !== 'postgres.exe'
    || !child.spawnargs.includes(directory) && !child.spawnargs.includes(postgres.options.databaseDir)) {
    throw new Error('Refusing to stop a database outside the test process');
  }
  let timer;
  let onClose;
  const closed = new Promise((resolve, reject) => {
    onClose = resolve;
    child.once('close', onClose);
    timer = setTimeout(() => reject(new Error('Test PostgreSQL process did not close its pipes')), 30_000);
  });
  // embedded-postgres uses taskkill on Windows, which can leave an I/O child holding the pipes.
  // Ask this exact cluster to stop normally and wait for both the server and its inherited pipes.
  try {
    await Promise.all([
      promisify(execFile)(path.join(path.dirname(child.spawnfile), 'pg_ctl.exe'),
        ['-D', directory, 'stop', '-m', 'fast', '-w', '-t', '20'],
        { windowsHide: true, timeout: 25_000, encoding: 'utf8' }),
      closed
    ]);
    postgres.process = undefined;
  } finally {
    clearTimeout(timer);
    child.off('close', onClose);
  }
}

module.exports = { stopTestPostgres };
