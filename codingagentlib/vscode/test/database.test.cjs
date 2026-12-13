'use strict';
// Exercise the exact VS Code Worker bridge against the real SuiteDB HTTP boundary.
const test=require('node:test'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process'),readline=require('node:readline');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {Worker}=require('../src/worker.cjs');
const Mode=require('../src/execution-mode.cjs');
const root=path.resolve(__dirname,'../../..');
const fixture=`
import sys, tempfile, hashlib, json
from pathlib import Path
from functools import partial
from types import SimpleNamespace
from http.server import ThreadingHTTPServer
from server.server import Handler
from codingagentlib import Database
with tempfile.TemporaryDirectory() as directory:
    server=ThreadingHTTPServer(('127.0.0.1',0),partial(Handler,directory=directory))
    server.store=SimpleNamespace(path=Path(directory)/'relay.json')
    server.database=Database(Path(directory)/'suite.sqlite3')
    if len(sys.argv)>1 and sys.argv[1]=='large':
        namespace='workspace-'+hashlib.sha256(str(Path(sys.argv[2]).resolve()).encode()).hexdigest()[:32]
        vector=[.1+i*.0001 for i in range(4096)]
        for i in range(100):
            server.database.dispatch({'op':'put','namespace':namespace,'id':str(i),'properties':{'text':'x'*262132},'vector':vector})
        result=server.database.dispatch({'op':'search','namespace':namespace,'vector':vector,'limit':100})
        assert len(json.dumps(result).encode())>33554432
    print(server.server_port,flush=True)
    server.serve_forever()
`;
test('native VS Code worker discovers SuiteDB, enforces permissions and persists vectors/edges over HTTP',{timeout:30000},async()=>{
  const binary=process.env.SUITEDB_TEST_WORKER||path.join(root,'codingagentlib/vscode/bin/codingagent-worker'+(process.platform==='win32'?'.exe':''));
  const workspace=await fs.mkdtemp(path.join(os.tmpdir(),'suitedb-worker-'));
  const server=spawn(process.env.PYTHON||'python3',['-u','-c',fixture],{cwd:root,stdio:['ignore','pipe','pipe']});
  let stderr='';server.stderr.on('data',chunk=>stderr+=chunk);
  let worker;
  try{
    const lines=readline.createInterface({input:server.stdout});
    const port=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Database fixture timeout: '+stderr)),10000);
      lines.once('line',line=>{clearTimeout(timer);resolve(Number(line));});
      server.once('error',reject);server.once('exit',code=>reject(Error('Database fixture exited '+code+': '+stderr)));
    });
    lines.close();
    const old=process.env.SUITEDB_ADDRESS;
    process.env.SUITEDB_ADDRESS='127.0.0.1:'+port;
    try{worker=new Worker(binary,workspace,[]);}finally{if(old===undefined)delete process.env.SUITEDB_ADDRESS;else process.env.SUITEDB_ADDRESS=old;}
    const health=await worker.dispatch({op:'health'});
    assert.ok(health.tools.some(t=>t.name==='database_query'));
    assert.ok(health.tools.some(t=>t.name==='database_write'));
    assert.ok(health.tools.find(t=>t.name==='database_query').parameters.properties.op.enum.includes('edges'));
    assert.equal(health.tools.find(t=>t.name==='database_query').parameters.properties.after.minItems,3);
    const planTools=Mode.context({tools:health.tools},'plan').allowedTools.map(t=>t.name);
    assert.ok(planTools.includes('database_query'));
    assert.ok(!planTools.includes('database_write'));
    const read=await worker.dispatch({op:'start',goal:'Read SuiteDB',allowEdits:false});
    const write=await worker.dispatch({op:'start',goal:'Write SuiteDB',allowEdits:true});
    let serial=0;
    const tool=(session,name,args)=>worker.dispatch({op:'tool',session:session.id,tool:name,args,callId:'db'+(++serial)});
    const denied=await tool(read,'database_write',{op:'put',id:'denied'});
    assert.equal(denied.ok,false);
    for(const id of ['a','b']){
      const result=await tool(write,'database_write',{op:'put',id,vector:id==='a'?[1,0]:[0,1],expectedRevision:0});
      assert.equal(result.ok,true,JSON.stringify(result));
    }
    assert.equal((await tool(write,'database_write',{op:'link',source:'a',target:'b',label:'uses',properties:{weight:3}})).ok,true);
    const found=await tool(read,'database_query',{op:'search',vector:[1,0]});
    assert.equal(found.result.matches[0].id,'a');
    assert.deepEqual((await tool(read,'database_query',{op:'traverse',id:'a'})).result.ids,['a','b']);
    assert.equal((await tool(read,'database_query',{op:'delete',id:'a'})).ok,false);
    assert.equal((await tool(read,'database_query',{op:'edges',source:'a'})).result.edges[0].properties.weight,3);
    assert.equal((await tool(read,'database_write',{op:'unlink',source:'a',target:'b',label:'uses'})).ok,false);
    assert.equal((await tool(write,'database_write',{op:'unlink',source:'a',target:'b',label:'uses'})).result.unlinked,true);
    assert.deepEqual((await tool(read,'database_query',{op:'edges',source:'a'})).result.edges,[]);
  }finally{
    if(worker)await worker.close();
    server.kill();
    await fs.rm(workspace,{recursive:true,force:true});
  }
});


