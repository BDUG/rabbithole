const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
 function panel(initial={}){
 const ids=new Map(),posted=[],prompts=[{dataset:{prompt:'Fix this bug.\n\nBug: '},onclick:null}];let saved=initial,receive;
 class Element{constructor(tagName='div'){this.tagName=tagName.toUpperCase();this.children=[];this.value='';this.textContent='';this.dataset={};this.attributes={};this.hidden=false;this.focused=false;this.selectionStart=0;this.classList={add(){},remove(){},contains(){return false},toggle(){}};}append(...items){this.children.push(...items);}prepend(...items){this.children.unshift(...items);}replaceChildren(...items){this.children=items;}setAttribute(k,v){this.attributes[k]=String(v);}getAttribute(k){return this.attributes[k];}removeAttribute(k){delete this.attributes[k];}querySelectorAll(selector){const tags=selector.split(',').map(s=>s.trim().toUpperCase()),found=[];const visit=node=>{for(const child of node.children||[]){if(tags.includes(child.tagName))found.push(child);visit(child);}};visit(this);return found;}scrollIntoView(){}focus(){this.focused=true;}click(){this.onclick?.();}setSelectionRange(start){this.selectionStart=start;}remove(){}}
 const document={getElementById(id){if(!ids.has(id))ids.set(id,new Element());return ids.get(id);},createElement:tag=>new Element(tag),createTextNode:text=>({textContent:String(text)}),querySelectorAll:selector=>selector==='[data-prompt]'?prompts:selector.startsWith('.quick-reply')?(ids.get('chat')?.querySelectorAll('button')||[]).filter(button=>button.className==='quick-reply'):[],addEventListener(){}};
 let confirmResult=true;vm.runInNewContext(fs.readFileSync(path.resolve(__dirname,'../media/panel.js'),'utf8'),{JSON,setTimeout,TextEncoder:require('node:util').TextEncoder,document,confirm:()=>confirmResult,window:{confirm:()=>confirmResult,addEventListener:(_name,fn)=>receive=fn},acquireVsCodeApi:()=>({getState:()=>saved,setState:value=>saved=JSON.parse(JSON.stringify(value)),postMessage:value=>posted.push(value)})});
 return {q:id=>document.getElementById(id),posted,saved:()=>saved,prompts,windowConfirm:value=>{confirmResult=value;},state:extra=>receive({data:{kind:'state',workspaceKey:'rootA',workspace:'A',session:'s',running:false,...extra}}),event:data=>receive({data})};
}

test('workspace-scoped drafts survive panel reload and history replay',()=>{
 const p=panel();p.state();
 p.q('goal').value='Keep my unsent follow-up';p.q('goal').oninput();
 const next=panel(p.saved());
 next.state({trace:[{kind:'user',text:'Old accepted goal'}]});
 assert.equal(next.q('goal').value,'Keep my unsent follow-up');
 next.state({workspaceKey:'rootB'});assert.equal(next.q('goal').value,'');
 next.q('goal').value='Other root';next.q('goal').oninput();
 next.state({workspaceKey:'rootA'});assert.equal(next.q('goal').value,'Keep my unsent follow-up');
});

test('welcome prompts reveal and focus the saved draft without starting work',()=>{
 const p=panel();p.state({workspaceKey:'rootA'});
 const empty=p.q('empty-state');empty.hidden=false;p.q('chat').children=[];
 const prompt=p.prompts[0];
 const goal=p.q('goal');prompt.onclick();
 assert.equal(empty.hidden,true,'choosing a starter prompt reveals the composer');
 assert.equal(goal.value,prompt.dataset.prompt);
 assert.equal(goal.focused,true);
 assert.equal(goal.selectionStart,goal.value.indexOf('Bug: ')+4,'the caret lands immediately after the unfinished field label');
 assert.equal(p.q('empty-state').hidden,true);
 assert.equal(p.posted.some(m=>m.command==='run'),false);
});

test('empty conversation guidance reflects conversation history and reset',()=>{
 const p=panel();p.state({trace:[]});assert.equal(p.q('empty-state').hidden,false);
 p.event({kind:'user',text:'Existing task'});assert.equal(p.q('empty-state').hidden,true);
 p.event({kind:'reset'});assert.equal(p.q('empty-state').hidden,false);
});

