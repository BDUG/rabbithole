/* Shared skills are editable per app; no remote text is rendered as HTML. */
(function () {
 'use strict';
 const A = window.SuiteAgentAdapter;
 const app = A?.name || 'codeiX';
 const base = new URL('../../', document.currentScript.src);
 const style = document.createElement('link');
 style.rel = 'stylesheet';
 style.href = new URL(
  'rabbithole/shared-suite/skills.css?v=skill-touch-checkbox-labels-20261213',
  base,
 ).href;
 document.head.append(style);
 const make = (tag, text) => {
  const node = document.createElement(tag);
  if (text !== undefined) node.textContent = text;
  return node;
 };
const modal = make('dialog');
modal.id = 'suite-skills';
modal.setAttribute('aria-labelledby', 'sk-title');
modal.innerHTML = `
  <div class="sk-head">
    <h2 id="sk-title">Shared skill catalog</h2>
    <button type="button" id="sk-close" aria-label="Close skills">×</button>
  </div>
  <p>Local vector search across indexed skills. Each app has its own editable standard set, used by AI chat and the coding agent on this server.</p>
  <p class="sk-note">External procedures are reference material. They never grant tool permissions or execute automatically. Directory links must be indexed before their contents are available.</p>
  <div class="sk-row">
    <label>App <select id="sk-app"></select></label>
    <button id="sk-reload" type="button">Reload</button>
    <button id="sk-refresh" type="button">Refresh remote sources</button>
  </div>
  <details>
    <summary>Sources and indexing status</summary>
    <div id="sk-sources"></div>
  </details>
  <section>
    <h3>Standard skill set</h3>
    <label><input id="sk-enabled" type="checkbox"> Use this skill set</label>
    <label>Retrieval guidance<textarea id="sk-guidance" rows="2"></textarea></label>
    <label>Maximum retrieved skills<input id="sk-topk" type="number" min="1" max="20"></label>
    <div id="sk-selected"></div>
    <div class="sk-row">
      <button id="sk-save" type="button" class="primary">Save app skill set</button>
      <button id="sk-defaults" type="button">Propose standard set</button>
      <button id="sk-export" type="button">Export set</button>
      <button id="sk-import" type="button">Import set</button>
      <input id="sk-import-file" data-disk-label="App skill set" type="file" accept=".json,application/json" hidden>
    </div>
  </section>
  <section>
    <h3>Find skills</h3>
    <form id="sk-search-form" class="sk-row">
      <input id="sk-query" type="search" aria-label="Search shared skills" placeholder="Search by task, name or topic">
      <select id="sk-kind" aria-label="Skill document type">
        <option value="skill">Indexed skill documents</option>
        <option value="reference">Directory references</option>
        <option value="">All entries</option>
      </select>
      <button type="submit">Search</button>
    </form>
    <div id="sk-results"></div>
    <div class="sk-row">
      <button type="button" id="sk-prev">Previous</button>
      <button type="button" id="sk-next">Next</button>
    </div>
  </section>
  <details id="sk-reader">
    <summary>Skill document</summary>
    <pre id="sk-content"></pre>
    <button id="sk-read-next" type="button">Next document page</button>
  </details>
  <p id="sk-status" role="status" aria-live="polite"></p>`;
const operations = make('fieldset');
operations.className = 'sk-controls';
operations.setAttribute('aria-label', 'Skill catalog controls');
operations.append(...modal.childNodes);
modal.append(operations);
document.body.append(modal);
modal.addEventListener('keydown', (event) => event.stopPropagation());
const q = (selector) => modal.querySelector(selector);
const MAX_SELECTED = 100;
let profile = null,
  defaults = null,
  selection = new Map(),
  cursor = 0,
  nextCursor = 0,
  reader = null,
  dirty = false,
  visibleResults = [],
  selectedTimer = 0,
  searchTicket = 0,
  loadTicket = 0,
  overrides = {},
  editorId = null,
  editorOrigin = null,
  editorDirty = false,
  editorTicket = 0,
  disabled = new Set(),
  working = false,
  modalOrigin = null;
const unsaved=()=>dirty||editorDirty;
let fieldValidationMessage='';
const confirmUnsavedDiscard = action => {
 if (!unsaved()) return true;
 const confirmed = confirm(
  'Discard all unsaved skill-set and instruction changes to ' + action + '?',
 );
 if (!confirmed) status('Canceled. Your unsaved skill-set and instruction changes are unchanged.');
 return confirmed;
};
window.addEventListener('beforeunload',event=>{
 if(!unsaved())return;
 event.preventDefault();
 event.returnValue='';
});
function status(text,error=false){
 const output=q('#sk-status');
 output.classList.toggle('sk-error',error);
 output.setAttribute('role',error?'alert':'status');
 output.setAttribute('aria-live',error?'assertive':'polite');
 output.textContent=text;
}
async function exportLink(link,label){
 const destination=window.SuiteDiskUI?.getDestination?.()||'computer';
 const prepared=window.SuiteDiskUI
  ?await SuiteDiskUI.download(link)
  :(link.click(),true);
 if(prepared===false)throw Error('Could not prepare this export. Check the Virtual disk status and retry.');
 status(destination==='disk'
  ?label+' prepared for saving to Virtual disk.'
  :label+' download started.');
}
async function api(value){
 let response;
 try{
  response=await fetch('/api/skills',{
   method:'POST',
   headers:{'Content-Type':'application/json','X-Architex-Request':'1'},
   body:JSON.stringify(value),
   credentials:'same-origin',
   redirect:'error',
  });
 }catch{
  throw Error('Could not reach the local relay server. Check that server/server.py is running, then try again.');
 }
 let data;
 try{
  data=await response.json();
 }catch{
  throw Error(`The local relay returned an invalid response (HTTP ${response.status}). Try again, or check server/server.py.`);
 }
 if(!data||typeof data!=='object'||Array.isArray(data)){
  throw Error(`The local relay returned an invalid response (HTTP ${response.status}). Try again, or check server/server.py.`);
 }
 if(!response.ok)throw Error(data.error||'Skill catalog unavailable');
 return data;
}
function safeSourceUrl(value){
 try{
  const url=new URL(value);
  return url.protocol==='https:'?url.href:null;
 }catch{
  return null;
 }
}
function restoreActionFocus(originalFocus, skillId, action, editorSkillId, rowIndex) {
 const isUsable = target =>
  target?.isConnected && !target.disabled && target.getClientRects().length > 0;
 const rowFor = id => [...q('#sk-selected').querySelectorAll('.sk-item')]
  .find(item => item.dataset.selectedSkill === id);
 const actionsFor = row => row
  ? [...row.querySelectorAll('[data-skill-action]')]
  : [];
 let target = isUsable(originalFocus) ? originalFocus : null;

 if (!target && skillId) {
  const actions = actionsFor(rowFor(skillId));
  target = actions.find(control =>
   control.dataset.skillAction === action && !control.disabled,
  ) || actions.find(control => !control.disabled);
 }
 if (!target && editorSkillId && selection.has(editorSkillId)) {
  target = actionsFor(rowFor(editorSkillId)).find(control =>
   control.dataset.skillAction === 'edit' && !control.disabled,
  );
 }
 if (!target && rowIndex >= 0) {
  const rows = [...q('#sk-selected').querySelectorAll('.sk-item')];
  const row = rows[Math.min(rowIndex, rows.length - 1)];
  const actions = actionsFor(row);
  target = actions.find(control =>
   control.dataset.skillAction === action && !control.disabled,
  ) || actions.find(control => !control.disabled);
 }
 if (!target && originalFocus?.id === 'sk-import-file') target = q('#sk-import');
 if (!isUsable(target)) target = q('#sk-selected-query');
 if (isUsable(target)) {
  if (target.closest('.sk-item')) target.focus({ preventScroll: true });
  else target.focus();
 }
}
async function run(fn) {
 if (working) return;
 const originalFocus = document.activeElement;
 const activeRow = originalFocus.closest?.('.sk-item');
 const rowIndex = activeRow
  ? [...q('#sk-selected').querySelectorAll('.sk-item')].indexOf(activeRow)
  : -1;
 const skillId = activeRow?.dataset.selectedSkill;
 const action = originalFocus?.dataset.skillAction;
 const editorSkillId = editorId;
 working = true;
 operations.disabled = true;
 modal.setAttribute('aria-busy', 'true');
 draftStatus();
 try {
  await fn();
 } catch (error) {
  status(error.message || String(error), true);
 } finally {
  working = false;
  operations.disabled = false;
  modal.removeAttribute('aria-busy');
  selected();
  draftStatus();
  if (document.activeElement === document.body || document.activeElement === originalFocus) {
   restoreActionFocus(originalFocus, skillId, action, editorSkillId, rowIndex);
  }
 }
}
function selectedSearchText(value) {
 return String(value ?? '').normalize('NFKC').toLocaleLowerCase();
}
function selected() {
 if (selectedTimer) {
  clearTimeout(selectedTimer);
  selectedTimer = 0;
 }
 const list = q('#sk-selected');
 list.setAttribute('aria-busy', 'false');
 const active = document.activeElement;
 const activeRow = active.closest?.('.sk-item');
 const focusSkillId = activeRow?.dataset.selectedSkill;
 const focusAction = active?.dataset.skillAction;
 const query = selectedSearchText(q('#sk-selected-query')?.value.trim() || '');
 const filter = q('#sk-selected-filter')?.value || '';
 const entries = [...selection.entries()];
 const matchesFilter = ([id, doc]) => {
  const searchableText = selectedSearchText(
   [doc.name, id, doc.description || ''].join(' '),
  );
  if (query && !searchableText.includes(query)) return false;
  if (filter === 'edited' && !overrides[id]) return false;
  if (filter === 'custom' && !id.startsWith('custom:')) return false;
  if (filter === 'disabled' && !disabled.has(id)) return false;
  if (filter === 'active' && disabled.has(id)) return false;
  return true;
 };
 const shownEntries = entries.filter(matchesFilter);
 list.replaceChildren();

 for (const [id, doc] of shownEntries) {
  const name = doc.name || id;
  const row = make('div');
  row.className = 'sk-item';
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', 'Selected skill: ' + name);
  row.dataset.selectedSkill = id;
  row.classList.toggle('sk-disabled', disabled.has(id));

  const label = make('div');
  const metadata = doc.kind +
   (id.startsWith('custom:') ? ' · custom' : overrides[id] ? ' · app-specific edit' : '') +
   (doc.fetchError ? ' · fetch unavailable' : '');
  label.append(make('strong', name), make('small', metadata));
  row.append(label);

  const enabledLabel = make('label');
  const enabled = make('input');
  enabled.type = 'checkbox';
  enabled.checked = !disabled.has(id);
  enabled.setAttribute('aria-label', 'Use ' + name);
  enabled.dataset.skillAction = 'toggle';
  enabled.onchange = () => {
   if (enabled.checked) disabled.delete(id);
   else disabled.add(id);
   dirty = true;
   status(
    name + (enabled.checked ? ' enabled' : ' disabled') +
    ' in the draft. Save app skill set to apply.',
   );
   selected();
  };
  enabledLabel.append(enabled, make('span', 'Use'));
  row.append(enabledLabel);

  const edit = make('button', 'Edit instructions');
  edit.type = 'button';
  edit.setAttribute('aria-label', 'Edit instructions for ' + name);
  edit.dataset.editSkill = id;
  edit.dataset.skillAction = 'edit';
  edit.onclick = () => run(() => editSkill(id));
  row.append(edit);

  const duplicate = make('button', 'Duplicate');
  duplicate.type = 'button';
  duplicate.setAttribute('aria-label', 'Duplicate ' + name);
  duplicate.dataset.skillAction = 'duplicate';
  duplicate.onclick = () => run(async () => {
   if (!await editSkill(id)) return;
   editorId = 'custom:' + crypto.randomUUID();
   q('#sk-edit-name').value = (q('#sk-edit-name').value + ' copy').slice(0, 200);
   q('#sk-edit-title').textContent = 'Duplicate as a custom app skill';
   q('#sk-edit-reset').hidden = true;
   editorDirty = true;
   draftStatus();
  });
  row.append(duplicate);

  const index = entries.findIndex(([entryId]) => entryId === id);
  for (const [step, text] of [[-1, '↑'], [1, '↓']]) {
   const move = make('button', text);
   move.type = 'button';
   move.setAttribute('aria-label', 'Move ' + name + (step < 0 ? ' earlier' : ' later'));
   move.dataset.skillAction = step < 0 ? 'move-up' : 'move-down';
   move.disabled = index + step < 0 || index + step >= entries.length;
   move.onclick = () => {
    const ordered = [...selection.entries()];
    [ordered[index], ordered[index + step]] = [ordered[index + step], ordered[index]];
    selection = new Map(ordered);
    dirty = true;
    status(
     name + ' moved ' + (step < 0 ? 'earlier' : 'later') +
     ' in the draft. Save app skill set to apply.',
    );
    selected();
   };
   row.append(move);
  }

  const remove = make('button', 'Remove');
  remove.type = 'button';
  remove.setAttribute('aria-label', 'Remove ' + name + ' from the app skill set');
  remove.dataset.skillAction = 'remove';
  remove.onclick = () => {
  if (
    editorId === id &&
    editorDirty &&
    !confirm('Discard unstaged instructions and remove this skill?')
  ) {
   status('Removal canceled. The selected skill and its unstaged instructions are unchanged.');
   return;
  }
   return run(() => {
    selection.delete(id);
    disabled.delete(id);
    delete overrides[id];
    if (editorId === id) closeEditor();
    dirty = true;
    status(name + ' removed from the draft. Save app skill set to apply.');
   });
  };
  row.append(remove);
  list.append(row);
 }

 for (const button of q('#sk-results').querySelectorAll('button[data-skill]')) {
  const isSelected = selection.has(button.dataset.skill);
  button.disabled = isSelected || selection.size >= MAX_SELECTED;
  button.textContent = isSelected
   ? 'Selected'
   : selection.size >= MAX_SELECTED
    ? 'Set full'
    : 'Add to set';
  const skillName = button.dataset.skillName || button.dataset.skill;
  const label = isSelected
   ? skillName + ' is already selected'
   : selection.size >= MAX_SELECTED
    ? 'Cannot add ' + skillName + ' because the set is full'
    : 'Add ' + skillName + ' to set';
  button.setAttribute('aria-label', label);
 }
 const activeCount = entries.filter(([id]) => !disabled.has(id)).length;
 const referenceCount = entries.filter(([, doc]) => doc.kind === 'reference').length;
 const missingCount = entries.filter(([, doc]) => doc.kind === 'missing').length;
 const selectionSummary =
  selection.size +
  ' selected · ' +
  activeCount +
  ' active · ' +
  referenceCount +
  ' references · ' +
  missingCount +
  ' missing';
 if (selectionCount.textContent !== selectionSummary)
  selectionCount.textContent=selectionSummary;
 addVisible.disabled = selection.size >= MAX_SELECTED ||
  !visibleResults.some(doc => !selection.has(doc.id));
 addVisible.textContent = selection.size >= MAX_SELECTED ? 'Set full' : 'Add visible results';
 removeMissing.disabled = missingCount === 0;
 if (!shownEntries.length) {
  list.textContent = selection.size
   ? 'No selected skills match these filters.'
   : 'No skills selected. Retrieval is empty until skills are added.';
 }

 if (focusSkillId) {
  const row = [...list.querySelectorAll('.sk-item')]
   .find(item => item.dataset.selectedSkill === focusSkillId);
  const target = row && [...row.querySelectorAll('[data-skill-action]')]
   .find(control => control.dataset.skillAction === focusAction);
  const fallback = row && [...row.querySelectorAll('[data-skill-action]')]
   .find(control => !control.disabled);
  const focusTarget = target && !target.disabled ? target : fallback;
  if (focusTarget) focusTarget.focus({ preventScroll: true });
  else $('#sk-selected-query').focus();
 }
 draftStatus();
}
q('#sk-guidance').maxLength=8000;

async function load(){
 const ticket=++loadTicket;
 const target=q('#sk-app').value;
 let data;
 try{data=await api({op:'profile',app:target});}
 catch(error){
  if(ticket===loadTicket&&q('#sk-app').value===target&&profile)q('#sk-app').value=profile.app;
  throw error;
 }
 if(ticket!==loadTicket||q('#sk-app').value!==target)return;

 profile=data.profile;
 defaults=data.defaults;
 q('#sk-preview-result').replaceChildren();
 overrides=structuredClone(profile.overrides||{});
 disabled=new Set(profile.disabled||[]);
 closeEditor();
 selection=new Map(data.selected.map(doc=>[doc.id,doc]));
 q('#sk-enabled').checked=profile.enabled;
 q('#sk-guidance').value=profile.guidance;
 q('#sk-topk').value=profile.topK;
 dirty=false;
 selected();
 let historyWarning='';
 try{await history();}
 catch(error){historyWarning=' · saved history unavailable: '+(error.message||String(error));}
 status('Loaded '+profile.app+' · revision '+profile.revision+historyWarning,Boolean(historyWarning));
}
async function sources(){
 const data=await api({op:'status'});
 const appSelect=q('#sk-app');
 if(!appSelect.options.length){
  for(const id of Object.keys(data.apps)){
   const option=make('option',id);
   option.value=id;
   appSelect.append(option);
  }
  appSelect.value=app;
 }
 summary.textContent =
  (data.counts.skill || 0) +
  ' full skills · ' +
  (data.counts.reference || 0) +
  ' references · ' +
  (data.refreshing
   ? 'refresh in progress'
   : data.offline
    ? 'offline cache'
    : 'online refresh available');
 if(!copyFrom.options.length){
  for(const id of Object.keys(data.apps)){
   const option=make('option',id);
   option.value=id;
   copyFrom.append(option);
  }
 }

 const previousSource=sourceFilter.value;
 sourceFilter.replaceChildren();
 const allSources=make('option','All sources');
 allSources.value='';
 sourceFilter.append(allSources);
 for(const source of data.sources){
  const option=make('option',source.name||source.id);
  option.value=source.id;
  sourceFilter.append(option);
 }
 sourceFilter.value=previousSource;

 const sourceList=q('#sk-sources');
 sourceList.replaceChildren();
 for(const source of data.sources){
  const sourceName=source.name||source.id;
  const row=make('p');
  row.textContent=sourceName+' · '+source.state+' · '+source.documents+' entries'+(source.error?' · '+source.error:'');
  const refresh=make('button','Refresh '+sourceName);
  refresh.type='button';
  refresh.disabled=data.offline||data.refreshing;
  refresh.onclick=()=>run(async()=>{
   await api({op:'refresh',source:source.id});
   await sources();
   status('Refresh requested for '+sourceName+'. Check indexing status to see completion.');
  });
  row.append(make('br'),refresh);
  sourceList.append(row);
 }
 q('#sk-refresh').disabled=data.offline||data.refreshing;
 return data;
}
async function search(offset = 0) {
 const ticket = ++searchTicket;
 const results = q('#sk-results');
 results.setAttribute('aria-busy', 'true');
 resultCount.textContent = 'Searching…';

 try {
  const data = await api({
   op: 'search',
   query: q('#sk-query').value.trim(),
   kind: q('#sk-kind').value || null,
   source: sourceFilter.value || null,
   cursor: offset,
   limit: 15,
  });
  if (ticket !== searchTicket) return;

  visibleResults = data.items;
  resultCount.textContent = data.items.length
   ? 'Showing ' +
     (offset + 1) +
     '–' +
     (offset + data.items.length) +
     ' of ' +
     data.total +
     ' matches'
   : 'No matching entries';
  addVisible.disabled =
   selection.size >= MAX_SELECTED ||
   !data.items.some(doc => !selection.has(doc.id));
  addVisible.textContent =
   selection.size >= MAX_SELECTED ? 'Set full' : 'Add visible results';
  cursor = offset;
  nextCursor = data.nextCursor;
  q('#sk-prev').disabled = cursor === 0;
  q('#sk-next').disabled = data.done;
  results.replaceChildren();

  for (const doc of data.items) {
   const row = make('div');
   row.className = 'sk-item';
   row.setAttribute('role', 'group');
   row.setAttribute('aria-label', 'Skill result: ' + (doc.name || doc.id));
   const content = make('div');
   content.append(
    make('strong', doc.name),
    make('p', doc.description || doc.id),
    make(
     'small',
     (doc.sourceName || doc.source) +
      ' · ' +
      doc.kind +
      ' · ' +
      doc.revision,
    ),
   );

   const sourceUrl = safeSourceUrl(doc.url);
   if (sourceUrl) {
    const link = make('a', 'Source ↗');
    link.setAttribute(
     'aria-label',
     'Open source for ' + (doc.name || doc.id) + ' in a new tab',
    );
    link.title = 'Open source for ' + (doc.name || doc.id) + ' in a new tab';
    link.href = sourceUrl;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    content.append(link);
   }

   const choose = make(
    'button',
    selection.has(doc.id) ? 'Selected' : 'Add to set',
   );
   choose.type = 'button';
   choose.dataset.skill = doc.id;
   choose.dataset.skillName = doc.name || doc.id;
   choose.disabled = selection.has(doc.id);
   choose.setAttribute('aria-label',selection.has(doc.id)
    ?(doc.name||doc.id)+' is already selected'
    :'Add '+(doc.name||doc.id)+' to set');
   choose.onclick = event => {
    const restoreKeyboardFocus=event.detail===0;
    const resultRow=choose.closest('.sk-item');
    selection.set(doc.id, doc);
    dirty = true;
    selected();
    choose.disabled = true;
    choose.textContent = 'Selected';
    status((doc.name||doc.id)+' added to the draft. Save app skill set to apply.');
    if(restoreKeyboardFocus){
     const nextAction=resultRow?.querySelector('button[aria-label^="Read "], button[aria-label^="Index skill document:"]');
     nextAction?.focus({preventScroll:true});
    }
   };

   const read = make(
    'button',
    doc.kind === 'reference' ? 'Index skill document' : 'Read',
   );
   read.type = 'button';
   read.setAttribute(
    'aria-label',
    doc.kind === 'reference'
     ? 'Index skill document: ' + (doc.name || doc.id)
     : 'Read ' + (doc.name || doc.id),
   );
   read.onclick = () =>
    run(async () => {
     if (doc.kind === 'reference') {
      const resolved = await api({ op: 'resolve', id: doc.id });
      if (selection.has(doc.id)) {
       selection.set(doc.id, resolved);
       selected();
      }
      await sources();
      await search(cursor);
      status('Indexed the linked document. Add it to the set for retrieval.');
     } else {
      const value = await api({ op: 'read', id: doc.id });
      pageOffsets = [];
      showReader(value);
     }
    });

   row.append(content, choose, read);
   results.append(row);
  }

  if (!data.items.length) {
   const query = q('#sk-query').value.trim();
   const kind = q('#sk-kind').value;
   const hasSource = Boolean(sourceFilter.value);
   const defaultSkillView = !query && !hasSource && kind === 'skill';
   const hasFilters = Boolean(
    query || hasSource || (kind && !defaultSkillView),
   );
   const empty = make(
    'p',
    defaultSkillView
     ? 'No indexed skill documents are available. Try directory references or check indexing status.'
     : hasFilters
      ? 'No entries match the current search and filters.'
      : 'No skill entries are available. Refresh remote sources or check indexing status.',
   );

   if (defaultSkillView) {
    const showAll = make('button', 'Show all entries');
    showAll.type = 'button';
    showAll.onclick = () => {
     q('#sk-kind').value = '';
     run(() => search()).then(() =>
      q('#sk-kind').focus(),
     );
    };
    empty.append(' ', showAll);
   } else if (hasFilters) {
    const clear = make('button', 'Clear search filters');
    clear.type = 'button';
    clear.onclick = () => {
     q('#sk-query').value = '';
     q('#sk-kind').value = '';
     sourceFilter.value = '';
     run(() => search()).then(() =>
      q('#sk-query').focus(),
     );
    };
    empty.append(' ', clear);
   }
   results.append(empty);
  }
 } catch (error) {
  if (ticket === searchTicket && visibleResults.length) {
   resultCount.textContent =
    'Search failed. Showing ' + visibleResults.length + ' previous result' +
    (visibleResults.length === 1 ? '.' : 's.');
   throw Error(
    (error?.message || String(error)) +
     ' Previous results remain visible; retry the search to update them.',
   );
  }
  if (ticket === searchTicket) {
   resultCount.textContent = 'Search failed. Try again.';
  }
  throw error;
 } finally {
  if (ticket === searchTicket) {
   results.setAttribute('aria-busy', 'false');
  }
 }
}
async function open() {
 const retainDraft=unsaved();
 if (!modal.open) {
  modalOrigin = document.activeElement;
  modal.showModal();
 }
 q('#sk-query').focus({ preventScroll: true });
 await run(async () => {
  await sources();
  if(!retainDraft)await load();
  await search();
  if(retainDraft)status('Unsaved skill-set and instruction changes were retained. Save or discard them before reloading.');
 });
}
modal.addEventListener('close', () => {
 clearTimeout(selectedTimer);
 selectedTimer = 0;
 q('#sk-selected').setAttribute('aria-busy', 'false');
 const origin = modalOrigin;
 modalOrigin = null;
 const originIsAvailable = origin?.isConnected &&
  origin !== document.body &&
  origin !== document.documentElement &&
  !origin.matches(':disabled') &&
  origin.getClientRects().length > 0 &&
  !origin.closest('[inert]');
 const target = originIsAvailable
  ? origin
  : document.querySelector('#suite-skills-open');
 const targetIsAvailable = target?.isConnected &&
  !target.matches(':disabled') &&
  target.getClientRects().length > 0 &&
  !target.closest('[inert]');
 const topDialog = [...document.querySelectorAll('dialog[open]')].at(-1);

 if (targetIsAvailable && (!topDialog || topDialog.contains(target))) {
  target.focus({ preventScroll: true });
 }
});
q('#sk-close').onclick=()=>{
 if(!working)modal.close();
};
modal.oncancel=event=>{
 if(working){
  event.preventDefault();
  status('Wait for the current skill catalog action to finish.');
 }
};
q('#sk-app').onchange=()=>run(async()=>{
 if(!confirmUnsavedDiscard('switch apps')){
  q('#sk-app').value=profile.app;
  return;
 }
 await load();
 await search();
});
q('#sk-reload').onclick=()=>run(async()=>{
 if(!confirmUnsavedDiscard('reload the saved app set'))return;
 await sources();
 await load();
 await search();
});
q('#sk-refresh').onclick=()=>run(async()=>{
 await api({op:'refresh'});
 status('Remote refresh started. Use Check indexing status to see progress; cached documents remain available.');
 q('#sk-refresh').disabled=true;
});
q('#sk-search-form').onsubmit=event=>{
 event.preventDefault();
 run(()=>search());
};
q('#sk-prev').onclick=()=>run(()=>search(Math.max(0,cursor-15))).then(()=>{
 if(q('#sk-prev').disabled)q('#sk-next').focus({preventScroll:true});
});
q('#sk-next').onclick=()=>run(()=>search(nextCursor)).then(()=>{
 if(q('#sk-next').disabled)q('#sk-prev').focus({preventScroll:true});
});
q('#sk-read-next').onclick=()=>run(async()=>{
 if(!reader)return;
 const current=reader;
 const offset=current.nextOffset;
 const value=await api({op:'read',id:current.id,offset,contentHash:current.contentHash});
 if(reader!==current)return;
 pageOffsets.push(current.offset||0);
 showReader(value,offset);
});
function draft(){
 if(editorDirty)throw Error('Stage or cancel the open skill edits before saving or exporting the set.');
 if(!profile)throw Error('Load a skill set first.');
 const guidance=q('#sk-guidance');
 const topK=q('#sk-topk');
 const retrievedCount=Number(topK.value);
 if(guidance.value.length>8000){
  fieldValidationMessage='Keep retrieval guidance within 8,000 characters.';
  guidance.setAttribute('aria-invalid','true');
  guidance.setAttribute('aria-errormessage','sk-status');
  guidance.focus();
  throw Error(fieldValidationMessage);
 }
 if(!Number.isInteger(retrievedCount)||retrievedCount<1||retrievedCount>20){
  fieldValidationMessage='Choose a retrieval limit from 1 to 20.';
  topK.setAttribute('aria-invalid','true');
  topK.setAttribute('aria-errormessage','sk-status');
  topK.focus();
  throw Error(fieldValidationMessage);
 }
 return {
  ...profile,
  enabled:q('#sk-enabled').checked,
  guidance:guidance.value,
  topK:retrievedCount,
  selected:[...selection.keys()],
  overrides:structuredClone(overrides),
  disabled:[...disabled],
 };
}
for(const id of ['sk-enabled','sk-guidance','sk-topk']){
 q('#'+id).addEventListener('input',()=>{
  const field=q('#'+id);
  const isValid=id==='sk-guidance'?field.value.length<=8000
   :id==='sk-topk'?Number.isInteger(Number(field.value))&&Number(field.value)>=1&&Number(field.value)<=20
    :false;
  if(isValid){
   field.removeAttribute('aria-invalid');
   field.removeAttribute('aria-errormessage');
   if(fieldValidationMessage&&q('#sk-status').textContent===fieldValidationMessage){
    status('Ready');
    fieldValidationMessage='';
   }
  }
  dirty=true;
  draftStatus();
 });
}
q('#sk-save').onclick=()=>run(async()=>{
 const target=profile.app;
 const saved=await api({op:'save',app:target,profile:draft()});
 if(q('#sk-app').value!==target)return;
 profile=saved;
 dirty=false;
 await load();
 await search(cursor);
 status('Saved '+profile.app+' skill set. Future AI requests use this revision.');
});
q('#sk-defaults').onclick=()=>run(async()=>{
 if(!defaults)return;
 if(!confirmUnsavedDiscard('stage the standard set'))return;
 const docs=await Promise.all(defaults.selected.map(id=>api({op:'read',id,limit:1})));
 overrides={};
 disabled=new Set();
 closeEditor();
 selection=new Map(docs.map(doc=>[doc.id,doc]));
 q('#sk-enabled').checked=defaults.enabled;
 q('#sk-guidance').value=defaults.guidance;
 q('#sk-topk').value=defaults.topK;
 dirty=true;
 selected();
 await search(cursor);
 status('Proposed standard set staged. Save to apply it.');
});
q('#sk-export').onclick=()=>run(async()=>{
 const value=draft();
 const blob=new Blob([JSON.stringify({format:'tlal-app-skills/v1',...value},null,2)],{type:'application/json'});
 const url=URL.createObjectURL(blob);
 const link=make('a');
 link.href=url;
 link.download=value.app+'-skills.json';
 try{
  await exportLink(link,'Skill set export, including current drafts');
 }finally{
  setTimeout(()=>URL.revokeObjectURL(url),30000);
 }
});
q('#sk-import').onclick=()=>q('#sk-import-file').click();
q('#sk-import-file').addEventListener('cancel',()=>{
 status('Skill set import canceled. The current draft is unchanged.');
 q('#sk-import').focus({preventScroll:true});
});
q('#sk-import-file').onchange=()=>run(async()=>{
 try{
  const file=q('#sk-import-file').files[0];
  if(!file){
   status('Skill set import canceled. The current draft is unchanged.');
   q('#sk-import').focus({preventScroll:true});
   return;
  }
  const value=JSON.parse(await file.text());
  if(!value||typeof value!=='object'||Array.isArray(value)){
   throw Error('Import a valid skill set for the selected app.');
  }
  const validIds=Array.isArray(value.selected)
   &&value.selected.length<=100
   &&value.selected.every(id=>typeof id==='string')
   &&new Set(value.selected).size===value.selected.length;
  if(value.format!=='tlal-app-skills/v1'||value.app!==profile.app||!validIds){
   throw Error('Import a valid skill set for the selected app with up to 100 unique skill IDs.');
  }
  if(typeof value.enabled!=='boolean'||typeof value.guidance!=='string'||value.guidance.length>8000
   ||!Number.isInteger(value.topK)||value.topK<1||value.topK>20){
   throw Error('The imported set needs an enabled setting, guidance up to 8,000 characters, and a retrieval limit from 1 to 20.');
  }
  if(value.disabled!==undefined&&(!Array.isArray(value.disabled)
   ||value.disabled.some(id=>typeof id!=='string'||!value.selected.includes(id))
   ||new Set(value.disabled).size!==value.disabled.length)){
   throw Error('Invalid disabled skills.');
  }
  const edits=value.overrides||{};
  if(!edits||typeof edits!=='object'||Array.isArray(edits)
   ||Object.keys(edits).some(id=>!value.selected.includes(id))
   ||value.selected.some(id=>id.startsWith('custom:')&&!Object.hasOwn(edits,id))){
   throw Error('Invalid app skill edits.');
  }
  for(const edit of Object.values(edits))validateEdit(edit);
  if(!confirmUnsavedDiscard('import this set'))return;
  const docs=await Promise.all(value.selected.map(id=>edits[id]
   ?Promise.resolve({id,...edits[id],kind:'skill',customized:true})
   :api({op:'read',id,limit:1})));
  overrides=structuredClone(edits);
  disabled=new Set(value.disabled||[]);
  closeEditor();
  selection=new Map(docs.map(doc=>[doc.id,doc]));
  q('#sk-enabled').checked=value.enabled;
  q('#sk-guidance').value=value.guidance;
  q('#sk-topk').value=value.topK;
  dirty=true;
  selected();
  await search();
  status('Imported set staged. Save to apply it.');
 }finally{
  q('#sk-import-file').value='';
 }
});
// Catalog controls and staged profile operations.
const summary = make("p");
summary.id = "sk-summary";
q(".sk-head").after(summary);

const checkStatus = make("button", "Check indexing status");
checkStatus.type = "button";
checkStatus.id = "sk-check-status";
checkStatus.onclick = () =>
  run(async () => {
    await sources();
    status("Indexing status updated. Unsaved profile changes are preserved.");
  });
q("#sk-refresh").after(checkStatus);

const resultCount = make("p");
resultCount.id = "sk-result-count";
resultCount.setAttribute("role", "status");
resultCount.setAttribute("aria-live", "polite");
q("#sk-search-form").after(resultCount);
q("#sk-results").setAttribute("role", "region");
q("#sk-results").setAttribute("aria-label", "Skill search results");
q("#sk-results").setAttribute("aria-describedby", resultCount.id);

const selectionCount = make("p");
selectionCount.id = "sk-selection-count";
selectionCount.setAttribute("role", "status");
selectionCount.setAttribute("aria-live", "polite");
selectionCount.setAttribute("aria-atomic", "true");
q("#sk-selected").before(selectionCount);
q("#sk-selected").setAttribute("role", "region");
q("#sk-selected").setAttribute("aria-label", "Selected skills");
q("#sk-selected").setAttribute("aria-describedby", selectionCount.id);

const sourceFilter = make("select");
sourceFilter.id = "sk-source";
sourceFilter.setAttribute("aria-label", "Filter skill source");
q("#sk-kind").after(sourceFilter);
sourceFilter.onchange = () => run(() => search());
const bulkRow=make('div');
bulkRow.className='sk-row';
const addVisible=make('button','Add visible results');
const removeMissing=make('button','Remove missing entries');
addVisible.type=removeMissing.type='button';
addVisible.id='sk-add-visible';
removeMissing.id='sk-remove-missing';
bulkRow.append(addVisible,removeMissing);
q('#sk-results').before(bulkRow);
addVisible.onclick=event=>{
 const restoreKeyboardFocus=event.detail===0;
 let added=0;
 for(const doc of visibleResults){
  if(selection.has(doc.id))continue;
  if(selection.size>=MAX_SELECTED)break;
  selection.set(doc.id,doc);
  added++;
 }
 if(!added){
  const hasUnselected=visibleResults.some(doc=>!selection.has(doc.id));
  status(hasUnselected&&selection.size>=MAX_SELECTED
   ?'The maximum of '+MAX_SELECTED+' selected skills is already reached.'
   :visibleResults.length?'All visible skills are already in the draft.':'No visible skills to add.');
  return;
 }
 dirty=true;
 selected();
 if(restoreKeyboardFocus&&addVisible.disabled)q('#sk-query').focus();
 const limitNote=selection.size>=MAX_SELECTED
  ?' · maximum of '+MAX_SELECTED+' selected skills reached'
  :'';
 status(added+' visible skill'+(added===1?'':'s')+' added to the draft'+limitNote+'. Save to apply.');
};
removeMissing.onclick=()=>{
 let removed=0;
 for(const [id,doc]of selection){
  if(doc.kind!=='missing')continue;
  selection.delete(id);
  disabled.delete(id);
  delete overrides[id];
  removed++;
 }
 if(!removed){status('No missing entries to remove.');return;}
 dirty=true;
 selected();
 status(removed+' missing entr'+(removed===1?'y':'ies')+' removed from the draft. Save to apply.');
};
const copyRow=make('div');
copyRow.className='sk-row';
const copyFrom=make('select');
copyFrom.id='sk-copy-from';
copyFrom.setAttribute('aria-label','Copy skill set from app');
const copyButton=make('button','Copy app set');
copyButton.type='button';
copyButton.id='sk-copy';
copyRow.append(copyFrom,copyButton);
q('#sk-selected').before(copyRow);
copyButton.onclick=()=>run(async()=>{
 const target=profile.app;
 const source=copyFrom.value;
 if(source===target){status('Choose a different app to copy its skill set.');return;}
 if(!confirmUnsavedDiscard('copy another app set'))return;
 const data=await api({op:'profile',app:source});
 if(profile.app!==target)return;
 stage(data.profile,data.selected);
 status('Copied '+data.profile.app+' into the draft for '+target+'. Save to apply.');
});
const historyBox = make("details");
const historyTitle = make("summary", "Saved profile history");
historyBox.append(historyTitle);

const historyRow = make("div");
historyRow.className = "sk-row";
const historySelect = make("select");
historySelect.id = "sk-history";
historySelect.setAttribute("aria-label", "Saved skill-set revision");
const historyPlaceholder = make(
 "option",
 "Load an app to view saved revisions",
);
historyPlaceholder.value = "";
historyPlaceholder.disabled = true;
historySelect.append(historyPlaceholder);
const historyStage = make("button", "Stage selected revision");
const historyOlder = make("button", "Load older revisions");
historyStage.type = "button";
historyOlder.type = "button";
historyStage.id = "sk-history-stage";
historyOlder.id = "sk-history-older";
historyRow.append(historySelect, historyStage, historyOlder);
historyBox.append(historyRow);
q("#sk-selected").after(historyBox);
let historyCursor = 0;
const historyValues = new Map();
function showHistoryState(text) {
 const option = make("option", text);
 option.value = "";
 option.disabled = true;
 historySelect.replaceChildren(option);
}
async function history(next = false) {
 const target = profile.app;
 if (!next) {
  historyValues.clear();
  historyCursor = 0;
  historyOlder.disabled = true;
  historyStage.disabled = true;
  showHistoryState("Loading saved revisions…");
 }

 let data;
 try {
  data = await api({
   op: "history",
   app: target,
   cursor: next ? historyCursor : 0,
  });
 } catch (error) {
  if (profile.app === target && !historyValues.size) {
   showHistoryState("Saved history is unavailable.");
  }
  throw error;
 }
 if (profile.app !== target) return;

 historyCursor = data.nextCursor;
 historyOlder.disabled = data.done;
 for (const record of data.items) {
  historyValues.set(String(record.revision), record);
  const label =
   "Revision " +
   record.revision +
   " · " +
   record.selected.length +
   " selected" +
   (record.enabled ? "" : " · disabled");
  const option = make("option", label);
  option.value = record.revision;
  historySelect.append(option);
 }
 if (!historyValues.size) {
  showHistoryState("No saved revisions yet.");
 }
 historyStage.disabled = !historyValues.size;
}
async function stageRecord(record){
 if(!confirmUnsavedDiscard('stage this saved revision'))return false;
 const target=profile.app;
 const docs=await Promise.all(record.selected.map(async id=>{
  try{
   if(record.overrides?.[id]){
    return {id,...record.overrides[id],kind:'skill',customized:true};
   }
   return await api({op:'read',id,limit:1});
  }catch(error){
   if(error.message!=='Skill not found')throw error;
   return {id,name:id,kind:'missing'};
  }
 }));
 if(profile.app!==target)return false;
 stage(record,docs);
 return true;
}
function stage(record,docs){
 overrides=structuredClone(record.overrides||{});
 disabled=new Set(record.disabled||[]);
 closeEditor();
 selection=new Map(docs.map(doc=>[doc.id,doc]));
 q('#sk-enabled').checked=record.enabled;
 q('#sk-guidance').value=record.guidance;
 q('#sk-topk').value=record.topK;
 dirty=true;
 selected();
}
historyOlder.onclick=()=>run(()=>history(true)).then(()=>{
 if(historyOlder.disabled)historySelect.focus({preventScroll:true});
});
historyStage.onclick=()=>run(async()=>{
 const record=historyValues.get(historySelect.value);
 if(!record)return;
 if(await stageRecord(record))status('Revision '+record.revision+' staged. Save creates a new revision; history is preserved.');
});
const previewBox=make('details');
previewBox.id='sk-preview';
previewBox.append(make('summary','Preview saved retrieval'));
const previewRow=make('div');
previewRow.className='sk-row';
const previewQuery=make('input');
previewQuery.id='sk-preview-query';
previewQuery.setAttribute('aria-label','Skill retrieval preview task');
previewQuery.placeholder='Describe a task for this app';
const previewButton=make('button','Preview retrieval');
previewButton.id='sk-preview-run';
previewButton.type='button';
const previewStatus=make('p');
previewStatus.setAttribute('role','status');
previewStatus.setAttribute('aria-live','polite');
const previewResult=make('div');
previewResult.id='sk-preview-result';
previewResult.setAttribute('role','region');
previewResult.setAttribute('aria-label','Saved retrieval preview results');
previewRow.append(previewQuery,previewButton);
previewBox.append(previewRow,previewStatus,previewResult);
q('#sk-selected').before(previewBox);
previewButton.onclick=()=>run(async()=>{
 if(unsaved())throw Error('Save the draft before previewing actual retrieval.');
 const target=profile.app;
 const data=await api({op:'context',app:target,query:previewQuery.value.trim()});
 if(profile.app!==target)return;
 const skillCount=(data.skills||[]).length;
 const resultMessage=data.enabled===false
  ?'Retrieval is disabled for this app.'
  :skillCount+' '+(skillCount===1?'skill':'skills')+
   ' retrieved from saved revision '+data.profileRevision+'.';
 previewStatus.textContent=resultMessage;
 previewResult.replaceChildren();
 for(const doc of data.skills||[]){
  const row=make('details');
  row.append(
   make('summary',doc.name+' · '+doc.source+' · score '+doc.score),
   make('pre',doc.excerpt),
  );
  previewResult.append(row);
 }
 if(data.references?.length){
  const referenceCount=data.references.length;
  previewResult.append(make('p',referenceCount+' selected directory reference'+
   (referenceCount===1?' still needs a full document.':'s still need full documents.')));
 }
});
const readerControls=make('div');
readerControls.className='sk-row';
const previousPage=make('button','Previous document page');
const downloadSkill=make('button','Download full skill');
previousPage.type=downloadSkill.type='button';
previousPage.id='sk-read-prev';
downloadSkill.id='sk-download';
readerControls.append(previousPage,downloadSkill);
q('#sk-read-next').before(readerControls);
let pageOffsets=[];
function showReader(value,offset=0){
 reader=value;
 reader.offset=offset;
 q('#sk-content').textContent=value.text;
 q('#sk-read-next').disabled=value.done;
 previousPage.disabled=!pageOffsets.length;
 q('#sk-reader').open=true;
}
previousPage.onclick=()=>run(async()=>{
 if(!reader||!pageOffsets.length)return;
 const current=reader;
 const offset=pageOffsets.at(-1);
 const value=await api({op:'read',id:current.id,offset,contentHash:current.contentHash});
 if(reader!==current)return;
 pageOffsets.pop();
 showReader(value,offset);
});
downloadSkill.onclick=()=>run(async()=>{
 if(!reader)return;
 const id=reader.id;
 const hash=reader.contentHash;
 const name=reader.name;
 let offset=0;
 let content='';
 for(;;){
  const value=await api({op:'read',id,offset,limit:64000,contentHash:hash});
  content+=value.text;
  if(value.done)break;
  if(value.nextOffset<=offset)throw Error('Skill page did not advance.');
  offset=value.nextOffset;
 }
 const url=URL.createObjectURL(new Blob([content],{type:'text/markdown'}));
 const link=make('a');
 link.href=url;
 link.download=name.replace(/[^a-zA-Z0-9_-]/g,'-')+'-SKILL.md';
 try{
  await exportLink(link,'Skill document export');
 }finally{
  setTimeout(()=>URL.revokeObjectURL(url),30000);
 }
});

const addCustom = make('button', 'Create custom skill');
addCustom.type = 'button';
addCustom.id = 'sk-create';
q('#sk-save').before(addCustom);
addCustom.onclick = () => run(() => editSkill(null));

const editor = make('section');
editor.id = 'sk-editor';
editor.hidden = true;
editor.innerHTML = [
  '<h3 id="sk-edit-title">Edit app skill</h3>',
  '<p>Changes apply only to this app. Indexed source documents remain unchanged. ',
  'Stage these instructions, then save the app skill set to use them in AI chat ',
  'and the coding agent.</p>',
  '<label>Name<input id="sk-edit-name" maxlength="200" required></label>',
  '<label>Description<textarea id="sk-edit-description" rows="2" maxlength="2000"></textarea></label>',
  '<label>Markdown instructions<textarea id="sk-edit-content" rows="14" maxlength="100000" spellcheck="false" required></textarea></label>',
  '<p id="sk-edit-count"></p>',
  '<div class="sk-row">',
  '<button type="button" id="sk-edit-stage" class="primary">Stage skill edits</button>',
  '<button type="button" id="sk-edit-reset">Use indexed source</button>',
  '<button type="button" id="sk-edit-cancel">Cancel edits</button>',
  '</div>',
].join('');
q('#sk-selected').after(editor);
function closeEditor(){
 editorTicket++;
 editorOrigin=null;
 editorId=null;
 editorDirty=false;
 editor.hidden=true;
}
function clearEditorFieldError(field){
 field.removeAttribute('aria-invalid');
 field.removeAttribute('aria-errormessage');
 field.removeAttribute('aria-describedby');
}
function editorFieldIsValid(id){
 const field=q('#'+id);
 if(id==='sk-edit-name'||id==='sk-edit-content')return Boolean(field.value.trim());
 return true;
}
function validateEditorFields(){
 const fields=[
  ['sk-edit-name','Enter a name for this skill, up to 200 characters.'],
  ['sk-edit-description','Keep the description within 2,000 characters.'],
  ['sk-edit-content','Add nonempty Markdown instructions, up to 100,000 characters.'],
 ];
 for(const [id,message]of fields){
  const field=q('#'+id);
  const valid=editorFieldIsValid(id)&&field.value.length<=field.maxLength;
  if(valid){
   clearEditorFieldError(field);
   continue;
  }
  field.setAttribute('aria-invalid','true');
  field.setAttribute('aria-errormessage','sk-status');
  field.setAttribute('aria-describedby','sk-status');
  field.focus();
  throw Error(message);
 }
}
function validateEdit(value){
 if(!value||typeof value.name!=='string'||!value.name.trim()||value.name.length>200
  ||typeof value.description!=='string'||value.description.length>2000
  ||typeof value.content!=='string'||!value.content.trim()||value.content.length>100000
  ||Object.keys(value).sort().join()!=='content,description,name'){
  throw Error('Provide a name and nonempty Markdown instructions (up to 100,000 characters).');
 }
 return value;
}
async function editSkill(id){
 if(!profile)throw Error('Load an app skill set first.');
 const origin=document.activeElement;
 if(editorDirty&&!confirm('Discard unstaged skill instructions?')){
  status('Edit canceled. Your unstaged skill instructions are unchanged.');
  return false;
 }
 const ticket=++editorTicket;
 const target=profile.app;
 let value=overrides[id];
 if(!value&&id){
  let offset=0;
  let content='';
  let hash;
  let doc;
  for(;;){
   doc=await api({op:'read',id,offset,limit:64000,contentHash:hash});
   hash=doc.contentHash;
   content+=doc.text;
   if(doc.done)break;
   if(doc.nextOffset<=offset)throw Error('Skill page did not advance.');
   offset=doc.nextOffset;
  }
  value={name:doc.name,description:doc.description||'',content};
 }
 if(ticket!==editorTicket||profile.app!==target)return false;
 editorOrigin=origin;
 editorId=id||'custom:'+crypto.randomUUID();
 editorDirty=false;
 editor.hidden=false;
 q('#sk-edit-title').textContent=id
  ?'Edit '+(selection.get(id)?.name||id)
  :'Create custom app skill';
 q('#sk-edit-name').value=value?.name||'';
 q('#sk-edit-description').value=value?.description||'';
 q('#sk-edit-content').value=value?.content||'';
 for(const id of ['sk-edit-name','sk-edit-description','sk-edit-content']){
  clearEditorFieldError(q('#'+id));
 }
 q('#sk-edit-reset').hidden=!id||id.startsWith('custom:');
 editCount();
 editor.scrollIntoView({block:'nearest'});
 q('#sk-edit-name').focus();
 return true;
}
function editCount(){
 q('#sk-edit-count').textContent=q('#sk-edit-content').value.length.toLocaleString()
  +' / 100,000 characters · staged changes are saved with the app set';
}
for(const field of ['sk-edit-name','sk-edit-description','sk-edit-content']){
 q('#'+field).addEventListener('input',()=>{
  const control=q('#'+field);
  if(control.hasAttribute('aria-invalid')&&editorFieldIsValid(field)
   &&control.value.length<=control.maxLength){
   clearEditorFieldError(control);
   status('Field is valid. Continue editing or stage the skill.');
  }
  editorDirty=true;
  editCount();
  draftStatus();
 });
}
q('#sk-edit-cancel').onclick=()=>{
 if(editorDirty&&!confirm('Discard unstaged skill instructions?')){
  status('Editor remains open. Your unstaged skill instructions are unchanged.');
  return;
 }
 const origin=editorOrigin;
 const skillId=editorId;
 closeEditor();
 status('Skill editor closed. Other staged set changes are preserved.');
 restoreActionFocus(origin,null,null,skillId);
};
q('#sk-edit-stage').onclick=()=>{
 if(!editorId)return;
 try{
  validateEditorFields();
 }catch(error){
  status(error.message||String(error),true);
  return;
 }
 return run(async()=>{
 if(!editorId)return;
 const id=editorId;
 if(!selection.has(id)&&selection.size>=MAX_SELECTED){
  throw Error('This app skill set already contains the maximum of '+MAX_SELECTED+' skills. Remove one before adding a custom skill.');
 }
 const value=validateEdit({
  name:q('#sk-edit-name').value.trim(),
  description:q('#sk-edit-description').value,
  content:q('#sk-edit-content').value,
 });
 overrides[id]=value;
 selection.set(id,{
  ...selection.get(id),
  id,
  name:value.name,
  description:value.description,
  kind:'skill',
  customized:true,
 });
 dirty=true;
 closeEditor();
 selected();
 status('Skill instructions staged for '+profile.app+'. Save app skill set to apply.');
 });
};
q('#sk-edit-reset').onclick=()=>run(async()=>{
 if(!editorId||editorId.startsWith('custom:'))return;
 if(editorDirty&&!confirm('Discard unstaged skill instructions?')){
  status('Reset canceled. Your unstaged skill instructions are unchanged.');
  return;
 }
 const id=editorId,target=profile.app;
 const doc=await api({op:'read',id,limit:1});
 if(profile.app!==target||editorId!==id)return;
 delete overrides[id];
 selection.set(id,doc);
 dirty=true;
 closeEditor();
 selected();
 status('Indexed source staged. Save app skill set to remove the app-specific edit.');
});

const retrievalSettings = make('details');
retrievalSettings.id = 'sk-retrieval-settings';
retrievalSettings.append(make('summary', 'Retrieval settings'));
const guidanceLabel = q('#sk-guidance').closest('label');
const topKLabel = q('#sk-topk').closest('label');
guidanceLabel.before(retrievalSettings);
retrievalSettings.append(guidanceLabel, topKLabel);

const filters = make('div');
filters.className = 'sk-row';
filters.innerHTML = [
  '<input id="sk-selected-query" type="search" aria-label="Filter selected skills" placeholder="Filter selected skills…">',
  '<select id="sk-selected-filter" aria-label="Selected skill type">',
  '<option value="">All selected</option>',
  '<option value="active">Active</option>',
  '<option value="disabled">Disabled</option>',
  '<option value="edited">App-specific edits</option>',
  '<option value="custom">Custom</option>',
  '</select>',
  '<button type="button" id="sk-selected-reset">Clear filters</button>',
].join('');
selectionCount.before(filters);
q('#sk-selected-query').oninput = () => {
 if(selectedTimer)clearTimeout(selectedTimer);
 q('#sk-selected').setAttribute('aria-busy','true');
 selectedTimer=setTimeout(()=>{
  selectedTimer=0;
  selected();
 },120);
};
q('#sk-selected-filter').onchange = selected;
q('#sk-selected-reset').onclick = () => {
 q('#sk-selected-query').value = '';
 q('#sk-selected-filter').value = '';
 selected();
};
const draftBar = make('div');
draftBar.id = 'sk-draft-bar';
draftBar.className = 'sk-row';
draftBar.innerHTML = [
  '<strong id="sk-draft-state" role="status"></strong>',
  '<button type="button" id="sk-review-changes">Review changes</button>',
  '<button type="button" id="sk-discard">Discard draft</button>',
].join('');
q('#sk-selected').before(draftBar);
const changes = make('div');
changes.id = 'sk-draft-changes';
changes.hidden = true;
changes.setAttribute('role', 'region');
changes.setAttribute('aria-label', 'Staged skill set changes');
draftBar.after(changes);
function draftStatus() {
 const label = q('#sk-draft-state');
 if (!label) return;
 label.textContent = working
  ? 'Working…'
  : editorDirty
   ? 'Unstaged instruction edits'
   : dirty
    ? 'Unsaved app set changes'
    : profile
     ? 'Saved revision ' + profile.revision
     : 'Choose an app';
 draftBar.classList.toggle('sk-unsaved', unsaved());
 q('#sk-discard').disabled = !unsaved() || working;
 if (!changes.hidden) reviewChanges();
}
function sameEdit(left, right) {
 return left === right || Boolean(
  left &&
   right &&
   left.name === right.name &&
   left.description === right.description &&
   left.content === right.content,
 );
}
function reviewChanges() {
 changes.replaceChildren();
 if (!profile) return;
 const current = [...selection.keys()];
 const previous = profile.selected || [];
 const rows = [];

 for (const id of current) {
  if (!previous.includes(id)) {
   rows.push('Add: ' + (selection.get(id)?.name || id));
  }
 }
 for (const id of previous) {
  if (!selection.has(id)) rows.push('Remove: ' + id);
 }
 const currentShared = current.filter(id => previous.includes(id));
 const previousShared = previous.filter(id => selection.has(id));
 if (JSON.stringify(currentShared) !== JSON.stringify(previousShared)) {
  rows.push('Change skill priority order (used when retrieval scores tie).');
 }

 const editIds = new Set([
  ...Object.keys(overrides),
  ...Object.keys(profile.overrides || {}),
 ]);
 for (const id of editIds) {
  if (sameEdit(overrides[id], profile.overrides?.[id])) continue;
  rows.push(
   (overrides[id] ? 'Edit instructions: ' : 'Restore indexed source: ') +
    (selection.get(id)?.name || id),
  );
 }
 const previousDisabled = new Set(profile.disabled || []);
 for (const id of current) {
  if (disabled.has(id) === previousDisabled.has(id)) continue;
  rows.push(
   (disabled.has(id) ? 'Disable: ' : 'Enable: ') +
    (selection.get(id)?.name || id),
  );
 }
 if (q('#sk-enabled').checked !== profile.enabled) {
  rows.push(
   q('#sk-enabled').checked ? 'Enable this app set' : 'Disable this app set',
  );
 }
 if (q('#sk-guidance').value !== profile.guidance) {
  rows.push('Change retrieval guidance');
 }
 if (Number(q('#sk-topk').value) !== profile.topK) {
  rows.push('Change retrieval count');
 }
 if (editorDirty) {
  rows.push(
   'Instruction editor has unstaged changes. Stage or cancel before saving.',
  );
 }
 for (const text of rows.length ? rows : ['No staged differences.']) {
  changes.append(make('p', text));
 }
}
const reviewButton = q('#sk-review-changes');
reviewButton.setAttribute('aria-controls', changes.id);
reviewButton.setAttribute('aria-expanded', 'false');
reviewButton.onclick = () => {
 changes.hidden = !changes.hidden;
 reviewButton.setAttribute('aria-expanded', String(!changes.hidden));
 reviewButton.textContent = changes.hidden ? 'Review changes' : 'Hide changes';
 reviewChanges();
};

q('#sk-discard').onclick = () => run(async () => {
 if (!confirm('Discard the current draft and reload the saved app set?')) {
  status('Discard canceled. Your skill-set draft is unchanged.');
  return;
 }
 await load();
 status('Draft discarded. Saved app set restored.');
});

const button = () => {
 const entry = make('button', 'Skill set');
 entry.type = 'button';
 entry.dataset.sharedSkillsEntry = 'true';
 entry.onclick = open;
 return entry;
};
function attachEntryPoints() {
 const chat = document.querySelector('.sai-context,.agent .context-bar');
 if (chat && !chat.querySelector('[data-shared-skills-entry]')) {
  chat.append(button());
 }

 const agent = document.querySelector('#ag-library-skills');
 if (agent && !agent.querySelector('[data-shared-skills-entry]')) {
  agent.prepend(button());
 }
}
attachEntryPoints();
new MutationObserver(attachEntryPoints).observe(document.body, {
 childList: true,
 subtree: true,
});

const flowButton = make('button', 'Agent workflow designer');
flowButton.id = 'sk-flow-editor';
flowButton.type = 'button';
flowButton.onclick = () => {
 const script = document.querySelector(
  'script[src*="shared-suite/skills-ui.js"]',
 );
 if (!script) {
  status(
   'The workflow designer URL is unavailable. Reload the page and try again.',
   true,
  );
  return;
 }
 const url = new URL('skill-flow/index.html', script.src);
 url.searchParams.set('v', 'workflow-editor-ux-cleanup-20261213');
 window.open(url.href, '_blank', 'noopener');
};
q('#sk-title').after(flowButton);
window.SuiteSharedSkills = { open };
})();
