'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {chromium}=require('playwright');
const {WebBrowser}=require('../src/web-browser.cjs');
const {pickBrowserElement,pickBrowserElementAt,scanVisibleElements}=require('../src/web-response.cjs');
const {validateAgentResponse}=require('../src/web-response.cjs');
const W=require('../media/web-models.js');
const parseReply=require('../src/provider.cjs').parseReply;
const fixture=`<textarea aria-label="Prompt"></textarea><button aria-label="Send">Send</button><main></main><script>
window.submissions=[];
document.querySelector('button').onclick=()=>{
 submissions.push(document.querySelector('textarea').value); window.recordSubmission(document.querySelector('textarea').value);
 const user=document.createElement('div');user.dataset.messageAuthorRole='user';user.textContent=document.querySelector('textarea').value;document.querySelector('main').append(user);
 document.querySelector('main').innerHTML+='<div data-message-author-role="assistant">old reply</div><div data-message-author-role="assistant" data-is-streaming="true">partial</div>';
 setTimeout(()=>{const reply=document.querySelector('main').lastChild;reply.textContent=JSON.stringify({sessionId:'s',step:2,action:'done'});reply.removeAttribute('data-is-streaming');},60);
};</script>`;
const protocolReply=(sessionId,step,extra={})=>({sessionId,step,status:'done',plan:'Summarize current observations',action:null,summary:'The current request is complete',...extra});
const acceptsExpected=(text,expected)=>{const value=parseReply(text);return !!expected&&!!value&&typeof value==='object'&&!Array.isArray(value)&&value.sessionId===expected.sessionId&&value.step===expected.step&&typeof value.plan==='string'&&!!value.plan.trim()&&['act','ask','done'].includes(value.status)&&Object.hasOwn(value,'action')&&(value.status==='done'?value.action===null&&typeof value.summary==='string'&&!!value.summary.trim():value.status==='ask'?value.action===null&&typeof value.question==='string'&&!!value.question.trim():!!value.action&&typeof value.action.tool==='string'&&!!value.action.args&&typeof value.action.args==='object'&&!Array.isArray(value.action.args));};

test('schema validator enforces the per-turn identity, fields, advertised tools and status rules',()=>{
 const expected={sessionId:'schema-session',step:4,tools:[{name:'read_file'}],responseSchema:{type:'object',required:['sessionId','step','status','plan','action'],properties:{sessionId:{const:'schema-session'},step:{const:4},status:{enum:['act','ask','done']},plan:{type:'string',minLength:1},action:{type:['object','null'],required:['tool','args'],properties:{tool:{type:'string'},args:{type:'object'}}},question:{type:'string'},summary:{type:'string'}}}};
 const valid={sessionId:'schema-session',step:4,status:'act',plan:'Read the file',action:{tool:'read_file',args:{path:'README.md'}}};
 assert.equal(validateAgentResponse(valid,expected).valid,true);
 assert.equal(validateAgentResponse({...valid,step:3},expected).valid,false);
 assert.equal(validateAgentResponse({...valid,action:{tool:'delete_file',args:{}}},expected).valid,false);
 assert.equal(validateAgentResponse({...valid,status:'ask',action:null},expected).valid,false);
 assert.equal(validateAgentResponse({...valid,plan:''},expected).valid,false);
});

