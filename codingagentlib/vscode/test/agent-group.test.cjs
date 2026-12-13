'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const Group=require('../src/agent-group.cjs'),{Controller}=require('../src/controller.cjs'),{Worker}=require('../src/worker.cjs');
const binary=process.env.GROUP_TEST_WORKER||path.resolve(__dirname,'../bin/codingagent-worker'+(process.platform==='win32'?'.exe':''));
const config={enabled:true,maxConcurrency:2,maxModelCalls:100,maxChildSteps:30,roles:[
 {id:'a',title:'A',enabled:true,model:'model-a',instructions:'Role A',allowEdits:true,allowCommands:true},
 {id:'b',title:'B',enabled:true,model:'model-b',instructions:'Role B',allowEdits:true,allowCommands:true}]};
const reply=(request,action=null,extra={})=>({sessionId:request.sessionId,step:request.step,status:action?'act':'done',plan:'Execute and verify the assigned work',action,summary:'Observed result',...extra});
const observations=request=>(request.events||[]).filter(e=>e.kind==='observation').map(e=>e.value);
async function fixture(run){const root=await fs.mkdtemp(path.join(os.tmpdir(),'agent-group-')),worker=new Worker(binary,root,[process.execPath]);try{return await run(root,worker);}finally{await worker.close();await fs.rm(root,{recursive:true,force:true});}}

test('group validation and DAG scheduling enforce host roles and active ceiling',async()=>{
 const resources=new Group.RunResources({maxConcurrency:2});
 const tasks=Group.tasksFor([{id:'a',role:'a',goal:'A'},{id:'b',role:'b',goal:'B'},{id:'c',role:'a',goal:'C',dependsOn:['a']}],config);
 let started=0,active=0,peak=0,release;const ready=new Promise(resolve=>release=resolve);
 const result=await Group.runGroup(tasks,{resources,run:async task=>{active++;peak=Math.max(peak,active);if(++started===2)release();await ready;active--;return {status:'complete',sessionId:task.id};}});
 assert.equal(result.allSucceeded,true);assert.equal(peak,2);assert.equal(resources.peak,2);
 assert.throws(()=>Group.tasksFor([{role:'unknown',goal:'x'}],config));
 assert.throws(()=>Group.tasksFor([{id:'x',role:'a',goal:'x',dependsOn:['x']}],config));
 assert.throws(()=>Group.tasksFor([{role:'a',goal:'x',model:'unapproved'}],config));
 assert.throws(()=>Group.tasksFor([{role:'a',goal:'x'}],{...config,enabled:false}));
});

test('shared model budget and abort bound uncooperative callbacks',async()=>{
 const resources=new Group.RunResources({maxModelCalls:1}),abort=new AbortController();let called=0;
 const call=Group.invoke(()=>{called++;return new Promise(()=>{});},{},abort.signal,resources);
 await Promise.resolve();abort.abort();await assert.rejects(call,{name:'AbortError'});
 assert.equal(called,1);
 await assert.rejects(Group.invoke(async()=>{}, {},undefined,resources),error=>error.code==='group_model_budget');
});

test('real native children run concurrent role models without changing the primary session',async()=>fixture(async(root,worker)=>{
 await fs.writeFile(path.join(root,'source.txt'),'observed');
 let active=0,peak=0,started=0,release;const ready=new Promise(resolve=>release=resolve),ids=new Set(),models=[],events=[];
 const parent=new Controller(worker,async request=>{
  const obs=observations(request),group=obs.find(o=>o.tool==='spawn_agents');
  if(!group)return reply(request,{tool:'spawn_agents',args:{tasks:[{id:'a',role:'a',goal:'A'},{id:'b',role:'b',goal:'B'}]}});
  assert.equal(group.result.children.length,2);
  assert.ok(group.result.children.every(child=>child.status==='complete'&&child.receipts.some(r=>r.tool==='read_file'&&r.ok)));
  if(!obs.some(o=>o.tool==='read_agent_session'))return reply(request,{tool:'read_agent_session',args:{sessionId:group.result.children[0].sessionId,limit:6000}});
  return reply(request);
 },event=>events.push(event));
 const result=await parent.run('Coordinate A and B',{},10,false,[],[],'run',0,'build',{groupConfig:config,delegationModelFactory:role=>{
  models.push(role.model);return async request=>{
   ids.add(request.sessionId);
   if(!observations(request).length){active++;peak=Math.max(peak,active);if(++started===2)release();await ready;active--;return reply(request,{tool:'read_file',args:{path:'source.txt'}});}
   return reply(request);
  };
 }});
 assert.equal(result.status,'complete');assert.equal(peak,2);assert.equal(ids.size,2);assert.ok(!ids.has(parent.session));
 assert.deepEqual(models.sort(),['model-a','model-b']);assert.equal(events.filter(e=>e.kind==='session').length,1);
 assert.ok(events.some(e=>e.kind==='delegation'&&e.childSessionId));
}));

