'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const W=require('../media/web-models.js'),P=require('../src/provider.cjs');
test('web providers have stable identities and exact requested destinations',()=>{
 assert.deepEqual(W.providers.map(p=>p.url),['https://chatgpt.com','https://gemini.google.com','https://claude.ai','https://copilot.microsoft.com','https://grok.com','https://www.meta.ai','https://chat.mistral.ai','https://chat.deepseek.com','https://www.kimi.ai','https://chat.qwen.ai']);
 assert.equal(new Set(W.providers.map(p=>p.id)).size,10);assert.throws(()=>W.provider('https://evil.example'));
 assert.ok(Object.isFrozen(W.provider('chatgpt')));
});
test('manual transport preserves instructions and identity, parses fenced JSON without HTTP',async()=>{
 const request={sessionId:'current',step:3,instructions:['Keep current IDs'],responseSchema:{type:'object'},tools:[]};let calls=0;
 const result=await P.completeWithRetry({transport:'web',model:'gemini',webComplete:async(c,r)=>{calls++;assert.deepEqual(r,request);const prompt=W.prompt(JSON.parse(P.prepareWebRequest(r)).messages);assert.match(prompt,/Keep current IDs/);assert.match(prompt,/current/);return '```json\n{"sessionId":"current","step":3}\n```';}},'unused-secret',request,undefined,{transport:()=>{throw Error('Must not send HTTP');}});
 assert.deepEqual(result,{sessionId:'current',step:3});assert.equal(calls,1);
});
test('web cancellation stops pending exchange and ignores late replies',async()=>{
 const ac=new AbortController();let finish;
 const result=P.completeWithRetry({transport:'web',webComplete:()=>new Promise(resolve=>{finish=resolve;})},'',{},ac.signal);
 await new Promise(resolve=>setImmediate(resolve));ac.abort();await assert.rejects(result,/cancelled/);finish('{"action":"late"}');
});
test('noninteractive hosts fail closed and pre-aborted calls never prompt',async()=>{
 await assert.rejects(P.completeWithRetry({transport:'web'},'',{}),/interactive host/);
 const ac=new AbortController();ac.abort();await assert.rejects(P.completeWithRetry({transport:'web',webComplete:()=>{throw Error('should not run');}},'',{},ac.signal),/cancelled/);
});
test('role model snapshots retain interactive host transport',async()=>{
 const {createRoleModel}=require('../src/role-model.cjs');let called=false;
 const model=createRoleModel({id:'reviewer'},{base:{transport:'web',endpoint:'https://claude.ai',model:'claude',timeout:30,webComplete:async()=>{called=true;return '{"verdict":"pass"}';}}});
 assert.deepEqual(await model({instructions:[]},new AbortController().signal),{verdict:'pass'});assert.equal(called,true);
});
test('Settings provider list covers the catalogue and activates complete primary profiles',()=>{
 const setting=require('../package.json').contributes.configuration.properties['codingagent.webProvider'];
 assert.equal(setting.scope,'machine');assert.deepEqual(setting.default,[]);assert.equal(setting.type,'array');assert.equal(setting.uniqueItems,true);
 assert.deepEqual(setting.items.enum,W.providers.map(p=>p.id));
 assert.equal(setting.items.enumItemLabels.length,setting.items.enum.length);
 const base={transport:'relay',endpoint:'http://127.0.0.1:8000/api/chat',model:'saved',inputModalities:['text','image']};
 for(const p of W.providers)assert.deepEqual({...base,...W.settingsProfile(p.id)},{transport:'web',endpoint:p.url,model:p.id,inputModalities:['text']});
 assert.deepEqual({...base,...W.settingsProfile('')},base);
 assert.throws(()=>W.settingsProfile('unknown'));
});

test('multiple enabled providers are chosen automatically at random from unique enabled IDs',()=>{
 assert.deepEqual(W.enabledProviders('gemini').map(p=>p.id),['gemini']);
 assert.deepEqual(W.enabledProviders(['gemini','claude','gemini']).map(p=>p.id),['gemini','claude']);
 const unused=()=>{throw Error('single or empty list must not sample');};
 assert.equal(W.chooseProvider([],unused),'');
 assert.equal(W.chooseProvider(['gemini'],unused),'gemini');
 assert.equal(W.chooseProvider('gemini',unused),'gemini');
 for(const [sample,expected] of [[0,'gemini'],[0.49,'gemini'],[0.5,'claude'],[0.999999,'claude']]){
  assert.equal(W.chooseProvider(['gemini','claude','gemini'],()=>sample),expected);
 }
 assert.throws(()=>W.chooseProvider(['unknown']),/Unknown/);
 for(const sample of [-1,1,NaN])assert.throws(()=>W.chooseProvider(['gemini','claude'],()=>sample),/Invalid random/);
});
test('suite browser client sends the complete conversation to its automatic host',async()=>{
 const calls=[];
 const text=await W.browserRequest('qwen',[{role:'user',content:'hello'}],undefined,{sessionId:'suite-a',fetcher:async(url,init)=>{calls.push({url,init});return {ok:true,json:async()=>({text:'reply'})};}});
 assert.equal(text,'reply');assert.equal(calls.length,1);assert.equal(calls[0].url,'/api/web-model');
 const body=JSON.parse(calls[0].init.body);assert.equal(body.provider,'qwen');assert.equal(body.sessionId,'suite-a');assert.deepEqual(body.messages,[{role:'user',content:'hello'}]);assert.equal(body.op,'complete');
 assert.equal(calls[0].init.headers['X-Architex-Request'],'1');
});
test('suite browser cancellation cancels the host request without retrying it',async()=>{
 const controller=new AbortController(),calls=[];
 const pending=W.browserRequest('gemini',[{role:'user',content:'hello'}],controller.signal,{sessionId:'suite-b',fetcher:async(url,init)=>{
  const body=JSON.parse(init.body);calls.push(body);
  if(body.op==='cancel')return {ok:true,json:async()=>({cancelled:true})};
  return new Promise((resolve,reject)=>init.signal.addEventListener('abort',()=>reject(Object.assign(Error('aborted'),{name:'AbortError'})),{once:true}));
 }});
 controller.abort();await assert.rejects(pending,/aborted/);
 assert.deepEqual(calls.map(c=>c.op),['complete','cancel']);assert.equal(calls[0].id,calls[1].id);
});
test('suite browser rejects host errors and requires a chat session',async()=>{
 await assert.rejects(W.browserRequest('gemini',[],undefined,{fetcher:()=>{throw Error('Must not launch');}}),/session ID/);
 await assert.rejects(W.browserRequest('gemini',[],undefined,{sessionId:'suite',fetcher:async()=>({ok:false,json:async()=>({error:'Install a browser'})})}),/Install a browser/);
});