test('web browser uses the supplied response schema when no custom validator is installed',async t=>{
 const expected={sessionId:'schema-only',step:6,responseSchema:{type:'object',required:['sessionId','step','status','plan','action'],properties:{sessionId:{const:'schema-only'},step:{const:6},status:{enum:['act','ask','done']},plan:{type:'string'},action:{type:['object','null']},summary:{type:'string'}}}};
 const reply={...protocolReply(expected.sessionId,expected.step),summary:'Schema accepted'};
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>document.querySelector('button').onclick=()=>{const user=document.createElement('div');user.dataset.role='user';user.textContent=document.querySelector('textarea').value;document.querySelector('main').append(user);const node=document.createElement('div');node.dataset.role='assistant';node.textContent=${JSON.stringify(JSON.stringify(reply))};document.querySelector('main').append(node);};</script>`;
 const transport=await setup(t,html);
 assert.deepEqual(parseReply(await transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected})),reply);
});
test('valid detected responses are automatic by default and review mode opens the picker without resubmitting',async t=>{
 const expected={sessionId:'review-session',step:3},reply=protocolReply(expected.sessionId,expected.step,{summary:'Detected response'});
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>document.querySelector('button').onclick=()=>{window.recordSubmission('sent');const user=document.createElement('div');user.dataset.role='user';user.textContent=document.querySelector('textarea').value;document.querySelector('main').append(user);setTimeout(()=>{const node=document.createElement('div');node.dataset.role='assistant';node.textContent=JSON.stringify(${JSON.stringify(reply)});document.querySelector('main').append(node);},20);};</script>`;
 const transport=await setup(t,html);transport.acceptAutomaticResponse=acceptsExpected;
 let opened=0;transport.selectResponse=async({readCandidates})=>{opened++;const values=await readCandidates();return values.find(value=>value.validation?.valid)?.text;};
 const automatic=await transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:'review-off',expectedResponse:expected});
 assert.deepEqual(parseReply(automatic),reply);assert.equal(opened,0);
 const reviewed=await transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:'review-on',expectedResponse:expected,reviewResponse:true});
 assert.deepEqual(parseReply(reviewed),reply);assert.equal(opened,1);
 assert.deepEqual(transport.submissions,['sent','sent']);
});
test('stable browser content that fails protocol validation is returned for native repair instead of leaving a wait status',async t=>{
 const expected={sessionId:'malformed-web-reply',step:2},answer='The browser has a result, but it is not a valid agent protocol response.';
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>document.querySelector('button').onclick=()=>{window.recordSubmission('sent');const user=document.createElement('div');user.dataset.role='user';user.textContent=document.querySelector('textarea').value;document.querySelector('main').append(user);const reply=document.createElement('div');reply.dataset.role='assistant';reply.textContent=${JSON.stringify(answer)};document.querySelector('main').append(reply);};</script>`;
 const transport=await setup(t,html);transport.acceptAutomaticResponse=acceptsExpected;const notices=[],progress=[];
 transport.notify=text=>notices.push(text);transport.onProgress=value=>progress.push(value);
 const result=await transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected});
 assert.equal(result,answer);assert.deepEqual(transport.submissions,['sent']);
 assert.ok(notices.some(message=>/does not match the current session and step format/.test(message)));
 assert.ok(progress.some(value=>value.responseFound&&value.responseValid===false));
});
test('fresh ChatGPT answer blocks without assistant markers are detected while the browser stays open',async t=>{
 const expected={sessionId:'unmarked-chatgpt-answer',step:5},reply=protocolReply(expected.sessionId,expected.step,{summary:'Visible in the browser'});
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>document.querySelector('button').onclick=()=>{window.recordSubmission('sent');const user=document.createElement('div');user.dataset.messageAuthorRole='user';user.textContent=document.querySelector('textarea').value;document.querySelector('main').append(user);const turn=document.createElement('div');turn.setAttribute('role','article');turn.textContent=JSON.stringify(${JSON.stringify(reply)});document.querySelector('main').append(turn);};</script>`;
 const transport=await setup(t,html);transport.acceptAutomaticResponse=acceptsExpected;const progress=[];transport.onProgress=value=>progress.push(value);
 const result=await transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected});
 assert.deepEqual(parseReply(result),reply);assert.deepEqual(transport.submissions,['sent']);
 assert.ok(progress.some(value=>value.responseFound&&value.responseValid===true));
});
test('ChatGPT reply detection anchors to a long submitted prompt when its rendered bubble is shortened',async t=>{
 const expected={sessionId:'shortened-prompt-bubble',step:3},reply=protocolReply(expected.sessionId,expected.step,{summary:'Detected below the shortened bubble'});
 const prompt='Inspect this current request. '.repeat(30),visiblePrompt=prompt.slice(0,220);
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>document.querySelector('button').onclick=()=>{window.recordSubmission('sent');const user=document.createElement('div');user.dataset.messageAuthorRole='user';user.textContent=${JSON.stringify(visiblePrompt)};document.querySelector('main').append(user);const turn=document.createElement('div');turn.setAttribute('role','article');turn.textContent=JSON.stringify(${JSON.stringify(reply)});document.querySelector('main').append(turn);};</script>`;
 const transport=await setup(t,html);transport.acceptAutomaticResponse=acceptsExpected;const progress=[];transport.onProgress=value=>progress.push(value);
 const result=await transport.complete('chatgpt',prompt,undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected});
 assert.deepEqual(parseReply(result),reply);assert.deepEqual(transport.submissions,['sent']);
 assert.ok(progress.some(value=>value.responseFound&&value.responseValid===true));
});
test('fresh schema-valid assistant reply is captured when provider visually reorders it above the prompt',async t=>{
 const expected={sessionId:'visually-reordered-reply',step:4},reply=protocolReply(expected.sessionId,expected.step,{summary:'Captured despite reversed visual order'});
 const html=`<style>main{display:flex;flex-direction:column-reverse;height:500px}main>*{flex:none}</style><textarea></textarea><button aria-label="Send">Send</button><main></main><script>
 document.querySelector('button').onclick=()=>{window.recordSubmission('sent');const user=document.createElement('div');user.dataset.role='user';user.textContent=document.querySelector('textarea').value;const answer=document.createElement('div');answer.dataset.role='assistant';answer.textContent=${JSON.stringify(JSON.stringify(reply))};document.querySelector('main').append(user,answer);};
 </script>`;
 const transport=await setup(t,html);transport.acceptAutomaticResponse=acceptsExpected;
 const result=await transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected});
 assert.deepEqual(parseReply(result),reply);assert.deepEqual(transport.submissions,['sent']);
});
test('provider response and whole-DOM scans default to every 20 milliseconds',async t=>{
 const defaults=new WebBrowser();assert.equal(defaults.responsePollMs,20);assert.equal(defaults.genericReadMs,20);
 const expected={sessionId:'twenty-ms-poll',step:1},reply=protocolReply(expected.sessionId,expected.step,{summary:'Found by the 20 ms whole-DOM scan'});
 const history=Array.from({length:45},(_,i)=>`<div class="markdown">unchanged old answer ${i}</div>`).join('');
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main>${history}</main><script>
 const nativeQuery=Document.prototype.querySelectorAll;Document.prototype.querySelectorAll=function(selector){if(String(selector).includes('body')&&window.recordDomScan)window.recordDomScan(!!window.finalResponse);return nativeQuery.call(this,selector);};
 document.querySelector('button').onclick=()=>{window.recordSubmission('sent');const user=document.createElement('div');user.dataset.role='user';user.textContent=document.querySelector('textarea').value;document.querySelector('main').append(user);setTimeout(()=>{const answer=document.createElement('div');answer.textContent='Response is being written';document.querySelector('main').append(answer);setTimeout(()=>answer.textContent='Still writing the final response',35);setTimeout(()=>{answer.textContent=JSON.stringify(${JSON.stringify(reply)});window.finalResponse=true;},90);},40);};
 </script>`;
 const transport=await setup(t,html);transport.responsePollMs=20;transport.genericReadMs=20;transport.stableMs=80;transport.acceptAutomaticResponse=acceptsExpected;
 const result=await transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected});
 assert.deepEqual(parseReply(result),reply);assert.deepEqual(transport.submissions,['sent']);assert.ok(transport.genericDomScans>=8,'the browser DOM was repeatedly collected while the answer streamed');assert.ok(transport.genericDomScansAfterFinal>=3,'whole-DOM collection continues while a recognized valid answer stabilizes');
});
test('whole-DOM scanning continues after an assistant selector finds a valid reply',async t=>{
 const expected={sessionId:'continue-whole-dom-after-match',step:2},reply=protocolReply(expected.sessionId,expected.step);
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>
 const nativeQuery=Document.prototype.querySelectorAll;Document.prototype.querySelectorAll=function(selector){if(String(selector).includes('body')&&window.recordDomScan)window.recordDomScan(!!window.finalResponse);return nativeQuery.call(this,selector);};
 document.querySelector('button').onclick=()=>{window.recordSubmission('sent');const user=document.createElement('div');user.dataset.role='user';user.textContent=document.querySelector('textarea').value;document.querySelector('main').append(user);const answer=document.createElement('div');answer.dataset.role='assistant';document.querySelector('main').append(answer);setTimeout(()=>{answer.textContent=JSON.stringify(${JSON.stringify(reply)});window.finalResponse=true;},40);};
 </script>`;
 const transport=await setup(t,html);transport.responsePollMs=20;transport.genericReadMs=20;transport.stableMs=100;transport.acceptAutomaticResponse=acceptsExpected;
 const result=await transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected});
 assert.deepEqual(parseReply(result),reply);assert.ok(transport.genericDomScansAfterFinal>=4,'the full document keeps being scanned during the stabilization window after a targeted match');
});
test('delayed provider replies are found at a configured response polling interval',async t=>{
 const expected={sessionId:'configured-response-poll',step:1},reply=protocolReply(expected.sessionId,expected.step);
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>document.querySelector('button').onclick=()=>{window.recordSubmission('sent');const user=document.createElement('div');user.dataset.role='user';user.textContent=document.querySelector('textarea').value;document.querySelector('main').append(user);setTimeout(()=>{const answer=document.createElement('div');answer.dataset.role='assistant';answer.textContent=JSON.stringify(${JSON.stringify(reply)});document.querySelector('main').append(answer);},500);};</script>`;
 const transport=await setup(t,html);transport.responsePollMs=1200;transport.acceptAutomaticResponse=acceptsExpected;
 const started=Date.now(),result=await transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected});
 assert.deepEqual(parseReply(result),reply);assert.ok(Date.now()-started>=1000,'A result that appears after the initial check should be found at the next polling interval');
 assert.deepEqual(transport.submissions,['sent']);
});
test('a closed provider page is reopened to collect its existing reply without resending the prompt',async t=>{
 const expected={sessionId:'recover-closed-provider-page',step:3},reply=protocolReply(expected.sessionId,expected.step,{summary:'Recovered from provider history'});
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>
 const render=saved=>{const user=document.createElement('div');user.dataset.role='user';user.textContent=saved.prompt;const answer=document.createElement('div');answer.dataset.role='assistant';answer.textContent=saved.reply;document.querySelector('main').append(user,answer);};
 const saved=localStorage.getItem('recovery-response');if(saved)render(JSON.parse(saved));
 document.querySelector('button').onclick=()=>{const prompt=document.querySelector('textarea').value;window.recordSubmission('sent');localStorage.setItem('recovery-response',JSON.stringify({prompt,reply:${JSON.stringify(JSON.stringify(reply))}}));window.closeProviderPage();};
 </script>`;
 const transport=await setup(t,html,{manualLogin:true});transport.acceptAutomaticResponse=acceptsExpected;
 const progress=[],notifications=[];transport.onProgress=value=>progress.push(value);transport.notify=value=>notifications.push(value);
 const pending=transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected});
 let context;const loginUntil=Date.now()+2000;while((!context||!context.pages().length)&&Date.now()<loginUntil){context=transport.contexts.get(JSON.stringify([expected.sessionId,'chatgpt']));await new Promise(resolve=>setTimeout(resolve,5));}
 assert.ok(context?.pages().length,'login window opened');const readyUntil=Date.now()+2000;while(!notifications.some(value=>value.includes('Sign in to ChatGPT'))&&Date.now()<readyUntil)await new Promise(resolve=>setTimeout(resolve,5));assert.ok(notifications.some(value=>value.includes('Sign in to ChatGPT')),'login page finished loading');await context.pages()[0].close();
 const result=await pending;
 assert.deepEqual(parseReply(result),reply);assert.deepEqual(transport.submissions,['sent']);
 assert.ok(progress.some(value=>value.phase==='recovery'&&value.recoveryAttempt===1));
 assert.ok(progress.some(value=>value.responseFound&&value.responseValid===true));
 assert.ok(notifications.some(value=>value.includes('prompt will not be resent')));
});
test('a closed browser window is relaunched and the existing provider response is recovered',async t=>{
 const expected={sessionId:'recover-closed-browser',step:5},reply=protocolReply(expected.sessionId,expected.step,{summary:'Recovered after browser relaunch'});
 let savedResponse,launches=0;const submissions=[],notifications=[],progress=[];
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>
 const render=saved=>{const user=document.createElement('div');user.dataset.role='user';user.textContent=saved.prompt;const answer=document.createElement('div');answer.dataset.role='assistant';answer.textContent=saved.reply;document.querySelector('main').append(user,answer);};
 window.loadSavedResponse().then(saved=>{if(saved)render(saved);});
 document.querySelector('button').onclick=()=>{const prompt=document.querySelector('textarea').value;window.recordSubmission('sent');window.closeBrowserWithReply({prompt,reply:${JSON.stringify(JSON.stringify(reply))}});};
 </script>`;
 const launch=async()=>{
  launches++;const browser=await chromium.launch({headless:true}),newContext=browser.newContext.bind(browser);
  browser.newContext=async()=>{const context=await newContext();await context.exposeBinding('recordSubmission',(_source,text)=>submissions.push(text));await context.exposeBinding('loadSavedResponse',()=>savedResponse);await context.exposeBinding('closeBrowserWithReply',async(_source,value)=>{savedResponse=value;await browser.close();});await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));return context;};
  return browser;
 };
 const transport=new WebBrowser({chromium:{launch},notify:value=>notifications.push(value),onProgress:value=>progress.push(value),pollMs:10,responsePollMs:10,stableMs:25,readyMs:20,pageRecoveryDelayMs:20});
 transport.acceptAutomaticResponse=acceptsExpected;t.after(()=>transport.dispose());
 const pending=transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected});
 const key=JSON.stringify([expected.sessionId,'chatgpt']);let context,until=Date.now()+2000;
 while((!context||!context.pages().length)&&Date.now()<until){context=transport.contexts.get(key);await new Promise(resolve=>setTimeout(resolve,5));}
 assert.ok(context?.pages().length,'login window opened');
 until=Date.now()+2000;while(!notifications.some(value=>value.includes('Sign in to ChatGPT'))&&Date.now()<until)await new Promise(resolve=>setTimeout(resolve,5));
 assert.ok(notifications.some(value=>value.includes('Sign in to ChatGPT')),'login page finished loading');await context.pages()[0].close();
 const result=await pending;
 assert.deepEqual(parseReply(result),reply);assert.deepEqual(submissions,['sent']);assert.equal(launches,2);
 assert.ok(progress.some(value=>value.phase==='recovery'&&value.recoveryAttempt===1));
 assert.ok(notifications.some(value=>value.includes('Reopened ChatGPT to check the existing conversation')));
});
async function setup(t,html=fixture,{manualLogin=false}={}){
 const browser=await chromium.launch({headless:true});
 const transport=new WebBrowser({chromium:{launch:async()=>browser},pollMs:10,responsePollMs:10,stableMs:30,readyMs:30,consentWaitMs:100,consentSettleMs:30});
 transport.submissions=[];
 const newContext=browser.newContext.bind(browser);
 transport.genericDomScans=0;transport.genericDomScansAfterFinal=0;
 browser.newContext=async()=>{const context=await newContext();await context.exposeBinding('recordSubmission',(_source,text)=>transport.submissions.push(text));await context.exposeBinding('recordDomScan',(_source,afterFinal)=>{transport.genericDomScans++;if(afterFinal)transport.genericDomScansAfterFinal++;});await context.exposeBinding('closeProviderPage',source=>source.page.close());await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:html}));if(!manualLogin)context.once('page',page=>page.once('domcontentloaded',()=>setTimeout(()=>page.close(),10)));return context;};
 t.after(async()=>{await transport.dispose();await browser.close();});return transport;
}
async function openPicker(transport){const until=Date.now()+3000;while(!transport.requestResponseSelection()){if(Date.now()>until)assert.fail('Response review was not available');await new Promise(resolve=>setTimeout(resolve,5));}}
test('browser submits the complete prompt once and returns the new finished assistant reply',async t=>{
 const transport=await setup(t);const prompt=W.prompt([{role:'user',content:'Keep sessionId s and step 2'}]);
 const reply=await transport.complete('chatgpt',prompt,undefined,{timeoutMs:5000,sessionId:'chat-a'});
 assert.deepEqual(JSON.parse(reply),{sessionId:'s',step:2,action:'done'});
 const context=transport.contexts.get(JSON.stringify(['chat-a','chatgpt']));assert.deepEqual(transport.submissions,[prompt]);
 assert.equal(context.pages().length,0);
 await context.addCookies([{name:'session',value:'retained',url:'https://chatgpt.com'}]);
 // A new turn opens a fresh window in the same isolated context.
 await transport.complete('chatgpt',prompt,undefined,{timeoutMs:5000,sessionId:'chat-a'});
 assert.equal(context.pages().length,0);assert.equal(transport.contexts.size,1);
 assert.deepEqual(transport.submissions,[prompt,prompt]);
 assert.equal((await context.cookies('https://chatgpt.com')).find(c=>c.name==='session').value,'retained');
 await transport.complete('chatgpt',prompt,undefined,{timeoutMs:5000,sessionId:'chat-b'});
 assert.equal(transport.contexts.size,2);
});
test('cancellation closes the pending page and rejects concurrent submission',async t=>{
 const transport=await setup(t,'<textarea></textarea><button aria-label="Send">Send</button>');
 const abort=new AbortController();const pending=transport.complete('chatgpt','request',abort.signal,{timeoutMs:5000,sessionId:'chat-a'});
 await assert.rejects(transport.complete('gemini','other',undefined,{sessionId:'chat-a'}),/another model request/);
 while(!transport.contexts.get(JSON.stringify(['chat-a','chatgpt']))?.pages().length)await new Promise(resolve=>setTimeout(resolve,10));
 abort.abort();await assert.rejects(pending,/cancelled/);
 assert.equal(transport.busy,false);
});
test('pre-cancelled requests never launch a browser and unknown providers are rejected',async()=>{
 let launches=0;const transport=new WebBrowser({chromium:{launch:async()=>{launches++;}}});
 const abort=new AbortController();abort.abort();
 await assert.rejects(transport.complete('chatgpt','secret',abort.signal),/cancelled/);
 await assert.rejects(transport.complete('unknown','secret'),/Unknown/);assert.equal(launches,0);
});
test('missing browser reports actionable setup instead of a manual prompt',async()=>{
 const transport=new WebBrowser({chromium:{launch:async()=>{throw Error('not installed');}}});
 await assert.rejects(transport.complete('chatgpt','prompt',undefined,{sessionId:'chat-a'}),/Install Chrome\/Edge/);
 assert.equal(transport.busy,false);
});
test('timeout does not resend a submitted request',async t=>{
 const transport=await setup(t,'<textarea></textarea><button aria-label="Send" onclick="window.sent=(window.sent||0)+1;window.recordSubmission(\'request\')">Send</button>');
 await assert.rejects(transport.complete('chatgpt','request',undefined,{timeoutMs:1000,sessionId:'chat-a'}),/timed out/);
 assert.deepEqual(transport.submissions,['request']);assert.equal(transport.requestResponseSelection(),false);assert.equal(transport.busy,false);
});

