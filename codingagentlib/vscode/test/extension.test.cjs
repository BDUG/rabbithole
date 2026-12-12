const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path'),os=require('node:os'),vm=require('node:vm'),{createRequire}=require('node:module'),{execFileSync}=require('node:child_process'),http=require('node:http');
const root=path.resolve(__dirname,'..');
test.skip('VS Code command/panel host approves writes, runs native worker, exports ZIP, and reads settings',async t=>{
const workspace=await fs.mkdtemp(path.join(os.tmpdir(),'vscode-host-')),frames=[],muxFrames=[],commands=new Map(),viewProviders=new Map(),viewReceivers=new Map(),calls=[],secrets=new Map(),teamPlanRequests=[],provider={endpoint:'https://provider.example.test/chat',model:'fake',transport:'openai',apiKey:'settings-api-key',executionMode:'build',allowEdits:true,allowCommands:false,allowedCommands:[process.execPath,'nonexistent-command-xyz'],maxSteps:4,requestTimeoutSeconds:10};let receive,approval=true,modelRequests=0,lastModelRequest=null,contentProvider,terminalChoice,largeProposal=false;const hostView=id=>({webview:{cspSource:'https://extension.test',asWebviewUri:u=>u.fsPath,postMessage:m=>{(id==='mux'?muxFrames:frames).push(m);return Promise.resolve(true);},onDidReceiveMessage:fn=>{viewReceivers.set(id,fn);if(id==='chat')receive=fn;return {dispose(){viewReceivers.delete(id);}};}},onDidDispose(){}});const terminalDialogs=[],runDialogs=[];
const uri=file=>({scheme:'file',fsPath:file,toString:()=>file});const window={createOutputChannel:()=>({appendLine(){},dispose(){}}),createStatusBarItem:()=>({show(){},dispose(){}}),showWarningMessage:async(title,options,...buttons)=>{if(title.startsWith('Prepare an isolated Git worktree'))return 'Prepare worktree';if(title.startsWith('The base workspace has uncommitted changes. Create this task worktree'))return 'Prepare from HEAD';if(title==='Review terminal action before execution'){terminalDialogs.push({options,buttons});return terminalChoice;}if(title.startsWith('Start coding agent in ')&&runDialogs.length>=1&&title.includes('/.rabbithole-worktrees/')){runDialogs.push({detail:options.detail,buttons});return 'Start run';}if(title.startsWith('Reset '))return 'Reset';if(title.startsWith('Roll back '))return 'Rollback';if(title.includes('not in allowedCommands'))return 'Add and retry';if(title.startsWith('Start coding agent in ')){runDialogs.push({title,detail:options.detail,buttons});return approval?'Start run':undefined;}return undefined;},showInputBox:async options=>options.value||'ok',showErrorMessage:text=>calls.push({error:text}),showInformationMessage:async()=>{},showOpenDialog:async()=>[uri(path.join(workspace,'reference.txt'))],showSaveDialog:async options=>uri(path.join(workspace,options?.filters?.Markdown?'tasks.md':'result.zip')),showQuickPick:async(items,options)=>options?.canPickMany?[items[0]]:items[0],registerWebviewViewProvider:(id,provider)=>{viewProviders.set(id,provider);return {dispose(){}};},createWebviewPanel:()=>({webview:{cspSource:'https://extension.test',asWebviewUri:u=>u.fsPath,postMessage:m=>frames.push(m),onDidReceiveMessage:fn=>{receive=fn;return {dispose(){}};}},onDidDispose(){},reveal(){}})};
window.showTextDocument=async document=>calls.push({preview:document});
const vscode={EventEmitter:class{constructor(){const listeners=new Set();this.event=fn=>{listeners.add(fn);return {dispose:()=>listeners.delete(fn)};};this.fire=value=>{for(const fn of listeners)fn(value);};}dispose(){}},window,workspace:{isTrusted:true,workspaceFolders:[{name:'Test',uri:uri(workspace)}],textDocuments:[],openTextDocument:async uri=>({uri,getText:()=>contentProvider.provideTextDocumentContent(uri)}),saveAll:async()=>true,getConfiguration:()=>({get:(key,fallback)=>provider[key]??fallback,update:async(k,v)=>provider[k]=v}),registerFileSystemProvider:()=>({dispose(){}}),registerTextDocumentContentProvider:(_scheme,content)=>{contentProvider=content;return {dispose(){}};}},commands:{registerCommand:(name,fn)=>{commands.set(name,fn);return {dispose(){}};},executeCommand:async(...args)=>calls.push(args)},Uri:{file:uri,parse:value=>({scheme:'codingagent-snapshot',toString:()=>value}),joinPath:(base,...parts)=>uri(path.join(base.fsPath,...parts))},ViewColumn:{Beside:2},StatusBarAlignment:{Right:1},ConfigurationTarget:{Global:1}};
const storage=new Map();const context={workspaceState:{get:(key,fallback)=>storage.get(key)??fallback,update:async(key,value)=>storage.set(key,value)},subscriptions:[],extensionUri:uri(root),asAbsolutePath:p=>path.join(root,p),secrets:{get:async k=>secrets.get(k),store:async(k,v)=>secrets.set(k,v),delete:async k=>secrets.delete(k)}};
let webOptions;
const workers=[],local=createRequire(path.join(root,'src/extension.cjs')),NativeWorker=local('./worker.cjs').Worker;class TrackedWebBrowser extends local('./web-browser.cjs').WebBrowser{constructor(options){super(options);webOptions=options;}}class TrackedWorker extends NativeWorker{constructor(binary,workspaceRoot,...args){super(binary,workspaceRoot,...args);this.testWorkspaceRoot=workspaceRoot;workers.push(this);}}const source=await fs.readFile(path.join(root,'src/extension.cjs'),'utf8'),module={exports:{}};vm.runInNewContext(source,{require:name=>name==='vscode'?vscode:name==='./worker.cjs'?{Worker:TrackedWorker}:name==='./web-browser.cjs'?{WebBrowser:TrackedWebBrowser}:local(name),module,exports:module.exports,process,AbortSignal,URL,console},{filename:'extension.cjs'});
await fs.writeFile(path.join(workspace,'reference.txt'),'explicit reference marker');
vscode.languages={getDiagnostics:()=>[[uri(path.join(workspace,'reference.txt')),[{message:'Current editor diagnostic',severity:1,range:{start:{line:0,character:1},end:{line:0,character:2}}}]]]};
const relayServer=http.createServer(async(req,res)=>{const chunks=[];for await(const chunk of req)chunks.push(chunk);res.setHeader('content-type','application/json');if(req.url==='/api/health'){res.end(JSON.stringify({modelProfiles:[{id:'revision-1',profileId:'team-planner',name:'Planner'}],activeProfileId:'team-planner'}));return;}if(req.url==='/api/chat'){const body=JSON.parse(Buffer.concat(chunks).toString('utf8')),system=body.messages[0].content;teamPlanRequests.push({profileId:body.profileId,system});const result=system.startsWith('Audit this proposed')?{coverage:'The goal is covered.',gaps:[],risks:[],questionsForHuman:[],improvements:[]}:{title:'Test team plan',tasks:[{title:'Inspect',goal:'Inspect safely',rationale:'Establish the current state.',agentId:'',reviewRequired:false,dependsOnIndexes:[]},{title:'Verify',goal:'Verify the result',rationale:'Confirm the outcome.',agentId:'',reviewRequired:true,dependsOnIndexes:[0]}]};res.end(JSON.stringify({text:JSON.stringify(result)}));return;}res.statusCode=404;res.end('{}');});await new Promise(resolve=>relayServer.listen(0,'127.0.0.1',resolve));
const previous=global.fetch;global.fetch=async(url,options)=>{const requestUrl=String(url);if(requestUrl.startsWith('http://127.0.0.1:8000/')){return new Response(JSON.stringify({app:'codeiX',skills:[]}));}modelRequests++;const body=JSON.parse(options.body),system=body.messages[0].content;if(system.startsWith('Turn the human\'s goal')||system.startsWith('Audit this proposed'))teamPlanRequests.push({url:requestUrl,headers:options.headers,model:body.model});assert.equal(options.headers.Authorization,'Bearer settings-api-key');if(system.startsWith('Turn the human\'s goal')||system.startsWith('Audit this proposed')){const result=system.startsWith('Audit this proposed')?{coverage:'The goal is covered.',gaps:[],risks:[],questionsForHuman:[],improvements:[]}:{title:'Test team plan',tasks:[{title:'Inspect',goal:'Inspect safely',rationale:'Establish the current state.',agentId:'',reviewRequired:false,dependsOnIndexes:[]},{title:'Verify',goal:'Verify the result',rationale:'Confirm the outcome.',agentId:'',reviewRequired:true,dependsOnIndexes:[0]}]};return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify(result)},finish_reason:'stop'}]}));}const request=JSON.parse(body.messages[1].content);lastModelRequest=request;if(request.goal.startsWith('Inspect paged mention')){const refs=request.events.filter(e=>e.kind==='user'&&e.value?.status==='reference_files').flatMap(e=>e.value.attachments||[]),paged=refs.filter(a=>a.path==='large.txt');if(request.goal.includes('#page=2')){assert.equal(paged.length,1);assert.equal(paged[0].page,1);assert.equal(paged[0].content,'B'.repeat(12000));assert.equal(paged[0].totalPages,3);}else{assert.equal(paged.length,0);assert.match(request.goal,/Could not attach/);}return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({sessionId:request.sessionId,step:request.step,status:'done',plan:'Inspected reference',summary:'Reference checked without edits',action:null})},finish_reason:'stop'}]}));}if(request.goal==='Run unallowlisted sh'){const observed=request.events.some(e=>e.kind==='observation');return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({sessionId:request.sessionId,step:request.step,status:observed?'done':'act',plan:'Run sh',summary:'Sh ran',action:observed?null:{tool:'run_command',args:{command:'sh',args:['-c','echo allowlist-ok']}}})},finish_reason:'stop'}]}));}
if(request.goal==='Review current workspace with read access'){const observed=request.events.some(e=>e.kind==='observation');return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({sessionId:request.sessionId,step:request.step,status:observed?'done':'act',plan:'Read the requested workspace file',summary:observed?'Workspace file inspected':'Inspecting the workspace file',action:observed?null:{tool:'read_file',args:{path:'reference.txt'}}})},finish_reason:'stop'}]}));}if(request.goal==='Generate retained output'){const observed=request.events.some(e=>e.kind==='observation');return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({sessionId:request.sessionId,step:request.step,status:observed?'done':'act',plan:'Generate one output',summary:'Output retained',action:observed?null:{tool:'run_command',args:{command:process.execPath,args:['-e',"process.stdout.write('host output marker')"+(largeProposal?';/*'+'x'.repeat(6500)+'*/':'')]}}})},finish_reason:'stop'}],usage:{prompt_tokens:1,completion_tokens:1}}));}if(request.goal!=='Write hello'){assert.equal(request.ideContext.diagnostics[0].path,'reference.txt');assert.equal(request.ideContext.diagnostics[0].message,'Current editor diagnostic');}const observed=request.events.some(e=>e.kind==='observation');return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({sessionId:request.sessionId,step:request.step,status:observed?'done':'act',plan:'Write requested file',tasks:[{id:'write',title:'Write greeting',status:observed?'done':'in_progress'}],summary:'Written',action:observed?null:{tool:'write_file',args:{path:'hello.txt',content:'VS Code native run',expectedHash:'missing'}}})},finish_reason:'stop'}],usage:{prompt_tokens:10,completion_tokens:5,total_tokens:15}}));};
t.after(async()=>{global.fetch=previous;await module.exports.deactivate();await new Promise(resolve=>relayServer.close(resolve));await fs.rm(workspace,{recursive:true,force:true});});
module.exports.activate(context);await viewProviders.get('codingagent.chatView').resolveWebviewView(hostView('chat'));await commands.get('codingagent.open')();receive({command:'ready'});
assert.ok(commands.size >= 14);
assert.ok(commands.has('codingagent.revealChat'));
await commands.get('codingagent.revealChat')();
assert.ok(calls.some(call=>Array.isArray(call)&&call[0]==='codingagent.chatView.focus'),'Reveal Chat View should focus the registered chat view');
assert.ok(viewProviders.has('codingagent.multiplexerView'));
assert.ok(commands.has('codingagent.openMultiplexer'));
await viewProviders.get('codingagent.multiplexerView').resolveWebviewView(hostView('mux'));
viewReceivers.get('mux')({command:'ready'});
await waitFor(()=>muxFrames.some(frame=>frame.kind==='multiplexerState'&&frame.hasWorkspace));
assert.ok(muxFrames.some(frame=>frame.kind==='multiplexerState'&&frame.workspace==='Test'));
assert.equal(modelRequests,0,'opening the multiplexer view must not call a model');
await commands.get('codingagent.openMultiplexer')();
assert.ok(calls.some(call=>Array.isArray(call)&&call[0]==='codingagent.multiplexerView.focus'));
assert.ok(commands.has('codingagent.inspectOutput'));
assert.ok(commands.has('codingagent.attachFile'));
assert.ok(commands.has('codingagent.attachSelection'));
assert.equal(typeof webOptions.selectResponse,'function');
const expectedWebResponse={sessionId:'result-picking-session',step:4,responseSchema:{type:'object',required:['sessionId','step','status','plan','action'],properties:{sessionId:{const:'result-picking-session'},step:{const:4},status:{enum:['act','ask','done']},plan:{type:'string'},action:{type:['object','null']},summary:{type:'string'}}}},validWebResponse=JSON.stringify({sessionId:'result-picking-session',step:4,status:'done',plan:'Summarize observed results',action:null,summary:'Finished'});
assert.equal(webOptions.acceptAutomaticResponse(validWebResponse,expectedWebResponse).valid,true);
assert.equal(webOptions.acceptAutomaticResponse(JSON.stringify({...expectedWebResponse,sessionId:'stale-session',status:'done',plan:'Summarize',action:null,summary:'Finished'}),expectedWebResponse).valid,false);
assert.equal(webOptions.acceptAutomaticResponse('Response header\n'+validWebResponse,expectedWebResponse).valid,false);
assert.ok(commands.has('codingagent.takeWebResponse'));
await commands.get('codingagent.takeWebResponse')();
assert.ok(frames.some(frame=>frame.text==='Enable Review response in the panel before opening web response selection.'));
assert.ok(!commands.has('codingagent.models'));
const manifest=require('../package.json');
assert.ok(!manifest.contributes.views.codingagentModels);
assert.ok(!manifest.contributes.viewsContainers.activitybar.some(v=>v.id==='codingagentModels'));
assert.ok(!manifest.contributes.configuration.properties['codingagent.modelHosting.serverUrl']);
assert.ok(commands.has('codingagent.compressContext'));
assert.ok(commands.has('codingagent.reviewChanges'));
await commands.get('codingagent.settings')();
const previousPicker=window.showQuickPick;
window.showQuickPick=async(items,options)=>options?.title==='RabbitHole · Enabled web providers'?items.slice(0,2):previousPicker(items,options);
await commands.get('codingagent.provider')();
assert.deepEqual(Array.from(provider.webProvider),['chatgpt','gemini']);
assert.equal(provider.transport,'openai');
provider.webProvider=[];
window.showQuickPick=previousPicker;
const priorResetCount=frames.filter(f=>f.kind==='reset'&&f.newSession).length;receive({command:'newSession'});await waitFor(()=>frames.filter(f=>f.kind==='reset'&&f.newSession).length>priorResetCount);
receive({command:'setSessionModelProvider',providerId:'web:gemini'});
await waitFor(()=>frames.filter(f=>f.kind==='state').at(-1).selectedModelProviderId==='web:gemini');
assert.equal(storage.get('session-model-routes:'+workspace).pending,'web:gemini');
const preDeniedModelRequests=modelRequests,webDialogCount=runDialogs.length;approval=false;receive({command:'run',goal:'Review web provider approval'});
await waitFor(()=>runDialogs.length===webDialogCount+1&&!frames.filter(f=>f.kind==='state').at(-1)?.preparing);
assert.equal(modelRequests,preDeniedModelRequests);assert.match(runDialogs.at(-1).detail,/Model: .*Gemini.*browser session · no API endpoint/);
assert.ok(!runDialogs.at(-1).detail.includes('installed-fixture'));
approval=true;
receive({command:'setSessionModelProvider',providerId:'default'});
await waitFor(()=>frames.filter(f=>f.kind==='state').at(-1).selectedModelProviderId==='default');

