'use strict';
const WebModels=require('../media/web-models.js');
const {readReplies,collectBrowserContent,scanVisibleElements,detectResponseTemplate,responseTextCandidates,validateAgentResponse,findAutomaticResponse,pickBrowserElement,pickBrowserElementAt,MAX_TEXT}=require('./web-response.cjs');
// Public DOM only. Login remains under the user's control; cookies stay in the
// temporary browser context and are never exported to extension storage.
const INPUT='#prompt-textarea, textarea, [contenteditable="true"][role="textbox"], [contenteditable="true"]';
const REPLIES={
 chatgpt:'[data-message-author-role="assistant"], [data-turn="assistant"]:not(:has([data-message-author-role="assistant"])), [data-testid="agent-turn"]:not(:has([data-message-author-role="assistant"]))',
 gemini:'model-response',
 claude:'[data-is-streaming], .font-claude-response',
 copilot:'[data-content="ai-message"], [data-testid="ai-message"]',
 grok:'[data-testid="assistant-message"], [data-message-author-role="assistant"]',
 meta:'[data-testid="assistant-message"], [data-message-author-role="assistant"]',
 mistral:'[data-message-author-role="assistant"], [data-testid="assistant-message"]',
 deepseek:'.ds-markdown',
 kimi:'.segment-assistant .markdown, .chat-content-item-assistant',
 qwen:'.chat-assistant .markdown, [data-role="assistant"]'
};
const BUSY='button[aria-label*="Stop" i]:visible, button[data-testid*="stop" i]:visible, button[title*="Stop" i]:visible, button[aria-label*="Abbrechen" i]:visible, button[aria-label*="Stoppen" i]:visible, [data-is-streaming="true"]:visible';
const SEND='[role="button"][aria-label*="Send" i]:visible, button[data-testid="send-button"]:visible, button[aria-label*="Send" i]:visible, button[aria-label*="Submit" i]:visible, button[type="submit"]:visible, button[aria-label*="Senden" i]:visible, button[aria-label*="Envoyer" i]:visible';
function cancelled(){return Object.assign(Error('Web model request cancelled'),{name:'AbortError'});}
function check(signal){if(signal?.aborted)throw cancelled();}
function delay(ms,signal){return new Promise((resolve,reject)=>{const abort=()=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);reject(cancelled());};const timer=setTimeout(()=>{signal?.removeEventListener('abort',abort);resolve();},ms);signal?.addEventListener('abort',abort,{once:true});if(signal?.aborted)abort();});}
// Cancellation can occur while Chrome is still launching, before a page exists.
// Reject promptly and close any browser that the launcher returns afterward.
function waitForBrowser(pending,signal){
 return new Promise((resolve,reject)=>{
  const abort=()=>reject(cancelled());
  signal.addEventListener('abort',abort,{once:true});
  Promise.resolve(pending).then(browser=>{
   signal.removeEventListener('abort',abort);
   if(signal.aborted){Promise.resolve(browser.close()).catch(()=>{});return;}
   resolve(browser);
  },error=>{signal.removeEventListener('abort',abort);reject(error);});
  if(signal.aborted)abort();
 });
}
// Exact labels and bounded UI scopes prevent conversation text from becoming
// instructions to click arbitrary controls. Playwright locators pierce open shadow DOM.
const CONSENT=/^(accept all(?: cookies)?|accept(?: cookies)?|allow all(?: cookies)?|allow cookies|agree|i agree|agree and continue|consent|alle (?:cookies )?akzeptieren|alles akzeptieren|akzeptieren|zustimmen|tout accepter|accepter|aceptar todas|aceptar|accetta tutti|aceitar todos|接受所有|全部接受|同意)$/i;
const WELCOME=/^(continue|get started|start chatting|start a chat|continue as guest|try now|try it|skip|skip for now|not now|maybe later|got it|okay|ok|continue without (?:an )?account|jetzt starten|überspringen|nicht jetzt|verstanden)$/i;
const PANELS='[aria-labelledby*="cookie" i], section[class*="cookie" i], [role="dialog"], [role="alertdialog"], [aria-modal="true"], [id*="cookie" i], [class*="cookie-banner" i], [id*="consent" i], [class*="consent-banner" i], [data-testid*="cookie" i], [data-testid*="consent" i]';
function providerOrigin(id,url){
 const origin=new URL(url).origin;
 return origin===new URL(WebModels.provider(id).url).origin||({copilot:['https://copilot.com','https://m365.cloud.microsoft'],kimi:['https://www.kimi.com']}[id]||[]).includes(origin);
}
async function dismissInterstitials(page,id,signal){
 if(!providerOrigin(id,page.url()))return false;
 let acted=false;
 for(const frame of page.frames()){
  check(signal);
  try{
   // Cross-origin consent managers are intentionally limited to cookie controls.
   const main=frame===page.mainFrame();
   const scopes=main?frame.locator(PANELS):frame.locator('body');
   for(const scope of await scopes.all()){
    if(!await scope.isVisible())continue;
    const text=(await scope.innerText({timeout:1000})).slice(0,12000);
    const cookie=/cookie|consent|datenschutz|privacy preferences|隐私|クッキー/i.test(text);
    const welcome=main&&/welcome|getting started|try|guest|sign (?:in|up)|log in|willkommen|欢迎/i.test(text);
    if(!cookie&&!welcome)continue;
    let buttons=scope.getByRole('button',{name:cookie?CONSENT:WELCOME});
    if(cookie&&welcome&&!await buttons.count())buttons=scope.getByRole('button',{name:WELCOME});
    for(const button of await buttons.all()){
     check(signal);
     if(await button.isVisible()&&await button.isEnabled()){
      try{await button.click({timeout:1000});return true;}catch(error){check(signal);if(page.isClosed())throw error;}
      break;
     }
    }
   }
   if(main){
    if(id==='copilot'&&['https://copilot.com','https://m365.cloud.microsoft'].includes(new URL(page.url()).origin)){
     const chat=frame.getByText('Go to Chat',{exact:true}).first();
     if(await chat.count()&&await chat.isVisible()){
      check(signal);
      const href=await chat.evaluate(node=>node.closest('a')?.href||'');
      if(href&&!providerOrigin(id,href))continue;
      await chat.click({timeout:1000});return true;
     }
    }
    // Guest entry may be a landing-page control rather than a modal.
    const guest=frame.getByRole('button',{name:/^(continue as guest|continue without (?:an )?account|start chatting)$/i});
    for(const button of await guest.all())if(await button.isVisible()&&await button.isEnabled()){
     check(signal);await button.click({timeout:1000});return true;
    }
   }
  }catch(error){
   check(signal);
   // Consent frames can disappear while the provider navigates or removes an
   // overlay. Their stale locators must not discard an otherwise valid reply.
   if(page.isClosed()||!frame.isDetached())throw error;
  }
 }
 return acted;
}
class WebBrowser{
 constructor({chromium,notify=()=>{},onProgress=()=>{},progressIntervalMs=1000,responsePollMs=20,selectResponse,getResultReference=()=>undefined,setResultReference,acceptAutomaticResponse,pollMs=500,stableMs=3000,readyMs=1500,consentWaitMs=10000,consentSettleMs=4000,fallbackMs=15000,genericReadMs=20,visibleScanMs=100,maxPageRecoveryAttempts=3,pageRecoveryDelayMs=500}={}){Object.assign(this,{chromium,notify,onProgress,progressIntervalMs,responsePollMs,selectResponse,getResultReference,setResultReference,acceptAutomaticResponse,pollMs,stableMs,readyMs,consentWaitMs,consentSettleMs,fallbackMs,genericReadMs,visibleScanMs,maxPageRecoveryAttempts,pageRecoveryDelayMs});this.contexts=new Map();this.busy=false;this.closed=false;}
 async launch(signal){
  const chromium=this.chromium||require('playwright').chromium;
  // Prefer an installed desktop browser, then Playwright's installed Chromium.
  for(const channel of ['chrome','msedge',undefined]){
   check(signal);
   try{return await chromium.launch({headless:false,...(channel?{channel}:{})});}catch(error){this.launchError=error;}
  }
  throw Error('Cannot open the web provider browser. Install Chrome/Edge or run "npx playwright install chromium" in the RabbitHole extension directory. A graphical desktop is required. '+this.launchError.message);
 }
 async complete(id,text,signal,{timeoutMs=180000,sessionId,expectedResponse,reviewResponse=false}={}){
  const selected=WebModels.provider(id);check(signal);
  const validateCandidate=(candidate,expected)=>{if(!this.acceptAutomaticResponse)return validateAgentResponse(require('./provider.cjs').parseReply(candidate),expected);const result=this.acceptAutomaticResponse(candidate,expected);return result&&typeof result==='object'?result:{valid:result===true,errors:result===true?[]:['Response does not match the active protocol']};};
  if(typeof sessionId!=='string'||!sessionId.trim())throw Error('Web provider requires a chat session ID');
  const contextKey=JSON.stringify([sessionId,id]);
  if(this.closed)throw Error('Web browser transport is closed');
  if(this.busy)throw Error('Web browser is serving another model request; retry after it finishes');
  this.busy=true;let page,watchedPage,timer,onPageClosed,submitted=false,submissionAttemptFinished=false,timedOut=false,pageClosed=false,selection,selectionAbort,offered=false,deadlineOffered=false,reviewDismissed=false,pageRecoveryAttempts=0,responseCheckAttempts=0,lastProviderUrl='';
  const end=Date.now()+Math.max(1000,timeoutMs);
  const deadline=new AbortController();const abort=()=>deadline.abort();
  signal?.addEventListener('abort',abort,{once:true});
  timer=setTimeout(()=>{timedOut=true;},Math.max(1000,timeoutMs));
  this.requestAbort=abort;
  const current=deadline.signal;
  const close=()=>{page?.close().catch(()=>{});};current.addEventListener('abort',close,{once:true});
  try{
   if(!this.browser?.isConnected()){
    this.contexts.clear();this.browser=await waitForBrowser(this.launch(current),current);
    if(this.closed){await this.browser.close();throw cancelled();}
   }
   check(current);
   let context=this.contexts.get(contextKey);
   if(!context){context=await this.browser.newContext();this.contexts.set(contextKey,context);}
   if(!context.loginReady){
    page=await context.newPage();check(current);
    await page.goto(selected.url,{waitUntil:'domcontentloaded',timeout:30000});
    check(current);
    this.notify('Sign in to '+selected.name+' if needed, then close this login window to continue. No prompt is entered or sent in this window.');
    if(!page.isClosed())await page.waitForEvent('close',{timeout:0});
    check(current);
    if(!this.browser.isConnected())throw Error('Browser closed during login. Keep the browser running and close only the login tab/window to continue.');
    context.loginReady=true;
    page=undefined;
   }
   page=context.providerPage&&!context.providerPage.isClosed()?context.providerPage:undefined;
   if(!page){
    page=await context.newPage();check(current);
    await page.goto(selected.url,{waitUntil:'domcontentloaded',timeout:30000});
   }
   context.providerPage=page;
   this.notify('Using '+selected.name+' automatically in this chat’s browser session.');
   const watchRequestPage=target=>{
    if(onPageClosed&&watchedPage)watchedPage.off('close',onPageClosed);
    page=target;watchedPage=target;context.providerPage=target;
    try{const url=target.url();if(providerOrigin(id,url))lastProviderUrl=url;}catch{}
    const watched=target;
    onPageClosed=()=>{
     try{const url=watched.url();if(providerOrigin(id,url))lastProviderUrl=url;}catch{}
     if(current.aborted)return;
     pageClosed=true;
     if(submitted){selectionAbort?.abort();selection=undefined;offered=false;}
     else deadline.abort();
    };
    target.on('close',onPageClosed);
   };
   watchRequestPage(page);
   const offer=()=>{
    if(!submitted||!submissionAttemptFinished||current.aborted||page.isClosed()||!reviewResponse||!this.selectResponse)return false;
    if(selection&&!selection.done)return true;
    selectionAbort?.abort();selectionAbort=new AbortController();
    const state={done:false};selection=state;offered=true;
    deadlineOffered=true;
    this.notify('Choose browser content in VS Code if the answer is not detected automatically. The request will not be sent again.');
    const snapshots=new Set(),references=new Map();
    let selectedElementId=0;
    const pickedCandidate=picked=>{
     if(!picked?.text)return undefined;
     const candidate={id:'picked-'+(++selectedElementId),label:'Selected browser result element',text:picked.text.slice(0,MAX_TEXT),truncated:picked.text.length>MAX_TEXT,reference:picked.reference,url:page.url()};
     candidate.validation=validateCandidate(responseTextCandidates(candidate.text).find(text=>validateCandidate(text,expectedResponse)?.valid)||candidate.text,expectedResponse);
     if(!candidate.truncated){snapshots.add(candidate.text);if(candidate.reference)references.set(candidate.id,candidate);}
     return candidate;
    };
    Promise.resolve().then(()=>this.selectResponse({provider:selected,signal:selectionAbort.signal,
     expectedResponse,
     detectTemplate:async candidates=>{check(current);const values=candidates||await collectBrowserContent(page,url=>providerOrigin(id,url),text);return values.map(candidate=>{const response=responseTextCandidates(candidate.text).find(text=>validateCandidate(text,expectedResponse)?.valid);return {...candidate,validation:validateCandidate(response||candidate.text,expectedResponse),responseText:response};}).filter(candidate=>candidate.validation?.valid).sort((a,b)=>Number(b.afterRequest)-Number(a.afterRequest)||Number(b.responseLike)-Number(a.responseLike)||a.text.length-b.text.length)[0]||detectResponseTemplate(values);},
     selectElement:async()=>{check(current);this.notify('Switch to the provider browser and click the highlighted answer element. Press Escape to cancel.');const picked=await pickBrowserElement(page,selectionAbort.signal);check(current);return pickedCandidate(picked);},
     readScreenshot:async()=>{check(current);const data=await page.screenshot({type:'png',scale:'css'});check(current);if(data.length>8*1024*1024)throw Error('Browser screenshot is too large to preview. Select the result directly in the provider browser.');return {data:data.toString('base64')};},
     selectScreenshot:async(x,y)=>{check(current);const picked=await pickBrowserElementAt(page,x,y);check(current);return pickedCandidate(picked);},
     saveReference:this.setResultReference?async candidate=>{
      check(current);check(selectionAbort.signal);
      const snapshot=references.get(candidate?.id);
      if(!snapshot||snapshot!==candidate)throw Error('Choose a current browser element before saving');
      await this.setResultReference(id,snapshot.reference);
      this.notify('Saved the '+selected.name+' result element. Future replies will use it automatically.');
     }:undefined,
     clearReference:this.setResultReference?async()=>{check(current);check(selectionAbort.signal);await this.setResultReference(id,undefined);}:undefined,
     readCandidates:async()=>{check(current);const values=await collectBrowserContent(page,url=>providerOrigin(id,url),text);check(current);snapshots.clear();references.clear();for(const value of values){value.validation=validateCandidate(responseTextCandidates(value.text).find(text=>validateCandidate(text,expectedResponse)?.valid)||value.text,expectedResponse);if(!value.truncated){snapshots.add(value.text);if(value.reference)references.set(value.id,value);}}return values;}
    })).then(value=>{
     if(typeof value==='string'&&value.trim()){
      if(!snapshots.has(value))state.error=Error('Selected response must be one of the browser content snapshots');
      else if(!expectedResponse&&!this.acceptAutomaticResponse)state.text=value;
      else {const valid=responseTextCandidates(value).find(candidate=>validateCandidate(candidate,expectedResponse)?.valid);if(valid)state.text=valid;else state.error=Error('The selected browser content does not match the current agent response schema. Choose the current response for this session and step.');}
     }
     state.done=true;
    },error=>{state.error=error;state.done=true;});
    return true;
   };
   this.activeRequest={offer};
   const recoverClosedPage=async()=>{
    let lastError;
    for(let attempt=pageRecoveryAttempts+1;attempt<=this.maxPageRecoveryAttempts;attempt++){
     check(current);
     if(Date.now()>=end)throw Error('The provider window closed after submission and the request deadline expired before the existing reply could be recovered. The prompt was not resent.');
     pageRecoveryAttempts=attempt;
     const elapsedMs=Date.now()-submittedAt;
     try{this.onProgress({provider:selected.name,phase:'recovery',recoveryAttempt:attempt,recoveryLimit:this.maxPageRecoveryAttempts,checkAttempt:responseCheckAttempts,elapsedMs,timeoutMs,requestResent:false});}catch{}
     this.notify(selected.name+' browser window closed. Reopening to catch the existing response (attempt '+attempt+'/'+this.maxPageRecoveryAttempts+'); the prompt will not be resent. Sign in if asked and leave the page open.');
     try{
      if(attempt>1)await delay(this.pageRecoveryDelayMs*(attempt-1),current);
      if(!this.browser?.isConnected()){
       this.contexts.clear();
       this.browser=await waitForBrowser(this.launch(current),current);
       context=await this.browser.newContext();
       this.contexts.set(contextKey,context);
       context.loginReady=false;
      }
      let recovered;
      try{recovered=await context.newPage();}
      catch(error){
       if(!this.browser?.isConnected())throw error;
       context=await this.browser.newContext();
       this.contexts.set(contextKey,context);
       context.loginReady=false;
       recovered=await context.newPage();
      }
      watchRequestPage(recovered);
      pageClosed=false;
      const url=providerOrigin(id,lastProviderUrl)?lastProviderUrl:selected.url;
      await recovered.goto(url,{waitUntil:'domcontentloaded',timeout:Math.max(1000,Math.min(30000,end-Date.now()))});
      if(recovered.isClosed()||pageClosed)throw Error('The reopened provider page closed before it could be checked');
      this.notify('Reopened '+selected.name+' to check the existing conversation. Response scan '+(responseCheckAttempts+1)+'; no new prompt was sent.');
      genericReadAt=0;genericReply='';last='';changed=Date.now();responsePollAt=0;reportedResponse='';
      return;
     }catch(error){
      check(current);lastError=error;
      try{this.onProgress({provider:selected.name,phase:'recovery',recoveryAttempt:attempt,recoveryLimit:this.maxPageRecoveryAttempts,checkAttempt:responseCheckAttempts,elapsedMs:Date.now()-submittedAt,timeoutMs,requestResent:false,recoveryError:true});}catch{}
      if(attempt===this.maxPageRecoveryAttempts)break;
     }
    }
    throw Error(selected.name+' browser window closed; tried '+this.maxPageRecoveryAttempts+' times to reopen it and catch the existing response. The prompt was not resent. '+(lastError?.message||''));
   };
   // Qwen loads consent after its composer and reloads after accepting. On a
   // fresh context, give that manager a bounded opportunity to appear first.
   if(id==='qwen'&&!context.consentProbed){
    const consentEnd=Math.min(end,Date.now()+this.consentWaitMs);
    while(Date.now()<consentEnd){
     check(current);
     if(await dismissInterstitials(page,id,current)){
      await delay(this.consentSettleMs,current);break;
     }
     await delay(this.pollMs,current);
    }
    context.consentProbed=true;
   }
   const settleMs=id==='qwen'?this.consentSettleMs:this.pollMs;
   let baseline;
   const replySelector=REPLIES[id]+', [data-message-author-role="assistant"], [data-role="assistant"], [data-turn="assistant"]';
   const savedReference=this.getResultReference(id);
   const read=async()=>{
    try{
     const reference=savedReference;
     if(reference?.version===1&&reference.origin===new URL(page.url()).origin&&typeof reference.selector==='string'&&reference.selector.length<=4096){
      try{const replies=await readReplies(page,reference.selector,text);if(replies.length)return replies;}catch(error){check(current);}
     }
     return await readReplies(page,replySelector,text);
    }
    catch(error){
     check(current);
     if(!page.isClosed()&&/Execution context was destroyed|Cannot find context|Frame was detached/i.test(error.message))return [];
     throw error;
    }
   };
   const normalize=value=>value.replace(/\s+/g,' ').trim();
   let baselineContent=new Set(),baselineDom=new Set(),baselineVisibleResponses=new Set();
   const domSignature=candidate=>[candidate.reference?.origin||candidate.url||'',candidate.reference?.selector||candidate.label||'unknown',normalize(candidate.text)].join('\u0000');
   const captureBaseline=async()=>{
    const items=[...(await readReplies(page,replySelector)),...(await read())];
    const candidates=await collectBrowserContent(page,url=>providerOrigin(id,url),text);
    // Baseline every visible provider-owned frame candidate, not only marked
    // assistant blocks. Some providers render their answer in an unmarked
    // same-origin frame with no copy of the submitted prompt to anchor to.
    baselineContent=new Set(candidates.map(candidate=>normalize(candidate.text)));
    baselineDom=new Set(candidates.map(domSignature));
    const visible=await scanVisibleElements(page,url=>providerOrigin(id,url),expectedResponse,text);
    baselineVisibleResponses=new Set(visible.flatMap(item=>responseTextCandidates(item.text)).map(normalize));
    return new Map(items.map(item=>[item.id,item.text]));
   };
   const promptText=normalize(text);
   const newReply=items=>items.filter(item=>(!expectedResponse||item.afterRequest)&&baseline.get(item.id)!==item.text&&normalize(item.text)!==promptText).at(-1)?.text||'';
   let genericReadAt=0,genericReply='',genericReplyRank=-1,visibleReadAt=0,visibleReply='',visibleReplyRank=-1;
   const selectedReply=async(items,refreshGeneric=false)=>{
    if(expectedResponse){
     const accept=candidate=>validateCandidate(candidate,expectedResponse).valid===true;
     const responseRank=item=>(item?.afterRequest?4:item?.afterRequestDomOrder?2:item?.isMainFrame===false||item?.responseLike?1:0);
     const known=findAutomaticResponse(items,baseline,accept);
     const knownItem=known&&[...items].reverse().find(item=>item?.text&&(item.afterRequest||item.afterRequestDomOrder)&&baseline.get(item.id)!==item.text&&normalize(item.text)!==promptText&&responseTextCandidates(item.text).includes(known));
     const knownRank=responseRank(knownItem);
     if(refreshGeneric||Date.now()-genericReadAt>=this.genericReadMs){
      genericReply='';genericReplyRank=-1;
      const candidates=await collectBrowserContent(page,url=>providerOrigin(id,url),text);
      genericReadAt=Date.now();
      // Inspect fresh answer/code/conversation blocks that follow this turn in
      // DOM order or on screen. Provider redesigns can remove those markers, so
      // the visible page tail is also checked; all paths require the current
      // session/step schema before automatic acceptance.
      const eligible=candidates.filter(item=>{
       const providerFrame=item.isMainFrame===false;
       return (item.afterRequest||item.afterRequestDomOrder||providerFrame)&&!item.truncated&&
       (providerFrame||['Answer block','Code block','Conversation block'].includes(item.label))&&
       !baselineContent.has(normalize(item.text))&&!baselineDom.has(domSignature(item));
      });
      // Prefer provider-marked assistant content and blocks after the prompt,
      // but don't make visual position a hard requirement: providers can
      // reorder or virtualize the chat after streaming a fresh answer.
      eligible.sort((a,b)=>Number(b.responseLike)-Number(a.responseLike)||Number(b.afterRequest)-Number(a.afterRequest)||a.text.length-b.text.length);
      for(const item of eligible){
       // Require fresh DOM identity and new visible text. This rejects
       // historical assistant content that is moved/reparented below the prompt.
       for(const candidate of responseTextCandidates(item.text))try{if(accept(candidate)){genericReply=candidate;genericReplyRank=responseRank(item)+(item.responseLike?1:0);break;}}catch{}
       if(genericReply)break;
      }
      // If provider-specific blocks and prompt-relative candidates miss the
      // reply, inspect every visible element in the main page and provider
      // frames. Only a new object with the exact current identity and complete
      // schema may be returned, regardless of its screen or DOM position.
      if(expectedResponse&&(refreshGeneric||Date.now()-visibleReadAt>=this.visibleScanMs)){
       visibleReadAt=Date.now();visibleReply='';visibleReplyRank=-1;
       const visible=await scanVisibleElements(page,url=>providerOrigin(id,url),expectedResponse,text);
       const visibleMatches=[];
       for(const item of visible){
        for(const candidate of responseTextCandidates(item.text)){
         if(baselineVisibleResponses.has(normalize(candidate)))continue;
         try{if(accept(candidate)){visibleMatches.push({...item,response:candidate});break;}}catch{}
        }
       }
       visibleMatches.sort((a,b)=>responseRank(b)-responseRank(a)||a.response.length-b.response.length);
       visibleReply=visibleMatches[0]?.response||'';visibleReplyRank=responseRank(visibleMatches[0]);
      }
      if(visibleReply&&visibleReplyRank>genericReplyRank){genericReply=visibleReply;genericReplyRank=visibleReplyRank;}
      // Some provider redesigns render the answer in anonymous nested elements
      // that match none of the assistant selectors. Search the visible page
      // suffix after the latest rendered user turn; the strict session/step
      // schema still gates every automatic result.
      if(!genericReply){
       for(const item of candidates){
        if(!item.afterRequestText||item.afterRequestTruncated)continue;
        for(const candidate of responseTextCandidates(item.afterRequestText))try{if(accept(candidate)){genericReply=candidate;genericReplyRank=Math.max(genericReplyRank,4);break;}}catch{}
        if(genericReply)break;
       }
      }
      // If fresh assistant content is malformed, surface it to native validation so
      // the agent can repair its response. Never pass a whole conversation
      // container or page text into the protocol repair path.
      if(!genericReply){
       const malformed=eligible.find(item=>item.responseLike||item.afterRequest);
       if(malformed){genericReply=malformed.text;genericReplyRank=responseRank(malformed)+(malformed.responseLike?1:0);}
      }
     }
     if(known&&knownRank>=genericReplyRank)return known;
     if(genericReply)return genericReply;
     if(known)return known;
    }
    return newReply(items);
   };
   // A composer may hydrate before its cookie manager. Wait for it to settle,
   // then prepare again if consent replaces the editor before submission.
   prepare: while(true){
    let input,readySince=0;
    while(Date.now()<end){
     check(current);
     if(await dismissInterstitials(page,id,current)){
      readySince=0;await delay(settleMs,current);continue;
     }
     let candidate;
     if(providerOrigin(id,page.url())){
      for(const editor of await page.locator(INPUT).filter({visible:true}).all()){
       if(await editor.isEditable()){candidate=editor;break;}
      }
     }
     if(candidate){
      if(!readySince)readySince=Date.now();
      if(Date.now()-readySince>=this.readyMs){input=candidate;break;}
     }else readySince=0;
     await delay(this.pollMs,current);
    }
    if(!input)throw Error('No web-chat input found. Sign in and check the provider page layout.');
    check(current);
    await input.fill(text,{timeout:10000});check(current);
    // Let reactive composers replace their voice/attachment control with Send.
    await delay(this.pollMs,current);
    // Hydration can enable Send after filling. Do not fall back to Enter while
    // an existing send control is disabled: that can lose or duplicate a request.
    while(true){
     check(current);
     if(await dismissInterstitials(page,id,current)){
      await delay(settleMs,current);continue prepare;
     }
     const sends=await page.locator(SEND).all();
     let send;
     for(const candidate of sends)if(await candidate.isEnabled()){send=candidate;break;}
     if(send){baseline=await captureBaseline();submitted=true;try{await send.click({timeout:10000});}catch(error){check(current);if(!pageClosed&&!page?.isClosed())throw error;}finally{submissionAttemptFinished=true;}break prepare;}
     if(!sends.length){baseline=await captureBaseline();submitted=true;try{await input.press('Enter',{timeout:10000});}catch(error){check(current);if(!pageClosed&&!page?.isClosed())throw error;}finally{submissionAttemptFinished=true;}break prepare;}
     await delay(this.pollMs,current);
    }
   }
   // No automatic retry after submission: a timeout may already have consumed
   // a provider request. Only new assistant DOM content can finish this turn.
   let last='',changed=Date.now(),responsePollAt=0,reportedResponse='';const submittedAt=Date.now();let lastProgressAt=submittedAt-this.progressIntervalMs,overdueReported=false,loginRedirectNotified=false;
   const progress=(generating=false,force=false)=>{const elapsedMs=Date.now()-submittedAt,overdue=elapsedMs>=timeoutMs;if(!force&&elapsedMs-(lastProgressAt-submittedAt)<this.progressIntervalMs&&!(overdue&&!overdueReported))return;lastProgressAt=Date.now();overdueReported=overdueReported||overdue;try{this.onProgress({provider:selected.name,phase:'checking',checkAttempt:responseCheckAttempts,recoveryAttempt:pageRecoveryAttempts,elapsedMs,timeoutMs,generating,overdue,requestResent:false});}catch{}};
   const responseFound=(valid,reviewRequired=false)=>{try{this.onProgress({provider:selected.name,elapsedMs:Date.now()-submittedAt,timeoutMs,responseFound:true,responseValid:valid,reviewRequired,checkAttempt:responseCheckAttempts,recoveryAttempt:pageRecoveryAttempts});}catch{}};
   progress();
   while(Date.now()<end||this.selectResponse){
    check(current);
    if(pageClosed||page?.isClosed()){await recoverClosedPage();progress(false,true);continue;}
    try{
    const currentUrl=page.url();
    if(!providerOrigin(id,currentUrl)){
     if(!loginRedirectNotified){loginRedirectNotified=true;this.notify(selected.name+' redirected to sign-in. Sign in in the reopened browser to return to the existing response; the prompt will not be resent.');}
     progress(false);await delay(Math.min(1000,Math.max(1,end-Date.now())),current);continue;
    }
    lastProviderUrl=currentUrl;loginRedirectNotified=false;
    await dismissInterstitials(page,id,current);
   let reply='';
    if(Date.now()>=responsePollAt){
     responseCheckAttempts++;
     reply=await selectedReply(await read());
     if(reply!==last){last=reply;changed=Date.now();}
     responsePollAt=Date.now()+this.responsePollMs;
    }
    const generating=!!(await page.locator(BUSY).count());
    progress(generating);
    if(reply&&Date.now()-changed>=this.stableMs&&!generating){
     // Re-read after inspecting streaming controls: never return an earlier chunk.
     const final=await selectedReply(await read(),true);
     if(final===reply){
     const validFinal=!expectedResponse&&!this.acceptAutomaticResponse||validateCandidate(final,expectedResponse).valid;
     if(final!==reportedResponse){responseFound(validFinal,reviewResponse&&!!this.selectResponse&&!reviewDismissed);reportedResponse=final;}
     if(validFinal){
      if(reviewResponse&&this.selectResponse&&!reviewDismissed){if(!selection&&!offered)offer();}
      else{check(current);return final;}
     }else{
      responsePollAt=Date.now()+this.responsePollMs;
      if(!reviewResponse||!this.selectResponse){
       this.notify(selected.name+' returned a response, but it does not match the current session and step format. Passing it to agent validation for correction; no tool action has run.');
       check(current);return final;
      }
     }
      // A recognized container can include headings or unrelated content. Keep
      // the page open and let the user select its actual answer/code block.
      if(reviewResponse&&this.selectResponse&&!selection&&!offered)offer();
     }
     if(final!==last){last=final;changed=Date.now();responsePollAt=Date.now()+this.responsePollMs;}
    }
    if(selection?.done){
     if(selection.error)throw selection.error;
     if(selection.text){check(current);return selection.text;}
     reviewDismissed=reviewResponse;
     selection=undefined;
    }
    if(reviewResponse&&this.selectResponse&&(!selection||selection.done)&&
      ((timedOut&&!deadlineOffered)||(!offered&&!reply&&!generating&&Date.now()-submittedAt>=this.fallbackMs)))offer();
    await delay(Math.min(this.pollMs,Math.max(0,responsePollAt-Date.now())),current);
    }catch(error){
     check(current);
     if(submitted&&(pageClosed||page?.isClosed())){await recoverClosedPage();progress(false,true);continue;}
     throw error;
    }
   }
   throw Error('Web provider timed out before finishing a reply; the request was not retried automatically');
  }catch(error){
   if(current.aborted){if(signal?.aborted||this.closed)throw cancelled();if(pageClosed)throw Error('Web provider wait timed out after the browser closed. RabbitHole tried to reopen the existing conversation, but the response was not recovered. The prompt was not resent.');throw Error('Web provider timed out; it may already have received the request. The request was not retried automatically.');}
   throw error;
  }finally{
   clearTimeout(timer);signal?.removeEventListener('abort',abort);current.removeEventListener('abort',close);
   selectionAbort?.abort();this.activeRequest=undefined;this.requestAbort=undefined;
   if(onPageClosed)page?.off('close',onPageClosed);
   // Close the request window automatically, retaining only the temporary
   // chat/provider context (including cookies) for the next turn.
   try{await page?.close();}catch{}
   this.busy=false;
  }
 }
 requestResponseSelection(){return this.activeRequest?.offer()||false;}
 async dispose(){this.closed=true;this.requestAbort?.();await this.browser?.close();this.contexts.clear();}
}
module.exports={WebBrowser,REPLIES};
