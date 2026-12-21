const { spawn } = require('node:child_process');
const path = require('node:path');

let rendererServer;
let mainProcess;
let stopping = false;

async function stop(code = 0) {
  if (stopping) return;
  stopping = true;
  if (mainProcess && mainProcess.exitCode === null) mainProcess.kill();
  await rendererServer?.close();
  process.exitCode = code;
}

async function start() {
  const requestedPort = Number(process.env.VITE_DEV_PORT || 0);
  if (!Number.isInteger(requestedPort) || requestedPort < 0 || requestedPort > 65535) {
    throw new Error('VITE_DEV_PORT must be an integer from 0 to 65535.');
  }
  // Wait until Vite actually listens before opening Electron.
  const { createServer } = await import('vite');
  rendererServer = await createServer({
    configFile: path.join(__dirname, 'src/renderer/vite.config.mjs'),
    server: { host: '127.0.0.1', port: requestedPort, strictPort: requestedPort !== 0 }
  });
  await rendererServer.listen();
  rendererServer.printUrls();
  const port = rendererServer.httpServer.address().port;
  // Execute the installed Electron directly, including paths with spaces.
  mainProcess = spawn(require('electron'), ['.'], {
    cwd: __dirname,
    stdio: 'inherit',
    env: { ...process.env, NODE_ENV: 'development', VITE_DEV_PORT: String(port) }
  });
  mainProcess.once('error', (error) => {
    console.error('Electron failed to start:', error.message);
    void stop(1);
  });
  mainProcess.once('exit', (code) => { void stop(code ?? 0); });
}

process.once('SIGINT', () => { void stop(); });
process.once('SIGTERM', () => { void stop(); });
start().catch((error) => {
  console.error('Development startup failed:', error.message);
  void stop(1);
});
