const Fastify = require('fastify');
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

async function main() {
  if(!process.env.PUSH_SINK_TOKEN) throw new Error('Missing sink authorization');
  const directory=process.env.PUSH_SINK_DATA_DIR || path.resolve('.local-push-sink');
  await fs.mkdir(directory,{recursive:true});
  const app=Fastify({logger:false,bodyLimit:65536});
  app.addHook('onRequest',async(req,reply)=>{
    if(req.url.startsWith('/health/'))return;
    const expected=Buffer.from(`Bearer ${process.env.PUSH_SINK_TOKEN}`),actual=Buffer.from(req.headers.authorization || '');
    if(actual.length!==expected.length || !crypto.timingSafeEqual(actual,expected))return reply.code(401).send({code:'AUTH_REQUIRED'});
  });
  app.get('/health/ready',async()=>({ok:true}));
  app.post('/deliveries',async(req,reply)=>{
    const key=req.headers['idempotency-key'];
    if(typeof key!=='string'||key!==req.body?.idempotencyKey||key.length>160)return reply.code(400).send({code:'INVALID_DELIVERY'});
    const receiptId=crypto.createHash('sha256').update(key).digest('hex');
    const file=path.join(directory,`${receiptId}.json`);
    try{await fs.writeFile(file,JSON.stringify({receiptId,...req.body}),{encoding:'utf8',flag:'wx'});}
    catch(error){if(error.code!=='EEXIST')throw error;}
    return {accepted:true,receiptId};
  });
  app.get('/deliveries',async()=>{
    const files=(await fs.readdir(directory)).filter(f=>/^[a-f0-9]{64}\.json$/.test(f));
    const items=[];
    for(const file of files)items.push(JSON.parse(await fs.readFile(path.join(directory,file),'utf8')));
    return {items};
  });
  await app.listen({host:'0.0.0.0',port:4320});
  for(const signal of ['SIGINT','SIGTERM'])process.once(signal,()=>app.close());
}
main().catch(()=>{console.error('Push test sink startup failed');process.exitCode=1;});