test('Plan and parent permissions cap child writes even for writable host roles',async()=>fixture(async(root,worker)=>{
 const parent=new Controller(worker,async request=>observations(request).some(o=>o.tool==='spawn_agents')?reply(request,null,{outcome:'partial'}):reply(request,{tool:'spawn_agents',args:{tasks:[{role:'a',goal:'Denied write',allowEdits:true,allowCommands:true}]}}));
 const result=await parent.run('Make a plan',{edits:true,commands:true},10,false,[],[],'run',0,'plan',{groupConfig:config,delegationModelFactory:()=>async request=>{
  assert.equal(request.permissions.allowEdits,false);assert.equal(request.permissions.allowCommands,false);
  return observations(request).length?reply(request,null,{outcome:'partial'}):reply(request,{tool:'write_file',args:{path:'denied.txt',content:'unsafe',expectedHash:'missing'}});
 }});
 assert.equal(result.outcome,'partial');await assert.rejects(fs.access(path.join(root,'denied.txt')));
}));

test('delegated source changes invalidate earlier parent verification and bind fresh checks',async()=>fixture(async(root,worker)=>{
 let denied=false;
 const parent=new Controller(worker,async request=>{
  const obs=observations(request),group=obs.find(o=>o.tool==='spawn_agents');
  if(!obs.length)return reply(request,{tool:'run_command',args:{command:process.execPath,args:['-e','process.exit(0)']}});
  if(!group)return reply(request,{tool:'spawn_agents',args:{tasks:[{role:'a',goal:'Write a file',allowEdits:true}]}});
  denied=(request.events||[]).some(e=>e.kind==='protocol_error'&&JSON.stringify(e.value).includes('Delegated changes'))||denied;
  const last=obs.at(-1);
  if(denied&&last.tool==='spawn_agents')return reply(request,{tool:'run_command',args:{command:process.execPath,args:['-e',"require('node:assert/strict').equal(require('node:fs').readFileSync('result.txt','utf8'),'verified')"]}});
  return reply(request);
 });
 const result=await parent.run('Implement and verify',{edits:true,commands:true},10,false,[],[],'run',0,'build',{groupConfig:config,delegationModelFactory:()=>async request=>observations(request).length?reply(request):reply(request,{tool:'write_file',args:{path:'result.txt',content:'verified',expectedHash:'missing'}})});
 assert.equal(result.status,'complete',JSON.stringify(result));assert.equal(denied,true);
 const saved=await worker.dispatch({op:'session',session:parent.session});
 assert.ok(saved.verificationBinding.files.some(file=>file.path==='result.txt'));
}));

test('partial failures skip dependents and preserve independent successes',async()=>fixture(async(root,worker)=>{
 const parent=new Controller(worker,async request=>{
  const group=observations(request).find(o=>o.tool==='spawn_agents');
  if(group){assert.deepEqual(group.result.hostResults.map(r=>r.status),['complete','failed','skipped','complete']);return reply(request,null,{outcome:'partial'});}
  return reply(request,{tool:'spawn_agents',args:{tasks:[{id:'a',role:'a',goal:'A'},{id:'b',role:'b',goal:'B'},{id:'c',role:'a',goal:'C',dependsOn:['b']},{id:'d',role:'a',goal:'D',dependsOn:['a']}]}});
 });
 const result=await parent.run('Retain partial work',{},10,false,[],[],'run',0,'build',{groupConfig:config,delegationModelFactory:role=>async request=>{
  if(role.id==='b')throw Error('Independent role failed');await new Promise(resolve=>setTimeout(resolve,10));return reply(request);
 }});
 assert.equal(result.outcome,'partial');
}));

test('stop cancels child callbacks and cleans up their native interactive processes',{timeout:15000},async()=>fixture(async(root,worker)=>{
 const pids=[];let release;const ready=new Promise(resolve=>release=resolve);let waiting=0;
 const parent=new Controller(worker,async request=>reply(request,{tool:'spawn_agents',args:{tasks:[{role:'a',goal:'a',allowCommands:true},{role:'b',goal:'b',allowCommands:true}]}}));
 const running=parent.run('Cancel a group',{commands:true},10,false,[],[],'run',0,'build',{groupConfig:config,delegationModelFactory:role=>async request=>{
  if(!(request.tools||[]).some(tool=>(typeof tool==='string'?tool:tool.name)==='start_process'))return reply(request,{tool:'discover_tools',args:{names:['start_process']}});
  if(!observations(request).some(o=>o.tool==='start_process'))return reply(request,{tool:'start_process',args:{command:process.execPath,args:['-e',"require('node:fs').writeFileSync('"+role.id+".pid',String(process.pid));setTimeout(()=>{},30000)"]}});
  if(++waiting===2)release();return new Promise(()=>{});
 }});
 await ready;
 for(const role of ['a','b']){
  const file=path.join(root,role+'.pid');let text;
  for(let tries=0;tries<100;tries++){try{text=await fs.readFile(file,'utf8');break;}catch{await new Promise(resolve=>setTimeout(resolve,20));}}
  assert.ok(text,'Native child process started');pids.push(Number(text));
 }
 await parent.stop();const result=await running;assert.equal(result.reason,'cancelled');
 if(process.platform!=='win32')for(const pid of pids)assert.throws(()=>process.kill(pid,0),error=>error.code==='ESRCH');
}));

