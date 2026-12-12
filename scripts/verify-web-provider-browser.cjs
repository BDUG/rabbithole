'use strict';
// Local end-to-end fixture: suite UI -> Python HTTP -> Node IPC -> provider DOM.
const assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process');
const {chromium}=require('../codingagentlib/vscode/node_modules/playwright');
const root=path.resolve(__dirname,'..');
(async()=>{
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'suite-web-e2e-'));
 const preload=path.join(dir,'browser-fixture.cjs');
 const html=`<section aria-labelledby="cookie-title"><h2 id="cookie-title">Cookie preferences</h2><button onclick="this.parentNode.remove()">Accept all cookies</button></section><textarea></textarea><button aria-label="Send">Send</button><main></main><script>
 document.querySelector('[aria-label=Send]').onclick=()=>{
 const text=document.querySelector('textarea').value;
 const request=JSON.parse(text.slice(text.lastIndexOf('USER:\\n')+6));
 const action=request.step===1?{tool:'list_files',args:{}}:null;
 const reply={sessionId:request.sessionId,step:request.step,status:action?'act':'done',action,plan:'Inspect the workspace listing',tasks:[],summary:'Inspected the workspace listing',verification:[]};
 const element=document.createElement('model-response');const markdown=document.createElement('div');markdown.className='markdown';markdown.textContent=JSON.stringify(reply);element.append(markdown);document.querySelector('main').append(element);
 };</script>`;
 await fs.writeFile(preload,`const {chromium}=require(${JSON.stringify(require.resolve('../codingagentlib/vscode/node_modules/playwright'))});const launch=chromium.launch.bind(chromium);chromium.launch=async options=>{const browser=await launch({...options,channel:undefined,headless:true}),create=browser.newContext.bind(browser);browser.newContext=async()=>{const context=await create();await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:${JSON.stringify(html)}}));context.once('page',page=>page.once('domcontentloaded',()=>setTimeout(()=>page.close(),10)));return context;};return browser;};`);
 const child=spawn('python3',['server/server.py','--port','0','--config',path.join(dir,'providers.json'),'--search-config',path.join(dir,'search.json'),'--skills-offline','--agent-workspace',dir],{cwd:root,env:{...process.env,NODE_OPTIONS:'--require='+preload},stdio:['ignore','pipe','pipe']});
 const exited=new Promise(resolve=>child.once('exit',resolve));let stderr='',browser;
 child.stderr.on('data',data=>stderr+=data);
 try{
  const base=await new Promise((resolve,reject)=>{let output='';const timer=setTimeout(()=>reject(Error('Suite startup timed out: '+stderr)),15000);child.stdout.on('data',data=>{output+=data;const match=output.match(/listening on (\S+)/);if(match){clearTimeout(timer);resolve('http://'+match[1]);}});child.once('exit',()=>{clearTimeout(timer);reject(Error(stderr));});});
  browser=await chromium.launch({headless:true});const page=await browser.newPage();const errors=[],consoleErrors=[],exceptions=[];page.on('pageerror',error=>errors.push({message:error.message,stack:error.stack}));page.on('console',message=>{if(message.type()==='error')consoleErrors.push({text:message.text(),location:message.location()});});const cdp=await page.context().newCDPSession(page);await cdp.send('Runtime.enable');cdp.on('Runtime.exceptionThrown',event=>exceptions.push({text:event.exceptionDetails?.text,url:event.exceptionDetails?.url,lineNumber:event.exceptionDetails?.lineNumber,columnNumber:event.exceptionDetails?.columnNumber,stack:event.exceptionDetails?.stackTrace}));
  const requests=[];page.on('request',request=>{if(new URL(request.url()).pathname==='/api/web-model')requests.push(request.postDataJSON());});
  await page.goto(base+'/webapps/codeiX/');await page.evaluate(()=>{window.addEventListener('suite-agent-result',event=>window.webResult=event.detail);SuiteCodingAgent.open();});
  await page.waitForFunction(()=>document.querySelector('#ag-runtime').textContent.includes('Workspace:'));
  await page.locator('#ag-web-model').selectOption('gemini');
  await page.locator('#ag-goal').fill('List the workspace files and report the listing.');
  await page.locator('#ag-start').click();await page.locator('#ag-start-direct').click();
  try{await page.waitForFunction(()=>window.webResult?.summary==='Inspected the workspace listing'&&!SuiteCodingAgent.running(),{},{timeout:25000});}
  catch(error){throw Error(error.message+'; status: '+await page.locator('#ag-status').innerText()+'; server: '+stderr.slice(-3000));}
  assert.equal(requests.filter(request=>request.op==='complete').length,2);
  assert.ok(requests.every(request=>request.provider==='gemini'&&request.sessionId));
  assert.equal(await page.locator('dialog[aria-label*="web model request"]').count(),0);
  if(errors.length)console.error('Browser page errors:',JSON.stringify({errors,consoleErrors,exceptions}));
  assert.deepEqual(errors,[]);
  console.log('PASS: suite provider selection, full prompt, cookie acceptance, two automatic browser turns, assistant replies and run completion through the real Python/Node bridge.');
 }finally{
  await browser?.close();child.kill('SIGTERM');const timer=setTimeout(()=>child.kill('SIGKILL'),10000);await exited;clearTimeout(timer);await fs.rm(dir,{recursive:true,force:true});
 }
})().catch(error=>{console.error(error);process.exitCode=1;});
