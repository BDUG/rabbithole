'use strict';
const test=require('node:test'),assert=require('node:assert/strict');
const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const Config=require('../src/configmanager.cjs');
function fixture(){
 const values=new Map([['endpoint',{globalValue:'https://example.test/v1/chat/completions'}]]),keys=new Map([['providerKey:https://example.test','test-secret']]);
 const state=()=>{const map=new Map();return {keys:()=>[...map.keys()],get:(k,d)=>map.get(k)??d,update:async(k,v)=>v===undefined?map.delete(k):map.set(k,v)};};
 const context={globalState:state(),workspaceState:state(),extension:{packageJSON:{contributes:{configuration:{properties:{'codingagent.endpoint':{},'codingagent.temperature':{}}}}}},secrets:{keys:async()=>[...keys.keys()],get:async k=>keys.get(k),store:async(k,v)=>keys.set(k,v),delete:async k=>keys.delete(k)}};
 const vscode={workspace:{workspaceFolders:[{}],getConfiguration:()=>({get:k=>values.get(k)?.workspaceValue??values.get(k)?.globalValue,inspect:k=>values.get(k),update:async(k,v,target)=>{const scope={1:'globalValue',2:'workspaceValue',3:'workspaceFolderValue'}[target];values.set(k,{...values.get(k),[scope]:v});}})},ConfigurationTarget:{Global:1,Workspace:2,WorkspaceFolder:3}};
 return {context,vscode,values,keys};
}
test('portable capture and restore retains settings, task tool selections, mementos and decrypted API keys',async()=>{
 const {context,vscode,values,keys}=fixture();await context.workspaceState.update('profile',{mode:'plan'});await context.workspaceState.update('codingagent.multiplexer:v1:fixture',[{id:'mux_tool_config',toolNames:['read_file','search_files']}]);
 const payload=await Config.capture(vscode,context);assert.equal(payload.secrets['providerKey:https://example.test'],'test-secret');
 values.clear();keys.clear();await context.workspaceState.update('profile',null);
 await Config.restore(vscode,context,payload);
 assert.equal(keys.get('providerKey:https://example.test'),'test-secret');assert.equal(values.get('endpoint').globalValue,'https://example.test/v1/chat/completions');assert.deepEqual(context.workspaceState.get('profile'),{mode:'plan'});assert.deepEqual(context.workspaceState.get('codingagent.multiplexer:v1:fixture'),[{id:'mux_tool_config',toolNames:['read_file','search_files']}]);
 await assert.rejects(Config.restore(vscode,context,{...payload,settings:{'unknown':{globalValue:'unsafe'}}}),/Unknown/);
});
test('explicit legacy origin discovery captures orphaned provider keys',async()=>{
 const {context,vscode,keys}=fixture();keys.set('providerKey:https://old.test','test-old-key');
 const payload=await Config.capture(vscode,context,['providerKey:https://old.test','other-extension-key']);
 assert.equal(payload.secrets['providerKey:https://old.test'],'test-old-key');assert.ok(!Object.hasOwn(payload.secrets,'other-extension-key'));
});
test('launcher configure applies only supplied settings without touching secrets or permissions',async()=>{
 const {context,vscode,values,keys}=fixture();const original=[...keys];
 context.secrets.get=async()=>{throw Error('Configuration must not export secrets');};
 const result=await Config.configure(vscode,context,{endpoint:'http://127.0.0.1:8000/api/chat'});
 assert.equal(result.settings.endpoint,'http://127.0.0.1:8000/api/chat');assert.deepEqual([...keys],original);
 assert.equal(values.has('allowEdits'),false);
 assert.equal(Config.publicValue('secret-value','research.rag.apiKey'),'<redacted>');
});
test('folder-scoped settings survive a portable export/import',async()=>{
 const {context,vscode}=fixture(),folder={name:'project',uri:{fsPath:'/fixture/project'}},folderValues=new Map([['endpoint','http://127.0.0.1:9000/v1/chat/completions']]);
 const unscoped=vscode.workspace.getConfiguration;vscode.workspace.workspaceFolders=[folder];
 vscode.workspace.getConfiguration=(_name,resource)=>resource?{inspect:key=>({workspaceFolderValue:folderValues.get(key)}),update:async(key,value)=>value===undefined?folderValues.delete(key):folderValues.set(key,value)}:unscoped();
 const exported=await Config.capture(vscode,context);assert.equal(exported.folders[0].settings.endpoint,'http://127.0.0.1:9000/v1/chat/completions');
 folderValues.clear();await Config.restore(vscode,context,exported);assert.equal(folderValues.get('endpoint'),'http://127.0.0.1:9000/v1/chat/completions');
});
test('private URI capability exchange rejects wrong tokens and active runs',async()=>{
 const {context,vscode}=fixture(),directory=await fs.mkdtemp(path.join(os.tmpdir(),'tlal-configmanager-')),token='x'.repeat(48),request=path.join(directory,'request.json');
 try{
  await fs.writeFile(request,JSON.stringify({version:1,token,action:'export'}),{mode:0o600});
  const uri={path:'/configmanager',query:new URLSearchParams({request,token:'wrong-token'.repeat(4)}).toString()};
  await Config.handleUri(vscode,context,uri,()=>true);await assert.rejects(fs.access(path.join(directory,'response.json')));
  uri.query=new URLSearchParams({request,token}).toString();await Config.handleUri(vscode,context,uri,()=>false);
  assert.equal(JSON.parse(await fs.readFile(path.join(directory,'response.json'))).ok,false);await fs.unlink(path.join(directory,'response.json'));
  await Config.handleUri(vscode,context,uri,()=>true);
  const response=JSON.parse(await fs.readFile(path.join(directory,'response.json')));assert.equal(response.ok,true);assert.equal(response.payload.secrets['providerKey:https://example.test'],'test-secret');
  if(process.platform!=='win32')assert.equal((await fs.stat(path.join(directory,'response.json'))).mode&0o777,0o600);
 }finally{await fs.rm(directory,{recursive:true,force:true});}
});
test('private URI capability can start only through the injected recipe MCP hook',async()=>{
 const {context,vscode}=fixture(),directory=await fs.mkdtemp(path.join(os.tmpdir(),'tlal-configmanager-')),token='m'.repeat(48),request=path.join(directory,'request.json'),started=[];
 try{
  await fs.writeFile(request,JSON.stringify({version:1,token,action:'mcp-start',payload:{serverIds:['suite-code-hosting'],projectRoot:'/repo'}}),{mode:0o600});
  const uri={path:'/configmanager',query:new URLSearchParams({request,token}).toString()};
  await Config.handleUri(vscode,context,uri,()=>true,{startMcpServers:async payload=>{started.push(payload);return {status:'ready',servers:[{id:'suite-code-hosting',name:'Suite Code Hosting (read-only)',toolCount:5}]};}});
  const response=JSON.parse(await fs.readFile(path.join(directory,'response.json')));assert.equal(response.ok,true);assert.equal(response.payload.servers[0].toolCount,5);assert.deepEqual(started[0].serverIds,['suite-code-hosting']);
 }finally{await fs.rm(directory,{recursive:true,force:true});}
});
test('web provider selection roundtrips through manifest-discovered editor settings',async()=>{
 const {context,vscode,values}=fixture();
 context.extension.packageJSON=require('../package.json');
 values.set('webProvider',{globalValue:['gemini','claude']});
 const payload=await Config.capture(vscode,context);
 assert.deepEqual(payload.settings.webProvider.globalValue,['gemini','claude']);
 values.delete('webProvider');
 await Config.restore(vscode,context,payload);
 assert.deepEqual(values.get('webProvider').globalValue,['gemini','claude']);
});

