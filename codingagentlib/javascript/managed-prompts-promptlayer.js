'use strict';

const MAX_RESPONSE_BYTES = 1024 * 1024;
const PROMPT_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const VERSION = /^[1-9][0-9]{0,8}$/;
const byteLength = value => new TextEncoder().encode(value).length;

function promptText(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('PromptLayer returned no supported rendered prompt.');
  const system = typeof value.system === 'string' ? [{role:'system',content:value.system}] : [];
  if (typeof value.prompt === 'string') return value.prompt;
  if (!Array.isArray(value.messages) || value.messages.length < 1 || value.messages.length > 256) throw Error('PromptLayer returned an unsupported prompt shape.');
  const messages = value.messages.map(message => {
    if (!message || typeof message !== 'object' || Array.isArray(message)
        || !['system','developer','user','assistant'].includes(message.role)
        || typeof message.content !== 'string' || byteLength(message.content) > 256 * 1024) {
      throw Error('PromptLayer chat prompts must contain bounded text messages with supported roles.');
    }
    return {role:message.role,content:message.content};
  });
  return JSON.stringify([...system,...messages]);
}

async function boundedBody(response) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw Error('PromptLayer response exceeds 1 MiB.');
  if (!response.body?.getReader) {
    const text = await response.text();
    if (byteLength(text) > MAX_RESPONSE_BYTES) throw Error('PromptLayer response exceeds 1 MiB.');
    return text;
  }
  const reader=response.body.getReader(), chunks=[]; let size=0;
  try {
    while (true) {
      const {done,value}=await reader.read(); if(done)break;
      size+=value.byteLength;
      if(size>MAX_RESPONSE_BYTES){await reader.cancel().catch(()=>{});throw Error('PromptLayer response exceeds 1 MiB.');}
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const joined=new Uint8Array(size);let offset=0;
  for(const chunk of chunks){joined.set(chunk,offset);offset+=chunk.byteLength;}
  return new TextDecoder('utf-8',{fatal:true}).decode(joined);
}

function createPromptLayerManagedPromptAdapter({apiKey,baseUrl='https://api.promptlayer.com',provider='openai',fetchImpl=globalThis.fetch,timeoutMs=10000}={}) {
  let endpoint;
  try { endpoint=new URL(baseUrl); } catch { throw Error('PromptLayer baseUrl must be an absolute HTTPS origin.'); }
  if(endpoint.protocol!=='https:'||!endpoint.hostname||endpoint.username||endpoint.password||endpoint.search||endpoint.hash||endpoint.pathname!=='/') throw Error('PromptLayer baseUrl must be an HTTPS origin without credentials or a path.');
  if(typeof apiKey!=='string'||!apiKey.trim()||apiKey.length>8192||/[\r\n]/.test(apiKey)) throw Error('PromptLayer API key is required.');
  if(!['openai','anthropic'].includes(provider)) throw Error('PromptLayer provider must be openai or anthropic.');
  if(typeof fetchImpl!=='function') throw Error('A fetch implementation is required for PromptLayer prompt resolution.');
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<100||timeoutMs>60000) throw Error('PromptLayer timeoutMs must be between 100 and 60000.');

  return async (request,{signal}={})=>{
    if(request?.providerId!=='promptlayer'||typeof request.promptId!=='string'||!PROMPT_ID.test(request.promptId)) throw Error('PromptLayer adapter requires providerId "promptlayer" and a valid prompt identifier.');
    const variables=request.variables===undefined?{}:request.variables;
    if(!variables||typeof variables!=='object'||Array.isArray(variables)||Object.keys(variables).length>64) throw Error('PromptLayer variables must be an object with at most 64 entries.');
    const inputVariables={};
    for(const [key,value] of Object.entries(variables)){
      if(!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key)||!['string','number','boolean'].includes(typeof value)||typeof value==='number'&&!Number.isFinite(value)) throw Error('PromptLayer variable names or values are invalid.');
      inputVariables[key]=String(value);
    }
    if(byteLength(JSON.stringify(inputVariables))>16*1024) throw Error('PromptLayer variables exceed 16 KiB.');
    const body={provider,input_variables:inputVariables};
    if(request.version!==undefined){
      if(typeof request.version!=='string'||!VERSION.test(request.version)) throw Error('PromptLayer versions must be positive numeric version strings.');
      body.version=Number(request.version);
    }
    const url=new URL('/prompt-templates/'+encodeURIComponent(request.promptId),endpoint.origin);
    const timeout=new AbortController();
    const onAbort=()=>timeout.abort(signal.reason||Error('PromptLayer prompt resolution cancelled.'));
    if(signal?.aborted)onAbort();else signal?.addEventListener('abort',onAbort,{once:true});
    const timer=setTimeout(()=>timeout.abort(Error('PromptLayer prompt resolution timed out.')),timeoutMs);
    try{
      const response=await fetchImpl(url,{method:'POST',redirect:'error',signal:timeout.signal,headers:{'x-api-key':apiKey,'content-type':'application/json',accept:'application/json'},body:JSON.stringify(body)});
      if(!response.ok)throw Error(`PromptLayer prompt request failed with HTTP ${response.status}.`);
      let payload;
      try{payload=JSON.parse(await boundedBody(response));}catch(error){if(/exceeds 1 MiB/.test(String(error.message)))throw error;throw Error('PromptLayer returned an invalid prompt response.');}
      const version=Number.isSafeInteger(payload?.version)&&payload.version>0?String(payload.version):null;
      const identityMatches=/^[1-9][0-9]{0,8}$/.test(request.promptId)?payload?.id===Number(request.promptId):payload?.prompt_name===request.promptId;
      if(!identityMatches||!version||!payload.llm_kwargs||typeof payload.llm_kwargs!=='object'||Array.isArray(payload.llm_kwargs))throw Error('PromptLayer returned a prompt with an invalid identity or version.');
      if(request.version!==undefined&&version!==request.version)throw Error('PromptLayer returned a different requested prompt version.');
      const text=promptText(payload.llm_kwargs);
      if(byteLength(text)>256*1024)throw Error('PromptLayer resolved prompt exceeds 256 KiB.');
      return {providerId:'promptlayer',promptId:request.promptId,version,text};
    }finally{clearTimeout(timer);signal?.removeEventListener('abort',onAbort);}
  };
}

module.exports={MAX_RESPONSE_BYTES,createPromptLayerManagedPromptAdapter};