test('startup errors stay visible in the status strip when the transcript is empty',()=>{
 const p=panel();p.state({trace:[]});p.event({kind:'error',text:'Open a local workspace folder first.'});
 assert.equal(p.q('chat').children.length,1);
 assert.equal(p.q('status').textContent,'Open a local workspace folder first.');
 assert.equal(p.q('status').dataset.failureText,'Open a local workspace folder first.');
 assert.equal(p.q('status').getAttribute('role'),'button');
 assert.equal(p.q('status').getAttribute('aria-description'),'Opens recovery choices in VS Code.');
});

test('welcome content is present before the webview message handshake',()=>{
 const host=fs.readFileSync(path.resolve(__dirname,'../src/extension.cjs'),'utf8');
 assert.match(host,/<section id="empty-state" class="empty-state" aria-labelledby="welcome-title">/);
 assert.doesNotMatch(host,/<section id="empty-state" class="empty-state" hidden aria-labelledby="welcome-title">/);
});

test('composer character count and accessible limit error update while typing',()=>{
 const p=panel();p.state({maxInputCharacters:5});
 const goal=p.q('goal');goal.value='123456';goal.oninput();
 assert.equal(p.q('input-character-count').textContent,'6 / 5 characters');
 assert.equal(goal.getAttribute('aria-invalid'),'true');
 assert.equal(goal.getAttribute('aria-errormessage'),'status');
 assert.match(p.q('status').textContent,/exceeds the 5 character limit/);
 goal.value='123';goal.oninput();
 assert.equal(p.q('input-character-count').textContent,'3 / 5 characters');
 assert.equal(goal.getAttribute('aria-invalid'),undefined);
 assert.equal(goal.getAttribute('aria-errormessage'),undefined);
 assert.equal(p.q('status').textContent,'Ready');
});

test('new sessions default to denied edits and commands while profile and saved-session permissions are honored',()=>{
 const fresh=panel();fresh.state({session:'',allowEdits:false,allowCommands:false});
 assert.equal(fresh.q('edits').checked,false);assert.equal(fresh.q('commands').checked,false);
 fresh.q('goal').value='Start with the defaults';fresh.q('form').onsubmit({preventDefault(){}});
 assert.equal(fresh.posted.at(-1).edits,false);assert.equal(fresh.posted.at(-1).commands,false);
 fresh.q('edits').checked=true;fresh.q('commands').checked=true;
 fresh.event({kind:'reset',newSession:true});
 assert.equal(fresh.q('edits').checked,false);assert.equal(fresh.q('commands').checked,false);
 const configuredOff=panel();configuredOff.state({session:'',allowEdits:false,allowCommands:false,newSessionPermissions:{allowEdits:false,allowCommands:false}});
 assert.equal(configuredOff.q('edits').checked,false);assert.equal(configuredOff.q('commands').checked,false);
 const configuredOn=panel();configuredOn.state({session:'',newSessionPermissions:{allowEdits:true,allowCommands:true}});
 assert.equal(configuredOn.q('edits').checked,true);assert.equal(configuredOn.q('commands').checked,true);
 const resumed=panel();resumed.state({session:'saved',allowEdits:false,allowCommands:false});
 assert.equal(resumed.q('edits').checked,false);assert.equal(resumed.q('commands').checked,false);
 assert.equal(resumed.q('edits').disabled,true);assert.equal(resumed.q('commands').disabled,true);
 resumed.state({session:'other',allowEdits:true,allowCommands:true});
 assert.equal(resumed.q('edits').checked,true);assert.equal(resumed.q('commands').checked,true);
 resumed.state({session:'',allowEdits:false,allowCommands:false});
 assert.equal(resumed.q('edits').disabled,false);assert.equal(resumed.q('commands').disabled,false);
 assert.equal(resumed.q('edits').checked,false);assert.equal(resumed.q('commands').checked,false);
 resumed.q('sessions-drawer').hidden=false;resumed.event({kind:'reset',newSession:true});assert.equal(resumed.q('sessions-drawer').hidden,true);
});

test('web response review is off by default and can be enabled from the execution controls',()=>{
 const p=panel();p.state({session:'',webResponseReview:false});
 assert.equal(p.q('web-response-review').checked,false);
 p.q('web-response-review').checked=true;p.q('web-response-review').onchange();
 assert.deepEqual({...p.posted.at(-1)},{command:'setWebResponseReview',enabled:true});
 p.q('goal').value='Use the web provider';p.q('form').onsubmit({preventDefault(){}});
 assert.equal(p.posted.at(-1).webResponseReview,true);
 p.state({webResponseReview:true,running:false});assert.equal(p.q('web-response-review').checked,true);
 p.state({webResponseReview:true,running:true});assert.equal(p.q('web-response-review').disabled,true);
});

