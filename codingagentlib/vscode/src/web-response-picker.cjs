'use strict';
// VS Code-only host UI; candidate strings remain inert browser text snapshots.
function selectFromScreenshot(vscode,readScreenshot,selectScreenshot,signal){
 return readScreenshot().then(shot=>{
  if(signal.aborted)return null;
  return new Promise((resolve,reject)=>{
   const panel=vscode.window.createWebviewPanel('codingagent.webResultScreenshot','Choose the response in the provider screenshot',vscode.ViewColumn.Beside,{enableScripts:true,retainContextWhenHidden:false});
   const nonce=require('node:crypto').randomBytes(16).toString('hex');
   panel.webview.html='<!doctype html><html><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src &#39;none&#39;; img-src data:; style-src &#39;unsafe-inline&#39;; script-src &#39;nonce-'+nonce+'&#39;;"><meta name="viewport" content="width=device-width,initial-scale=1"><style>body{margin:0;background:#111827;color:#fff;font:14px system-ui}header{position:sticky;top:0;padding:12px 16px;background:#172554;z-index:1;display:flex;align-items:center;justify-content:space-between;gap:16px}button{border:0;border-radius:5px;padding:7px 12px;background:#334155;color:white;font:inherit;cursor:pointer}button:hover{background:#475569}img{display:block;max-width:100%;height:auto;margin:auto;cursor:crosshair}</style></head><body><header><span>Click the answer block in the screenshot. Press Escape or Cancel to return.</span><button id="cancel" type="button">Cancel</button></header><img id="page" alt="Provider browser screenshot; click the answer block to select it" src="data:image/png;base64,'+shot.data+'"><script nonce="'+nonce+'">const vscode=acquireVsCodeApi(),img=document.querySelector(\"#page\");img.addEventListener(\"click\",event=>{const rect=img.getBoundingClientRect();vscode.postMessage({type:\"select\",xRatio:(event.clientX-rect.left)/rect.width,yRatio:(event.clientY-rect.top)/rect.height});});document.querySelector(\"#cancel\").addEventListener(\"click\",()=>vscode.postMessage({type:\"cancel\"}));document.addEventListener(\"keydown\",event=>{if(event.key===\"Escape\")vscode.postMessage({type:\"cancel\"});});</script></body></html>';
   let settled=false;
   const finish=(value,error)=>{if(settled)return;settled=true;signal.removeEventListener('abort',abort);panel.dispose();if(error)reject(error);else resolve(value);};
   const abort=()=>finish(null);signal.addEventListener('abort',abort,{once:true});
   panel.onDidDispose(()=>{if(!settled){settled=true;signal.removeEventListener('abort',abort);resolve(null);}});
   panel.webview.onDidReceiveMessage(message=>{if(message?.type==='cancel'){finish(null);return;}if(message?.type==='select'&&Number.isFinite(message.xRatio)&&Number.isFinite(message.yRatio))Promise.resolve(selectScreenshot(message.xRatio,message.yRatio)).then(value=>finish(value),error=>finish(null,error));});
   panel.reveal(vscode.ViewColumn.Beside,true);
  });
 });
}
function createResponsePicker(vscode,{detectTemplate}={}){
 return async function selectResponse({provider,readCandidates,selectElement,readScreenshot,selectScreenshot,saveReference,clearReference,expectedResponse,detectTemplate:detectResponseTemplate,signal}){
  if(signal.aborted)return;
  const picker=vscode.window.createQuickPick();
  picker.title='RabbitHole · Take '+provider.name+' response';
  picker.placeholder='Automatic detection needs help. Choose the detected template, inspect another block, or select one directly.';
  picker.ignoreFocusOut=true;picker.matchOnDetail=true;
  let done=false,loading=false,chosen,suspending=false;
  const disposables=[];
  return new Promise((resolve,reject)=>{
   const finish=(value,error)=>{
    if(done)return;done=true;signal.removeEventListener('abort',abort);
    for(const disposable of disposables)disposable.dispose();picker.dispose();
    if(error)reject(error);else resolve(value);
   };
   const abort=()=>finish();signal.addEventListener('abort',abort,{once:true});
   const acceptCandidate=async candidate=>{
    if(!candidate||candidate.truncated)throw Error('Choose a smaller visible result element');
    if(expectedResponse&&!candidate.validation?.valid)throw Error('This block does not match the current response schema. Choose the valid current response block.');
    finish(candidate.text);
   };
   const candidateItem=(candidate,template=false)=>({label:(candidate.validation?.valid?'$(check) Valid current response · ':template?'$(sparkle) Detected response template · ':'')+candidate.label,
    description:(candidate.validation?.valid?'Matches session and step · ':candidate.validation?.errors?.length?'Schema check: '+candidate.validation.errors[0]+' · ':'')+candidate.text.length+' characters'+(candidate.reference?' · reusable for future replies':''),
    detail:candidate.text.replace(/\s+/g,' ').slice(0,240),candidate,template});
   const refresh=async()=>{
    if(done||loading)return;loading=true;picker.busy=true;chosen=undefined;
    try{
     const candidates=await readCandidates();if(done)return;
     const template=candidates.filter(candidate=>candidate.validation?.valid).sort((a,b)=>Number(b.afterRequest)-Number(a.afterRequest)||Number(b.responseLike)-Number(a.responseLike)||a.text.length-b.text.length)[0]||await detectResponseTemplate?.(candidates,expectedResponse)||await detectTemplate?.(candidates,expectedResponse);if(done)return;
     const ordered=template?candidates.filter(candidate=>candidate!==template):candidates;
     picker.items=[...(template?[candidateItem(template,true)]:[]),...ordered.map(candidate=>candidateItem(candidate)),
      ...(selectElement?[{label:'$(target) Pick an answer in the provider browser…',description:'Hover to highlight, click the response, or press Esc to cancel',action:'element'}]:[]),
      ...(readScreenshot&&selectScreenshot?[{label:'$(device-camera) Pick an answer from a screenshot…',description:'Click the response block in a screenshot; cancel to return',action:'screenshot'}]:[]),
      {label:'$(refresh) Refresh browser content',action:'refresh'},
      {label:'Continue waiting automatically',action:'wait'}];
     picker.placeholder=candidates.length?'Choose a response to inspect its schema status, then use it if valid.':'No visible content yet. Wait for the answer or refresh the provider page.';
    }catch(error){
     if(done)return;
     picker.items=[...(selectElement?[{label:'$(target) Pick an answer in the provider browser…',description:'Click a highlighted response block; press Esc to cancel',action:'element'}]:[]),...(readScreenshot&&selectScreenshot?[{label:'$(device-camera) Pick an answer from a screenshot…',description:'Click the response block; cancel to return',action:'screenshot'}]:[]),{label:'$(refresh) Refresh browser content',action:'refresh'},
      {label:'Continue waiting automatically',action:'wait'}];
     picker.placeholder='Could not read browser content. Keep the provider page open and refresh.';
    }
    finally{loading=false;if(!done)picker.busy=false;}
   };
   disposables.push(picker.onDidHide(()=>{if(!suspending)finish();}));
   disposables.push(picker.onDidAccept(()=>{void (async()=>{
    if(done||loading)return;
    const item=picker.selectedItems[0];if(!item)return;
    if(item.action==='refresh'||item.action==='back'){await refresh();return;}
    if(item.action==='wait'){finish();return;}
    if(item.action==='element'){try{const candidate=await selectElement();if(done)return;if(candidate?.truncated){picker.placeholder='That element is too large. Select a smaller result block.';return;}if(candidate)await acceptCandidate(candidate);else picker.placeholder='No element selected. Choose a browser block or try direct selection again.';}catch(error){if(!done)picker.placeholder='Could not select from the browser: '+error.message;}return;}
    if(item.action==='screenshot'){suspending=true;picker.hide();let candidate,error;try{candidate=await selectFromScreenshot(vscode,readScreenshot,selectScreenshot,signal);}catch(problem){error=problem;}suspending=false;if(done)return;picker.show();if(error){picker.placeholder='Could not open screenshot selection: '+error.message;return;}if(candidate?.truncated){picker.placeholder='That element is too large. Select a smaller result block.';return;}if(candidate)await acceptCandidate(candidate);else picker.placeholder='No element selected from the screenshot. Try again or select it in the browser.';return;}
    if(item.action==='clear'){await clearReference();if(!done)picker.placeholder='Saved result element removed';return;}
    if(item.action==='save'){if(chosen?.reference&&saveReference){await saveReference(chosen);if(!done)picker.placeholder='Result element saved. Choose Use this result when ready.';}return;}
    if(item.action==='use'){if(chosen&&!chosen.truncated&&(!expectedResponse||chosen.validation?.valid))await acceptCandidate(chosen);return;}
    if(!item.candidate)return;
    chosen=item.candidate;
    if(done)return;
     picker.items=[...(!chosen.truncated&&(!expectedResponse||chosen.validation?.valid)?[{label:'$(check) Use this valid response for the current request',description:chosen.text.length+' characters',action:'use'}]:[]),
     ...(chosen.reference&&saveReference?[{label:'$(bookmark) Save this response element for future requests',action:'save'}]:[]),
     ...(selectElement?[{label:'$(target) Pick a different element in the provider browser…',action:'element'}]:[]),
     ...(readScreenshot&&selectScreenshot?[{label:'$(device-camera) Pick a different element from a screenshot…',action:'screenshot'}]:[]),
     ...(clearReference?[{label:'Remove saved result element',action:'clear'}]:[]),
     {label:'$(arrow-left) Back to detected response choices',action:'back'},
     {label:'$(refresh) Refresh browser content',action:'refresh'},
     {label:'Continue waiting automatically',action:'wait'}];
    picker.placeholder=chosen.truncated?'This response is too large to use. Choose a smaller response block.':!expectedResponse?'Choose Use this response to return the selected content.':chosen.validation?.valid?'Schema check passed for the current session and step. Choose Use this valid response to continue.':'This content does not match the current response schema. Choose another block or continue waiting.';
    picker.show();
   })().catch(error=>finish(undefined,error));}));
   if(signal.aborted){finish();return;}
   picker.show();void refresh();
  });
 };
}
module.exports={createResponsePicker,selectFromScreenshot};