test('native database transport accepts a valid maximum-size vector search response',{timeout:60000},async()=>{
 const binary=process.env.SUITEDB_TEST_WORKER||path.join(root,'codingagentlib/vscode/bin/codingagent-worker'+(process.platform==='win32'?'.exe':''));
 const workspace=await fs.mkdtemp(path.join(os.tmpdir(),'suitedb-large-'));let worker,errors='';
 await fs.mkdir(path.join(root,'dist'),{recursive:true});
 const fixtureTempRoot=await fs.mkdtemp(path.join(root,'dist','suitedb-large-'));
 const server=spawn(process.env.PYTHON||'python3',['-u','-c',fixture,'large',workspace],{cwd:root,env:{...process.env,TMPDIR:fixtureTempRoot},stdio:['ignore','pipe','pipe']});
 server.stderr.on('data',chunk=>errors+=chunk);
 try{
  const port=await new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Large fixture timeout: '+errors)),30000);
   server.stdout.once('data',chunk=>{clearTimeout(timer);resolve(Number(String(chunk).trim()));});
   server.once('error',error=>{clearTimeout(timer);reject(error);});server.once('exit',code=>{clearTimeout(timer);reject(Error('Large fixture exited '+code+': '+errors));});});
  const before=process.env.SUITEDB_ADDRESS;process.env.SUITEDB_ADDRESS='127.0.0.1:'+port;
  try{worker=new Worker(binary,workspace,[]);}finally{if(before===undefined)delete process.env.SUITEDB_ADDRESS;else process.env.SUITEDB_ADDRESS=before;}
  const session=await worker.dispatch({op:'start',goal:'Read maximum valid search',allowEdits:false});
  const result=await worker.dispatch({op:'tool',session:session.id,tool:'database_query',callId:'large-search',args:{op:'search',vector:Array.from({length:4096},(_,i)=>.1+i*.0001),limit:100}});
  assert.equal(result.ok,true,JSON.stringify(result.error));assert.equal(result.result.matches.length,100);
  assert.equal(result.result.matches[0].properties.text.length,262132);
  assert.equal(result.result.matches[0].vector.length,4096);
 }finally{
  await worker?.close();server.kill('SIGTERM');await new Promise(resolve=>{if(server.exitCode!==null)resolve();else server.once('exit',resolve);});
  await fs.rm(workspace,{recursive:true,force:true});
  await fs.rm(fixtureTempRoot,{recursive:true,force:true});
 }
});
