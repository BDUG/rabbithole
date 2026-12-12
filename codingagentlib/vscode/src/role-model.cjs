'use strict';
const crypto=require('node:crypto'),Purpose=require('./purpose-models.cjs'),{completeWithRetry}=require('./provider.cjs');
function createRoleModel(role,{base,secret=async()=>'',beforeRequest=async()=>{},prepare=request=>request,notify=()=>{},paused=()=>false,complete=completeWithRetry}){
 const purpose=new Map([['architect','planning'],['reviewer','review'],['judge','judge']]).get(role.id)||'primary';
 const selected={...Purpose.resolvePurposeConfig(JSON.parse(JSON.stringify(base)),purpose),webComplete:base.webComplete};
 if(role.model)selected.model=role.model;
 const modelId=crypto.createHash('sha256').update(JSON.stringify({endpoint:selected.endpoint,model:selected.model,transport:selected.transport})).digest('hex');
 return async(request,signal)=>{
  if(signal?.aborted)throw Object.assign(Error('Cancelled'),{name:'AbortError'});
  await beforeRequest(request);
  if(signal?.aborted)throw Object.assign(Error('Cancelled'),{name:'AbortError'});
  const key=selected.transport==='relay'?'':(selected.apiKey||await secret('providerKey:'+new URL(selected.endpoint).origin));
  const combined=AbortSignal.any([signal,AbortSignal.timeout(selected.timeout*1000)].filter(Boolean));
  const event=value=>notify({kind:'delegation',role:role.id,childSessionId:request.sessionId,event:value});
  event({kind:'modelRole',role:role.id,model:selected.model,purpose});
  return complete(selected,key,prepare(request,selected),combined,{onRetry:event,onAttempt:value=>event({...value,modelId,role:role.id}),shouldPause:paused});
 };
}
module.exports={createRoleModel};
