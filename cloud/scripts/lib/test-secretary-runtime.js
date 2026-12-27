const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const { Pool } = require('pg');
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StreamableHTTPClientTransport } = require('@modelcontextprotocol/sdk/client/streamableHttp.js');
const { freePort } = require('./test-cloud-runtime');
const { loadSchema } = require('./load-schema');
const { stopTestPostgres } = require('./stop-test-postgres');
const CloudSyncService = require('../../src/sync-service');
const { AgentDomainService, SCOPES } = require('../../src/agent-domain-service');
const { createVerifier } = require('../../src/auth');
const { createApp } = require('../../src/app');

async function secretaryRuntime() {
  const { default: EmbeddedPostgres } = await import('embedded-postgres');
  const { generateKeyPair, exportJWK, SignJWT } = await import('jose');
  const directory = await fs.mkdtemp(path.join(os.tmpdir(),'bosstodo-secretary-mcp-'));
  const password = crypto.randomBytes(32).toString('hex'), port = await freePort();
  const postgres = new EmbeddedPostgres({ databaseDir:path.join(directory,'db'),user:'test_admin',password,port,
    persistent:true,authMethod:'scram-sha-256',initdbFlags:['--encoding=UTF8','--locale=C'],postgresFlags:['-h','127.0.0.1'],onLog(){},onError(){} });
  const clients = [];
  let admin,pool,jwks,app,started=false;
  const close = async () => {
    for (const client of clients) await client.close().catch(()=>{});
    await app?.close(); if(jwks) await new Promise(resolve=>jwks.close(resolve));
    await pool?.end(); await admin?.end(); if(started) await stopTestPostgres(postgres);
  };
  try {
    await postgres.initialise(); await postgres.start(); started=true;
    admin=new Pool({host:'127.0.0.1',port,database:'postgres',user:'test_admin',password});
    await admin.query(await loadSchema());
    await admin.query(`CREATE ROLE bosstodo_app LOGIN PASSWORD '${password}' NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE`);
    await admin.query('GRANT USAGE ON SCHEMA public TO bosstodo_app');
    await admin.query('GRANT SELECT,INSERT,UPDATE,DELETE ON ALL TABLES IN SCHEMA public TO bosstodo_app');
    pool=new Pool({host:'127.0.0.1',port,database:'postgres',user:'bosstodo_app',password});
    const agentTokenSecret = crypto.randomBytes(32).toString('base64url');
    const sync=new CloudSyncService(pool), domain=new AgentDomainService(sync,{ownerClientId:'desktop', agentTokenSecret});
    const invoke=domain.invoke.bind(domain);
    domain.invoke=async(...args)=>{
      try { return await invoke(...args); }
      catch(error) {
        console.error('Isolated domain failure',error.name,error.code || '',error.message,error.stack?.split('\n')[1]?.trim() || '');
        throw error;
      }
    };
    const keys=await generateKeyPair('RS256');
    const key={...await exportJWK(keys.publicKey),kid:'test',alg:'RS256',use:'sig'};
    jwks=http.createServer((_q,r)=>{r.setHeader('content-type','application/json');r.end(JSON.stringify({keys:[key]}));});
    await new Promise(resolve=>jwks.listen(0,'127.0.0.1',resolve));
    const issuer=`http://127.0.0.1:${jwks.address().port}`;
    const verify=createVerifier({issuer,audience:'bosstodo-cloud',jwksUrl:issuer,allowLoopback:true,agentTokenSecret});
    const sign=(sub,client)=>new SignJWT({email:`${sub}@example.test`,email_verified:true,sid:`${sub}-${client}`,azp:client,scope:SCOPES.join(' ')})
      .setProtectedHeader({alg:'RS256',kid:'test'}).setSubject(sub).setIssuer(issuer).setAudience('bosstodo-cloud').setIssuedAt().setExpirationTime('2h').sign(keys.privateKey);
    const origin=`http://127.0.0.1:${await freePort()}`;
    app=createApp({service:sync,verify,agentDomain:domain,metadata:{origin,issuer,clientId:'desktop'}});
    await app.listen({host:'127.0.0.1',port:Number(new URL(origin).port)});
    async function account(label) {
      const ownerToken=await sign(label,'desktop');
      const owner=await verify(`Bearer ${ownerToken}`);
      await sync.account(owner);
      const grant=await domain.grant(owner,{clientId:'codex',name:'独立秘书评测 Agent',scopes:SCOPES});
      const token=grant.token;
      const client=new Client({name:'real-model-evaluation',version:'1.0.0'});
      await client.connect(new StreamableHTTPClientTransport(new URL(`${origin}/mcp`),{requestInit:{headers:{authorization:`Bearer ${token}`}}}));
      clients.push(client);
      const call=async(name,args={})=>JSON.parse((await client.callTool({name,arguments:args})).content[0].text);
      const confirm=async draft=>{
        const response=await fetch(`${origin}/v1/agent-plans/${draft.confirmationId}/confirm`,{method:'POST',
          headers:{authorization:`Bearer ${ownerToken}`,'content-type':'application/json'},body:JSON.stringify({payloadHash:draft.payloadHash})});
        if(!response.ok)throw new Error(`老板确认失败：HTTP ${response.status}`);
      };
      const seed=async plan=>{
        const draft=await call('preview_task_plan',{plan}); if(draft.code!=='OK')throw new Error(`Fixture preview ${draft.code}: ${draft.message}`);
        await confirm(draft.data);
        const result=await call('commit_task_plan',{plan,confirmationId:draft.data.confirmationId,expectedVersion:draft.data.expectedVersion,idempotencyKey:crypto.randomUUID()});
        if(result.code!=='OK')throw new Error(`Fixture commit ${result.code}: ${result.message}`);
        return result.data;
      };
      return {client,call,confirm,seed};
    }
    return { account,close,directory };
  } catch(error) { await close(); throw error; }
}

module.exports={secretaryRuntime};
