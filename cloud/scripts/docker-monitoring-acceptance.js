const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const composeFiles = ['-f', 'docker-compose.local.yml', '-f', 'docker-compose.monitoring.yml'];
const prometheusOrigin = process.env.PROMETHEUS_ORIGIN || 'http://127.0.0.1:19090';
const cloudOrigin = process.env.CLOUD_ORIGIN || 'http://127.0.0.1:14318';
const secretFile = path.resolve('.runtime', 'monitoring', 'observability-token.txt');

function runDocker(args) {
  const result = spawnSync('docker', args, { stdio: 'inherit', shell: false });
  if (result.error) throw result.error;
  if (result.status !== 0) throw new Error(`docker ${args.join(' ')} failed with exit code ${result.status}`);
}

async function ensureSecret() {
  await fs.mkdir(path.dirname(secretFile), { recursive: true });
  try {
    const existing = (await fs.readFile(secretFile, 'utf8')).trim();
    if (existing.length >= 32) return existing;
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const token = crypto.randomBytes(32).toString('hex');
  await fs.writeFile(secretFile, `${token}\n`, { encoding: 'utf8', mode: 0o600 });
  return token;
}

async function getJson(url) {
  const response = await fetch(url, { signal: AbortSignal.timeout(5000) });
  assert.equal(response.status, 200, `${url} returned HTTP ${response.status}`);
  return response.json();
}

async function waitForPrometheus() {
  let lastError;
  for (let attempt = 1; attempt <= 60; attempt++) {
    try {
      const response = await fetch(`${prometheusOrigin}/-/ready`, { signal: AbortSignal.timeout(3000) });
      if (response.ok) return;
      lastError = new Error(`Prometheus readiness returned HTTP ${response.status}`);
    } catch (error) {
      lastError = error;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw lastError || new Error('Prometheus did not become ready');
}

async function waitForTarget() {
  let lastPayload;
  for (let attempt = 1; attempt <= 30; attempt++) {
    const payload = await getJson(`${prometheusOrigin}/api/v1/targets`);
    lastPayload = payload;
    const target = payload.data?.activeTargets?.find((item) => item.labels?.job === 'bosstodo-cloud');
    if (target?.health === 'up') return target;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`BossTodo Prometheus target did not become healthy: ${JSON.stringify(lastPayload)}`);
}

async function query(expression) {
  const payload = await getJson(`${prometheusOrigin}/api/v1/query?query=${encodeURIComponent(expression)}`);
  assert.equal(payload.status, 'success');
  return payload.data?.result || [];
}

async function waitForQuery(expression, predicate, description) {
  let lastResult = [];
  for (let attempt = 1; attempt <= 30; attempt++) {
    lastResult = await query(expression);
    if (predicate(lastResult)) return lastResult;
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`${description} did not become ready: ${JSON.stringify(lastResult)}`);
}

async function main() {
  const token = await ensureSecret();
  runDocker(['compose', ...composeFiles, 'up', '-d', '--build']);
  await waitForPrometheus();
  runDocker(['compose', ...composeFiles, 'exec', '-T', 'prometheus', 'promtool', 'check', 'config', '/etc/prometheus/prometheus.yml']);

  const target = await waitForTarget();
  assert.equal(target.health, 'up');

  const rules = await getJson(`${prometheusOrigin}/api/v1/rules`);
  const loadedRules = (rules.data?.groups || []).flatMap((group) => group.rules || []);
  const expectedAlerts = [
    'BossTodoCloudTargetDown',
    'BossTodoCloudNotReady',
    'BossTodoCloudHighServerErrorRate',
    'BossTodoCloudHighRequestLatency',
    'BossTodoCloudSlowSynchronization'
  ];
  for (const name of expectedAlerts) {
    const rule = loadedRules.find((item) => item.name === name);
    assert.ok(rule, `Missing Prometheus alert rule: ${name}`);
    assert.equal(rule.health, 'ok', `Prometheus alert rule is unhealthy: ${name}`);
  }

  const unauthorized = await fetch(`${cloudOrigin}/metrics`, { signal: AbortSignal.timeout(5000) });
  assert.equal(unauthorized.status, 401);
  const authorized = await fetch(`${cloudOrigin}/metrics`, {
    headers: { authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(5000)
  });
  assert.equal(authorized.status, 200);
  assert.match(await authorized.text(), /bosstodo_ready 1/);

  const up = await waitForQuery(
    'up{job="bosstodo-cloud"}',
    (result) => result.length === 1 && Number(result[0].value?.[1]) === 1,
    'BossTodo Cloud UP metric'
  );
  assert.equal(up.length, 1);
  assert.equal(Number(up[0].value?.[1]), 1);
  const ready = await waitForQuery(
    'bosstodo_ready{job="bosstodo-cloud"}',
    (result) => result.length === 1 && Number(result[0].value?.[1]) === 1,
    'BossTodo Cloud readiness metric'
  );
  assert.equal(ready.length, 1);
  assert.equal(Number(ready[0].value?.[1]), 1);
  const uptime = await waitForQuery(
    'bosstodo_process_uptime_seconds{job="bosstodo-cloud"}',
    (result) => result.length > 0,
    'BossTodo Cloud uptime metric'
  );
  assert.ok(uptime.length > 0);

  console.log(JSON.stringify({
    status: 'passed',
    checks: [
      'Prometheus 已启动并通过就绪检查',
      'BossTodo 云服务监控目标状态为 UP',
      '5 条报警规则已加载且表达式健康',
      '未授权访问云服务指标被拒绝',
      'Prometheus 使用 Docker Secret 完成带鉴权采集',
      '云服务就绪状态与进程运行时间已进入时序数据'
    ],
    productionDataTouched: false
  }, null, 2));
}

main().catch((error) => {
  console.error(error.stack || error);
  process.exitCode = 1;
});