test('closed browser is automatically reopened without confirmation',async t=>{
 const transport=await setup(t);
 let launches=0;
 transport.launch=async()=>{launches++;const browser=await chromium.launch({headless:true});const newContext=browser.newContext.bind(browser);browser.newContext=async()=>{const context=await newContext();await context.exposeBinding('recordSubmission',()=>{});await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:fixture}));context.once('page',page=>page.once('domcontentloaded',()=>setTimeout(()=>page.close(),10)));return context;};return browser;};
 await transport.complete('chatgpt','first',undefined,{timeoutMs:5000,sessionId:'reopen'});
 await transport.browser.close();
 const reply=await transport.complete('chatgpt','second',undefined,{timeoutMs:5000,sessionId:'reopen'});
 assert.equal(JSON.parse(reply).action,'done');assert.equal(launches,2);
 assert.equal(transport.contexts.size,1);
});

for(const provider of W.providers)test(provider.id+' accepts cookies and continues through welcome automatically',async t=>{
 const html=`<div role="dialog">Cookie preferences<button onclick="this.parentNode.remove();document.querySelector('#welcome').hidden=false">Accept all cookies</button></div><div id="welcome" role="dialog" hidden>Welcome!<button onclick="this.parentNode.remove();document.querySelector('textarea').disabled=false">Get started</button></div>`+fixture.replace('<textarea ','<textarea disabled ');
 const transport=await setup(t,html.replace('document.querySelector(\'button\').onclick','document.querySelector(\'button[aria-label="Send"]\').onclick'));
 // Provider-specific reply markup exercises the production selectors.
 const originalLaunch=transport.launch.bind(transport);
 transport.launch=async()=>{const browser=await originalLaunch();const create=browser.newContext.bind(browser);browser.newContext=async()=>{const context=await create();await context.addInitScript(({id})=>{
  new MutationObserver(()=>{for(const el of document.querySelectorAll('[data-message-author-role="assistant"]')){
   if(id==='gemini'&&el.tagName!=='MODEL-RESPONSE'){const replacement=document.createElement('model-response');replacement.innerHTML=el.innerHTML;for(const attr of el.attributes)replacement.setAttribute(attr.name,attr.value);el.replaceWith(replacement);}
   if(id==='claude')el.classList.add('font-claude-response');
   if(['copilot','grok','meta','mistral'].includes(id))el.dataset.testid='assistant-message';
   if(id==='copilot')el.dataset.content='ai-message';
   if(id==='deepseek')el.classList.add('ds-markdown');
   if(id==='kimi')el.classList.add('chat-content-item-assistant');
   if(id==='qwen')el.dataset.role='assistant';
  }}).observe(document,{subtree:true,childList:true});
 },{id:provider.id});return context;};return browser;};
 const reply=await transport.complete(provider.id,'automatic',undefined,{timeoutMs:5000,sessionId:'consent'});
 assert.equal(JSON.parse(reply).action,'done');assert.deepEqual(transport.submissions,['automatic']);
});
test('unrelated accept controls in conversation are never clicked',async t=>{
 const transport=await setup(t,fixture+'<article>Cookie advice<button onclick="window.recordSubmission(\'WRONG\')">Accept all cookies</button></article>');
 await transport.complete('chatgpt','safe',undefined,{timeoutMs:5000,sessionId:'safe'});
 assert.deepEqual(transport.submissions,['safe']);
});
test('delayed consent in an embedded frame is accepted before submission',async t=>{
 const consent=`<p>Cookie preferences</p><button onclick="parent.document.querySelector('textarea').disabled=false;this.remove()">Accept all</button>`;
 const html=fixture.replace('<textarea ','<textarea disabled ')+`<script>setTimeout(()=>{const frame=document.createElement('iframe');frame.srcdoc=${JSON.stringify(consent)};document.body.append(frame);},80)</script>`;
 const transport=await setup(t,html);
 assert.equal(JSON.parse(await transport.complete('chatgpt','framed',undefined,{timeoutMs:5000,sessionId:'frame'})).action,'done');
 assert.deepEqual(transport.submissions,['framed']);
});
test('consent appearing during generation is handled without resubmission',async t=>{
 const html=fixture.replace("setTimeout(()=>{const reply=",`setTimeout(()=>{const dialog=document.createElement('div');dialog.setAttribute('role','dialog');dialog.innerHTML='Cookie consent<button>Accept cookies</button>';dialog.querySelector('button').onclick=()=>{document.querySelector('main').lastChild.removeAttribute('data-is-streaming');dialog.remove();};document.body.append(dialog);},80);
 setTimeout(()=>{const reply=`).replace("reply.removeAttribute('data-is-streaming');",'');
 const transport=await setup(t,html);
 assert.equal(JSON.parse(await transport.complete('chatgpt','late consent',undefined,{timeoutMs:5000,sessionId:'late'})).action,'done');
 assert.deepEqual(transport.submissions,['late consent']);
});
test('disabled unrelated editors do not hide an editable composer',async t=>{
 const html=fixture.replaceAll("document.querySelector('textarea')", "document.querySelector('textarea:not(:disabled)')").replace('<textarea ', '<textarea disabled></textarea><textarea ');
 const transport=await setup(t,html);
 assert.equal(JSON.parse(await transport.complete('chatgpt','editable',undefined,{timeoutMs:5000,sessionId:'editable'})).action,'done');
});
test('send waits for provider readiness instead of falling back to Enter',async t=>{
 const html=fixture.replace('<button aria-label="Send">','<button disabled aria-label="Send">')+`<script>document.querySelector('textarea').addEventListener('input',()=>setTimeout(()=>document.querySelector('button').disabled=false,100));document.querySelector('textarea').addEventListener('keydown',event=>{if(event.key==='Enter')window.recordSubmission('WRONG ENTER');});</script>`;
 const transport=await setup(t,html);
 assert.equal(JSON.parse(await transport.complete('chatgpt','ready',undefined,{timeoutMs:5000,sessionId:'ready'})).action,'done');
 assert.deepEqual(transport.submissions,['ready']);
});
test('combined cookie and welcome dialogs continue automatically',async t=>{
 const html=`<div role="dialog">Welcome to Meta AI. We use essential cookies.<button onclick="this.parentNode.remove();document.querySelector('textarea').disabled=false">Continue</button></div>`+fixture.replace('<textarea ','<textarea disabled ').replace("document.querySelector('button').onclick","document.querySelector('button[aria-label=\"Send\"]').onclick");
 const transport=await setup(t,html);
 assert.equal(JSON.parse(await transport.complete('meta','welcome',undefined,{timeoutMs:5000,sessionId:'mixed'})).action,'done');
});
test('Copilot recognized origin redirect still submits exactly once',async t=>{
 const transport=await setup(t,fixture.replace('data-message-author-role="assistant"','data-content="ai-message"').replaceAll('data-message-author-role="assistant"','data-content="ai-message"'));
 const launch=transport.launch.bind(transport);transport.launch=async()=>{const browser=await launch(),create=browser.newContext.bind(browser);browser.newContext=async()=>{const context=await create();await context.route('https://copilot.microsoft.com/**',route=>route.fulfill({contentType:'text/html',body:'<script>location.replace("https://copilot.com/")</script>'}));return context;};return browser;};
 assert.equal(JSON.parse(await transport.complete('copilot','redirect',undefined,{timeoutMs:5000,sessionId:'redirect'})).action,'done');
 assert.deepEqual(transport.submissions,['redirect']);
});
test('Gemini reply excludes the assistant accessibility heading',async t=>{
 const html=`<textarea></textarea><button aria-label="Send" onclick="document.querySelector('main').innerHTML='<model-response><h2>Gemini said</h2><div class=markdown>OK</div></model-response>'">Send</button><main></main>`;
 const transport=await setup(t,html);
 assert.equal(await transport.complete('gemini','reply OK',undefined,{timeoutMs:5000,sessionId:'gemini-text'}),'OK');
});
test('Grok never returns the user message accessibility heading as an answer',async t=>{
 const html=`<textarea></textarea><button aria-label="Send" onclick="document.querySelector('main').innerHTML='<div class=message-bubble data-testid=user-message><h2 dir=auto>You</h2><p>user prompt</p></div>';setTimeout(()=>{document.querySelector('main').innerHTML+='<div data-testid=assistant-message>OK</div>';},150)">Send</button><main></main>`;
 const transport=await setup(t,html);
 assert.equal(await transport.complete('grok','user prompt',undefined,{timeoutMs:5000,sessionId:'grok-user'}),'OK');
});
test('Qwen cookie sections and reactive send controls are handled automatically',async t=>{
 const html=`<section class="index-module__cookie-confirm___example" aria-labelledby="cookie-notice-title"><h2 id="cookie-notice-title">Cookie Notice</h2><button onclick="this.parentNode.remove()">Accept all cookies</button></section><textarea></textarea><main></main><script>document.querySelector('textarea').oninput=()=>setTimeout(()=>{if(document.querySelector('[aria-label=Send]'))return;const button=document.createElement('div');button.textContent='Send';button.setAttribute('role','button');button.setAttribute('aria-label','Send');button.onclick=()=>{window.recordSubmission(document.querySelector('textarea').value);document.querySelector('main').innerHTML='<div data-role=assistant>OK</div>';};document.body.append(button);},5);</script>`;
 const transport=await setup(t,html);
 assert.equal(await transport.complete('qwen','reactive',undefined,{timeoutMs:5000,sessionId:'qwen-reactive'}),'OK');
 assert.deepEqual(transport.submissions,['reactive']);
});
test('suite Node bridge runs the real browser transport over JSON lines',async t=>{
 const fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path'),{spawn}=require('node:child_process'),readline=require('node:readline');
 const dir=await fs.mkdtemp(path.join(os.tmpdir(),'suite-web-bridge-'));
 const preload=path.join(dir,'preload.cjs');
 await fs.writeFile(preload,`const {chromium}=require(${JSON.stringify(require.resolve('playwright'))});const launch=chromium.launch.bind(chromium);chromium.launch=async options=>{const browser=await launch({...options,channel:undefined,headless:true}),create=browser.newContext.bind(browser);browser.newContext=async()=>{const context=await create();await context.exposeBinding('recordSubmission',()=>{});await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:${JSON.stringify(fixture)}}));context.once('page',page=>page.once('domcontentloaded',()=>setTimeout(()=>page.close(),10)));return context;};return browser;};`);
 const child=spawn(process.execPath,['--require',preload,path.resolve(__dirname,'../src/web-browser-bridge.cjs')],{stdio:['pipe','pipe','pipe']});
 const lines=readline.createInterface({input:child.stdout});let stderr='';child.stderr.on('data',chunk=>stderr+=chunk);
 const exited=new Promise(resolve=>child.once('exit',resolve));
 t.after(async()=>{child.stdin.end();const timeout=setTimeout(()=>child.kill('SIGKILL'),5000);await exited;clearTimeout(timeout);lines.close();await fs.rm(dir,{recursive:true,force:true});});
 const result=new Promise((resolve,reject)=>{const timer=setTimeout(()=>reject(Error('Bridge reply timed out: '+stderr)),12000);lines.once('line',line=>{clearTimeout(timer);resolve(JSON.parse(line));});child.once('error',reject);});
 child.stdin.write(JSON.stringify({op:'complete',id:'ipc-request',provider:'chatgpt',sessionId:'suite-chat',messages:[{role:'user',content:'hello'}],timeoutMs:8000})+'\n');
 const reply=await result;assert.equal(reply.id,'ipc-request');assert.equal(JSON.parse(reply.text).action,'done');
});
test('delayed consent is accepted even when the composer was editable first',async t=>{
 const html=fixture.replace("window.submissions=[];",`window.submissions=[];window.consent=false;setTimeout(()=>{const panel=document.createElement('section');panel.setAttribute('aria-labelledby','cookie-title');panel.innerHTML='<h2 id="cookie-title">Cookie preferences</h2><button>Accept all cookies</button>';panel.querySelector('button').onclick=()=>{window.consent=true;panel.remove();};document.body.append(panel);},15);`).replace(" submissions.push("," if(!window.consent){window.recordSubmission('BEFORE CONSENT');return;}submissions.push(");
 const transport=await setup(t,html);
 assert.equal(JSON.parse(await transport.complete('chatgpt','after consent',undefined,{timeoutMs:5000,sessionId:'settled'})).action,'done');
 assert.deepEqual(transport.submissions,['after consent']);
});
test('consent after filling can replace the editor without losing the request',async t=>{
 const html=fixture+`<script>let shown=false;document.querySelector('textarea').addEventListener('input',()=>{if(shown)return;shown=true;const panel=document.createElement('div');panel.setAttribute('role','dialog');panel.innerHTML='Cookie preferences<button>Accept all cookies</button>';panel.querySelector('button').onclick=()=>{const editor=document.createElement('textarea');document.querySelector('textarea').replaceWith(editor);panel.remove();};document.body.append(panel);});</script>`;
 const transport=await setup(t,html);
 assert.equal(JSON.parse(await transport.complete('chatgpt','retained prompt',undefined,{timeoutMs:5000,sessionId:'replaced'})).action,'done');
 assert.deepEqual(transport.submissions,['retained prompt']);
});
test('cancellation while launching rejects promptly and closes the late browser',async()=>{
 let resolveLaunch,closed=0,launched=0;
 const launch=new Promise(resolve=>resolveLaunch=resolve);
 const transport=new WebBrowser({chromium:{launch:()=>{launched++;return launch;}}});
 const controller=new AbortController();
 const result=transport.complete('chatgpt','request',controller.signal,{sessionId:'launching'});
 controller.abort();
 await assert.rejects(result,/cancelled/);
 assert.equal(transport.busy,false);assert.equal(launched,1);
 resolveLaunch({close:async()=>closed++});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(closed,1);assert.equal(transport.browser,undefined);
 await transport.dispose();
});
test('Qwen waits for late consent and its reload before submitting',async t=>{
 const initial=fixture.replace(" submissions.push("," window.recordSubmission('BEFORE CONSENT');return;submissions.push(")+`<script>setTimeout(()=>{const panel=document.createElement('section');panel.setAttribute('aria-labelledby','cookie-title');panel.innerHTML='<h2 id="cookie-title">Cookie preferences</h2><button>Accept all cookies</button>';panel.querySelector('button').onclick=()=>setTimeout(()=>location.assign('?consented=1'),20);document.body.append(panel);},65);</script>`;
 const consented=fixture.replaceAll('data-message-author-role="assistant"','data-role="assistant"');
 const transport=await setup(t,initial),launch=transport.launch.bind(transport);
 transport.launch=async()=>{const browser=await launch(),create=browser.newContext.bind(browser);browser.newContext=async()=>{const context=await create();await context.route('**/*',route=>route.fulfill({contentType:'text/html',body:route.request().url().includes('?consented=1')?consented:initial}));return context;};return browser;};
 assert.equal(JSON.parse(await transport.complete('qwen','after delayed consent',undefined,{timeoutMs:5000,sessionId:'qwen-ready'})).action,'done');
 assert.deepEqual(transport.submissions,['after delayed consent']);
});