test('restart preserves uncertain child receipts and never calls a model to replay them',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'group-restart-'));let worker=new Worker(binary,root,[]);
 try{
  const parent=await worker.call('agent_start',{goal:'Interrupted group'}),request=await worker.call('agent_next',{session_id:parent.id});
  const ticket=await worker.call('agent_delegate_begin',{session_id:parent.id,response:reply(request,{tool:'spawn_agent',args:{goal:'Uncertain'}})});
  const child=await worker.call('agent_delegate_child',{session_id:parent.id,callId:ticket.callId,role:'a',goal:'Uncertain',allowEdits:true,allowCommands:true});
  assert.equal(child.allowEdits,false);assert.equal(child.allowCommands,false);
  await worker.close();
  const file=path.join(root,'.codingagentlib-rust/sessions',child.id+'.json'),saved=JSON.parse(await fs.readFile(file,'utf8'));
  saved.receipts.uncertain={state:'running',fingerprint:'0'.repeat(64)};await fs.writeFile(file,JSON.stringify(saved));
  worker=new Worker(binary,root,[]);let called=0;
  const controller=new Controller(worker,async()=>{called++;throw Error('Replay forbidden');});controller.session=parent.id;
  for(let i=0;i<2;i++)assert.equal((await controller.run('',{},10,true)).reason,'uncertain_delegation');
  assert.equal(called,0);
 }finally{await worker.close();await fs.rm(root,{recursive:true,force:true});}
});

test('the extension role-model adapter routes immutable configured models without a root-session closure',async()=>{
 const {createRoleModel}=require('../src/role-model.cjs'),calls=[];
 const base={endpoint:'http://127.0.0.1:3333/v1/chat/completions',transport:'openai',model:'root',timeout:5,purposeModels:{review:{model:'review-default'}}};
 const roles=[{id:'a',model:'model-a'},{id:'reviewer',model:''}];
 const models=roles.map(role=>createRoleModel(role,{base,complete:async(selected,key,request,signal)=>{calls.push({model:selected.model,session:request.sessionId,key});return request;},secret:async()=> 'host-only-key'}));
 base.model='changed';base.purposeModels.review.model='changed';
 await Promise.all(models.map((model,i)=>model({sessionId:'child-'+i},new AbortController().signal)));
 assert.deepEqual(calls.map(c=>c.model),['model-a','review-default']);assert.deepEqual(calls.map(c=>c.session),['child-0','child-1']);
 assert.ok(calls.every(c=>c.key==='host-only-key'));
});

test('role adapter sends configured models and isolated native sessions over real HTTP',async()=>fixture(async(root,worker)=>{
 const http=require('node:http'),{createRoleModel}=require('../src/role-model.cjs');
 const seen=[];let active=0,peak=0,release;const ready=new Promise(r=>release=r);
 const server=http.createServer(async(req,res)=>{
  try{
   let raw='';for await(const chunk of req)raw+=chunk;
   const body=JSON.parse(raw),request=JSON.parse(body.messages[1].content);
   seen.push({model:body.model,session:request.sessionId});active++;peak=Math.max(peak,active);
   if(seen.length===2)release();await ready;active--;
   res.setHeader('Content-Type','application/json');res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(reply(request))}}]}));
  }catch(error){res.statusCode=500;res.end(JSON.stringify({error:error.message}));}
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 try{
  const base={endpoint:'http://127.0.0.1:'+server.address().port+'/v1/chat/completions',transport:'openai',model:'root',timeout:5,retry:{maxAttempts:1}};
  const parent=new Controller(worker,async request=>observations(request).some(o=>o.tool==='spawn_agents')?reply(request):reply(request,{tool:'spawn_agents',args:{tasks:[{role:'a',goal:'A'},{role:'b',goal:'B'}]}}));
  const result=await parent.run('Route real HTTP role requests',{},8,false,[],[],'run',0,'build',{groupConfig:config,delegationModelFactory:role=>createRoleModel(role,{base})});
  assert.equal(result.status,'complete');assert.equal(peak,2);assert.deepEqual(seen.map(s=>s.model).sort(),['model-a','model-b']);
  assert.equal(new Set(seen.map(s=>s.session)).size,2);assert.ok(seen.every(s=>s.session!==parent.session));
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
}));
