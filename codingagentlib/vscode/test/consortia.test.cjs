'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const ChatCommands=require('../src/chat-commands.cjs');
const {Controller}=require('../src/controller.cjs'),{Worker}=require('../src/worker.cjs');
const binary=process.env.GROUP_TEST_WORKER||path.resolve(__dirname,'../bin/codingagent-worker'+(process.platform==='win32'?'.exe':''));
const config={enabled:true,maxConcurrency:3,maxModelCalls:100,maxChildSteps:30,roles:[
 {id:'a',title:'Architect',enabled:true,model:'model-a',instructions:'Map the files',allowEdits:true,allowCommands:true},
 {id:'b',title:'Reviewer',enabled:true,model:'model-b',instructions:'Review the result',allowEdits:true,allowCommands:true}]};
const reply=(request,action=null,extra={})=>({sessionId:request.sessionId,step:request.step,status:action?'act':'done',plan:'Complete the assigned Consortia stage',action,summary:'Observed result',...extra});
const observations=request=>(request.events||[]).filter(event=>event.kind==='observation').map(event=>event.value);
const toolNames=request=>(request.tools||[]).map(tool=>typeof tool==='string'?tool:tool?.name);
async function fixture(run){const root=await fs.mkdtemp(path.join(os.tmpdir(),'agent-consortia-')),worker=new Worker(binary,root,[process.execPath]);try{return await run(root,worker);}finally{await worker.close();await fs.rm(root,{recursive:true,force:true});}}

test('slash parser exposes /consortia with its task text',()=>{
 assert.deepEqual(ChatCommands.parseChatInput('/consortia Build and review the editor command'),{command:'consortia',prompt:'Build and review the editor command',mentions:[]});
 assert.match(ChatCommands.formatHelpText(),/\/consortia <task>/);
});

test('Consortia dispatch blocks hidden tools, serializes distinct personas, then synthesizes without another group',async()=>fixture(async(root,worker)=>{
 const rootMarker=path.join(root,'root-process-ran.txt'),childMarker=path.join(root,'child-command-ran.txt');
 const rootScript=`require('node:fs').writeFileSync(${JSON.stringify(rootMarker)},'started');setInterval(()=>{},1000)`;
 const childScript=`require('node:fs').writeFileSync(${JSON.stringify(childMarker)},'ran')`;
 const verifyScript=`const fs=require('node:fs');if(fs.readFileSync('a.txt','utf8')!=='written by a'||fs.readFileSync('b.txt','utf8')!=='written by b')process.exit(1)`;
 let attemptedRootProcess=false,attemptedSecondGroup=false,activeChildren=0,peakChildren=0,childFileWrites=0;
 const childRoles=new Set(),childModels=[],parentRequests=[];
 const parent=new Controller(worker,async request=>{
  parentRequests.push(request);
  const consortiaInstructions=(request.instructions||[]).join('\n');
  if(consortiaInstructions.includes('Consortia synthesis stage:')){
   if(!attemptedSecondGroup){
    attemptedSecondGroup=true;
    assert.ok(!toolNames(request).includes('spawn_agents'));
    return reply(request,{tool:'spawn_agents',args:{tasks:[{role:'a',goal:'Must not launch again'},{role:'b',goal:'Must not launch again'}]}});
   }
   if(!observations(request).some(observation=>observation.tool==='run_command'))return reply(request,{tool:'run_command',args:{command:process.execPath,args:['-e',verifyScript]}});
   return reply(request);
  }
  if(!attemptedRootProcess){
   attemptedRootProcess=true;
   assert.ok(!toolNames(request).includes('start_process'));
   return reply(request,{tool:'start_process',args:{command:process.execPath,args:['-e',rootScript]}});
  }
  const group=observations(request).find(observation=>observation.tool==='spawn_agents');
  if(group){
   assert.equal(group.result.children.length,2);
   assert.ok(group.result.children.every(child=>child.status==='complete'));
   return reply(request);
  }
  return reply(request,{tool:'spawn_agents',args:{tasks:[
   {id:'architect',role:'a',goal:'Inspect and make the bounded implementation edit',allowEdits:true,allowCommands:true},
   {id:'reviewer',role:'b',goal:'Inspect current code and make the bounded review edit',allowEdits:true,allowCommands:true},
  ]}});
 });
 const result=await parent.run('Use two different personas', {edits:true,commands:true}, 12, false, [], [], 'run', 0, 'build', {
  consortiaMode:true,groupConfig:config,
  delegationModelFactory:role=>async request=>{
   childRoles.add(role.id);childModels.push(role.model);activeChildren++;peakChildren=Math.max(peakChildren,activeChildren);
   await new Promise(resolve=>setTimeout(resolve,5));activeChildren--;
   assert.equal(request.permissions.allowCommands,false);
   assert.ok(request.instructions.some(instruction=>instruction.includes(`Host-assigned role ${role.id}: ${role.instructions}`)));
   assert.ok(request.instructions.some(instruction=>instruction.includes('Consortia child roles are command-disabled')));
   const names=toolNames(request);
   for(const name of ['run_command','run_script','nodejs','python3','workflow_run','tool_run','start_process','write_stdin','stop_process','read_command_output'])assert.ok(!names.includes(name),`${name} must be hidden in child roles`);
   if(!observations(request).some(observation=>observation.tool==='write_file')){
    if(!request.repairHint){
     return reply(request,{tool:'run_command',args:{command:process.execPath,args:['-e',childScript]}});
    }
    childFileWrites++;
    return reply(request,{tool:'write_file',args:{path:`${role.id}.txt`,content:`written by ${role.id}`,expectedHash:'missing'}});
   }
   return reply(request);
  },
 });
 assert.equal(result.status,'complete',JSON.stringify(result));
 assert.equal(peakChildren,1,'child model turns must be serialized');
 assert.deepEqual([...childRoles].sort(),['a','b']);
 assert.deepEqual([...new Set(childModels)].sort(),['model-a','model-b']);
 assert.equal(childFileWrites,2);
 await assert.rejects(fs.access(rootMarker));
 await assert.rejects(fs.access(childMarker));
 assert.equal(await fs.readFile(path.join(root,'a.txt'),'utf8'),'written by a');
 assert.equal(await fs.readFile(path.join(root,'b.txt'),'utf8'),'written by b');
 assert.equal(attemptedSecondGroup,true);
 const saved=await worker.dispatch({op:'session',session:parent.session});
 assert.equal(saved.events.filter(event=>event.kind==='user'&&event.value?.status==='consortia_group_attempt').length,1);
 assert.ok(saved.events.some(event=>event.kind==='user'&&event.value?.status==='consortia_group_complete'));
 assert.ok(parentRequests.some(request=>(request.instructions||[]).some(instruction=>instruction.includes('Consortia synthesis stage:'))));
}));