assert.ok(calls.some(c=>Array.isArray(c)&&c[0]==='workbench.action.openSettings'&&c[1]==='codingagent'));

// Team planning uses the relay's active profile across all three planning rounds,
// independently of the Coding Agent's session-pinned web provider.
const webPlanRequests=[],originalWebComplete=TrackedWebBrowser.prototype.complete;
TrackedWebBrowser.prototype.complete=async function(model,prompt){webPlanRequests.push({model,prompt});throw Error('Team planning must use the relay profile');};
receive({command:'setSessionModelProvider',providerId:'web:gemini'});
await waitFor(()=>frames.filter(f=>f.kind==='state').at(-1)?.selectedModelProviderId==='web:gemini');
const priorTeamPlanRequests=teamPlanRequests.length;provider.skillsCatalogUrl='http://127.0.0.1:'+relayServer.address().port;
viewReceivers.get('mux')({command:'createTeamPlan',goal:'Plan a small release'});
await waitFor(()=>muxFrames.some(frame=>frame.kind==='teamPlanReady'||frame.kind==='error'));
assert.ok(muxFrames.some(frame=>frame.kind==='teamPlanReady'),JSON.stringify(muxFrames.filter(frame=>frame.kind==='error').slice(-2)));
assert.equal(teamPlanRequests.length-priorTeamPlanRequests,3);
assert.ok(teamPlanRequests.slice(-3).every(request=>request.profileId==='team-planner'));
assert.equal(webPlanRequests.length,0);
provider.skillsCatalogUrl='http://127.0.0.1:8000';
TrackedWebBrowser.prototype.complete=originalWebComplete;
receive({command:'setSessionModelProvider',providerId:'default'});
await waitFor(()=>frames.filter(f=>f.kind==='state').at(-1)?.selectedModelProviderId==='default');