test('first provider window allows login without entering or sending a prompt',async t=>{
 const transport=await setup(t,fixture,{manualLogin:true});
 const pending=transport.complete('chatgpt','private prompt',undefined,{timeoutMs:5000,sessionId:'login-only'});
 while(!transport.contexts.get(JSON.stringify(['login-only','chatgpt']))?.pages().length)await new Promise(resolve=>setTimeout(resolve,10));
 const context=transport.contexts.get(JSON.stringify(['login-only','chatgpt']));
 const page=context.pages()[0];await page.waitForLoadState('domcontentloaded');
 await new Promise(resolve=>setTimeout(resolve,100));
 assert.equal(await page.locator('textarea').inputValue(),'');
 assert.deepEqual(transport.submissions,[]);
 await context.addCookies([{name:'login',value:'retained',url:'https://chatgpt.com'}]);
 await page.close();
 assert.equal(JSON.parse(await pending).action,'done');
 assert.equal((await context.cookies('https://chatgpt.com')).find(c=>c.name==='login').value,'retained');
 assert.equal(context.loginReady,true);
 await transport.complete('chatgpt','next turn',undefined,{timeoutMs:5000,sessionId:'login-only'});
 assert.deepEqual(transport.submissions,['private prompt','next turn']);
});

test('cancelling the login window never submits the pending prompt',async t=>{
 const transport=await setup(t,fixture,{manualLogin:true});
 const controller=new AbortController();
 const pending=transport.complete('chatgpt','never sent',controller.signal,{timeoutMs:5000,sessionId:'cancel-login'});
 while(!transport.contexts.get(JSON.stringify(['cancel-login','chatgpt']))?.pages().length)await new Promise(resolve=>setTimeout(resolve,10));
 const context=transport.contexts.get(JSON.stringify(['cancel-login','chatgpt']));
 await context.pages()[0].waitForLoadState('domcontentloaded');
 controller.abort();await assert.rejects(pending,/cancelled/);
 assert.deepEqual(transport.submissions,[]);assert.notEqual(context.loginReady,true);
 assert.equal(context.pages().length,0);assert.equal(transport.busy,false);
});

