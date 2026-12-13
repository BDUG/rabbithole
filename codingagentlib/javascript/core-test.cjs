'use strict';
const assert=require('node:assert/strict');
const {createAgent,MemorySessionStore,replay}=require('./core.js');
const {mcpTools,exposeMcp,delegationTool}=require('./extensions.js');
const {StreamLoopGuard}=require('./stream-loop-guard.js');
const vectors=require('../conformance/core-v1.json');
const streamLoopVectors=require('../conformance/stream-loop-guard-v1.json');
const response=(r,status='done',extra={})=>({sessionId:r.sessionId,step:r.step,plan:'Inspect evidence',status,action:null,summary:'Observed',...extra});
function fill(value,r) {if(value==='$session')return r.sessionId;if(value==='$step')return r.step;if(Array.isArray(value))return value.map(v=>fill(v,r));if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).map(([k,v])=>[k,fill(v,r)]));return value;}
(async()=>{
  for(const vector of streamLoopVectors.cases){const guard=new StreamLoopGuard();let finding=null;for(const chunk of vector.chunks){finding=guard.push(chunk)||finding;if(finding)break;}finding=finding||guard.finish();if(vector.expected){assert.equal(finding.format,streamLoopVectors.format,vector.name);for(const key of ['periodTokens','repetitions','pattern'])assert.deepEqual(finding[key],vector.expected[key],vector.name);}else assert.equal(finding,null,vector.name);}
  for(const vector of vectors.cases) {
    let index=0,calls=0;const controller=new AbortController();
    const agent=createAgent({model:r=>{if(vector.cancel)controller.abort();return fill(vector.responses[index++],r);},tools:[{name:'echo',description:'Echo',permission:vector.permission||'read',parameters:vector.parameters||{type:'object'},execute:args=>{calls++;return args;}}],policy:{complete:()=>!vector.denyComplete},budgets:vector.budgets});
    let result=await agent.run('Conformance',{signal:controller.signal});
    if(vector.resume)result=await agent.resume(result.sessionId,{answer:'Continue'});
    assert.equal(result.status,vector.expected.status,vector.name);assert.equal(calls,vector.expected.calls,vector.name);
    if(vector.expected.reason)assert.equal(result.reason,vector.expected.reason,vector.name);
  }
  const toolBudgetVectors=require('../conformance/tool-budgets-v1.json');
  for(const vector of toolBudgetVectors.cases) {
    let index=0;const actions=vector.actions,calls=[];
    const tools=vector.tools.map(name=>({name,description:'Recorded test tool',permission:'read',parameters:{type:'object'},execute:(args,context)=>{calls.push(context.callId);if(vector.failFirstExecution&&calls.length===1)throw Error('Planned first-call failure');return args;}}));
    const agent=createAgent({model:r=>{const action=actions[index++];return action.status==='done'?response(r):action.status==='ask'?response(r,'ask',{question:'Continue?'}):response(r,'act',{action});},tools,toolBudgets:vector.toolBudgets});
    let result=await agent.run('Exercise portable tool budgets');
    if(vector.resumeAfter){assert.equal(result.status,vector.expected.initialStatus,vector.name);result=await agent.resume(result.sessionId,{answer:'Continue'});}
    const events=agent.snapshot().events;
    assert.equal(result.status,vector.expected.status,vector.name);
    const started=events.filter(event=>event.kind==='tool_started').map(event=>event.value.callId);
    assert.deepEqual(started,vector.expected.executed,vector.name);
    assert.deepEqual(calls,vector.expected.executed,vector.name);
    const results=new Map(events.filter(event=>event.kind==='tool_result').map(event=>[event.value.callId,event.value]));
    const refusals=[...results.values()].filter(value=>value.error?.code==='tool_budget_refused');
    assert.equal(refusals.length,vector.expected.refusals.length,vector.name);
    for(const expected of vector.expected.refusals){
      const receipt=results.get(expected.callId);assert.equal(receipt.ok,false,vector.name);
      for(const key of ['reason','used','limit'])if(Object.hasOwn(expected,key))assert.equal(receipt.error.details[key],expected[key],vector.name);
    }
    for(const expected of vector.expected.toolResults||[]){
      const receipt=results.get(expected.callId);assert.equal(receipt.ok,expected.ok,vector.name);
      if(expected.errorCode)assert.equal(receipt.error.code,expected.errorCode,vector.name);
    }
  }
  for(const invalidCase of toolBudgetVectors.invalid){
    let modelCalls=0;const invalid=createAgent({model:r=>{modelCalls++;return response(r);},tools:[{name:'echo',description:'Echo',permission:'read',parameters:{type:'object'},execute:args=>args}],toolBudgets:invalidCase.toolBudgets});
    assert.equal(invalid.preflight().ok,false,invalidCase.name);
    await assert.rejects(()=>invalid.run('Reject invalid tool budget'),undefined,invalidCase.name);
    assert.equal(modelCalls,0,invalidCase.name);
  }
  const guardrailVectors=require('../conformance/guardrails-v1.json');
  for(const vector of guardrailVectors.cases){
    let index=0;const requests=[],calls=[],observations=[],probe='sk-'+'S'.repeat(24);
    const guards=vector.guardrails.map(spec=>({id:spec.id,phases:spec.phases,check:async context=>{
      observations.push(JSON.parse(JSON.stringify(context)));
      if(spec.behavior==='throw')throw Error('Guardrail rejected '+probe);
      if(spec.behavior==='deny')return {action:'deny',reason:spec.reason};
      return true;
    }}));
    const tools=vector.tools.map(name=>({name,description:'Recorded guardrail test tool',permission:'read',parameters:{type:'object'},execute:async(args,context)=>{calls.push(context.callId);if(vector.secretResult)return {apiKey:probe,nested:{accessToken:probe},marker:'GUARDRAIL_RESULT_SENTINEL'};return args;}}));
    const policy=vector.hostPolicy==='deny_authorize'?{authorize:()=>false}:{};
    const agent=createAgent({model:async r=>{requests.push(r);const action=vector.actions[index++];return action.status==='done'?response(r):response(r,'act',{action});},tools,guardrails:guards,policy});
    const goal=vector.secretGoal?'Inspect credentials '+probe:'Exercise portable guardrails';
    const result=await agent.run(goal),events=agent.snapshot().events,expected=vector.expected;
    assert.equal(result.status,expected.status,vector.name);
    if(expected.reason)assert.equal(result.reason,expected.reason,vector.name);
    assert.equal(requests.length,expected.modelRequests,vector.name);
    assert.deepEqual(calls,expected.executed,vector.name);
    const denials=events.filter(event=>event.kind==='guardrail_denied').map(event=>event.value);
    assert.deepEqual(denials.map(finding=>finding.phase),expected.denialPhases,vector.name);
    const receipts=new Map(events.filter(event=>event.kind==='tool_result').map(event=>[event.value.callId,event.value]));
    for(const receipt of expected.receipts||[])assert.equal(receipts.get(receipt.callId).error.code,receipt.errorCode,vector.name);
    if(expected.redactedDiagnostic){assert.equal(JSON.stringify(denials).includes(probe),false,vector.name);assert.ok(denials[0].reason.includes('[REDACTED]'),vector.name);}
    if(expected.inputRedacted){const seen=observations.find(item=>item.phase==='input');assert.equal(JSON.stringify(seen).includes(probe),false,vector.name);assert.ok(seen.value.text.includes('[REDACTED]'),vector.name);assert.equal(JSON.stringify(requests).includes(probe),false,vector.name);}
    if(expected.callbackValueRedacted){const seen=observations.find(item=>item.phase==='tool_result');assert.equal(seen.value.result.apiKey,'[REDACTED]',vector.name);assert.equal(seen.value.result.nested.accessToken,'[REDACTED]',vector.name);assert.equal(JSON.stringify(requests).includes(probe),false,vector.name);assert.equal(JSON.stringify(requests).includes('GUARDRAIL_RESULT_SENTINEL'),false,vector.name);}
  }
  for(const vector of guardrailVectors.destructiveActions){
    let index=0;const requests=[],calls=[];
    const actions=[{callId:'command-check',tool:vector.tool,args:vector.args},{status:'done'}];
    const tool={name:vector.tool,description:'Recorded command tool',permission:'commands',parameters:{type:'object'},execute:async(args,context)=>{calls.push(context.callId);return args;}};
    const agent=createAgent({model:async r=>{requests.push(r);const action=actions[index++];return action.status==='done'?response(r):response(r,'act',{action});},tools:[tool]});
    const result=await agent.run('Exercise destructive-action boundary',{allowCommands:true}),events=agent.snapshot().events;
    const denied=events.filter(event=>event.kind==='guardrail_denied').map(event=>event.value);
    assert.equal(denied.length>0,vector.blocked,vector.name);
    assert.equal(calls.length,vector.blocked?0:1,vector.name);
    if(vector.blocked){assert.equal(denied[0].id,vector.rule,vector.name);const receipt=events.find(event=>event.kind==='tool_result').value;assert.equal(receipt.error.code,'guardrail_denied',vector.name);}
    assert.equal(result.status,'complete',vector.name);
  }
  for(const invalidCase of guardrailVectors.invalid){
    const guards=invalidCase.guardrails.map(spec=>({id:spec.id,phases:spec.phases,check:()=>true}));
    const invalid=createAgent({model:r=>response(r),tools:[{name:'echo',description:'Echo',permission:'read',parameters:{type:'object'},execute:args=>args}],guardrails:guards});
    assert.equal(invalid.preflight().ok,false,invalidCase.name);
    await assert.rejects(()=>invalid.run('Reject invalid guardrails'),undefined,invalidCase.name);
  }
  const loopVectors=require('../conformance/loop-detection-v1.json');
  for(const vector of loopVectors.cases){
    let index=0;const calls=[],requests=[];
    const tools=vector.tools.map(name=>({name,description:'Recorded loop test tool',permission:'read',parameters:{type:'object'},execute:async(args,context)=>{calls.push(context.callId);await Promise.resolve();return args;}}));
    const agent=createAgent({model:async r=>{requests.push(r);const action=vector.actions[index++];await Promise.resolve();return action.status==='done'?response(r):response(r,'act',{action});},tools,loopDetection:vector.loopDetection});
    const result=await agent.run('Exercise portable loop detection'),events=agent.snapshot().events;
    assert.equal(result.status,vector.expected.status,vector.name);
    if(vector.expected.reason)assert.equal(result.reason,vector.expected.reason,vector.name);
    assert.equal(requests.length,vector.expected.modelRequests,vector.name);
    const started=events.filter(event=>event.kind==='tool_started').map(event=>event.value.callId);
    assert.deepEqual(started,vector.expected.executed,vector.name);
    assert.deepEqual(calls,vector.expected.executed,vector.name);
    const loops=events.filter(event=>event.kind==='loop_detected').map(event=>event.value);
    const expectedLoop=vector.expected.loopEvent||vector.expected;
    if(expectedLoop.pattern){
      assert.equal(loops.length,1,vector.name);
      for(const key of ['pattern','tools','count','window'])if(Object.hasOwn(expectedLoop,key))assert.deepEqual(loops[0][key],expectedLoop[key],vector.name);
    }else assert.equal(loops.length,0,vector.name);
    if(vector.expected.loopInstruction)assert.ok(requests.at(-1).instructions.some(text=>text.includes('Change your approach')),vector.name);
  }
  for(const invalidCase of loopVectors.invalid){
    let modelCalls=0;const invalid=createAgent({model:r=>{modelCalls++;return response(r);},tools:[{name:'echo',description:'Echo',permission:'read',parameters:{type:'object'},execute:args=>args}],loopDetection:invalidCase.loopDetection});
    assert.equal(invalid.preflight().ok,false,invalidCase.name);
    await assert.rejects(()=>invalid.run('Reject invalid loop detection'),undefined,invalidCase.name);
    assert.equal(modelCalls,0,invalidCase.name);
  }
  const searchFixture=require('../conformance/conversation-search-v1.json');
  const {searchConversation}=require('./conversation-search.js');
  for(const vector of searchFixture.cases){
    const hits=searchConversation(searchFixture.source,vector.query),hit=hits.find(item=>item.source===vector.source&&item.index===vector.index);
    assert.ok(hit,vector.query);assert.equal(hit.kind,vector.kind,vector.query);assert.ok(hit.score>0,vector.query);
    if(vector.redactSecret){assert.doesNotMatch(hit.preview,/ghp_abcdefghijklmnopqrstuvwxyz123456/);assert.match(hit.preview,/\[REDACTED\]/);}
  }
  assert.throws(()=>searchConversation(searchFixture.source,'   '),/query/);
  assert.throws(()=>searchConversation(searchFixture.source,'search',{limit:101}),/limit/);
  let calls=0;
  const {EmbeddedAgent}=require('./embedded.js'),{fromEmbedded}=require('./adapters.js');
  const embedded=new EmbeddedAgent({context:{project:'host'}}).addTool('legacy',(_,ctx)=>{assert.equal(ctx.context.project,'host');return {read:true};});
  const migrated=fromEmbedded(embedded,{model:r=>r.events.some(e=>e.kind==='tool_result')?response(r):response(r,'act',{action:{tool:'legacy',args:{}}})});
  assert.equal((await migrated.run('Migrate host tools')).status,'complete');
  const restricted=fromEmbedded(embedded,{model:r=>response(r,'act',{action:{tool:'legacy',args:{}}}),policy:{authorize:()=>false},budgets:{modelCalls:1}});
  await restricted.run('Preserve additional host restrictions');assert.equal(restricted.snapshot().events.find(e=>e.kind==='tool_result').value.ok,false);
  const tool={name:'echo',permission:'read',description:'Echo',parameters:{type:'object'},execute:args=>{calls++;return args;}};
  const model=r=>r.events.some(e=>e.kind==='tool_result')?response(r):response(r,'act',{action:{tool:'echo',args:{}}});
  const agent=createAgent({model,tools:[tool]});await agent.run('Record');const recorded=agent.snapshot();
  const playback=await replay(recorded);assert.equal(playback.result.status,'complete');assert.equal(calls,1);
  const brokenStream=createAgent({model:async function*(r){yield JSON.stringify(response(r,'act',{action:{tool:'echo',args:{}}}));yield 'trailing';},tools:[tool]});
  assert.equal((await brokenStream.run('Never execute partial action')).status,'waiting');assert.equal(calls,1);
  const goodStream=createAgent({model:async function*(r){const text=JSON.stringify(response(r));yield text.slice(0,10);yield text.slice(10);}});
  assert.equal((await goodStream.run('Buffer full response')).status,'complete');
  const loopStream=createAgent({model:async function*(r){yield JSON.stringify(response(r,'act',{action:{tool:'echo',args:{}},summary:'we must inspect files we must inspect files we must inspect files'}));},tools:[tool]});
  assert.equal((await loopStream.run('Reject repeated streamed response')).status,'waiting');assert.equal(calls,1);const streamLoopError=loopStream.snapshot().events.find(event=>event.kind==='error'&&event.value.error.code==='stream_loop_detected');assert.ok(streamLoopError);assert.equal(streamLoopError.value.error.details.finding.format,'codingagentlib/stream-loop-guard/v1');
  const store=new MemorySessionStore();let unblock;const gate=new Promise(resolve=>unblock=resolve);
  let attempts=0;
  const observerFailure=createAgent({model:r=>{attempts++;return response(r);},onEvent:e=>{if(e.kind==='model_response')throw Error('Observer failed');}});
  await assert.rejects(observerFailure.run('Pause on host error'),/Observer failed/);assert.equal(attempts,1);assert.equal(observerFailure.snapshot().status,'paused');
  const first=createAgent({model:async r=>{await gate;return response(r);},sessionStore:store});
  const pending=first.run('Lease');await new Promise(resolve=>setImmediate(resolve));const id=first.snapshot().id;
  const second=createAgent({model:r=>response(r),sessionStore:store});
  await assert.rejects(second.resume(id),/leased/);unblock();await pending;
  const foreign=createAgent({model:r=>response(r),sessionStore:store,tenant:'another'});await assert.rejects(foreign.resume(id),/unavailable/);
  const uncertain=createAgent({model,tools:[tool],sessionStore:store,onEvent:e=>{if(e.kind==='tool_started')throw Error('Observer unavailable');}});
  await assert.rejects(uncertain.run('Interrupted before side effect'),/Observer/);
  const saved=uncertain.snapshot(), recovered=createAgent({model,tools:[tool],sessionStore:store});
  assert.equal((await recovered.resume(saved.id)).reason,'uncertain_tool_call');assert.equal(calls,1);
  await recovered.resolvePending(saved.id,{callId:saved.pending.callId,tool:'echo',ok:false,error:{code:'not_executed',message:'Host confirmed no dispatch',retryable:false}});
  assert.equal((await recovered.resume(saved.id)).status,'complete');
  const invalid=createAgent({model,tools:[{...tool,parameters:{type:'object',patternProperties:{}}}]});assert.equal(invalid.preflight().ok,false);
  let remote=0;const server=exposeMcp({tools:[{...tool,execute:()=>{remote++;return {value:1};}}],authorize:()=>true});
  const imported=await mcpTools({transport:{request:server},trust:()=>true});
  const denied=createAgent({model:r=>response(r,'act',{action:{tool:'echo',args:{}}}),tools:imported,budgets:{modelCalls:1}});
  await denied.run('No command permission');assert.equal(remote,0);
  const allowed=createAgent({model,tools:imported});assert.equal((await allowed.run('Trusted MCP',{allowCommands:true})).status,'complete');assert.equal(remote,1);
  const child=delegationTool({model:r=>response(r),tools:[tool]});const childResult=await child.execute({goal:'Scoped child'},{sessionId:'parent',callId:'parent_call'});assert.equal(childResult.result.status,'complete');
  assert.throws(()=>delegationTool({model,tools:[{...tool,permission:'commands'}]}),/read-only/);
  console.log('PASS portable SDK: '+vectors.cases.length+' core cases, '+toolBudgetVectors.cases.length+' shared tool-budget cases, '+loopVectors.cases.length+' shared loop-detection cases, '+guardrailVectors.cases.length+' shared guardrail cases, '+guardrailVectors.destructiveActions.length+' destructive-action cases and '+guardrailVectors.invalid.length+' invalid-guardrail preflight cases; '+loopVectors.invalid.length+' invalid-loop and '+toolBudgetVectors.invalid.length+' invalid-budget preflight cases; replay, streams, leases, tenant isolation, uncertainty, MCP and bounded delegation.');
})().catch(e=>{console.error(e);process.exitCode=1;});
