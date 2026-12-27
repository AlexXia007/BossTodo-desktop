const assert=require('node:assert/strict');
const {secretaryRuntime}=require('./lib/test-secretary-runtime');

async function main() {
  const runtime=await secretaryRuntime();
  try {
    const account=await runtime.account('fixture-participant');
    await account.seed({contacts:[{key:'lu',name:'External contact',relationType:'external'}],tasks:[
      {key:'deal',title:'Deliver final cooperation result'},
      {key:'send',parentKey:'deal',title:'Send quote',participantIds:['lu']}
    ]});
    const tasks=(await account.call('search_tasks')).data.items;
    assert.equal(tasks.length,2);assert.equal(tasks.find(task=>task.title==='Send quote').participants.length,1);
    console.log('PASS real secretary fixtures: contact, parent task, child task and collaborator');
  } finally { await runtime.close(); }
}
main().catch(error=>{console.error(error.message);process.exit(1);});
