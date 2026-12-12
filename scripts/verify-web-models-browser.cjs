'use strict';
const {chromium}=require('playwright-core'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process');
(async()=>{
 const temp=await fs.mkdtemp(path.join(os.tmpdir(),'tlal-web-models-'));
 const server=spawn('python3',['server/server.py','--port','0','--config',path.join(temp,'providers.json'),'--search-config',path.join(temp,'search.json'),'--skills-offline','--agent-workspace',temp,'--agent-state-dir',path.join(temp,'state'),'--agent-no-commands'],{stdio:['ignore','pipe','pipe']});
 let browser,stderr='';server.stderr.on('data',d=>stderr+=d);
 try{
  const base=await new Promise((resolve,reject)=>{let output='';const timer=setTimeout(()=>reject(Error(stderr||'Server startup timeout')),20000);server.stdout.on('data',d=>{output+=d;const match=output.match(/listening on (\S+)/);if(match){clearTimeout(timer);resolve('http://'+match[1]);}});server.once('exit',()=>{clearTimeout(timer);reject(Error(stderr));});});
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/google-chrome',headless:true,args:['--no-sandbox']});
  const page=await browser.newPage(),errors=[];page.setDefaultTimeout(10000);page.setDefaultNavigationTimeout(15000);page.on('pageerror',e=>errors.push(e.message));let calls=0;
  await page.route('**/api/chat',route=>{calls++;return route.abort();});
  for(const app of ['codeiX','graphiX']){
   await page.goto(base+'/'+app+'/');await page.waitForFunction(()=>document.querySelector('#ag-web-model')?.options.length===11);
   assert.equal(await page.locator('#ag-web-model').inputValue(),'');
   await page.evaluate(()=>SuiteCodingAgent.open());await page.waitForFunction(()=>!document.querySelector('#ag-start').disabled);
   await page.selectOption('#ag-web-model','gemini');await page.fill('#ag-goal','Ask me which file to inspect. Do not edit anything.');await page.click('#ag-start');await page.click('#ag-start-reviewed');
   const box=page.getByRole('dialog',{name:'Gemini web model request'});await box.waitFor().catch(async error=>{console.error('Agent status:',await page.locator('#ag-status').textContent(),'Errors:',errors);throw error;});
   assert.equal(await box.locator('a').getAttribute('href'),'https://gemini.google.com');
   const prompt=await box.getByLabel('Request to copy').inputValue();assert.match(prompt,/sessionId/);assert.match(prompt,/responseSchema/);
   // The user message is the final JSON frame, following the system instructions.
   const frame=JSON.parse(prompt.slice(prompt.lastIndexOf('USER:\n')+6));assert.equal(typeof frame.sessionId,'string');assert.equal(typeof frame.step,'number');
   await box.getByLabel('Paste web model reply').fill(JSON.stringify({sessionId:frame.sessionId,step:frame.step,status:'ask',plan:'Clarify scope',action:null,question:'Which file should I inspect?'}));
   await box.getByRole('button',{name:'Use reply'}).click();await page.waitForFunction(()=>!document.querySelector('#ag-stop')||document.querySelector('#ag-stop').hidden,{},{timeout:10000}).catch(async error=>{console.error(await page.locator('#ag-status').textContent(),await page.locator('#ag-log').textContent());throw error;});
   assert.match(await page.locator('#ag-log').textContent(),/Which file should I inspect/);
   await page.fill('#ag-goal','Ask another question.');await page.click('#ag-start');await page.click('#ag-start-reviewed');await box.waitFor().catch(async error=>{console.error('Agent status:',await page.locator('#ag-status').textContent(),'Errors:',errors);throw error;});await box.getByRole('button',{name:'Cancel',exact:true}).click();await page.waitForFunction(()=>document.querySelector('#ag-stop').hidden);
   assert.equal(await page.locator('dialog[open]').count(),0);
   await page.reload();await page.waitForFunction(()=>document.querySelector('#ag-web-model')?.options.length===11);assert.equal(await page.locator('#ag-web-model').inputValue(),'gemini');
   console.log('PASS '+app+': 10 providers, default API, manual request/reply accepted, cancel, persistence, no provider HTTP');
  }
  assert.equal(calls,0);assert.deepEqual(errors,[]);
 }finally{await browser?.close();server.kill();await fs.rm(temp,{recursive:true,force:true});}
})().catch(error=>{console.error(error);process.exitCode=1;});
