'use strict';
// Runs the browser response path in an actual VS Code Electron extension host.
// Quick Pick rendering and acceptance are covered by web-response-picker.test.
const assert=require('node:assert/strict');
const vscode=require('vscode');
const {chromium}=require('playwright');
const {WebBrowser}=require('../src/web-browser.cjs');
const {validateAgentResponse}=require('../src/web-response.cjs');
const parseReply=require('../src/provider.cjs').parseReply;

exports.run=async()=>{
 const extension=vscode.extensions.getExtension('bdug.rabbithole');
 await extension.activate();
 assert.ok((await vscode.commands.getCommands(true)).includes('codingagent.takeWebResponse'));
 await vscode.commands.executeCommand('codingagent.takeWebResponse');

 let submissions=0,pickerCalls=0,responseEditorOpens=0;
 const browser=await chromium.launch({headless:true});
 const create=browser.newContext.bind(browser);
 browser.newContext=async()=>{
  const context=await create();
  await context.exposeBinding('recordSubmission',()=>submissions++);
  await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:`<textarea aria-label="Prompt"></textarea><button aria-label="Send">Send</button><main></main><script>
   document.querySelector('button').onclick=()=>{
    const request=JSON.parse(document.querySelector('textarea').value);
    window.recordSubmission();
    const user=document.createElement('div');user.dataset.messageAuthorRole='user';user.textContent='request';document.querySelector('main').append(user);
    const reply={sessionId:request.sessionId,step:request.step,status:'done',plan:'Summarize the response',action:null,summary:'Provider reply received'};
    const answer=document.createElement('div');answer.dataset.messageAuthorRole='assistant';answer.textContent=JSON.stringify(reply);document.querySelector('main').append(answer);
   };
  </script>`}));
  context.once('page',page=>page.once('domcontentloaded',()=>setTimeout(()=>page.close(),10)));
  return context;
 };
 const expected={sessionId:'electron-review-check',step:1,responseSchema:{type:'object',required:['sessionId','step','status','plan','action','summary'],properties:{sessionId:{const:'electron-review-check'},step:{const:1},status:{const:'done'},plan:{type:'string',minLength:1},action:{type:'null'},summary:{type:'string',minLength:1}}}};
 const transport=new WebBrowser({
  chromium:{launch:async()=>browser},pollMs:10,readyMs:10,stableMs:30,
  consentWaitMs:0,consentSettleMs:0,
  acceptAutomaticResponse:(text,turn)=>validateAgentResponse(parseReply(text),turn),
  selectResponse:async options=>{
   pickerCalls++;
   const values=await options.readCandidates();
   return values.find(value=>value.validation?.valid)?.text;
  }
 });
 const editorListener=vscode.workspace.onDidOpenTextDocument(document=>{
  if(document.uri.scheme==='codingagent-snapshot'&&document.uri.path.includes('/web-response/'))responseEditorOpens++;
 });
 try{
  const prompt=JSON.stringify(expected);
  const automatic=await transport.complete('chatgpt',prompt,undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected});
  assert.equal(validateAgentResponse(parseReply(automatic),expected).valid,true);
  assert.equal(pickerCalls,0,'Unchecked review must not open response selection');

  const reviewed=await transport.complete('chatgpt',prompt,undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected,reviewResponse:true});
  assert.equal(validateAgentResponse(parseReply(reviewed),expected).valid,true);
  assert.equal(pickerCalls,1,'Enabled review must request response selection');
  assert.equal(submissions,2,'Each turn submits exactly once');
  assert.equal(responseEditorOpens,0,'Response selection must not open a text editor');
  const result={passed:true,vscode:vscode.version,submissions,pickerCalls,responseEditorOpens,
   checks:['automatic-when-review-disabled','selection-when-review-enabled','single-submit-per-turn','no-text-editor-preview']};
  await require('node:fs/promises').writeFile(process.env.CODINGAGENT_HOST_TEST_RESULT,JSON.stringify(result));
  console.log('PASS actual VS Code browser response host: '+JSON.stringify(result));
 }finally{
  editorListener.dispose();
  await transport.dispose();
 }
};