for(const markup of ['data-turn="assistant"','data-testid="agent-turn"'])test('ChatGPT turn layout '+markup+' returns JSON without action labels',async t=>{
 const answer=JSON.stringify({sessionId:'s',step:2,action:{tool:'list_files',args:{limit:100}}});
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main><article data-turn="user"><div class="markdown">user text</div></article></main><script>
 document.querySelector('button').onclick=()=>{window.recordSubmission(document.querySelector('textarea').value);const turn=document.createElement('article');turn.setAttribute(${JSON.stringify(markup.split('=')[0])},'assistant');${markup.startsWith('data-testid')?"turn.setAttribute('data-testid','agent-turn');":''}turn.innerHTML='<h2>ChatGPT said</h2><div class="markdown"></div><button>Copy</button>';turn.querySelector('.markdown').textContent=${JSON.stringify(answer)};document.querySelector('main').append(turn);};</script>`;
 const transport=await setup(t,html);
 assert.equal(await transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:'turn-layout'}),answer);
 assert.deepEqual(transport.submissions,['inspect']);
});

test('a detached consent frame cannot discard the provider reply',async t=>{
 const transport=await setup(t),launch=transport.launch.bind(transport);
 let staleReads=0;
 transport.launch=async()=>{const browser=await launch(),create=browser.newContext.bind(browser);browser.newContext=async()=>{
  const context=await create();context.on('page',page=>{const frames=page.frames.bind(page);page.frames=()=>[...frames(),{
   isDetached:()=>true,
   locator:()=>({all:async()=>{staleReads++;throw Error('locator.all: Target page, context or browser has been closed');}})
  }];});return context;
 };return browser;};
 assert.equal(JSON.parse(await transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:'detached-frame'})).action,'done');
 assert.ok(staleReads>0);assert.deepEqual(transport.submissions,['inspect']);
});

for(const provider of W.providers)test(provider.id+' accepts a valid detected response automatically with review disabled',async t=>{
 const expected={sessionId:'s',step:2},answer=JSON.stringify(protocolReply('s',2,{status:'act',action:{tool:'list_files',args:{limit:100}},plan:'Inspect files'}));
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>
 document.querySelector('button').onclick=()=>{window.recordSubmission(document.querySelector('textarea').value);const user=document.createElement('div');user.dataset.role='user';user.textContent=document.querySelector('textarea').value;const block=document.createElement('div');block.dataset.role='assistant';block.textContent=${JSON.stringify(answer)};document.querySelector('main').append(user,block);};</script>`;
 const transport=await setup(t,html);let selections=0;
 transport.acceptAutomaticResponse=acceptsExpected;transport.selectResponse=async()=>{selections++;return answer;};
 const result=await transport.complete(provider.id,'inspect',undefined,{timeoutMs:5000,sessionId:'automatic-'+provider.id,expectedResponse:expected});
 assert.equal(JSON.stringify(parseReply(result)),answer);assert.equal(selections,0);assert.deepEqual(transport.submissions,['inspect']);
});