// Attach a file via the chat attachFile message, run, and verify attachments clear per run.
receive({command:'attachFile'});
const attachUntil=Date.now()+3000;while(!frames.filter(f=>f.kind==='state').at(-1)?.attachments?.length){if(Date.now()>attachUntil)throw Error('Attach timed out');await new Promise(r=>setTimeout(r,10));}
assert.equal(frames.filter(f=>f.kind==='state').at(-1).attachments[0].name,'reference.txt');

// Declining the run-level approval sends no provider request or workspace mutation.
const deniedDialogCount=runDialogs.length,deniedBeforeRequests=modelRequests;approval=false;receive({command:'run',goal:'Denied before inference'});
await waitFor(()=>runDialogs.length===deniedDialogCount+1&&!frames.filter(f=>f.kind==='state').at(-1)?.preparing);
assert.equal(modelRequests,deniedBeforeRequests);await assert.rejects(fs.access(path.join(workspace,'hello.txt')));
assert.deepEqual(runDialogs.at(-1).buttons,['Start run']);assert.match(runDialogs.at(-1).detail,/Goal: Denied before inference/);
// An affirmative approval explicitly authorizes this run's configured permissions and scope.
approval=true;
receive({command:'run',goal:'Write hello'});
const until=Date.now()+10000;while(!frames.some(f=>f.kind==='status'&&f.text==='complete')||frames.filter(f=>f.kind==='state').at(-1)?.preparing){if(Date.now()>until)throw Error('Run timed out: '+JSON.stringify(frames));await new Promise(r=>setTimeout(r,20));}
assert.equal(runDialogs.length,3);assert.match(runDialogs.at(-1).detail,/File edits: enabled/);assert.match(runDialogs.at(-1).detail,/Model: .*fake/);
assert.equal(frames.filter(f=>f.kind==='state').at(-1).attachments.length,0);
assert.equal(await fs.readFile(path.join(workspace,'hello.txt'),'utf8'),'VS Code native run');
const AgentLibrary=local('./agent-library.cjs');await AgentLibrary.saveWorkspaceSkill(workspace,{id:'mux-skill',description:'Multiplexer test skill',body:'Multiplexer skill instructions: inspect current files and report evidence.'});
const priorEditCount=muxFrames.filter(frame=>frame.kind==='editTask').length;viewReceivers.get('mux')({command:'newTask'});await waitFor(()=>muxFrames.filter(frame=>frame.kind==='editTask').length>priorEditCount);
const muxDraft=muxFrames.filter(frame=>frame.kind==='editTask').at(-1).task;viewReceivers.get('mux')({command:'saveAndRunTask',task:{id:muxDraft.id,title:'Multiplexer review',goal:'Review current workspace',agentId:'reviewer',providerId:'openai',skillNames:['mux-skill'],edits:true,commands:false,multiAgent:true,multiAgentRoles:['reviewer'],maxRunSeconds:15}});
await waitFor(()=>muxFrames.some(frame=>frame.kind==='multiplexerState'&&frame.tasks?.some(task=>task.id===muxDraft.id&&task.status==='completed')));
const muxTaskRecord=muxFrames.filter(frame=>frame.kind==='multiplexerState').at(-1).tasks.find(task=>task.id===muxDraft.id);assert.ok(muxTaskRecord.sessionId);assert.equal(muxTaskRecord.providerId,'openai');assert.equal(storage.get('session-model-routes:'+workspace).pending,'default');assert.equal(storage.get('session-model-routes:'+workspace).sessions[muxTaskRecord.sessionId],'openai',JSON.stringify([...storage.entries()].filter(([key])=>key.startsWith('session-model-routes:'))));
assert.match(runDialogs.at(-1).detail,/Agent persona: reviewer/);assert.match(runDialogs.at(-1).detail,/Skills: mux-skill/);assert.match(runDialogs.at(-1).detail,/Run time limit: 15 seconds/);
assert.ok(JSON.stringify(lastModelRequest.instructions).includes('Multiplexer skill instructions'));
assert.ok(lastModelRequest.tools.some(tool=>tool.name==='spawn_agents'));assert.equal(lastModelRequest.groupResources.maxConcurrency,3);assert.deepEqual(lastModelRequest.tools.find(tool=>tool.name==='spawn_agents').parameters.properties.tasks.items.properties.role.enum,['reviewer']);
const workerCountBeforeToolPreflight=workers.length,toolDraftCount=muxFrames.filter(frame=>frame.kind==='editTask').length;viewReceivers.get('mux')({command:'newTask'});await waitFor(()=>muxFrames.filter(frame=>frame.kind==='editTask').length>toolDraftCount);const toolDraft=muxFrames.filter(frame=>frame.kind==='editTask').at(-1).task;viewReceivers.get('mux')({command:'saveAndRunTask',task:{id:toolDraft.id,title:'Multiplexer tool preflight',goal:'Review current workspace with read access',providerId:'default',toolNames:['read_file']}});await waitFor(()=>muxFrames.some(frame=>frame.kind==='multiplexerState'&&frame.tasks?.some(task=>task.id===toolDraft.id&&task.status==='completed')),15000);assert.equal(workers.length,workerCountBeforeToolPreflight,'native tool discovery must reuse the open workspace worker instead of opening a competing session-store lock');assert.ok(lastModelRequest.tools.some(tool=>tool.name==='read_file'));
await commands.get('codingagent.package')();
assert.deepEqual([...(await fs.readFile(path.join(workspace,'result.zip'))).subarray(0,2)],[80,75]);
assert.ok(!JSON.stringify(frames).includes('Authorization'));
assert.ok(!frames.some(f=>f.kind==='error'));