test('Consortia persists its two-attempt cap across resumes and rejects a third group before dispatch',async()=>fixture(async(root,worker)=>{
 let groupResponses=0,childRuns=0;
 const parent=new Controller(worker,async request=>{
  groupResponses++;
  if(groupResponses===2)assert.ok((request.instructions||[]).some(instruction=>instruction.includes('Consortia retry stage:')));
  if(groupResponses===3){
   assert.ok((request.instructions||[]).some(instruction=>instruction.includes('Consortia group attempts are exhausted')));
   assert.ok(!toolNames(request).includes('spawn_agents'));
  }
  return reply(request,{tool:'spawn_agents',args:{tasks:[{role:'a',goal:'Report partial progress'},{role:'b',goal:'Report partial progress'}]}});
 });
 const options={consortiaMode:true,groupConfig:config,delegationModelFactory:()=>async request=>{childRuns++;return reply(request,null,{outcome:'partial'});}};
 const first=await parent.run('Inspect via multiple personas',{edits:true},1,false,[],[],'run',0,'build',options);
 assert.equal(first.status,'paused');
 const second=await parent.run('',{edits:true},1,true,[],[],'run',0,'build',options);
 assert.equal(second.status,'paused');
 const third=await parent.run('',{edits:true},1,true,[],[],'run',0,'build',options);
 assert.equal(third.status,'paused');
 assert.equal(third.reason,'consortia_group_attempts_exhausted');
 assert.equal(groupResponses,3,'the third model proposal must be blocked before native dispatch');
 assert.equal(childRuns,4,'only two two-role groups may run');
 const saved=await worker.dispatch({op:'session',session:parent.session});
 const attempts=saved.events.filter(event=>event.kind==='user'&&event.value?.status==='consortia_group_attempt');
 assert.deepEqual(attempts.map(event=>event.value.attempt),[1,2]);
 assert.equal(saved.events.filter(event=>event.value?.status==='consortia_group_complete').length,0);
}));