test('review-disabled requests reject picker opening even when recovery is requested explicitly',async t=>{
 const transport=await setup(t,'<textarea></textarea><button aria-label="Send" onclick="window.recordSubmission(\'once\')">Send</button><main></main>');let selections=0;
 transport.selectResponse=async()=>{selections++;};
 const abort=new AbortController(),pending=transport.complete('chatgpt','inspect',abort.signal,{timeoutMs:5000,sessionId:'review-disabled'});
 while(!transport.submissions.length)await new Promise(resolve=>setTimeout(resolve,5));
 await new Promise(resolve=>setTimeout(resolve,100));assert.equal(transport.requestResponseSelection(),false);assert.equal(selections,0);
 abort.abort();await assert.rejects(pending,/cancelled/);assert.deepEqual(transport.submissions,['once']);
});

test('automatic collection handles reused assistant nodes and excludes hidden and user replies',async t=>{
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main><div data-role="assistant">stale</div></main><script>
 document.querySelector('button').onclick=()=>{window.recordSubmission(document.querySelector('textarea').value);document.querySelector('[data-role=assistant]').textContent='fresh';document.querySelector('main').insertAdjacentHTML('beforeend','<div data-role="user"><div data-role="assistant">WRONG USER</div></div><div data-role="assistant" hidden>WRONG HIDDEN</div>');};</script>`;
 const transport=await setup(t,html);
 assert.equal(await transport.complete('meta','inspect',undefined,{timeoutMs:5000,sessionId:'reused'}),'fresh');
});

test('Claude streaming nodes remain readable when the streaming attribute disappears',async t=>{
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>
 document.querySelector('button').onclick=()=>{const answer=document.createElement('div');answer.dataset.isStreaming='true';answer.textContent='partial';document.querySelector('main').append(answer);setTimeout(()=>{answer.textContent='complete';answer.removeAttribute('data-is-streaming');},150);};</script>`;
 const transport=await setup(t,html);
 assert.equal(await transport.complete('claude','inspect',undefined,{timeoutMs:5000,sessionId:'streaming'}),'complete');
});

test('unchanged historical replies cannot complete the new request',async t=>{
 const transport=await setup(t,'<textarea></textarea><button aria-label="Send">Send</button><main><div data-role="assistant">stale answer</div></main>');
 await assert.rejects(transport.complete('meta','inspect',undefined,{timeoutMs:1000,sessionId:'unchanged'}),/timed out/);
 assert.equal(transport.requestResponseSelection(),false);
});

test('moving an unchanged historical assistant block below the request is not treated as a new reply',async t=>{
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main><div data-role="assistant"><pre>{"sessionId":"old","step":1,"status":"done","plan":"old","action":null,"summary":"historical"}</pre></div></main><script>
 document.querySelector('button').onclick=()=>{const old=document.querySelector('[data-role=assistant]');const user=document.createElement('div');user.dataset.role='user';user.textContent=document.querySelector('textarea').value;document.querySelector('main').append(user);document.querySelector('main').append(old);};</script>`;
 const transport=await setup(t,html);
 await assert.rejects(transport.complete('chatgpt','inspect',undefined,{timeoutMs:1000,sessionId:'dom-baseline',expectedResponse:{sessionId:'new',step:2}}),/timed out/);
 assert.equal(transport.requestResponseSelection(),false);
});

test('explicit response review survives the automatic deadline and refresh reads new content',async t=>{
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>document.querySelector('button').onclick=()=>{window.recordSubmission('once');setTimeout(()=>{const pre=document.createElement('div');pre.dataset.role='assistant';pre.textContent='late answer';document.querySelector('main').append(pre);},1050);};</script>`;
 const transport=await setup(t,html);
 transport.selectResponse=async({readCandidates,signal})=>{
  assert.ok(!(await readCandidates()).some(candidate=>candidate.text==='late answer'));
  await new Promise(resolve=>setTimeout(resolve,1150));
  assert.equal(signal.aborted,false);
  const candidate=(await readCandidates()).find(candidate=>candidate.text==='late answer');assert.ok(candidate);return candidate.text;
 };
 const pending=transport.complete('chatgpt','inspect',undefined,{timeoutMs:1000,sessionId:'deadline',reviewResponse:true});await openPicker(transport);
 assert.equal(await pending,'late answer');
 assert.deepEqual(transport.submissions,['once']);
});

test('slow web replies report progress and complete after the configured timeout without resubmitting',async t=>{
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>
 document.querySelector('button').onclick=()=>{window.recordSubmission('once');const user=document.createElement('div');user.dataset.role='user';user.textContent=document.querySelector('textarea').value;document.querySelector('main').append(user);const busy=document.createElement('button');busy.setAttribute('aria-label','Stop generating');document.querySelector('main').append(busy);setTimeout(()=>{busy.remove();const answer=document.createElement('div');answer.dataset.role='assistant';answer.textContent='Slow response completed';document.querySelector('main').append(answer);},1120);};</script>`;
 const transport=await setup(t,html);transport.progressIntervalMs=20;const progress=[];
 transport.onProgress=value=>progress.push(value);
 let selections=0;transport.selectResponse=async()=>{selections++;};
 assert.equal(await transport.complete('chatgpt','inspect',undefined,{timeoutMs:1000,sessionId:'slow'}),'Slow response completed');
 assert.ok(progress.some(value=>value.generating));assert.ok(progress.some(value=>value.overdue));assert.equal(selections,0);assert.deepEqual(transport.submissions,['once']);
});

test('enabled response review waits for selection of the detected valid reply',async t=>{
 const transport=await setup(t);transport.acceptAutomaticResponse=()=>true;let pickerSignal,selectedText='';
 transport.selectResponse=async({signal,readCandidates})=>{pickerSignal=signal;const values=await readCandidates();selectedText=values.find(value=>value.text.includes('"action"'))?.text;return selectedText;};
 const result=await transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:'reviewed-response',reviewResponse:true});
 assert.equal(JSON.parse(result).action,'done');assert.ok(pickerSignal.aborted);assert.ok(selectedText.includes('"action"'));
 assert.equal(transport.requestResponseSelection(),false);
});

test('Stop cancels response selection and ignores a late selected snapshot',async t=>{
 const transport=await setup(t,'<textarea></textarea><button aria-label="Send">Send</button><main><pre>candidate</pre></main>');
 let pickerSignal,resolveSelection;
 transport.selectResponse=async({signal,readCandidates})=>{pickerSignal=signal;await readCandidates();return new Promise(resolve=>resolveSelection=resolve);};
 const abort=new AbortController(),pending=transport.complete('chatgpt','inspect',abort.signal,{timeoutMs:5000,sessionId:'stop-picker',reviewResponse:true});
 await openPicker(transport);const until=Date.now()+3000;while(!resolveSelection){if(Date.now()>until)assert.fail('Picker did not finish reading candidates');await new Promise(resolve=>setTimeout(resolve,10));}
 abort.abort();await assert.rejects(pending,/cancelled/);assert.ok(pickerSignal.aborted);
 resolveSelection('candidate');await new Promise(resolve=>setImmediate(resolve));assert.equal(transport.busy,false);
 assert.equal(transport.contexts.values().next().value.pages().length,0);
});

test('closing the request page recovers the browser and continues response review without resubmitting',async t=>{
 const transport=await setup(t,'<textarea></textarea><button aria-label="Send">Send</button><main></main><script>document.querySelector("button").onclick=()=>window.recordSubmission(document.querySelector("textarea").value);</script>');transport.fallbackMs=0;
 const pickerSignals=[];transport.selectResponse=async({signal})=>{pickerSignals.push(signal);return new Promise(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));};
 const progress=[],pendingAbort=new AbortController();transport.onProgress=value=>progress.push(value);
 const pending=transport.complete('chatgpt','inspect',pendingAbort.signal,{timeoutMs:5000,sessionId:'close-picker',reviewResponse:true});
 await openPicker(transport);const until=Date.now()+3000;while(!pickerSignals.length){if(Date.now()>until)assert.fail('Picker callback did not start');await new Promise(resolve=>setTimeout(resolve,10));}
 const context=transport.contexts.values().next().value,closedPage=context.providerPage;await closedPage.close();
 const recoveredUntil=Date.now()+3000;while((context.providerPage===closedPage||pickerSignals.length<2)&&Date.now()<recoveredUntil)await new Promise(resolve=>setTimeout(resolve,10));
 assert.notEqual(context.providerPage,closedPage);assert.ok(pickerSignals.length>=2);assert.ok(pickerSignals[0].aborted);
 assert.ok(progress.some(value=>value.phase==='recovery'));
 pendingAbort.abort();await assert.rejects(pending,/cancelled/);
});

test('a response callback cannot inject text absent from browser snapshots',async t=>{
 const transport=await setup(t,'<textarea></textarea><button aria-label="Send">Send</button>');
 transport.selectResponse=async()=> 'not browser content';
 const pending=transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:'invalid-selection',reviewResponse:true});await openPicker(transport);
 await assert.rejects(pending,/browser content snapshots/);
});

test('automatic replies and manual candidates remain available inside open shadow DOM',async t=>{
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>document.querySelector('button').onclick=()=>{const host=document.createElement('section');document.querySelector('main').append(host);host.attachShadow({mode:'open'}).innerHTML='<div data-role="assistant"><pre>shadow answer</pre></div>';};</script>`;
 const transport=await setup(t,html);
 assert.equal(await transport.complete('copilot','inspect',undefined,{timeoutMs:5000,sessionId:'shadow-auto'}),'shadow answer');
 const fallback=await setup(t,html.replace('data-role="assistant"','data-custom="answer"'));
 fallback.selectResponse=async({readCandidates})=>{const values=await readCandidates();return values.find(value=>value.text==='shadow answer').text;};
 const manual=fallback.complete('copilot','inspect',undefined,{timeoutMs:5000,sessionId:'shadow-manual',reviewResponse:true});await openPicker(fallback);
 assert.equal(await manual,'shadow answer');
});