test('top bar plus button is wired to start a fresh session',()=>{
 const host=fs.readFileSync(path.resolve(__dirname,'../src/extension.cjs'),'utf8'),panelSource=fs.readFileSync(path.resolve(__dirname,'../media/panel.js'),'utf8');
 assert.match(host,/id="new-session-top"[^>]*data-command="newSession"/);
 assert.match(panelSource,/querySelectorAll\('\[data-command\]'\)/);
});

test('saved sessions expose independent branch and snapshot restore actions',()=>{
 const p=panel();p.state({session:'parent',sessionStatus:'complete'});
 p.event({kind:'sessionsList',sessions:[{id:'branch',label:'Implement a feature',status:'paused',branchOf:{sessionId:'parent',goal:'Original task'},snapshotId:'snapshot-1',snapshotLabel:'Branch workspace snapshot',snapshotFileCount:3}]});
 const row=p.q('sessions-list').children[0],actions=row.children[1];
 assert.equal(row.children[0].className,'session-item');
 assert.match(row.children[0].children[0].children[1].textContent,/Branch/);
 assert.match(row.children[0].children[2].textContent,/Workspace snapshot: Branch workspace snapshot · 3 files/);
 assert.equal(actions.children.length,2);
 actions.children[0].onclick({stopPropagation(){}});
 assert.deepEqual({...p.posted.at(-1)},{command:'branchSession',id:'branch'});
 actions.children[1].onclick({stopPropagation(){}});
 assert.deepEqual({...p.posted.at(-1)},{command:'restoreSessionSnapshot',id:'branch',snapshotId:'snapshot-1'});
 p.state({running:true,sessionLoading:false});
 p.event({kind:'sessionsList'});
 assert.equal(p.q('sessions-list').children[0].children[1].children[0].disabled,true);
});

test('chat panel omits the linked Multiplexer task configuration button',()=>{
 const host=fs.readFileSync(path.resolve(__dirname,'../src/extension.cjs'),'utf8');
 const panelSource=fs.readFileSync(path.resolve(__dirname,'../media/panel.js'),'utf8');
 assert.doesNotMatch(host,/Configure in Multiplexer|edit-conversation-task|editConversationTask/);
 assert.doesNotMatch(panelSource,/edit-conversation-task|editConversationTask/);
});

test('compact actions menu opens drawers and settings without launching a run',()=>{
 const p=panel();p.state();
 p.q('more-actions').onclick();p.q('actions-menu').hidden=false;assert.equal(p.q('actions-menu').hidden,false);
 const menuItem={dataset:{command:'openSessions'}};p.q('actions-menu').onclick({target:menuItem});assert.equal(p.q('sessions-drawer').hidden,false);
 assert.ok(p.posted.some(m=>m.command==='listSessions'));
 assert.equal(p.posted.some(m=>m.command==='run'),false);
});

test('approval clears only the submitted draft; text typed while running is retained',()=>{
 const p=panel();p.state();
 p.q('goal').value='Original request';p.q('form').onsubmit({preventDefault(){}});
 assert.equal(p.posted.at(-1).command,'run');
 p.q('goal').value='New follow-up typed during approval';p.q('goal').oninput();
 p.event({kind:'user',text:'Original request'});
 assert.equal(p.q('goal').value,'New follow-up typed during approval');
 p.state({running:true,pauseRequested:true});
 assert.equal(p.q('spinner').hidden,false);
 assert.equal(p.q('pause').disabled,true);
 assert.equal(p.q('pause').textContent,'Pausing…');
 p.q('pause').onclick();assert.equal(p.posted.at(-1).command,'pause');
});

test('preparing a run disables duplicate submissions and accepted unchanged goals clear',()=>{
 const p=panel();p.state();
 p.q('goal').value='Send once';p.q('form').onsubmit({preventDefault(){}});
 p.event({kind:'user',text:'Send once'});
 assert.equal(p.q('goal').value,'');assert.equal(p.saved().drafts.rootA,'');
 p.state({preparing:true});assert.equal(p.q('start').disabled,true);
 const before=p.posted.length;p.q('form').onsubmit({preventDefault(){}});
 assert.equal(p.posted.length,before);
});

