'use strict';
const path=require('node:path');
const {chromium}=(()=>{try{return require('playwright');}catch{return require('playwright-core');}})();
(async()=>{
 const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
 try{
  const page=await browser.newPage();await page.setContent('<!doctype html><title>Agent review acceptance</title>');
  for(const name of ['spec','checks','acceptance','context','planning','independent-review','tool-routing','loop'])await page.addScriptTag({path:path.resolve(__dirname,'../codingagentlib/javascript/'+name+'.js')});
  await page.evaluate(async()=>{
   let denied=false;
   try{await SuiteCodingAgentLoop.run({id:'missing',events:[],tools:[],permissions:{}},{resultJudge:async()=>({verdict:'pass'})});}catch(error){denied=/result-judge/.test(error.message);}
   if(!denied)throw Error('Missing browser helper silently disabled review');
  });
  await page.addScriptTag({path:path.resolve(__dirname,'../codingagentlib/javascript/result-judge.js')});
  await page.evaluate(async()=>{
   for(const approve of [false,'true',undefined]){
    let actions=0,finishes=0;
    const result=await SuiteCodingAgentLoop.run({id:'gate',events:[],tools:[{name:'write_file'}],permissions:{allowEdits:true}},
     {batch:0,record:async()=>{},act:async()=>{actions++;return {ok:true};},finish:async()=>{finishes++;},decisionMode:'gate',decisionModel:async()=>({approve}),
      model:async r=>JSON.stringify({sessionId:r.sessionId,step:r.step,status:'act',plan:'Propose an edit',action:{tool:'write_file',args:{path:'denied.txt',content:'unsafe',expectedHash:'missing'}}})});
    if(result.reason!=='decision_gate_rejected'||actions||finishes)throw Error('Browser decision veto was bypassed');
   }
   let judged=0;
   const reviewed=await SuiteCodingAgentLoop.run({id:'review',events:[],tools:[],permissions:{}},{batch:0,record:async()=>{},finish:async()=>{},
    resultJudge:async()=>({verdict:++judged===1?'revise':'pass',summary:'Reviewed'}),
    model:async r=>JSON.stringify({sessionId:r.sessionId,step:r.step,status:'done',action:null,plan:'Summarize evidence',summary:'Summary '+r.step,outcome:'complete'})});
   if(reviewed.status!=='complete'||judged!==2)throw Error('Browser judge repair did not execute');
  });
  console.log(JSON.stringify({passed:true,checks:['missing-helper-fails-closed','persistent-decision-veto','independent-completion-review'],browser:await browser.version()}));
 }finally{await browser.close();}
})().catch(error=>{console.error(error);process.exitCode=1;});
