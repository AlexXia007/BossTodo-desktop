const { spawnSync } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');

const run = (command, args) => {
  const result = spawnSync(command, args, { stdio: 'inherit', shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} 失败`);
};

const docker = spawnSync('docker', ['version'], { stdio: 'ignore', shell: false });
if (docker.error || docker.status !== 0) {
  console.error('Docker 引擎未运行。请先启动 Docker Desktop，再执行 npm run docker:business-acceptance');
  process.exit(1);
}

const reportRoot = process.env.BOSSTODO_DOCKER_REPORT_DIR
  ? path.resolve(process.env.BOSSTODO_DOCKER_REPORT_DIR)
  : path.join(os.tmpdir(), 'bosstodo-docker-business-acceptance');
const env = {
  ...process.env,
  BOSSTODO_BACKUP_REPORT_DIR: path.join(reportRoot, 'backup'),
  BOSSTODO_IDENTITY_REPORT_DIR: path.join(reportRoot, 'identity'),
  BOSSTODO_IDENTITY_RECOVERY_REPORT_DIR: path.join(reportRoot, 'identity-recovery')
};

// The business journeys remain the authoritative high-fidelity checks. They
// use isolated real PostgreSQL/Keycloak/Electron fixtures and never production data.
const runWithEnv = (command, args) => {
  const executable = process.platform === 'win32' && command === 'npm.cmd' ? process.env.ComSpec || 'cmd.exe' : command;
  const spawnArgs = executable.endsWith('cmd.exe') ? ['/d', '/s', '/c', ['npm.cmd', ...args].join(' ')] : args;
  const result = spawnSync(executable, spawnArgs, { stdio: 'inherit', shell: false, env });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`${command} ${args.join(' ')} 失败`);
};
runWithEnv('npm.cmd', ['run', 'test:postgres']);
runWithEnv('npm.cmd', ['run', 'test:identity:electron']);
runWithEnv('npm.cmd', ['run', 'test:identity:recovery']);
runWithEnv('npm.cmd', ['run', 'test:backup']);
