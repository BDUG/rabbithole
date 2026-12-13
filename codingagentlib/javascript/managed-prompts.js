'use strict';

const FORMAT='codingagentlib/managed-prompt-v1';
const ID=/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const MAX_TEXT_BYTES=256*1024,MAX_VARIABLE_BYTES=16*1024;
const byteLength=value=>new TextEncoder().encode(value).length;

function reference(value){
  const promptId=value?.promptId;
  const validPromptId=value?.providerId==='langsmith'?typeof promptId==='string'&&/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}\/[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(promptId):ID.test(promptId||'');
  if(!value||typeof value!=='object'||Array.isArray(value)||!ID.test(value.providerId||'')||!validPromptId)throw Error('Managed prompt reference requires providerId and promptId.');
  if(value.version!==undefined&&(typeof value.version!=='string'||!value.version||value.version.length>120))throw Error('Managed prompt version must be a non-empty string up to 120 characters.');
  const variables=value.variables===undefined?{}:value.variables;
  if(!variables||typeof variables!=='object'||Array.isArray(variables)||Object.keys(variables).length>64)throw Error('Managed prompt variables must be an object with at most 64 entries.');
  for(const [key,item] of Object.entries(variables))if(!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key)||!['string','number','boolean'].includes(typeof item)||typeof item==='number'&&!Number.isFinite(item))throw Error('Managed prompt variable names or values are invalid.');
  if(byteLength(JSON.stringify(variables))>MAX_VARIABLE_BYTES)throw Error('Managed prompt variables exceed 16 KiB.');
  return {format:FORMAT,providerId:value.providerId,promptId:value.promptId,...(value.version?{version:value.version}:{}),variables:JSON.parse(JSON.stringify(variables))};
}

async function resolveManagedPrompt(adapter,request,{signal}={}){
  if(typeof adapter!=='function')throw Error('A host managed-prompt adapter callback is required.');
  const ref=reference(request);
  if(signal?.aborted)throw signal.reason||Error('Managed prompt resolution cancelled.');
  const result=await adapter(ref,{signal});
  if(signal?.aborted)throw signal.reason||Error('Managed prompt resolution cancelled.');
  if(!result||typeof result!=='object'||Array.isArray(result)||result.providerId!==ref.providerId||result.promptId!==ref.promptId||typeof result.version!=='string'||!result.version||result.version.length>120||typeof result.text!=='string'||byteLength(result.text)>MAX_TEXT_BYTES)throw Error('Managed-prompt adapter returned an invalid or oversized result.');
  if(ref.version!==undefined&&result.version!==ref.version)throw Error('Managed-prompt adapter returned a different requested version.');
  return {format:FORMAT,providerId:ref.providerId,promptId:ref.promptId,version:result.version,text:result.text,variablesApplied:Object.keys(ref.variables).sort()};
}

module.exports={FORMAT,MAX_TEXT_BYTES,MAX_VARIABLE_BYTES,resolveManagedPrompt};
