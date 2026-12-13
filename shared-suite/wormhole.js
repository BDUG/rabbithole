/* Magic-wormhole backend bridge. Only explicit, locally queued data is shared. */
(function(){'use strict';
async function api(data) {
 let response;
 try {
  response=await fetch('/api/wormhole',{
   method:'POST',
   headers:{'Content-Type':'application/json','X-Architex-Request':'1'},
   credentials:'same-origin',
   cache:'no-store',
   redirect:'error',
   body:JSON.stringify(data),
  });
 }catch{
  throw Error(
   'Could not reach the suite server. Start server/server.py to use PC sharing, then try again.',
  );
 }
 let result;
 try{
  result=await response.json();
 }catch{
  throw Error(
   response.ok
    ? 'The suite server returned an unreadable PC-sharing response. Restart server/server.py and retry.'
    : 'PC sharing failed with HTTP '+response.status+'. Update server/server.py and retry.',
  );
 }
 if(!response.ok){
  const message=typeof result?.error==='string'&&result.error.trim()
   ?result.error
   :'Sharing request failed with HTTP '+response.status+'.';
  throw Error(message);
 }
 return result;
}
function id() {
 return crypto.randomUUID().replaceAll('-', '');
}
function errorMessage(error) {
 return error?.message || String(error);
}
function localizedText(source) {
 return window.TLALI18N?.t(source) || source;
}
async function pack(name, file, mime = file.type || 'application/octet-stream', itemId = id()) {
 if (file.size > 8 * 1024 * 1024) {
  throw Error('Files are limited to 8 MiB each.');
 }
 const bytes = new Uint8Array(await file.arrayBuffer());
 let binary = '';
 for (let index = 0; index < bytes.length; index += 32768) {
  binary += String.fromCharCode(...bytes.subarray(index, index + 32768));
 }
 const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
 const digest = [...hash].map((byte) => byte.toString(16).padStart(2, '0')).join('');
 return { id: itemId, name, mime, data: btoa(binary), digest };
}
function blob(item) {
 const bytes = Uint8Array.from(atob(item.data), (character) => character.charCodeAt(0));
 return new Blob([bytes], { type: item.mime });
}
function sizeLabel(size) {
  if (!Number.isFinite(size) || size < 0) return String(size) + " bytes";
  if (size < 1024) return size + " bytes";

  const units = ["KiB", "MiB", "GiB"];
  let value = size / 1024;
  let unitIndex = 0;
  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex++;
  }

  const rounded = new Intl.NumberFormat(undefined, {
    maximumFractionDigits: 1,
  }).format(value);
  const exact = new Intl.NumberFormat().format(size);
  return `${rounded} ${units[unitIndex]} (${exact} bytes)`;
}
async function send(session, name, value, mime) {
 return api({ op: 'send', session, ...await pack(name, value, mime) });
}
async function download(value, name) {
 const url = URL.createObjectURL(value);
 const anchor = document.createElement('a');
 anchor.href = url;
 anchor.download = name;
 try {
  const destination = window.SuiteDiskUI?.getDestination?.() || 'computer';
  const prepared = window.SuiteDiskUI
   ? await window.SuiteDiskUI.download(anchor)
   : (anchor.click(), true);
  if (prepared === false) throw Error('Could not prepare this file. Check the Virtual disk status and retry.');
  return destination === 'disk'
   ? 'Choose Save in the Virtual disk dialog to store '+name+'.'
   : 'Download started: '+name;
 } finally {
  setTimeout(() => URL.revokeObjectURL(url), 30000);
 }
}
function rememberSession(value) {
  try {
    localStorage.setItem("suite-wormhole-files", value);
    localStorageAvailable = true;
    return true;
  } catch {
    localStorageAvailable = false;
    return false;
  }
}

let dialog,
  session = "",
  timer,
  busy = false,
  returnFocus = null,
  pollSequence = 0,
  localStorageAvailable = true;

function files(opener = null) {
  if (opener?.isConnected) returnFocus = opener;
  if (dialog) {
    if (!dialog.open) dialog.showModal();
    files.syncControls?.();
    files.poll?.();
    if (!busy) dialog.querySelector("#wh-code-input")?.focus();
    return;
  }

 dialog=document.createElement('dialog');
 dialog.className='sd-dialog';
 dialog.id='suite-wormhole';
 dialog.setAttribute('aria-label','Share between PCs');
 dialog.innerHTML=`
  <div class="sd-heading">
   <h2>Share between PCs</h2>
   <button id="wh-close" type="button" aria-label="Close file sharing">×</button>
  </div>
  <p>Run the suite server on both PCs. Create a single-use code here and enter it on the other PC. Once paired, both sides can send and receive files.</p>
  <div class="sd-toolbar">
   <button id="wh-create">Create code</button>
   <input id="wh-code-input" placeholder="Code from the other PC" aria-label="Wormhole code">
   <button id="wh-join">Join</button>
   <button id="wh-stop">Disconnect</button>
  </div>
  <label>Saved pairing
   <select id="wh-history"><option value="">New pairing</option></select>
  </label>
  <p id="wh-code" aria-live="polite" aria-atomic="true"></p>
  <p id="wh-status" role="status"></p>
  <label>Send files (8 MiB each)<input id="wh-files" type="file" multiple></label>
  <p id="wh-transfer-status" role="status" aria-live="polite"></p>
  <h3>Out queue</h3>
  <div id="wh-out" role="list" aria-live="polite" aria-relevant="additions removals"></div>
  <h3>In queue</h3>
  <div id="wh-in" role="list" aria-live="polite" aria-relevant="additions removals"></div>
  <p>Incoming files stay in the private inbox until you save them. They are never opened or executed automatically. Queued transfers remain on this PC after disconnecting.</p>`;
 document.body.append(dialog);

const q = (id) => dialog.querySelector("#" + id);
const updateQueueLabels = () => {
  q("wh-out").setAttribute("aria-label", localizedText("Outgoing file queue"));
  q("wh-in").setAttribute("aria-label", localizedText("Incoming file queue"));
};
updateQueueLabels();
window.addEventListener("tlal-locale-change", updateQueueLabels);
window.addEventListener("tlal-locale-ready", updateQueueLabels);
 const status=(text,isError=false)=>{
  const output=q('wh-status');
  output.style.color=isError?'#b04451':'';
  output.setAttribute('role',isError?'alert':'status');
  output.setAttribute('aria-live',isError?'assertive':'polite');
  if(output.textContent!==text)output.textContent=text;
 };
 const lastQueueSignature={in:'',out:''};
function syncControls(){
 q('wh-create').disabled=busy;
 q('wh-code-input').disabled=busy;
 q('wh-join').disabled=busy||!q('wh-code-input').value.trim();
 q('wh-history').disabled=busy;
 q('wh-stop').disabled=busy||!session;
 q('wh-files').disabled=busy||!session;
 for(const button of q('wh-in').querySelectorAll('button'))button.disabled=busy;
 dialog.setAttribute('aria-busy',String(busy));
}
const transferStatus = (text, isError = false) => {
  const output = q("wh-transfer-status");
  output.style.color = isError ? "#b04451" : "";
  output.setAttribute("role", isError ? "alert" : "status");
  output.setAttribute("aria-live", isError ? "assertive" : "polite");
  if (output.textContent !== text) output.textContent = text;
};
const fileCount = (count) =>
  `${count.toLocaleString()} file${count === 1 ? "" : "s"}`;
try {
  session = localStorage.getItem("suite-wormhole-files") || "";
} catch {
  localStorageAvailable = false;
}
function renderQueue(direction, items) {
  const target = q("wh-" + direction);
  const signature = JSON.stringify([
    session,
    items.map((item) => [item.id, item.name, item.size, item.status]),
  ]);
  if (signature === lastQueueSignature[direction]) return;

  const focused = target.contains(document.activeElement)
    ? document.activeElement
    : null;
  const focusItem = focused?.dataset.queueItem;
  const focusAction = focused?.dataset.queueAction;
  lastQueueSignature[direction] = signature;
  target.replaceChildren();

  for (const item of items) {
    const row = document.createElement("p");
    row.setAttribute("role", "listitem");
    row.textContent = item.name + " · " + sizeLabel(item.size) + " · " + item.status;

    if (direction === "in" && item.status === "queued") {
      const save = document.createElement("button");
      save.type = "button";
      save.textContent = "Save file";
      save.disabled = busy;
      save.setAttribute("aria-label", "Save " + item.name);
      save.dataset.queueItem = item.id;
      save.dataset.queueAction = "save";
      save.onclick = async () => {
        if (busy) return;
        const restoreFocus = document.activeElement === save;
        busy = true;
        syncControls();
        transferStatus("Preparing " + item.name + " for saving…");
        try {
          const value = await api({ op: "read", session, id: item.id });
          transferStatus(await download(blob(value), value.name));
        } catch (error) {
          transferStatus(errorMessage(error), true);
        } finally {
          busy = false;
          syncControls();
          if (restoreFocus && dialog.open) {
            if (save.isConnected) save.focus({ preventScroll: true });
            else q("wh-history").focus();
          }
        }
      };

      const remove = document.createElement("button");
      remove.type = "button";
      remove.textContent = "Remove from inbox";
      remove.disabled = busy;
      remove.setAttribute("aria-label", "Remove " + item.name + " from inbox");
      remove.dataset.queueItem = item.id;
      remove.dataset.queueAction = "remove";
      remove.onclick = async () => {
        if (busy) return;
        if (!confirm("Remove this received file from the local inbox? Save a copy first.")) {
          transferStatus(item.name + " remains in the inbox.");
          return;
        }
        const restoreFocus = document.activeElement === remove;
        busy = true;
        syncControls();
        transferStatus("Removing " + item.name + " from the inbox…");
        try {
          await api({ op: "done", session, id: item.id });
          await poll();
          transferStatus(item.name + " removed from the inbox.");
        } catch (error) {
          transferStatus(errorMessage(error), true);
        } finally {
          busy = false;
          syncControls();
          if (restoreFocus && dialog.open) {
            const next = q("wh-in").querySelector("button");
            if (remove.isConnected) remove.focus({ preventScroll: true });
            else if (next) next.focus({ preventScroll: true });
            else q("wh-files").focus();
          }
        }
      };
      row.append(" ", save, " ", remove);
    }

    target.append(row);
  }

  if (focusItem) {
    const next = [...target.querySelectorAll("button")].find(
      (button) =>
        button.dataset.queueItem === focusItem &&
        button.dataset.queueAction === focusAction,
    );
    if (next) next.focus({ preventScroll: true });
    else q("wh-files").focus();
  }
}
async function start(role){
 if(busy)return;
 const previousSession=session;
 let result=null;
 busy=true;
 syncControls();
 transferStatus('');
 status('Checking the sharing service…');
 try{
  const health=await api({op:'health'});
  if(!health.available){
   throw Error('Install server/requirements-wormhole.txt in the server Python environment, then restart.');
  }
  if(session){
   const previous=await api({op:'status',session});
   if(previous.role!==role)session='';
  }
  status(role==='master'?'Creating a pairing code…':'Joining the pairing…');
  const code=role==='participant'?q('wh-code-input').value.trim():'';
  result=await api({op:'start',session:session||undefined,role,kind:'files',code});
  if(role==='participant')q('wh-code-input').value='';
  session=result.id;
  q('wh-history').add(new Option('Current pairing · '+session.slice(0,8),session));
  q('wh-history').value=session;
  const remembered=rememberSession(session);
  await history();
  await poll();
  if(!remembered){
      status(localizedText('Pairing started. Browser storage is unavailable, so it will not be preselected next time. It remains in the pairing list.'));
  }
 }catch(error){
  if(!result){
   session=previousSession;
   q('wh-history').value=session;
   status(errorMessage(error),true);
  }else{
   status('Pairing started, but its status could not be refreshed: '+errorMessage(error),true);
  }
 }finally{
  busy=false;
  syncControls();
 }
}
async function poll(){
 clearTimeout(timer);
 timer=null;
 const request=++pollSequence;
 const requestedSession=session;
 if(requestedSession){
  try{
   const state=await api({op:'status',session:requestedSession});
   if(request!==pollSequence)return;
   if(requestedSession!==session){
    if(dialog.open)timer=setTimeout(poll,1000);
    return;
   }
   status(state.state+(state.error?' · '+state.error:''),Boolean(state.error));
   const codeText=state.code?'Pairing code: '+state.code:'';
   if(q('wh-code').textContent!==codeText)q('wh-code').textContent=codeText;
   for(const direction of ['in','out']){
    renderQueue(direction,state.queue.filter(item=>item.direction===direction));
   }
  }catch(error){
   if(request===pollSequence&&requestedSession===session)status(errorMessage(error),true);
  }
 }else{
  status(localStorageAvailable?'Choose a saved pairing or create a new code.':localizedText('Browser storage is unavailable. Choose a pairing from the list or create a new code.'));
  q('wh-code').textContent='';
  renderQueue('in',[]);
  renderQueue('out',[]);
 }
 if(request===pollSequence&&dialog.open)timer=setTimeout(poll,1000);
}
async function history(){
 const result=await api({op:'sessions'});
 const select=q('wh-history');
 select.replaceChildren(new Option('New pairing',''));
 for(const item of result.sessions.filter(item=>item.kind==='files')){
  const created=new Date(item.created*1000).toLocaleString();
  select.add(new Option(item.role+' · '+created+' · '+item.id.slice(0,8),item.id));
 }
 select.value=session;
}
q('wh-history').onchange=()=>{
 session=q('wh-history').value;
 const selected=session;
 const remembered=rememberSession(selected);
 transferStatus('');
 syncControls();
 poll().finally(()=>{
  if(selected&&selected===session&&!remembered){
   status(localizedText('Pairing selected. Browser storage is unavailable, so it will not be preselected next time. It remains in the pairing list.'));
  }
 });
};
q('wh-code-input').oninput=syncControls;
q('wh-create').onclick=()=>start('master');
q('wh-join').onclick=()=>start('participant');
q('wh-stop').onclick=async()=>{
 if(busy)return;
 const button=q('wh-stop');
 const restoreFocus=document.activeElement===button;
 let stopped=false;
 busy=true;
 button.textContent='Disconnecting…';
 syncControls();
 status('Disconnecting…');
 try{
  if(session){
   await api({op:'stop',session});
   stopped=true;
  }
  await history();
  await poll();
 }catch(error){
  status(stopped?'Disconnected, but pairing status could not be refreshed: '+errorMessage(error):errorMessage(error),true);
 }finally{
  busy=false;
  button.textContent='Disconnect';
  syncControls();
  if(restoreFocus)button.focus({preventScroll:true});
 }
};
const reportFileSelectionCanceled = () => {
 transferStatus('File selection canceled. The transfer queue is unchanged.');
};
q('wh-files').addEventListener('cancel',reportFileSelectionCanceled);
q('wh-files').onchange=async()=>{
 const picker=q('wh-files');
 const selectedFiles=[...picker.files];
 if(!selectedFiles.length){
  reportFileSelectionCanceled();
  return;
 }
 if(busy){
  transferStatus('Wait for the current pairing or transfer to finish.');
  picker.value='';
  return;
 }
 if(!session){
  transferStatus('Create or join a pairing first.');
  picker.value='';
  return;
 }
 busy=true;
 syncControls();
 let sent=0;
 const progressInterval=Math.max(1,Math.ceil(selectedFiles.length/10));
 transferStatus(`Sending ${fileCount(selectedFiles.length)}…`);
 try{
  for(const file of selectedFiles){
   await send(session,file.name,file);
   sent++;
   if(sent%progressInterval===0||sent===selectedFiles.length){
    transferStatus(`Sent ${sent.toLocaleString()} of ${fileCount(selectedFiles.length)}…`);
   }
  }
  await poll();
  transferStatus(`Sent ${fileCount(sent)}.`);
 }catch(error){
  transferStatus(sent
   ?`Sent ${sent.toLocaleString()} of ${fileCount(selectedFiles.length)} before the failure: ${errorMessage(error)}`
   :errorMessage(error),true);
 }finally{
  picker.value='';
  busy=false;
  syncControls();
 }
};
const closeDialog=()=>{
 if(busy&&!window.confirm('The current sharing request, pairing-list load, or transfer will continue in the background. Close PC sharing anyway?')){
  transferStatus('Close canceled. The current operation continues in this dialog.');
  return;
 }
 clearTimeout(timer);
 dialog.close();
};
q('wh-close').onclick=closeDialog;
dialog.addEventListener('cancel',event=>{
 if(busy){event.preventDefault();closeDialog();return;}
 clearTimeout(timer);
});
dialog.addEventListener('close',()=>{
 clearTimeout(timer);
 pollSequence++;
 const topDialog=[...document.querySelectorAll('dialog[open]')].at(-1);
 if(returnFocus?.isConnected&&!returnFocus.disabled&&(!topDialog||topDialog.contains(returnFocus)))returnFocus.focus({preventScroll:true});
 returnFocus=null;
});
dialog.addEventListener('keydown',event=>event.stopPropagation());
 busy=true;
syncControls();
 status('Loading saved pairings…');
dialog.showModal();
history().then(()=>{
 busy=false;
 syncControls();
 if(!dialog.open)return;
 q('wh-code-input').focus({preventScroll:true});
 return poll();
}).catch(error=>{
 busy=false;
 syncControls();
 status(errorMessage(error),true);
 if(dialog.open)q('wh-code-input').focus({preventScroll:true});
});
files.poll=poll;
files.syncControls=syncControls;
}
function poll(){files.poll?.();}
window.SuiteWormhole={api,id,pack,blob,send,files};
})();
