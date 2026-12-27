const fs=require('node:fs/promises');
const path=require('node:path');
function registerAccountPortal(app,metadata) {
  app.post('/account/token',async(request,reply)=>{
    if(request.headers.origin!==new URL(metadata.origin).origin || !/^[A-Za-z0-9_-]{43,128}$/.test(request.body?.verifier || '')
      || typeof request.body?.code!=='string' || request.body.code.length>2048) return reply.code(400).send({message:'登录请求无效'});
    const endpoint=process.env.OIDC_TOKEN_URL || `${metadata.issuer}/protocol/openid-connect/token`;
    const response=await fetch(endpoint,{method:'POST',signal:AbortSignal.timeout(10000),headers:{'content-type':'application/x-www-form-urlencoded'},
      body:new URLSearchParams({grant_type:'authorization_code',client_id:metadata.clientId,code:request.body.code,
        redirect_uri:`${metadata.origin}/account/agents`,code_verifier:request.body.verifier})});
    if(!response.ok)return reply.code(401).send({message:'登录校验失败，请重新登录'});
    const result=await response.json();return {access_token:result.access_token,expires_in:result.expires_in};
  });
  for(const [url,name,type]of [['/account/agents','account.html','text/html; charset=utf-8'],
    ['/account/agents.js','account.js','text/javascript; charset=utf-8'],['/account/agents.css','account.css','text/css; charset=utf-8']]) {
    app.get(url,async(_request,reply)=>{
      reply.header('Content-Security-Policy',`default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self' ${new URL(metadata.issuer).origin}; frame-ancestors 'none'; base-uri 'none'`);
      return reply.type(type).send(await fs.readFile(path.join(__dirname,'portal',name),'utf8'));
    });
  }
}
module.exports={registerAccountPortal};
