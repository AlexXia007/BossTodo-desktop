const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { freePort } = require('./test-cloud-runtime');

async function until(operation, label, timeout = 45000) {
  const end = Date.now() + timeout;
  let last;
  while (Date.now() < end) {
    try { const value = await operation(); if (value) return value; } catch (error) { last = error; }
    await new Promise(resolve => setTimeout(resolve, 250));
  }
  throw new Error(`${label}: ${last?.message || 'timeout'}`);
}

module.exports = async function testDesktop({ desktop, cloud, browser, loginPage, account, request, call, output }) {
  const { _electron: electron } = require(path.join(desktop, 'node_modules/playwright'));
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'bosstodo-mcp-desktop-'));
  let app, context, page;
  try {
    const launchOptions = {
      executablePath: path.join(desktop, 'node_modules/electron/dist/electron.exe'),
      args: [path.join(__dirname, 'electron-test-entry.cjs')], cwd: desktop,
      env: { ...process.env, NODE_ENV: 'production', BOSSTODO_DESKTOP_ROOT: desktop,
        BOSSTODO_USER_DATA_DIR: directory, BOSSTODO_API_PORT: String(await freePort()),
        BOSSTODO_E2E_DISABLE_GPU: '1', BOSSTODO_E2E_SKIP_SINGLE_INSTANCE: '1',
        BOSSTODO_ALLOW_LOOPBACK_CLOUD: '1', BOSSTODO_CLOUD_ORIGIN: cloud }
    };
    app = await electron.launch(launchOptions);
    page = await until(() => app.windows().find(w => w.url().includes('task-manager')), 'Task window');
    await page.locator('.workspace').waitFor();
    const initialGuest = await page.evaluate(() => window.bosstodo.cloud.state());
    assert.equal(initialGuest.access.reason, 'guest');
    assert.equal((await page.evaluate(() => window.bosstodo.snapshot())).tasks.length, 0);
    await app.evaluate(({ shell }) => {
      globalThis.testAuthorizationUrls = [];
      // Replace only the OS browser launcher. Login, PKCE and storage remain real.
      shell.openExternal = async url => { globalThis.testAuthorizationUrls.push(url); };
    });
    await page.evaluate(() => window.bosstodo.windows.showSettings({ tab: 'account', section: 'sync' }));
    let settings = await until(() => app.windows().find(w => w.url().includes('settings')), 'Settings');
    await settings.locator('#cloud-service-url').waitFor();
    await settings.screenshot({path:path.join(output,'electron-first-login.png')});
    assert.equal(await settings.getByRole('button', { name: '登录并自动同步' }).isDisabled(), true, 'Login requires explicit sync consent');
    assert.equal(await app.evaluate(() => globalThis.testAuthorizationUrls.length), 0, 'Upload consent is required');
    await settings.getByRole('checkbox').check();
    await settings.getByRole('button', { name: '登录并自动同步' }).click();
    const url = await until(() => app.evaluate(() => globalThis.testAuthorizationUrls.shift()), 'Authorization URL');
    context = await browser.newContext();
    const login = await context.newPage();
    await login.goto(url); await loginPage(login);
    const state = await until(async () => {
      const value = await page.evaluate(() => window.bosstodo.cloud.state());
      if (value.error) throw new Error(value.error);
      return !value.busy && value.profiles.some(p => p.signedIn && p.initialized) && value;
    }, 'Desktop login');
    const profile = state.profiles.find(p => p.id === state.activeId);
    await page.locator('.workspace').waitFor();
    assert.equal(profile.spaceId, account.spaceId);
    await page.evaluate(() => window.bosstodo.windows.showSettings({ tab: 'account', section: 'sync' }));
    settings = await until(() => app.windows().find(w => w.url().includes('settings')), 'Settings');
    await settings.locator('.cloud-settings').waitFor();
    await settings.getByRole('button', {name:'账号中心',exact:true}).click();
    await settings.locator('.account-center').waitFor();
    await settings.getByRole('tab', {name:'AI 秘书',exact:true}).click();
    assert.equal(await settings.getByRole('button',{name:'复制密钥',exact:true}).count(),0);
     assert.equal(await settings.getByRole('button',{name:'允许连接',exact:true}).count(),0);
     const deviceName = `验收电脑-${require('node:crypto').randomUUID().slice(0,8)}`;
     const desktopAgentName = `Codex · ${deviceName}`;
     await settings.getByRole('button',{name:'连接新的 AI 助手',exact:true}).click();
     await settings.getByText('正在等待你的 AI 助手连接……',{exact:true}).waitFor();
     const copiedManifest = await app.evaluate(({clipboard}) => clipboard.readText());
     assert(copiedManifest.includes(cloud+'/mcp'),'Copied package must contain the MCP endpoint');
     assert.match(copiedManifest,/pairingCode：\S+/,'Copied package must contain a one-time pairing code');
     assert.match(copiedManifest,/accountId：\S+/,'Copied package must contain the RLS account context');
     assert(!copiedManifest.includes('bosstodo_at_'),'Copied pairing package must not contain a persistent credential');
     const pairingUrl=copiedManifest.match(/配对地址：([^\s]+)/)[1];
     const pairingCode=copiedManifest.match(/pairingCode：([^\s]+)/)[1];
     const accountId=copiedManifest.match(/accountId：([^\s]+)/)[1];
     const exchanged=await fetch(pairingUrl,{method:'POST',headers:{'content-type':'application/json'},
       body:JSON.stringify({accountId,pairingCode,clientName:'Codex',deviceName})});
     assert.equal(exchanged.status,200);
     const grant=await exchanged.json();
     const {Client}=require('@modelcontextprotocol/sdk/client/index.js');
     const {StreamableHTTPClientTransport}=require('@modelcontextprotocol/sdk/client/streamableHttp.js');
     const agentClient=new Client({name:'desktop-pairing-acceptance',version:'1.0.0'});
     await agentClient.connect(new StreamableHTTPClientTransport(new URL(`${cloud}/mcp`),{
       requestInit:{headers:{authorization:`Bearer ${grant.token}`}}}));
     const context=await agentClient.callTool({name:'get_context',arguments:{}});
     assert.equal(JSON.parse(context.content[0].text).code,'OK');
     await agentClient.close();
    await settings.reload();
    await settings.locator('.account-center').waitFor();
    await settings.getByRole('button',{name:'账号中心',exact:true}).click();
    await settings.locator('.account-center').waitFor();
    await settings.getByRole('tab',{name:'AI 秘书',exact:true}).click();
     const desktopAgentRow = settings.locator('.connection-row').filter({hasText:desktopAgentName}).first();
     await desktopAgentRow.waitFor();
     assert.equal(await desktopAgentRow.getByRole('button',{name:'管理',exact:true}).count(),1,
       'Agent connection name must remain editable after reload');
     const desktopAgents = await request('/v1/agents');
     const desktopAgent = desktopAgents.agents.find(item => item.display_name === desktopAgentName);
     assert(desktopAgent,'Desktop-created Agent grant must be persisted in cloud');
     await desktopAgentRow.getByRole('button',{name:'管理',exact:true}).click();
     settings.once('dialog', dialog => dialog.accept());
     await settings.getByRole('button',{name:'断开连接',exact:true}).click();
     await settings.getByRole('status').filter({hasText:'已断开'}).waitFor();
     assert.equal((await request('/v1/agents')).agents.find(item => item.agent_id === desktopAgent.agent_id).status,'revoked',
       'Desktop Agent revoke must reach cloud');
     await settings.screenshot({path:path.join(output,'electron-agent-connection.png')});
    const {policy} = await page.evaluate(id=>window.bosstodo.cloud.reminderSettings(id),profile.id);
    await page.evaluate(({id,deviceId,version})=>window.bosstodo.cloud.setReminderPolicy(id,{
      expectedVersion:version,mode:'single',deviceId
    }),{id:profile.id,deviceId:profile.deviceId,version:policy.version});
    // Download the explicit test policy. Task writes below are not manually synchronized.
    await page.evaluate(() => window.bosstodo.cloud.sync());
    await until(async () => (await page.evaluate(() => window.bosstodo.reminders.deliveryState())).source === 'cloud', 'Cloud reminder authority');
    const stamp = require('node:crypto').randomUUID().slice(0,8);
    const localTask = await page.evaluate(title => window.bosstodo.tasks.create({ title }), `Desktop upload ${stamp}`);
    await until(async () => (await call('search_tasks', { query: stamp })).items.some(t => t.id === localTask.id), 'Automatic desktop upload');
    await settings.getByRole('button',{name:'账号中心',exact:true}).click();
    await settings.locator('.account-center').waitFor();
    await settings.getByRole('tab',{name:'云端同步',exact:true}).click();
    await settings.locator('.cloud-settings').waitFor();
    await until(async()=>await settings.locator('.state-badge').textContent()==='已同步','Synced state label');
    await settings.screenshot({path:path.join(output,'electron-sync-status.png')});
    await app.evaluate(({net})=>{
      globalThis.testOriginalIsOnline=net.isOnline;
      net.isOnline=()=>false;
    });
    const offlineTask=await page.evaluate(title=>window.bosstodo.tasks.create({title}),`Offline upload ${stamp}`);
    const offlineState=await until(async()=>{
      const value=await page.evaluate(()=>window.bosstodo.cloud.state());return value.sync.phase==='offline' && value;
    },'Detect offline network automatically');
    assert.equal(offlineState.access.allowed,true); assert(offlineState.sync.pending>0);
    await until(async()=>await settings.locator('.state-badge').textContent()==='离线，联网后自动同步','Offline state label');
    await settings.screenshot({path:path.join(output,'electron-sync-offline.png')});
    assert(!(await call('search_tasks',{query:stamp})).items.some(t=>t.id===offlineTask.id));
    await app.evaluate(({net})=>{net.isOnline=globalThis.testOriginalIsOnline;});
    await until(async()=>(await call('search_tasks',{query:stamp})).items.some(t=>t.id===offlineTask.id),'Automatic offline queue upload');
    await page.evaluate(() => {
      globalThis.receivedReminders = [];
      window.bosstodo.events.onReminder(r => globalThis.receivedReminders.push(r.id));
    });
    const plan = { tasks: [{ key: 'cloud', title: `Cloud desktop reminder ${stamp}`, scheduleMode: 'point',
      dueAt: new Date(Date.now() + 12000).toISOString(), reminders: [{ beforeMinutes: 0, message: 'Desktop delivery test' }] }] };
    const draft = await call('preview_task_plan', { plan });
    await request(`/v1/agent-plans/${draft.confirmationId}/confirm`, { payloadHash: draft.payloadHash });
    const written = await call('commit_task_plan', { plan, confirmationId: draft.confirmationId,
      expectedVersion: draft.expectedVersion, idempotencyKey: require('node:crypto').randomUUID() });
    const task = written.records.find(r => r.table === 'tasks').value;
    const reminder = written.records.find(r => r.table === 'task_reminders').value;
    await until(() => page.evaluate(id => globalThis.receivedReminders.includes(id), reminder.id), 'Cloud reminder reaches Electron');
    const downloaded = await page.evaluate(id => window.bosstodo.tasks.get(id), task.id);
    assert.equal(downloaded.title, task.title);
    const panel = await until(() => app.windows().find(w => w.url().includes('task-panel')), 'Reminder panel');
    // Repeated acceptance runs may leave earlier synthetic deliveries queued.
    // Drain only explicitly named test fixtures, using the real reminder button.
    for(let i=0;i<50;i++){
      const title=await panel.locator('.reminder-title').textContent();
      if(title===task.title)break;
      assert(/^(Conversation confirmation |Fixed reminder |Docker verification |Cloud desktop reminder |Future commitment )/.test(title),'Do not process unknown reminders');
      await panel.getByRole('button',{name:'标记完成',exact:true}).click();
      await until(async()=>await panel.locator('.reminder-title').textContent()!==title,'Advance test reminder queue');
    }
    assert.equal(await panel.locator('.reminder-title').textContent(),task.title);
    await panel.screenshot({ path: path.join(output, 'electron-cloud-reminder.png') });
    await page.screenshot({ path: path.join(output, 'electron-cloud-tasks.png') });
    await new Promise(resolve => setTimeout(resolve, 6000));
    assert.equal(await page.evaluate(id => globalThis.receivedReminders.filter(x => x === id).length, reminder.id), 1);
    await panel.getByRole('button',{name:'标记完成',exact:true}).click();
    await until(async () => (await call('search_tasks', { query: stamp })).items.find(t => t.id === task.id)?.status === 'done', 'Desktop receipt uploads');
    await app.close();
    app = await electron.launch({...launchOptions,env:{...launchOptions.env,BOSSTODO_TEST_OFFLINE:'1'}});
    page = await until(() => app.windows().find(w => w.url().includes('task-manager')), 'Offline reopened task window');
    await page.locator('.workspace').waitFor();
    const reopened=await page.evaluate(()=>window.bosstodo.cloud.state());
    assert.equal(reopened.access.allowed,true);assert.equal(reopened.access.reason,'offline');
    assert.equal((await page.evaluate(id=>window.bosstodo.tasks.get(id),task.id)).status,'done');
    const resumedTask=await page.evaluate(title=>window.bosstodo.tasks.create({title}),`Offline restart ${stamp}`);
    await page.screenshot({path:path.join(output,'electron-offline-restart.png')});
    assert(!(await call('search_tasks',{query:stamp})).items.some(t=>t.id===resumedTask.id));
    await app.evaluate(()=>globalThis.testRestoreNetwork());
    await until(async()=>(await call('search_tasks',{query:stamp})).items.some(t=>t.id===resumedTask.id),'Offline restart edits upload on network recovery');
    await page.evaluate(()=>window.bosstodo.windows.showSettings({tab:'account',section:'sync'}));
    settings=await until(()=>app.windows().find(w=>w.url().includes('settings')),'Reopened settings');
    await settings.evaluate(id=>window.bosstodo.cloud.logout(id),profile.id);
    page = await until(() => app.windows().find(w => w.url().includes('task-manager') && !w.isClosed()), 'Guest task window after account switch');
    await until(async () => (await page.evaluate(() => window.bosstodo.cloud.state())).access.reason === 'guest', 'Guest workspace after logout');
    await page.locator('.workspace').waitFor();
    assert.equal((await page.evaluate(() => window.bosstodo.snapshot())).tasks.length, 0);
    const guestAfterLogout = await page.evaluate(() => window.bosstodo.tasks.create({title:'Guest task after account switch'}));
    assert.equal((await page.evaluate(id => window.bosstodo.tasks.get(id), guestAfterLogout.id)).title, 'Guest task after account switch');
    return { productionDataTouched: false, isolatedDataDir: directory, automaticUpload: true,
      automaticDownload: true, realReminderWindow: true, duplicateDeliveryCount: 0, completionUploaded: true,
      guestWorkspace:true,uploadConsent:true,offlineQueueUploaded:true,offlineRestart:true,logoutSwitchesToGuest:true,
      cloudAgentSettings:true,desktopAgentKeyCreateCopyRevoke:true };
  } catch(error) {
    if(page && !page.isClosed()){
      await page.screenshot({path:path.join(output,'electron-failure.png')}).catch(()=>{});
      const state=await page.evaluate(async()=>({cloud:await window.bosstodo.cloud.state(),delivery:await window.bosstodo.reminders.deliveryState()})).catch(()=>null);
      if(state)console.error('Desktop test state',JSON.stringify({phase:state.cloud.sync?.phase,error:state.cloud.error,syncError:state.cloud.sync?.errorCode,delivery:state.delivery}));
    }
    throw error;
  } finally { await context?.close(); await app?.close(); }
};