// Workspace-scoped draft persistence.
const workspaceKey=frames.filter(f=>f.kind==='state').at(-1).workspaceKey;
receive({command:'saveDraft',workspaceKey,text:'Unsent follow-up'});
const savedUntil=Date.now()+2000;while(storage.get('native-drafts')?.[workspaceKey]!=='Unsent follow-up'){if(Date.now()>savedUntil)throw Error('Draft did not persist');await new Promise(r=>setTimeout(r,10));}
receive({command:'ready'});await new Promise(r=>setTimeout(r,10));
assert.equal(frames.filter(f=>f.kind==='state').at(-1).savedDrafts[workspaceKey],'Unsent follow-up');
receive({command:'setWebResponseReview',enabled:true});await new Promise(r=>setTimeout(r,10));
assert.equal(frames.filter(f=>f.kind==='state').at(-1).webResponseReview,true);
receive({command:'setWebResponseReview',enabled:false});await new Promise(r=>setTimeout(r,10));
assert.equal(frames.filter(f=>f.kind==='state').at(-1).webResponseReview,false);

// Per-action terminal review and preview.
provider.commandReview='per-action';provider.maxRunSeconds=30;
receive({command:'run',goal:'Generate retained output',commands:true});
async function waitFor(predicate,timeoutMs=5000){const until=Date.now()+timeoutMs;while(!predicate()){if(Date.now()>until)throw Error('Terminal review timed out: '+JSON.stringify(frames.slice(-8)));await new Promise(r=>setTimeout(r,10));}}
await waitFor(()=>frames.some(f=>f.kind==='commandReview'&&f.approved===false)&&!frames.filter(f=>f.kind==='state').at(-1).preparing);
assert.equal(terminalDialogs.length,1);assert.match(runDialogs.at(-1).detail,/Terminal review: per-action/);
terminalChoice='Run action';const beforeResume=frames.filter(f=>f.kind==='status'&&f.text==='complete').length;
receive({command:'run',resume:true,goal:''});
await waitFor(()=>frames.filter(f=>f.kind==='status'&&f.text==='complete').length>beforeResume&&!frames.filter(f=>f.kind==='state').at(-1).preparing);
assert.ok(frames.some(f=>f.kind==='commandReview'&&f.approved===true));

