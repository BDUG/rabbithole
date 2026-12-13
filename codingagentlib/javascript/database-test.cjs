'use strict';
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs');
const {DatabaseClient}=require('./database.js');
(async()=>{
  const calls=[];
  const db=new DatabaseClient({namespace:'project',transport:async c=>{calls.push(c);return {ok:true};}});
  await db.command('get',{namespace:'other',op:'delete',id:'a'});
  assert.deepEqual(calls[0],{namespace:'project',op:'get',id:'a'});
  await db.put('a',{text:'hello'},{expectedRevision:0,vector:[1,0]});
  assert.equal(calls[1].expectedRevision,0);
  await db.link('a','b','uses');await db.search([1,0]);await db.traverse('a');
  await db.edges({source:'a',after:['a','b','uses']});assert.equal(calls.at(-1).op,'edges');
  await db.unlink('a','b','uses');assert.equal(calls.at(-1).op,'unlink');
  assert.throws(()=>new DatabaseClient({namespace:''}));
  let request;
  const http=new DatabaseClient({namespace:'http',fetch:async (url,opts)=>{request={url,...opts};return {ok:true,json:async()=>({document:null})};}});
  await http.get('a');assert.equal(request.headers['X-Architex-Request'],'1');assert.equal(JSON.parse(request.body).namespace,'http');
  const denied=new DatabaseClient({namespace:'http',fetch:async()=>({ok:false,status:409,json:async()=>({error:'conflict'})})});
  await assert.rejects(denied.get('a'),e=>e.status===409);
  const browser={};vm.runInNewContext(fs.readFileSync(require.resolve('./database.js'),'utf8'),browser);
  assert.equal(typeof browser.SuiteDatabase.DatabaseClient,'function');
  assert.equal(require('./index.js').DatabaseClient,DatabaseClient);
  const path=require('node:path'),root=path.resolve(__dirname,'../..'),registry={window:{}};
  vm.runInNewContext(fs.readFileSync(path.join(root,'shared-suite/apps.js'),'utf8'),registry);
  for(const app of registry.window.SuiteApps){
    assert.ok(fs.readFileSync(path.join(root,'webapps',app.id,'index.html'),'utf8').includes('../codingagentlib/javascript/database.js'),app.id+' must load the database client');
  }
  assert.match(
    fs.readFileSync(path.join(root, 'shared-agent/ui.js'), 'utf8'),
    /const PLAN_ONLY_TOOLS = new Set\(\[\s*'database_query'/,
  );
  console.log('SuiteDB app entry wiring: '+registry.window.SuiteApps.length+' registered apps');
  console.log('SuiteDB JavaScript: transport, HTTP errors, browser and export checks passed');
})().catch(e=>{console.error(e);process.exitCode=1;});
