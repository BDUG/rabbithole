'use strict';
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {LocalRuntime}=require('./local.js');
(async()=>{
 const workspace=await fs.mkdtemp(path.join(os.tmpdir(),'local-judge-')),runtime=new LocalRuntime({workspace});
 let judged=0,models=0;
 try{
  const result=await runtime.run({goal:'Produce a reviewed summary',batch:10,judgeMode:'complete',judgeOnError:'fail',judgePrecheck:false,maxJudgeRetries:2,
   resultJudge:async()=>({verdict:++judged===1?'revise':'pass',score:1,summary:'Reviewed'}),
   model:async r=>JSON.stringify({sessionId:r.sessionId,step:r.step,status:'done',plan:'Summarize',action:null,outcome:'complete',summary:++models===1?'Initial summary':'Revised summary'})});
  assert.equal(result.status,'complete');assert.equal(judged,2);assert.equal(models,2);
  assert.equal(result.judgment.verdict,'pass');
  const tools=await runtime.coreTools({names:['database_write','docker_run_task']});
  assert.equal(tools.find(t=>t.name==='database_write').permission,'edits');
  assert.equal(tools.find(t=>t.name==='docker_run_task').permission,'commands');
  const denied=await runtime.run({goal:'Never perform a vetoed write',allowEdits:true,batch:10,decisionMode:'gate',
   decisionModel:async()=>({approve:false,rationale:'Not approved'}),
   model:async r=>JSON.stringify({sessionId:r.sessionId,step:r.step,status:'act',plan:'Propose write',action:{tool:'write_file',args:{path:'denied.txt',content:'unsafe',expectedHash:'missing'}}})});
  assert.equal(denied.reason,'decision_gate_rejected');
  await assert.rejects(fs.access(path.join(workspace,'denied.txt')));
  console.log('LocalRuntime result-judge repair and permission integration passed');
 }finally{await runtime.close();await fs.rm(workspace,{recursive:true,force:true});}
})().catch(e=>{console.error(e);process.exitCode=1;});
