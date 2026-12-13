'use strict';

const FORMAT='codingagentlib/desktop-capability-v1';
const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const MAX_ACTION_BYTES=16*1024,MAX_OBSERVATION_BYTES=128*1024,MAX_SCREENSHOT_BYTES=2*1024*1024;
const byteLength=value=>new TextEncoder().encode(value).length;
const clone=value=>JSON.parse(JSON.stringify(value));
const MODIFIERS=new Set(['CTRL','ALT','SHIFT','META']);
const KEYS=new Set(['ENTER','TAB','ESC','SPACE','BACKSPACE','DELETE','HOME','END','PAGEUP','PAGEDOWN','ARROWUP','ARROWDOWN','ARROWLEFT','ARROWRIGHT']);
function validKey(value){if(typeof value!=='string'||value.length>32)return false;const tokens=value.toUpperCase().split('+');if(tokens.length>4||new Set(tokens).size!==tokens.length)return false;return tokens.every((token,index)=>MODIFIERS.has(token)?index<tokens.length-1:KEYS.has(token)||/^[A-Z0-9]$/.test(token)||/^F(?:[1-9]|1[0-2])$/.test(token));}
function normalizeAction(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||!['click','type','press','scroll'].includes(value.type))throw Error('Unsupported or malformed desktop action.');
  const allowed={click:['type','screenId','screenRevision','x','y','button'],type:['type','screenId','screenRevision','text'],press:['type','screenId','screenRevision','key'],scroll:['type','screenId','screenRevision','x','y','deltaX','deltaY']}[value.type];
  if(Object.keys(value).some(key=>!allowed.includes(key)))throw Error('Unsupported or malformed desktop action.');
  const action=clone(value);
  if(!ID.test(action.screenId||'')||typeof action.screenRevision!=='string'||!action.screenRevision||action.screenRevision.length>120||/[\u0000-\u001f]/.test(action.screenRevision))throw Error('Desktop actions require a current screen ID and revision.');
  if(action.type==='click'){
    if(!Number.isInteger(action.x)||action.x<0||action.x>8191||!Number.isInteger(action.y)||action.y<0||action.y>8191)throw Error('Desktop coordinates must be integers from 0 to 8191.');
    if(action.button!==undefined&&!['left','middle','right'].includes(action.button))throw Error('Desktop click button is unsupported.');
  } else if(action.type==='type'){
    if(typeof action.text!=='string'||!action.text||byteLength(action.text)>8000)throw Error('Desktop text must contain 1..8000 UTF-8 bytes.');
  } else if(action.type==='press'){
    if(!validKey(action.key))throw Error('Desktop key is unsupported.');
  } else {
    if(!Number.isInteger(action.x)||action.x<0||action.x>8191||!Number.isInteger(action.y)||action.y<0||action.y>8191||![action.deltaX,action.deltaY].every(value=>Number.isInteger(value)&&Math.abs(value)<=10000)||action.deltaX===0&&action.deltaY===0)throw Error('Desktop scroll coordinates or deltas are invalid.');
  }
  if(byteLength(JSON.stringify(action))>MAX_ACTION_BYTES)throw Error('Desktop action exceeds 16 KiB.');
  return action;
}
function screenshot(value){
  if(!value||typeof value!=='object'||Array.isArray(value)||!ID.test(value.screenId||'')||typeof value.revision!=='string'||!value.revision||value.revision.length>120||!Number.isInteger(value.width)||value.width<1||value.width>8192||!Number.isInteger(value.height)||value.height<1||value.height>8192||!['image/png','image/jpeg','image/webp'].includes(value.mimeType)||typeof value.dataBase64!=='string'||value.description!==undefined&&(typeof value.description!=='string'||byteLength(value.description)>8000))throw Error('Desktop host returned invalid screenshot metadata.');
  const data=value.dataBase64;
  if(!data.length||data.length%4!==0||!/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(data)||Math.floor(data.length*3/4)-(data.endsWith('==')?2:data.endsWith('=')?1:0)>MAX_SCREENSHOT_BYTES)throw Error('Desktop screenshot data is invalid or exceeds 2 MiB.');
  return clone(value);
}
function observation(value){if(!value||typeof value!=='object'||Array.isArray(value)||byteLength(JSON.stringify(value))>MAX_OBSERVATION_BYTES)throw Error('Desktop host returned an invalid or oversized observation.');return clone(value);}
function createDesktopCapability({sessionId,capture,approve,execute,onEvent=()=>{}}={}){
  if(!ID.test(sessionId||'')||[capture,approve,execute].some(fn=>typeof fn!=='function')||typeof onEvent!=='function')throw Error('Desktop capability requires a session ID and host capture, approval and execution callbacks.');
  const abort=signal=>{if(signal?.aborted)throw signal.reason||Object.assign(Error('Desktop operation cancelled.'),{code:'cancelled'});};
  let currentScreen=null;
  const requireCurrentScreen=action=>{if(!currentScreen||action.screenId!==currentScreen.screenId||action.screenRevision!==currentScreen.revision)throw Error('Desktop action does not match the most recently approved screen capture.');};
  async function audit(kind,actionType){await onEvent({format:FORMAT,sessionId,kind,actionType});}
  return {
    async captureScreen({signal}={}){
      currentScreen=null;
      abort(signal);const action={type:'screenshot'},approved=await approve({format:FORMAT,sessionId,action},{signal});abort(signal);
      if(approved!==true){await audit('action_denied','screenshot');return {format:FORMAT,sessionId,status:'denied',untrusted:true};}
      let value;try{value=screenshot(await capture({format:FORMAT,sessionId},{signal}));}catch(error){await audit('action_uncertain','screenshot');throw error;}
      await audit('action_completed','screenshot');abort(signal);currentScreen={screenId:value.screenId,revision:value.revision};return {format:FORMAT,sessionId,status:'completed',untrusted:true,screenshot:value};
    },
    async perform(rawAction,{signal}={}){
      abort(signal);const action=normalizeAction(rawAction);requireCurrentScreen(action);const approved=await approve({format:FORMAT,sessionId,action:clone(action)},{signal});abort(signal);requireCurrentScreen(action);
      if(approved!==true){await audit('action_denied',action.type);return {format:FORMAT,sessionId,status:'denied',actionType:action.type};}
      currentScreen=null;
      let value;try{value=observation(await execute({format:FORMAT,sessionId,action:clone(action)},{signal}));}catch(error){await audit('action_uncertain',action.type);throw error;}
      await audit('action_completed',action.type);abort(signal);return {format:FORMAT,sessionId,status:'completed',actionType:action.type,untrusted:true,observation:value};
    }
  };
}
module.exports={FORMAT,MAX_ACTION_BYTES,MAX_OBSERVATION_BYTES,MAX_SCREENSHOT_BYTES,normalizeAction,createDesktopCapability};