largeProposal=true;terminalChoice='Preview & pause';const beforePreview=terminalDialogs.length;
receive({command:'run',goal:'Generate retained output',commands:true});
await waitFor(()=>terminalDialogs.length>beforePreview&&frames.filter(f=>f.kind==='commandReview').at(-1)?.reason==='preview_requested'&&!frames.filter(f=>f.kind==='state').at(-1).preparing);
assert.deepEqual(terminalDialogs.at(-1).buttons,['Preview & pause']);const preview=calls.find(c=>c.preview)?.preview;assert.ok(preview);assert.ok(preview.getText().includes('x'.repeat(6500)));
terminalChoice='Run action';const beforeLargeResume=frames.filter(f=>f.kind==='status'&&f.text==='complete').length;
receive({command:'run',resume:true,goal:''});
await waitFor(()=>frames.filter(f=>f.kind==='status'&&f.text==='complete').length>beforeLargeResume&&!frames.filter(f=>f.kind==='state').at(-1).preparing);

// Reconnecting a crashed worker restores the saved audit without executing another action.
const previousWorker=workers.at(-1),savedId=frames.filter(f=>f.kind==='state').at(-1).session;
const auditBefore=await previousWorker.dispatch({op:'session',session:savedId});
const exited=new Promise(resolve=>previousWorker.child.once('exit',resolve));previousWorker.child.kill('SIGKILL');await exited;
await commands.get('codingagent.package')();assert.equal(workers.length,2);
const auditAfter=await workers.at(-1).dispatch({op:'session',session:savedId});
assert.deepEqual(auditAfter.events,auditBefore.events);assert.equal(frames.filter(f=>f.kind==='state').at(-1).session,savedId);
receive({command:'newSession'});
await waitFor(()=>frames.some(f=>f.kind==='reset')&&frames.filter(f=>f.kind==='state').at(-1).session==='');
receive({command:'resolveFailure',text:'Invalid graph query'});
await waitFor(()=>frames.filter(f=>f.kind==='state').at(-1).pendingDrafts.some(d=>d.label==='Failure recovery'));
receive({command:'listSessions'});
await waitFor(()=>frames.some(f=>f.kind==='sessionsList'&&f.sessions.some(s=>s.id===savedId)));
receive({command:'selectSession',id:savedId});
await waitFor(()=>frames.filter(f=>f.kind==='state').at(-1).session===savedId);
receive({command:'resetAll'});
await waitFor(()=>frames.some(f=>f.kind==='info'&&f.text==='Agent files and memory reset.'));
await assert.rejects(fs.access(path.join(workspace,'.codingagentlib-rust')));

