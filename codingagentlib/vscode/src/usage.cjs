'use strict';
const fields=['inputTokens','outputTokens','totalTokens','cachedInputTokens','cacheCreationInputTokens','reasoningTokens'];
const count=n=>Number.isSafeInteger(n)&&n>=0?n:null;
function normalize(raw){
  if(!raw||typeof raw!=='object')return null;
  const rawInput=count(raw.inputTokens)??count(raw.prompt_tokens)??count(raw.input_tokens),outputTokens=count(raw.outputTokens)??count(raw.completion_tokens)??count(raw.output_tokens),reportedTotal=count(raw.totalTokens)??count(raw.total_tokens);
  const addCounts=(...values)=>{const present=values.map(count).filter(value=>value!==null);if(!present.length)return null;return present.reduce((total,value)=>count(total+value),0);};
  const cachedInputTokens=count(raw.cachedInputTokens)??count(raw.cached_input_tokens)??count(raw.cache_read_input_tokens)??count(raw.prompt_tokens_details?.cached_tokens)??count(raw.input_tokens_details?.cached_tokens)??count(raw.cachedContentTokenCount);
  const cacheCreationInputTokens=count(raw.cacheCreationInputTokens)??count(raw.cache_creation_input_tokens)??addCounts(raw.cache_creation?.ephemeral_5m_input_tokens,raw.cache_creation?.ephemeral_1h_input_tokens);
  const inputTokens=rawInput===null?null:count(rawInput+((raw.cache_read_input_tokens!=null||raw.cache_creation_input_tokens!=null)?(count(raw.cache_read_input_tokens)||0)+(count(raw.cache_creation_input_tokens)||0):0));
  const sum=inputTokens!==null&&outputTokens!==null?count(inputTokens+outputTokens):null;
  const usage={inputTokens,outputTokens,totalTokens:reportedTotal??sum,reasoningTokens:count(raw.reasoningTokens)??count(raw.completion_tokens_details?.reasoning_tokens)??count(raw.output_tokens_details?.reasoning_tokens),totalDerived:raw.totalDerived===true||reportedTotal===null&&sum!==null};
  if(cachedInputTokens!==null&&inputTokens!==null&&cachedInputTokens<=inputTokens)usage.cachedInputTokens=cachedInputTokens;
  if(cacheCreationInputTokens!==null&&inputTokens!==null&&cacheCreationInputTokens<=inputTokens)usage.cacheCreationInputTokens=cacheCreationInputTokens;
  return fields.some(field=>usage[field]!==null)?usage:null;
}
function empty(){return {calls:0,failures:0,retries:0,elapsedMs:0,fields:Object.fromEntries(fields.map(f=>[f,{tokens:0,reports:0}]))};}
function record(previous,event){const next=JSON.parse(JSON.stringify(previous));next.calls++;if(event.attempt>1)next.retries++;if(event.ok===false)next.failures++;const elapsed=count(event.durationMs);if(elapsed!==null)next.elapsedMs=next.elapsedMs===null?null:count(next.elapsedMs+elapsed);for(const key of fields){const value=count(event.usage?.[key]);if(value===null)continue;const row=next.fields[key];row.reports++;row.tokens=row.tokens===null?null:count(row.tokens+value);}return next;}
module.exports={normalize,empty,record};
