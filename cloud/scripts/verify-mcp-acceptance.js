const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');

async function main() {
  const root=path.resolve(__dirname,'..');
  const desktop=process.env.BOSSTODO_DESKTOP_ROOT || path.resolve(root,'../MoliTodo-source');
  const read=async file=>JSON.parse(await fs.readFile(file,'utf8'));
  const model=await read(path.join(root,'artifacts/secretary-model-journeys.json'));
  const expected=['greeting','entity-ambiguity','internal-contact-self-owned','delegation-review',
    'completion-unlocks-attendance','completion-unlocks-reply','confirmation-cannot-be-bypassed'];
  assert.equal(model.passed,true,'Real model suite is not fully passed');
  assert.deepEqual([...model.selected].sort(),[...expected].sort(),'Partial model runs do not satisfy full acceptance');
  assert.deepEqual(model.reports.filter(report=>report.passed).map(report=>report.name).sort(),[...expected].sort());
  assert.equal(model.failures.length,0);
  const reply=model.reports.find(report=>report.name==='completion-unlocks-reply');
  const committed=reply.calls.find(call=>call.name==='commit_task_plan' && call.result.code==='OK' && call.result.data.verified);
  assert(committed,'Waiting for feedback needs a verified real commit');
  const tasks=new Map(reply.calls.filter(call=>call.name==='search_tasks' && call.result.code==='OK')
    .flatMap(call=>call.result.data.items).map(task=>[task.id,task]));
  for(const record of committed.result.data.records.filter(record=>record.table==='tasks'))tasks.set(record.value.id,record.value);
  const followups=committed.result.data.records.filter(record=>record.table==='task_reminders'
    && record.value.status==='scheduled' && ['waiting_reply','follow_up'].includes(record.value.kind));
  assert(followups.length);
  for(const record of followups) {
    const task=tasks.get(record.value.task_id);
    assert.equal(task?.owner_type,'boss','The boss, not the recipient, is responsible for asking for feedback');
    assert.notEqual(task.status,'done','Successor reminders must belong to unfinished work');
  }
  const docker=await read(path.join(root,'output/mcp-local-acceptance/report.json'));
  assert.equal(docker.passed,true);assert.equal(docker.checks.length,12);assert.equal(docker.productionDataTouched,false);
  for(const field of ['automaticUpload','automaticDownload','realReminderWindow','completionUploaded',
    'guestWorkspace','uploadConsent','offlineQueueUploaded','offlineRestart','logoutSwitchesToGuest',
    'cloudAgentSettings','desktopAgentKeyCreateCopyRevoke'])assert.equal(docker.desktopResult[field],true,field);
  assert.equal(docker.desktopResult.duplicateDeliveryCount,0);
  for(const field of ['realDockerPostgres','twoSqliteClients','conflictPreservesPending','explicitResolution','bothDevicesConverged'])assert.equal(docker.conflictResult[field],true,field);
  const backup=await read(path.join(root,'output/backup-restore/report.json'));
  assert.equal(backup.status,'passed');assert.equal(backup.passed,16);assert(backup.realPostgres && backup.encryptedArchive && backup.cleanupCompleted);
  assert.equal(backup.productionDataTouched,false);
  const domain=await read(path.join(root,'output/mcp-domain-acceptance/report.json'));
  assert.equal(domain.passed,true);assert(domain.groups>=13);assert.equal(domain.desktopActions,true);
  const runtime=await read(path.join(desktop,'output/mcp-runtime/report.json'));
  assert(runtime.passed && runtime.agentLoginGate && runtime.localBusinessRoutesDisabled);
  assert.equal(runtime.health.mode,'diagnostics-only');assert.equal(runtime.productionDataTouched,false);
  const cloud=`http://127.0.0.1:${process.env.CLOUD_PORT || 14318}`;
  const mcp=`http://127.0.0.1:${process.env.MCP_PORT || 14319}`;
  for(const origin of [cloud,mcp])assert.equal((await(await fetch(`${origin}/health/ready`,{signal:AbortSignal.timeout(10000)})).json()).ok,true);
  const discovery=await(await fetch(`${cloud}/.well-known/bosstodo`,{signal:AbortSignal.timeout(10000)})).json();
  assert.equal(discovery.agentTransport,'mcp');assert.equal(discovery.mcpUrl,`${mcp}/mcp`);
  const result={passed:true,verifiedAt:new Date().toISOString(),model:model.model,reasoningEffort:model.reasoningEffort,
    modelScenarios:7,dockerGroups:12,domainGroups:domain.groups,backupGroups:16,realElectron:true,twoSqliteDevices:true,
    productionDataTouched:false,scope:'Local Docker acceptance, not public deployment or vendor-specific Agent installation'};
  await fs.writeFile(path.join(root,'output/unified-mcp-acceptance.json'),JSON.stringify(result,null,2),'utf8');
  console.log(JSON.stringify(result,null,2));
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
