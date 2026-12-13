'use strict';

const FORMAT='codingagentlib/workspace-backend-v1';
const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const MAX_BYTES=256*1024,MAX_OUTPUT=64*1024,MAX_ARGS=128,MAX_ARG_BYTES=8192;
const CANCEL_GRACE_MS=5000;
const byteLength=value=>new TextEncoder().encode(value).length;
function boundedText(value,label,max){if(typeof value!=='string'||byteLength(value)>max)throw Error(label+' must be text within its byte limit.');return value;}
async function cancelSafely(cancelRequest,options){
  let timer;
  const attempt=Promise.resolve().then(()=>cancel(cancelRequest,options)).catch(()=>{});
  await Promise.race([attempt,new Promise(resolve=>{timer=setTimeout(resolve,CANCEL_GRACE_MS);})]);
  if(timer)clearTimeout(timer);
}
function normalizeRequest(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!['requestId','argv','cwd','stdin','env','timeoutMs','maxOutputBytes'].includes(key)))throw Error('Malformed workspace command request.');
  if(typeof value.requestId!=='string'||!ID.test(value.requestId))throw Error('Workspace command requires a stable request ID.');
  if(!Array.isArray(value.argv)||!value.argv.length||value.argv.length>MAX_ARGS)throw Error('Workspace command requires 1–128 argument strings.');
  const argv=value.argv.map((arg,i)=>{if(typeof arg!=='string'||!arg||byteLength(arg)>MAX_ARG_BYTES||arg.includes('\0'))throw Error('Workspace command argument '+i+' is invalid or too large.');return arg;});
  const cwd=value.cwd===undefined?'.':boundedText(value.cwd,'Workspace cwd',4096);
  if(!cwd||cwd.startsWith('/')||cwd.startsWith('\\')||/^[A-Za-z]:/.test(cwd)||cwd.split(/[\\/]/).includes('..'))throw Error('Workspace cwd must be a non-traversing relative path.');
  const stdin=value.stdin===undefined?'':boundedText(value.stdin,'Workspace stdin',MAX_BYTES);
  const env=value.env===undefined?{}:value.env;
  if(!env||typeof env!=='object'||Array.isArray(env)||Object.keys(env).length>64)throw Error('Workspace environment must be an object with at most 64 entries.');
  const cleanEnv={};for(const [key,val] of Object.entries(env)){if(!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(key)||typeof val!=='string'||val.includes('\0')||byteLength(val)>8192)throw Error('Workspace environment entry is invalid.');cleanEnv[key]=val;}
  const timeoutMs=value.timeoutMs===undefined?60000:value.timeoutMs,maxOutputBytes=value.maxOutputBytes===undefined?MAX_OUTPUT:value.maxOutputBytes;
  if(!Number.isSafeInteger(timeoutMs)||timeoutMs<1||timeoutMs>3600000||!Number.isSafeInteger(maxOutputBytes)||maxOutputBytes<1||maxOutputBytes>MAX_OUTPUT)throw Error('Workspace command limits are outside supported bounds.');
  return {requestId:value.requestId,argv,cwd,stdin,env:cleanEnv,timeoutMs,maxOutputBytes};
}
function validateReceipt(value,request){
  if(!value||typeof value!=='object'||Array.isArray(value)||Object.keys(value).some(key=>!['requestId','exitCode','stdout','stderr','durationMs','status'].includes(key)))throw Error('Workspace backend returned a malformed command receipt.');
  if(value.requestId!==request.requestId||!['completed','cancelled','timed_out'].includes(value.status)||!Number.isInteger(value.exitCode)||value.exitCode< -1||value.exitCode>255)throw Error('Workspace backend receipt identity or status is invalid.');
  const stdout=boundedText(value.stdout===undefined?'':value.stdout,'Workspace stdout',request.maxOutputBytes),stderr=boundedText(value.stderr===undefined?'':value.stderr,'Workspace stderr',request.maxOutputBytes);
  if(byteLength(stdout)+byteLength(stderr)>request.maxOutputBytes||!Number.isFinite(value.durationMs)||value.durationMs<0||value.durationMs>3600000)throw Error('Workspace backend receipt exceeds its limits.');
  return {format:FORMAT,requestId:request.requestId,status:value.status,exitCode:value.exitCode,stdout,stderr,durationMs:value.durationMs};
}
function createWorkspaceBackend({backendId,prepare,execute,cancel,dispose,onEvent=()=>{}}={}){
  if(typeof backendId!=='string'||!ID.test(backendId)||[prepare,execute,cancel,dispose].some(fn=>typeof fn!=='function')||typeof onEvent!=='function')throw Error('Workspace backend requires an ID and prepare, execute, cancel, dispose callbacks.');
  let state='new',handle;
  return {
    format:FORMAT,backendId,
    async prepare(options={}){if(state!=='new')throw Error('Workspace backend can only be prepared once.');if(options.signal?.aborted)throw options.signal.reason||Error('Workspace preparation cancelled.');const workspaceId=boundedText(options.workspaceId||'','Workspace ID',120),revision=options.revision??null;if(!workspaceId||workspaceId.includes('\0')||revision!==null&&(typeof revision!=='string'||byteLength(revision)>256||revision.includes('\0')))throw Error('Workspace identity or revision is invalid.');state='preparing';try{handle=await prepare({format:FORMAT,backendId,workspaceId,revision},{signal:options.signal});if(handle===undefined||handle===null)throw Error('Workspace backend returned no handle.');state='ready';await onEvent({format:FORMAT,backendId,kind:'prepared'});return {format:FORMAT,backendId,status:'ready'};}catch(error){state='failed';throw error;}},
    async run(raw,{signal}={}){if(state!=='ready')throw Error('Workspace backend is not ready.');const request=normalizeRequest(raw);if(signal?.aborted)throw signal.reason||Error('Workspace command cancelled.');let timer,expired=false,abortListener;const controller=new AbortController();const onAbort=()=>controller.abort(signal.reason);const aborted=new Promise((_,reject)=>{abortListener=()=>reject(controller.signal.reason||Error('Workspace command cancelled.'));controller.signal.addEventListener('abort',abortListener,{once:true});});signal?.addEventListener('abort',onAbort,{once:true});timer=setTimeout(()=>{expired=true;controller.abort(Error('Workspace command timed out.'));},request.timeoutMs);const cancelRequest={format:FORMAT,backendId,requestId:request.requestId,reason:'cancelled'};try{const execution=Promise.resolve().then(()=>execute({format:FORMAT,backendId,request},{handle,signal:controller.signal}));const result=await Promise.race([execution,aborted]);if(controller.signal.aborted){cancelRequest.reason=expired?'timeout':'cancelled';await cancelSafely(cancelRequest,{handle});return {format:FORMAT,requestId:request.requestId,status:expired?'timed_out':'cancelled',exitCode:-1,stdout:'',stderr:'',durationMs:request.timeoutMs};}return validateReceipt(result,request);}catch(error){if(controller.signal.aborted){cancelRequest.reason=expired?'timeout':'cancelled';await cancelSafely(cancelRequest,{handle});return {format:FORMAT,requestId:request.requestId,status:expired?'timed_out':'cancelled',exitCode:-1,stdout:'',stderr:'',durationMs:expired?request.timeoutMs:0};}await onEvent({format:FORMAT,backendId,kind:'execution_uncertain',requestId:request.requestId});throw error;}finally{clearTimeout(timer);controller.signal.removeEventListener('abort',abortListener);signal?.removeEventListener('abort',onAbort);}},
    async dispose(){if(state==='disposed')return;const prior=state;state='disposed';if(handle!==undefined&&handle!==null)await dispose({format:FORMAT,backendId,priorState:prior},{handle});handle=undefined;}
  };
}
module.exports={FORMAT,MAX_BYTES,MAX_OUTPUT,normalizeRequest,validateReceipt,createWorkspaceBackend};