// Plan mode is enforced by the message/approval host and cannot become Build on Resume.
const beforePlan=await fs.readFile(path.join(workspace,'hello.txt'),'utf8');
receive({command:'run',goal:'Plan source changes',executionMode:'plan',edits:true,commands:true});
await waitFor(()=>frames.some(f=>f.kind==='status'&&f.text==='paused · plan_action_blocked')&&!frames.filter(f=>f.kind==='state').at(-1).preparing);
assert.match(runDialogs.at(-1).detail,/Mode: plan/);assert.match(runDialogs.at(-1).detail,/File edits: disabled/);
const blockedCount=frames.filter(f=>f.kind==='status'&&f.text==='paused · plan_action_blocked').length;
receive({command:'run',resume:true,goal:'Continue planning',executionMode:'build',edits:true,commands:true});
await waitFor(()=>frames.filter(f=>f.kind==='status'&&f.text==='paused · plan_action_blocked').length>blockedCount&&!frames.filter(f=>f.kind==='state').at(-1).preparing);
assert.equal(frames.filter(f=>f.kind==='state').at(-1).sessionMode,'plan');assert.equal(await fs.readFile(path.join(workspace,'hello.txt'),'utf8'),beforePlan);

// Exercise composer parsing, host resolution and the real native reference transport together.
await fs.writeFile(path.join(workspace,'large.txt'),'A'.repeat(12000)+'B'.repeat(12000)+'C'.repeat(12000));
for(const selector of ['2','0','999']){
 const completeBefore=frames.filter(f=>f.kind==='status'&&f.text==='complete').length;
 receive({command:'run',goal:'Inspect paged mention @file:large.txt#page='+selector,executionMode:'plan'});
 await waitFor(()=>frames.filter(f=>f.kind==='status'&&f.text==='complete').length>completeBefore&&!frames.filter(f=>f.kind==='state').at(-1).preparing);
}
// Goals longer than 4000 characters must not trigger "Invalid graph query" in next().
const longGoal='Inspect paged mention @file:large.txt#page=2 '+'Long specification '.repeat(260);
const beforeLong=frames.filter(f=>f.kind==='status'&&f.text==='complete').length;
receive({command:'run',goal:longGoal,executionMode:'plan'});
await waitFor(()=>frames.filter(f=>f.kind==='status'&&f.text==='complete').length>beforeLong&&!frames.filter(f=>f.kind==='state').at(-1).preparing);
assert.ok(!frames.some(f=>f.kind==='error'&&String(f.text).includes('Invalid graph query')));

