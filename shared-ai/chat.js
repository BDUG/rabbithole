(function(){'use strict';const A=window.SuiteAgentAdapter,P=window.SuiteAgentProtocol,M=window.SuiteMultimodal;if(!A)return;const $=s=>document.querySelector(s),copy=x=>JSON.parse(JSON.stringify(x)),signature=()=>JSON.stringify(A.snapshot()),hash=text=>{let h=2166136261;for(let i=0;i<text.length;i++){h^=text.charCodeAt(i);h=Math.imul(h,16777619);}return (h>>>0).toString(16);};let conversationId=crypto.randomUUID?.()||Date.now().toString(36);let relay=location.protocol.startsWith('http')?location.origin:'http://127.0.0.1:8000',turns=[],attachments=[],controller=null,lastRequest=null,review=null,lastApply=null;const queuedAnswers=new Map();let importedAgentEvents=[],importedArchiveExtensions=null,importedSourceConversationId=null,importedArchiveAttachments=[],importedArchiveParticipants=[],importedArchiveCreatedAt=null;const freshMessageId=()=>crypto.randomUUID?.()||'message-'+Date.now().toString(36)+'-'+Math.random().toString(36).slice(2);function snapshotInteractions(t,id){if(Array.isArray(t.importedInteractions))return t.importedInteractions;const out=[];for(const [index,q] of (t.questions||[]).entries()){if(!q||typeof q.text!=='string')continue;const state=q._state||{},data={questionId:typeof q.id==='string'?q.id:String(index),sourceRequestId:state.sourceRequestId||null,text:q.text,options:Array.isArray(q.options)?q.options:[],multiple:q.multiple===true,optional:q.optional===true,status:state.status==='sent'?'answered':'open'};if(state.status==='sent'&&state.sentAnswer!==undefined){data.answer=state.sentAnswer;data.skipped=state.sentSkipped===true;}out.push({id:id+'-question-'+index,type:'question',data});}for(const [type,items] of [['feedback',t.feedback],['comment',t.comments]])for(const [index,item] of (Array.isArray(items)?items:[]).entries())out.push({id:id+'-'+type+'-'+index,type,data:typeof item==='string'?{text:item}:{title:item?.title||'',text:item?.text||''}});if(t.proposal)out.push({id:id+'-proposal',type:'proposal',data:{status:proposalStatus(t.proposal),summary:t.proposal.summary||''}});if(t.issue)out.push({id:id+'-validation',type:'validation',data:{status:'rejected',message:t.issue.error||''}});return out;}
function url(value){const u=new URL(value);if(u.username||u.password||u.search||u.hash||u.pathname!=='/'||(u.protocol!=='https:'&&!(u.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(u.hostname))))throw Error('Use an HTTPS relay origin or localhost HTTP, without credentials or a path.');return u.origin;}
try{relay=url(localStorage.getItem('suite-ai-relay')||localStorage.getItem(A.relayStorage||'')||localStorage.getItem('architex-relay-url-v1')||relay);}catch{}
const root=document.createElement('div');root.innerHTML=`<button class="sai-launch" id="sai-launch">✧ AI chat</button><section class="sai-panel" id="sai-panel" aria-label="${A.name} AI assistant" hidden><div class="sai-head"><b>${A.name} · AI assistant</b><button id="sai-settings">Relay</button><button id="sai-clear" title="Start without previous chat messages; keep the current document and attachments">New conversation</button><button id="sai-close" aria-label="Close AI chat">×</button></div><div class="sai-context"><label><input id="sai-context" type="checkbox" checked>Include current ${A.contextLabel||'document'}</label></div><div class="sai-messages" id="sai-messages" role="log" aria-label="AI conversation"></div><form class="sai-form" id="sai-form"><textarea id="sai-prompt" aria-label="AI message" placeholder="${A.placeholder||'Ask a question or request an edit…'}" required></textarea><div id="sai-pending" hidden></div><div id="sai-answer-queue" aria-live="polite"></div><div class="sai-actions"><button type="button" id="sai-attach">Attach files</button><span id="sai-status">Ready</span><button type="button" id="sai-stop" hidden>Stop</button><button id="sai-send" class="sai-primary">Send ↗</button></div><div class="sai-files" id="sai-files"></div><input type="file" id="sai-file" multiple hidden></form><details class="sai-raw"><summary>Agent call output</summary><pre id="sai-output">No calls yet.</pre><button id="sai-request" disabled>Download request</button><button id="sai-schema">Download API / schema</button><button id="sai-undo" disabled>Undo AI edit</button></details></section><dialog class="sai-dialog" id="sai-settings-dialog"><div class="sai-head"><h2>Connect your AI relay</h2><button data-sai-close="sai-settings-dialog" aria-label="Close relay settings">×</button></div><p>Configure providers on the relay. This editor only knows its URL.</p><label class="sai-label">Relay URL<input id="sai-relay" type="url"></label><button id="sai-save-relay" class="sai-primary">Save</button><button id="sai-test">Test relay</button><a id="sai-providers" target="_blank" rel="noopener">Provider settings ↗</a><p id="sai-relay-status" role="status"></p></dialog><dialog class="sai-dialog" id="sai-review"><div class="sai-head"><h2>Review proposed edit</h2><button data-sai-close="sai-review" aria-label="Close proposal">×</button></div><p id="sai-summary"></p><ul id="sai-changes" aria-label="Changed document sections"></ul><div id="sai-comparison" aria-label="Changed field comparison"></div><details><summary>Current document</summary><pre id="sai-before"></pre></details><details><summary>Complete proposed document · validated</summary><pre id="sai-after"></pre></details><p id="sai-review-error" class="sai-error" role="alert"></p><div class="sai-review-actions"><button id="sai-apply" class="sai-primary">Apply reviewed edit</button><button id="sai-export-proposal">Download proposed document</button><button id="sai-refine">Refine proposal</button><button id="sai-dismiss">Dismiss proposal</button></div></dialog>`;document.body.append(root);window.addEventListener('suite-agent-result',event=>{const result=event.detail;turns.push({role:'assistant',localOnly:true,text:'Workspace agent'+(['partial','blocked'].includes(result.outcome)?' ('+result.outcome+'; unfinished work remains)':'')+': '+result.summary+'\nCurrent-project actions update this editor directly. Inspect the agent log for applied changes, workspace files and verification results.',verification:result.verification});chat();});window.SuitePromptFragments?.mount({tool:A.name,input:$('#sai-prompt'),container:$('#sai-form')});const responseMode=M.mode($('#sai-form'),'sai-response-modality');
const inputSTE=SuiteInputSTE.mount({container:root.querySelector('.sai-context'),app:A.name,kind:'chat',id:'sai-ste'});
const autoMode={id:'auto',label:'Questions & proposals',instructions:'Continue the conversation naturally. Answer questions with proposal:null. Ask clarifying questions when needed. When an edit is requested, return a validated proposal. Refine the pending proposal when asked, preserving the actual current document until user application. Do not treat pending proposals as applied.'};
const modes=[autoMode,...(Array.isArray(A.chatModes)?A.chatModes:[{id:'question',label:'Ask a question',instructions:'Answer questions without edits; return proposal:null.'},{id:'edit',label:'Propose changes',instructions:'Return a proposal for requested content edits. Ask questions with proposal:null if clarification is necessary.'}])];if(modes.length){const label=document.createElement('label');label.textContent='Mode ';const select=document.createElement('select');select.id='sai-mode';select.setAttribute('aria-label','AI chat mode');for(const mode of modes){const option=document.createElement('option');option.value=mode.id;option.textContent=mode.label;select.append(option);}label.append(select);root.querySelector('.sai-context').append(label);}
function download(name,value){const blob=new Blob([JSON.stringify(value,null,2)],{type:'application/json'}),u=URL.createObjectURL(blob),a=document.createElement('a');a.href=u;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(u),30000);}
// Providers may wrap the contract in a Markdown JSON block and explanation.
// Accept one unambiguous block, then retain all identifier/schema/review checks.
function parseResponse(text){
 const raw=text.trim();
 try{return JSON.parse(raw);}catch{}
 const blocks=[...raw.matchAll(/^```(?:json)?[ \t]*\r?\n([\s\S]*?)^```[ \t]*(?=\r?\n|$)/gim)];
 const objects=blocks.flatMap(block=>{try{const value=JSON.parse(block[1]);return value&&typeof value==='object'&&!Array.isArray(value)?[value]:[];}catch{return [];}});
 const contracts=objects.filter(value=>['proposal','answer','questions','feedback','comments'].some(key=>Object.hasOwn(value,key)));
 if(contracts.length===1)return contracts[0];
 if(contracts.length>1)throw Error('Multiple assistant response objects. Return one response with one proposal.');
 if(blocks.length===1&&objects.length===1)return objects[0];
 if(blocks.length===1)throw Error('Invalid response JSON. Ask the agent to repair the response.');
 if(raw.startsWith('{')||/^```json\b/im.test(raw))throw Error('Invalid or incomplete response JSON. Inspect the raw output; request a smaller change if the response was cut off.');
 return {answer:text,proposal:null};
}
// Independent UI workflows use the same chat provider, handover, schemas and paging.
// This service never changes visible conversation history or applies a proposal.
window.SuiteChatBackground={
 relay:()=>A.getRelay?url(A.getRelay()):relay,
 async propose({task,document:provided,attachments:files=[],metadata={},signal,onStatus=()=>{},validate,assertCurrent=()=>{},panelTarget}){
  const before=copy(provided||A.snapshot()),baseline=JSON.stringify(before),origin=A.getRelay?url(A.getRelay()):relay;
  const request={protocol:P.version,tool:A.name,requestId:crypto.randomUUID(),documentDigest:hash(baseline),task,document:before,contextIncluded:true,selection:copy(A.selection?.()||null),attachments:files,contextSchema:A.contextSchema||A.schema,...(A.modelSchemas?{modelSchemas:A.modelSchemas}:{}),proposalSchema:A.schema,responseSchema:P.responseSchema,workflow:metadata};
  const clean=M.cleanRequest(request),instructions=A.prepareInstructions?await A.prepareInstructions(clean):A.instructions;
  const messages=[{role:'system',content:P.instructions.join('\n')+'\nTool-specific instructions:\n'+instructions+'\nProposal schema:\n'+JSON.stringify(A.schema)},{role:'user',content:M.content(JSON.stringify(clean),files)}];
  for(let attempt=0;attempt<=2;attempt++){
   if(signal?.aborted)throw new DOMException('Request stopped.','AbortError');assertCurrent();onStatus(attempt?'Repairing import proposal ('+attempt+'/2)…':'Analyzing sources with the configured AI chat provider…');
   const response=await(window.SuiteChatPaging?.fetch||fetch)(origin+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json','X-Architex-Request':'1'},credentials:'omit',redirect:'error',signal,body:JSON.stringify({app:A.name,messages})},{panelTarget,onProgress:value=>onStatus(value.status)});
   const data=await response.json();if(!response.ok)throw Error(data.error||'AI relay error '+response.status);if(signal?.aborted)throw new DOMException('Request stopped.','AbortError');assertCurrent();
   if(data.incomplete)throw Error('The provider response was incomplete. No import was applied. Adjust the provider output budget or selected sources and retry.');
   try{const parsed=parseResponse(data.text||'');if(parsed.requestId!==request.requestId||parsed.documentDigest!==request.documentDigest)throw Error('Import proposal identifiers do not match this request.');if(typeof parsed.answer!=='string'||typeof parsed.summary!=='string'||!Object.hasOwn(parsed,'proposal'))throw Error('Return answer, summary and proposal using the chat response contract.');let candidate=null;if(parsed.proposal!==null){candidate=await A.validate(parsed.proposal,before);if(validate)await validate(candidate,before,parsed);}if(signal?.aborted)throw new DOMException('Request stopped.','AbortError');assertCurrent();return {request:clean,response:parsed,candidate,before,baseline,repairs:attempt};}
   catch(error){if(signal?.aborted||attempt===2)throw error;messages.push({role:'assistant',content:data.text||''},{role:'user',content:JSON.stringify({requestId:request.requestId,documentDigest:request.documentDigest,error:error.message,instruction:'Repair this response using the original sources, schemas and confirmed import options. No proposal has been applied. Return one complete JSON response. Preserve all reference files and source identities.'})});}
  }
 }
};
function card(kind,title,text){const box=document.createElement('section');box.className='sai-card sai-card-'+kind;const heading=document.createElement('h3');heading.textContent=title;const body=document.createElement('p');body.textContent=text;box.append(heading,body);return box;}
// Render a small readable Markdown subset using DOM text nodes only.
function renderAnswer(target,value){
 const lines=String(value).split('\n');let code=null,list=null;
 function inline(node,text){for(const part of text.split(/(\*\*[^*]+\*\*|`[^`]+`)/g)){let child;if(part.startsWith('**')&&part.endsWith('**')){child=document.createElement('b');child.textContent=part.slice(2,-2);}else if(part.startsWith('`')&&part.endsWith('`')&&part.length>1){child=document.createElement('code');child.textContent=part.slice(1,-1);}else child=document.createTextNode(part);node.append(child);}}
 for(const line of lines){
  if(line.trim().startsWith('```')){if(code){code=null;}else{const pre=document.createElement('pre');code=document.createElement('code');pre.append(code);target.append(pre);}list=null;continue;}
  if(code){code.append(document.createTextNode(line+'\n'));continue;}
  const heading=line.match(/^(#{1,6})\s+(.+)$/),bullet=line.match(/^\s*(?:[-*]|(\d+)\.)\s+(.+)$/);
  if(heading){const h=document.createElement('h4');inline(h,heading[2]);target.append(h);list=null;}
  else if(bullet){const tag=bullet[1]?'ol':'ul';if(!list||list.tagName.toLowerCase()!==tag){list=document.createElement(tag);target.append(list);}const li=document.createElement('li');inline(li,bullet[2]);list.append(li);}
  else{list=null;const p=document.createElement('p');if(line)inline(p,line);else p.className='sai-paragraph-gap';target.append(p);}
 }
}
function listCard(kind,title,items){const values=Array.isArray(items)?items.filter(value=>typeof value==='string'):[];if(!values.length)return null;const box=card(kind,title,''),list=document.createElement('ul');box.querySelector('p').remove();for(const value of values){const li=document.createElement('li');li.textContent=value;if(kind==='nextSteps'){const use=document.createElement('button');use.type='button';use.textContent='Use as follow-up';use.disabled=!!controller;use.onclick=()=>{const prompt=$('#sai-prompt');prompt.value=(prompt.value.trim()?prompt.value.trim()+'\n\n':'')+value;prompt.focus();};li.append(use);}list.append(li);}box.append(list);return box;}
function questionAnswer(question){const state=question._state,options=Array.isArray(question.options)?question.options:[],labels=state.selected.map(index=>typeof options[index]==='string'?options[index]:options[index]?.label).filter(value=>typeof value==='string');return question.multiple?[...labels,...(state.custom.trim()?[state.custom.trim()]:[])].join('; '):state.custom.trim()||labels[0]||'';}
function renderAnswerQueue(){
 const target=$('#sai-answer-queue');target.replaceChildren();$('#sai-prompt').required=queuedAnswers.size===0;
 for(const [key,entry] of queuedAnswers){const row=document.createElement('div');row.className='sai-queued-answer';const text=document.createElement('span');text.textContent=entry.question+': '+(entry.skipped?'Skipped':entry.answer);const remove=document.createElement('button');remove.type='button';remove.textContent='Remove';remove.disabled=!!controller;remove.setAttribute('aria-label','Remove queued answer: '+entry.question);remove.onclick=()=>{queuedAnswers.delete(key);entry.state.status=entry.state.sentAnswer!==undefined?'sent':'draft';chat();};row.append(text,remove);target.append(row);}
}
function questionCard(question){
 const state=question._state,box=card('question','Question',question.text),badge=document.createElement('span');badge.className='sai-question-status';badge.textContent={draft:'Awaiting answer',queued:'Answer queued',sending:'Sending answer',sent:'Answered'}[state.status]||'Awaiting answer';box.append(badge);
 if(state.status==='sent'){const result=document.createElement('p');result.className='sai-sent-answer';result.textContent=state.sentSkipped?'You skipped this question.':'Your answer: '+state.sentAnswer;const revise=document.createElement('button');revise.type='button';revise.textContent='Revise answer';revise.disabled=!!controller;revise.onclick=()=>{state.status='draft';chat();};box.append(result,revise);return box;}
 const group=document.createElement('fieldset'),legend=document.createElement('legend');legend.textContent=question.multiple?'Choose one or more options, or add your own answer':'Choose an answer or write your own';group.append(legend);group.disabled=!!controller;
 const options=Array.isArray(question.options)?question.options:[],name='sai-choice-'+state.key;let menu=null,menuDescription=null;const useMenu=!question.multiple&&(question.presentation==='select'||question.presentation!=='cards'&&options.length>5);
 if(useMenu){menu=document.createElement('select');menu.setAttribute('aria-label','Choose an answer: '+question.text);menu.append(new Option('Choose an answer…',''));for(const [index,option]of options.entries()){const value=typeof option==='string'?{label:option}:option;if(value&&typeof value.label==='string')menu.append(new Option(value.label+(value.recommended?' (Recommended)':''),String(index)));}menu.value=state.selected.length?String(state.selected[0]):'';const description=document.createElement('p');menuDescription=description;description.className='sai-question-hint';const showDescription=()=>{const option=options[Number(menu.value)];description.textContent=menu.value!==''&&typeof option?.description==='string'?option.description:'';};showDescription();menu.onchange=()=>{state.selected=menu.value===''?[]:[Number(menu.value)];state.custom='';custom.value='';showDescription();updateQueued();};group.append(menu,description);}
 if(state.suggested){const note=document.createElement('p');note.className='sai-question-hint';note.textContent='Suggested answer is prefilled. Review or change it, then use the answer and press Send.';box.append(note);}
 if(!useMenu)for(const [index,option] of options.entries()){const value=typeof option==='string'?{label:option}:option;if(!value||typeof value.label!=='string')continue;const label=document.createElement('label'),radio=document.createElement('input'),text=document.createElement('span');radio.type=question.multiple?'checkbox':'radio';radio.name=name;radio.value=String(index);radio.checked=state.selected.includes(index);radio.onchange=()=>{state.selected=question.multiple?[...group.querySelectorAll('input:checked')].map(input=>Number(input.value)):[index];if(!question.multiple){state.custom='';custom.value='';}updateQueued();};text.textContent=value.label+(value.recommended?' (Recommended)':'');label.append(radio,text);if(typeof value.description==='string'){const detail=document.createElement('small');detail.textContent=value.description;label.append(detail);}group.append(label);}
 const custom=document.createElement('textarea');custom.placeholder=question.multiple?'Add your own detail…':'Or write your own answer…';custom.setAttribute('aria-label','Your answer: '+question.text);custom.value=state.custom;custom.disabled=!!controller;
 const reply=document.createElement('button');reply.type='button';reply.textContent='Use answer';const message=document.createElement('p');message.className='sai-question-hint';message.setAttribute('role','status');
 function entry(skipped=false){return {questionId:question.id||String(state.index),sourceRequestId:state.sourceRequestId,question:question.text,answer:skipped?'':questionAnswer(question),selectedOptions:skipped?[]:state.selected.map(index=>({index,label:typeof options[index]==='string'?options[index]:options[index]?.label})),customAnswer:skipped?'':state.custom.trim(),skipped,state};}
 function updateQueued(){const answer=questionAnswer(question);reply.disabled=!!controller||!answer;if(queuedAnswers.has(state.key)){if(answer){queuedAnswers.set(state.key,entry());}else{queuedAnswers.delete(state.key);state.status='draft';}renderAnswerQueue();}badge.textContent=state.status==='queued'?'Answer queued':'Awaiting answer';}
 custom.oninput=()=>{state.custom=custom.value;if(!question.multiple&&state.custom.trim()){state.selected=[];if(menu)menu.value='';if(menuDescription)menuDescription.textContent='';for(const input of group.querySelectorAll('input'))input.checked=false;}updateQueued();};
 reply.onclick=()=>{if(controller)return;const answer=questionAnswer(question);if(!answer){message.textContent='Select an option or write an answer first.';return;}state.status='queued';queuedAnswers.set(state.key,entry());renderAnswerQueue();badge.textContent='Answer queued';message.textContent='Queued below. Answer other questions or press Send to continue.';$('#sai-status').textContent='Answers queued. Send to continue.';};
 reply.disabled=!!controller||!questionAnswer(question);box.append(group,custom,reply,message);
 if(question.optional){const skip=document.createElement('button');skip.type='button';skip.textContent='Skip question';skip.disabled=!!controller;skip.onclick=()=>{state.status='queued';queuedAnswers.set(state.key,entry(true));renderAnswerQueue();badge.textContent='Skip queued';message.textContent='Press Send to skip this question.';};box.append(skip);}
 return box;
}
function prepareQuestions(questions,requestId){return Array.isArray(questions)?questions.filter(q=>q&&typeof q.text==='string').map((q,index)=>{
 const options=Array.isArray(q.options)?q.options:[],defaults=typeof q.defaultAnswer==='string'?[q.defaultAnswer]:q.multiple===true&&Array.isArray(q.defaultAnswer)?q.defaultAnswer.filter(value=>typeof value==='string'):[],selected=[],custom=[];
 for(const answer of defaults){const matches=options.map((option,i)=>(typeof option==='string'?option:option?.label)===answer?i:-1).filter(i=>i>=0);if(matches.length===1){if(!selected.includes(matches[0]))selected.push(matches[0]);}else if(answer.trim())custom.push(answer);}
 return {...q,id:typeof q.id==='string'?q.id:String(index),multiple:q.multiple===true,optional:q.optional===true,_state:{key:requestId+':'+index,sourceRequestId:requestId,index,selected,custom:custom.join('; '),suggested:defaults.length>0,status:'draft'}};
}):[];}
// Weak keys release cached answer DOM when a conversation is discarded.
const answerViews=new WeakMap();
function answerView(turn){
 const cached=answerViews.get(turn);
 if(cached&&cached.text===turn.text)return cached.node;
 const node=document.createElement('span');node.className='sai-answer';
 if(turn.role==='assistant'){
  if(window.SuiteChatPaging)SuiteChatPaging.render(node,turn.text,(target,value)=>renderAnswer(target,value),turn.pagingView||(turn.pagingView={}));
  else renderAnswer(node,turn.text);
 }else node.textContent=turn.text;
 answerViews.set(turn,{text:turn.text,node});
 return node;
}
function proposalStates(){
 let current;
 return proposal=>proposalStatus(proposal,()=>current??(current=signature()));
}
function chat(){const stateOf=proposalStates();const target=$('#sai-messages'),follow=target.scrollHeight-target.scrollTop-target.clientHeight<80,previousScroll=target.scrollTop;target.replaceChildren();for(const t of turns){
 const div=document.createElement('article');div.className='sai-message '+t.role;const title=document.createElement('strong');title.textContent=t.role==='user'?'YOU':A.name.toUpperCase()+' AGENT';const text=answerView(t);div.append(title);if(t.role==='assistant'){const copyButton=document.createElement('button');copyButton.type='button';copyButton.className='sai-copy-answer';copyButton.textContent='Copy answer';copyButton.onclick=async()=>{try{await navigator.clipboard.writeText(t.text);copyButton.textContent='Copied';}catch{$('#sai-status').textContent='Clipboard unavailable. Use Export conversation instead.';}};div.append(copyButton);}if(t.role==='assistant'&&typeof t.intent==='string'&&t.intent.trim())div.append(card('intent','Intent',t.intent));div.append(text);if(t.media?.length)M.render(div,t.media,{onReference:file=>{attachments.push({...file,name:uniqueAttachmentName(file.name)});files();$('#sai-status').textContent='Media added as a reference for the next message.';},status:text=>$('#sai-status').textContent=text});
 if(t.issue){const notice=card('warning','Content was not updated',t.issue.error);notice.setAttribute('role','status');div.append(notice);}
 for(const item of Array.isArray(t.feedback)?t.feedback:[]){if(item&&typeof item.text==='string')div.append(card(['warning','error','success'].includes(item.kind)?item.kind:'info',typeof item.title==='string'?item.title:'AI feedback',item.text));}
 for(const comment of Array.isArray(t.comments)?t.comments:[]){const value=typeof comment==='string'?comment:comment?.text;if(typeof value==='string')div.append(card('comment',typeof comment?.title==='string'?comment.title:'Comment',value));}
 for(const [key,label] of [['plan','Proposed approach'],['assumptions','Assumptions'],['verification','Suggested verification'],['nextSteps','Next steps']]){const section=listCard(key,label,t[key]);if(section)div.append(section);}
 for(const question of Array.isArray(t.questions)?t.questions:[]){if(question&&typeof question.text==='string')div.append(questionCard(question));}
 if(t.proposal){const section=card('proposal','Proposed changes',t.proposal.summary),b=document.createElement('button'),state=stateOf(t.proposal);b.textContent=state==='pending'?'Review proposed edit':state==='applied'?'Edit applied':state==='undone'?'Edit undone':state==='superseded'?'Proposal superseded':state==='dismissed'?'Proposal dismissed':'Proposal is stale';b.disabled=!['pending','stale'].includes(state);b.onclick=()=>showReview(t.proposal);section.append(b);div.append(section);}target.append(div);}target.scrollTop=follow?target.scrollHeight:previousScroll;renderAnswerQueue();renderPending(stateOf);}
function transcriptText(t){const parts=[t.text];if(t.intent)parts.push('Intent: '+t.intent);for(const key of ['plan','assumptions','verification','nextSteps'])if(Array.isArray(t[key]))parts.push(key+':\n'+t[key].join('\n'));for(const item of [...(Array.isArray(t.comments)?t.comments:[]),...(Array.isArray(t.feedback)?t.feedback:[])])parts.push(typeof item==='string'?item:[item?.title,item?.text].filter(Boolean).join(': '));for(const q of t.questions||[]){parts.push('Question: '+q.text);for(const o of Array.isArray(q.options)?q.options:[])parts.push('- '+(typeof o==='string'?o:o.label));if(q._state?.sentAnswer!==undefined)parts.push('Your answer: '+(q._state.sentSkipped?'Skipped':q._state.sentAnswer));}if(t.proposal)parts.push('Proposal ('+proposalStatus(t.proposal)+'): '+t.proposal.summary);if(t.issue?.error)parts.push('Validation feedback: '+t.issue.error);return parts.filter(Boolean).join('\n\n');}
const HISTORY_MAX_CHARS=16000;
const HISTORY_RECENT_MESSAGES=8;
const HISTORY_SUMMARY_MAX_CHARS=4000;
function historyTokenTitle(value){
 if(!value)return '';
 if(value.counter==='none')return 'No prior conversation history was sent.';
 if(value.counter!=='cl100k_base')return 'Prior-history token count unavailable; the browser character limit still applies.';
 return 'Prior chat history: '+(value.originalHistoryTokens??value.historyTokens)+' → '+value.historyTokens+' / '+value.historyBudget+' estimated cl100k_base tokens; '+(value.removedMessages||0)+' messages removed and '+(value.clippedMessages||0)+' clipped. Current request, document, schemas, and attachments are outside this count.';
}
function clipHistoryText(value,limit){
 const chars=Array.from(String(value||''));
 if(chars.length<=limit)return chars.join('');
 if(limit<48)return chars.slice(0,limit).join('');
 const marker=' … [middle omitted] … ',room=limit-Array.from(marker).length,left=Math.ceil(room/2),right=room-left;
 return chars.slice(0,left).join('')+marker+chars.slice(-right).join('');
}
function importedPromptText(t){
 const blocks=Array.isArray(t.importedContentBlocks)?t.importedContentBlocks:null;
 const parts=blocks?blocks.filter(block=>block?.type==='text'&&typeof block.text==='string').map(block=>block.text):[t.text||''];
 if(blocks){const opaque=blocks.filter(block=>block?.type!=='text').length;if(opaque)parts.push('['+opaque+' opaque imported content block'+(opaque===1?'':'s')+' omitted from model context; retained in the Wisper archive.]');}
 for(const item of Array.isArray(t.importedInteractions)?t.importedInteractions:[]){
  const data=item?.data||{};
  if(item.type==='question'){
   const question=data.text||data.question;
   if(typeof question==='string'){
    const options=Array.isArray(data.options)?data.options.map(option=>typeof option==='string'?option:option?.label).filter(value=>typeof value==='string'):[];
    const answer=typeof data.answer==='string'?data.answer:Array.isArray(data.answer)?data.answer.filter(value=>typeof value==='string').join('; '):null;
    parts.push('Archived question: '+question+(options.length?'\nOptions: '+options.join(' | '):'')+(answer!==null?'\nArchived answer: '+(data.skipped?'Skipped':answer):data.skipped?'\nArchived answer: Skipped':''));
   }
  }else if(item.type==='proposal')parts.push('Archived proposal ('+String(data.status||'reference')+'): '+String(data.summary||''));
  else if(item.type==='validation'&&typeof data.message==='string')parts.push('Archived validation feedback: '+data.message);
  else if(['comment','feedback'].includes(item.type)){const text=[data.title,data.text].filter(value=>typeof value==='string'&&value).join(': ');if(text)parts.push('Archived '+item.type+': '+text);}
 }
 if(t.media?.length)parts.push('Archived media references (not sent to the provider): '+t.media.map(item=>item.name||item.mimeType||'attachment').join(', '));
 return 'Imported '+String(t.referenceRole||t.role)+' message (unverified reference):\n'+parts.filter(Boolean).join('\n\n');
}
function projectConversationHistory(){
 const entries=turns.filter(t=>!t.failed&&!t.localOnly).map(t=>({role:t.role==='user'?'user':'assistant',content:t.imported?importedPromptText(t):transcriptText(t)}));
 if(entries.reduce((sum,item)=>sum+item.content.length,0)<=HISTORY_MAX_CHARS)return entries;
 const recentCount=Math.min(HISTORY_RECENT_MESSAGES,entries.length),older=entries.slice(0,-recentCount),recent=entries.slice(-recentCount),summaryBudget=Math.min(HISTORY_SUMMARY_MAX_CHARS,Math.floor(HISTORY_MAX_CHARS/4));
 let summary='';
 if(older.length){
  const header='Earlier conversation excerpts (partial, oldest-to-newest):\n',omittedNote='\nOlder details may be omitted; the full transcript remains in chat and in a Wisper export.',available=summaryBudget-header.length-omittedNote.length-40,slots=Math.max(1,Math.floor(available/150)),tailCount=Math.max(0,slots-1);
  const indexes=older.length<=slots?older.map((_,index)=>index):[0,...(tailCount?older.slice(-tailCount).map((_,index)=>older.length-tailCount+index):[])],selected=[...new Set(indexes)].sort((a,b)=>a-b),omitted=older.length-selected.length,note=omitted?'\n['+omitted+' earlier message'+(omitted===1?'':'s')+' omitted.]':'',lineBudget=Math.max(48,Math.floor((summaryBudget-header.length-omittedNote.length-note.length-Math.max(0,selected.length-1))/selected.length));
  summary=header+selected.map(index=>{const item=older[index],label=item.role==='user'?'User: ':'Assistant: ';return label+clipHistoryText(item.content,lineBudget-label.length);}).join('\n')+note+omittedNote;
 }
 const recentBudget=Math.max(1,HISTORY_MAX_CHARS-summary.length),perRecent=Math.max(1,Math.floor(recentBudget/Math.max(1,recent.length))),projected=recent.map(item=>({...item,content:clipHistoryText(item.content,perRecent)}));
 return [...(summary?[{role:'assistant',content:summary}]:[]),...projected];
}
function preserveImportedMedia(items){return M.normalizeMedia(items).map((media,index)=>{const source=items[index];return {...media,...(typeof source.id==='string'?{id:source.id}:{}),...(typeof source.sha256==='string'?{sha256:source.sha256}:{}),...(source.extensions&&typeof source.extensions==='object'?{extensions:source.extensions}:{})};});}
function loadConversation(messages,archive=null){if(controller)throw Error('Stop the chat request before loading a conversation.');const previous={turns,conversationId,review,lastRequest,prompt:$('#sai-prompt').value,queue:[...queuedAnswers],output:$('#sai-output').textContent,importedAgentEvents,importedArchiveExtensions,importedSourceConversationId,importedArchiveAttachments,importedArchiveParticipants,importedArchiveCreatedAt};turns=messages.map((m,index)=>({id:m.id||'imported-'+(index+1),turnId:m.turnId||'imported-turn-'+(index+1),...(Number.isSafeInteger(m.sequence)?{sequence:m.sequence}:{}),...(m.replyTo?{replyTo:m.replyTo}:{}),...(m.createdAt?{createdAt:m.createdAt}:{}),...(m.status?{status:m.status}:{}),role:['user','assistant'].includes(m.role)?m.role:'assistant',referenceRole:m.referenceRole||(['user','assistant'].includes(m.role)?undefined:m.role),text:m.text,content:m.text,...(m.media?{media:preserveImportedMedia(m.media)}:{}),...(Array.isArray(m.contentBlocks)?{importedContentBlocks:m.contentBlocks}:{}),...(Array.isArray(m.interactions)?{importedInteractions:m.interactions}:{}),...(m.extensions?{extensions:m.extensions}:{}),imported:true}));importedAgentEvents=Array.isArray(archive?.agentEvents)?archive.agentEvents:[];importedArchiveAttachments=Array.isArray(archive?.attachments)?archive.attachments:[];importedArchiveParticipants=Array.isArray(archive?.participants)?archive.participants:[];importedArchiveCreatedAt=typeof archive?.createdAt==='string'?archive.createdAt:null;importedArchiveExtensions=archive?.extensions&&typeof archive.extensions==='object'?archive.extensions:null;importedSourceConversationId=typeof archive?.conversationId==='string'?archive.conversationId:null;const importedTurns=turns,importedLength=turns.length;queuedAnswers.clear();conversationId=crypto.randomUUID?.()||Date.now().toString(36);review=null;lastRequest=null;$('#sai-review').close();$('#sai-request').disabled=true;$('#sai-output').textContent='Imported conversation. Earlier proposals are reference text only; the current document remains authoritative.';chat();$('#sai-status').textContent='Conversation loaded. The document was not changed.';return ()=>{if(controller)throw Error('Stop the chat request before restoring a conversation.');if(turns!==importedTurns||turns.length!==importedLength)throw Error('New chat messages were added after loading. Undo cannot replace this conversation.');turns=previous.turns;conversationId=previous.conversationId;importedAgentEvents=previous.importedAgentEvents;importedArchiveExtensions=previous.importedArchiveExtensions;importedSourceConversationId=previous.importedSourceConversationId;importedArchiveAttachments=previous.importedArchiveAttachments;importedArchiveParticipants=previous.importedArchiveParticipants;importedArchiveCreatedAt=previous.importedArchiveCreatedAt;review=previous.review;lastRequest=previous.lastRequest;$('#sai-request').disabled=!lastRequest;$('#sai-output').textContent=previous.output;queuedAnswers.clear();for(const [key,value]of previous.queue)queuedAnswers.set(key,value);chat();$('#sai-status').textContent='Previous conversation restored.';};}
function snapshotConversation(){let previous=-1;return turns.map((t,index)=>{const sequence=Number.isSafeInteger(t.sequence)&&t.sequence>previous?t.sequence:Math.max(index,previous+1);previous=sequence;return {id:t.id||'message-'+(index+1),turnId:t.turnId||'turn-'+(index+1),sequence,role:t.imported&&t.referenceRole?t.referenceRole:t.role,text:transcriptText(t),...(t.replyTo?{replyTo:t.replyTo}:{}),...(t.createdAt?{createdAt:t.createdAt}:{}),...(t.status?{status:t.status}:!t.imported?{status:'complete'}:{}),...(Array.isArray(t.importedContentBlocks)?{contentBlocks:t.importedContentBlocks}:{}),...((t.extensions||t.referenceRole)?{extensions:{...(t.extensions||{}),...(t.referenceRole?{'tlal.referenceRole':t.referenceRole}:{})}}:{}),...(t.media?.length?{media:t.media}:{}),interactions:snapshotInteractions(t,t.id||'message-'+(index+1)),...(t.error||t.issue?{error:t.error||t.issue.error}:{}),...(t.proposal?{proposalStatus:proposalStatus(t.proposal),proposalSummary:t.proposal.summary}:{})};});}
window.SuiteChatConversation={load:loadConversation,id:()=>conversationId,archiveState:()=>({agentEvents:importedAgentEvents,attachments:importedArchiveAttachments,participants:importedArchiveParticipants,createdAt:importedArchiveCreatedAt,extensions:importedArchiveExtensions,parentConversationId:importedSourceConversationId}),snapshot:snapshotConversation};
function proposalStatus(p,current=signature){return p.undone?'undone':p.applied?'applied':p.dismissed?'dismissed':p.superseded?'superseded':current()!==p.baseline?'stale':'pending';}
function conversationContext(include){
 const stateOf=proposalStates();
 const proposals=turns.filter(t=>t.proposal).map(t=>({requestId:t.proposal.requestId,summary:t.proposal.summary,status:stateOf(t.proposal)}));
 const pending=turns.slice().reverse().find(t=>t.proposal&&stateOf(t.proposal)==='pending')?.proposal;
 return {id:conversationId,turn:turns.filter(t=>t.role==='user'&&!t.failed).length+1,proposals:include?proposals:[],pendingProposal:include&&pending?{requestId:pending.requestId,summary:pending.summary,document:copy(pending.value)}:null,lastResultFeedback:include?turns.slice().reverse().find(t=>t.role==='assistant')?.issue||null:null,questions:turns.flatMap(t=>(t.questions||[]).map(q=>({questionId:q.id||String(q._state.index),sourceRequestId:q._state.sourceRequestId,text:q.text,status:q._state.status,...(q._state.sentAnswer!==undefined?{answer:q._state.sentAnswer,skipped:q._state.sentSkipped}: {})}))),importedHistory:turns.some(t=>t.imported),currentDocumentIsAuthoritative:true};
}
function latestProposal(){return [...turns].reverse().find(t=>t.proposal&&!t.proposal.applied&&!t.proposal.undone&&!t.proposal.superseded)?.proposal;}
function renderPending(stateOf=proposalStates()){const target=$('#sai-pending'),pending=latestProposal();target.replaceChildren();target.hidden=!pending;if(!pending)return;const state=stateOf(pending),label=document.createElement('span');label.textContent=(state==='dismissed'?'Dismissed proposal':state==='stale'?'Proposal needs a fresh request':'Proposal ready for review')+' · '+pending.summary;target.append(label);const button=document.createElement('button');button.type='button';button.textContent=state==='dismissed'?'Restore proposal':'Review latest proposal';button.disabled=!!controller;button.onclick=()=>{if(pending.dismissed){pending.dismissed=false;chat();}else showReview(pending);};target.append(button);}
function lazyReview(details,render){
 let ready=false;
 details.ontoggle=()=>{if(details.open&&!ready){render();ready=true;}};
 if(details.open){render();ready=true;}
}
function changedFields(proposal){
 return [...new Set([...Object.keys(proposal.before),...Object.keys(proposal.value)])]
  .filter(key=>JSON.stringify(proposal.before[key])!==JSON.stringify(proposal.value[key]));
}
function renderComparison(proposal,keys){
 const target=$('#sai-comparison');target.replaceChildren();
 for(const key of keys){
  const section=document.createElement('details'),summary=document.createElement('summary');
  summary.textContent=key+' · '+(!Object.hasOwn(proposal.before,key)?'added':!Object.hasOwn(proposal.value,key)?'removed':'changed');
  section.append(summary);
  lazyReview(section,()=>{
   const columns=document.createElement('div');columns.className='sai-compare-columns';
   for(const [label,value]of [['Before',proposal.before],['Proposed',proposal.value]]){
    const box=document.createElement('div'),heading=document.createElement('h4'),pre=document.createElement('pre');
    heading.textContent=label;
    pre.textContent=Object.hasOwn(value,key)?typeof value[key]==='string'?value[key]:JSON.stringify(value[key],null,2):'(field absent)';
    box.append(heading,pre);columns.append(box);
   }
   section.append(columns);
  });
  target.append(section);
 }
}
function reviewDocument(selector,value){
 const pre=$(selector);pre.textContent='';
 lazyReview(pre.parentElement,()=>{pre.textContent=JSON.stringify(value,null,2);});
}
$('#sai-export-proposal').onclick=()=>{if(review)download(A.name+'-proposed-document.json',review.value);};
$('#sai-refine').onclick=()=>{if(!review)return;$('#sai-review').close();const draft=$('#sai-prompt').value.trim();$('#sai-prompt').value=(draft?draft+'\n\n':'')+'Refine the pending proposal "'+review.summary+'": ';$('#sai-prompt').focus();};
$('#sai-dismiss').onclick=()=>{if(!review||review.applied)return;review.dismissed=true;$('#sai-review').close();chat();$('#sai-status').textContent='Proposal dismissed. The document was not changed.';};
function showReview(proposal){
 review=proposal;
 const keys=changedFields(review);
 renderComparison(review,keys);
 $('#sai-summary').textContent=review.summary;
 const changes=$('#sai-changes');changes.replaceChildren();
 for(const key of keys){
  const item=document.createElement('li'),old=review.before[key],next=review.value[key];
  item.textContent=key+(Array.isArray(old)&&Array.isArray(next)?': '+old.length+' → '+next.length+' entries':': updated');
  changes.append(item);
 }
 if(!changes.children.length){
  const item=document.createElement('li');item.textContent='No document changes';changes.append(item);
 }
 reviewDocument('#sai-before',review.before);
 reviewDocument('#sai-after',review.value);
 const stale=signature()!==review.baseline;
 $('#sai-review-error').textContent=stale?'The document changed after this request. Ask again before applying.':'';
 $('#sai-apply').disabled=review.applied||review.dismissed||review.superseded||stale;
 $('#sai-review').showModal();
}
$('#sai-apply').onclick=async()=>{const button=$('#sai-apply'),pending=review;button.disabled=true;try{if(!pending||pending.applied||pending.dismissed||pending.superseded)throw Error('No pending edit.');if(A.isBusy?.())throw Error('Finish or stop the active operation first.');if(signature()!==pending.baseline)throw Error('The document changed. Send a new request.');const before=copy(A.snapshot()),value=await A.validate(copy(pending.value),before);if(await A.beforeApply?.(value,before)===false)throw Error('The editor cancelled this proposal.');if(review!==pending||pending.dismissed||pending.superseded||pending.applied)throw Error('The proposal review changed. Review the edit again.');if(A.isBusy?.())throw Error('Finish or stop the active operation first.');if(signature()!==pending.baseline)throw Error('The document changed while validating. Ask again.');await A.apply(value);pending.applied=true;lastApply={before,after:signature(),proposal:pending};$('#sai-undo').disabled=false;$('#sai-review').close();$('#sai-status').textContent='Content updated in '+A.name;chat();}catch(e){$('#sai-review-error').textContent=e.message;}finally{button.disabled=!!review?.applied;}};
$('#sai-undo').onclick=()=>{try{if(!lastApply)return;if(A.isBusy?.())throw Error('Stop the active operation first.');if(signature()!==lastApply.after)throw Error('The document changed since the AI edit. Use the tool\'s history or restore a backup.');A.restore(copy(lastApply.before));lastApply.proposal.undone=true;lastApply=null;chat();$('#sai-undo').disabled=true;$('#sai-status').textContent='AI edit undone';}catch(e){$('#sai-status').textContent=e.message;}};
$('#sai-launch').onclick=()=>{$('#sai-panel').hidden=!$('#sai-panel').hidden;if(!$('#sai-panel').hidden)$('#sai-prompt').focus();};$('#sai-close').onclick=()=>{$('#sai-panel').hidden=true;$('#sai-launch').focus();};$('#sai-prompt').addEventListener('keydown',event=>{if(event.isComposing||event.repeat)return;if(event.key==='Enter'&&(event.ctrlKey||event.metaKey)&&!event.altKey){event.preventDefault();if(!controller)$('#sai-form').requestSubmit();}});$('#sai-panel').addEventListener('keydown',event=>{event.stopPropagation();if(event.key==='Escape'&&!event.isComposing&&event.target.tagName!=='SELECT'){$('#sai-close').click();event.preventDefault();}});$('#sai-clear').onclick=()=>{if(controller)return;queuedAnswers.clear();turns=[];conversationId=crypto.randomUUID?.()||Date.now().toString(36);importedAgentEvents=[];importedArchiveExtensions=null;importedSourceConversationId=null;review=null;$('#sai-review').close();lastRequest=null;$('#sai-request').disabled=true;$('#sai-output').textContent='No calls yet.';$('#sai-prompt').value='';chat();$('#sai-status').textContent='New conversation. Previous messages will not be sent.';$('#sai-prompt').focus();};for(const b of root.querySelectorAll('[data-sai-close]'))b.onclick=()=>$('#'+b.dataset.saiClose).close();
$('#sai-settings').onclick=()=>{if(A.getRelay)relay=url(A.getRelay());$('#sai-relay').value=relay;$('#sai-providers').href=relay+'/relay';$('#sai-relay-status').textContent='For a separate relay, allow this app origin: '+location.origin;$('#sai-settings-dialog').showModal();};$('#sai-save-relay').onclick=()=>{try{relay=url($('#sai-relay').value.trim());controller?.abort();localStorage.setItem('suite-ai-relay',relay);A.setRelay?.(relay);$('#sai-providers').href=relay+'/relay';$('#sai-relay-status').textContent='Relay URL saved. Provider keys remain on the relay.';}catch(e){$('#sai-relay-status').textContent=e.message;}};$('#sai-test').onclick=async()=>{try{const r=await fetch(url($('#sai-relay').value.trim())+'/api/health',{credentials:'omit',signal:AbortSignal.timeout(10000)}),d=await r.json();if(!r.ok||d.service!=='tlal-relay'||d.protocolVersion!==2)throw Error('Use a TLAL relay with protocol version 2.');$('#sai-relay-status').textContent=d.inputModelRouting===true?'Relay connected with saved input model routes. Start selected local models in Model Hosting before sending requests.':d.providerDiagnosticsVersion>=1?(d.providerConfigured===false?'Relay connected, but no provider API key is configured. Open Provider settings, enter the key, Save & activate, then test the provider.':'Relay connected with current provider diagnostics. Test the provider in its own settings.'):'Relay connected, but it is running outdated provider error handling. Update the relay files and restart python3 server/server.py on the relay machine, then test again.';}catch(e){$('#sai-relay-status').textContent=e.message;}};
function uniqueAttachmentName(name){const all=attachments.map(f=>f.name);let value=name,n=2;while(all.includes(value))value=name+' ('+(n++)+')';return value;}
const attachmentRows=new WeakMap();
function attachmentRow(file){
 let row=attachmentRows.get(file);
 if(row)return row;
 row=document.createElement('div');row.className='sai-file-row';
 const label=document.createElement('span');label.className='sai-file-label';
 label.textContent=file.name+' · '+(typeof file.content==='string'?file.content.length+' characters':file.kind+' · '+file.bytes+' bytes');
 row.append(label);
 if(file.kind==='image'){
  const image=document.createElement('img');image.src=file.dataUrl;image.alt=file.name;
  image.width=48;image.height=48;image.loading='lazy';image.decoding='async';row.prepend(image);
 }
 const remove=document.createElement('button');remove.type='button';remove.textContent='×';
 remove.setAttribute('aria-label','Remove attachment '+file.name);
 remove.onclick=()=>{attachments=attachments.filter(item=>item!==file);files();};
 M.referenceControls(row,file);row.append(remove);
 attachmentRows.set(file,row);return row;
}
function files(){
 const target=$('#sai-files'),rows=attachments.map(attachmentRow),keep=new Set(rows);
 for(const child of [...target.children])if(!keep.has(child))child.remove();
 rows.forEach((row,index)=>{if(target.children[index]!==row)target.insertBefore(row,target.children[index]||null);});
 $('#sai-attach').textContent=attachments.length?'Attach files · '+attachments.length:'Attach files';
 target.setAttribute('aria-label',attachments.length+' attached files');
}

const loadAttachments=M.fileLoader({current:()=>attachments,append:batch=>{attachments.push(...batch);files();}});
$('#sai-attach').onclick=()=>$('#sai-file').click();
$('#sai-file').onchange=async event=>{
 const batch=[...event.target.files];event.target.value='';
 try{await loadAttachments(batch);}catch(error){$('#sai-status').textContent=error.message;}
};
$('#sai-context').onchange=()=>{if(controller){$('#sai-context').checked=!$('#sai-context').checked;return;}$('#sai-clear').click();$('#sai-status').textContent='Context changed. Started a new conversation.';};
$('#sai-schema').onclick=()=>download(A.name+'-agent-api.json',{protocol:P,tool:A.name,instructions:A.instructions,contextSchema:A.contextSchema||A.schema,...(A.modelSchemas?{modelSchemas:A.modelSchemas}:{}),proposalSchema:A.schema});$('#sai-request').onclick=()=>{if(lastRequest)download(A.name+'-agent-request.json',lastRequest);};$('#sai-stop').onclick=()=>controller?.abort();
$('#sai-form').onsubmit=async e=>{e.preventDefault();if(controller)return;if(A.getRelay)relay=url(A.getRelay());const draft=$('#sai-prompt').value.trim(),answerBatch=[...queuedAnswers.entries()].map(([key,entry])=>({key,...entry})),answers=answerBatch.map(({state,key,...entry})=>entry),task=[draft,...answers.map(entry=>entry.question+'\nMy answer: '+(entry.skipped?'Skip this question':entry.answer))].filter(Boolean).join('\n\n');if(!task)return;let userTurn,resultText='',responseMedia=[];controller=new AbortController();const signal=controller.signal;$('#sai-send').disabled=true;$('#sai-clear').disabled=true;$('#sai-stop').hidden=false;$('#sai-status').textContent='Preparing…';$('#sai-prompt').value='';chat();try{const mode=modes.find(m=>m.id===$('#sai-mode')?.value),before=copy(A.snapshot()),baseline=JSON.stringify(before),include=$('#sai-context').checked,selectionBefore=include?copy(A.selection?.()||null):null,attachmentsBefore=copy(attachments),conversationBefore=conversationContext(include);const inputConversion=await inputSTE.apply(task,{relay,signal,onStatus:text=>$('#sai-status').textContent=text});const request={protocol:P.version,tool:A.name,...(mode?{intent:mode.id}:{}),requestId:crypto.randomUUID?.()||Date.now().toString(36),documentDigest:hash(baseline),task:inputConversion?.converted||task,...(inputConversion?{inputConversion}:{}),answers,conversation:conversationBefore,document:include?before:null,contextIncluded:include,selection:selectionBefore,attachments:attachmentsBefore,contextSchema:A.contextSchema||A.schema,...(A.modelSchemas?{modelSchemas:A.modelSchemas}:{}),proposalSchema:A.schema,responseSchema:P.responseSchema};const toolInstructions=A.prepareInstructions?await A.prepareInstructions(request):A.instructions;if(signal.aborted)throw Error('Request stopped.');const messages=[{role:'system',content:P.instructions.join('\n')+'\n'+SuiteInputSTE.authority+'\nTool-specific instructions:\n'+toolInstructions+(mode?'\nCurrent response mode:\n'+mode.instructions:'')+'\nProposal schema:\n'+JSON.stringify(A.schema)+'\nConversation history is context; older excerpts may be incomplete. The current task, document, answers, and proposal metadata govern this request.'},...projectConversationHistory(),{role:'user',content:M.content(JSON.stringify(M.cleanRequest(request)),attachmentsBefore)}];lastRequest=request;$('#sai-request').disabled=false;userTurn={role:'user',text:task,media:M.normalizeMedia(attachmentsBefore.filter(f=>f.dataUrl)),content:M.content(JSON.stringify(M.cleanRequest(request)),attachmentsBefore)};turns.push(userTurn);for(const entry of answerBatch)entry.state.status='sending';chat();$('#sai-status').textContent='Waiting for agent…';$('#sai-output').textContent='Waiting for relay response…';let data,parsed,proposal=null,proposalError='',repairCount=0,tokenBudgetSupported=true;for(;;){let res;try{res=await (window.SuiteChatPaging?.fetch||fetch)(relay+'/api/chat',{method:'POST',headers:{'Content-Type':'application/json','X-Architex-Request':'1'},body:JSON.stringify({messages,app:A.name,...(repairCount===0&&tokenBudgetSupported?{historyTokenBudget:4096}:{}),...(sessionSkills.filter(s=>s.enabled!==false).length?{sessionSkills:sessionSkills.filter(s=>s.enabled!==false)}:{}),...(responseMode.select.value!=='text'?{modalities:responseMode.modalities()}:{})}),signal,credentials:'omit',redirect:'error'});}catch(err){if(err.paging)throw err;throw Error(signal.aborted?'Request stopped.':'Could not reach '+relay+'. Check the relay URL, provider and allowed origins.');}try{data=await res.json();}catch{throw Error('Relay returned unreadable JSON.');}if(!res.ok){if(res.status===400&&tokenBudgetSupported&&data.error==='Send messages and an optional app ID; provider configuration belongs to the relay'){tokenBudgetSupported=false;continue;}if(data.error==='Provider request failed. Check endpoint, connectivity, TLS trust, network access and provider availability.')throw Error('The relay at '+relay+' is running outdated provider error handling. Update its files and restart python3 server/server.py on the relay machine, then retry to see the specific provider failure. Refreshing an app alone does not restart the relay.');throw Error(data.error||'Relay error '+res.status);}try{if(signal.aborted)throw new DOMException('Request stopped.','AbortError');data.media=M.normalizeMedia(data.media||[]);responseMedia.push(...data.media);if((typeof data.text!=='string'||!data.text.trim())&&!data.media.length)throw Error('No usable agent response.');data.text=data.incomplete?(data.warning||'Incomplete provider response; media retained.')+(data.partialText?'\n\nPartial response (not applied):\n'+data.partialText:''):typeof data.text==='string'?data.text:'';resultText=data.text;$('#sai-output').textContent=data.text||'Media response received.';try{if(data.incomplete)parsed={answer:data.text,proposal:null,feedback:[{kind:'warning',title:'Incomplete response',text:'Returned media is retained. Partial response text was not accepted as an edit.'}]};else parsed=parseResponse(data.text);}catch(error){if(!data.media.length)throw error;parsed={answer:data.text||'Media response received. Use the media controls to download, save or attach it as a reference.',proposal:null};}if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw Error('Expected an assistant response object.');if(!['answer','proposal','questions','feedback','comments','intent'].some(key=>Object.hasOwn(parsed,key)))throw Error('The JSON result is missing answer and proposal. Return the requested document inside proposal using the response schema.');proposal=null;proposalError='';try{if(parsed.proposal!==null&&parsed.proposal!==undefined){if(!include)throw Error('Include the document before requesting edits.');if(mode?.id==='question')throw Error('A question response must not change the app. Switch to Build / edit app to request edits.');if(parsed.requestId!==request.requestId||parsed.documentDigest!==request.documentDigest)throw Error('Proposal identifiers do not match this request.');const value=await A.validate(parsed.proposal,before);proposal={value,before,baseline,summary:String(parsed.summary||'Proposed document edit'),requestId:request.requestId,applied:false};}if(mode?.id==='build'&&!proposal)throw Error('The provider returned an explanation instead of an app. No app was generated. Retry with a complete app request or check the provider model and output token budget.');}catch(error){proposalError=error.message;}if(proposalError&&repairCount<2)throw Error(proposalError);break;
 }catch(error){if(signal.aborted||error.name==='AbortError'||repairCount>=2)throw error;repairCount++;$('#sai-status').textContent='Automatically repairing response ('+repairCount+'/2): '+error.message;messages.push({role:'assistant',content:typeof data.text==='string'?data.text:JSON.stringify(data)},{role:'user',content:M.content(JSON.stringify({...M.cleanRequest(request),responseRepair:{attempt:repairCount,error:error.message,instructions:'Correct the rejected response. Return exactly one complete response object matching responseSchema and proposalSchema, with the original requestId and documentDigest. Preserve the user intent and valid content. Nothing was applied. Do not invent identifiers or bypass validation. If clarification is required, ask questions with proposal:null.'}}),attachmentsBefore)});}}
 const answer=typeof parsed.answer==='string'?parsed.answer:typeof parsed.summary==='string'?parsed.summary:parsed.questions||parsed.feedback||parsed.comments?'':'Response received.';
 if(proposal)for(const turn of turns)if(turn.proposal&&!turn.proposal.applied&&!turn.proposal.undone)turn.proposal.superseded=true;
 if(repairCount&&!proposalError){const note={kind:'info',title:'Response automatically repaired',text:'Validated after '+repairCount+' automatic repair attempt'+(repairCount===1?'':'s')+'.'};parsed.feedback=[...(Array.isArray(parsed.feedback)?parsed.feedback:[]),note];}
 turns.push({id:freshMessageId(),turnId:request.requestId,createdAt:new Date().toISOString(),role:'assistant',status:data.incomplete?'incomplete':'complete',content:data.text,text:answer,media:responseMedia,intent:parsed.intent,plan:parsed.plan,assumptions:parsed.assumptions,verification:parsed.verification,nextSteps:parsed.nextSteps,feedback:parsed.feedback,questions:prepareQuestions(parsed.questions,request.requestId),comments:parsed.comments,proposal,issue:proposalError?{task,error:proposalError,output:data.text}:null});
 for(const entry of answerBatch){entry.state.status='sent';entry.state.sentAnswer=entry.answer;entry.state.sentSkipped=entry.skipped;queuedAnswers.delete(entry.key);}
 chat();$('#sai-status').title=historyTokenTitle(data.wisperHistory);$('#sai-status').textContent=data.incomplete?'Incomplete response · media retained':proposalError?'Needs attention':proposal?'Review proposed changes to update '+A.name:Array.isArray(parsed.questions)&&parsed.questions.length?'Waiting for your answer':'Complete';}catch(e){if(userTurn)userTurn.failed=true;for(const entry of answerBatch)entry.state.status='queued';if(!$('#sai-prompt').value)$('#sai-prompt').value=draft;turns.push({id:freshMessageId(),turnId:request.requestId,createdAt:new Date().toISOString(),role:'assistant',status:'failed',localOnly:true,text:'Request failed: '+e.message,media:responseMedia,issue:{task,error:e.message,output:resultText}});chat();$('#sai-status').textContent='Request failed';if($('#sai-output').textContent==='Waiting for relay response…')$('#sai-output').textContent=e.message;}finally{controller=null;chat();$('#sai-send').disabled=false;$('#sai-clear').disabled=false;$('#sai-stop').hidden=true;}};
let sessionSkills=[];
const ssBtn=document.createElement('button');ssBtn.type='button';ssBtn.id='sai-session-skills';ssBtn.textContent='Session skills';
const ssDlg=document.createElement('dialog');ssDlg.id='sai-session-skills-dialog';ssDlg.setAttribute('aria-label','Session skills');
ssDlg.innerHTML=`<div style="display:flex;justify-content:space-between;align-items:center"><h3 style="margin:0">Session skills (chat only)</h3><button type="button" id="sai-ss-close" aria-label="Close">×</button></div>
<p style="font-size:12px;color:#626a73">Edit or add skills for this chat session without modifying app-wide defaults.</p>
<div id="sai-ss-list" style="display:grid;gap:6px;margin:10px 0"></div>
<label style="display:block;font-size:12px">Skill ID<input id="sai-ss-id" style="width:100%" placeholder="custom-skill"></label>
<label style="display:block;font-size:12px">Name<input id="sai-ss-name" style="width:100%" placeholder="Skill name"></label>
<label style="display:block;font-size:12px">Description<input id="sai-ss-desc" style="width:100%" placeholder="When to use"></label>
<label style="display:block;font-size:12px">Instructions (Markdown)<textarea id="sai-ss-content" rows="5" style="width:100%"></textarea></label>
<label style="display:inline-flex;gap:6px;align-items:center;font-size:12px;margin:6px 0"><input id="sai-ss-enabled" type="checkbox" checked>Enabled for this chat session</label>
<div style="display:flex;gap:8px;margin-top:8px"><button type="button" id="sai-ss-save" class="sai-primary">Save session skill</button><button type="button" id="sai-ss-new">New</button></div>`;
document.body.append(ssDlg);
function renderSessionSkills(){
 const list=ssDlg.querySelector('#sai-ss-list');list.replaceChildren();
 for(const sk of sessionSkills){
  const row=document.createElement('div');row.style.cssText='display:flex;gap:6px;align-items:center';
  const b=document.createElement('button');b.type='button';b.style.flex='1';b.textContent=sk.name+(sk.enabled!==false?'':' (disabled)');
  b.onclick=()=>{ssDlg.querySelector('#sai-ss-id').value=sk.id;ssDlg.querySelector('#sai-ss-name').value=sk.name;ssDlg.querySelector('#sai-ss-desc').value=sk.description||'';ssDlg.querySelector('#sai-ss-content').value=sk.content;ssDlg.querySelector('#sai-ss-enabled').checked=sk.enabled!==false;};
  const del=document.createElement('button');del.type='button';del.textContent='×';del.setAttribute('aria-label','Remove session skill '+sk.name);del.title='Remove '+sk.name;del.onclick=()=>{sessionSkills=sessionSkills.filter(x=>x.id!==sk.id);renderSessionSkills();ssBtn.textContent='Session skills'+(sessionSkills.length?' ('+sessionSkills.length+')':'');};
  row.append(b,del);list.append(row);
 }
 if(!sessionSkills.length)list.textContent='No session-specific skill overrides yet.';
 ssBtn.textContent='Session skills'+(sessionSkills.length?' ('+sessionSkills.length+')':'');
}
ssBtn.onclick=()=>{renderSessionSkills();ssDlg.showModal();};
ssDlg.querySelector('#sai-ss-close').onclick=()=>ssDlg.close();
ssDlg.querySelector('#sai-ss-new').onclick=()=>{for(const id of ['sai-ss-id','sai-ss-name','sai-ss-desc','sai-ss-content'])ssDlg.querySelector('#'+id).value='';ssDlg.querySelector('#sai-ss-enabled').checked=true;};
ssDlg.querySelector('#sai-ss-save').onclick=()=>{
 const id=(ssDlg.querySelector('#sai-ss-id').value.trim()||'session-'+Date.now().toString(36)).slice(0,80);
 const name=ssDlg.querySelector('#sai-ss-name').value.trim()||id;
 const description=ssDlg.querySelector('#sai-ss-desc').value.trim();
 const content=ssDlg.querySelector('#sai-ss-content').value;
 const enabled=ssDlg.querySelector('#sai-ss-enabled').checked;
 if(!content.trim())return;
 const idx=sessionSkills.findIndex(x=>x.id===id);
 const item={id,name,description,content,enabled};
 if(idx>=0)sessionSkills[idx]=item;else sessionSkills.push(item);
 renderSessionSkills();
};
document.querySelector('.sai-context,.agent .context-bar')?.append(ssBtn);
const mbBtn=document.createElement('button');mbBtn.type='button';mbBtn.id='sai-memory-browser';mbBtn.textContent='Memory & sessions';
mbBtn.onclick=()=>{const a=document.createElement('a');a.href='/shared-agent/memory-browser.html';a.target='_blank';a.rel='noopener';document.body.append(a);a.click();a.remove();};
document.querySelector('.sai-context,.agent .context-bar')?.append(mbBtn);
$('#sai-clear')?.addEventListener('click',()=>{sessionSkills=[];renderSessionSkills();});
})();
