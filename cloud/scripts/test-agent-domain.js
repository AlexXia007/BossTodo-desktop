const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { Pool } = require('pg');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { freePort } = require('./lib/test-cloud-runtime');
const { loadSchema } = require('./lib/load-schema');
const { stopTestPostgres } = require('./lib/stop-test-postgres');
const CloudSyncService = require('../src/sync-service');
const { AgentDomainService,SCOPES } = require('../src/agent-domain-service');
const { createApp } = require('../src/app');
const { createVerifier } = require('../src/auth');
const { CloudReminderStore } = require('../src/reminders/store');
const { ReminderWorker } = require('../src/reminder-worker');

async function main() {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const { generateKeyPair,exportJWK,SignJWT } = await import('jose');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'bosstodo-agent-test-'));
  const password = crypto.randomBytes(32).toString('hex'), port = await freePort();
  const postgres = new EmbeddedPostgres({ databaseDir:path.join(directory,'db'),user:'test_admin',password,port,
    persistent:true,authMethod:'scram-sha-256',initdbFlags:['--encoding=UTF8','--locale=C'],postgresFlags:['-h','127.0.0.1'],onLog(){},onError(){} });
  let admin,pool,workerPool,app,jwks,started=false;
  const clients=[];
  let passes=0;
  const pass = name => { passes++; console.log(`PASS ${name}`); };
  try {
    await postgres.initialise(); await postgres.start(); started=true;
    admin=new Pool({host:'127.0.0.1',port,database:'postgres',user:'test_admin',password});
    await admin.query(await loadSchema());
    for (const role of ['bosstodo_app','bosstodo_reminder_worker']) {
      await admin.query(`CREATE ROLE ${role} LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
      await admin.query(`GRANT USAGE ON SCHEMA public TO ${role}`);
      await admin.query(`GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO ${role}`);
    }
    pool=new Pool({host:'127.0.0.1',port,database:'postgres',user:'bosstodo_app',password});
    workerPool=new Pool({host:'127.0.0.1',port,database:'postgres',user:'bosstodo_reminder_worker',password});
    const sync=new CloudSyncService(pool),domain=new AgentDomainService(sync,{ownerClientId:'desktop',ownerClientIds:['desktop','mobile']});
    domain.assertOwner({clientId:'mobile'});
    await sync.assertSafeRole();
    const keys=await generateKeyPair('RS256');
    const key={...await exportJWK(keys.publicKey),kid:'test',alg:'RS256',use:'sig'};
    jwks=http.createServer((_q,r)=>{r.setHeader('content-type','application/json');r.end(JSON.stringify({keys:[key]}));});
    await new Promise(resolve=>jwks.listen(0,'127.0.0.1',resolve));
    const issuer=`http://127.0.0.1:${jwks.address().port}`;
    const verify=createVerifier({issuer,audience:'bosstodo-cloud',jwksUrl:issuer,allowLoopback:true});
    const sign=(sub,client,scopes=SCOPES)=>new SignJWT({email:`${sub}@example.test`,email_verified:true,sid:`${sub}-${client}`,azp:client,scope:scopes.join(' ')})
      .setProtectedHeader({alg:'RS256',kid:'test'}).setSubject(sub).setIssuer(issuer).setAudience('bosstodo-cloud').setIssuedAt().setExpirationTime('10m').sign(keys.privateKey);
    const ownerToken=await sign('alice','desktop'),mobileToken=await sign('alice','mobile'),agentToken=await sign('alice','codex'),bobToken=await sign('bob','codex');
    const owner=await verify(`Bearer ${ownerToken}`),mobile=await verify(`Bearer ${mobileToken}`),agent=await verify(`Bearer ${agentToken}`),bob=await verify(`Bearer ${bobToken}`);
    const account=await sync.account(owner),accountB=await sync.account(bob);
    await domain.grant(owner,{clientId:'codex',scopes:SCOPES});
    await domain.grant({...bob,clientId:'desktop'},{clientId:'codex',scopes:SCOPES});
    const origin=`http://127.0.0.1:${await freePort()}`;
    const store=new CloudReminderStore(pool);
    app=createApp({service:sync,verify,agentDomain:domain,reminders:store,metadata:{origin,issuer,clientId:'desktop'}});
    let rateWindow={until:0,count:0};
    app.addHook('onResponse',async()=>{
      if(Date.now()>=rateWindow.until)rateWindow={until:Date.now()+60000,count:0};
      rateWindow.count++;
    });
    const rateBudget=async()=>{
      if(rateWindow.count>=220)await new Promise(resolve=>setTimeout(resolve,Math.max(0,rateWindow.until-Date.now())+250));
    };
    await app.listen({host:'127.0.0.1',port:Number(new URL(origin).port)});
    const connect=async token=>{
      const client=new Client({name:'isolated-acceptance',version:'1.0.0'});
      const transport=new StreamableHTTPClientTransport(new URL(`${origin}/mcp`),{requestInit:{headers:{authorization:`Bearer ${token}`}}});
      await client.connect(transport);clients.push(client);return client;
    };
    const client=await connect(agentToken),clientB=await connect(bobToken);
    const call=async(tool,input={},expected='OK',target=client)=>{
      await rateBudget();
      const result=await target.callTool({name:tool,arguments:input});
      const envelope=JSON.parse(result.content[0].text);
      assert.equal(envelope.code,expected,JSON.stringify(envelope));
      assert.equal(Boolean(result.isError),expected!=='OK');
      return envelope.data;
    };
    const req=async(route,body,token=ownerToken,method=body?'POST':'GET')=>{
      await rateBudget();
      const r=await fetch(`${origin}${route}`,{method,headers:{authorization:`Bearer ${token}`,'content-type':'application/json'},...(body?{body:JSON.stringify(body)}:{})});
      return {status:r.status,body:await r.json()};
    };
    assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), require('../src/mcp/constants').TOOL_NAMES);
    const context=await call('get_context');
    assert.equal(context.spaceId,account.spaceId);
    assert.equal(context.localDate,new Date(context.now).toLocaleDateString('sv-SE',{timeZone:context.timezone}));
    assert.match(context.localTime,/^\d{2}:\d{2}:\d{2}$/);
    assert.equal(context.personalization.version, 0);
    assert.equal(context.personalization.prompt, '');
    const personalizationPatch = await req('/v1/account/personalization', {
      fields: { personalInfo: '隔离测试老板', schedulingHabits: '重要会议提前一天提醒', assistantSettings: '只问关键问题' }, expectedVersion: 0
    }, ownerToken, 'PATCH');
    assert.equal(personalizationPatch.status, 200, JSON.stringify(personalizationPatch.body));
    assert.equal(personalizationPatch.body.version, 1);
    assert.match(personalizationPatch.body.prompt, /隔离测试老板/);
    const contextWithPersonalization = await call('get_context');
    assert.equal(contextWithPersonalization.personalization.version, 1);
    assert.match(contextWithPersonalization.personalization.prompt, /只问关键问题/);
    assert.equal((await req('/v1/account/personalization')).body.fields.personalInfo, '隔离测试老板');
    const stalePersonalization = await req('/v1/account/personalization', {
      fields: { personalInfo: '旧版本覆盖', schedulingHabits: '', assistantSettings: '' }, expectedVersion: 0
    }, ownerToken, 'PATCH');
    assert.equal(stalePersonalization.status, 409, JSON.stringify(stalePersonalization.body));
    assert.equal(stalePersonalization.body.code, 'PERSONALIZATION_CONFLICT');
    const oversizedPersonalization = await req('/v1/account/personalization', {
      fields: { personalInfo: 'x'.repeat(1201), schedulingHabits: '', assistantSettings: '' }, expectedVersion: 1
    }, ownerToken, 'PATCH');
    assert.equal(oversizedPersonalization.status, 400);
    assert.equal(oversizedPersonalization.body.code, 'PERSONALIZATION_TOO_LONG');
    assert.equal((await req('/v1/account/personalization', {
      fields: { personalInfo: 'Agent 不得改写', schedulingHabits: '', assistantSettings: '' }, expectedVersion: 1
    }, agentToken, 'PATCH')).status, 403);
    pass('account personalization is versioned, owner-scoped, and included in MCP context');
    assert.equal((await fetch(`${origin}/mcp`,{method:'POST',headers:{'content-type':'application/json'},body:'{}'})).status,401);
    await call('search_tasks',{spaceId:account.spaceId},'SPACE_SCOPE_DENIED',clientB);
    assert.equal((await req('/v1/account',null,agentToken)).status,403);
    const ungrantedToken=await sign('alice','ungranted-agent');
    assert.equal((await fetch(`${origin}/mcp`,{method:'POST',headers:{authorization:`Bearer ${ungrantedToken}`,'content-type':'application/json'},body:'{}'})).status,403);
    const readOnlyToken=await sign('alice','codex',['tasks:read']);
    const readOnly=await connect(readOnlyToken);
    await call('preview_task_plan',{plan:{tasks:[{key:'deny',title:'No write scope'}]}},'SCOPE_DENIED',readOnly);
    await call('search_contacts',{},'SCOPE_DENIED',readOnly);
    pass('signed JWT, MCP discovery, default space, cross-account denial, raw API bypass denied');
    await call('preview_task_plan',{plan:{tasks:[],contacts:[]}},'MCP_TOOL_ERROR');
    await call('preview_task_plan',{plan:{tasks:[{key:'x',title:'bad owner',ownerType:'contact'}]}},'CONTACT_REQUIRED');
    pass('empty greeting payload does not create tasks; contact owner cannot omit identity');
    let revisionPlan={contacts:[{key:'person',name:'Revision contact',relationType:'internal'}],tasks:[
      {key:'revision',title:'Revision draft',scheduleMode:'point',dueAt:new Date(Date.now()+86400000).toISOString(),
        reminders:[{beforeMinutes:0,message:'Original reminder'}]}
    ]};
    let currentDraft=await call('preview_task_plan',{plan:revisionPlan});
    const independentDraft=await call('preview_task_plan',{plan:{tasks:[{key:'independent',title:'Unrelated draft'}]}});
    for(const revise of [
      plan=>{plan.contacts[0].name='Corrected contact';},
      plan=>{plan.tasks[0].ownerType='contact';plan.tasks[0].ownerContactId='person';},
      plan=>{plan.tasks[0].dueAt=new Date(Date.now()+2*86400000).toISOString();},
      plan=>{plan.tasks[0].reminders[0].beforeMinutes=10;}
    ]) {
      assert.equal((await req(`/v1/agent-plans/${currentDraft.confirmationId}/confirm`,{payloadHash:currentDraft.payloadHash})).status,200);
      const old=currentDraft;
      revisionPlan=structuredClone(revisionPlan);revise(revisionPlan);
      currentDraft=await call('preview_task_plan',{plan:revisionPlan,replacesConfirmationId:old.confirmationId});
      assert.equal(currentDraft.replacesConfirmationId,old.confirmationId);
      await call('commit_task_plan',{confirmationId:old.confirmationId,expectedVersion:old.expectedVersion,
        idempotencyKey:crypto.randomUUID()},'CONFIRMATION_EXPIRED');
      await call('commit_task_plan',{confirmationId:currentDraft.confirmationId,expectedVersion:currentDraft.expectedVersion,
        idempotencyKey:crypto.randomUUID()},'CONFIRMATION_REQUIRED');
    }
    await call('preview_task_plan',{plan:revisionPlan,replacesConfirmationId:currentDraft.confirmationId},'CONFIRMATION_NOT_FOUND',clientB);
    await domain.grant(owner,{clientId:'other-agent',scopes:SCOPES});
    const otherAgent=await connect(await sign('alice','other-agent'));
    await call('preview_task_plan',{plan:revisionPlan,replacesConfirmationId:currentDraft.confirmationId},'CONFIRMATION_NOT_FOUND',otherAgent);
    await call('preview_task_plan',{plan:{tasks:[{key:'bad-replacement',title:'Invalid replacement',ownerType:'contact'}]},
      replacesConfirmationId:currentDraft.confirmationId},'CONTACT_REQUIRED');
    assert.equal((await req(`/v1/agent-plans/${currentDraft.confirmationId}`)).body.draft.status,'draft');
    assert.equal((await req(`/v1/agent-plans/${independentDraft.confirmationId}`)).body.draft.status,'draft');
    assert.equal((await call('search_tasks')).items.length,0);
    pass('contact, owner, time and reminder revisions invalidate only the replaced confirmation; other accounts and Agents cannot replace it');
    const plan={contacts:[{key:'supplier',name:'Test supplier',relationType:'external',phone:'test-number',notes:'preserve this note'}],tasks:[
      {key:'root',title:'Deliver prototype',expectedResult:'Reviewed prototype'},
      {key:'delegate',parentKey:'root',title:'Supplier prepares prototype',ownerType:'contact',ownerContactId:'supplier',participantIds:['supplier']},
      {key:'check',parentKey:'root',title:'Review prototype',dependsOn:['delegate'],scheduleMode:'point',dueAt:new Date(Date.now()+60000).toISOString(),
        reminders:[{beforeMinutes:5,message:'Check prototype',kind:'do'}]}
    ]};
    const draft=await call('preview_task_plan',{plan});
    assert.equal((await call('search_tasks')).items.length,0);
    const commit={plan,confirmationId:draft.confirmationId,expectedVersion:draft.expectedVersion,idempotencyKey:crypto.randomUUID()};
    await call('commit_task_plan',commit,'CONFIRMATION_REQUIRED');
    assert.equal((await req(`/v1/agent-plans/${draft.confirmationId}/confirm`,{payloadHash:draft.payloadHash},agentToken)).status,403);
    assert.equal((await req(`/v1/agent-plans/${draft.confirmationId}/confirm`,{payloadHash:draft.payloadHash})).status,200);
    await call('commit_task_plan',{...commit,plan:{...plan,tasks:[...plan.tasks,{key:'extra',title:'Unconfirmed'}]}},'CONFIRMATION_CHANGED');
    const written=await call('commit_task_plan',commit);
    assert(written.verified);
    assert.equal((await call('commit_task_plan',commit)).replayed,true);
    assert.equal((await call('search_tasks')).items.length,3);
    const multiword=await call('search_tasks',{query:'prototype   Supplier'});
    assert.equal(multiword.items.length,3);
    assert.equal(multiword.items[0].title,'Supplier prepares prototype');
    assert.equal((await call('search_tasks',{query:'no-such-fixture'})).items.length,0);
    const multiwordPage=await call('search_tasks',{query:'prototype Supplier',limit:1});
    assert.equal(multiwordPage.items[0].id,multiword.items[0].id);
    assert.equal((await call('search_tasks',{query:'prototype Supplier',limit:1,cursor:multiwordPage.nextCursor})).items[0].id,multiword.items[1].id);
    assert.equal((await call('search_tasks',{},'OK',clientB)).items.length,0);
    const existingContact=(await call('search_contacts')).items[0];
    const contactPlan={contacts:[{key:'existing',id:existingContact.id,name:existingContact.name,relationType:'external',organization:'Updated company'}]};
    const contactDraft=await call('preview_task_plan',{plan:contactPlan});
    await req(`/v1/agent-plans/${contactDraft.confirmationId}/confirm`,{payloadHash:contactDraft.payloadHash});
    const serverDraftCommit={confirmationId:contactDraft.confirmationId,expectedVersion:contactDraft.expectedVersion,idempotencyKey:crypto.randomUUID()};
    await call('commit_task_plan',serverDraftCommit);
    assert.equal((await call('commit_task_plan',serverDraftCommit)).replayed,true);
    const savedContact=(await call('search_contacts')).items[0];
    assert.equal(savedContact.phone,'test-number');assert.equal(savedContact.notes,'preserve this note');
    pass('preview no task writes; owner-only confirmation; altered plan denied; atomic write/readback; retries deduplicated');
    const tasks=(await call('search_tasks')).items;
    const delegated=tasks.find(t=>t.title==='Supplier prepares prototype'),check=tasks.find(t=>t.title==='Review prototype');
    assert.equal(delegated.participants.length,1);assert.equal(delegated.participants[0].contact_id,delegated.owner_contact_id);
    assert.deepEqual(check.dependencies,[delegated.id]);assert.equal(check.reminders.length,1);
    const rootTask=tasks.find(t=>t.title==='Deliver prototype');
    assert.equal(rootTask.childIds.length,2);
    await call('preview_task_plan',{plan:{mutation:{tool:'complete_task',input:{taskId:rootTask.id}}}},'CHILD_TASKS_INCOMPLETE');
    await call('preview_task_plan',{plan:{mutation:{tool:'complete_task',input:{taskId:check.id}}}},'PREDECESSOR_INCOMPLETE');
    const approve=async(tool,input)=>{
      const d=await call('preview_task_plan',{plan:{mutation:{tool,input}}});
      const confirmed=await req(`/v1/agent-plans/${d.confirmationId}/confirm`,{payloadHash:d.payloadHash});
      assert.equal(confirmed.status,200,JSON.stringify(confirmed.body));
      return call(tool,{...input,confirmationId:d.confirmationId,expectedVersion:d.expectedVersion,idempotencyKey:crypto.randomUUID()});
    };
    const bookingSeed=await call('preview_task_plan',{plan:{tasks:[
      {key:'batch-root',title:'Batch future commitment'},
      {key:'batch-book',parentKey:'batch-root',title:'Batch preparation'}
    ]}});
    await req(`/v1/agent-plans/${bookingSeed.confirmationId}/confirm`,{payloadHash:bookingSeed.payloadHash});
    await call('commit_task_plan',{confirmationId:bookingSeed.confirmationId,expectedVersion:bookingSeed.expectedVersion,idempotencyKey:crypto.randomUUID()});
    const beforeBatch=(await call('search_tasks')).items;
    const batchRoot=beforeBatch.find(task=>task.title==='Batch future commitment');
    const batchBook=beforeBatch.find(task=>task.title==='Batch preparation');
    const invalidBatch={actions:[{tool:'complete_task',input:{taskId:batchBook.id}},
      {tool:'create_reminder',input:{taskId:batchRoot.id,reminder:{beforeMinutes:50}}}]};
    await call('preview_task_plan',{plan:{actions:[{tool:'complete_task',input:{taskId:batchBook.id}},
      {tool:'create_reminder',input:{taskId:batchBook.id,reminder:{remindAt:new Date(Date.now()+86400000).toISOString()}}}]}},'ALREADY_COMPLETED');
    await call('preview_task_plan',{plan:invalidBatch},'REMINDER_TIME_REQUIRED');
    assert.equal((await call('search_tasks')).items.find(task=>task.id===batchBook.id).status,'todo');
    const batchStart=new Date(Date.now()+86400000).toISOString(),batchEnd=new Date(Date.parse(batchStart)+3600000).toISOString();
    const batchPlan={actions:[
      {tool:'complete_task',input:{taskId:batchBook.id,note:'Preparation is done, commitment is not'}},
      {tool:'update_task',input:{taskId:batchRoot.id,patch:{scheduleMode:'range',startAt:batchStart,endAt:batchEnd,detail:'Intermediate'}}},
      {tool:'update_task',input:{taskId:batchRoot.id,patch:{detail:'Final details'}}},
      {tool:'create_reminder',input:{taskId:batchRoot.id,reminder:{beforeMinutes:50,message:'Depart for future commitment'}}}
    ]};
    const noReminderScope=await connect(await sign('alice','codex',['tasks:read','tasks:write']));
    await call('preview_task_plan',{plan:batchPlan},'SCOPE_DENIED',noReminderScope);
    const batchDraft=await call('preview_task_plan',{plan:batchPlan});
    const batchTiming=batchDraft.schedulePreview.find(task=>task.title===batchRoot.title);
    assert.equal(batchTiming.startAt,batchStart);
    assert.equal(Date.parse(batchTiming.reminders[0].remindAt),Date.parse(batchStart)-50*60000);
    assert.equal(batchDraft.schedulePreview.find(task=>task.title===batchBook.title).status,'done');
    assert.equal((await call('search_tasks')).items.find(task=>task.id===batchBook.id).status,'todo');
    const ownerDraft=(await req(`/v1/agent-plans/${batchDraft.confirmationId}`)).body.draft;
    assert.equal(ownerDraft.plan.input.plan.actions.length,4);assert.equal(ownerDraft.entityNames[batchBook.id],batchBook.title);
    await req(`/v1/agent-plans/${batchDraft.confirmationId}/confirm`,{payloadHash:batchDraft.payloadHash});
    const batchCommit={confirmationId:batchDraft.confirmationId,expectedVersion:batchDraft.expectedVersion,idempotencyKey:crypto.randomUUID()};
    await call('commit_task_plan',{...batchCommit,plan:{actions:batchPlan.actions.slice(0,3)}},'CONFIRMATION_CHANGED');
    const batchReceipt=await call('commit_task_plan',batchCommit);
    assert(batchReceipt.verified);assert.equal(batchReceipt.revision,batchDraft.expectedVersion+1);
    assert.equal(batchReceipt.records.filter(record=>record.table==='tasks').length,2);
    assert.equal((await call('commit_task_plan',batchCommit)).replayed,true);
    const batchAfter=(await call('search_tasks')).items;
    assert.equal(batchAfter.find(task=>task.id===batchBook.id).status,'done');
    const finalRoot=batchAfter.find(task=>task.id===batchRoot.id);
    assert.equal(finalRoot.status,'todo');assert.equal(finalRoot.detail,'Final details');
    assert.equal(finalRoot.start_at,batchStart);assert.equal(finalRoot.reminders.length,1);
    assert.equal(Date.parse(finalRoot.reminders[0].remind_at),Date.parse(batchStart)-50*60000);
    for(const task of [batchRoot,batchBook]) {
      const taskAudit=(await call('get_audit_records',{taskId:task.id})).items;
      assert(taskAudit.some(record=>record.audit_id===batchReceipt.auditId),'Batch writes must be discoverable by each affected task');
      assert(taskAudit.some(record=>record.details.replayed && record.details.originalAuditId===batchReceipt.auditId),'Retries must retain affected task audit links');
      assert(!taskAudit.some(record=>record.entity_id!==task.id && !record.details.affectedTaskIds?.includes(task.id)));
    }
    const reminderOnlyDraft=await call('preview_task_plan',{plan:{actions:[{tool:'create_reminder',input:{taskId:batchRoot.id,
      reminder:{remindAt:new Date(Date.parse(batchStart)+1800000).toISOString(),message:'Only a reminder changes'}}}]}});
    await req(`/v1/agent-plans/${reminderOnlyDraft.confirmationId}/confirm`,{payloadHash:reminderOnlyDraft.payloadHash});
    const reminderOnlyReceipt=await call('commit_task_plan',{confirmationId:reminderOnlyDraft.confirmationId,
      expectedVersion:reminderOnlyDraft.expectedVersion,idempotencyKey:crypto.randomUUID()});
    assert((await call('get_audit_records',{taskId:batchRoot.id})).items.some(record=>record.audit_id===reminderOnlyReceipt.auditId));
    pass('completion, successor timing and reminder are one confirmed atomic plan; invalid batches and scope bypass denied');
    await call('preview_task_plan',{plan:{mutation:{tool:'create_reminder',input:{taskId:rootTask.id,
      reminder:{kind:'follow_up',remindAt:new Date(Date.now()+3600000).toISOString()}}}}},'CONTACT_REQUIRED');
    const complete=await approve('complete_task',{taskId:delegated.id,note:'Delivered'});
    assert.deepEqual(complete.successorReview.existingTaskIds,[check.id]);
    await call('preview_task_plan',{plan:{mutation:{tool:'create_reminder',input:{taskId:delegated.id,
      reminder:{remindAt:new Date(Date.now()+3600000).toISOString()}}}}},'ALREADY_COMPLETED');
    await approve('update_task',{taskId:check.id,patch:{detail:'Only update detail'}});
    const updated=(await call('search_tasks')).items.find(t=>t.id===check.id);
    assert.equal(updated.title,check.title);assert.equal(updated.due_at,check.due_at);
    const stale=await call('preview_task_plan',{plan:{mutation:{tool:'update_task',input:{taskId:check.id,patch:{detail:'Stale'}}}}});
    await req(`/v1/agent-plans/${stale.confirmationId}/confirm`,{payloadHash:stale.payloadHash});
    await approve('update_task',{taskId:check.id,patch:{detail:'Newer'}});
    await call('update_task',{taskId:check.id,patch:{detail:'Stale'},confirmationId:stale.confirmationId,expectedVersion:stale.expectedVersion,idempotencyKey:crypto.randomUUID()},'VERSION_CONFLICT');
    pass('dependency blocks premature completion; completion returns successor review obligations');

    const reviewSeed=await call('preview_task_plan',{plan:{tasks:[
      {key:'review-root',title:'待验收的交付',acceptanceRequired:true},
      {key:'review-child',parentKey:'review-root',title:'已交付材料'}
    ]}});
    await req(`/v1/agent-plans/${reviewSeed.confirmationId}/confirm`,{payloadHash:reviewSeed.payloadHash});
    await call('commit_task_plan',{confirmationId:reviewSeed.confirmationId,expectedVersion:reviewSeed.expectedVersion,idempotencyKey:crypto.randomUUID()});
    let reviewTasks=(await call('search_tasks')).items;
    const reviewRoot=reviewTasks.find(task=>task.title==='待验收的交付');
    const reviewChild=reviewTasks.find(task=>task.title==='已交付材料');
    await approve('complete_task',{taskId:reviewChild.id,note:'材料已经交付'});
    await approve('complete_task',{taskId:reviewRoot.id,note:'提交老板验收'});
    reviewTasks=(await call('search_tasks')).items;
    assert.equal(reviewTasks.find(task=>task.id===reviewRoot.id).status,'pending_review');
    const accepted=await approve('review_task',{taskId:reviewRoot.id,accepted:true,note:'验收通过'});
    assert(accepted.verified);
    assert.equal((await call('search_tasks')).items.find(task=>task.id===reviewRoot.id).status,'done');

    const mobileSeed=await call('preview_task_plan',{plan:{tasks:[
      {key:'mobile-complete',title:'移动端完成闭环验证'},
      {key:'mobile-review',title:'移动端验收闭环验证',acceptanceRequired:true}
    ]}});
    await req(`/v1/agent-plans/${mobileSeed.confirmationId}/confirm`,{payloadHash:mobileSeed.payloadHash});
    await call('commit_task_plan',{confirmationId:mobileSeed.confirmationId,expectedVersion:mobileSeed.expectedVersion,idempotencyKey:crypto.randomUUID()});
    const mobileTasks=(await call('search_tasks')).items;
    const mobileComplete=mobileTasks.find(task=>task.title==='移动端完成闭环验证');
    const mobileReview=mobileTasks.find(task=>task.title==='移动端验收闭环验证');
    const mobileDevice='ios_test_device';
    await sync.registerDevice(mobile,account.spaceId,{id:mobileDevice,name:'iOS acceptance'});
    const mobilePost=async (route,body) => {
      const response=await fetch(`${origin}${route}`,{method:'POST',headers:{authorization:`Bearer ${mobileToken}`,'content-type':'application/json','x-device-id':mobileDevice},body:JSON.stringify(body || {})});
      return {status:response.status,body:await response.json()};
    };
    const mobileCompleteResponse=await mobilePost(`/v1/spaces/${account.spaceId}/tasks/${mobileComplete.id}/complete`,{note:'iOS 已完成'});
    assert.equal(mobileCompleteResponse.status,200,JSON.stringify(mobileCompleteResponse.body));
    assert.equal(mobileCompleteResponse.body.verified,true);
    assert.equal(mobileCompleteResponse.body.source,'first_party_mobile');
    let mobileAfter=(await call('search_tasks')).items;
    assert.equal(mobileAfter.find(task=>task.id===mobileComplete.id).status,'done');
    const mobileReviewComplete=await mobilePost(`/v1/spaces/${account.spaceId}/tasks/${mobileReview.id}/complete`,{note:'iOS 提交验收'});
    assert.equal(mobileReviewComplete.status,200,JSON.stringify(mobileReviewComplete.body));
    mobileAfter=(await call('search_tasks')).items;
    assert.equal(mobileAfter.find(task=>task.id===mobileReview.id).status,'pending_review');
    const mobileReviewResponse=await mobilePost(`/v1/spaces/${account.spaceId}/tasks/${mobileReview.id}/review`,{accepted:true,note:'iOS 验收通过'});
    assert.equal(mobileReviewResponse.status,200,JSON.stringify(mobileReviewResponse.body));
    assert.equal(mobileReviewResponse.body.verified,true);
    mobileAfter=(await call('search_tasks')).items;
    assert.equal(mobileAfter.find(task=>task.id===mobileReview.id).status,'done');
    const mobileAudit=await sync.scoped(owner,async db=>(await db.query("SELECT * FROM audit_records WHERE account_id=$1 AND action IN ('complete_task','review_task') AND actor_type='owner' ORDER BY created_at DESC LIMIT 2",[owner.accountId])).rows);
    assert.equal(mobileAudit.length,2);
    assert(mobileAudit.every(record=>record.details.source==='first_party_mobile'));
    pass('iOS first-party client completes and reviews tasks through cloud owner routes with readback and audit');

    const mobileStateSeed=await call('preview_task_plan',{plan:{tasks:[
      {key:'mobile-chain-a',title:'移动端链第一步'},
      {key:'mobile-chain-b',title:'移动端链第二步',dependsOn:['mobile-chain-a']},
      {key:'mobile-abandon',title:'移动端放弃验证'},
      {key:'mobile-delete',title:'移动端删除验证'}
    ]}});
    await req(`/v1/agent-plans/${mobileStateSeed.confirmationId}/confirm`,{payloadHash:mobileStateSeed.payloadHash});
    await call('commit_task_plan',{confirmationId:mobileStateSeed.confirmationId,expectedVersion:mobileStateSeed.expectedVersion,idempotencyKey:crypto.randomUUID()});
    let mobileStateTasks=(await call('search_tasks')).items;
    const mobileChainIds=['移动端链第一步','移动端链第二步'].map(title=>mobileStateTasks.find(task=>task.title===title).id);
    const mobileReorderResponse=await mobilePost(`/v1/spaces/${account.spaceId}/tasks/reorder`,{orderedIds:[mobileChainIds[1],mobileChainIds[0]]});
    assert.equal(mobileReorderResponse.status,200,JSON.stringify(mobileReorderResponse.body));
    const mobileAbandon=mobileStateTasks.find(task=>task.title==='移动端放弃验证');
    const mobileDelete=mobileStateTasks.find(task=>task.title==='移动端删除验证');
    assert.equal((await mobilePost(`/v1/spaces/${account.spaceId}/tasks/${mobileAbandon.id}/abandon`,{note:'iOS 放弃'})).status,200);
    assert.equal((await mobilePost(`/v1/spaces/${account.spaceId}/tasks/${mobileDelete.id}/delete`,{note:'iOS 删除'})).status,200);
    const mobileStateRows=await sync.scoped(owner,async db=>(await db.query(
      "SELECT id,is_abandoned,is_deleted FROM tasks WHERE account_id=$1 AND id=ANY($2::text[])",[owner.accountId,[mobileAbandon.id,mobileDelete.id]])).rows);
    assert.equal(mobileStateRows.find(row=>row.id===mobileAbandon.id).is_abandoned,1);
    assert.equal(mobileStateRows.find(row=>row.id===mobileDelete.id).is_deleted,1);
    pass('iOS first-party client reorders a task chain and applies abandon/delete subtree actions');

    const rejectSeed=await call('preview_task_plan',{plan:{tasks:[
      {key:'reject-root',title:'需要返工的交付',acceptanceRequired:true},
      {key:'reject-child',parentKey:'reject-root',title:'返工前材料'}
    ]}});
    await req(`/v1/agent-plans/${rejectSeed.confirmationId}/confirm`,{payloadHash:rejectSeed.payloadHash});
    await call('commit_task_plan',{confirmationId:rejectSeed.confirmationId,expectedVersion:rejectSeed.expectedVersion,idempotencyKey:crypto.randomUUID()});
    reviewTasks=(await call('search_tasks')).items;
    const rejectRoot=reviewTasks.find(task=>task.title==='需要返工的交付');
    const rejectChild=reviewTasks.find(task=>task.title==='返工前材料');
    await approve('complete_task',{taskId:rejectChild.id});
    await approve('complete_task',{taskId:rejectRoot.id});
    const reworkDue=new Date(Date.now()+86400000).toISOString();
    const rejected=await approve('review_task',{taskId:rejectRoot.id,accepted:false,note:'请补齐数据来源',rework:{title:'按意见补齐数据来源',dueAt:reworkDue,expectedResult:'数据来源完整'}});
    assert(rejected.verified);
    const rejectedTasks=(await call('search_tasks')).items;
    assert.equal(rejectedTasks.find(task=>task.id===rejectRoot.id).acceptance_status,'rejected');
    assert.equal(rejectedTasks.some(task=>task.parent_task_id===rejectRoot.id && task.title==='按意见补齐数据来源'),true);
    pass('验收通过关闭事项；验收退回在原任务下原子创建返工子任务并保留意见');

    const chainSeed=await call('preview_task_plan',{plan:{tasks:[
      {key:'chain-a',title:'链第一步'},
      {key:'chain-b',title:'链第二步',dependsOn:['chain-a']},
      {key:'chain-c',title:'链第三步',dependsOn:['chain-b']}
    ]}});
    await req(`/v1/agent-plans/${chainSeed.confirmationId}/confirm`,{payloadHash:chainSeed.payloadHash});
    await call('commit_task_plan',{confirmationId:chainSeed.confirmationId,expectedVersion:chainSeed.expectedVersion,idempotencyKey:crypto.randomUUID()});
    let chainTasks=(await call('search_tasks')).items;
    const chainIds=['链第一步','链第二步','链第三步'].map(title=>chainTasks.find(task=>task.title===title).id);
    const reordered=await approve('reorder_task_chain',{orderedIds:[chainIds[2],chainIds[0],chainIds[1]]});
    assert(reordered.verified);
    chainTasks=(await call('search_tasks')).items;
    const ordered=chainTasks.filter(task=>chainIds.includes(task.id)).sort((left,right)=>left.sort_order-right.sort_order);
    assert.deepEqual(ordered.map(task=>task.title),['链第三步','链第一步','链第二步']);
    assert.deepEqual(ordered.find(task=>task.title==='链第一步').dependencies,[chainIds[2]]);
    assert.deepEqual(ordered.find(task=>task.title==='链第二步').dependencies,[chainIds[0]]);
    pass('任务链重排同时更新同层排序和链内前置关系');

    const stateSeed=await call('preview_task_plan',{plan:{tasks:[
      {key:'abandon-root',title:'待放弃事项'},
      {key:'abandon-child',parentKey:'abandon-root',title:'待放弃子事项'},
      {key:'delete-root',title:'待删除事项'},
      {key:'delete-child',parentKey:'delete-root',title:'待删除子事项'}
    ]}});
    await req(`/v1/agent-plans/${stateSeed.confirmationId}/confirm`,{payloadHash:stateSeed.payloadHash});
    await call('commit_task_plan',{confirmationId:stateSeed.confirmationId,expectedVersion:stateSeed.expectedVersion,idempotencyKey:crypto.randomUUID()});
    let stateTasks=(await call('search_tasks')).items;
    const abandonRoot=stateTasks.find(task=>task.title==='待放弃事项');
    const deleteRoot=stateTasks.find(task=>task.title==='待删除事项');
    const abandoned=await approve('abandon_task',{taskId:abandonRoot.id,note:'业务方向取消'});
    const deleted=await approve('delete_task',{taskId:deleteRoot.id,note:'移入垃圾箱'});
    assert(abandoned.verified && deleted.verified);
    stateTasks=(await call('search_tasks')).items;
    assert.equal(stateTasks.find(task=>task.id===abandonRoot.id).is_abandoned,1);
    assert.equal(stateTasks.some(task=>task.id===deleteRoot.id),false);
    pass('放弃和删除按任务树原子处理，关联事项进入正确状态并留存同步记录');

    const device='desktop_test_a';
    await sync.registerDevice(owner,account.spaceId,{id:device,name:'Test desktop A'});
    const pull=await sync.pull(owner,account.spaceId,device,0,undefined,{revision:0,hash:'0'.repeat(64)});
    assert(pull.batches.some(b=>b.records.some(r=>r.table==='tasks'&&r.value?.id===check.id)));
    pass('MCP writes reach the existing desktop sync stream');
    const {mergeOrderedChange}=require('../src/ordering-conflicts');
    const cloudInbox={value:{id:'inbox',name:'Custom Inbox',color:'#000000',sort_order:2,created_at:'2025-01-01',updated_at:'2026-01-01'},version:1};
    const seed={table:'lists',key:'["inbox"]',baseVersion:0,before:null,after:{id:'inbox',name:'收集箱',color:'#4F7DF3',sort_order:0,created_at:'2026-10-07',updated_at:'2026-10-07'}};
    assert.equal(mergeOrderedChange(seed,cloudInbox,{}).value.name,'Custom Inbox');
    assert.equal(mergeOrderedChange({...seed,after:{...seed.after,name:'User custom'}},cloudInbox,{}).ok,false);
    assert.equal(mergeOrderedChange(seed,{value:null,version:1},{}).ok,false);
    const workerReminderReceipt=await approve('create_reminder',{taskId:batchRoot.id,reminder:{remindAt:new Date(Date.now()-1000).toISOString(),message:'Worker explicit due fixture'}});
    const workerReminderId=workerReminderReceipt.records.find(record=>record.table==='task_reminders')?.value?.id;
    assert(workerReminderId,'Worker fixture must return its reminder id');
    const desktopPolicy=await sync.reminderPolicy(owner,account.spaceId,device);
    await sync.setReminderPolicy(owner,account.spaceId,device,{mode:'single',deviceId:device,
      expectedVersion:desktopPolicy.version,operationId:`policy_${crypto.randomUUID()}`});
    const subscription=await store.subscribe(owner,account.spaceId,{deviceId:device,targetKey:'test-destination'});
    assert(subscription);
    let tick=new Date();let attempts=0;const delivered=new Map();
    const worker=new ReminderWorker({pool:workerPool,clock:()=>tick,sink:{send:async message=>{
      attempts++;if(attempts===1) throw new Error('simulated transient delivery failure');
      delivered.set(message.idempotencyKey,message);return {accepted:true};
    }}});
    const failed=await worker.runOnce();assert.equal(failed.failed.length,1,JSON.stringify(failed));
    assert.equal((await worker.runOnce()).claimed,0,'reconciliation must not erase retry backoff');
    tick=new Date(tick.getTime()+2000);
    assert.equal((await worker.runOnce()).sent.length,1);
    assert.equal((await worker.runOnce()).sent.length,0);
    assert(delivered.size>=1);
    const deliveries=await store.deliveries(owner,account.spaceId,device);
    const deliveryList=deliveries.deliveries || deliveries.items || deliveries;
    const delivery=deliveryList.find(item=>item.reminderId===workerReminderId);
    assert(delivery,JSON.stringify(deliveries));
    const agentAck=await approve('resolve_reminder',{reminderId:delivery.reminderId,action:'acknowledge'});
    assert.equal(agentAck.records.find(r=>r.table==='task_reminders').value.status,'scheduled');
    assert.equal(agentAck.receipt.state,'acknowledged');assert.equal(agentAck.receipt.receiptIds.length,1);
    const agentSnooze=await approve('resolve_reminder',{reminderId:delivery.reminderId,action:'snooze',followupAt:new Date(tick.getTime()+10000).toISOString()});
    assert.equal(agentSnooze.records.find(r=>r.table==='task_reminders').value.status,'scheduled');
    assert.equal(agentSnooze.records.find(r=>r.table==='task_reminders').value.resolved_at,null);
    tick=new Date(tick.getTime()+11000);
    assert.equal((await worker.runOnce()).sent.length,1,'MCP snooze must actually deliver again');
    await store.action(owner,account.spaceId,delivery.deliveryId,{deviceId:device,action:'snooze',snoozeUntil:new Date(tick.getTime()+10000).toISOString(),idempotencyKey:'snooze_test_001'});
    tick=new Date(tick.getTime()+11000);
    assert.equal((await worker.runOnce()).sent.length,1,'snooze creates a new delivery key');
    assert.equal([...delivered.values()].filter(message=>message.reminderId===workerReminderId).length,3);
    const receipt=await store.action(owner,account.spaceId,delivery.deliveryId,{deviceId:device,action:'resolve',idempotencyKey:'receipt_test_001'});
    assert.equal(receipt.state,'resolved');
    assert.equal((await store.action(owner,account.spaceId,delivery.deliveryId,{deviceId:device,action:'resolve',idempotencyKey:'receipt_test_001'})).replayed,true);
    const reminderRows=await sync.scoped(owner,async db=>(await db.query("SELECT value FROM sync_entities WHERE account_id=$1 AND table_name='task_reminders' AND value->>'id'=$2",[owner.accountId,delivery.reminderId])).rows);
    assert.equal(reminderRows.length,1);
    assert.equal(reminderRows[0].value.status,'resolved','receipt must update the sync source of truth');
    await call('preview_task_plan',{plan:{mutation:{tool:'resolve_reminder',input:{reminderId:delivery.reminderId,action:'snooze',followupAt:new Date(Date.now()+3600000).toISOString()}}}},'REMINDER_ALREADY_RESOLVED');
    pass('real reminder worker retries, delivers, deduplicates and records idempotent receipt');
    await approve('create_reminder',{taskId:check.id,reminder:{remindAt:new Date(Date.now()+86400000).toISOString()}});
    const memoryWrite=await approve('save_memory',{key:'preferences',value:{remindAt:'09:00'}});
    assert(memoryWrite.verified);
    const memoryAudit=await sync.scoped(owner,async db=>(await db.query('SELECT * FROM audit_records WHERE audit_id=$1',[memoryWrite.auditId])).rows[0]);
    assert(memoryAudit.details.deviceId?.startsWith('agent_'),'memory writes must identify the Agent device');
    assert.equal((await call('get_memory',{key:'preferences'})).items[0].content.remindAt,'09:00');
    const oldMemory=await call('preview_task_plan',{plan:{mutation:{tool:'save_memory',input:{key:'preferences',value:{remindAt:'10:00'}}}}});
    await req(`/v1/agent-plans/${oldMemory.confirmationId}/confirm`,{payloadHash:oldMemory.payloadHash});
    await approve('save_memory',{key:'preferences',value:{remindAt:'11:00'}});
    await call('save_memory',{key:'preferences',value:{remindAt:'10:00'},confirmationId:oldMemory.confirmationId,expectedVersion:oldMemory.expectedVersion,idempotencyKey:crypto.randomUUID()},'VERSION_CONFLICT');
    const personalWrite=await approve('save_memory',{key:'secretary.personalization',value:{personalInfo:'老板隔离测试',schedulingHabits:'重要会议提前一天提醒',assistantSettings:'只问关键问题'}});
    assert(personalWrite.verified);
    const personalContext=await call('get_context');
    assert.equal(personalContext.personalization.fields.personalInfo,'老板隔离测试');
    assert.match(personalContext.personalization.prompt,/只问关键问题/);
    const firstPage=await call('get_audit_records',{limit:2});
    const secondPage=await call('get_audit_records',{limit:2,cursor:firstPage.nextCursor});
    assert.equal(firstPage.items.length,2);assert.equal(secondPage.items.length,2);
    assert(!secondPage.items.some(x=>firstPage.items.some(y=>x.audit_id===y.audit_id)));
    assert.equal((await call('get_audit_records',{to:'2000-01-01T00:00:00Z'})).items.length,0);
    pass('mutation defaults match confirmation; contact edits preserve omitted fields; memory stale writes and audit pagination verified');
    const conversationPlan={tasks:[{key:'conversation-confirmed',title:'对话确认后直接安排'}]};
    const conversationDraft=await call('preview_task_plan',{plan:conversationPlan});
    const conversationReceipt=await call('commit_task_plan',{
      confirmationId:conversationDraft.confirmationId,
      expectedVersion:conversationDraft.expectedVersion,
      idempotencyKey:crypto.randomUUID(),
      confirmationMode:'conversation'
    });
    assert(conversationReceipt.verified);
    assert.equal(conversationReceipt.confirmed,true);
    assert.equal(conversationReceipt.confirmationSource,'conversation');
    const conversationTask=(await call('search_tasks',{query:'对话确认后直接安排'})).items.find(task=>task.title==='对话确认后直接安排');
    assert(conversationTask);
    const mutationDraft=await call('preview_task_plan',{plan:{mutation:{tool:'update_task',input:{taskId:conversationTask.id,patch:{detail:'对话确认后直接修改'}}}}});
    const mutationReceipt=await call('update_task',{
      taskId:conversationTask.id,
      patch:{detail:'对话确认后直接修改'},
      confirmationId:mutationDraft.confirmationId,
      expectedVersion:mutationDraft.expectedVersion,
      idempotencyKey:crypto.randomUUID(),
      confirmationMode:'conversation'
    });
    assert(mutationReceipt.verified);
    assert.equal(mutationReceipt.confirmationSource,'conversation');
    assert.equal((await call('search_tasks',{query:'对话确认后直接安排'})).items.find(task=>task.id===conversationTask.id)?.detail,'对话确认后直接修改');
    pass('对话中明确说好后直接提交当前预览，不重复跳转账号确认页，并完成新建与变更回读核验');
    const directContext=await call('get_context');
    const tomorrow=new Date(`${directContext.localDate}T00:00:00Z`);
    tomorrow.setUTCDate(tomorrow.getUTCDate()+1);
    const directPlan={tasks:[{key:'direct-report',title:'交报告',scheduleMode:'point',dueAt:`${tomorrow.toISOString().slice(0,10)}T15:00:00+08:00`,reminders:[{beforeMinutes:0}]}]};
    assert.equal((await call('search_tasks',{query:'交报告'})).items.length,0);
    const directDraft=await call('preview_task_plan',{plan:directPlan});
    assert.equal(directDraft.written,false);
    assert.equal(directDraft.confirmed,false);
    assert.equal((await call('search_tasks',{query:'交报告'})).items.length,0);
    const directCommit={confirmationId:directDraft.confirmationId,expectedVersion:directDraft.expectedVersion,
      idempotencyKey:crypto.randomUUID(),confirmationMode:'direct_instruction',userInstruction:'明天下午3点提醒交报告'};
    await call('commit_task_plan',{...directCommit,userInstruction:undefined},'DIRECT_INSTRUCTION_NOT_ELIGIBLE');
    await call('commit_task_plan',{...directCommit,userInstruction:'明天下午提醒交报告'},'DIRECT_INSTRUCTION_NOT_ELIGIBLE');
    await call('commit_task_plan',{...directCommit,userInstruction:'先看看明天下午3点交报告'},'DIRECT_INSTRUCTION_NOT_ELIGIBLE');
    await call('commit_task_plan',directCommit,'SCOPE_DENIED',readOnly);
    await call('commit_task_plan',directCommit,'CONFIRMATION_REQUIRED',clientB);
    const directReceipt=await call('commit_task_plan',directCommit);
    assert(directReceipt.verified);
    assert.equal(directReceipt.confirmationSource,'direct_instruction');
    assert.match(directReceipt.instructionHash,/^[a-f0-9]{64}$/);
    assert.equal((await call('commit_task_plan',directCommit)).replayed,true);
    await call('commit_task_plan',{...directCommit,userInstruction:'明天15:00提醒我交报告'},'IDEMPOTENCY_REUSED');
    const directTask=(await call('search_tasks',{query:'交报告'})).items.find(task=>task.title==='交报告');
    assert(directTask);
    assert.equal(directTask.owner_type,'boss');
    assert.equal(Date.parse(directTask.due_at),Date.parse(directPlan.tasks[0].dueAt));
    assert.equal(directTask.reminders.length,1);
    assert.equal(Date.parse(directTask.reminders[0].remind_at),Date.parse(directTask.due_at));
    const directAudit=(await call('get_audit_records',{taskId:directTask.id})).items.find(record=>record.audit_id===directReceipt.auditId);
    assert.equal(directAudit.details.confirmationSource,'direct_instruction');
    assert.equal(directAudit.details.instructionHash,directReceipt.instructionHash);
    assert.equal(JSON.stringify(directAudit).includes('明天下午3点提醒交报告'),false);
    pass('简单原始指令直接创建任务及准时提醒，无二次确认，幂等重试、账号隔离、审计和回读一致');
    const duplicateDraft=await call('preview_task_plan',{plan:directPlan});
    await call('commit_task_plan',{...directCommit,confirmationId:duplicateDraft.confirmationId,expectedVersion:duplicateDraft.expectedVersion,idempotencyKey:crypto.randomUUID()},'DUPLICATE_TASK');
    assert.equal((await call('search_tasks',{query:'交报告'})).items.filter(task=>task.title==='交报告').length,1);
    const complexDirectPlan={tasks:[{...directPlan.tasks[0],key:'complex-direct',title:'整理材料',acceptanceRequired:true}]};
    const complexDirectDraft=await call('preview_task_plan',{plan:complexDirectPlan});
    const complexDirectCommit={confirmationId:complexDirectDraft.confirmationId,expectedVersion:complexDirectDraft.expectedVersion,idempotencyKey:crypto.randomUUID()};
    await call('commit_task_plan',{...complexDirectCommit,confirmationMode:'direct_instruction',userInstruction:'明天下午3点整理材料'},'DIRECT_INSTRUCTION_NOT_ELIGIBLE');
    await call('commit_task_plan',complexDirectCommit,'CONFIRMATION_REQUIRED');
    assert.equal((await call('search_tasks',{query:'整理材料'})).items.filter(task=>task.title==='整理材料').length,0);
    assert((await call('commit_task_plan',{...complexDirectCommit,confirmationMode:'conversation'})).verified);
    const staleDirectDraft=await call('preview_task_plan',{plan:{tasks:[{...directPlan.tasks[0],key:'stale-direct',title:'整理草稿'}]}});
    await approve('update_task',{taskId:directTask.id,patch:{detail:'其他设备的新内容'}});
    await call('commit_task_plan',{...directCommit,confirmationId:staleDirectDraft.confirmationId,expectedVersion:staleDirectDraft.expectedVersion,
      idempotencyKey:crypto.randomUUID(),userInstruction:'明天下午3点整理草稿'},'VERSION_CONFLICT');
    pass('简单授权拒绝重复、复杂安排和旧版本；常规对话确认仍可提交');
    await sync.scoped(owner,db=>db.query('UPDATE devices SET revoked_at=now() WHERE account_id=$1 AND id=$2',[owner.accountId,memoryAudit.details.deviceId]));
    const revokedDeviceDraft=await call('preview_task_plan',{plan:{mutation:{tool:'save_memory',input:{key:'device-check',value:'blocked'}}}});
    await req(`/v1/agent-plans/${revokedDeviceDraft.confirmationId}/confirm`,{payloadHash:revokedDeviceDraft.payloadHash});
    await call('save_memory',{key:'device-check',value:'blocked',confirmationId:revokedDeviceDraft.confirmationId,
      expectedVersion:revokedDeviceDraft.expectedVersion,idempotencyKey:crypto.randomUUID()},'DEVICE_UNAUTHORIZED');
    const grant=(await domain.authorize(agent));
    await domain.revoke(owner,grant.agent_id);
    await assert.rejects(()=>client.callTool({name:'search_tasks',arguments:{}}));
    assert.equal((await pool.query('SELECT * FROM tasks')).rowCount,0);
    pass('revocation takes effect in existing MCP session; unscoped SQL cannot see account data');
    const report={passed:true,groups:passes,desktopActions:true,productionDataTouched:false,
      actions:['review_task','abandon_task','delete_task','reorder_task_chain']};
    await fs.mkdir(path.resolve(__dirname,'../output/mcp-domain-acceptance'),{recursive:true});
    await fs.writeFile(path.resolve(__dirname,'../output/mcp-domain-acceptance/report.json'),JSON.stringify(report,null,2),'utf8');
    console.log(`Agent domain acceptance: ${passes} groups passed`);
  } finally {
    for(const client of clients) await client.close().catch(()=>{});
    await app?.close();if(jwks) await new Promise(resolve=>jwks.close(resolve));
    await pool?.end();await workerPool?.end();await admin?.end();if(started) await stopTestPostgres(postgres);
  }
}
main().catch(error=>{console.error(error);process.exit(1);});
