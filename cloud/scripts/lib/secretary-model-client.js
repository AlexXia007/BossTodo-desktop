const DEFAULT_MODEL = 'gpt-5.6-terra';
const { createParser } = require('eventsource-parser');

function modelStream() {
  const calls = new Map();
  let content = '', model, usage, finished = false, done = false;
  const parser = createParser({onEvent(event) {
    if(done)return;
    if(event.data === '[DONE]') { finished=true;done=true;return; }
    const chunk=JSON.parse(event.data);
    if(chunk.error) {
      const error = new Error('模型流返回错误，未执行本轮操作');
      error.code = 'MODEL_STREAM_ERROR';
      error.status = Number(chunk.error.status) || undefined;
      throw error;
    }
    model=chunk.model || model;usage=chunk.usage || usage;
    const choice=chunk.choices?.[0];if(choice?.finish_reason)finished=true;
    const delta=choice?.delta || choice?.message || {};
    content += delta.content || '';
    for(const [position,piece] of (delta.tool_calls || []).entries()) {
      const index=piece.index ?? position;
      const call=calls.get(index) || {id:'',type:'function',function:{name:'',arguments:''}};
      call.id += piece.id || '';call.function.name += piece.function?.name || '';call.function.arguments += piece.function?.arguments || '';
      calls.set(index,call);
    }
  }});
  return {feed:text=>parser.feed(text),isDone:()=>done,result:()=>{
    if(!finished)throw new Error('模型流中断，不能将不完整响应当作完成');
    return {model,usage,choices:[{message:{content,...(calls.size?{tool_calls:[...calls.values()]}:{})}}]};
  }};
}

function modelResponse(text) {
  if (!text.trimStart().startsWith('data:') && !text.trimStart().startsWith(':')) return JSON.parse(text);
  const stream=modelStream();stream.feed(`${text}\n\n`);return stream.result();
}

function modelArguments(text, schema) {
  if (typeof text === 'string' && !text.trim() && schema?.type === 'object' && !schema.required?.length) return {};
  return JSON.parse(text);
}

async function readModelResponse(response) {
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let pending='',stream=null;
  try {
    while(true) {
      const chunk=await reader.read();
      if(chunk.done)break;
      const text=decoder.decode(chunk.value,{stream:true});
      if(stream)stream.feed(text);
      else {
        pending+=text;
        if(pending.trimStart().startsWith('data:') || pending.trimStart().startsWith(':')) {
          stream=modelStream();stream.feed(pending);pending='';
        }
      }
      if(stream?.isDone())break;
    }
    return stream ? stream.result() : JSON.parse(pending+decoder.decode());
  } finally { await reader.cancel().catch(()=>{}); }
}

function modelClient() {
  const key = process.env.BOSSTODO_EVAL_API_KEY;
  const baseUrl = (process.env.BOSSTODO_EVAL_BASE_URL || 'https://zhiai.art/api/v1').replace(/\/+$/, '');
  const model = process.env.BOSSTODO_EVAL_MODEL || DEFAULT_MODEL;
  if (!key) throw new Error('真实模型评测需要环境变量 BOSSTODO_EVAL_API_KEY；不会用假响应替代');
  if (!baseUrl.startsWith('https://') && !/^http:\/\/127\.0\.0\.1[:/]/.test(baseUrl)) throw new Error('模型服务必须使用 HTTPS 或本机测试服务');
  async function request(route, body) {
    const response = await fetch(`${baseUrl}${route}`, {
      method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      ...(body ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(180000)
    });
    if (!response.ok) {
      await response.body?.cancel().catch(()=>{});
      const error = new Error(`模型服务请求失败：HTTP ${response.status}；不输出可能包含凭据的服务端错误正文`);
      error.status = response.status;
      throw error;
    }
    return readModelResponse(response);
  }
  return { model, models: async () => (await request('/models')).data.map(m=>m.id),
    reply: async (messages, tools) => {
      let response;
      const maxAttempts = Math.max(1, Math.min(3, Number(process.env.BOSSTODO_EVAL_MODEL_ATTEMPTS || 3)));
      for(let attempt=0;attempt<maxAttempts;attempt++) {
        try {
          response = await request('/chat/completions', { model, messages, tools, tool_choice:'auto', temperature:0,
            reasoning_effort:process.env.BOSSTODO_EVAL_REASONING || 'low', stream:true });break;
        } catch(error) {
          const transient = ['TimeoutError','TypeError'].includes(error.name)
            || error.code === 'MODEL_STREAM_ERROR' || [500,502,503,504].includes(error.status);
          if(attempt >= maxAttempts - 1 || !transient)throw error;
          console.log(error.code === 'MODEL_STREAM_ERROR'
            ? 'RETRY model stream before tool execution'
            : 'RETRY model transport before tool execution');
          await new Promise(resolve=>setTimeout(resolve,2000 * (attempt + 1)));
        }
      }
      const message = response.choices?.[0]?.message;
      if (!message || (!message.content && !message.tool_calls?.length)) throw new Error('模型未返回可验证的回复或工具调用');
      return { message, model:response.model, usage:response.usage };
    } };
}

module.exports = { modelClient, modelResponse, readModelResponse, modelArguments };
