'use strict';
// Real editor host: native sessions and concurrent role callbacks, no external models.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),vscode=require('vscode');
const observations=r=>(r.events||[]).filter(e=>e.kind==='observation').map(e=>e.value);
const reply=(r,action=null)=>({sessionId:r.sessionId,step:r.step,status:action?'act':'done',plan:'Inspect delegated evidence',action,summary:'Observed native receipts'});
exports.run=async()=>{
 const extension=vscode.extensions.getExtension('bdug.rabbithole');assert.ok(extension);await extension.activate();
 const {Worker}=require(path.join(extension.extensionPath,'src/worker.cjs'));const {Controller}=require(path.join(extension.extensionPath,'src/controller.cjs'));
 const root=process.env.CODINGAGENT_HOST_TEST_ROOT;
 const worker=new Worker(path.join(extension.extensionPath,'bin/codingagent-worker'+(process.platform==='win32'?'.exe':'')),root,[]);
 try{
  await fs.writeFile(path.join(root,'group-source.txt'),'evidence');
  let active=0,peak=0,started=0,release;const ready=new Promise(r=>release=r),sessions=new Set(),models=[],events=[];
  const config={enabled:true,maxConcurrency:2,maxModelCalls:30,maxChildSteps:12,roles:['a','b'].map(id=>({id,title:id,enabled:true,model:'configured-'+id,allowEdits:false,allowCommands:false}))};
  const parent=new Controller(worker,async request=>{
   const group=observations(request).find(o=>o.tool==='spawn_agents');
   if(!group)return reply(request,{tool:'spawn_agents',args:{tasks:['a','b'].map(role=>({role,goal:'Inspect source'}))}});
   assert.equal(group.result.children.length,2);
   assert.ok(group.result.children.every(c=>c.status==='complete'&&c.receipts.some(r=>r.tool==='read_file'&&r.ok)));
   return reply(request);
  },event=>events.push(event));
  const result=await parent.run('Verify editor group',{},8,false,[],[],'run',0,'build',{groupConfig:config,delegationModelFactory:role=>{
   models.push(role.model);return async request=>{
    sessions.add(request.sessionId);assert.equal(request.permissions.allowEdits,false);
    if(!observations(request).length){active++;peak=Math.max(peak,active);if(++started===2)release();await ready;active--;return reply(request,{tool:'read_file',args:{path:'group-source.txt'}});}
    return reply(request);
   };
  }});
  assert.equal(result.status,'complete');assert.equal(peak,2);assert.equal(sessions.size,2);assert.ok(!sessions.has(parent.session));
  assert.deepEqual(models.sort(),['configured-a','configured-b']);assert.equal(events.filter(e=>e.kind==='session').length,1);
  assert.ok(events.some(e=>e.kind==='delegation'&&e.childSessionId));
  await fs.writeFile(process.env.CODINGAGENT_HOST_TEST_RESULT,JSON.stringify({passed:true,vscode:vscode.version,checks:['extension-activation','native-child-receipts','concurrent-role-callbacks','configured-role-routing','child-permission-ceiling','stable-root-notifications']}));
 }finally{await worker.close();await vscode.commands.executeCommand('codingagent.stop');}
};
