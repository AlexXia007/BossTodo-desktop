const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');

module.exports = async function testDockerConflict({desktop,cloud,account,ownerToken,request}) {
  const Repository = require(path.join(desktop,'src/infrastructure/persistence/bosstodo-repository'));
  const Service = require(path.join(desktop,'src/domain/services/bosstodo-service'));
  const SyncClient = require(path.join(desktop,'src/infrastructure/sync/sync-client'));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'bosstodo-docker-conflict-'));
  const stamp = crypto.randomUUID().slice(0,8), devices = [];
  try {
    for(const name of ['a','b']) {
      const deviceId=`docker_conflict_${stamp}_${name}`;
      await request(`/v1/spaces/${account.spaceId}/devices`,{id:deviceId,name:`Conflict test ${name}`});
      const repository=new Repository(path.join(directory,`${name}.db`));
      await repository.initialize();
      const session={serverUrl:cloud,issuer:account.issuer,subject:account.subject,accountId:account.accountId,
        spaceId:account.spaceId,deviceId,accessToken:ownerToken,restoreGeneration:account.restoreGeneration || 0};
      const service=new Service(repository),engine=new SyncClient({repository,getSession:async()=>session});
      devices.push({repository,service,engine});
      await repository.sync.bind(session,{consent:true});
      assert.equal((await engine.syncOnce()).phase,'synced',JSON.stringify(engine.state));
    }
    const [a,b]=devices;
    const task=await a.service.createTask({title:`Docker conflict ${stamp}`});
    assert.equal((await a.engine.syncOnce()).phase,'synced');
    assert.equal((await b.engine.syncOnce()).phase,'synced');
    await a.service.updateTask(task.id,{title:`Docker chosen A ${stamp}`});
    await b.service.updateTask(task.id,{title:`Docker pending B ${stamp}`});
    assert.equal((await a.engine.syncOnce()).phase,'synced');
    assert.equal((await b.engine.syncOnce()).phase,'conflict');
    const conflict=(await b.repository.sync.conflicts())[0];
    assert(conflict);assert.equal((await b.repository.getTask(task.id)).title,`Docker pending B ${stamp}`);
    assert((await b.repository.sync.pending()).length>0);
    const preview=await b.engine.previewConflict(conflict.operationId);
    const change=preview.changes.find(row=>row.table==='tasks');
    assert(change?.after && change.remote,'Conflict preview must contain both local after and cloud remote records');
    assert.equal(change.after.title,`Docker pending B ${stamp}`);
    assert.equal(change.remote.title,`Docker chosen A ${stamp}`);
    await b.repository.sync.stageResolution({operationId:preview.operationId,resolutionId:crypto.randomUUID(),
      revision:preview.revision,choices:preview.changes.filter(row=>row.conflicts.length).map(row=>({
        table:row.table,key:row.key,side:'remote'
      }))});
    assert.equal((await b.engine.syncOnce()).phase,'synced',JSON.stringify(b.engine.state));
    assert.equal((await a.engine.syncOnce()).phase,'synced');
    for(const device of devices) {
      assert.equal((await device.repository.getTask(task.id)).title,`Docker chosen A ${stamp}`);
      assert.equal((await device.repository.sync.pending()).length,0);
      assert.equal((await device.repository.sync.conflicts()).length,0);
    }
    return {realDockerPostgres:true,twoSqliteClients:true,conflictPreservesPending:true,
      explicitResolution:true,bothDevicesConverged:true,productionDataTouched:false,isolatedDataDir:directory};
  } finally {
    for(const device of devices) { await device.engine.stop();await device.repository.close(); }
  }
};
