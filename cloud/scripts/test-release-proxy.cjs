const assert = require('node:assert/strict');
const http = require('node:http');
const Fastify = require('fastify');
const { registerReleaseProxy } = require('../src/release-proxy');

async function main() {
  const requests=[];
  const upstream=http.createServer((request,response)=>{
    requests.push({url:request.url,headers:request.headers,method:request.method});
    response.writeHead(request.headers.range?206:200,{'content-type':'application/octet-stream','accept-ranges':'bytes','content-length':'3',...(request.headers.range?{'content-range':'bytes 1-3/4'}:{})});
    response.end('abc');
  });
  await new Promise(resolve=>upstream.listen(0,'127.0.0.1',resolve));
  const app=Fastify();
  registerReleaseProxy(app,`http://127.0.0.1:${upstream.address().port}`);
  try{
    const manifest=await app.inject({method:'GET',url:'/releases/windows-x64/latest.yml?noCache=123'});
    assert.equal(manifest.statusCode,200);
    assert.equal(requests[0].url,'/releases/windows-x64/latest.yml?noCache=123');
    const url='/releases/files/6f2c4fb4-64b1-47a4-8b7c-722ff27ad6f0/BossTodo%20Setup%202.0.3.exe';
    const file=await app.inject({method:'GET',url,headers:{range:'bytes=1-3','if-range':'hash',authorization:'private-test-token',cookie:'private-session'}});
    assert.equal(file.statusCode,206);
    assert.equal(file.headers['content-range'],'bytes 1-3/4');
    assert.equal(requests[1].headers.range,'bytes=1-3');
    assert.equal(requests[1].headers.authorization,undefined);
    assert.equal(requests[1].headers.cookie,undefined);
    const head=await app.inject({method:'HEAD',url});
    assert.equal(head.statusCode,200);
    assert.equal(head.body,'');
    for(const invalid of ['/releases/admin/api/v1/users','/releases/files/6f2c4fb4-64b1-47a4-8b7c-722ff27ad6f0/%2Fetc%2Fpasswd']){
      assert.equal((await app.inject({method:'GET',url:invalid})).statusCode,404);
    }
    assert.equal(requests.length,3);
    console.log('PASS release proxy: same-origin manifest/download, range and HEAD, no credential forwarding, restricted routes');
  }finally{await app.close();await new Promise(resolve=>upstream.close(resolve));}
}
main().catch(error=>{console.error(error);process.exitCode=1;});
