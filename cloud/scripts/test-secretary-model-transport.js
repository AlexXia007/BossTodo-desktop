const assert = require('node:assert/strict');
const { modelClient, modelResponse, readModelResponse, modelArguments } = require('./lib/secretary-model-client');
const event = value => `data: ${JSON.stringify(value)}\r\n\r\n`;
const streamed = event({model:'test',choices:[{delta:{tool_calls:[{index:0,id:'call_1',function:{name:'search_contacts',arguments:'{"que'}}]}}]})
  + event({choices:[{delta:{tool_calls:[{index:0,function:{arguments:'ry":"顾宁"}'}}]}}]})
  + event({choices:[{finish_reason:'tool_calls',delta:{}}]})+'data: [DONE]\r\n\r\n';
const parsed=modelResponse(streamed);
assert.equal(parsed.model,'test');assert.equal(parsed.choices[0].message.tool_calls[0].function.name,'search_contacts');
assert.deepEqual(JSON.parse(parsed.choices[0].message.tool_calls[0].function.arguments),{query:'顾宁'});
assert.throws(()=>modelResponse(event({choices:[{delta:{content:'unfinished'}}]})),/中断/);
const json={model:'test',choices:[{message:{content:'hello'}}]};
assert.deepEqual(modelResponse(JSON.stringify(json)),json);
assert.deepEqual(modelArguments('',{type:'object',properties:{query:{type:'string'}}}),{});
assert.throws(()=>modelArguments('',{type:'object',required:['taskId']}));
assert.throws(()=>modelArguments('{"taskId":',{type:'object',required:['taskId']}));
async function openConnectionTest() {
  let cancelled=false;
  const body=new ReadableStream({start(controller) {
    const bytes=new TextEncoder().encode(streamed);
    controller.enqueue(bytes.slice(0,113));controller.enqueue(bytes.slice(113));
    // The provider sent DONE but kept its connection open.
  },cancel(){cancelled=true;}});
  const result=await Promise.race([readModelResponse(new Response(body)),new Promise((_,reject)=>{
    const timer=setTimeout(()=>reject(new Error('收到 DONE 后仍然等待连接关闭')),1000);timer.unref();
  })]);
  assert.equal(result.choices[0].message.tool_calls[0].function.name,'search_contacts');assert(cancelled);
  console.log('PASS 模型传输：UTF-8、工具分片、完整 JSON、断流拒绝、DONE 后主动关闭');
}
async function transientResponseTest() {
  const originalFetch=global.fetch;
  const originalKey=process.env.BOSSTODO_EVAL_API_KEY;
  const originalBase=process.env.BOSSTODO_EVAL_BASE_URL;
  process.env.BOSSTODO_EVAL_API_KEY='isolated-transport-fixture';
  process.env.BOSSTODO_EVAL_BASE_URL='http://127.0.0.1:1';
  try {
    const bodies=[];
    global.fetch=async (_url,options)=>{
      bodies.push(options.body);
      return bodies.length===1?new Response('untrusted provider body',{status:500}):new Response(JSON.stringify(json));
    };
    assert.equal((await modelClient().reply([{role:'user',content:'test'}],[])).message.content,'hello');
    assert.equal(bodies.length,2);assert.equal(bodies[0],bodies[1]);
    let attempts=0;
    global.fetch=async ()=>{attempts++;return new Response('secret must not be returned',{status:401});};
    await assert.rejects(modelClient().reply([],[]),error=>error.status===401&&!error.message.includes('secret must'));
    assert.equal(attempts,1);
    attempts=0;
    global.fetch=async ()=>{attempts++;return new Response('temporary failure',{status:503});};
    await assert.rejects(modelClient().reply([],[]),error=>error.status===503);
    assert.equal(attempts,2);
    console.log('PASS 模型服务临时错误仅重试一次，保持输入不变；权限错误不重试，失败不伪装完成');
  } finally {
    global.fetch=originalFetch;
    if(originalKey===undefined)delete process.env.BOSSTODO_EVAL_API_KEY;else process.env.BOSSTODO_EVAL_API_KEY=originalKey;
    if(originalBase===undefined)delete process.env.BOSSTODO_EVAL_BASE_URL;else process.env.BOSSTODO_EVAL_BASE_URL=originalBase;
  }
}
async function main() { await openConnectionTest();await transientResponseTest(); }
main().catch(error=>{console.error(error);process.exitCode=1;});
