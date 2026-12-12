'use strict';
const {test}=require('node:test'),assert=require('node:assert/strict');
const {createResponsePicker}=require('../src/web-response-picker.cjs');
function host(){
 const listeners={};let picker;
 const window={createQuickPick:()=>picker={items:[],selectedItems:[],show(){},dispose(){this.disposed=true;},
  onDidHide:fn=>subscribe('hide',fn),onDidAccept:fn=>subscribe('accept',fn)}};
 function subscribe(name,fn){listeners[name]=fn;return {dispose(){delete listeners[name];}};}
 return {vscode:{window},get picker(){return picker;},accept(item){picker.selectedItems=[item];listeners.accept?.();},hide(){listeners.hide?.();}};
}
const wait=async predicate=>{const end=Date.now()+1000;while(!predicate()){if(Date.now()>end)throw Error('Picker did not update');await new Promise(resolve=>setTimeout(resolve,5));}};
const candidate=text=>({id:'0',label:'Code block',text,url:'https://chatgpt.com'});

test('picker keeps response selection in the Quick Pick and requires explicit Use without opening an editor',async()=>{
 const ui=host(),abort=new AbortController();let reads=0,editorOpens=0;
 ui.vscode.workspace={openTextDocument:async()=>{editorOpens++;throw Error('Response text must stay out of the editor');}};
 ui.vscode.window.showTextDocument=async()=>{editorOpens++;throw Error('Response text must stay out of the editor');};
 const select=createResponsePicker(ui.vscode);
 const text='  '.repeat(200)+'{"action":{"tool":"list_files","args":{"limit":100}}}';
 const pending=select({provider:{name:'ChatGPT'},signal:abort.signal,readCandidates:async()=>{reads++;return [candidate(text)];}});
 await wait(()=>ui.picker.items.length);assert.equal(ui.picker.ignoreFocusOut,true);
 assert.ok(ui.picker.items[0].detail.length<=240);
 ui.accept(ui.picker.items[0]);await wait(()=>ui.picker.items.some(item=>item.action==='use'));
 assert.equal(editorOpens,0);assert.equal(ui.picker.disposed,undefined);
 ui.accept(ui.picker.items.find(item=>item.action==='use'));assert.equal(await pending,text);assert.equal(reads,1);assert.equal(ui.picker.disposed,true);assert.equal(editorOpens,0);
});

test('automatic response template is listed first alongside manual selection actions',async()=>{
 const ui=host(),abort=new AbortController();
 const broad=candidate('whole page '.repeat(12)),answer={...candidate('structured answer'),label:'Answer block',templateScore:145,reference:{version:1,origin:'https://chatgpt.com',selector:'.answer'}};
 const pending=createResponsePicker(ui.vscode,{detectTemplate:async values=>values.find(value=>value.templateScore>100)})({provider:{name:'ChatGPT'},signal:abort.signal,readCandidates:async()=>[broad,answer],selectElement:async()=>candidate('clicked'),readScreenshot:async()=>({data:'x'}),selectScreenshot:async()=>candidate('screen')});
 await wait(()=>ui.picker.items.some(item=>item.candidate));assert.equal(ui.picker.items[0].candidate,answer);
 assert.equal(ui.picker.items.some(item=>item.action==='element'),true);assert.equal(ui.picker.items.some(item=>item.action==='screenshot'),true);
 ui.hide();await pending;
});

test('schema-valid current response is ranked first and invalid content has no Use action',async()=>{
 const ui=host(),abort=new AbortController();
 const valid={...candidate('{"sessionId":"s","step":2,"status":"done","plan":"Check output","action":null,"summary":"Complete"}'),validation:{valid:true},afterRequest:true,responseLike:true};
 const invalid={...candidate('{"sessionId":"old","step":1}'),validation:{valid:false,errors:['Response belongs to a different session or step']},afterRequest:true,responseLike:true};
 const pending=createResponsePicker(ui.vscode)({provider:{name:'Gemini'},signal:abort.signal,expectedResponse:{sessionId:'s',step:2,responseSchema:{}},readCandidates:async()=>[invalid,valid]});
 await wait(()=>ui.picker.items.length);assert.equal(ui.picker.items[0].candidate,valid);
 ui.accept(ui.picker.items[0]);await wait(()=>ui.picker.items.some(item=>item.action==='use'));
 assert.equal(ui.picker.items.some(item=>item.candidate===invalid),false);
 ui.accept(ui.picker.items.find(item=>item.action==='use'));assert.equal(await pending,valid.text);
});

test('direct browser selection returns the selected response without opening an editor',async()=>{
 const ui=host(),abort=new AbortController();let editorOpens=0;ui.vscode.workspace={openTextDocument:async()=>{editorOpens++;}};ui.vscode.window.showTextDocument=async()=>{editorOpens++;};
 const picked={...candidate('clicked answer'),reference:{version:1,origin:'https://chatgpt.com',selector:'.answer'}};
 const pending=createResponsePicker(ui.vscode)({provider:{name:'ChatGPT'},signal:abort.signal,readCandidates:async()=>[],selectElement:async()=>picked});
 await wait(()=>ui.picker.items.some(item=>item.action==='element'));ui.accept(ui.picker.items.find(item=>item.action==='element'));
 assert.equal(await pending,'clicked answer');assert.equal(editorOpens,0);
});