for(const [provider,url]of [['copilot','https://m365.cloud.microsoft/'],['kimi','https://www.kimi.com/']])test(provider+' accepts its official alternate chat origin',async t=>{
 const transport=await setup(t),launch=transport.launch.bind(transport);
 transport.launch=async()=>{const browser=await launch(),create=browser.newContext.bind(browser);browser.newContext=async()=>{const context=await create();await context.route(W.provider(provider).url+'/**',route=>route.fulfill({contentType:'text/html',body:`<script>location.replace(${JSON.stringify(url)})</script>`}));return context;};return browser;};
 assert.equal(JSON.parse(await transport.complete(provider,'inspect',undefined,{timeoutMs:5000,sessionId:'official-origin'})).action,'done');
});

test('review candidates omit cross-origin frames and editor values, but include provider frames and browser selection',async t=>{
 const html=`<textarea>private editor</textarea><input type="password" value="private password"><button aria-label="Send">Send</button><main><pre>selected response</pre></main><iframe src="https://unrelated.example/"></iframe><iframe src="https://chatgpt.com/frame"></iframe><script>document.querySelector('button').onclick=()=>{const range=document.createRange();range.selectNodeContents(document.querySelector('pre'));window.getSelection().removeAllRanges();window.getSelection().addRange(range);};</script>`;
 const transport=await setup(t,html),launch=transport.launch.bind(transport);
 transport.launch=async()=>{const browser=await launch(),create=browser.newContext.bind(browser);browser.newContext=async()=>{const context=await create();await context.route('https://unrelated.example/**',route=>route.fulfill({contentType:'text/html',body:'<pre>unrelated frame</pre>'}));await context.route('https://chatgpt.com/frame',route=>route.fulfill({contentType:'text/html',body:'<pre>provider frame</pre>'}));return context;};return browser;};
 transport.selectResponse=async({readCandidates})=>{
  const values=await readCandidates();assert.ok(values.some(value=>value.label==='Browser selection'&&value.text==='selected response'));
  assert.ok(values.some(value=>value.text==='provider frame'));assert.ok(!values.some(value=>/private password|private editor|unrelated frame/.test(value.text)));
  return values.find(value=>value.label==='Browser selection').text;
 };
 const pending=transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:'frames',reviewResponse:true});await openPicker(transport);
 assert.equal(await pending,'selected response');
});

test('automatic capture accepts a fresh schema-valid answer from an unmarked provider frame',async t=>{
 const expected={sessionId:'provider-frame-answer',step:4},reply=protocolReply(expected.sessionId,expected.step,{summary:'Captured from the provider frame'});
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><iframe src="about:blank"></iframe><script>document.querySelector('button').onclick=()=>{window.recordSubmission('sent');const user=document.createElement('div');user.dataset.role='user';user.textContent=document.querySelector('textarea').value;document.querySelector('main').append(user);document.querySelector('iframe').src='https://chatgpt.com/frame?answer=ready';};</script>`;
 const transport=await setup(t,html),launch=transport.launch.bind(transport);transport.acceptAutomaticResponse=acceptsExpected;
 transport.launch=async()=>{const browser=await launch(),create=browser.newContext.bind(browser);browser.newContext=async()=>{const context=await create();await context.route('https://chatgpt.com/frame**',route=>route.fulfill({contentType:'text/html',body:'<main>'+JSON.stringify(reply)+'</main>'}));return context;};return browser;};
 assert.deepEqual(parseReply(await transport.complete('chatgpt','inspect the frame',undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected})),reply);
 assert.deepEqual(transport.submissions,['sent']);
});

test('automatic capture scans every visible element for a new response above the prompt',async t=>{
 const expected={sessionId:'all-visible-elements',step:6};
 const oldReply=protocolReply(expected.sessionId,expected.step,{summary:'Already visible before submission'});
 const newReply=protocolReply(expected.sessionId,expected.step,{summary:'Found in an unmarked element above the prompt'});
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main><div><span>${JSON.stringify(oldReply)}</span></div></main><script>document.querySelector('button').onclick=()=>{window.recordSubmission('sent');const user=document.createElement('div');user.dataset.role='user';user.textContent=document.querySelector('textarea').value;const answer=document.createElement('div');answer.innerHTML='<section><span></span></section>';answer.querySelector('span').textContent=${JSON.stringify(JSON.stringify(newReply))};document.querySelector('main').insertBefore(answer,document.querySelector('main').firstChild);document.querySelector('main').append(user);};</script>`;
 const transport=await setup(t,html);transport.acceptAutomaticResponse=acceptsExpected;
 const captured=await transport.complete('chatgpt','inspect every visible element',undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected});
 assert.deepEqual(parseReply(captured),newReply);assert.deepEqual(transport.submissions,['sent']);
});

test('all-visible scan excludes user messages, hidden DOM, and editable values',async t=>{
 const browser=await chromium.launch({headless:true}),context=await browser.newContext(),page=await context.newPage();
 t.after(async()=>{await browser.close();});
 const expected={sessionId:'visible-scan-safety',step:3};
 const text=summary=>JSON.stringify(protocolReply(expected.sessionId,expected.step,{summary}));
 await page.setContent(`<main><div data-role="user">${text('user supplied object')}</div><div hidden>${text('hidden object')}</div><div aria-hidden="true">${text('aria hidden object')}</div><textarea>${text('editable value')}</textarea><div class="answer"><span>${text('visible model answer')}</span></div></main>`);
 const values=await scanVisibleElements(page,url=>url==='about:blank',expected,'user prompt');
 assert.ok(values.some(value=>value.text.includes('visible model answer')));
 assert.ok(!values.some(value=>/user supplied object|hidden object|editable value/.test(value.text)));
});

test('response template detector favors response blocks over whole-page candidates',async t=>{
 const {detectResponseTemplate}=require('../src/web-response.cjs');
 const wholePage={label:'Visible page',text:'page '.repeat(500),templateScore:-10,reference:{version:1,origin:'https://chatgpt.com',selector:'body'}};
 const response={label:'Answer block',text:'{"status":"done"}',templateScore:140,reference:{version:1,origin:'https://chatgpt.com',selector:'.answer'}};
 assert.equal(detectResponseTemplate([wholePage,response]),response);
 assert.equal(detectResponseTemplate([{...response,truncated:true}]),undefined);
});

test('automatic capture extracts a fenced current protocol reply from provider-added prose',async t=>{
 const expected={sessionId:'fenced-session',step:7},reply=protocolReply(expected.sessionId,expected.step,{summary:'Current answer'});
 const wrapped='The answer is ready.\n```json\n'+JSON.stringify(reply)+'\n```\nLet me know if you need anything else.';
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>document.querySelector('button').onclick=()=>{window.recordSubmission('sent');const user=document.createElement('div');user.dataset.role='user';user.textContent=document.querySelector('textarea').value;document.querySelector('main').append(user);const node=document.createElement('div');node.dataset.role='assistant';node.textContent=${JSON.stringify(wrapped)};document.querySelector('main').append(node);};</script>`;
 const transport=await setup(t,html);transport.acceptAutomaticResponse=acceptsExpected;
 const result=await transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected});
 assert.deepEqual(parseReply(result),reply);assert.deepEqual(transport.submissions,['sent']);
});

test('automatic capture ignores a valid result above the request and auto-selects the one below it',async t=>{
 const expected={sessionId:'position-session',step:9},above=protocolReply(expected.sessionId,expected.step,{summary:'Stale result above request'}),below=protocolReply(expected.sessionId,expected.step,{summary:'Fresh result below request'});
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>document.querySelector('button').onclick=()=>{window.recordSubmission('sent');const add=value=>{const node=document.createElement('div');node.dataset.role='assistant';node.textContent=JSON.stringify(value);document.querySelector('main').append(node);};add(${JSON.stringify(above)});const user=document.createElement('div');user.dataset.role='user';user.innerHTML='<h2>You</h2><p></p>';user.querySelector('p').textContent=document.querySelector('textarea').value;document.querySelector('main').append(user);setTimeout(()=>add(${JSON.stringify(below)}),140);};</script>`;
 const transport=await setup(t,html);transport.acceptAutomaticResponse=acceptsExpected;transport.genericReadMs=20;transport.fallbackMs=20;transport.stableMs=250;
 let pickerOpened=0;transport.selectResponse=async()=>{pickerOpened++;};
 const result=await transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected});
 assert.deepEqual(parseReply(result),below);assert.equal(pickerOpened,0);assert.deepEqual(transport.submissions,['sent']);
});

