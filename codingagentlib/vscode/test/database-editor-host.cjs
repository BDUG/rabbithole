'use strict';
// Executed inside a real VS Code extension host, separately from legacy UI checks.
const assert=require('node:assert/strict');
const fs=require('node:fs/promises'),path=require('node:path'),vscode=require('vscode');
const {spawn}=require('node:child_process');
exports.run=async()=>{
  const extension=vscode.extensions.getExtension('bdug.rabbithole');
  assert.ok(extension);await extension.activate();assert.ok(extension.isActive);
  const {Worker}=require(path.join(extension.extensionPath,'src/worker.cjs'));
  const root=process.env.CODINGAGENT_HOST_TEST_ROOT;
  // Use the installed worker against an actual disposable localhost store.
  // This fixture runs only trusted repository Python; stored values are data.
  const fixture=`
import tempfile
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
    print(server.server_port,flush=True)
    server.serve_forever()
`;
  const server=spawn(process.env.PYTHON||'python3',['-u','-c',fixture],
    {cwd:path.resolve(__dirname,'../../..'),stdio:['ignore','pipe','pipe']});
  let worker,errors='';
  server.stderr.on('data',chunk=>errors+=chunk);
  try{
    const port=await new Promise((resolve,reject)=>{
      const timer=setTimeout(()=>reject(Error('Database startup timed out: '+errors)),10000);
      server.stdout.once('data',chunk=>{clearTimeout(timer);resolve(Number(String(chunk).trim()));});
      server.once('error',error=>{clearTimeout(timer);reject(error);});
      server.once('exit',code=>{clearTimeout(timer);reject(Error('Database exited '+code+': '+errors));});
    });
    assert.ok(Number.isInteger(port)&&port>0);
    const previous=process.env.SUITEDB_ADDRESS;
    process.env.SUITEDB_ADDRESS='127.0.0.1:'+port;
    try{worker=new Worker(path.join(extension.extensionPath,'bin/codingagent-worker'+(process.platform==='win32'?'.exe':'')),root,[]);}
    finally{if(previous===undefined)delete process.env.SUITEDB_ADDRESS;else process.env.SUITEDB_ADDRESS=previous;}
    const health=await worker.dispatch({op:'health'});
    for(const name of ['database_query','database_write'])assert.ok(health.tools.some(tool=>tool.name===name));
    assert.ok(health.tools.find(tool=>tool.name==='database_query').parameters.properties.op.enum.includes('edges'));
    assert.ok(health.tools.find(tool=>tool.name==='database_write').parameters.properties.op.enum.includes('unlink'));
    const read=await worker.dispatch({op:'start',goal:'Verify SuiteDB permission in real editor',allowEdits:false});
    const denied=await worker.dispatch({op:'tool',session:read.id,tool:'database_write',callId:'database-denied',args:{op:'put',id:'a'}});
    assert.equal(denied.ok,false);
    const invalid=await worker.dispatch({op:'tool',session:read.id,tool:'database_query',callId:'database-invalid',args:{op:'delete',id:'a'}});
    assert.equal(invalid.ok,false);
    const write=await worker.dispatch({op:'start',goal:'Verify local vector/graph storage in real editor',allowEdits:true});
    let serial=0;
    const tool=(session,name,args)=>worker.dispatch({op:'tool',session:session.id,tool:name,callId:'roundtrip-'+(++serial),args});
    for(const [id,vector] of [['a',[1,0]],['b',[0,1]]]){
      const result=await tool(write,'database_write',{op:'put',id,vector,expectedRevision:0,properties:{text:id}});
      assert.equal(result.ok,true,JSON.stringify(result));
    }
    assert.equal((await tool(write,'database_write',{op:'link',source:'a',target:'b',label:'uses',properties:{weight:2}})).ok,true);
    assert.equal((await tool(read,'database_query',{op:'search',vector:[1,0]})).result.matches[0].id,'a');
    assert.deepEqual((await tool(read,'database_query',{op:'traverse',id:'a'})).result.ids,['a','b']);
    assert.equal((await tool(read,'database_query',{op:'edges',source:'a'})).result.edges[0].properties.weight,2);
    assert.equal((await tool(write,'database_write',{op:'unlink',source:'a',target:'b',label:'uses'})).result.unlinked,true);
    assert.deepEqual((await tool(read,'database_query',{op:'edges',source:'a'})).result.edges,[]);
    await fs.writeFile(process.env.CODINGAGENT_HOST_TEST_RESULT,JSON.stringify({passed:true,vscode:vscode.version,platform:process.platform,arch:process.arch,checks:['extension-activation','native-database-discovery','database-edit-permission','query-mutation-denial','http-vector-ranking','http-graph-traversal','http-edge-properties','http-edge-removal']}));
  }finally{
    await worker?.close();
    server.kill('SIGTERM');
    await new Promise(resolve=>{if(server.exitCode!==null)resolve();else server.once('exit',resolve);});
    await vscode.commands.executeCommand('codingagent.stop');
  }
};