// Unallowlisted command prompts to add to allowedCommands and retries seamlessly.
provider.commandReview='run';
const workersBeforeAdd=workers.length,completeBeforeAdd=frames.filter(f=>f.kind==='status'&&f.text==='complete').length;
receive({command:'run',goal:'Run unallowlisted sh',commands:true});
await waitFor(()=>frames.filter(f=>f.kind==='status'&&f.text==='complete').length>completeBeforeAdd&&!frames.filter(f=>f.kind==='state').at(-1).preparing);
assert.ok(provider.allowedCommands.includes('sh'));
assert.ok(workers.length>workersBeforeAdd);

// Manual snapshot creation and rollback restore workspace files.
await fs.writeFile(path.join(workspace,'snap-check.txt'),'before-snap');
receive({command:'createSnapshot',label:'Manual check'});
await waitFor(()=>frames.some(f=>f.kind==='snapshotsList'&&f.snapshots.some(s=>s.label==='Manual check')));
const snapId=frames.filter(f=>f.kind==='snapshotsList').at(-1).snapshots.find(s=>s.label==='Manual check').id;
await fs.writeFile(path.join(workspace,'snap-check.txt'),'after-snap');
receive({command:'rollbackSnapshot',id:snapId});
await waitFor(()=>frames.some(f=>f.kind==='info'&&String(f.text).includes('Rolled back workspace')));
assert.equal(await fs.readFile(path.join(workspace,'snap-check.txt'),'utf8'),'before-snap');

// /goal keeps goal text clean, activates implementer + Goal mode instructions, and completes in Build mode.
const beforeGoal=frames.filter(f=>f.kind==='status'&&f.text==='complete').length;
receive({command:'run',goal:'/goal Inspect paged mention @file:large.txt#page=2',executionMode:'plan'});
await waitFor(()=>frames.filter(f=>f.kind==='status'&&f.text==='complete').length>beforeGoal&&!frames.filter(f=>f.kind==='state').at(-1).preparing);
assert.ok(frames.some(f=>f.kind==='info'&&String(f.text).includes('Goal mode (500 steps)')));
assert.ok(frames.some(f=>f.kind==='user'&&f.text.startsWith('Inspect paged mention @file:large.txt#page=2')&&!f.text.includes('[Autonomous Goal Mode]')));

// /status, /snapshots, and /new work as instant slash commands.
receive({command:'run',goal:'/status',resume:true});
await waitFor(()=>frames.some(f=>f.kind==='info'&&String(f.text).includes('Allowed commands:'))&&!frames.filter(f=>f.kind==='state').at(-1).preparing);
receive({command:'run',goal:'/changes',resume:true});
await waitFor(()=>frames.some(f=>f.kind==='info'&&/workspace changes/i.test(String(f.text)))&&!frames.filter(f=>f.kind==='state').at(-1).preparing);
receive({command:'run',goal:'/snapshots'});
await waitFor(()=>frames.some(f=>f.kind==='info'&&String(f.text).includes('Saved snapshots:'))&&!frames.filter(f=>f.kind==='state').at(-1).preparing);
receive({command:'run',goal:'/new'});
await waitFor(()=>frames.filter(f=>f.kind==='state').at(-1).session===''&&!frames.filter(f=>f.kind==='state').at(-1).preparing);
// The real settings reader must forward the completion judge, including explicit off.
let judgeCalls=0;
const routedFetch=global.fetch;
global.fetch=async(url,options)=>{
 const body=JSON.parse(options.body);
 if(body.model==='configured-judge'){
  judgeCalls++;
  return new Response(JSON.stringify({choices:[{message:{content:JSON.stringify({verdict:'revise',score:0,
   summary:'Missing required evidence',criteria:[{name:'evidence',passed:false,detail:'Not demonstrated'}],issues:[],repairInstructions:'Provide evidence'})}}]}));
 }
 return routedFetch(url,options);
};
provider.judgeMode='complete';provider.judgeModel={model:'configured-judge'};
receive({command:'run',goal:'Inspect paged mention @file:large.txt#page=2',executionMode:'plan'});
await waitFor(()=>frames.some(f=>f.kind==='status'&&f.text==='paused · judge_rejected')&&!frames.filter(f=>f.kind==='state').at(-1).preparing);
assert.ok(judgeCalls>=1);
const callsBeforeOff=judgeCalls,completeBeforeOff=frames.filter(f=>f.kind==='status'&&f.text==='complete').length;
provider.judgeMode='off';
receive({command:'run',goal:'Inspect paged mention @file:large.txt#page=2',executionMode:'plan'});
await waitFor(()=>frames.filter(f=>f.kind==='status'&&f.text==='complete').length>completeBeforeOff&&!frames.filter(f=>f.kind==='state').at(-1).preparing);
assert.equal(judgeCalls,callsBeforeOff);

