const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const Fastify = require('fastify');
const { fail, pagination } = require('./store');
const { listConflicts } = require('./sync-diagnostics');

const TYPES = { '.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.woff2':'font/woff2','.ico':'image/x-icon','.yml':'text/yaml; charset=utf-8','.blockmap':'application/octet-stream','.exe':'application/vnd.microsoft.portable-executable' };
const json = data => ({ code: 'OK', message: '完成', data });
function createAdminApp({ pool, auth, users, releases, backups = null, publicOrigin, staticDir = path.resolve(__dirname, '../../admin-ui/dist'), operations = null }) {
  const app = Fastify({ logger: false, bodyLimit: 440 * 1024 * 1024, requestTimeout: 60000 });
  app.addContentTypeParser('application/octet-stream', (_request, payload, done) => done(null, payload));
  app.addHook('onRequest', async (_request, reply) => { reply.header('Cache-Control', 'no-store'); reply.header('X-Content-Type-Options','nosniff'); reply.header('Referrer-Policy','same-origin'); reply.header('X-Frame-Options','DENY'); });
  app.setErrorHandler((error, _request, reply) => {
    const status = error.statusCode || 500;
    return reply.code(status).send({ code: status >= 500 ? 'INTERNAL_ERROR' : error.code || 'REQUEST_FAILED',
      message: status >= 500 ? '服务暂时不可用，请稍后重试' : error.message,
      ...(error.operationId ? { operationId: error.operationId } : {}) });
  });
  const session = async (request, write = false) => {
    const value = await auth.session(request, { csrf: write });
    if (!value) throw fail('ADMIN_LOGIN_REQUIRED','请先登录管理账号',401);
    return value;
  };
  const get = async (request, fn) => json(await fn(request));
  const read = async (request, fn) => { const actor=await session(request); return json(await fn(request,actor)); };
  const write = async (request, fn) => { const actor = await session(request,true); return json(await fn(actor,request)); };

  app.get('/health/ready', async (_request,reply) => { const result=await pool.query("SELECT to_regclass('admin.sessions') IS NOT NULL AS schema_ready"); const ready=result.rows[0].schema_ready; return reply.code(ready?200:503).send({ok:ready,status:ready?'ready':'not_ready'}); });
  app.get('/admin/auth/login', (request,reply)=>auth.start(request,reply));
  app.get('/admin/auth/callback', (request,reply)=>auth.callback(request,reply));
  app.get('/admin/api/v1/session', async request => {const actor=await session(request);return json({admin:{id:actor.id,username:actor.username},csrfToken:actor.csrfToken});});
  app.post('/admin/api/v1/logout', async (request,reply)=>{await session(request,true);return auth.logout(request,reply);});
  app.post('/admin/api/v1/password', (request)=>write(request,async(actor,r)=>{
    if (!r.body || typeof r.body.newPassword!=='string' || r.body.newPassword.length<8 || r.body.newPassword!==r.body.confirmation) throw fail('INVALID_PASSWORD','新密码至少 8 位，且两次输入一致');
    const result=await auth.changeOwnPassword(actor,r.body.currentPassword,r.body.newPassword);
    await pool.query('UPDATE admin.sessions SET revoked_at=now() WHERE subject=$1',[actor.id]);
    return {changed:true,...result};
  }));
  app.get('/admin/api/v1/overview', request=>read(request,async()=>{
    const [accounts,active,conflicts,sync,reminders,audit,operations]=await Promise.all([
      users.list({ max: 1 }),
      pool.query("SELECT count(*)::int total FROM devices WHERE revoked_at IS NULL AND last_seen_at>now()-interval '7 days'"),
      pool.query('SELECT count(*)::int total FROM sync_conflicts WHERE resolved_at IS NULL'),
      pool.query("SELECT count(*)::int total FROM sync_operations WHERE created_at>now()-interval '24 hours'"),
      pool.query("SELECT count(*)::int total FROM cloud_reminder_deliveries WHERE state='scheduled' AND last_error<>''"),
      pool.query('SELECT id,actor,action,target,outcome AS status,created_at AS "createdAt" FROM admin.audit ORDER BY created_at DESC LIMIT 8'),
      pool.query('SELECT id,kind AS type,status,created_at AS "createdAt" FROM admin.operations ORDER BY created_at DESC LIMIT 4')
    ]);
    return {updatedAt:new Date().toISOString(),accounts:{ total:accounts.total },recentAudit:audit.rows,recentOperations:operations.rows,activeDevices7d:active.rows[0].total,openConflicts:conflicts.rows[0].total,syncOperations24h:sync.rows[0].total,failedReminders:reminders.rows[0].total,services:{api:'healthy',database:'healthy',identity:'healthy',reminderWorker:'unknown'}};
  }));
  app.get('/admin/api/v1/users', request=>read(request,r=>users.list(r.query||{})));
  app.get('/admin/api/v1/users/:id', request=>read(request,r=>users.detail(r.params.id)));
  app.get('/admin/api/v1/users/:id/audit', request=>read(request,r=>users.userAudit(r.params.id,r.query||{})));
  app.patch('/admin/api/v1/users/:id/profile',(request)=>write(request,(actor,r)=>users.updateProfile(actor,r.params.id,r.body||{})));
  app.post('/admin/api/v1/users/:id/password-reset',(request)=>write(request,(actor,r)=>users.resetPassword(actor,r.params.id)));
  app.post('/admin/api/v1/users/:id/status',(request)=>write(request,(actor,r)=>users.setStatus(actor,r.params.id,r.body||{})));
  app.post('/admin/api/v1/users/:id/devices/:deviceId/revoke',(request)=>write(request,(actor,r)=>users.revokeDevice(actor,r.params.id,r.params.deviceId)));
  app.post('/admin/api/v1/users/:id/agents/:agentId/revoke',(request)=>write(request,(actor,r)=>users.revokeAgent(actor,r.params.id,r.params.agentId)));
  app.get('/admin/api/v1/devices',request=>read(request,r=>users.listDevices(r.query||{})));
  app.get('/admin/api/v1/agents',request=>read(request,r=>users.listAgents(r.query||{})));
  app.post('/admin/api/v1/users/:id/access-grants',(request)=>write(request,async(actor,r)=>{
    if(typeof r.body?.reason!=='string'||r.body.reason.trim().length<8)throw fail('ACCESS_REASON_REQUIRED','请填写至少 8 个字的排障原因');
    const id=crypto.randomUUID(),expiresAt=new Date(Date.now()+15*60*1000).toISOString();
    await pool.query('INSERT INTO admin.access_grants(id,actor,account_id,reason,expires_at) VALUES($1,$2,$3,$4,$5)',[id,actor.id,r.params.id,r.body.reason.trim(),expiresAt]);
    await pool.query("INSERT INTO admin.audit(id,actor,action,target,outcome,details) VALUES($1,$2,'grant_private_data_read',$3,'succeeded',$4)",[crypto.randomUUID(),actor.id,r.params.id,{reason:r.body.reason.trim(),grantId:id}]);
    return {id,expiresAt};
  }));
  app.get('/admin/api/v1/users/:id/content',async request=>{
    const actor=await session(request),grantId=String(request.query?.grantId||''),type=String(request.query?.type||''),allowed={tasks:'tasks',contacts:'contacts',memories:'secretary_memories'};
    if(!allowed[type])throw fail('CONTENT_TYPE_INVALID','数据类型无效');
    const grant=await pool.query('SELECT id FROM admin.access_grants WHERE id=$1 AND account_id=$2 AND actor=$3 AND expires_at>now()',[grantId,request.params.id,actor.id]);
    if(!grant.rowCount)throw fail('ACCESS_GRANT_EXPIRED','排障查看授权已过期，请重新申请',403);
    const p=pagination(request.query),table=allowed[type],space=await pool.query('SELECT id FROM spaces WHERE account_id=$1',[request.params.id]);
    if(!space.rowCount)return json({items:[],total:0,page:p.page,pageSize:p.pageSize});
    const rows=await pool.query(`SELECT * FROM ${table} WHERE account_id=$1 AND space_id=$2 ORDER BY updated_at DESC LIMIT $3 OFFSET $4`,[request.params.id,space.rows[0].id,p.pageSize,p.offset]);
    const count=await pool.query(`SELECT count(*)::int total FROM ${table} WHERE account_id=$1 AND space_id=$2`,[request.params.id,space.rows[0].id]);
    await pool.query("INSERT INTO admin.audit(id,actor,action,target,outcome,details) VALUES($1,$2,'read_private_data',$3,'succeeded',$4)",[crypto.randomUUID(),actor.id,request.params.id,{type,grantId,page:p.page}]);
    return json({items:rows.rows,total:count.rows[0].total,page:p.page,pageSize:p.pageSize});
  });
  app.post('/admin/api/v1/users/:id/access-grants/:grantId/revoke',request=>write(request,async(actor,r)=>{
    const revoked=await pool.query('UPDATE admin.access_grants SET expires_at=now() WHERE id=$1 AND account_id=$2 AND actor=$3 AND expires_at>now() RETURNING id',[r.params.grantId,r.params.id,actor.id]);
    await pool.query("INSERT INTO admin.audit(id,actor,action,target,outcome,details) VALUES($1,$2,'revoke_private_data_read',$3,'succeeded',$4)",[crypto.randomUUID(),actor.id,r.params.id,{grantId:r.params.grantId}]);
    return { revoked:Boolean(revoked.rowCount) };
  }));
  app.get('/admin/api/v1/sync/operations',async request=>{await session(request);const p=pagination(request.query),filter=request.query?.accountId;const rows=await pool.query(`SELECT operation_id,account_id,space_id,device_id,revision,created_at,octet_length(records::text) payload_bytes,jsonb_array_length(records) record_count FROM sync_operations ${filter?'WHERE account_id=$3':''} ORDER BY created_at DESC LIMIT $1 OFFSET $2`,filter?[p.pageSize,p.offset,filter]:[p.pageSize,p.offset]);const count=await pool.query(`SELECT count(*)::int total FROM sync_operations ${filter?'WHERE account_id=$1':''}`,filter?[filter]:[]);return json({items:rows.rows,total:count.rows[0].total,page:p.page,pageSize:p.pageSize});});
  app.get('/admin/api/v1/sync/conflicts',request=>read(request,r=>listConflicts(pool,r.query||{})));
  app.get('/admin/api/v1/reminders',async request=>{
    await session(request);const p=pagination(request.query);
    const rows=await pool.query(`SELECT d.account_id,d.space_id,d.delivery_id,d.occurrence_id,d.subscription_id,d.state,d.attempts,
      d.next_attempt_at,d.delivered_at,d.last_error,d.created_at,d.updated_at,o.remind_at,s.device_id,dev.name AS device_name,
      (SELECT jsonb_agg(jsonb_build_object('kind',r.kind,'action',r.action,'createdAt',r.created_at) ORDER BY r.created_at DESC)
        FROM cloud_reminder_receipts r WHERE r.account_id=d.account_id AND r.space_id=d.space_id AND r.delivery_id=d.delivery_id) AS receipts
      FROM cloud_reminder_deliveries d JOIN cloud_reminder_occurrences o USING(account_id,space_id,occurrence_id)
      JOIN cloud_reminder_subscriptions s ON s.account_id=d.account_id AND s.space_id=d.space_id AND s.subscription_id=d.subscription_id
      JOIN devices dev ON dev.account_id=d.account_id AND dev.id=s.device_id
      ORDER BY d.updated_at DESC LIMIT $1 OFFSET $2`,[p.pageSize,p.offset]);
    const count=await pool.query('SELECT count(*)::int total FROM cloud_reminder_deliveries');return json({items:rows.rows,total:count.rows[0].total,page:p.page,pageSize:p.pageSize});
  });
  app.post('/admin/api/v1/reminders/:id/retry', request => write(request, async (actor, r) => {
    if (typeof r.body?.reason !== 'string' || !r.body.reason.trim()) throw fail('REASON_REQUIRED', '请填写重试原因');
    const result = await pool.query(`UPDATE cloud_reminder_deliveries d
      SET next_attempt_at=now(),lease_owner=NULL,lease_expires_at=NULL,last_error='',updated_at=now()
      FROM cloud_reminder_occurrences o,accounts a,cloud_reminder_subscriptions s,devices dev,tasks t
      WHERE d.delivery_id=$1 AND d.account_id=o.account_id AND d.space_id=o.space_id AND d.occurrence_id=o.occurrence_id
        AND a.account_id=d.account_id AND d.state='scheduled' AND d.last_error<>''
        AND o.source_status='scheduled' AND o.state='scheduled' AND a.status='active'
        AND (a.notification_resume_after IS NULL OR o.remind_at>a.notification_resume_after)
        AND s.account_id=d.account_id AND s.space_id=d.space_id AND s.subscription_id=d.subscription_id AND s.status='active'
        AND dev.account_id=s.account_id AND dev.id=s.device_id AND dev.revoked_at IS NULL
        AND t.account_id=o.account_id AND t.space_id=o.space_id AND t.id=o.task_id
        AND t.status<>'done' AND t.is_deleted=0 AND t.is_abandoned=0
      RETURNING d.account_id,d.delivery_id,d.state,d.idempotency_key`, [r.params.id]);
    if (!result.rowCount) throw fail('REMINDER_NOT_RETRYABLE', '此提醒已完成、已失效或当前不可重试', 409);
    await pool.query("INSERT INTO admin.audit(id,actor,action,target,outcome,details) VALUES($1,$2,'retry_reminder',$3,'succeeded',$4)",
      [crypto.randomUUID(), actor.id, r.params.id, { reason: r.body.reason.trim(), accountId: result.rows[0].account_id }]);
    return result.rows[0];
  }));
  app.get('/admin/api/v1/audit',async request=>{await session(request);const p=pagination(request.query),rows=await pool.query('SELECT id,actor,action,target,outcome,details,created_at FROM admin.audit ORDER BY created_at DESC LIMIT $1 OFFSET $2',[p.pageSize,p.offset]),count=await pool.query('SELECT count(*)::int total FROM admin.audit');return json({items:rows.rows,total:count.rows[0].total,page:p.page,pageSize:p.pageSize});});
  app.get('/admin/api/v1/backups/capabilities',request=>read(request,async()=>backups ? backups.capabilities() : ({
    executionEnabled:false,
    createEnabled:false,
    verifyEnabled:false,
    restoreTestEnabled:false,
    reason:'当前备份合同尚未覆盖身份库与管理审计数据，因此完整系统备份操作暂未启用。'
  })));
  app.post('/admin/api/v1/backups',request=>write(request,(actor,r)=>{
    if(!backups)throw fail('BACKUP_NOT_CONFIGURED','尚未配置完整备份环境',503);
    return backups.execute(actor,r.body||{});
  }));
  app.get('/admin/api/v1/backups',async request=>{await session(request);const p=pagination(request.query),rows=await pool.query('SELECT id,operation_id,status,metadata,created_at,verified_at FROM admin.backups ORDER BY created_at DESC LIMIT $1 OFFSET $2',[p.pageSize,p.offset]),count=await pool.query('SELECT count(*)::int total FROM admin.backups');return json({items:rows.rows,total:count.rows[0].total,page:p.page,pageSize:p.pageSize});});
  app.get('/admin/api/v1/operations/:id',async request=>{await session(request);const q=await pool.query('SELECT id,kind,target,status,result,error_code,created_at,updated_at FROM admin.operations WHERE id=$1',[request.params.id]);if(!q.rowCount)throw fail('OPERATION_NOT_FOUND','操作记录不存在',404);return json(q.rows[0]);});
  app.get('/admin/api/v1/releases',request=>read(request,r=>releases.list(r.query||{})));
  app.post('/admin/api/v1/releases',(request)=>write(request,(actor,r)=>releases.create(actor,r.body||{})));
  app.put('/admin/api/v1/releases/:id/files/:name',(request)=>write(request,(actor,r)=>releases.upload(actor,r.params.id,r.params.name,r.body)));
  app.post('/admin/api/v1/releases/:id/publish',(request)=>write(request,(actor,r)=>releases.publish(actor,r.params.id)));
  app.post('/admin/api/v1/releases/:id/withdraw',(request)=>write(request,(actor,r)=>releases.withdraw(actor,r.params.id,r.body||{})));
  app.get('/releases/windows-x64/current',async()=>json(await releases.current()));
  app.get('/releases/windows-x64/latest.yml',async(_request,reply)=>{const data=await releases.manifest();if(!data)return reply.code(404).send({code:'NO_RELEASE'});return reply.type('text/yaml; charset=utf-8').send(data);});
  app.get('/releases/files/:releaseId/:name',async(request,reply)=>{
    const file=await releases.file(request.params.releaseId,request.params.name),etag=`"${file.sha512}"`;
    reply.type(TYPES[path.extname(file.name)]||'application/octet-stream');reply.header('Accept-Ranges','bytes');reply.header('ETag',etag);
    reply.header('Content-Disposition',`attachment; filename="${path.basename(file.name).replaceAll('"','')}"`);
    let start=0,end=file.size-1,partial=false;
    const range=request.headers.range,ifRange=request.headers['if-range'];
    if(range&&(!ifRange||ifRange===etag)){
      const match=/^bytes=(\d*)-(\d*)$/.exec(range);
      if(!match||(!match[1]&&!match[2]))return reply.code(416).header('Content-Range',`bytes */${file.size}`).send();
      if(match[1]){start=Number(match[1]);end=match[2]?Number(match[2]):file.size-1;}else{const suffix=Number(match[2]);start=Math.max(0,file.size-suffix);}
      if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start<0||end<start||start>=file.size)return reply.code(416).header('Content-Range',`bytes */${file.size}`).send();
      end=Math.min(end,file.size-1);partial=true;
    }
    const length=end-start+1;reply.header('Content-Length',String(length));
    if(partial)reply.code(206).header('Content-Range',`bytes ${start}-${end}/${file.size}`);
    return reply.send(require('node:fs').createReadStream(file.path,{start,end}));
  });
  app.get('/admin',async(_request,reply)=>reply.redirect('/admin/'));
  app.get('/admin/*',async(request,reply)=>{
    let pathname;try{pathname=decodeURIComponent(new URL(request.url,'http://local').pathname).replace(/^\/admin\//,'');}catch{throw fail('INVALID_PATH','路径无效');}
    const resolved=path.resolve(staticDir,pathname||'index.html');if(!resolved.startsWith(path.resolve(staticDir)+path.sep)&&resolved!==path.resolve(staticDir,'index.html'))throw fail('INVALID_PATH','路径无效');
    let content;try{content=await fs.readFile(resolved);}catch{content=await fs.readFile(path.join(staticDir,'index.html'));}
    reply.type(TYPES[path.extname(resolved)]||'text/html; charset=utf-8');return reply.send(content);
  });
  app.addHook('onClose',async()=>{await backups?.close();await pool.end();});
  return app;
}
module.exports={createAdminApp};