test('selector fallback auto-picks only changed assistant content with balanced JSON',async t=>{
 const expected={sessionId:'fallback-session',step:3},reply=protocolReply(expected.sessionId,expected.step,{summary:'Braces { } and an escaped quote \\" stay in text'});
 const prose='Provider note: '+JSON.stringify(reply)+' — end of message.';
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>document.querySelector('button').onclick=()=>{window.recordSubmission('sent');const user=document.createElement('div');user.dataset.role='user';user.textContent=document.querySelector('textarea').value;document.querySelector('main').append(user);setTimeout(()=>{const section=document.createElement('section');section.className='segment-assistant';const body=document.createElement('div');body.className='markdown';body.textContent=${JSON.stringify(prose)};section.append(body);document.querySelector('main').append(section);},60);};</script>`;
 const transport=await setup(t,html);transport.acceptAutomaticResponse=acceptsExpected;transport.genericReadMs=20;transport.fallbackMs=10000;
 const result=await transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected});
 assert.deepEqual(parseReply(result),reply);assert.deepEqual(transport.submissions,['sent']);
});

test('new unmarked response JSON below the submitted prompt is detected automatically',async t=>{
 const expected={sessionId:'manual-session',step:2},reply=protocolReply(expected.sessionId,expected.step),serialized=JSON.stringify(reply);
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>document.querySelector('button').onclick=()=>{window.recordSubmission('sent');const user=document.createElement('div');user.dataset.role='user';user.textContent=document.querySelector('textarea').value;document.querySelector('main').append(user);const node=document.createElement('pre');node.textContent=${JSON.stringify(serialized)};document.querySelector('main').append(node);};</script>`;
 const transport=await setup(t,html);transport.acceptAutomaticResponse=acceptsExpected;transport.genericReadMs=20;transport.fallbackMs=20;
 const result=await transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:expected.sessionId,expectedResponse:expected});
 assert.deepEqual(parseReply(result),reply);assert.deepEqual(transport.submissions,['sent']);
});

test('live and screenshot element selectors reject inputs and validate screenshot coordinates',async t=>{
 const page=await chromium.launch({headless:true});
 try{
  const browser=page,context=await browser.newContext(),tab=await context.newPage();
  await tab.setContent('<main><div class="answer">answer text</div><input value="secret"></main>');
  const {pickBrowserElementAt}=require('../src/web-response.cjs');
  await assert.rejects(pickBrowserElementAt(tab,2,.5),/Invalid screenshot selection coordinates/);
  const answerPoint=await tab.evaluate(()=>{const r=document.querySelector('.answer').getBoundingClientRect();return {x:(r.x+r.width/2)/innerWidth,y:(r.y+r.height/2)/innerHeight};});
  const selected=await pickBrowserElementAt(tab,answerPoint.x,answerPoint.y);assert.equal(selected.text,'answer text');assert.match(selected.reference.selector,/answer/);
  await tab.evaluate(()=>{const input=document.querySelector('input');input.scrollIntoView();});
  const input=await tab.evaluate(()=>{const r=document.querySelector('input').getBoundingClientRect();return {x:(r.x+r.width/2)/innerWidth,y:(r.y+r.height/2)/innerHeight};});
  assert.equal(await pickBrowserElementAt(tab,input.x,input.y),null);
 }finally{await page.close();}
});

test('enabled response review can select a valid code block from a reply with page labels',async t=>{
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>document.querySelector('button').onclick=()=>{const reply=document.createElement('div');reply.dataset.role='assistant';reply.innerHTML='<h2>Model response</h2><pre>{"status":"done"}</pre><p>Footer label</p>';document.querySelector('main').append(reply);};</script>`;
 const transport=await setup(t,html);transport.fallbackMs=10000;
 transport.acceptAutomaticResponse=text=>typeof require('../src/provider.cjs').parseReply(text)==='object';
 transport.selectResponse=async({readCandidates})=>{const values=await readCandidates();return values.find(value=>value.label==='Code block').text;};
 const pending=transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:'invalid-auto',reviewResponse:true});
 assert.equal(await pending,'{"status":"done"}');
});

test('dismissing recovery after the deadline keeps waiting for the existing request',async t=>{
 const html=fixture.replace('},60);','},1400);');
 const transport=await setup(t,html);
 let selections=0;
 transport.selectResponse=async()=>{selections++;await new Promise(resolve=>setTimeout(resolve,100));};
 assert.equal(JSON.parse(await transport.complete('chatgpt','inspect',undefined,{timeoutMs:1000,sessionId:'dismiss-deadline',reviewResponse:true})).action,'done');
 assert.equal(selections,1);assert.deepEqual(transport.submissions,['inspect']);
});

test('extension disposal cancels response review and closes the owned browser',async t=>{
 const transport=await setup(t,'<textarea></textarea><button aria-label="Send">Send</button>');
 let pickerSignal;
 transport.selectResponse=async({signal})=>{pickerSignal=signal;return new Promise(resolve=>signal.addEventListener('abort',()=>resolve(),{once:true}));};
 const pending=transport.complete('chatgpt','inspect',undefined,{timeoutMs:5000,sessionId:'dispose-picker',reviewResponse:true});await openPicker(transport);
 const until=Date.now()+3000;while(!pickerSignal){if(Date.now()>until)assert.fail('Picker callback did not start');await new Promise(resolve=>setTimeout(resolve,10));}
 const stopped=assert.rejects(pending,/cancelled/);await transport.dispose();await stopped;
 assert.ok(pickerSignal.aborted);assert.equal(transport.browser.isConnected(),false);assert.equal(transport.busy,false);
});

test('saved result reference captures custom elements across turns and invalid selectors fall back',async t=>{
 const html=`<textarea></textarea><button aria-label="Send">Send</button><main><div class="custom-answer">old</div></main><script>
 document.querySelector('button').onclick=()=>{window.recordSubmission('sent');const node=document.createElement('div');node.className='custom-answer';node.textContent='custom result';document.querySelector('main').append(node);};</script>`;
 const transport=await setup(t,html);
 transport.getResultReference=()=>({version:1,origin:'https://chatgpt.com',selector:'.custom-answer'});
 for(let i=0;i<2;i++)assert.equal(await transport.complete('chatgpt','prompt',undefined,{timeoutMs:5000,sessionId:'saved'}),'custom result');
 assert.equal(transport.submissions.length,2);
 const fallback=await setup(t);
 fallback.getResultReference=()=>({version:1,origin:'https://chatgpt.com',selector:'['});
 assert.equal(JSON.parse(await fallback.complete('chatgpt','prompt',undefined,{timeoutMs:5000,sessionId:'fallback'})).action,'done');
});

test('response review candidates include reusable element references but never persist snapshot text',async t=>{
 const transport=await setup(t,`<textarea></textarea><button aria-label="Send">Send</button><main></main><script>document.querySelector('button').onclick=()=>{document.querySelector('main').innerHTML='<div class="custom-answer">selected result</div><pre>code result</pre>';};</script>`);
 const saved=[];transport.setResultReference=async(id,reference)=>saved.push({id,reference});
 transport.selectResponse=async({readCandidates,saveReference,clearReference})=>{
  const candidates=await readCandidates(),value=candidates.find(item=>item.label==='Code block');
  assert.ok(value.reference);assert.equal(value.reference.origin,'https://chatgpt.com');
  await assert.rejects(saveReference({...value}),/current browser element/);
  await saveReference(value);assert.deepEqual(Object.keys(saved[0].reference).sort(),['origin','selector','version']);
  await clearReference();assert.equal(saved[1].reference,undefined);return value.text;
 };
 const pending=transport.complete('chatgpt','prompt',undefined,{timeoutMs:5000,sessionId:'select',reviewResponse:true});await openPicker(transport);
 assert.equal(await pending,'code result');
});