test('completed results stay finalizing until post-run persistence releases the composer',()=>{
 const p=panel();p.state({running:true,preparing:true});
 p.event({kind:'result',result:{summary:'The requested work is complete.'}});
 assert.equal(p.q('status').textContent,'Finishing the task…');
 assert.equal(p.q('start').disabled,true);
 p.state({running:false,preparing:true});
 assert.equal(p.q('status').textContent,'Saving session and workspace changes…');
 assert.equal(p.q('start').disabled,true);
 p.state({running:false,preparing:false});
 assert.equal(p.q('start').disabled,false);
 p.event({kind:'runFinished',status:'complete',text:'complete'});
 assert.equal(p.q('status').textContent,'complete');
});

test('host-saved drafts restore after reopening a panel with no webview state',()=>{
 const p=panel();
 p.state({savedDrafts:{rootA:'Restored after closing'}});
 assert.equal(p.q('goal').value,'Restored after closing');
 assert.equal(p.posted.at(-1).command,'saveDraft');
});

test('provider retries appear in chat and status without altering the draft',()=>{
 const p=panel();p.state();
 p.q('goal').value='Keep this follow-up';p.q('goal').oninput();
 p.event({kind:'providerRetry',attempt:2,total:3,delayMs:1500,text:'Retrying model request. No tool action executed.'});
 assert.equal(p.q('status').textContent,'Model retry 2/3 · waiting 2s');
 assert.equal(p.q('goal').value,'Keep this follow-up');
});

test('slow web-provider progress shows elapsed time and confirms the request stays active',()=>{
 const p=panel();p.state();p.event({kind:'webProviderProgress',provider:'Claude',elapsedMs:95000,timeoutMs:90000,overdue:true});
 assert.equal(p.q('status').textContent,'Still waiting for Claude · 1m 35s. Request remains active and will not be resent.');
 assert.equal(p.q('chat').children.length,0);
});

test('web-provider result updates the waiting status, and finished states do not keep stale progress text',()=>{
 const p=panel();p.state();
 p.event({kind:'webProviderProgress',provider:'ChatGPT',elapsedMs:51000,timeoutMs:180000,overdue:false});
 assert.match(p.q('status').textContent,/Waiting for ChatGPT/);
 p.event({kind:'webProviderProgress',provider:'ChatGPT',elapsedMs:52000,timeoutMs:180000,responseFound:true,responseValid:true});
 assert.equal(p.q('status').textContent,'ChatGPT response received · continuing agent run');
 p.event({kind:'idle'});assert.equal(p.q('status').textContent,'Ready');
 p.event({kind:'result',result:{summary:'Finished'} });assert.equal(p.q('status').textContent,'Completed');
 p.event({kind:'idle'});assert.equal(p.q('status').textContent,'Completed');
});

test('web-provider status reports response scan and browser recovery attempts',()=>{
 const p=panel();p.state();
 p.event({kind:'webProviderProgress',provider:'ChatGPT',phase:'checking',checkAttempt:42,elapsedMs:20000,timeoutMs:180000});
 assert.equal(p.q('status').textContent,'Checking ChatGPT response · scan 42 · 20s');
 p.event({kind:'webProviderProgress',provider:'ChatGPT',phase:'recovery',recoveryAttempt:2,recoveryLimit:3,checkAttempt:42,elapsedMs:20500,timeoutMs:180000,requestResent:false});
 assert.equal(p.q('status').textContent,'ChatGPT browser closed · catching result (attempt 2/3) · prompt not resent');
 p.event({kind:'webProviderProgress',provider:'ChatGPT',responseFound:true,responseValid:true,checkAttempt:47,elapsedMs:21000,timeoutMs:180000});
 assert.equal(p.q('status').textContent,'ChatGPT response received after 47 checks · continuing agent run');
});

test('tool receipts show a concise outcome and preserve inert data behind inspect',()=>{
 const p=panel();p.state();
 const text='<script>raw-receipt-marker</script>\n'+'large payload '.repeat(200);
 p.event({kind:'result',result:{observation:{id:'call-1',tool:'read_file',ok:true,result:{text}}}});
 const card=p.q('chat').children.at(-1);
 assert.equal(card.children[2].children[0].children[0].textContent,'read_file · observed');
 const details=card.children[3];
 assert.equal(details.children[0].textContent,'Inspect result');
 assert.equal(details.children[1].textContent,'');
 details.open=true;details.ontoggle();
 assert.equal(JSON.parse(details.children[1].textContent).result.text,text);
 p.event({kind:'result',result:{observation:{tool:'run_command',ok:true,result:{exitCode:1,stderr:'failed check'}}}});
 assert.equal(p.q('chat').children.at(-1).className,'error');
 assert.match(p.q('chat').children.at(-1).children[2].textContent,/needs attention · exit 1/);
});

