'use strict';
// Node/Playwright DOM readers. Only provider-owned visible content is inspected;
// generic candidates require an explicit host selection and are never model tools.
const MAX_TEXT=512000,MAX_CANDIDATES=40;
const MAX_VISIBLE_ELEMENT_MATCHES=256,MAX_VISIBLE_SCAN_BYTES=4*1024*1024;
const USER='[data-message-author-role="user"], [data-role="user"], [data-turn="user"], [data-testid="user-message"], .chat-user, .segment-user, .user-message';
async function readReplies(page,selector,requestText=''){
 return page.evaluate(({selector,user,max,requestText})=>{
  const query=(root,selector)=>{
   const values=[...root.querySelectorAll(selector)];
   for(const node of root.querySelectorAll('*'))if(node.shadowRoot)values.push(...query(node.shadowRoot,selector));
   return values;
  };
  const key=Symbol.for('rabbithole.replyNodes');
  const states=document[key]||(document[key]=new Map());
  if(!states.has(selector))states.set(selector,{nodes:new Set(),ids:new WeakMap(),next:0});
  const state=states.get(selector);
  for(const node of query(document,selector))state.nodes.add(node);
  const compact=value=>String(value||'').replace(/\s+/g,' ').trim();
  const expected=compact(requestText),requestAnchor=expected.length>160?expected.slice(0,160):expected;
  const visibleUsers=expected?query(document,user).filter(node=>node.checkVisibility({checkVisibilityCSS:true})):[];
  // Provider UIs may truncate or reformat a long submitted prompt before
  // rendering its user bubble. Prefer an exact match, then a long prefix, and
  // finally the latest visible user turn so its answer can still be anchored.
  const requestNodes=visibleUsers.filter(node=>{const value=compact(node.innerText||node.textContent);return value.includes(expected)||value.includes(requestAnchor);});
  const requestNode=requestNodes.at(-1)||visibleUsers.at(-1);
  const belowRequest=node=>{
   if(!requestNode)return false;
   const requestBottom=requestNode.getBoundingClientRect().bottom,resultTop=node.getBoundingClientRect().top;
   return Number.isFinite(requestBottom)&&Number.isFinite(resultTop)&&resultTop>=requestBottom-2;
  };
  const followsRequestInDom=node=>{
   if(!requestNode||requestNode.getRootNode()!==node.getRootNode())return false;
   return !!(requestNode.compareDocumentPosition(node)&Node.DOCUMENT_POSITION_FOLLOWING);
  };
  const nodes=[...state.nodes].filter(node=>{
   if(!node.isConnected){state.nodes.delete(node);return false;}
   for(let parent=node;parent;parent=parent.parentElement||parent.getRootNode().host){
    if(parent.matches(user+', input, textarea, [contenteditable="true"], script, style, [aria-hidden="true"]'))return false;
   }
   return node.checkVisibility({checkVisibilityCSS:true});
  }).sort((a,b)=>a===b?0:a.compareDocumentPosition(b)&Node.DOCUMENT_POSITION_FOLLOWING?-1:1);
  return nodes.map(node=>{
   if(!state.ids.has(node))state.ids.set(node,++state.next);
   const bodies=query(node,'.markdown, .prose, [data-testid="response-text"], .response-content')
    .filter(body=>body.checkVisibility({checkVisibilityCSS:true}));
   const roots=bodies.length?bodies.filter(body=>!bodies.some(other=>other!==body&&other.contains(body))):[node];
   const text=roots.map(root=>{
    if(!root.querySelector('button, [role="button"], nav, [aria-hidden="true"], [hidden]'))return root.innerText;
    // Read without injecting or executing cloned provider markup.
    const walk=node=>{
     if(node.nodeType===Node.TEXT_NODE)return node.textContent;
     if(node.nodeType!==Node.ELEMENT_NODE)return '';
     if(node.matches('button, [role="button"], nav, script, style, [aria-hidden="true"], [hidden]'))return '';
     const style=getComputedStyle(node);
     if(style.display==='none'||style.visibility==='hidden')return '';
     if(node.tagName==='BR')return '\n';
     const value=[...node.childNodes].map(walk).join('');
     return /^(block|flex|grid|list-item|table-row)$/.test(style.display)?'\n'+value+'\n':value;
    };
    return walk(root).trim();
   }).join('\n\n').trim();
   return {id:selector+'\u0000'+state.ids.get(node),text:text.length<=max?text:'',afterRequest:belowRequest(node),afterRequestDomOrder:followsRequestInDom(node)};
  }).filter(item=>item.text);
 },{selector,user:USER,max:MAX_TEXT,requestText});
}
async function collectBrowserContent(page,isProviderOrigin,requestText=''){
 if(page.isClosed()||!isProviderOrigin(page.url()))throw Error('The provider request page is no longer available');
 const candidates=[],seen=new Set();
 for(const frame of page.frames()){
  const main=frame===page.mainFrame();
  let frameUrl='';
  try{frameUrl=typeof frame.url==='function'?frame.url():main?page.url():'';}catch(error){if(frame.isDetached?.())continue;throw error;}
  if(!main&&(!frameUrl||frame.isDetached?.()||!isProviderOrigin(frameUrl)))continue;
  try{
   const values=await frame.evaluate(({max,user,requestText})=>{
    const query=(root,selector)=>{
     const values=[...root.querySelectorAll(selector)];
     for(const node of root.querySelectorAll('*'))if(node.shadowRoot)values.push(...query(node.shadowRoot,selector));
     return values;
    };
    const compact=value=>String(value||'').replace(/\s+/g,' ').trim();
    const groups=[['Answer block','.markdown, .prose, model-response, .font-claude-response, .ds-markdown, [data-message-author-role="assistant"], [data-role="assistant"], [data-turn="assistant"], [class*="answer" i], [class*="response" i], [data-testid*="assistant" i], [data-testid*="response" i]'],['Code block','pre'],['Conversation block','article, [role="article"], [role="log"]'],['Main content','main, [role="main"]'],['Visible page','body']];
    // Traverse the document and open shadow roots once per scan. The response
    // loop checks this collector every 20 ms while waiting for a provider reply.
    const allNodes=query(document,[user,...groups.map(([,selector])=>selector)].join(', ')).filter(node=>node.checkVisibility({checkVisibilityCSS:true}));
    const expected=compact(requestText),requestAnchor=expected.length>160?expected.slice(0,160):expected;
    const visibleUsers=expected?allNodes.filter(node=>node.matches(user)):[];
    const requestNodes=visibleUsers.filter(node=>{const value=compact(node.innerText||node.textContent);return value.includes(expected)||value.includes(requestAnchor);});
    const requestNode=requestNodes.at(-1)||visibleUsers.at(-1);
    const belowRequest=node=>{
     if(!requestNode)return false;
     const requestBottom=requestNode.getBoundingClientRect().bottom,resultTop=node.getBoundingClientRect().top;
     return Number.isFinite(requestBottom)&&Number.isFinite(resultTop)&&resultTop>=requestBottom-2;
    };
    const followsRequestInDom=node=>{
     if(!requestNode||requestNode.getRootNode()!==node.getRootNode())return false;
     return !!(requestNode.compareDocumentPosition(node)&Node.DOCUMENT_POSITION_FOLLOWING);
    };
    const values=[];
    const reference=node=>{
     if(!node||node.getRootNode()!==document||node.closest('input, textarea, [contenteditable="true"], '+user)||/^(BODY|HTML|MAIN)$/.test(node.tagName))return;
     const unique=selector=>{try{const matches=document.querySelectorAll(selector);return matches.length===1&&matches[0]===node;}catch{return false;}};
     if(node.id){const selector='#'+CSS.escape(node.id);if(unique(selector))return {version:1,origin:location.origin,selector};}
     for(const key of ['data-message-author-role','data-role','data-turn','data-testid'])if(node.hasAttribute(key)){
      const selector=node.localName+'['+key+'="'+CSS.escape(node.getAttribute(key))+'"]';
      if(unique(selector))return {version:1,origin:location.origin,selector};
     }
     const classes=[...node.classList].filter(value=>/^[a-zA-Z_][\w-]*$/.test(value));
     if(classes.length){const selector=node.localName+classes.map(value=>'.'+CSS.escape(value)).join('');if(unique(selector))return {version:1,origin:location.origin,selector};}
     const parts=[];
     for(let current=node;current&&current!==document.body;current=current.parentElement){
      const tag=current.localName,siblings=[...current.parentElement.children].filter(other=>other.localName===tag);
      parts.unshift(tag+(siblings.length>1?':nth-of-type('+(siblings.indexOf(current)+1)+')':''));
      const selector=parts.join(' > ');
      if(unique(selector))return {version:1,origin:location.origin,selector};
     }
    };
    const add=(label,text,node)=>{text=String(text||'').trim();if(text){let afterRequestText='',afterRequestTruncated=false;let afterRequest=belowRequest(node);if(label==='Visible page'&&requestNode){const visibleRequest=compact(requestNode.innerText||requestNode.textContent),pageText=compact(text),requestIndex=visibleRequest?pageText.lastIndexOf(visibleRequest):-1;if(requestIndex>=0){afterRequestText=pageText.slice(requestIndex+visibleRequest.length).trim();afterRequestTruncated=afterRequestText.length>max;afterRequestText=afterRequestText.slice(0,max);afterRequest=!!afterRequestText;}}const semanticResponse=!!node?.closest('[data-message-author-role="assistant"], [data-role="assistant"], [data-turn="assistant"], [data-testid="agent-turn"], [data-testid="assistant-message"], [data-testid="ai-message"], [data-content="ai-message"], model-response, .font-claude-response, .ds-markdown, .segment-assistant, .chat-content-item-assistant, .chat-assistant, [class*="answer" i], [class*="response" i], [data-testid*="assistant" i], [data-testid*="response" i]');values.push({label,text:text.slice(0,max),truncated:text.length>max,reference:reference(node),responseLike:semanticResponse||afterRequest&&['Answer block','Code block','Conversation block'].includes(label),afterRequest,afterRequestDomOrder:followsRequestInDom(node),...(afterRequestText?{afterRequestText,afterRequestTruncated}:{})});}};
    const selection=window.getSelection();
    // Selection inside password/input/editable fields must never become a result.
    const parent=selection?.anchorNode?.parentElement;
    if(parent&&!parent.closest('input, textarea, [contenteditable="true"]'))add('Browser selection',selection.toString(),parent);
    for(const [label,selector]of groups){
     const nodes=allNodes.filter(node=>node.matches(selector)&&!node.closest(user));
     for(const node of nodes.slice(-40).reverse())add(label,node.innerText,node);
    }
    const pageText=(document.body?.innerText||'').trim().length;
    return values.map(value=>({...value,templateScore:(value.responseLike?100:0)+(value.afterRequest?40:0)+(value.reference?20:0)+(value.label==='Answer block'?20:value.label==='Code block'?15:value.label==='Conversation block'?5:0)+(value.text.length<=12000?10:0)-(value.text.length>pageText*.8?40:0)}));
   },{max:MAX_TEXT,user:USER,requestText});
   const wholePage=values.find(value=>value.afterRequestText);
   for(const value of values){
    if(seen.has(value.text))continue;seen.add(value.text);
    const pageTail=value.afterRequestText?value:wholePage;
    candidates.push({...value,...(pageTail?{afterRequestText:pageTail.afterRequestText,afterRequestTruncated:pageTail.afterRequestTruncated}:{}),reference:main?value.reference:undefined,id:String(candidates.length),url:frameUrl,isMainFrame:main});
    if(candidates.length>=MAX_CANDIDATES)return candidates;
   }
  }catch(error){if(page.isClosed()||!frame.isDetached())throw error;}
 }
 return candidates;
}
// Search every visible element in each provider-owned frame for a response
// carrying the active turn identity. This fallback is independent of answer,
// article, code and prompt-position markup; the host still performs full
// protocol validation and rejects any response present in the pre-submit scan.
async function scanVisibleElements(page,isProviderOrigin,expectedResponse,requestText=''){
 if(page.isClosed()||!isProviderOrigin(page.url()))throw Error('The provider request page is no longer available');
 const sessionId=expectedResponse?.sessionId,step=expectedResponse?.step;
 if(typeof sessionId!=='string'||!Number.isInteger(step))return [];
 const matches=[];
 for(const frame of page.frames()){
  const main=frame===page.mainFrame();
  let frameUrl='';
  try{frameUrl=typeof frame.url==='function'?frame.url():main?page.url():'';}catch(error){if(frame.isDetached?.())continue;throw error;}
  if(!main&&(!frameUrl||!isProviderOrigin(frameUrl)))continue;
  try{
   const values=await frame.evaluate(({user,sessionId,step,requestText,maxText,maxMatches,maxBytes})=>{
    const query=(root,selector)=>{
     const values=[...root.querySelectorAll(selector)];
     for(const node of root.querySelectorAll('*'))if(node.shadowRoot)values.push(...query(node.shadowRoot,selector));
     return values;
    };
    const esc=value=>String(value).replace(/[.*+?^${}()|[\]\\]/g,'\\$&');
    const identity=new RegExp(`["']sessionId["']\\s*:\\s*["']${esc(sessionId)}["']`);
    const stepField=new RegExp(`["']step["']\\s*:\\s*${step}(?=\\s*[,}])`);
    const compact=value=>String(value||'').replace(/\\s+/g,' ').trim();
    const expected=compact(requestText),requestAnchor=expected.length>160?expected.slice(0,160):expected;
    const visibleUsers=expected?query(document,user).filter(node=>node.checkVisibility({checkVisibilityCSS:true})):[];
    const requestNodes=visibleUsers.filter(node=>{const value=compact(node.innerText||node.textContent);return value.includes(expected)||value.includes(requestAnchor);});
    const requestNode=requestNodes.at(-1)||visibleUsers.at(-1);
    const belowRequest=node=>{
     if(!requestNode)return false;
     const requestBottom=requestNode.getBoundingClientRect().bottom,nodeTop=node.getBoundingClientRect().top;
     return Number.isFinite(requestBottom)&&Number.isFinite(nodeTop)&&nodeTop>=requestBottom-2;
    };
    const followsRequestInDom=node=>!!requestNode&&requestNode.getRootNode()===node.getRootNode()&&!!(requestNode.compareDocumentPosition(node)&Node.DOCUMENT_POSITION_FOLLOWING);
    const blocked=user+', input, textarea, select, [contenteditable="true"], button, [role="button"], nav, script, style, [aria-hidden="true"], [hidden]';
    const contaminated=new Set();
    for(const excluded of query(document,blocked))for(let parent=excluded.parentElement||excluded.getRootNode().host;parent;parent=parent.parentElement||parent.getRootNode().host)contaminated.add(parent);
    const values=[],seen=new Set();let bytes=0;
    for(const node of query(document,'*')){
     if(!node.checkVisibility({checkVisibilityCSS:true})||node.matches(blocked)||contaminated.has(node))continue;
     const text=String(node.innerText||'').trim();
     if(!text||text.length>maxText||!identity.test(text)||!stepField.test(text)||seen.has(text))continue;
     const size=new TextEncoder().encode(text).length;
     if(values.length>=maxMatches||bytes+size>maxBytes)break;
     seen.add(text);bytes+=size;values.push({text,tag:node.localName,afterRequest:belowRequest(node),afterRequestDomOrder:followsRequestInDom(node)});
    }
    return values;
   },{user:USER,sessionId,step,requestText,maxText:MAX_TEXT,maxMatches:MAX_VISIBLE_ELEMENT_MATCHES,maxBytes:MAX_VISIBLE_SCAN_BYTES});
   for(const value of values)matches.push({...value,url:frameUrl,isMainFrame:main});
  }catch(error){if(page.isClosed()||!frame.isDetached())throw error;}
 }
 return matches;
}
function detectResponseTemplate(candidates){
 const eligible=candidates.filter(candidate=>candidate&&!candidate.truncated&&candidate.text?.trim());
 return eligible.map(candidate=>({candidate,score:Number(candidate.templateScore)||0}))
  .sort((a,b)=>b.score-a.score||a.candidate.text.length-b.candidate.text.length)[0]?.candidate;
}
function responseTextCandidates(value){
 const source=String(value||'').trim(),result=[],seen=new Set();
 const add=text=>{text=String(text||'').trim();if(text&&!seen.has(text)){seen.add(text);result.push(text);}};
 add(source);
 for(const match of source.matchAll(/```[^\n`]*\n([\s\S]*?)```/g))add(match[1]);
 // Find complete JSON objects inside provider-added prose or wrapper text.
 // Braces inside JSON strings do not affect the scan.
 let start=-1,depth=0,inString=false,escaped=false;
 for(let index=0;index<source.length&&result.length<100;index++){
  const char=source[index];
  if(inString){if(escaped)escaped=false;else if(char==='\\')escaped=true;else if(char==='"')inString=false;continue;}
  if(char==='"'&&depth){inString=true;continue;}
  if(char==='{'){if(depth===0)start=index;depth++;continue;}
  if(char==='}'&&depth){depth--;if(depth===0&&start>=0){add(source.slice(start,index+1));start=-1;}}
 }
 return result;
}
// Validate the bounded JSON Schema subset used by the agent response contracts.
// The per-turn schema carries authoritative session and step const values.
function validateResponseSchema(value,schema,path='$'){
 if(!schema||typeof schema!=='object')return [];
 const errors=[];
 if(schema.const!==undefined&&!Object.is(value,schema.const))errors.push(path+' must equal the current request value');
 if(Array.isArray(schema.enum)&&!schema.enum.some(item=>Object.is(item,value)))errors.push(path+' must use an allowed value');
 if(Array.isArray(schema.anyOf)&&!schema.anyOf.some(branch=>validateResponseSchema(value,branch,path).length===0))errors.push(path+' does not match an allowed shape');
 const types=Array.isArray(schema.type)?schema.type:schema.type?[schema.type]:[];
 if(types.length){const matches=types.some(type=>type==='null'?value===null:type==='array'?Array.isArray(value):type==='object'?!!value&&typeof value==='object'&&!Array.isArray(value):type==='integer'?Number.isInteger(value):type==='number'?typeof value==='number'&&Number.isFinite(value):typeof value===type);if(!matches){errors.push(path+' has the wrong type');return errors;}}
 if(typeof value==='string'){if(schema.minLength!==undefined&&value.length<schema.minLength)errors.push(path+' is too short');if(schema.maxLength!==undefined&&value.length>schema.maxLength)errors.push(path+' is too long');}
 if(Array.isArray(value)){if(schema.maxItems!==undefined&&value.length>schema.maxItems)errors.push(path+' has too many items');if(schema.uniqueItems&&new Set(value.map(item=>JSON.stringify(item))).size!==value.length)errors.push(path+' contains duplicates');if(schema.items)value.forEach((item,index)=>errors.push(...validateResponseSchema(item,schema.items,path+'['+index+']')));}
 if(value&&typeof value==='object'&&!Array.isArray(value)){
  for(const key of schema.required||[])if(!Object.hasOwn(value,key))errors.push(path+'.'+key+' is required');
  for(const [key,child]of Object.entries(schema.properties||{}))if(Object.hasOwn(value,key))errors.push(...validateResponseSchema(value[key],child,path+'.'+key));
 }
 return errors;
}
function validateAgentResponse(value,expected){
 if(!expected||!expected.responseSchema||!value||typeof value!=='object'||Array.isArray(value))return {valid:false,errors:['Current response schema is unavailable']};
 const errors=validateResponseSchema(value,expected.responseSchema);
 if(value.sessionId!==expected.sessionId||value.step!==expected.step)errors.push('Response belongs to a different session or step');
 if(typeof value.plan!=='string'||!value.plan.trim())errors.push('Response needs a public plan');
 const hasToolList=Array.isArray(expected.tools),advertised=hasToolList?expected.tools.map(tool=>typeof tool==='string'?tool:tool?.name).filter(Boolean):[];
 if(value.status==='act'){
  if(!value.action||typeof value.action!=='object'||Array.isArray(value.action)||typeof value.action.tool!=='string'||!value.action.args||typeof value.action.args!=='object'||Array.isArray(value.action.args))errors.push('Action needs an available tool and argument object');
  else if(hasToolList&&!advertised.includes(value.action.tool))errors.push('Action tool is not advertised for this turn');
 }else if(value.status==='ask'){
  if(value.action!==null||typeof value.question!=='string'||!value.question.trim())errors.push('Question needs action:null and a nonempty question');
 }else if(value.status==='done'){
  if(value.action!==null||typeof value.summary!=='string'||!value.summary.trim())errors.push('Completion needs action:null and a nonempty summary');
 }
 return {valid:errors.length===0,errors,value};
}
function findAutomaticResponse(items,baseline,accept){
 const baselineTexts=new Set(baseline.values());
 for(const item of [...items].reverse()){
  // A provider can visually reorder or virtualize its chat history after the
  // prompt is submitted. Fresh assistant content that carries this exact
  // session/step protocol identity is authoritative even when its bounding box
  // is no longer below the prompt. Identical baseline text remains stale.
  if(!item?.text||(!item.afterRequest&&!item.afterRequestDomOrder)||baseline.get(item.id)===item.text||baselineTexts.has(item.text))continue;
  for(const candidate of responseTextCandidates(item.text)){
   try{if(accept(candidate))return candidate;}catch{}
  }
 }
 return '';
}
async function pickBrowserElement(page,signal){
 if(page.isClosed())throw Error('The provider result page is no longer available');
 if(signal?.aborted)throw Object.assign(Error('Element selection cancelled'),{name:'AbortError'});
 await page.bringToFront();
 const pending=page.evaluate(()=>new Promise(resolve=>{
  const key=Symbol.for('rabbithole.elementPicker'),old=document[key];old?.cancel?.();
  const host=document.createElement('div'),shadow=host.attachShadow({mode:'open'}),banner=document.createElement('div');
  host.style.cssText='position:fixed;inset:0;z-index:2147483647;pointer-events:none';
  banner.textContent='Click the result element to use it · Esc cancels';
  banner.style.cssText='position:fixed;top:12px;left:50%;transform:translateX(-50%);padding:10px 16px;border-radius:8px;background:#172554;color:white;font:14px system-ui;box-shadow:0 4px 18px #0008';shadow.append(banner);document.documentElement.append(host);
  const originalCursor=document.documentElement.style.cursor;document.documentElement.style.cursor='crosshair';
  let hovered,previousOutline='';
  const restore=()=>{if(hovered){hovered.style.outline=previousOutline;hovered=undefined;previousOutline='';}};
  const describe=node=>{
   if(!node||node.getRootNode()!==document||node.closest('input, textarea, select, [contenteditable="true"], '+USER)||/^(BODY|HTML|MAIN)$/.test(node.tagName))return;
   const unique=selector=>{try{const matches=document.querySelectorAll(selector);return matches.length===1&&matches[0]===node;}catch{return false;}};
   if(node.id){const selector='#'+CSS.escape(node.id);if(unique(selector))return {version:1,origin:location.origin,selector};}
   for(const attr of ['data-message-author-role','data-role','data-turn','data-testid'])if(node.hasAttribute(attr)){const selector=node.localName+'['+attr+'="'+CSS.escape(node.getAttribute(attr))+'"]';if(unique(selector))return {version:1,origin:location.origin,selector};}
   const classes=[...node.classList].filter(value=>/^[a-zA-Z_][\w-]*$/.test(value));if(classes.length){const selector=node.localName+classes.map(value=>'.'+CSS.escape(value)).join('');if(unique(selector))return {version:1,origin:location.origin,selector};}
   const parts=[];for(let current=node;current&&current!==document.body;current=current.parentElement){const siblings=[...current.parentElement.children].filter(other=>other.localName===current.localName);parts.unshift(current.localName+(siblings.length>1?':nth-of-type('+(siblings.indexOf(current)+1)+')':''));const selector=parts.join(' > ');if(unique(selector))return {version:1,origin:location.origin,selector};}
  };
  const cleanup=()=>{document.removeEventListener('click',click,true);document.removeEventListener('mouseover',over,true);document.removeEventListener('keydown',keyDown,true);restore();document.documentElement.style.cursor=originalCursor;host.remove();delete document[key];};
  const finish=value=>{cleanup();resolve(value);};
  const over=event=>{const node=event.target;if(host.contains(node)||node===hovered||!(node instanceof Element))return;restore();hovered=node;previousOutline=hovered.style.outline;hovered.style.outline='3px solid #38bdf8';};
  const click=event=>{const node=event.target;if(host.contains(node)||!(node instanceof Element))return;const reference=describe(node),text=(node.innerText||'').trim();if(!text||!reference)return;event.preventDefault();event.stopImmediatePropagation();finish({text,reference});};
  const keyDown=event=>{if(event.key==='Escape'){event.preventDefault();event.stopImmediatePropagation();finish(null);}};
  document.addEventListener('click',click,true);document.addEventListener('mouseover',over,true);document.addEventListener('keydown',keyDown,true);document[key]={cancel:()=>finish(null)};
 }));
 const abort=()=>{page.evaluate(()=>document[Symbol.for('rabbithole.elementPicker')]?.cancel?.()).catch(()=>{});};signal?.addEventListener('abort',abort,{once:true});
 try{const value=await pending;if(signal?.aborted)throw Object.assign(Error('Element selection cancelled'),{name:'AbortError'});return value;}
 finally{signal?.removeEventListener('abort',abort);}
}
async function pickBrowserElementAt(page,xRatio,yRatio){
 if(page.isClosed())throw Error('The provider result page is no longer available');
 if(!Number.isFinite(xRatio)||!Number.isFinite(yRatio)||xRatio<0||xRatio>1||yRatio<0||yRatio>1)throw Error('Invalid screenshot selection coordinates');
 return page.evaluate(({xRatio,yRatio,user})=>{
  const width=innerWidth,height=innerHeight,node=document.elementFromPoint(Math.min(width-1,Math.max(0,xRatio*width)),Math.min(height-1,Math.max(0,yRatio*height)));
  if(!(node instanceof Element)||node.closest('input, textarea, select, [contenteditable="true"], '+user)||/^(BODY|HTML|MAIN)$/.test(node.tagName))return null;
  const unique=selector=>{try{const matches=document.querySelectorAll(selector);return matches.length===1&&matches[0]===node;}catch{return false;}};
  let selector;
  if(node.id&&unique('#'+CSS.escape(node.id)))selector='#'+CSS.escape(node.id);
  if(!selector)for(const attr of ['data-message-author-role','data-role','data-turn','data-testid'])if(node.hasAttribute(attr)){const candidate=node.localName+'['+attr+'="'+CSS.escape(node.getAttribute(attr))+'"]';if(unique(candidate)){selector=candidate;break;}}
  if(!selector){const classes=[...node.classList].filter(value=>/^[a-zA-Z_][\w-]*$/.test(value));if(classes.length){const candidate=node.localName+classes.map(value=>'.'+CSS.escape(value)).join('');if(unique(candidate))selector=candidate;}}
  if(!selector){const parts=[];for(let current=node;current&&current!==document.body;current=current.parentElement){const siblings=[...current.parentElement.children].filter(other=>other.localName===current.localName);parts.unshift(current.localName+(siblings.length>1?':nth-of-type('+(siblings.indexOf(current)+1)+')':''));const candidate=parts.join(' > ');if(unique(candidate)){selector=candidate;break;}}}
  return selector?{text:(node.innerText||'').trim(),reference:{version:1,origin:location.origin,selector}}:null;
 },{xRatio,yRatio,user:USER});
}
module.exports={readReplies,collectBrowserContent,scanVisibleElements,detectResponseTemplate,responseTextCandidates,validateResponseSchema,validateAgentResponse,findAutomaticResponse,pickBrowserElement,pickBrowserElementAt,MAX_TEXT};
