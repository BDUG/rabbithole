'use strict';
// Execute real native-worker review boundaries inside a disposable VS Code host.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),vscode=require('vscode');
exports.run=async()=>{
 const extension=vscode.extensions.getExtension('bdug.rabbithole');assert.ok(extension);await extension.activate();
 const {Worker}=require(path.join(extension.extensionPath,'src/worker.cjs'));const {Controller}=require(path.join(extension.extensionPath,'src/controller.cjs'));
 const root=process.env.CODINGAGENT_HOST_TEST_ROOT;
 const worker=new Worker(path.join(extension.extensionPath,'bin/codingagent-worker'+(process.platform==='win32'?'.exe':'')),root,[]);
 try{
  const health=await worker.dispatch({op:'health'});
  const database=health.tools.find(t=>t.name==='database_write');
  assert.equal(database.parameters.properties.vector.type,'array');
  assert.equal(database.parameters.properties.expectedRevision.type,'integer');
  const model=async r=>({sessionId:r.sessionId,step:r.step,status:'act',plan:'Propose a reviewed edit',action:{tool:'write_file',args:{path:'denied.txt',content:'unsafe',expectedHash:'missing'}}});
  const reviewed=new Controller(worker,model,()=>{},async()=>({approved:false,reason:'declined'}));
  const result=await reviewed.run('Review every edit',{edits:true},8);
  assert.equal(result.reason,'tool_review_declined');
  const gated=new Controller(worker,model);
  const gate=await gated.run('Never bypass the gate',{edits:true},8,false,[],[],'run',0,'build',{decisionMode:'gate',decisionModel:async()=>({approve:false})});
  assert.equal(gate.reason,'decision_gate_rejected');
  await assert.rejects(fs.access(path.join(root,'denied.txt')));
  const session=await worker.dispatch({op:'session',session:gated.session});
  assert.ok(!session.events.some(e=>e.kind==='observation'&&e.value.tool==='write_file'));
  await fs.writeFile(process.env.CODINGAGENT_HOST_TEST_RESULT,JSON.stringify({passed:true,vscode:vscode.version,platform:process.platform,arch:process.arch,checks:['native-typed-tool-discovery','non-terminal-host-denial','persistent-decision-veto','no-native-file-write']}));
 }finally{await worker.close();await vscode.commands.executeCommand('codingagent.stop');}
};