test('new messages preserve scroll position while reading older messages',()=>{
 const p=panel(),chat=p.q('chat');
 chat.scrollHeight=2000;chat.clientHeight=400;chat.scrollTop=100;
 p.event({kind:'info',text:'New update'});assert.equal(chat.scrollTop,100);
 p.q('latest').onclick();assert.equal(chat.scrollTop,2000);
 chat.scrollTop=1600;p.event({kind:'info',text:'Following latest'});assert.equal(chat.scrollTop,2000);
});

test('keyboard submission respects running guard, IME composition, and completed session state',()=>{
 const p=panel();p.state();
 p.q('goal').value='Continue task';
 const key={key:'Enter',ctrlKey:true,preventDefault(){}};
 p.q('goal').onkeydown({...key,isComposing:true});
 assert.ok(!p.posted.some(m=>m.command==='run'));
 p.q('goal').onkeydown(key);
 assert.equal(p.posted.at(-1).command,'run');assert.equal(p.posted.at(-1).resume,true);
 const n=p.posted.length;p.q('goal').onkeydown(key);assert.equal(p.posted.length,n);
 p.state({sessionStatus:'complete',running:false,preparing:false});
 p.q('goal').value='New request';
 p.q('goal').onkeydown({key:'Enter',metaKey:true,preventDefault(){}});
 assert.equal(p.posted.at(-1).resume,false);
});

test('image and text attachments render as removable chips',()=>{
 const p=panel();
 p.state({attachments:[{name:'notes.txt',kind:'file',characters:12},{name:'shot.png',kind:'image',mimeType:'image/png',bytes:240}]});
 assert.equal(p.q('references').children.length,2);
 p.q('references').children[0].children[1].onclick();
 assert.equal(p.posted.at(-1).command,'removeAttachment');
 assert.equal(p.posted.at(-1).name,'notes.txt');
});

test('clicking a failure opens resolution dialog and quick answers confirm replacement and announce resume',()=>{
 const p=panel();p.state();
 p.event({kind:'error',text:'Invalid graph query'});
 const errCard=p.q('chat').children.at(-1);
 errCard.children.find(c=>c.textContent==='Resolve failure').onclick();
 assert.equal(p.posted.at(-1).command,'resolveFailure');
 assert.equal(p.posted.at(-1).text,'Invalid graph query');
 p.event({kind:'result',result:{question:'Proceed with edit?'}});
 const qCard=p.q('chat').children.at(-1),replies=qCard.children.at(-1);
 assert.equal(replies.children.length,4);
 p.q('goal').value='Keep this unsent draft';
 p.windowConfirm(false);
 replies.children[0].onclick();
 assert.equal(p.q('goal').value,'Keep this unsent draft','a rejected replacement keeps the current draft');
 p.windowConfirm(true);
 replies.children[0].onclick();
 assert.equal(p.q('goal').value,'Yes, proceed');
 assert.equal(replies.children.every(button=>button.disabled),true,'quick replies are locked during immediate resume');
 assert.equal(replies.children[0].textContent,'Resuming…');
 assert.match(p.q('status').textContent,/Quick answer sent.*resuming saved session/);
 assert.equal(p.posted.at(-1).command,'run');
 assert.equal(p.posted.at(-1).resume,true);
 p.event({kind:'error',command:'run',text:'Provider unavailable'});
 assert.equal(p.q('goal').value,'Yes, proceed','the answer remains available for editing after resume fails');
 assert.equal(replies.children.every(button=>!button.disabled),true,'failed resume unlocks the quick replies');
 assert.equal(replies.children[0].textContent,'Yes, proceed','failed resume restores the selected reply label');
});

test('sessions drawer lists and switches between saved sessions',()=>{
 const p=panel();p.state({session:'s1'});
 p.q('sessions-drawer').hidden=true;
 p.q('sessions-btn').onclick();
 assert.equal(p.q('sessions-drawer').hidden,false);
 assert.equal(p.posted.at(-1).command,'listSessions');
 p.event({kind:'sessionsList',sessions:[{id:'s1',label:'First goal',description:'paused · 2 steps'},{id:'s2',label:'Second goal',description:'complete · 1 steps'}]});
 assert.equal(p.q('sessions-list').children.length,2);
 p.q('sessions-list').children[1].children[0].onclick();
 assert.equal(p.q('sessions-drawer').hidden,false);
 assert.equal(p.posted.at(-1).command,'selectSession');
 assert.equal(p.posted.at(-1).id,'s2');
});

