const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { _electron: electron } = require('playwright');
const root = path.resolve(__dirname, '..');
const testKey = 'fixture-only-setup-key';
const endpoint = 'https://sync.example.test/team/mcp';

async function main() {
  const out = path.join(root, 'output', 'secretary-start');
  await fs.mkdir(out, { recursive: true });
  const data = await fs.mkdtemp(path.join(out,'test-profile-'));
  const app = await electron.launch({ executablePath: require('electron'), args: ['.'], cwd: root,
    env: { ...process.env, BOSSTODO_USER_DATA_DIR: data, BOSSTODO_CACHE_DIR: path.join(data,'cache'),
      BOSSTODO_API_PORT: process.env.BOSSTODO_TEST_API_PORT || '12549', NODE_ENV: 'production',
      BOSSTODO_E2E_SKIP_SINGLE_INSTANCE: '1', BOSSTODO_E2E_DISABLE_GPU: '1' } });
  try {
    const windowFor = name => app.windows().find(page => page.url().includes(name)) ||
      app.waitForEvent('window', {predicate:page => page.url().includes(name),timeout:12000});
    const main = await windowFor('task-manager');
    main.setDefaultTimeout(10000);
    const welcome = main.getByLabel('开启 AI 秘书');
    await welcome.waitFor();
    const health = await fetch(`http://127.0.0.1:${process.env.BOSSTODO_TEST_API_PORT || '12549'}/api/health`);
    assert.equal((await health.json()).mode,'diagnostics-only');
    await main.screenshot({path:path.join(out,'welcome.png')});
    await welcome.getByRole('button',{name:'登录或注册'}).click();
    const settings = await windowFor('settings');
    settings.setDefaultTimeout(10000);
    await settings.locator('#cloud-service-url').waitFor();
    const login = settings.getByRole('button',{name:'登录并自动同步'});
    assert(await login.isDisabled(), 'Sync consent must be explicit');
    await welcome.getByRole('button',{name:'先用本地清单'}).click();
    await main.reload();
    await main.locator('.workspace').waitFor();
    assert.equal(await welcome.count(),0);
    const state = await settings.evaluate(() => window.bosstodo.cloud.state());
    assert(state.access.guest);
    await app.evaluate(({ipcMain, BrowserWindow}, {state,endpoint,testKey}) => {
      const records = [];
      const handle = (name, action) => {
        const channel = 'bosstodo:' + name;
        ipcMain.removeHandler(channel);
        ipcMain.handle(channel, (_event,_context,input) => action(input));
      };
      handle('app:open-external', url => { globalThis.setupDownload = url; return true; });
      handle('clipboard:write-text', value => { globalThis.setupCopy = value; return true; });
      handle('cloud:state', () => state);
      handle('cloud:deletion-status', () => null);
      handle('cloud:login', () => {
        state.access = {allowed:true,guest:false};
        state.activeId = 'fixture';
        state.profiles = [{id:'fixture',signedIn:true,email:'demo@example.test',serverUrl:'https://sync.example.test/team'}];
        for (const w of BrowserWindow.getAllWindows()) w.webContents.send('bosstodo:cloud-state',state);
      });
      handle('cloud:agent-connection', () => ({mcpUrl:endpoint,account:'demo@example.test'}));
      handle('cloud:agent-list', () => ({agents:records}));
      handle('cloud:agent-create', input => {
        globalThis.setupGrant = input;
        records.push({agent_id:'demo',display_name:input.name,status:'active'});
        return {agentId:'demo',token:testKey};
      });
    }, {state,endpoint,testKey});
    await settings.locator('.consent-label input').check();
    await login.click();
    await settings.getByRole('button',{name:'连接 AI 秘书'}).click();
    await settings.locator('#agent-name').waitFor();
    await settings.getByRole('button',{name:'下载秘书 Skill 包'}).click();
    const download = await app.evaluate(() => globalThis.setupDownload);
    assert.match(download,/^https:\/\/github\.com\/AlexXia007\/BossTodo-desktop\/releases\/download\/.+\.zip$/);
    await settings.locator('.permissions summary').click();
    assert.equal(await settings.locator('.permissions input:checked').count(),9);
    await settings.getByLabel('修改联系人').uncheck();
    await settings.getByRole('button',{name:'创建连接'}).click();
    await settings.getByRole('button',{name:'复制密钥'}).click();
    const grant = await app.evaluate(() => globalThis.setupGrant);
    assert(grant.scopes.length === 8 && !grant.scopes.includes('contacts:write'));
    assert.equal(await app.evaluate(() => globalThis.setupCopy),testKey);
    await settings.getByRole('button',{name:'复制给 Agent'}).click();
    await settings.getByText(/已复制 MCP 接入配置/).waitFor();
    const text = await app.evaluate(() => globalThis.setupCopy);
    for (const item of [endpoint,download,'ai-secretary-codex-core','bosstodo-mcp','BOSSTODO_MCP_TOKEN','get_context','tools/list']) assert(text.includes(item), item);
    assert(!text.includes(testKey));
    assert(!text.includes('demo@example.test'));
    await settings.screenshot({path:path.join(out,'agent.png')});
    await settings.getByRole('tab',{name:'云端同步'}).click();
    await settings.getByRole('tab',{name:'Agent 连接'}).click();
    await settings.getByRole('button',{name:'复制给 Agent'}).waitFor();
    assert.equal(await settings.getByRole('button',{name:'复制密钥'}).count(),0);
    assert.equal(await settings.evaluate(() => document.documentElement.scrollWidth > innerWidth),false);
    console.log('PASS isolated Electron: guest, dismissal, sign-in handoff, scoped grant, download and secret-free setup. Synthetic login and clipboard.');
  } finally { await app.close(); }
}
main().catch(error => { console.error(error); process.exitCode = 1; });