// Session provider changes persist without rewriting global model settings and reload with the saved session.
const pinnedSession=frames.filter(f=>f.kind==='state').at(-1).session,configuredTransport=provider.transport;
receive({command:'setSessionModelProvider',providerId:'web:gemini'});
await waitFor(()=>frames.filter(f=>f.kind==='state').at(-1).selectedModelProviderId==='web:gemini');
assert.equal(provider.transport,configuredTransport);
assert.equal(storage.get('session-model-routes:'+workspace).sessions[pinnedSession],'web:gemini');
receive({command:'selectSession',id:pinnedSession});
await waitFor(()=>frames.filter(f=>f.kind==='state').at(-1).selectedModelProviderId==='web:gemini'&&!frames.filter(f=>f.kind==='state').at(-1).preparing);
const stableSessionState=frames.filter(f=>f.kind==='state').at(-1),priorErrors=frames.filter(f=>f.kind==='error').length;
receive({command:'selectSession',id:'missing-session-do-not-switch'});
await waitFor(()=>frames.filter(f=>f.kind==='error').length>priorErrors&&!frames.filter(f=>f.kind==='state').at(-1).sessionLoading);
const afterMissing=frames.filter(f=>f.kind==='state').at(-1);
assert.equal(afterMissing.session,stableSessionState.session);
assert.equal(afterMissing.selectedModelProviderId,stableSessionState.selectedModelProviderId);
assert.equal(afterMissing.sessionStatus,stableSessionState.sessionStatus);

// Later native command-review checks need a provider that supports tools.
receive({command:'setSessionModelProvider',providerId:'default'});
await waitFor(()=>frames.filter(f=>f.kind==='state').at(-1).selectedModelProviderId==='default'&&!frames.filter(f=>f.kind==='state').at(-1).preparing&&!frames.filter(f=>f.kind==='state').at(-1).sessionLoading);

// A real extension-host task runs its native worker and reloads its saved session from a Git worktree.
await fs.rm(path.join(workspace,'hello.txt'),{force:true});
execFileSync('git',['init','-b','main'],{cwd:workspace,stdio:'ignore'});execFileSync('git',['config','user.email','test@example.invalid'],{cwd:workspace});execFileSync('git',['config','user.name','RabbitHole test'],{cwd:workspace});execFileSync('git',['add','-A'],{cwd:workspace});execFileSync('git',['commit','-m','test base'],{cwd:workspace,stdio:'ignore'});
const taskWorktreePriorEditCount=muxFrames.filter(frame=>frame.kind==='editTask').length;viewReceivers.get('mux')({command:'newTask'});await waitFor(()=>muxFrames.filter(frame=>frame.kind==='editTask').length>taskWorktreePriorEditCount);
const worktreeTask=muxFrames.filter(frame=>frame.kind==='editTask').at(-1).task;viewReceivers.get('mux')({command:'saveTask',task:{id:worktreeTask.id,title:'Native worktree run',goal:'Write hello',edits:true}});
await waitFor(()=>muxFrames.some(frame=>frame.kind==='multiplexerState'&&frame.tasks?.some(task=>task.id===worktreeTask.id)));
viewReceivers.get('mux')({command:'prepareWorktree',id:worktreeTask.id});await waitFor(()=>muxFrames.some(frame=>frame.kind==='multiplexerState'&&frame.tasks?.some(task=>task.id===worktreeTask.id&&task.worktree?.status==='ready')),20000);
viewReceivers.get('mux')({command:'saveAndRunTask',task:{id:worktreeTask.id,title:'Native worktree run',goal:'Write hello',edits:true}});
await waitFor(()=>muxFrames.some(frame=>frame.kind==='error')||muxFrames.some(frame=>frame.kind==='multiplexerState'&&frame.tasks?.some(task=>task.id===worktreeTask.id&&['completed','failed'].includes(task.status))));
assert.equal(muxFrames.filter(frame=>frame.kind==='multiplexerState').at(-1).tasks.find(task=>task.id===worktreeTask.id).status,'completed',JSON.stringify(muxFrames.filter(frame=>frame.kind==='error').at(-1)));
const taskRoot=path.join(path.dirname(workspace),'.rabbithole-worktrees',require('node:crypto').createHash('sha256').update(workspace).digest('hex').slice(0,16),worktreeTask.id);
assert.equal(workers.at(-1).testWorkspaceRoot,taskRoot,'native worker is constructed with the task worktree as its workspace/cwd');
assert.equal(await fs.readFile(path.join(taskRoot,'hello.txt'),'utf8'),'VS Code native run');
const completedWorktreeTask=muxFrames.filter(frame=>frame.kind==='multiplexerState').at(-1).tasks.find(task=>task.id===worktreeTask.id);assert.equal(completedWorktreeTask.sessionWorkspaceRoot,taskRoot);
viewReceivers.get('mux')({command:'inspectTask',id:worktreeTask.id});await waitFor(()=>frames.some(frame=>frame.kind==='state'&&frame.session===completedWorktreeTask.sessionId&&!frame.sessionLoading));assert.equal(workers.at(-1).testWorkspaceRoot,taskRoot,'opening the saved task session restores its worktree workspace');const worktreeSession=await workers.at(-1).dispatch({op:'session',session:completedWorktreeTask.sessionId});assert.ok(Array.isArray(worktreeSession.events));

});
