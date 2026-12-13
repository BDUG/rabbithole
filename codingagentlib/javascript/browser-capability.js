'use strict';

const FORMAT='codingagentlib/browser-capability-v1';
const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const MAX_SNAPSHOT_BYTES=128*1024,MAX_ACTION_BYTES=16*1024;
const byteLength=value=>new TextEncoder().encode(value).length;
const clone=value=>JSON.parse(JSON.stringify(value));
const ACTIONS={snapshot:['type'],navigate:['type','url'],click:['type','selector'],type:['type','selector','text'],press:['type','selector','key'],screenshot:['type'],back:['type'],forward:['type']};
function normalizeAction(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||!ACTIONS[value.type]||Object.keys(value).some(key=>!ACTIONS[value.type].includes(key)))throw Error('Unsupported or malformed browser action.');
  const action=clone(value);
  if(action.type==='navigate'){
    if(typeof action.url!=='string'||action.url.length>4096)throw Error('Browser URL must be text no longer than 4096 characters.');
    let url;try{url=new URL(action.url);}catch{throw Error('Browser URL is invalid.');}
    if(!['http:','https:'].includes(url.protocol)||url.username||url.password)throw Error('Browser navigation requires an HTTP(S) URL without embedded credentials.');
    action.url=url.toString();
  }
  for(const key of ['selector','text','key'])if(Object.hasOwn(action,key)&&(typeof action[key]!=='string'||!action[key].trim()||byteLength(action[key])>(key==='text'?8000:2000)))throw Error('Browser '+key+' is empty or exceeds its size limit.');
  if(action.type==='press'&&!['Enter','Tab','Escape','ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Backspace'].includes(action.key))throw Error('Browser key is not in the supported set.');
  if(byteLength(JSON.stringify(action))>MAX_ACTION_BYTES)throw Error('Browser action exceeds 16 KiB.');
  return action;
}
function observation(value,label){
  if(!value||typeof value!=='object'||Array.isArray(value)||byteLength(JSON.stringify(value))>MAX_SNAPSHOT_BYTES)throw Error('Browser host returned an invalid or oversized '+label+'.');
  return clone(value);
}
function createBrowserCapability({sessionId,inspect,approve,execute,onEvent=()=>{}}={}){
  if(!ID.test(sessionId||'')||[inspect,approve,execute].some(fn=>typeof fn!=='function')||typeof onEvent!=='function')throw Error('Browser capability requires a session ID and host inspect, approval and execution callbacks.');
  const abort=signal=>{if(signal?.aborted)throw signal.reason||Object.assign(Error('Browser operation cancelled.'),{code:'cancelled'});};
  return {
    async inspect({signal}={}){abort(signal);const action={type:'snapshot'},approved=await approve({format:FORMAT,sessionId,action},{signal});abort(signal);if(approved!==true){await onEvent({format:FORMAT,sessionId,kind:'action_denied',actionType:'snapshot'});return {format:FORMAT,sessionId,status:'denied',untrusted:true};}let value;try{value=observation(await inspect({sessionId},{signal}),'snapshot');}catch(error){await onEvent({format:FORMAT,sessionId,kind:'action_uncertain',actionType:'snapshot'});throw error;}await onEvent({format:FORMAT,sessionId,kind:'action_completed',actionType:'snapshot'});abort(signal);return {format:FORMAT,sessionId,status:'completed',untrusted:true,snapshot:value};},
    async perform(rawAction,{signal}={}){
      abort(signal);const action=normalizeAction(rawAction),approval=await approve({format:FORMAT,sessionId,action:clone(action)},{signal});abort(signal);
      if(approval!==true){await onEvent({format:FORMAT,sessionId,kind:'action_denied',actionType:action.type});return {format:FORMAT,sessionId,status:'denied',actionType:action.type};}
      let value;try{value=observation(await execute({format:FORMAT,sessionId,action:clone(action)},{signal}),'observation');}catch(error){await onEvent({format:FORMAT,sessionId,kind:'action_uncertain',actionType:action.type});throw error;}
      await onEvent({format:FORMAT,sessionId,kind:'action_completed',actionType:action.type});
      abort(signal);
      return {format:FORMAT,sessionId,status:'completed',actionType:action.type,untrusted:true,observation:value};
    }
  };
}
module.exports={FORMAT,MAX_SNAPSHOT_BYTES,MAX_ACTION_BYTES,normalizeAction,createBrowserCapability};
