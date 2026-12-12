'use strict';
// Browser contract test with a synthetic hosting API; never launches inference.
const {chromium}=require('playwright-core');
const assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
(async()=>{
 const server=spawn('python3',['-m','http.server','18764','--bind','127.0.0.1'],{stdio:'ignore'});
 let browser;
 try {
  browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH || '/usr/bin/google-chrome',args:['--no-sandbox'],headless:true});
  const page=await browser.newPage(),errors=[],calls=[];page.on('pageerror',e=>errors.push(e.message));
  let relayConfig={format:'architex-relay-providers',version:1,activeProfileId:'remote',allowedOrigins:[],profiles:[{id:'remote',provider:'openai',name:'Remote',protocol:'openai',endpoint:'http://127.0.0.1:8000/v1/chat/completions',model:'test',apiKey:'',enabled:true,inputModalities:['text'],upstreamProvider:'openai',maxTokens:128,tokenLimitEnabled:true,temperature:0.2}]};
  let state={format:'suite-model-hosting',version:1,models:[],routes:{default:{kind:'remote',id:'remote'},inputs:{}},enabled:true,states:[],inputTypes:['text','image','audio','video','file'],remoteProfiles:relayConfig.profiles};
  await page.route('**/api/**',async route=>{
   if(route.request().url().endsWith('/api/admin/config')){const body=route.request().postDataJSON();if(body)relayConfig=body;return route.fulfill({json:relayConfig});}
   if(!route.request().url().endsWith('/api/model-hosting'))return route.fulfill({json:{}});
   assert.equal(route.request().headers()['x-architex-admin'],'1');
   const body=route.request().postDataJSON();if(body){calls.push(body);if(body.action==='save')state={...state,...body.config};else state.states=[{id:body.id,status:body.action==='start'?'starting':'stopped',logs:['<script>unsafe</script>']}];}
   return route.fulfill({json:state});
  });
  await page.goto('http://127.0.0.1:18764/relay');
  await page.locator('#newProvider').selectOption('local');await page.locator('#addProfile').click();
  const ui=page.locator('#model-hosting');await ui.getByText('Lighter hosting enabled.',{exact:true}).waitFor();
  assert.equal(await ui.evaluate(node=>node.parentElement.id),'profileLocalSettings');
  assert.equal(await ui.isVisible(),true);assert.equal(await page.locator('main>#model-hosting').count(),0);
  await ui.getByRole('button',{name:'Add model',exact:true}).click();
  for(const [key,value] of Object.entries({id:'cpu',name:'CPU model',repository:'org/model',revision:'a'.repeat(40)}))await ui.locator(`[name="${key}"]`).fill(value);
  await ui.locator('[name="revision"]').blur();
  await ui.locator('[name="default"]').selectOption(JSON.stringify({kind:'local',id:'cpu'}));
  await ui.getByRole('button',{name:'Save model and routes'}).click();
  await ui.getByText('CPU model: stopped',{exact:true}).waitFor();assert.equal(calls.length,1);assert.equal(calls[0].action,'save');
  await ui.getByRole('button',{name:'Start',exact:true}).click();await ui.getByText('CPU model: starting',{exact:true}).waitFor();
  assert.equal(await ui.getByRole('button',{name:'Start',exact:true}).isDisabled(),true);
  await ui.getByRole('button',{name:'Stop',exact:true}).click();await ui.getByText('CPU model: stopped',{exact:true}).waitFor();
  await ui.locator('[name="name"]').fill('Unsaved edit');await ui.getByRole('button',{name:'Refresh status'}).click();await ui.getByText('Model hosting updated.',{exact:true}).waitFor();assert.equal(await ui.locator('[name="name"]').inputValue(),'Unsaved edit');
  await page.route('**/api/model-hosting',route=>route.fulfill({status:503,json:{error:'Hosting unavailable'}}));
  await ui.getByRole('button',{name:'Refresh status'}).click();await ui.getByText('Hosting unavailable',{exact:true}).waitFor();
  assert.equal(await ui.locator('[data-processes] script').count(),0);
  // Local routes must not be diagnosed as a missing remote API key in app chat.
  await page.route('**/api/health',route=>route.fulfill({json:{service:'tlal-relay',protocolVersion:2,providerDiagnosticsVersion:1,providerConfigured:false,inputModelRouting:true}}));
  await page.goto('http://127.0.0.1:18764/webapps/graphiX/',{waitUntil:'domcontentloaded'});
  await page.locator('#sai-launch').click();await page.locator('#sai-settings').click();await page.locator('#sai-test').click();
  await page.waitForFunction(()=>document.querySelector('#sai-relay-status').textContent.includes('saved input model routes'));
  assert.ok(!(await page.locator('#sai-relay-status').textContent()).includes('no provider API key'));
  assert.deepEqual(errors,[]);
  console.log('PASS hosting UI: Local provider embeds Lighter settings, save without launch, routes, start/stop, escaped logs, draft preservation, API errors, route-aware app health');
 } finally {await browser?.close();server.kill();}
})().catch(error=>{console.error(error);process.exitCode=1;});
