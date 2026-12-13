(function (root) {
  'use strict';
  const fieldNames = new Set(
    'name label title description notes text category resource owner dueDate priority progress duration fontSize opacity brief query'.split(
      ' ',
    ),
  );
  const protectedCollections = new Set([
    'assets',
    'library',
    'reportSources',
    'ruleLibrary',
    'opacityKeys',
  ]);
  const searchText = value =>
    String(value ?? '').normalize('NFKC').toLocaleLowerCase();

  function fields(doc) {
    const rows = [];
    function walk(value, path, locked) {
      if (!value || typeof value !== 'object') return;
      const isLocked = locked || value.locked === true;
      for (const [key, child] of Object.entries(value)) {
        const fieldPath = path.concat(key);
        if (!isLocked && fieldNames.has(key) && ['string', 'number'].includes(typeof child)) {
          rows.push({ path: fieldPath, value: child, type: typeof child });
        } else if (
          child &&
          typeof child === 'object' &&
          !protectedCollections.has(key)
        ) {
          walk(child, fieldPath, isLocked);
        }
      }
    }
    walk(doc, [], false);
    return rows;
  }

  function apply(doc, edits) {
    if (!Array.isArray(edits)) throw Error('Edits must be an array.');
    const allowed = new Map(fields(doc).map((row) => [JSON.stringify(row.path), row]));
    const seen = new Set();
    const output = JSON.parse(JSON.stringify(doc));

    for (const [index, edit] of edits.entries()) {
      if (
        !edit ||
        typeof edit !== 'object' ||
        Array.isArray(edit) ||
        !Array.isArray(edit.path) ||
        !edit.path.length ||
        edit.path.some((part) => typeof part !== 'string')
      ) {
        throw Error('Edit ' + (index + 1) + ' must include a valid field path.');
      }
      const key = JSON.stringify(edit.path);
      const row = allowed.get(key);
      if (!row || seen.has(key)) throw Error('Unknown, protected or duplicate field.');
      seen.add(key);
      if (
        typeof edit.value !== row.type ||
        (row.type === 'number' && !Number.isFinite(edit.value))
      ) {
        throw Error('Field type must remain ' + row.type + '.');
      }

      let target = output;
      for (const part of row.path.slice(0, -1)) target = target[part];
      target[row.path.at(-1)] = edit.value;
    }
    return output;
  }

  const api = { fields, apply };
  if (typeof module === 'object') module.exports = api;
  root.SuiteBulkEdit = api;
  if (!root.document || !root.SuiteWorkspace) return;
  const T = root.SuiteBulkTransfer;
  const W = root.SuiteWorkspace;
  const A = root.SuiteWorkspaceAdapter;
  const modal = document.querySelector('#suite-workspace');
  const tab = document.createElement('button');
  tab.textContent = 'Bulk edit';
  tab.type = 'button';
  tab.id = 'sw-tab-bulk';
  tab.dataset.panel = 'bulk';
  tab.setAttribute('aria-controls', 'sw-bulk');
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-selected', 'false');
  tab.tabIndex = -1;

  const panel = document.createElement('section');
  panel.id = 'sw-bulk';
  panel.className = 'sw-panel';
  panel.hidden = true;
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', tab.id);
  panel.tabIndex = 0;
  panel.innerHTML = `
<h3>Bulk editing</h3>
<p>Edit names, labels, descriptions, notes and task values. IDs, relationships, scripts and locked objects are protected. Native validation and a change preview run before applying. Refresh discards pending table edits.</p>
<div class="sw-row">
<button data-b="refresh">Refresh from document</button>
<input type="search" data-b="search" placeholder="Filter fields" aria-label="Filter editable fields">
<select data-b="format" aria-label="Edit set format">
<option value="json">JSON</option>
<option value="csv">Spreadsheet CSV</option>
</select>
<button data-b="export">Export edit set</button>
<button data-b="schema">Download field schema</button>
<label>Import edit set <input data-b="import" type="file" accept=".json,.csv,application/json,text/csv">
</label>
<button data-b="review">Review changes</button>
</div>
<details>
<summary>Batch and spreadsheet tools</summary>
<p>Select fields with the checkboxes. “Add matches to selection” adds all rows matching the current search and type filters, across every page. Selections persist when filters change; batch actions use every selected field. Operations create drafts; review before applying. Paste one spreadsheet value per selected field, in document order; quoted multiline cells are supported.</p>
<div class="sw-row">
<select data-b="type" aria-label="Field type">
<option value="all">All types</option>
<option value="string">Text</option>
<option value="number">Numbers</option>
</select>
<button data-b="select">Add matches to selection</button>
<button data-b="clear">Clear selection</button>
<select data-b="operation" aria-label="Batch operation">
<option value="set">Set value</option>
<option value="prefix">Add prefix</option>
<option value="suffix">Add suffix</option>
<option value="replace">Replace literal text</option>
<option value="scale">Scale numbers</option>
</select>
<input data-b="find" aria-label="Text to find" placeholder="Text to find">
<input data-b="value" aria-label="Batch value" placeholder="New value / multiplier">
<button data-b="batch">Stage batch edits</button>
</div>
<textarea data-b="paste" aria-label="Spreadsheet values" placeholder="Paste a single spreadsheet column here"></textarea>
<button data-b="paste-go">Stage pasted values</button>
<p>CSV stores values as JSON literals: keep quotes around text and leave path, type and revision columns unchanged. Edit sets are tied to the exported document revision.</p>
</details>
<p data-b="status" role="status"></p>
<div class="sw-bulk-table-wrap">
<table aria-label="Editable document fields">
<thead>
<tr>
<th scope="col">Select</th>
<th scope="col">Field path</th>
<th scope="col">Value</th>
</tr>
</thead>
<tbody>
</tbody>
</table>
</div>
<div class="sw-row">
<button data-b="prev">Previous</button>
<span data-b="page" role="group" aria-label="Bulk edit page summary"></span>
<button data-b="next">Next</button>
</div>
`;
  tab.id = 'sw-tab-bulk';
  tab.setAttribute('aria-controls', panel.id);
  panel.setAttribute('aria-labelledby', tab.id);
  panel.tabIndex = 0;
  modal.querySelector('.sw-tabs').append(tab);
  modal.querySelector('#sw-review').before(panel);

  const q = (selector) => panel.querySelector(selector);
  const b = (name) => q('[data-b="' + name + '"]');
  const pageSize = 40;
  let baseline;
  let rows = [];
  let page = 0;
  const pending = new Map();
  const invalid = new Set();
  const selected = new Set();
  const drafts = new Map();
  let queryRenderTimer = 0;
  let queryAnnouncementTimer = 0;
  window.addEventListener('beforeunload', (event) => {
    if (!pending.size && !invalid.size) return;
    event.preventDefault();
    event.returnValue = '';
  });
  const status = (message, error = false) => {
    const output = b('status');
    output.textContent = message;
    output.classList.toggle('sw-error', error);
  };
  document.addEventListener('suite-document-applied', (event) => {
    if (event.detail?.app !== A.name) return;
    if (event.detail.source === 'bulk-edit') {
      const applied = new Set((event.detail.paths || []).map((path) => JSON.stringify(path)));
      baseline = A.snapshot();
      rows = fields(baseline);
      for (const [key, edit] of pending) {
        if (!applied.has(key)) continue;
        const row = rows.find((item) => JSON.stringify(item.path) === key);
        if (row?.value === edit.value) {
          pending.delete(key);
          drafts.delete(key);
        }
      }
      render();
      const remaining = [];
      if (pending.size) remaining.push(pluralCount(pending.size, 'staged change'));
      if (invalid.size) remaining.push(pluralCount(invalid.size, 'invalid value'));
      status(remaining.length
        ? 'Selected changes applied. ' + remaining.join(' and ') + ' remain.'
        : 'Bulk edits applied. The table now reflects the updated document.');
      return;
    }
    if (!pending.size && !invalid.size) {
      refresh();
      status('Document updated. The table has been refreshed.');
      return;
    }
    status(
      'The document changed elsewhere. Refresh before continuing; your staged edits remain.',
      true,
    );
  });
function guarded(fn){
 return async()=>{
  try{
   if(A.isBusy())throw Error('Finish the active operation first.');
   await fn();
  }catch(error){
   status(error?.message||String(error),true);
  }
 };
}
function refresh(){
 const hadSelection = selected.size > 0;
 baseline=A.snapshot();
 rows=fields(baseline);
 pending.clear();
 invalid.clear();
 selected.clear();
 drafts.clear();
 page=0;
 render();
 status(
  pluralCount(rows.length, 'editable field') + '.' +
   (hadSelection ? ' Previous field selections were cleared.' : ''),
 );
}
function filteredRows() {
 const query = searchText(b('search').value.trim());
 const type = b('type').value;
 return rows.filter(row => {
  const matchesPath = searchText(row.path.join('.')).includes(query);
  return matchesPath && (type === 'all' || row.type === type);
 });
}
function pluralCount(value, singular) {
 return value.toLocaleString() + ' ' + singular + (value === 1 ? '' : 's');
}
function updatePageSummary(filtered = filteredRows()) {
 const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
 const first = filtered.length ? page * pageSize + 1 : 0;
 const last = Math.min((page + 1) * pageSize, filtered.length);
 b('page').textContent = `Showing ${first.toLocaleString()}–${last.toLocaleString()} of `
  + `${pluralCount(filtered.length, 'matching field')} · `
  + `${pluralCount(selected.size, 'field')} selected across all filters · `
  + `${pluralCount(pending.size, 'change')} drafted · `
  + `${pluralCount(invalid.size, 'invalid value')} · page ${page + 1} / ${pageCount}`;
}
function render() {
 clearTimeout(queryRenderTimer);
 queryRenderTimer = 0;
 const filtered = filteredRows();
 page = Math.max(0, Math.min(page, Math.ceil(filtered.length / pageSize) - 1));
 const body = q('tbody');
 body.setAttribute('aria-busy', 'false');
 const pageStart = page * pageSize;
 const pageRows = filtered.slice(pageStart, pageStart + pageSize);
 body.replaceChildren();

 if (!pageRows.length) {
  const row = document.createElement('tr');
  const cell = document.createElement('td');
  cell.colSpan = 3;
  const message = document.createElement('p');
  message.textContent = rows.length
   ? 'No editable fields match these filters.'
   : 'This document has no editable fields.';
  cell.append(message);
  if (rows.length) {
   const reset = document.createElement('button');
   reset.type = 'button';
   reset.textContent = 'Clear field filters';
   reset.onclick = () => {
    clearTimeout(queryAnnouncementTimer);
    queryAnnouncementTimer = 0;
    b('search').value = '';
    b('type').value = 'all';
    page = 0;
    render();
    b('search').focus();
    status(pluralCount(filteredRows().length, 'matching editable field') + '.');
   };
   cell.append(reset);
  }
  row.append(cell);
  body.append(row);
 }

 for (const [rowIndex, row] of pageRows.entries()) {
  const key = JSON.stringify(row.path);
  const labelText = row.path.join('.');
  const rowElement = document.createElement('tr');
  const selectionCell = document.createElement('td');
  const checkbox = document.createElement('input');
  checkbox.type = 'checkbox';
  checkbox.checked = selected.has(key);
  checkbox.setAttribute('aria-label', 'Select ' + labelText);
  checkbox.onchange = () => {
   if (checkbox.checked) selected.add(key);
   else selected.delete(key);
   updatePageSummary();
   status(
    pluralCount(selected.size, 'field') +
     ' selected across all filters and pages.',
   );
  };
  selectionCell.append(checkbox);

  const labelCell = document.createElement('th');
  labelCell.scope = 'row';
  labelCell.textContent = labelText;
  const valueCell = document.createElement('td');
  const input = document.createElement('textarea');
  const error = document.createElement('small');
  error.id = 'sw-bulk-error-' + (pageStart + rowIndex);
  error.className = 'sw-bulk-error';
  error.textContent = 'Enter a finite number.';
  input.value = drafts.has(key)
   ? drafts.get(key)
   : pending.has(key)
    ? pending.get(key).value
    : row.value;
  input.rows = 2;
  input.setAttribute('aria-label', 'Value for ' + labelText);
  if (invalid.has(key)) {
   input.setCustomValidity(error.textContent);
   input.setAttribute('aria-invalid', 'true');
   input.setAttribute('aria-describedby', error.id);
  }
  input.oninput = () => {
   drafts.set(key, input.value);
   let value = input.value;
   if (row.type === 'number') {
    if (!value.trim() || !Number.isFinite(Number(value))) {
     input.setCustomValidity(error.textContent);
     input.setAttribute('aria-invalid', 'true');
     input.setAttribute('aria-describedby', error.id);
     if (!error.isConnected) valueCell.append(error);
     invalid.add(key);
     updatePageSummary();
     const invalidLabel = invalid.size === 1 ? 'invalid number value' : 'invalid number values';
     status(invalid.size + ' ' + invalidLabel + '. ' + labelText
      + ': enter a finite number. Correct all invalid values before reviewing.');
     return;
    }
    value = Number(value);
   }
   input.setCustomValidity('');
   input.removeAttribute('aria-invalid');
   input.removeAttribute('aria-describedby');
   error.remove();
   invalid.delete(key);
   if (value === row.value) pending.delete(key);
   else pending.set(key, { path: row.path, value });
   updatePageSummary();
   if (invalid.size) {
    const invalidLabel = invalid.size === 1 ? 'invalid number value remains' : 'invalid number values remain';
    status(invalid.size + ' ' + invalidLabel + '. Correct all invalid values before reviewing.');
   } else status(pluralCount(pending.size, 'changed field') + '.');
  };
  valueCell.append(input);
  if (invalid.has(key)) valueCell.append(error);
  rowElement.append(selectionCell, labelCell, valueCell);
  body.append(rowElement);
 }

 updatePageSummary(filtered);
 b('select').disabled = filtered.length === 0;
 b('clear').disabled = selected.size === 0;
 b('prev').disabled=page===0;
 b('next').disabled=(page+1)*pageSize>=filtered.length;
}
tab.onclick = guarded(() => {
 W.open('bulk');
 if (!baseline) refresh();
});
b('refresh').onclick = guarded(() => {
 const hasChanges = pending.size || invalid.size;
 const hasSelection = selected.size > 0;
 if (
  (hasChanges || hasSelection) &&
  !confirm(
   'Refresh from the document and discard all table edits, drafts and field selections?',
  )
 ) {
  status('Refresh canceled. Your edits and field selection are still open.');
  return;
 }
 refresh();
});
b('search').oninput = () => {
 clearTimeout(queryRenderTimer);
 clearTimeout(queryAnnouncementTimer);
 page = 0;
 q('tbody').setAttribute('aria-busy', 'true');
 queryRenderTimer = setTimeout(() => {
  queryRenderTimer = 0;
  render();
 }, 140);
 queryAnnouncementTimer = setTimeout(() => {
  queryAnnouncementTimer = 0;
  status(pluralCount(filteredRows().length, 'matching editable field') + '.');
 }, 650);
};
b('search').onkeydown = event => {
 if (event.isComposing || event.key !== 'Escape' || !b('search').value) return;
 event.preventDefault();
 clearTimeout(queryRenderTimer);
 queryRenderTimer = 0;
 clearTimeout(queryAnnouncementTimer);
 queryAnnouncementTimer = 0;
 b('search').value = '';
 page = 0;
 render();
 status(pluralCount(filteredRows().length, 'matching editable field') + '.');
};
function flushPendingSearch() {
 clearTimeout(queryAnnouncementTimer);
 queryAnnouncementTimer = 0;
 if (!queryRenderTimer) return;
 clearTimeout(queryRenderTimer);
 queryRenderTimer = 0;
 render();
}
modal.addEventListener('close', () => {
 if (queryRenderTimer) flushPendingSearch();
 clearTimeout(queryAnnouncementTimer);
 queryAnnouncementTimer = 0;
});
b('prev').onclick = () => {
 flushPendingSearch();
 if (b('prev').disabled) return;
 page--;
 render();
 status('Page ' + (page + 1) + ' of ' + Math.max(1, Math.ceil(filteredRows().length / pageSize)) + '.');
 if (b('prev').disabled) b('next').focus({preventScroll:true});
};
b('next').onclick = () => {
 flushPendingSearch();
 if (b('next').disabled) return;
 page++;
 render();
 status('Page ' + (page + 1) + ' of ' + Math.max(1, Math.ceil(filteredRows().length / pageSize)) + '.');
 if (b('next').disabled) b('prev').focus({preventScroll:true});
};
b('review').onclick = guarded(async () => {
 requireCurrent();
 if (!pending.size) throw Error('No changes to review.');
 await W.review(apply(baseline, [...pending.values()]), 'Bulk field edits', 'bulk-edit');
 status('Inspect the review below before applying.');
});
function focusFirstInvalid() {
 const key = invalid.values().next().value;
 const target = rows.find((row) => JSON.stringify(row.path) === key);
 if (!target) return '';

 const label = target.path.join('.');
 b('search').value = label;
 b('type').value = 'all';
 const filtered = filteredRows();
 const index = filtered.findIndex((row) => JSON.stringify(row.path) === key);
 if (index < 0) return label;

 page = Math.floor(index / pageSize);
 render();
 q('tbody').querySelectorAll('textarea')[index % pageSize]?.focus();
 return label;
}
function requireDocumentCurrent() {
 if (!baseline) refresh();
 if (JSON.stringify(A.snapshot()) !== JSON.stringify(baseline)) {
  throw Error('Document changed. Refresh before editing again.');
 }
}
function requireCurrent() {
 requireDocumentCurrent();
 if (invalid.size) {
  const field = focusFirstInvalid();
  const count = invalid.size === 1 ? 'the invalid number value' : 'the ' + invalid.size + ' invalid number values';
  throw Error('Correct ' + count + (field ? ' at ' + field : '') + ' before continuing.');
 }
}
function stage(edits) {
 apply(baseline, edits);
 for (const edit of edits) {
  const key = JSON.stringify(edit.path);
  const original = rows.find((row) => JSON.stringify(row.path) === key);
  drafts.delete(key);
  invalid.delete(key);
  if (edit.value === original.value) pending.delete(key);
  else pending.set(key, edit);
 }
 render();
 status(pluralCount(pending.size, 'changed field') + ' staged for review.');
}
async function exportDownload(anchor, label) {
 const destination = root.SuiteDiskUI?.getDestination?.() || 'computer';
 const prepared = await root.SuiteDiskUI.download(anchor);
 if (prepared === false) {
  throw Error('Could not prepare this export. Check the Virtual disk status and retry.');
 }
 status(destination === 'disk'
  ? label + ' prepared for saving to Virtual disk.'
  : label + ' download started.');
}
function chosen() {
 const selectedRows = rows
  .filter((row) => selected.has(JSON.stringify(row.path)))
  .map((row) => {
   const key = JSON.stringify(row.path);
   return { ...row, value: pending.get(key)?.value ?? row.value };
  });
 if (!selectedRows.length) throw Error('Select fields first.');
 return selectedRows;
}
b('type').onchange = () => {
 page = 0;
 render();
 status(pluralCount(filteredRows().length, 'matching editable field') + '.');
};
b('select').onclick = guarded(() => {
 if (!baseline) refresh();
 filteredRows().forEach((row) => selected.add(JSON.stringify(row.path)));
 render();
 status(
  pluralCount(selected.size, 'field') +
   ' selected across all filters and pages.',
 );
});
b('clear').onclick = () => {
 selected.clear();
 render();
 status('Selection cleared.');
 b('search').focus({ preventScroll: true });
};
b('batch').onclick = guarded(() => {
 requireCurrent();
 const edits = T.batch(chosen(), b('operation').value, b('value').value, b('find').value);
 stage(edits);
});
b('paste-go').onclick = guarded(() => {
 requireCurrent();
 const targets = chosen();
 const values = T.parse(b('paste').value, '\t');
 if (values.length !== targets.length || values.some((row) => row.length !== 1)) {
  throw Error('Paste exactly one column and ' + targets.length + ' rows for the selected fields.');
 }
 const edits = targets.map((row, index) => ({
  path: row.path,
  value: T.convert(row, values[index][0]),
 }));
 stage(edits);
});
b('export').onclick = guarded(async () => {
 requireCurrent();
 const items = rows.map((row) => ({
  path: row.path,
  value: pending.get(JSON.stringify(row.path))?.value ?? row.value,
 }));
 const data = await T.pack(A.name, baseline, items);
 const format = b('format').value;
 const content = format === 'csv' ? T.csv(data) : JSON.stringify(data, null, 2);
 const blob = new Blob([content], {
  type: format === 'csv' ? 'text/csv' : 'application/json',
 });
 const url = URL.createObjectURL(blob);
 const anchor = document.createElement('a');
 anchor.href = url;
 anchor.download = A.name + '.field-edits.' + format;
 try {
  await exportDownload(anchor, 'Edit set');
 } finally {
  setTimeout(() => URL.revokeObjectURL(url), 30000);
 }
});
b('schema').onclick = guarded(async () => {
 requireCurrent();
 const items = rows.map((row) => ({ path: row.path, value: row.value }));
 const data = await T.pack(A.name, baseline, items);
 const blob = new Blob([JSON.stringify(T.schema(data), null, 2)], {
  type: 'application/schema+json',
 });
 const url = URL.createObjectURL(blob);
 const anchor = document.createElement('a');
 anchor.href = url;
 anchor.download = A.name + '.field-edits.schema.json';
 try {
  await exportDownload(anchor, 'Field schema');
 } finally {
  setTimeout(() => URL.revokeObjectURL(url), 30000);
 }
});
b('import').addEventListener('cancel',()=>{
 status('Edit set import canceled. Your current table drafts are unchanged.');
 b('import').focus({preventScroll:true});
});
b('import').onchange=guarded(async()=>{
 const input=b('import'),file=input.files[0];
 if(!file){
  status('Edit set import canceled. Your current table drafts are unchanged.');
  input.focus({preventScroll:true});
  return;
 }
 const importHadFocus=document.activeElement===input;
 try{
  requireDocumentCurrent();
  const hasDrafts=pending.size||invalid.size;
  if(hasDrafts&&!confirm('Importing this edit set will replace your current table drafts and invalid values. Continue?')){
   status('Import canceled. Your current table drafts are unchanged.');
   return;
  }
  const controls=[...panel.querySelectorAll('input,textarea,select,button')];
  const disabled=controls.map(control=>control.disabled);
  controls.forEach(control=>{control.disabled=true;});
  panel.setAttribute('aria-busy','true');
  status('Reading and validating the edit set…');
  try{
   const captured=baseline;
   const text=await file.text();
   const data=file.name.toLowerCase().endsWith('.csv')?T.fromCSV(text):JSON.parse(text);
   const edits=await T.check(data,A.name,captured);
   if(baseline!==captured)throw Error('The table was refreshed during import. Choose the file again.');
   apply(baseline,edits);
   requireDocumentCurrent();
   pending.clear();
   drafts.clear();
   invalid.clear();
   stage(edits);
  }finally{
   controls.forEach((control,index)=>{if(control.isConnected)control.disabled=disabled[index];});
   panel.removeAttribute('aria-busy');
  }
 }finally{
  input.value='';
  if(importHadFocus&&document.activeElement===document.body&&input.isConnected&&!input.disabled){
   input.focus({preventScroll:true});
  }
 }
});
})(typeof window==='object'?window:globalThis);