test('loading a saved session keeps the picker visible and prevents overlapping run or new-session actions',()=>{
 const p=panel();p.state({session:'s1'});p.q('sessions-drawer').hidden=true;p.q('sessions-btn').onclick();
 p.event({kind:'sessionsList',sessions:[{id:'s1',label:'Current',description:'paused',status:'paused'},{id:'s2',label:'Target',description:'complete',status:'complete'}]});
 p.state({session:'s1',sessionLoading:true});
 assert.equal(p.q('sessions-list').children[0].children[0].disabled,true);assert.match(p.q('sessions-count').textContent,/Loading selected session/);
 assert.equal(p.q('start').disabled,true);assert.equal(p.q('resume').disabled,true);assert.equal(p.q('sessions-new').disabled,true);
});

test('session drawer filters saved runs and its actions refresh or start fresh',()=>{
 const p=panel();p.state({session:'s1'});p.q('sessions-btn').onclick();
 p.event({kind:'sessionsList',sessions:[{id:'s1',label:'Fix parser',description:'paused · 2 steps',status:'paused',current:true,pendingQuestion:'Which syntax?'},{id:'s2',label:'Review docs',description:'complete · 1 steps',status:'complete',lastSavedCompletion:'Review complete'}]});
 assert.equal(p.q('sessions-count').textContent,'2 of 2 saved sessions');
 assert.match(p.q('sessions-list').children[0].children[0].children[0].children[1].textContent,/Current · Paused/);
 assert.match(p.q('sessions-list').children[0].children[0].children[2].textContent,/Which syntax/);
 p.q('sessions-filter').value='docs';p.q('sessions-filter').oninput();
 assert.equal(p.q('sessions-list').children.length,1);assert.equal(p.q('sessions-count').textContent,'1 of 2 saved sessions');
 p.q('sessions-filter').value='missing';p.q('sessions-filter').oninput();assert.match(p.q('sessions-list').children[0].textContent,/No saved sessions match/);
 p.q('sessions-refresh').onclick();assert.equal(p.posted.at(-1).command,'listSessions');
 p.q('sessions-new').onclick();assert.equal(p.posted.at(-1).command,'newSession');
});

test('one-click copy copies chat message text without triggering failure dialog',async()=>{
 const p=panel();p.state();
 p.event({kind:'error',text:'Copyable failure'});
 const card=p.q('chat').children.at(-1),copyBtn=card.children[1];
 assert.equal(copyBtn.className,'copy-btn');
 let stopped=false;
 await copyBtn.onclick({stopPropagation(){stopped=true;}});
 assert.equal(stopped,true);
 assert.equal(p.posted.at(-1).command,'copyText');
 assert.equal(p.posted.at(-1).text,'Copyable failure');
});

test('standalone instant slash commands submit on Enter without Ctrl',()=>{
 const p=panel();p.state();
 p.q('goal').value='/status';
 p.q('goal').onkeydown({key:'Enter',preventDefault(){}});
 assert.equal(p.posted.at(-1).command,'run');
 assert.equal(p.posted.at(-1).goal,'/status');
});

test('snapshots drawer lists snapshots and triggers create, rollback, and delete',()=>{
 const p=panel();p.state();
 p.q('snapshots-drawer').hidden=true;
 p.q('snapshots-btn').onclick();
 assert.equal(p.q('snapshots-drawer').hidden,false);
 assert.equal(p.posted.at(-1).command,'listSnapshots');
 p.q('create-snapshot').onclick();
 assert.equal(p.posted.at(-1).command,'createSnapshot');
 p.event({kind:'snapshotsList',snapshots:[{id:'snap-1',label:'Before edit',fileCount:3,createdAt:new Date().toISOString()}]});
 assert.equal(p.q('snapshots-list').children.length,1);
 const row=p.q('snapshots-list').children[0],acts=row.children[1];
 acts.children[0].onclick();
 assert.equal(p.q('snapshots-drawer').hidden,true);
 assert.equal(p.posted.at(-1).command,'rollbackSnapshot');
 assert.equal(p.posted.at(-1).id,'snap-1');
 acts.children[1].onclick();
 assert.equal(p.posted.at(-1).command,'deleteSnapshot');
 assert.equal(p.posted.at(-1).id,'snap-1');
});