test('resume consumes an interrupted pending group reservation before allowing its one retry',async()=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'agent-consortia-pending-'));
 let worker=new Worker(binary,root,[process.execPath]);
 try{
  const parent=await worker.call('agent_start',{goal:'Resume interrupted Consortia work',allow_edits:true,allow_commands:true});
  await worker.dispatch({op:'event',session:parent.id,value:{status:'agent_group_policy',config,text:'Host roles for Consortia recovery'}});
  await worker.dispatch({op:'event',session:parent.id,value:{status:'consortia_policy',text:'Session uses Consortia Mode'}});
  await worker.dispatch({op:'event',session:parent.id,value:{status:'execution_mode',mode:'build'}});
  const reserved=await worker.call('agent_next',{session_id:parent.id});
  const response=reply(reserved,{tool:'spawn_agents',args:{tasks:[{role:'a',goal:'Role A'},{role:'b',goal:'Role B'}]}});
  const ticket=await worker.call('agent_delegate_begin',{session_id:parent.id,response});
  assert.ok(ticket.callId);
  await worker.close();
  worker=new Worker(binary,root,[process.execPath]);
  const controller=new Controller(worker,async request=>{
   assert.ok(request.instructions.some(instruction=>instruction.includes('Consortia retry stage:')));
   assert.ok(toolNames(request).includes('spawn_agents'));
   assert.ok(observations(request).some(observation=>observation.tool==='spawn_agents'));
   return reply(request,null,{outcome:'partial'});
  });
  controller.session=parent.id;
  const result=await controller.run('',{edits:true,commands:true},1,true,[],[],'run',0,'build',{groupConfig:config});
  assert.equal(result.outcome,'partial');
  const saved=await worker.dispatch({op:'session',session:parent.id});
  const attempts=saved.events.filter(event=>event.kind==='user'&&event.value?.status==='consortia_group_attempt');
  assert.deepEqual(attempts.map(event=>event.value.attempt),[1]);
  assert.equal(attempts[0].value.step,reserved.step);
  assert.equal(saved.events.filter(event=>event.kind==='observation'&&event.value?.tool==='spawn_agents').length,1);
 }finally{await worker.close();await fs.rm(root,{recursive:true,force:true});}
});

test('a rejected unreserved group proposal does not consume the one retry',async()=>fixture(async(root,worker)=>{
 let parentGroupResponses=0,activeGroup=0,childRuns=0;
 const dependentTasks=[
  {id:'inspect',title:'Inspect',status:'in_progress'},
  {id:'implement',title:'Implement',status:'pending',dependsOn:['inspect']},
 ];
 const parent=new Controller(worker,async request=>{
  const instructions=(request.instructions||[]).join('\n');
  if(instructions.includes('Consortia synthesis stage:'))return reply(request);
  const priorGroup=observations(request).find(observation=>observation.tool==='spawn_agents');
  const rejectedProposal=(request.events||[]).some(event=>event.kind==='protocol_error'&&event.value?.error?.includes('taskId'));
  parentGroupResponses++;
  if(priorGroup&&!rejectedProposal){
   assert.ok(instructions.includes('Consortia retry stage:'));
   return reply(request,{tool:'spawn_agents',args:{tasks:[{role:'a',goal:'Unreserved invalid proposal'},{role:'b',goal:'Unreserved invalid proposal'}]}},{tasks:structuredClone(dependentTasks)});
  }
  activeGroup=parentGroupResponses===1?1:2;
  return reply(request,{tool:'spawn_agents',args:{tasks:[{role:'a',goal:'Role A'},{role:'b',goal:'Role B'}]}});
 });
 const result=await parent.run('Recover from an invalid group proposal',{edits:true},20,false,[],[],'run',0,'build',{
  consortiaMode:true,groupConfig:config,
  delegationModelFactory:()=>async request=>{childRuns++;return reply(request,null,{outcome:activeGroup===1?'partial':'complete'});},
 });
 assert.equal(result.status,'complete',JSON.stringify(result));
 assert.equal(parentGroupResponses,3,'the invalid proposal gets one repair turn before the valid retry');
 assert.equal(childRuns,4,'only the two actually reserved groups should start children');
 const saved=await worker.dispatch({op:'session',session:parent.session});
 const attempts=saved.events.filter(event=>event.kind==='user'&&event.value?.status==='consortia_group_attempt');
 assert.deepEqual(attempts.map(event=>event.value.attempt),[1,2]);
 assert.ok(saved.events.some(event=>event.kind==='protocol_error'&&event.value?.error?.includes('taskId')));
 assert.ok(saved.events.some(event=>event.kind==='user'&&event.value?.status==='consortia_group_complete'&&event.value.attempt===2));
}));