test('saved result element references roundtrip through editor global state',async()=>{
 const {context,vscode}=fixture();
 const references={gemini:{version:1,origin:'https://gemini.google.com',selector:'model-response .markdown'}};
 await context.globalState.update('webResultElements',references);
 const payload=await Config.capture(vscode,context);
 await context.globalState.update('webResultElements',undefined);
 await Config.restore(vscode,context,payload);
 assert.deepEqual(context.globalState.get('webResultElements'),references);
});

test('recipe MCP references and UUID-scoped MCP connection configuration roundtrip through existing owners',async()=>{
 const {context,vscode}=fixture(),connectionId='12345678-1234-4234-8234-123456789abc',mapping={'suite-code-hosting':connectionId};
 await context.globalState.update('codingagent.configmanagerMcpServers.v1',mapping);
 const key='rabbithole.mcp.'+connectionId,config={transport:'stdio',command:'/repo/mcp-server/target/release/service-mcp-server',args:[],env:{},cwd:'/repo'};
 await context.secrets.store(key,JSON.stringify(config));
 const payload=await Config.capture(vscode,context);
 await context.globalState.update('codingagent.configmanagerMcpServers.v1',undefined);await context.secrets.delete(key);
 await Config.restore(vscode,context,payload);
 assert.deepEqual(context.globalState.get('codingagent.configmanagerMcpServers.v1'),mapping);assert.equal(await context.secrets.get(key),JSON.stringify(config));
});
test('session model-provider routes roundtrip through the existing workspace-state archive',async()=>{
 const {context,vscode}=fixture();
 const key='session-model-routes:/fixture/project',routes={pending:'relay',sessions:{'session-1':'web:gemini'}};
 await context.workspaceState.update(key,routes);
 const multiplexerKey='codingagent.multiplexer:v1:fixture-project',tasks=[{id:'mux_one',title:'Review',goal:'Inspect a change',providerId:'relay',skillNames:['security'],status:'scheduled',scheduledAt:Date.now()+60_000,executor:'cli',resumeOnRateLimit:false,cli:{executable:'/usr/bin/agent-fixture',args:['--prompt','{{goal}}']},executorReceipt:{executable:'agent-fixture',startedAt:1,finishedAt:2,exitCode:0,timedOut:false,cancelled:false,outputBytes:32,outputTruncated:false},outputTail:'[stdout] redacted local receipt\n',worktree:{branch:'rabbithole/mux_one',baseCommit:'a'.repeat(40),baseBranch:'main',status:'ready',createdAt:1,baseChangesExcluded:true}},{id:'mux_quota_resume',title:'Resume after provider reset',goal:'Continue saved work',providerId:'relay',status:'scheduled',scheduledAt:Date.now()+120_000,resumeScheduled:true,sessionId:'native-session'}];
 await context.workspaceState.update(multiplexerKey,tasks);
 const payload=await Config.capture(vscode,context);
 await context.workspaceState.update(key,undefined);
 await context.workspaceState.update(multiplexerKey,undefined);
 await Config.restore(vscode,context,payload);
 assert.deepEqual(context.workspaceState.get(key),routes);
 assert.deepEqual(context.workspaceState.get(multiplexerKey),tasks);
 assert.equal(payload.secrets['providerKey:https://gemini.google.com'],undefined);
});