test('context compression button reflects state, disables while running, and posts compressContext',()=>{
 const p=panel();
 const btn=p.q('compress-context');
 btn.dataset={command:'compressContext'};
 p.state({compactHistory:true,contextBudget:{events:6,totalEvents:20,characters:12000,originalCharacters:95000}});
 assert.equal(btn.disabled,false);
 assert.equal(btn.getAttribute('aria-pressed'),'true');
 assert.ok(btn.title.includes('6/20 events'));
 p.state({running:true,compactHistory:false});
 assert.equal(btn.disabled,true);
 assert.equal(btn.getAttribute('aria-pressed'),'false');
});

test('resource browser opens, renders tabs, toggles disable, and saves inline edits',()=>{
 const p=panel();p.state();
 p.q('browser-drawer').hidden=true;
 p.q('browser-btn').onclick();
 assert.equal(p.q('browser-drawer').hidden,false);
 assert.equal(p.posted.at(-1).command,'listResources');
 p.event({kind:'resourcesList',catalog:{
  memory:[{id:'m1',category:'memory',source:'project-memory',title:'Arch Note',description:'note',content:'Original',disabled:false,edited:false,editable:true}],
  skills:[{id:'s1',category:'skills',source:'workspace',title:'s1',description:'Skill 1',content:'Do X',disabled:false,edited:false,editable:true}],
  agents:[],tools:[],workflows:[]
 }});
 assert.equal(p.q('browser-list').children.length,1);
 const row=p.q('browser-list').children[0];
 const acts=row.children[0].children[1];
 // Disable button
 acts.children[0].onclick();
 assert.equal(p.posted.at(-1).command,'toggleResource');
 assert.equal(p.posted.at(-1).category,'memory');
 assert.equal(p.posted.at(-1).id,'m1');
 // Edit button -> opens inline editor -> Save
 acts.children[1].onclick();
 const editor=p.q('browser-list').children[0].children[1];
 editor.children[0].value='Updated Title';
 editor.children[1].value='Updated Content';
 editor.children[3].children[0].onclick();
 assert.equal(p.posted.at(-1).command,'editResource');
 assert.equal(p.posted.at(-1).description,'Updated Title');
 assert.equal(p.posted.at(-1).content,'Updated Content');
});

test('workspace skill editor creates and imports inert SKILL.md drafts',async()=>{
 const p=panel();p.state();
 p.event({kind:'resourcesList',catalog:{memory:[],skills:[],agents:[],tools:[],workflows:[]}});
 p.q('browser-new-skill').onclick();
 let form=p.q('browser-list').children[0];form.children[1].value='python-review';form.children[2].value='Build verified Python scripts';form.children[3].value='## Procedure\n\nWrite, run and inspect a managed script.';form.children[5].children[0].onclick();
 assert.equal(p.posted.at(-1).command,'saveWorkspaceSkill');assert.equal(p.posted.at(-1).id,'python-review');assert.match(p.posted.at(-1).content,/managed script/);
 await p.q('browser-import-skill').onchange({target:{files:[{name:'imported.md',text:async()=>`---\nname: imported-review\ndescription: Imported safely\n---\n\nReview imported instructions before use.`}],value:'imported.md'}});
 form=p.q('browser-list').children[0];assert.equal(form.children[1].value,'imported-review');assert.match(form.children[3].value,/Review imported instructions/);
 assert.equal(p.posted.some(m=>m.command==='run'),false);
});

test('parallel reviewer drawer and status strip pills update from state and trigger actions',()=>{
 const p=panel();
 p.state({
  sessionMode:'plan',
  provider:'gpt-4.1',
  activeModel:{model:'gpt-4.1'},
  contextBudget:{events:4,totalEvents:10,characters:4000,originalCharacters:12000},
  tasks:[{id:'t1',status:'done'},{id:'t2',status:'in_progress'}],
  parallelReview:{
   status:'revise',
   review:{
    verdict:'revise',
    model:'gpt-4.1',
    summary:'Missing input validation.',
    findings:[{severity:'error',path:'src/index.js',line:12,message:'Validate user input'}],
   },
  },
 });
 assert.equal(p.q('mode-pill').textContent,'Plan');
 assert.equal(p.q('model-pill').textContent,'Model · gpt-4.1');
 assert.equal(p.q('tasks-pill').textContent,'Tasks 1/2');
 assert.equal(p.q('reviewer-pill').textContent,'Reviewer: revise (1)');
 assert.equal(p.q('draft-fixes-btn').hidden,false);
 p.q('draft-fixes-btn').onclick();
 assert.equal(p.posted.at(-1).command,'draftReviewerFixes');
 p.q('run-review-btn').onclick();
 assert.equal(p.posted.at(-1).command,'runParallelReview');
});