test('screenshot selection suspends the picker, then uses the selected response',async()=>{
 const ui=host(),abort=new AbortController();let editorOpens=0;ui.vscode.workspace={openTextDocument:async()=>{editorOpens++;}};ui.vscode.window.showTextDocument=async()=>{editorOpens++;};
 const selected={...candidate('screenshot answer'),reference:{version:1,origin:'https://chatgpt.com',selector:'.answer'}};
 const create=ui.vscode.window.createQuickPick;ui.vscode.window.createQuickPick=()=>{const picker=create();picker.hide=()=>ui.hide();return picker;};
 ui.vscode.ViewColumn={Beside:2};ui.vscode.window.createWebviewPanel=()=>({webview:{set html(value){this.content=value;},onDidReceiveMessage(fn){this.receive=fn;}},onDidDispose(){},reveal(){this.webview.receive({type:'select',xRatio:.5,yRatio:.5});},dispose(){}});
 const pending=createResponsePicker(ui.vscode)({provider:{name:'ChatGPT'},signal:abort.signal,readCandidates:async()=>[],readScreenshot:async()=>({data:'encoded'}),selectScreenshot:async()=>selected});
 await wait(()=>ui.picker.items.some(item=>item.action==='screenshot'));ui.accept(ui.picker.items.find(item=>item.action==='screenshot'));
 await wait(()=>ui.picker.disposed);assert.equal(editorOpens,0);assert.equal(await pending,'screenshot answer');
});

test('refresh gets new browser content and Back does not use a candidate',async()=>{
 const ui=host(),abort=new AbortController();let reads=0;
 const pending=createResponsePicker(ui.vscode)({provider:{name:'Gemini'},signal:abort.signal,readCandidates:async()=>[candidate('answer '+(++reads))]});
 await wait(()=>ui.picker.items.length);ui.accept(ui.picker.items.find(item=>item.action==='refresh'));
 await wait(()=>reads===2&&!ui.picker.busy);assert.equal(ui.picker.items[0].candidate.text,'answer 2');
 ui.accept(ui.picker.items[0]);await wait(()=>ui.picker.items.some(item=>item.action==='back'));
 ui.accept(ui.picker.items.find(item=>item.action==='back'));await wait(()=>reads===3&&!ui.picker.busy);
 ui.accept(ui.picker.items.find(item=>item.action==='wait'));assert.equal(await pending,undefined);
});

test('Stop or automatic completion disposes the picker and ignores late candidate reads',async()=>{
 const ui=host(),abort=new AbortController();let resolveRead;
 const pending=createResponsePicker(ui.vscode)({provider:{name:'Claude'},signal:abort.signal,readCandidates:()=>new Promise(resolve=>resolveRead=resolve)});
 abort.abort();assert.equal(await pending,undefined);assert.equal(ui.picker.disposed,true);
 resolveRead([candidate('late')]);await new Promise(resolve=>setImmediate(resolve));assert.equal(ui.picker.items.length,0);
});

test('picker dismissal returns to automatic collection',async()=>{
 const ui=host(),abort=new AbortController();
 const pending=createResponsePicker(ui.vscode)({provider:{name:'Grok'},signal:abort.signal,readCandidates:async()=>[]});
 ui.hide();assert.equal(await pending,undefined);assert.equal(ui.picker.disposed,true);
});

test('oversized content can be inspected but cannot be used as a truncated result',async()=>{
 const ui=host(),abort=new AbortController();
 const pending=createResponsePicker(ui.vscode)({provider:{name:'Qwen'},signal:abort.signal,readCandidates:async()=>[{...candidate('truncated'),truncated:true}]});
 await wait(()=>ui.picker.items.length);ui.accept(ui.picker.items[0]);await wait(()=>ui.picker.items.some(item=>item.action==='back'));
 assert.equal(ui.picker.items.some(item=>item.action==='use'),false);ui.hide();await pending;
});

test('candidate read failures offer refresh without resending or selecting stale content',async()=>{
 const ui=host(),abort=new AbortController();let reads=0;
 const pending=createResponsePicker(ui.vscode)({provider:{name:'Kimi'},signal:abort.signal,readCandidates:async()=>{if(++reads===1)throw Error('navigation');return [candidate('recovered')];}});
 await wait(()=>ui.picker.items.length);assert.match(ui.picker.placeholder,/Could not read/);
 ui.accept(ui.picker.items.find(item=>item.action==='refresh'));await wait(()=>reads===2&&!ui.picker.busy);
 assert.equal(ui.picker.items[0].candidate.text,'recovered');ui.hide();await pending;
});

test('element reference is saved explicitly without using the current result',async()=>{
 const ui=host(),abort=new AbortController(),saved=[];
 const value={...candidate('result'),reference:{version:1,origin:'https://chatgpt.com',selector:'.answer'}};
 const pending=createResponsePicker(ui.vscode)({provider:{name:'ChatGPT'},signal:abort.signal,readCandidates:async()=>[value],saveReference:async candidate=>saved.push(candidate.reference),clearReference:async()=>saved.push(undefined)});
 await wait(()=>ui.picker.items.length);ui.accept(ui.picker.items[0]);await wait(()=>ui.picker.items.some(item=>item.action==='save'));
 ui.accept(ui.picker.items.find(item=>item.action==='save'));await wait(()=>saved.length===1);
 assert.deepEqual(saved,[value.reference]);assert.equal(ui.picker.disposed,undefined);
 ui.accept(ui.picker.items.find(item=>item.action==='clear'));await wait(()=>saved.length===2);
 ui.accept(ui.picker.items.find(item=>item.action==='use'));assert.equal(await pending,'result');
});
