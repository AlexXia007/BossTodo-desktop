const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const fs=require('node:fs/promises');
const path=require('node:path');
const http=require('node:http');
const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
const {StreamableHTTPClientTransport}=require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const {SCOPES}=require('../src/agent-domain-service');

async function main(){
  const cloud=`http://127.0.0.1:${process.env.CLOUD_PORT||14318}`;
  const mcp=`http://127.0.0.1:${process.env.MCP_PORT||14319}`;
  const identity=`http://127.0.0.1:${process.env.KEYCLOAK_PORT||18081}/realms/bosstodo-mcp`;
  const desktop=process.env.BOSSTODO_DESKTOP_ROOT||path.resolve(__dirname,'../../MoliTodo-source');
  const {chromium}=require(path.join(desktop,'node_modules/playwright'));
  const realm=JSON.parse(await fs.readFile(path.resolve(__dirname,'../docker/local-keycloak/bosstodo-mcp-realm.json'),'utf8'));
  const user=realm.users[0];
  const output=path.resolve(__dirname,'../output/mcp-local-acceptance');await fs.mkdir(output,{recursive:true});
  await fs.writeFile(path.join(output,'report.json'),JSON.stringify({passed:false,status:'running',startedAt:new Date().toISOString()}),'utf8');
  const oidc=await(await fetch(`${identity}/.well-known/openid-configuration`)).json();
  const browser=await chromium.launch({channel:process.env.BOSSTODO_TEST_BROWSER_CHANNEL,headless:true,args:['--no-proxy-server']});let client;
  const checks=[];const pass=s=>{checks.push(s);console.log(`PASS ${s}`);};
  async function loginPage(page){
    await page.locator('#username').fill(user.email);await page.locator('#password').fill(user.credentials[0].value);
    await page.locator('#kc-login').click();
  }
  async function tokenFor(clientId){
    const context=await browser.newContext(),page=await context.newPage();
    page.on('requestfailed',request=>{const u=new URL(request.url());console.error('Browser network failure',u.origin,u.pathname,request.failure()?.errorText);});
    const verifier=crypto.randomBytes(48).toString('base64url'),state=crypto.randomUUID();
    const callbackServer=http.createServer((_q,r)=>r.end('Login complete'));
    await new Promise(resolve=>callbackServer.listen(0,'127.0.0.1',resolve));
    const redirect=`http://127.0.0.1:${callbackServer.address().port}/callback`;
    const url=new URL(oidc.authorization_endpoint);url.search=new URLSearchParams({client_id:clientId,redirect_uri:redirect,response_type:'code',scope:['openid','profile','email',...(clientId==='bosstodo-codex'?SCOPES:[])].join(' '),state,code_challenge:crypto.createHash('sha256').update(verifier).digest('base64url'),code_challenge_method:'S256'});
    try {
    await page.goto(url.href);
    if(page.url().startsWith(redirect))throw new Error(`OIDC rejected authorization: ${new URL(page.url()).searchParams.get('error')}`);
    await loginPage(page);
    await page.waitForURL(u=>u.href.startsWith(redirect)||u.pathname.includes('consent'),{timeout:15000}).catch(()=>{});
    if(!page.url().startsWith(redirect)){
      const accept=page.locator('input[name="accept"],button[name="accept"]');
      if(await accept.count())await accept.click();
    }
    await page.waitForURL(`${redirect}**`);const callback=new URL(page.url());assert.equal(callback.searchParams.get('state'),state);
    const response=await fetch(oidc.token_endpoint,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:new URLSearchParams({grant_type:'authorization_code',client_id:clientId,code:callback.searchParams.get('code'),redirect_uri:redirect,code_verifier:verifier})});
    assert(response.ok,`token exchange HTTP ${response.status}`);const result=await response.json();return result.access_token;
    }finally{await context.close();await new Promise(resolve=>callbackServer.close(resolve));}
  }
  try{
    for(const origin of [cloud,mcp])assert.equal((await(await fetch(`${origin}/health/ready`)).json()).ok,true);
    pass('Docker API and MCP readiness');
    const ownerToken=await tokenFor('bosstodo-desktop');
    const request=async(route,body,method=body?'POST':'GET',deviceId)=>{
      const response=await fetch(`${cloud}${route}`,{method,headers:{authorization:`Bearer ${ownerToken}`,...(body?{'content-type':'application/json'}:{}),...(deviceId?{'x-device-id':deviceId}:{})},...(body?{body:JSON.stringify(body)}:{})});
      const data=await response.json();assert(response.ok,`${route}: ${data.code||response.status}`);return data;
    };
    const account=await request('/v1/account');assert(account.spaceId);
    const portalContext=await browser.newContext(),portalPage=await portalContext.newPage();
    const portalClient=`bosstodo-portal-${crypto.randomUUID().slice(0,8)}`;
    await portalPage.goto(`${cloud}/account/agents`);
    await portalPage.getByRole('button',{name:'登录账号',exact:true}).click();await loginPage(portalPage);
    await portalPage.getByRole('heading',{name:'我的 AI 秘书',exact:true}).waitFor();
    assert.equal(await portalPage.locator('#token-value').count(),0);
    await portalContext.close();
    pass('AI 秘书授权页正常登录且不再展示持续密钥');
    const pairing=await request('/v1/agent-pairings',{scopes:SCOPES});
    const exchanged=await fetch(`${cloud}/agent-pairings/${pairing.pairingId}/exchange`,{
      method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({
        accountId:pairing.accountId,pairingCode:pairing.pairingCode,clientName:'Codex',deviceName:'隔离验收'
      })});
    assert.equal(exchanged.status,200);
    const grant=await exchanged.json();
    assert.match(grant.token,/^bosstodo_at_/,'one-time pairing must return an Agent Token only to the Agent');
    const agentToken=grant.token;
    const renamedAgentName=`Codex desktop ${crypto.randomUUID().slice(0,8)}`;
    const renamed=await request(`/v1/agents/${grant.agentId}`,{name:renamedAgentName},'PATCH');
    assert.equal(renamed.displayName,renamedAgentName);
    pass('自动命名的 Agent 连接可以通过配对创建并改名');
    const directAgentApi=await fetch(`${cloud}/v1/account`,{headers:{authorization:`Bearer ${agentToken}`}});
    assert.equal(directAgentApi.status,403,'Agent Token must not become a raw API login');
    client=new Client({name:'docker-acceptance',version:'1.0.0'});
    await client.connect(new StreamableHTTPClientTransport(new URL(`${mcp}/mcp`),{requestInit:{headers:{authorization:`Bearer ${agentToken}`}}}));
    const tools = await client.listTools();
    assert(tools.tools.some(tool => tool.name === 'get_context'));
    const call=async(name,args={})=>{const r=await client.callTool({name,arguments:args});const e=JSON.parse(r.content[0].text);assert.equal(e.code,'OK',e.message);return e.data;};
    assert.equal((await call('get_context')).spaceId,account.spaceId);
    pass('Keycloak PKCE owner login, default space, one-time Agent Token and MCP authorization');
    const conversationStamp=crypto.randomUUID().slice(0,8);
    const conversationDraft=await call('preview_task_plan',{plan:{tasks:[{key:'conversation',title:`Conversation confirmation ${conversationStamp}`} ]}});
    assert.equal((await call('search_tasks',{query:conversationStamp})).items.length,0);
    const conversationWritten=await call('commit_task_plan',{confirmationId:conversationDraft.confirmationId,
      expectedVersion:conversationDraft.expectedVersion,idempotencyKey:crypto.randomUUID(),confirmationMode:'conversation'});
    assert(conversationWritten.verified);
    assert.equal(conversationWritten.confirmationSource,'conversation');
    assert.equal((await call('search_tasks',{query:conversationStamp})).items.length,1);
    pass('对话中明确说好后直接提交当前预览，不重复打开账号确认页');
    const absoluteStamp=crypto.randomUUID().slice(0,8);
    const absoluteDueAt=new Date(Date.now()+20*60000).toISOString();
    const absoluteReminderAt=new Date(Date.now()+5*60000).toISOString();
    const absolutePlan={tasks:[{key:'absolute',title:`Fixed reminder ${absoluteStamp}`,scheduleMode:'point',dueAt:absoluteDueAt,
      reminders:[{remindAt:absoluteReminderAt,message:'Fixed-time reminder regression'}]}]};
    const absoluteDraft=await call('preview_task_plan',{plan:absolutePlan});
    const absoluteWritten=await call('commit_task_plan',{confirmationId:absoluteDraft.confirmationId,
      expectedVersion:absoluteDraft.expectedVersion,idempotencyKey:crypto.randomUUID(),confirmationMode:'conversation'});
    assert(absoluteWritten.verified);
    const absoluteTask=(await call('search_tasks',{query:absoluteStamp})).items[0];
    const absoluteRule=JSON.parse(absoluteTask.reminders[0].rule);
    assert.equal(absoluteRule.mode,'absolute');
    assert.equal(absoluteRule.remindAt,absoluteReminderAt);
    pass('固定时间提醒保留完整规则，回读可解释且不降级成自定义');
    const stamp=crypto.randomUUID().slice(0,8);
    const plan={contacts:[{key:'collaborator',name:`Test collaborator ${stamp}`,relationType:'external'}],tasks:[{key:'task',title:`Docker verification ${stamp}`,participantIds:['collaborator'],scheduleMode:'point',dueAt:new Date(Date.now()+60000).toISOString(),reminders:[{beforeMinutes:5,message:'Isolated test delivery'}]}]};
    const draft=await call('preview_task_plan',{plan});
    assert(draft.fallbackApprovalUrl);
    assert.equal((await call('search_tasks',{query:stamp})).items.length,0);
    const context=await browser.newContext(),page=await context.newPage();
    await page.goto(draft.fallbackApprovalUrl);await page.getByRole('button',{name:'登录账号',exact:true}).click();await loginPage(page);
    await page.getByRole('button',{name:'确认这份安排'}).waitFor({state:'visible',timeout:20000});
    await page.setViewportSize({width:1100,height:820});await page.screenshot({path:path.join(output,'owner-confirmation-desktop.png'),fullPage:true});
    await page.setViewportSize({width:390,height:844});await page.screenshot({path:path.join(output,'owner-confirmation-mobile.png'),fullPage:true});
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await page.getByRole('button',{name:'确认这份安排'}).click();
    await page.getByRole('status').filter({hasText:'已确认'}).waitFor();
    const input={plan,confirmationId:draft.confirmationId,idempotencyKey:crypto.randomUUID(),expectedVersion:draft.expectedVersion};
    const written=await call('commit_task_plan',input);assert(written.verified);
    assert.equal(written.records.filter(record=>record.table==='task_participants').length,1);
    assert.equal((await call('commit_task_plan',input)).replayed,true);
    await context.close();pass('Browser owner confirmation, MCP commit/readback and retry deduplication');
    const batchSeed=await call('preview_task_plan',{plan:{tasks:[
      {key:'future',title:`Future commitment ${stamp}`},
      {key:'preparation',parentKey:'future',title:`Finished preparation ${stamp}`}
    ]}});
    await request(`/v1/agent-plans/${batchSeed.confirmationId}/confirm`,{payloadHash:batchSeed.payloadHash});
    const seeded=await call('commit_task_plan',{confirmationId:batchSeed.confirmationId,expectedVersion:batchSeed.expectedVersion,idempotencyKey:crypto.randomUUID()});
    const root=seeded.records.find(record=>record.table==='tasks' && !record.value.parent_task_id).value;
    const preparation=seeded.records.find(record=>record.table==='tasks' && record.value.parent_task_id===root.id).value;
    const start=new Date(Date.now()+86400000).toISOString(),end=new Date(Date.parse(start)+3600000).toISOString();
    const batch=await call('preview_task_plan',{plan:{actions:[
      {tool:'complete_task',input:{taskId:preparation.id,note:'Only preparation is finished'}},
      {tool:'update_task',input:{taskId:root.id,patch:{scheduleMode:'range',startAt:start,endAt:end}}},
      {tool:'create_reminder',input:{taskId:root.id,reminder:{beforeMinutes:50,message:'Depart for the future commitment'}}}
    ]}});
    const batchContext=await browser.newContext(),batchPage=await batchContext.newPage();
    await batchPage.goto(batch.fallbackApprovalUrl);await batchPage.getByRole('button',{name:'登录账号',exact:true}).click();await loginPage(batchPage);
    await batchPage.getByRole('button',{name:'确认这份安排'}).waitFor({state:'visible',timeout:20000});
    for(const name of ['完成事项','修改事项','添加提醒'])assert.equal(await batchPage.getByRole('heading',{name,exact:true}).count(),1);
    await batchPage.getByText(preparation.title,{exact:false}).waitFor();
    await batchPage.getByText('提前分钟数：50',{exact:true}).waitFor();
    await batchPage.setViewportSize({width:1100,height:820});await batchPage.screenshot({path:path.join(output,'owner-batch-confirmation-desktop.png'),fullPage:true});
    await batchPage.setViewportSize({width:390,height:844});await batchPage.screenshot({path:path.join(output,'owner-batch-confirmation-mobile.png'),fullPage:true});
    assert.equal(await batchPage.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
    await batchPage.getByRole('button',{name:'确认这份安排'}).click();await batchPage.getByRole('status').filter({hasText:'已确认'}).waitFor();
    const batchWritten=await call('commit_task_plan',{confirmationId:batch.confirmationId,expectedVersion:batch.expectedVersion,idempotencyKey:crypto.randomUUID()});
    assert(batchWritten.verified);assert.equal(batchWritten.revision,batch.expectedVersion+1);
    const batchTasks=(await call('search_tasks',{query:stamp})).items;
    assert.equal(batchTasks.find(task=>task.id===preparation.id).status,'done');assert.equal(batchTasks.find(task=>task.id===root.id).status,'todo');
    assert.equal(Date.parse(batchTasks.find(task=>task.id===root.id).reminders[0].remind_at),Date.parse(start)-50*60000);
    await batchContext.close();pass('Browser displays all linked actions; one approval atomically completes preparation and schedules the future reminder');
    const device=`docker_test_${stamp}`;
    await request(`/v1/spaces/${account.spaceId}/devices`,{id:device,name:'Isolated test desktop'});
    const policy=await request(`/v1/spaces/${account.spaceId}/reminder-policy`,null,'GET',device);
    if(policy.deviceId && policy.deviceId!==device){
      // This Compose stack contains acceptance accounts only. Select the new test device explicitly.
      await request(`/v1/spaces/${account.spaceId}/reminder-policy`,{operationId:crypto.randomUUID(),expectedVersion:policy.version,mode:'single',deviceId:device},'POST',device);
    }
    await request(`/v1/spaces/${account.spaceId}/push-subscriptions`,{targetKey:device},'POST',device);
    let delivered;
    for(let i=0;i<30;i++){
      const result=await request(`/v1/spaces/${account.spaceId}/push-deliveries`,null,'GET',device);
      delivered=(result.deliveries||result.items||result).find(r=>r.state==='delivered'&&written.records.some(x=>x.table==='task_reminders'&&x.value.id===r.reminderId));
      if(delivered)break;await new Promise(resolve=>setTimeout(resolve,1000));
    }
    assert(delivered,'cloud worker must deliver due reminder');
    const receipt=await request(`/v1/spaces/${account.spaceId}/push-deliveries/${delivered.deliveryId}/actions`,{action:'resolve',idempotencyKey:crypto.randomUUID()},'POST',device);
    assert.equal(receipt.state,'resolved');assert(Number.isInteger(receipt.revision));
    pass('Cloud Worker -> Push Test Sink -> owner receipt -> sync revision');
    const desktopResult=await require('./lib/test-mcp-desktop')({desktop,cloud,browser,loginPage,account,request,call,output});
    pass('Real Electron PKCE login, automatic upload/download, cloud reminder window, deduplication and completion upload');
    const conflictResult=await require('./lib/test-docker-conflict')({desktop,cloud,account,ownerToken,request});
    pass('Same Docker environment: two SQLite devices retain conflicting edits, preview both versions and converge only after explicit choice');
    await request(`/v1/agents/${grant.agentId}`,null,'DELETE');
    await assert.rejects(()=>client.callTool({name:'search_tasks',arguments:{}}));
    pass('Agent revoke invalidates active MCP connection');
    await fs.writeFile(path.join(output,'report.json'),JSON.stringify({passed:true,checks,desktopResult,conflictResult,productionDataTouched:false,scope:'Isolated Docker realm and volumes; real browser OIDC and approval; real Electron automatic sync and reminder; two SQLite clients with the same Docker PostgreSQL'},null,2),'utf8');
  }catch(error){
    await fs.writeFile(path.join(output,'report.json'),JSON.stringify({passed:false,status:'failed',checks,error:error.message,productionDataTouched:false},null,2),'utf8');
    throw error;
  }finally{await client?.close().catch(()=>{});await browser.close();}
}
main().catch(error=>{console.error(error.message);process.exitCode=1;});