test('retained output controls stay inert and routable',()=>{
 const p=panel();p.state({session:'',workspaceKey:'rootA'});
 const jobId='a'.repeat(32);
 p.event({kind:'result',result:{observation:{tool:'run_command',ok:true,result:{jobId,exitCode:0}}}});
 const card=p.q('chat').children[0];assert.equal(card.children.some(c=>c.textContent==='Inspect stdout'),true);
 card.children.find(c=>c.textContent==='Inspect stderr').onclick({stopPropagation(){}});
 assert.equal(p.posted.at(-1).command,'inspectOutput');assert.equal(p.posted.at(-1).stream,'stderr');
 p.event({kind:'outputView',view:{sessionId:'s',jobId,jobs:[{id:jobId,tool:'run_command',exitCode:0}],stream:'stderr',limit:12000,busy:false,page:{text:'<script>inert()</script>',offset:0,nextOffset:22,totalCharacters:22,done:true}}});
 assert.equal(p.q('output-inspector').hidden,false);assert.equal(p.q('output-inspector').children.at(-1).textContent,'<script>inert()</script>');
});

test('multi-agent top-bar toggle, role config drawer, thread links, and shortcuts work',()=>{
 const p=panel();
 const roles=require('../src/multi-agent-config.cjs').defaultConfig();
 p.state({multiAgentConfig:roles});
 assert.ok(roles.roles.length>=5);
 p.q('multi-agent').checked=true;
 p.q('multi-agent').onchange();
 assert.equal(p.posted.at(-1).command,'saveMultiAgentConfig');
 assert.equal(p.posted.at(-1).config.enabled,true);
 p.q('multi-agent-drawer').hidden=true;
 p.q('multi-agent-btn').onclick();
 assert.equal(p.q('multi-agent-drawer').hidden,false);
 assert.ok(p.q('ma-roles').children.length>=5);

 // Slash-command argument tab completion
 p.q('goal').value='/mcp lo';
 let prevented=false;
 p.q('goal').onkeydown({key:'Tab',isComposing:false,preventDefault:()=>{prevented=true;}});
 assert.equal(prevented,true);
 assert.equal(p.q('goal').value,'/mcp login');

 // Nested thread link in message opens thread
 p.event({kind:'info',text:'Follow thread://sub-42 for details'});
 const infoCard=p.q('chat').children.at(-1);
 const threadBtn=infoCard.children.find(c=>c.className==='quick-replies')?.children?.[0];
 assert.ok(threadBtn);
 threadBtn.onclick({});
 assert.equal(p.posted.at(-1).command,'openThread');
 assert.equal(p.posted.at(-1).sessionId,'sub-42');
});

test('session provider switch renders route choices and applies selection to new and resumed runs',()=>{
 const p=panel();p.state({modelProviderChoices:[{id:'default',label:'Default · OpenAI · gpt-4.1'},{id:'relay',label:'Suite relay'},{id:'web:gemini',label:'Gemini · Web'}],selectedModelProviderId:'default'});
 assert.equal(p.q('provider-select').children.length,3);assert.equal(p.q('provider-select').value,'default');
 p.q('provider-select').value='web:gemini';p.q('provider-select').onchange();
 assert.deepEqual({...p.posted.at(-1)},{command:'setSessionModelProvider',providerId:'web:gemini'});
 p.q('goal').value='Use Gemini for this task';p.q('form').onsubmit({preventDefault(){}});
 assert.equal(p.posted.at(-1).providerId,'web:gemini');
 p.state({session:'saved-id',modelProviderChoices:[{id:'web:gemini',label:'Gemini · Web'}],selectedModelProviderId:'web:gemini',providerDisplay:'Gemini · Web',running:true});
 assert.equal(p.q('provider-select').disabled,true);assert.equal(p.q('model-pill').hidden,true,'provider label is not repeated as if it were the active model');
});
