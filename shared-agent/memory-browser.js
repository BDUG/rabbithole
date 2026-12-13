(function () {
  'use strict';
  const $ = s => document.querySelector(s);
  const MAX_MEMORY_CONTENT = 20000;
  const el = (tag, text, attrs = {}) => {
    const n = document.createElement(tag);
    if (text !== undefined && text !== null) n.textContent = text;
    for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v);
    return n;
  };
  const escapeHtml = value => String(value).replace(/[&<>"']/g, character => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[character]);
  const isAgentStorageKey = key => /^(suite-agent|suite-ai|agent-|codeix-agent)/.test(String(key));
  const status = (msg, err = false) => {
    const s = $('#mb-status');
    s.classList.toggle('mb-error', err);
    s.setAttribute('role', err ? 'alert' : 'status');
    s.setAttribute('aria-live', err ? 'assertive' : 'polite');
    s.textContent = msg;
  };
  const errorMessage = (error, fallback = 'The operation failed. Try again.') =>
    error?.message || (typeof error === 'string' ? error : fallback);
  const fieldErrors = new WeakMap();
  const watchedInvalidFields = new WeakSet();
  function clearFieldError(field) {
    const message = fieldErrors.get(field);
    fieldErrors.delete(field);
    field.removeAttribute('aria-invalid');
    field.removeAttribute('aria-errormessage');
    if (message && $('#mb-status').textContent === message) status('Ready');
  }
  async function runAction(action) {
    try { return await action(); }
    catch (error) { status(errorMessage(error), true); }
  }
  async function withBusyButton(button, busyLabel, action) {
    if (button.disabled) return;
    const idleLabel = button.textContent;
    const restoreFocus = document.activeElement === button;
    button.disabled = true;
    button.textContent = busyLabel;
    try { return await action(); }
    finally {
      if (button.isConnected) {
        button.disabled = false;
        button.textContent = idleLabel;
        if (restoreFocus && document.activeElement === document.body) {
          button.focus({ preventScroll: true });
        }
      }
    }
  }
  async function withBusyEditor(button, busyLabel, action) {
    const editor = button.closest('#mb-detail');
    const controls = [...(editor?.querySelectorAll('input, select, textarea, button') || [])]
      .filter(control => control !== button)
      .map(control => [control, control.disabled]);
    controls.forEach(([control]) => { control.disabled = true; });
    editor?.setAttribute('aria-busy', 'true');
    try { return await withBusyButton(button, busyLabel, action); }
    finally {
      controls.forEach(([control, wasDisabled]) => {
        if (control.isConnected) control.disabled = wasDisabled;
      });
      editor?.removeAttribute('aria-busy');
    }
  }
  function showLoadError(container, itemName, error, retry, restoreFocus = false) {
    const restoreRetryFocus = restoreFocus || container.contains(document.activeElement);
    const message = el('p', `${itemName} could not be loaded. ${errorMessage(error, 'Try again.')}`);
    message.setAttribute('role', 'alert');
    const button = el('button', 'Retry', { type: 'button' });
    button.onclick = () => runAction(retry);
    container.replaceChildren(message, button);
    if (restoreRetryFocus) button.focus({ preventScroll: true });
  }
  function showRefreshError(container, itemName, error, retry) {
    const hasPreviousItems = container.querySelector('button[data-session-id], button[data-memory-id]');
    if (!hasPreviousItems) {
      showLoadError(container, itemName, error, retry);
      return;
    }
    const restoreRetryFocus = container.querySelector('[data-list-error="retry"]') === document.activeElement;
    container.querySelectorAll('[data-list-error]').forEach(item => item.remove());
    const message = el('p', `${itemName} could not be refreshed. The previous list is still available. ${errorMessage(error, 'Try again.')}`);
    message.setAttribute('role', 'alert');
    message.dataset.listError = 'message';
    const button = el('button', 'Retry', { type: 'button' });
    button.dataset.listError = 'retry';
    button.onclick = () => runAction(retry);
    container.prepend(message, button);
    if (restoreRetryFocus) button.focus({ preventScroll: true });
  }
  function requireTextFields(fields) {
    for (const [selector, label] of fields) {
      const field = $(selector);
      clearFieldError(field);
      if (field.value.trim()) continue;
      markFieldError(field, `Enter ${label}.`);
      field.focus();
      return false;
    }
    return true;
  }
  function markFieldError(field, message) {
    fieldErrors.set(field, message);
    field.setAttribute('aria-invalid', 'true');
    field.setAttribute('aria-errormessage', 'mb-status');
    if (!watchedInvalidFields.has(field)) {
      watchedInvalidFields.add(field);
      field.addEventListener('input', () => clearFieldError(field));
    }
    status(message, true);
  }
  async function download(name, data) {
    const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = el('a', '', { href: url, download: name });
    document.body.append(a);
    try {
      const destination = window.SuiteDiskUI?.getDestination?.() || 'computer';
      const prepared = window.SuiteDiskUI
        ? await window.SuiteDiskUI.download(a)
        : (a.click(), true);
      if (prepared === false) {
        throw Error('Could not prepare the export. Check the Virtual disk status and retry.');
      }
      return destination;
    } finally {
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    }
  }

  async function api(body) {
    let res;
    try {
      res = await fetch('/api/agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Architex-Request': '1' },
        credentials: 'same-origin',
        body: JSON.stringify(body),
      });
    } catch {
      throw Error('Could not reach the local relay server. Check that server/server.py is running, then try again.');
    }
    let data;
    try {
      data = await res.json();
    } catch {
      throw Error(`The local relay returned an invalid response (HTTP ${res.status}). Try again, or check server/server.py.`);
    }
    if (!res.ok) {
      const message = typeof data?.error === 'string'
        ? data.error
        : 'Agent runtime error ' + res.status;
      throw Error(message);
    }
    return data;
  }

  let activeTab = 'sessions';
  let confirmSessionExit = () => true;
  let confirmMemoryReplacement = () => true;
  let confirmArchitectureExit = () => true;
  let selectedSessionId = null;
  let selectedMemId = null;
  let browserDraft = null;
  let selectedBrowserKey = '';
  let archSubtab = 'structmem';
  let rendering = false;
  let renderAgain = false;
  let sessionViewSequence = 0;
  let memoryViewSequence = 0;
  let architectureRenderSequence = 0;
  let inspectorStatsSequence = 0;

  function browserDraftChanged() {
    const key = $('#b-key'), value = $('#b-val');
    return Boolean(browserDraft && key && value &&
      (key.value !== browserDraft.key || value.value !== browserDraft.value));
  }

  const tabs = [...document.querySelectorAll('.mb-tabs button')];
  const contentPanel = $('#mb-content');
  const exportButton = $('#mb-export');
  const importButton = $('#mb-import');
  const importFile = $('#mb-file');
  const reportImportCanceled = () => {
    status('Import canceled. Memory, browser data, and editor drafts are unchanged.');
    importButton.focus({ preventScroll: true });
  };
  importFile.addEventListener('cancel', reportImportCanceled);
  function focusActiveTab() {
    const active = tabs.find(tab => tab.dataset.tab === activeTab);
    tabs.forEach(tab => { tab.tabIndex = tab === active ? 0 : -1; });
    active?.focus();
  }
  let dataTransferBusy = false;
  function updateExportLabel() {
    exportButton.textContent = activeTab === 'memory'
      ? 'Export memory'
      : activeTab === 'browser'
        ? 'Export browser data'
        : 'Export memory & stats';
  }
  updateExportLabel();
  async function withBusyDataTransfer(trigger, action) {
    if (dataTransferBusy) {
      status('A data import or export is already running. Wait for it to finish.');
      return;
    }
    const controls = [...tabs, importButton, exportButton];
    const disabledState = controls.map(control => [control, control.disabled]);
    const restoreFocus = trigger === importButton || document.activeElement === trigger;
    dataTransferBusy = true;
    controls.forEach(control => { control.disabled = true; });
    if (trigger === importButton) importButton.textContent = 'Importing…';
    else exportButton.textContent = 'Exporting…';
    status(trigger === importButton ? 'Importing data…' : 'Preparing download…');
    try {
      await action();
    } catch (error) {
      status(errorMessage(error), true);
    } finally {
      disabledState.forEach(([control, disabled]) => {
        control.disabled = disabled;
      });
      dataTransferBusy = false;
      importButton.textContent = 'Import JSON';
      updateExportLabel();
      if (
        restoreFocus &&
        (document.activeElement === document.body || document.activeElement === importFile)
      ) {
        trigger.focus({ preventScroll: true });
      }
    }
  }
  tabs.forEach(btn => {
    btn.onclick = () => {
      if (activeTab === 'sessions' && btn.dataset.tab !== activeTab && !confirmSessionExit()) {
        focusActiveTab();
        return;
      }
      if (activeTab === 'memory' && btn.dataset.tab !== activeTab && !confirmMemoryReplacement('leave this editor?')) {
        focusActiveTab();
        return;
      }
      if (activeTab === 'architectures' && btn.dataset.tab !== activeTab && !confirmArchitectureExit()) {
        focusActiveTab();
        return;
      }
      if (activeTab === 'browser' && btn.dataset.tab !== activeTab && browserDraftChanged()) {
        if (!confirm('Discard unsaved browser storage changes and leave this editor?')) {
          status('Change canceled. Your browser storage draft is still open.');
          focusActiveTab();
          return;
        }
        browserDraft = null;
      }
      if (activeTab === 'browser' && btn.dataset.tab !== activeTab) selectedBrowserKey = '';
      activeTab = btn.dataset.tab;
      tabs.forEach(tab => {
        const selected = tab === btn;
        tab.setAttribute('aria-selected', String(selected));
        tab.tabIndex = selected ? 0 : -1;
      });
      contentPanel.setAttribute('aria-labelledby', btn.id);
      updateExportLabel();
      render();
    };
  });
  document.querySelector('.mb-tabs').addEventListener('keydown', event => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return;
    event.preventDefault();
    const index = tabs.indexOf(document.activeElement);
    if (index < 0) return;
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? tabs.length - 1 :
      (index + (event.key === 'ArrowRight' ? 1 : tabs.length - 1)) % tabs.length;
    tabs.forEach((tab, tabIndex) => { tab.tabIndex = tabIndex === next ? 0 : -1; });
    tabs[next].focus();
  });

  // Global Export / Import
  exportButton.onclick = () => withBusyDataTransfer(exportButton, async () => {
    let filename;
    let data;
    if (activeTab === 'memory') {
      filename = 'agent-memory-bundle.json';
      data = await api({ op: 'agent_memory', action: 'export', includeScratch: true });
    } else if (activeTab === 'browser') {
      const out = {};
      for (let i = 0; i < localStorage.length; i++) {
        const key = localStorage.key(i);
        if (isAgentStorageKey(key)) out[key] = localStorage.getItem(key);
      }
      filename = 'browser-chat-agent-backup.json';
      data = { format: 'tlal-browser-memory-v1', keys: out };
    } else {
      const [mem, suite] = await Promise.all([
        api({ op: 'agent_memory', action: 'export', includeScratch: true }),
        api({ op: 'memory_suite', action: 'stats' }),
      ]);
      filename = 'tlal-agent-memory-and-stats.json';
      data = { memory: mem, architectures: suite };
    }
    const destination = await download(filename, data);
    status(
      destination === 'disk'
        ? `Prepared ${filename} for saving to Virtual disk.`
        : `Download started for ${filename}.`,
    );
  });

  importButton.onclick = () => importFile.click();
  importFile.onchange = async e => {
    const f = e.target.files?.[0];
    if (!f) {
      reportImportCanceled();
      return;
    }
    try {
      await withBusyDataTransfer(importButton, async () => {
      const payload = JSON.parse(await f.text());
      let importedBrowserKeys = false;
      if (payload?.format === 'tlal-browser-memory-v1') {
        if (!payload.keys || typeof payload.keys !== 'object' || Array.isArray(payload.keys)) {
          throw Error('Browser backup has an invalid key map.');
        }
        const entries = Object.entries(payload.keys);
        const allowed = entries.filter(([key]) => isAgentStorageKey(key));
        const invalidValues = allowed.filter(([, value]) => typeof value !== 'string');
        if (invalidValues.length) {
          throw Error(
            `Browser backup contains ${invalidValues.length} agent key value${invalidValues.length === 1 ? '' : 's'} that are not text; nothing was changed.`,
          );
        }
        const overwritten = allowed.filter(([key]) => localStorage.getItem(key) !== null).length;
        const hasDraft = allowed.length > 0 && activeTab === 'browser' && $('#b-key') && browserDraftChanged();
        if (overwritten || hasDraft) {
          const effects = [
            overwritten ? `overwrite ${overwritten} existing browser key${overwritten === 1 ? '' : 's'}` : '',
            allowed.length > overwritten ? `add ${allowed.length - overwritten} new key${allowed.length - overwritten === 1 ? '' : 's'}` : '',
            hasDraft ? 'discard the unsaved browser editor changes' : '',
          ].filter(Boolean).join(' and ');
          if (!confirm(`This import will ${effects}. Unlisted browser keys will remain unchanged. Continue?`)) {
            status('Browser backup import canceled; browser storage and editor drafts are unchanged.');
            e.target.value = '';
            return;
          }
        }
        const previous = new Map(allowed.map(([key]) => [key, localStorage.getItem(key)]));
        try {
          for (const [key, value] of allowed) localStorage.setItem(key, value);
        } catch (importError) {
          let rollbackError = null;
          for (const [key, value] of previous) {
            if (value !== null) continue;
            try { localStorage.removeItem(key); }
            catch (error) { rollbackError ||= error; }
          }
          for (const [key, value] of previous) {
            if (value === null) continue;
            try { localStorage.setItem(key, value); }
            catch (error) { rollbackError ||= error; }
          }
          if (rollbackError) {
            throw Error(`Import failed (${errorMessage(importError)}); rollback was incomplete (${errorMessage(rollbackError)}).`);
          }
          throw Error(`Import failed; previous browser keys were restored. ${errorMessage(importError)}`);
        }
        importedBrowserKeys = allowed.length > 0;
        const skipped = entries.length - allowed.length;
        status(allowed.length
          ? `Imported ${allowed.length} browser key${allowed.length === 1 ? '' : 's'}${skipped ? ` · skipped ${skipped} unrelated key${skipped === 1 ? '' : 's'}` : ''}`
          : 'No agent-related browser keys were found; nothing was changed.');
      } else {
        if (activeTab === 'memory' && !confirmMemoryReplacement('import memory data?')) {
          status('Memory import canceled; your draft is still open.');
          e.target.value = '';
          return;
        }
        const res = await api({ op: 'agent_memory', action: 'import', payload });
        selectedMemId = null;
        status(`Imported ${res.imported}, merged ${res.merged}`);
      }
      if (importedBrowserKeys && activeTab === 'browser' && $('#b-key')) {
        browserDraft = null;
        selectedBrowserKey = '';
        $('#mb-detail').replaceChildren();
      }
      render();
      });
    } catch (err) { status(errorMessage(err), true); }
    e.target.value = '';
  };

  async function renderInspectorStats() {
    const request = ++inspectorStatsSequence;
    const ins = $('#mb-inspector');
    try {
      const [memStats, suiteStats] = await Promise.all([
        api({ op: 'agent_memory', action: 'stats' }),
        api({ op: 'memory_suite', action: 'stats' }),
      ]);
      if (request !== inspectorStatsSequence) return;
      ins.innerHTML = `
        <details open><summary>MemoryManager Stats</summary><pre>${escapeHtml(JSON.stringify(memStats, null, 2))}</pre></details>
        <details open><summary>Architectures Stats</summary><pre>${escapeHtml(JSON.stringify(suiteStats, null, 2))}</pre></details>
      `;
    } catch {
      if (request !== inspectorStatsSequence) return;
      ins.innerHTML = `<p>Connect to the local Python relay server (<code>server/server.py</code>) to inspect runtime databases. Browser Storage tab works offline.</p>`;
    }
  }

  // ---------------------------------------------------------------- Sessions
  async function renderSessions() {
    const side = $('#mb-sidebar'), detail = $('#mb-detail');
    const viewSequence = ++sessionViewSequence;
    let listRequest = 0;
    let sessionSearchTimer = 0;
    let sessionAnnouncementTimer = 0;
    let sessionCursor = 0;
    let detailRequest = 0;
    let sessionBaseline = null;
    let scratchBaseline = null;
    side.innerHTML = `
      <div class="mb-row">
        <input id="s-q" class="mb-fill" type="search" aria-label="Filter sessions" placeholder="Filter sessions…">
        <button id="s-refresh" type="button" aria-label="Refresh sessions">↻</button>
      </div>
      <p id="s-count" aria-live="off"></p>
      <p id="s-filter-status" class="mb-sr-only" role="status" aria-live="polite" aria-atomic="true"></p>
      <div class="mb-list" id="s-list"></div>
      <button id="s-more" type="button" hidden>Load more sessions</button>
    `;
    detail.innerHTML = `<p>Select a coding agent session to edit its goal, memory persistence, per-session skills, or scratchpad.</p>`;

    function currentSessionDraft() {
      if (!$('#s-goal')) return null;
      return {
        goal: $('#s-goal').value,
        rememberSessions: $('#s-rem').checked,
        sessionSkills: $('#s-skills').value,
      };
    }
    function currentScratchDraft() {
      if (!$('#sc-key') || !$('#sc-val')) return null;
      return { key: $('#sc-key').value, value: $('#sc-val').value };
    }
    function confirmSessionReplacement(action = 'continue?', { ignoreScratchpad = false } = {}) {
      const current = currentSessionDraft();
      const sessionChanged = Boolean(sessionBaseline && current && JSON.stringify(current) !== JSON.stringify(sessionBaseline));
      const scratch = currentScratchDraft();
      const scratchChanged = Boolean(!ignoreScratchpad && scratchBaseline && scratch && JSON.stringify(scratch) !== JSON.stringify(scratchBaseline));
      if (!sessionChanged && !scratchChanged) return true;
      const draftName = sessionChanged && scratchChanged ? 'session and scratchpad changes' : sessionChanged ? 'session changes' : 'scratchpad changes';
      if (confirm(`Discard unsaved ${draftName} and ${action}`)) return true;
      status('Change canceled. Your draft is still open.');
      return false;
    }
    confirmSessionExit = confirmSessionReplacement;

    async function loadList(append = false) {
      clearTimeout(sessionAnnouncementTimer);
      sessionAnnouncementTimer = 0;
      const request = ++listRequest;
      const query = $('#s-q').value.trim();
      const cursor = append ? sessionCursor : 0;
      const list = $('#s-list'), moreButton = $('#s-more');
      list.setAttribute('aria-busy', 'true');
      moreButton.disabled = true;
      if (!append) moreButton.hidden = true;
      $('#s-count').textContent = append ? 'Loading more sessions…' : 'Loading sessions…';

      let data;
      try {
        data = await api({ op: 'run_history', query, cursor, limit: 50 });
      } catch (error) {
        if (request === listRequest && viewSequence === sessionViewSequence && activeTab === 'sessions') {
          if (append) {
            $('#s-count').textContent = 'Could not load more sessions. Your current list is unchanged.';
            status(errorMessage(error, 'Session list could not be loaded.'), true);
          } else if (list.querySelector('button[data-session-id]')) {
            $('#s-count').textContent = 'Session list refresh failed. Showing previous results.';
            showRefreshError(list, 'Session list', error, loadList);
          } else {
            showLoadError(list, 'Session list', error, loadList);
          }
        }
        return false;
      } finally {
        if (request === listRequest && viewSequence === sessionViewSequence && activeTab === 'sessions') {
          list.removeAttribute('aria-busy');
          moreButton.disabled = false;
        }
      }
      if (request !== listRequest || viewSequence !== sessionViewSequence || activeTab !== 'sessions') return false;

      const focusedSessionId = !append && list.contains(document.activeElement)
        ? document.activeElement.dataset.sessionId
        : '';
      if (!append) list.replaceChildren();
      const runs = data.runs || [];
      const existingIds = new Set([...list.querySelectorAll('button[data-session-id]')].map(button => button.dataset.sessionId));
      for (const run of runs) {
        if (existingIds.has(run.id)) continue;
        const goal = typeof run.goal === 'string' ? run.goal : 'Untitled session';
        const runSummary = `${run.status} · ${run.outcome || 'active'} · ${run.toolCalls} calls`;
        const summary = `${runSummary} · updated ${new Date(run.updatedAt).toLocaleString()} · ${run.id}`;
        const b = el('button', goal.length > 70 ? goal.slice(0, 67) + '…' : goal);
        b.type = 'button';
        b.dataset.sessionId = run.id;
        b.dataset.summary = runSummary;
        b.title = goal;
        b.setAttribute('aria-label', goal + '. ' + summary);
        if (run.id === selectedSessionId) b.setAttribute('aria-current', 'true');
        b.append(el('small', summary));
        b.onclick = () => {
          if (!confirmSessionReplacement()) return;
          list.querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
          b.setAttribute('aria-current', 'true');
          selectedSessionId = run.id;
          sessionBaseline = null;
          scratchBaseline = null;
          runAction(() => loadDetail(run.id));
        };
        list.append(b);
        existingIds.add(run.id);
      }
      if (!append && !runs.length) {
        list.append(el(
          'p',
          query ? 'No sessions match this search.' : 'No saved coding-agent sessions.',
        ));
        if (query) {
          const clearSearch = el('button', 'Clear search and show all sessions', { type: 'button' });
          clearSearch.onclick = () => {
            $('#s-q').value = '';
            loadList().then(() => $('#s-q')?.focus());
          };
          list.append(clearSearch);
        }
      }

      sessionCursor = data.nextCursor || 0;
      const total = Number(data.total) || 0;
      const first = total ? cursor + 1 : 0;
      const last = Math.min(cursor + runs.length, total);
      $('#s-count').textContent = `Showing ${first}–${last} of ${total} ${query ? 'matching ' : ''}sessions.`;
      moreButton.hidden = data.done !== false;
      sessionAnnouncementTimer = setTimeout(() => {
        sessionAnnouncementTimer = 0;
        if (viewSequence !== sessionViewSequence || activeTab !== 'sessions') return;
        const searchLabel = query ? `Search for “${query}”: ` : 'Session list updated. ';
        $('#s-filter-status').textContent = searchLabel + $('#s-count').textContent;
      }, 400);

      if (focusedSessionId) {
        const row = [...list.querySelectorAll('button')]
          .find(button => button.dataset.sessionId === focusedSessionId);
        if (row) row.focus({ preventScroll: true });
        else $('#s-q').focus();
      }
      return true;
    }

    async function loadDetail(id) {
      const request = ++detailRequest;
      const restoreRetryFocus = $('#s-list').contains(document.activeElement);
      const restoreDetailFocus = detail.contains(document.activeElement);
      const focusedControlId = restoreDetailFocus ? document.activeElement.id : '';
      detail.replaceChildren(el('p', 'Loading session details…'));
      status('Loading session details…');
      let s;
      try {
        s = await api({ op: 'session', session: id });
      } catch (error) {
        if (request === detailRequest && viewSequence === sessionViewSequence && selectedSessionId === id && activeTab === 'sessions') {
          showLoadError(detail, 'Session details', error, () => loadDetail(id), restoreRetryFocus);
          status(`Session ${id.slice(0, 10)} could not be loaded.`, true);
        }
        return;
      }
      if (request !== detailRequest || viewSequence !== sessionViewSequence || selectedSessionId !== id || activeTab !== 'sessions') return;
      let scratch;
      let scratchError = '';
      try {
        scratch = await api({ op: 'scratchpad', session: id, action: 'list' });
      } catch (error) {
        scratch = { keys: [] };
        scratchError = errorMessage(error, 'Scratchpad data could not be loaded.');
      }
      if (request !== detailRequest || viewSequence !== sessionViewSequence || selectedSessionId !== id || activeTab !== 'sessions') return;
      detail.innerHTML = `
        <div class="mb-row"><strong>Session ${escapeHtml(s.id)}</strong><button type="button" id="s-save" class="primary">Save changes</button><button type="button" id="s-del">Delete session</button></div>
        <label>Goal<textarea id="s-goal" rows="3"></textarea></label>
        <label class="mb-checkbox-row"><input id="s-rem" type="checkbox">Remember this session in long-term memory</label>
        <label>Per-session skills JSON<textarea id="s-skills" rows="6" spellcheck="false"></textarea></label>
        <details open><summary>Session Scratchpad (${(scratch.keys || []).length} keys)</summary>
          ${scratchError ? `<p>Scratchpad unavailable: ${escapeHtml(scratchError)}</p>` : ''}
          <div class="mb-row">
            <input id="sc-key" aria-label="Scratchpad key" maxlength="80" placeholder="key">
            <input id="sc-val" class="mb-fill" aria-label="Scratchpad value" maxlength="20000" placeholder="value">
            <button type="button" id="sc-set">Set key</button>
          </div>
          <p class="small-note">Keys use 1–80 letters, digits, periods, underscores, colons, or hyphens. Values can be up to 20,000 characters.</p>
          <pre id="sc-list"></pre>
        </details>
        <details>
          <summary>Events (${s.events.length})</summary>
          <pre id="s-events"></pre>
        </details>
      `;
      $('#s-goal').value = s.goal || '';
      $('#s-rem').checked = s.rememberSessions !== false;
      $('#s-skills').value = JSON.stringify(s.sessionSkills || {}, null, 2);
      sessionBaseline = currentSessionDraft();
      scratchBaseline = currentScratchDraft();
      $('#sc-list').textContent = JSON.stringify(scratch.keys || [], null, 2);
      $('#s-events').textContent = JSON.stringify(s.events.slice(-25), null, 2);
      const focusTarget = focusedControlId && detail.querySelector('#' + focusedControlId);
      if (focusTarget) focusTarget.focus({ preventScroll: true });
      else if (restoreDetailFocus) $('#s-goal').focus();
      status(scratchError
        ? `Loaded session ${s.id.slice(0, 10)}. Scratchpad data is unavailable.`
        : `Loaded session ${s.id.slice(0, 10)}.`);

      $('#sc-set').onclick = async () => {
        const keyField = $('#sc-key'), valueField = $('#sc-val');
        const key = keyField.value.trim(), value = valueField.value;
        if (!/^[A-Za-z0-9_.:-]{1,80}$/.test(key)) {
          markFieldError(keyField, 'Use 1–80 letters, digits, periods, underscores, colons, or hyphens for the scratchpad key.');
          keyField.focus();
          return;
        }
        const existingKey = (scratch.keys || []).find(item => item.key === key);
        if (existingKey && !window.confirm(
          `“${key}” already contains ${existingKey.characters} characters. Setting it will replace the current value. Continue?`
        )) {
          status('Scratchpad value was not changed.');
          valueField.focus();
          return;
        }
        await withBusyButton($('#sc-set'), 'Saving…', async () => {
          const previousKeyDisabled = keyField.disabled, previousValueDisabled = valueField.disabled;
          keyField.disabled = true;
          valueField.disabled = true;
          const isCurrentSession = () => activeTab === 'sessions'
            && viewSequence === sessionViewSequence
            && selectedSessionId === s.id
            && keyField.isConnected;
          try {
            await api({ op: 'scratchpad', session: s.id, action: 'set', key, value });
            status('Updated scratchpad key');
            if (!isCurrentSession()) return;
            keyField.value = '';
            valueField.value = '';
            scratchBaseline = currentScratchDraft();
            try {
              const latest = await api({ op: 'scratchpad', session: s.id, action: 'list' });
              if (!isCurrentSession()) return;
              scratch.keys = latest.keys || [];
              $('#sc-list').textContent = JSON.stringify(latest.keys || [], null, 2);
              const summary = $('#sc-list').closest('details')?.querySelector('summary');
              if (summary) summary.textContent = `Session Scratchpad (${(latest.keys || []).length} keys)`;
            } catch (error) {
              if (isCurrentSession()) status(`Key saved, but the scratchpad list could not refresh: ${errorMessage(error)}`, true);
            }
          } catch (error) { status(errorMessage(error), true); }
          finally {
            if (keyField.isConnected) keyField.disabled = previousKeyDisabled;
            if (valueField.isConnected) valueField.disabled = previousValueDisabled;
          }
        });
      };
      $('#s-save').onclick = () => withBusyButton($('#s-save'), 'Saving…', async () => {
        let sessionSkills;
        try {
          sessionSkills = JSON.parse($('#s-skills').value || '{}');
        } catch {
          markFieldError($('#s-skills'), 'Per-session skills must be valid JSON. Correct the field before saving.');
          $('#s-skills').focus();
          return;
        }
        if (!sessionSkills || typeof sessionSkills !== 'object' || Array.isArray(sessionSkills)) {
          markFieldError($('#s-skills'), 'Per-session skills must be a JSON object, such as {}.');
          $('#s-skills').focus();
          return;
        }
        const savedDraft = currentSessionDraft();
        const sessionControls = [...detail.querySelectorAll('#s-goal, #s-rem, #s-skills, #s-del')];
        sessionControls.forEach(control => { control.disabled = true; });
        try {
          await api({ op: 'session_update', session: s.id, goal: savedDraft.goal, rememberSessions: savedDraft.rememberSessions, sessionSkills });
          sessionBaseline = savedDraft;
          const row = $('#s-list').querySelector(`[data-session-id="${CSS.escape(s.id)}"]`);
          const summary = row?.querySelector('small');
          if (row && summary) {
            const goal = savedDraft.goal || 'Untitled session';
            const runSummary = row.dataset.summary || '';
            const accessibleSummary = `${runSummary} · updated ${new Date().toLocaleString()} · ${s.id}`;
            row.title = goal;
            row.setAttribute('aria-label', goal + '. ' + accessibleSummary);
            summary.textContent = accessibleSummary;
            row.replaceChildren(document.createTextNode(goal.length > 70 ? goal.slice(0, 67) + '…' : goal), summary);
          }
          status('Saved session ' + s.id.slice(0, 10));
        } catch (e) { status(errorMessage(e), true); }
        finally {
          sessionControls.forEach(control => {
            if (control.isConnected) control.disabled = false;
          });
        }
      });
      $('#s-del').onclick = async () => {
        const draftWarning = (sessionBaseline && JSON.stringify(currentSessionDraft()) !== JSON.stringify(sessionBaseline))
          || (scratchBaseline && JSON.stringify(currentScratchDraft()) !== JSON.stringify(scratchBaseline))
          ? ' Unsaved session or scratchpad changes will also be discarded.'
          : '';
        if (!confirm('Delete session ' + s.id + '?' + draftWarning)) {
          status('Session deletion canceled. The session and its draft remain unchanged.');
          return;
        }
        await withBusyButton($('#s-del'), 'Deleting…', () => runAction(async () => {
          await api({ op: 'session_delete', session: s.id });
          selectedSessionId = null;
          status('Deleted session');
          await render();
          if (activeTab === 'sessions') $('#s-q')?.focus({ preventScroll: true });
        }));
      };
    }

    $('#s-refresh').onclick = () => {
      clearTimeout(sessionSearchTimer);
      sessionSearchTimer = 0;
      loadList().catch(error => status(errorMessage(error), true));
    };
    $('#s-more').onclick = async () => {
      await loadList(true);
      if ($('#s-more').hidden) {
        const last = $('#s-list').querySelector('button[data-session-id]:last-of-type');
        (last || $('#s-q')).focus({ preventScroll: true });
      }
    };
    $('#s-q').oninput = () => {
      clearTimeout(sessionSearchTimer);
      clearTimeout(sessionAnnouncementTimer);
      sessionAnnouncementTimer = 0;
      listRequest++;
      $('#s-list').setAttribute('aria-busy', 'true');
      $('#s-more').disabled = true;
      $('#s-more').hidden = true;
      $('#s-count').textContent = 'Searching sessions…';
      sessionSearchTimer = setTimeout(() => {
        sessionSearchTimer = 0;
        if (viewSequence !== sessionViewSequence || activeTab !== 'sessions') return;
        loadList().catch(error => status(errorMessage(error), true));
      }, 200);
    };
    await loadList();
    if (selectedSessionId) await loadDetail(selectedSessionId);
  }

  // --------------------------------------------------------- Long-Term Memory
  async function renderMemory() {
    const side = $('#mb-sidebar'), detail = $('#mb-detail');
    const viewSequence = ++memoryViewSequence;
    let listRequest = 0;
    let memoryCursor = 0;
    let editorRequest = 0;
    let editorBaseline = null;
    side.innerHTML = `
      <div class="mb-row">
        <input id="m-q" class="mb-fill" type="search" aria-label="Search memories" placeholder="Search memories…">
        <button id="m-search" type="button" aria-label="Search memories">Search</button>
      </div>
      <div class="mb-row">
        <select id="m-kind" aria-label="Filter memories by kind">
          <option value="">All kinds</option>
          <option>fact</option>
          <option>lesson</option>
          <option>episode</option>
          <option>preference</option>
          <option>procedure</option>
          <option>note</option>
        </select>
        <button id="m-new" type="button">+ New</button>
        <button id="m-cons" type="button">Consolidate</button>
      </div>
      <p id="m-count" role="status" aria-live="polite"></p>
      <div class="mb-list" id="m-list"></div>
      <button id="m-more" type="button" hidden>Load more memories</button>
    `;
    detail.innerHTML = `<p>Select a memory item or click <strong>+ New</strong> to create one.</p>`;

    function editorHasUnsavedChanges() {
      if (!editorBaseline) return false;
      return $('#me-kind')?.value !== editorBaseline.kind
        || $('#me-imp')?.value !== editorBaseline.importance
        || $('#me-conf')?.value !== editorBaseline.confidence
        || $('#me-title')?.value !== editorBaseline.title
        || $('#me-tags')?.value !== editorBaseline.tags
        || $('#me-content')?.value !== editorBaseline.content
        || $('#me-pin')?.checked !== editorBaseline.pinned;
    }
    function confirmEditorReplacement(action = 'open another editor?') {
      if (!editorHasUnsavedChanges()) return true;
      if (confirm(`Discard unsaved memory changes and ${action}`)) return true;
      status('Memory change canceled. Your draft is still open.');
      return false;
    }
    confirmMemoryReplacement = confirmEditorReplacement;

    async function loadList(append = false) {
      const request = ++listRequest;
      const query = $('#m-q').value.trim(), kind = $('#m-kind').value;
      const cursor = append && !query ? memoryCursor : 0;
      const list = $('#m-list'), moreButton = $('#m-more');
      list.setAttribute('aria-busy', 'true');
      moreButton.disabled = true;
      if (!append) moreButton.hidden = true;
      $('#m-count').textContent = append ? 'Loading more memories…' : 'Loading memories…';

      let data;
      try {
        data = query
          ? await api({ op: 'agent_memory', action: 'recall', query, ...(kind ? { kinds: [kind] } : {}), limit: 40 })
          : await api({ op: 'agent_memory', action: 'list', ...(kind ? { kind } : {}), cursor, limit: 50 });
      } catch (error) {
        if (request === listRequest && viewSequence === memoryViewSequence && activeTab === 'memory') {
          if (append) {
            $('#m-count').textContent = 'Could not load more memories. Your current list is unchanged.';
            status(errorMessage(error, 'Memory list could not be loaded.'), true);
          } else if (list.querySelector('button[data-memory-id]')) {
            $('#m-count').textContent = 'Memory list refresh failed. Showing previous results.';
            showRefreshError(list, 'Memory list', error, loadList);
          } else {
            showLoadError(list, 'Memory list', error, loadList);
          }
        }
        return false;
      } finally {
        if (request === listRequest && viewSequence === memoryViewSequence && activeTab === 'memory') {
          list.removeAttribute('aria-busy');
          moreButton.disabled = false;
        }
      }
      if (request !== listRequest || viewSequence !== memoryViewSequence || activeTab !== 'memory') return false;

      const focusedMemoryId = !append && list.contains(document.activeElement)
        ? document.activeElement.dataset.memoryId
        : '';
      if (!append) list.replaceChildren();
      const items = data.items || [];
      const existingIds = new Set([...list.querySelectorAll('button[data-memory-id]')].map(button => button.dataset.memoryId));
      for (const item of items) {
        if (existingIds.has(item.id)) continue;
        const b = el('button', `${item.pinned ? '📌 ' : ''}[${item.kind}] ${item.title || item.id}`);
        b.type = 'button';
        b.dataset.memoryId = item.id;
        if (item.id === selectedMemId) b.setAttribute('aria-current', 'true');
        b.append(el('small', `imp ${item.importance} · ret ${item.retention} · ${(item.tags || []).join(', ')}`));
        b.onclick = () => {
          if (!confirmEditorReplacement()) return;
          list.querySelector('[aria-current="true"]')?.removeAttribute('aria-current');
          b.setAttribute('aria-current', 'true');
          selectedMemId = item.id;
          runAction(() => loadEditor(item.id));
        };
        list.append(b);
        existingIds.add(item.id);
      }
      if (!append && !items.length) {
        list.append(el(
          'p',
          query || kind ? 'No memories match these filters.' : 'No memories found.',
        ));
        if (query || kind) {
          const clearFilters = el('button', 'Clear filters and show all memories', { type: 'button' });
          clearFilters.onclick = () => {
            $('#m-q').value = '';
            $('#m-kind').value = '';
            loadList().then(() => $('#m-q')?.focus());
          };
          list.append(clearFilters);
        }
      }

      if (query) {
        const shown = items.length, matched = Number(data.matched) || 0;
        $('#m-count').textContent = matched > shown
          ? `Showing the top ${shown} of ${matched} matching memories. Refine the query to find other results.`
          : `Showing ${shown} matching memories.`;
        memoryCursor = 0;
        moreButton.hidden = true;
      } else {
        memoryCursor = data.nextCursor || 0;
        const total = Number(data.total) || 0;
        const first = total ? cursor + 1 : 0;
        const last = Math.min(cursor + items.length, total);
        $('#m-count').textContent = `Showing ${first}–${last} of ${total} memories.`;
        moreButton.hidden = data.done !== false;
      }

      if (focusedMemoryId) {
        const row = [...list.querySelectorAll('button')]
          .find(button => button.dataset.memoryId === focusedMemoryId);
        if (row) row.focus({ preventScroll: true });
        else $('#m-q').focus();
      }
      return true;
    }

    async function loadEditor(id = null, { announce = true } = {}) {
      const request = ++editorRequest;
      const restoreRetryFocus = Boolean(id) && $('#m-list').contains(document.activeElement);
      const restoreEditorFocus = detail.contains(document.activeElement);
      const focusedControlId = restoreEditorFocus
        ? document.activeElement.id
        : '';
      editorBaseline = null;
      if (id) {
        detail.replaceChildren(el('p', 'Loading memory…', announce ? {} : { role: 'status' }));
        if (announce) status('Loading memory details…');
      }
      let item;
      try {
        item = id
          ? await api({ op: 'agent_memory', action: 'read', id })
          : { id: null, kind: 'fact', title: '', content: '', tags: [], importance: 0.6, confidence: 0.8, pinned: false };
      } catch (error) {
        if (request === editorRequest && viewSequence === memoryViewSequence && selectedMemId === id && activeTab === 'memory') {
          showLoadError(detail, 'Memory item', error, () => loadEditor(id), restoreRetryFocus);
          if (announce) status(`Memory ${String(id).slice(0, 10)} could not be loaded.`, true);
        }
        return;
      }
      if (request !== editorRequest || viewSequence !== memoryViewSequence || selectedMemId !== id || activeTab !== 'memory') return;
      detail.innerHTML = `
        <div class="mb-row">
          <strong>${item.id ? 'Memory ' + escapeHtml(item.id) : 'New Memory'}</strong>
          <button type="button" id="m-save" class="primary">Save</button>
          ${item.id ? '<button type="button" id="m-del">Forget</button>' : ''}
        </div>
        <div class="mb-row">
          <label class="mb-fill">Kind
            <select id="me-kind">
              <option>fact</option>
              <option>lesson</option>
              <option>episode</option>
              <option>preference</option>
              <option>procedure</option>
              <option>note</option>
            </select>
          </label>
          <label class="mb-fill">Importance
            <input id="me-imp" type="number" step="any" min="0" max="1" required aria-describedby="me-importance-help">
            <small class="mb-field-help" id="me-importance-help">How strongly this memory should be retained over time (0 to 1).</small>
          </label>
          <label class="mb-fill">Confidence
            <input id="me-conf" type="number" step="any" min="0" max="1" required aria-describedby="me-confidence-help">
            <small class="mb-field-help" id="me-confidence-help">How reliable this information is; lower confidence reduces retention (0 to 1).</small>
          </label>
        </div>
        <label>Title
          <input id="me-title" maxlength="200" required>
        </label>
        <label>Tags (comma-separated)
          <input id="me-tags">
        </label>
        <label>Content
          <textarea id="me-content" rows="7" required aria-describedby="me-content-help me-content-count"></textarea>
          <small class="mb-field-help" id="me-content-help">Limit: ${MAX_MEMORY_CONTENT.toLocaleString()} characters.</small>
          <small class="mb-field-help mb-field-count" id="me-content-count" aria-live="off"></small>
        </label>
        <label class="mb-checkbox-row">
          <input id="me-pin" type="checkbox">
          Pinned (immune to forgetting &amp; pruning)
        </label>
      `;
      $('#me-kind').value = item.kind;
      $('#me-imp').value = item.importance;
      $('#me-conf').value = item.confidence;
      $('#me-title').value = item.title || '';
      $('#me-tags').value = (item.tags || []).join(', ');
      $('#me-content').value = item.content || '';
      $('#me-pin').checked = !!item.pinned;
      let validationMessage = '';
      let validationField = null;
      let validationRule = null;
      const contentLength = () => {
        const characters = $('#me-content').value[Symbol.iterator]();
        let count = 0;
        while (!characters.next().done) count++;
        return count;
      };
      const updateContentCount = () => {
        const count = contentLength();
        const field = $('#me-content');
        const output = $('#me-content-count');
        const overLimit = count > MAX_MEMORY_CONTENT;
        output.textContent =
          `${count.toLocaleString()} / ${MAX_MEMORY_CONTENT.toLocaleString()} characters`
          + (overLimit ? ' · over limit' : '');
        output.classList.toggle('mb-over-limit', overLimit);
        field.toggleAttribute('aria-invalid', overLimit || validationField === field);
        if (overLimit) field.setAttribute('aria-errormessage', 'me-content-count');
        else if (validationField === field) field.setAttribute('aria-errormessage', 'mb-status');
        else field.removeAttribute('aria-errormessage');
      };
      updateContentCount();
      editorBaseline = {
        kind: $('#me-kind').value,
        importance: $('#me-imp').value,
        confidence: $('#me-conf').value,
        title: $('#me-title').value,
        tags: $('#me-tags').value,
        content: $('#me-content').value,
        pinned: $('#me-pin').checked,
      };
      const focusTarget = focusedControlId && detail.querySelector('#' + focusedControlId);
      if (focusTarget) focusTarget.focus({ preventScroll: true });
      else if (!id || restoreEditorFocus) $('#me-title').focus();
      if (announce) status(id ? `Loaded memory ${String(id).slice(0, 10)}.` : 'New memory entry ready.');

      const markInvalid = (field, message, rule) => {
        validationMessage = message;
        validationField = field;
        validationRule = rule;
        status(message, true);
        field.setAttribute('aria-invalid', 'true');
        field.setAttribute(
          'aria-errormessage',
          rule === 'length' && field.id === 'me-content'
            ? 'me-content-count'
            : 'mb-status',
        );
        field.focus();
      };
      for (const field of ['#me-imp', '#me-conf', '#me-title', '#me-content']) {
        $(field).addEventListener('input', event => {
          const currentField = event.currentTarget;
          if (currentField.id === 'me-content') updateContentCount();
          if (currentField === validationField) {
            const value = currentField.value.trim();
            const resolved = validationRule === 'required'
              ? Boolean(value)
              : validationRule === 'length'
                ? contentLength() <= MAX_MEMORY_CONTENT
                : value !== '' && Number.isFinite(Number(value))
                  && Number(value) >= 0 && Number(value) <= 1;
            if (resolved) {
              if ($('#mb-status').textContent === validationMessage) status('Ready');
              validationMessage = '';
              validationField = null;
              validationRule = null;
              if (currentField.id === 'me-content') updateContentCount();
              else {
                currentField.removeAttribute('aria-invalid');
                currentField.removeAttribute('aria-errormessage');
              }
            } else {
              currentField.setAttribute('aria-invalid', 'true');
              if (currentField.id !== 'me-content' || contentLength() <= MAX_MEMORY_CONTENT) {
                currentField.setAttribute('aria-errormessage', 'mb-status');
              }
            }
          } else if (currentField.id !== 'me-content') {
            currentField.removeAttribute('aria-invalid');
            currentField.removeAttribute('aria-errormessage');
          }
        });
      }

      $('#m-save').onclick = () => withBusyButton($('#m-save'), 'Saving…', async () => {
        const editorControls = [...detail.querySelectorAll('input, select, textarea, button:not(#m-save)')];
        try {
          const title = $('#me-title'), content = $('#me-content');
          const scores = [['#me-imp', 'Importance'], ['#me-conf', 'Confidence']];
          validationMessage = '';
          validationField = null;
          validationRule = null;
          for (const selector of ['#me-title', '#me-content', ...scores.map(([field]) => field)]) {
            $(selector).removeAttribute('aria-invalid');
            $(selector).removeAttribute('aria-errormessage');
          }
          const emptyField = !title.value.trim() ? [title, 'Enter a title for this memory.']
            : !content.value.trim() ? [content, 'Enter the memory content.']
            : null;
          if (emptyField) {
            markInvalid(emptyField[0], emptyField[1], 'required');
            return;
          }
          if (contentLength() > MAX_MEMORY_CONTENT) {
            markInvalid(
              content,
              `Memory content is limited to ${MAX_MEMORY_CONTENT.toLocaleString()} characters. Shorten it before saving.`,
              'length',
            );
            return;
          }
          for (const [selector, label] of scores) {
            const field = $(selector), value = field.value.trim();
            if (value && Number.isFinite(Number(value)) && Number(value) >= 0 && Number(value) <= 1) continue;
            markInvalid(field, `${label} must be a number from 0 to 1.`, 'score');
            return;
          }
          const tags = $('#me-tags').value.split(',').map(s => s.trim()).filter(Boolean);
          editorControls.forEach(control => { control.disabled = true; });
          detail.setAttribute('aria-busy', 'true');
          const res = await api({
            op: 'agent_memory',
            action: item.id ? 'update' : 'remember',
            ...(item.id ? { id: item.id, expectedRevision: item.revision } : {}),
            kind: $('#me-kind').value, title: $('#me-title').value, content: $('#me-content').value, tags,
            importance: Number($('#me-imp').value), confidence: Number($('#me-conf').value), pinned: $('#me-pin').checked,
          });
          const savedId = res.id || item.id;
          status('Saved memory ' + savedId);
          if (activeTab === 'memory' && viewSequence === memoryViewSequence && selectedMemId === id) {
            selectedMemId = savedId;
            await Promise.all([runAction(loadList), loadEditor(savedId, { announce: false })]);
          }
          renderInspectorStats();
        } catch (e) { status(errorMessage(e), true); }
        finally {
          editorControls.forEach(control => {
            if (control.isConnected) control.disabled = false;
          });
          detail.removeAttribute('aria-busy');
        }
      });
      if (item.id) {
        $('#m-del').onclick = async () => {
          const label = item.title || item.id;
          const pinnedWarning = item.pinned ? ' This memory is pinned and will still be deleted.' : '';
          const draftWarning = editorHasUnsavedChanges() ? ' Unsaved editor changes will also be discarded.' : '';
          if (!confirm(`Permanently forget “${label}”? This cannot be undone.${pinnedWarning}${draftWarning}`)) {
            status('Memory deletion canceled. The memory and its draft remain unchanged.');
            return;
          }
          await withBusyButton($('#m-del'), 'Forgetting…', () => runAction(async () => {
            await api({ op: 'agent_memory', action: 'forget', id: item.id, force: true });
            selectedMemId = null;
            status('Forgot memory ' + item.id);
            await render();
            $('#m-q')?.focus({ preventScroll: true });
            renderInspectorStats();
          }));
        };
      }
    }

    $('#m-search').onclick = () => loadList().catch(e => status(errorMessage(e), true));
    $('#m-more').onclick = async () => {
      await loadList(true);
      if ($('#m-more').hidden) {
        const last = $('#m-list').querySelector('button[data-memory-id]:last-of-type');
        (last || $('#m-q')).focus({ preventScroll: true });
      }
    };
    $('#m-q').addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      $('#m-search').click();
    });
    $('#m-kind').onchange = () => loadList().catch(e => status(errorMessage(e), true));
    $('#m-new').onclick = () => {
      if (!confirmEditorReplacement()) return;
      selectedMemId = null;
      runAction(() => loadEditor(null));
    };
    $('#m-cons').onclick = async () => {
      if (!confirmEditorReplacement('consolidate memory data?')) return;
      await runAction(async () => {
        const res = await api({ op: 'agent_memory', action: 'consolidate' });
        selectedMemId = null;
        detail.replaceChildren(el('p', 'Memory was consolidated. Select an item to inspect the updated data.'));
        status(`Consolidated: expired ${res.expired}, merged ${res.merged}, pruned ${res.pruned}`);
        await runAction(loadList);
        renderInspectorStats();
      });
    };
    await loadList();
    if (selectedMemId) await loadEditor(selectedMemId);
  }

  // ------------------------------------------------ Memory Architectures
  async function renderArchitectures() {
    const side = $('#mb-sidebar'), detail = $('#mb-detail');
    const renderSequence = ++architectureRenderSequence;
    let listRequest = 0;
    detail.replaceChildren(el('p', 'Select a memory architecture record or click + New to create one.'));
    let architectureDraftBaseline = null;
    function currentArchitectureDraft() {
      const controls = [...detail.querySelectorAll('input, select, textarea')];
      return controls.length ? controls.map(control => ({
        id: control.id,
        value: control.value,
        checked: control.type === 'checkbox' ? control.checked : undefined,
      })) : null;
    }
    function rememberArchitectureDraft() {
      architectureDraftBaseline = currentArchitectureDraft();
    }
    function confirmArchitectureDraft(action) {
      const current = currentArchitectureDraft();
      if (!current || !architectureDraftBaseline || JSON.stringify(current) === JSON.stringify(architectureDraftBaseline)) return true;
      if (confirm(`Discard unsaved memory architecture changes and ${action}`)) return true;
      status('Change canceled. Your memory architecture draft is still open.');
      return false;
    }
    confirmArchitectureExit = () => confirmArchitectureDraft('leave this editor?');

    function deleteArchitectureRecord(button, action, id, label) {
      const current = currentArchitectureDraft();
      const hasUnsavedDraft = Boolean(current && architectureDraftBaseline
        && JSON.stringify(current) !== JSON.stringify(architectureDraftBaseline));
      const draftWarning = hasUnsavedDraft ? ' Unsaved editor changes will also be discarded.' : '';
      if (!confirm(`Delete this ${label}? This cannot be undone.${draftWarning}`)) {
        status(`${label[0].toUpperCase()}${label.slice(1)} deletion canceled. The record and draft remain unchanged.`);
        return;
      }
      return withBusyButton(button, 'Deleting…', () =>
        runAction(async () => {
          await api({ op: 'memory_suite', action, id });
          status(`Deleted ${label}`);
          detail.replaceChildren(
            el('p', 'Record deleted. Select another record or click + New to create one.'),
          );
          await refreshAfterArchitectureMutation();
        }),
      );
    }

    side.innerHTML = `
      <div class="mb-row">
        <select id="arch-pick" class="mb-fill" aria-label="Memory architecture">
          <option value="structmem">StructMem · Typed Records</option>
          <option value="amem">A-MEM · Zettelkasten Notes</option>
          <option value="magma">MAGMA · 4-View Multi-Graph</option>
          <option value="eggent">egGENT · Episodic Trajectories</option>
          <option value="gam">GAM · Pages &amp; Researcher</option>
        </select>
      </div>
      <div class="mb-row">
        <input id="a-q" class="mb-fill" type="search" aria-label="Search memory architecture records" placeholder="Query / search…">
        <button id="a-go" type="button" class="primary">Query</button>
        <button id="a-clear" type="button" hidden>Clear query and show all records</button>
        <button id="a-new" type="button">+ New</button>
      </div>
      <div class="mb-list" id="a-list"></div>
    `;
    $('#arch-pick').value = archSubtab;
    $('#arch-pick').onchange = () => {
      if (!confirmArchitectureDraft('switch memory architectures?')) {
        $('#arch-pick').value = archSubtab;
        return;
      }
      architectureDraftBaseline = null;
      archSubtab = $('#arch-pick').value;
      detail.replaceChildren(el('p', 'Select a memory architecture record or click + New to create one.'));
      render();
    };

    async function loadSubtab() {
      const hadEditor = Boolean(currentArchitectureDraft());
      if (!confirmArchitectureDraft('refresh this list?')) return;
      architectureDraftBaseline = null;
      if (hadEditor) detail.replaceChildren(el('p', 'Loading memory architecture records…'));
      const request = ++listRequest;
      const subtab = archSubtab;
      const isCurrent = () => renderSequence === architectureRenderSequence && request === listRequest && subtab === archSubtab && activeTab === 'architectures';
      const q = $('#a-q').value.trim();
      const list = $('#a-list');
      list.replaceChildren(el('p', 'Loading memory architecture records…', { role: 'status' }));
      list.setAttribute('aria-busy', 'true');
      try {
        if (archSubtab === 'structmem') {
          const res = await api({ op: 'memory_suite', action: 'struct_query', query: q, limit: 40 });
          if (!isCurrent()) return;
          list.replaceChildren();
          for (const r of res.records || []) {
            const b = el('button', `[${r.schema}] ${r.subject}`);
            b.type = 'button'; b.append(el('small', r.object));
            b.onclick = () => editStruct(r);
            list.append(b);
          }
          detail.innerHTML = `<p>Select a StructMem record or click <strong>+ New</strong>.</p>`;
        } else if (archSubtab === 'amem') {
          const res = q
            ? await api({
                op: 'memory_suite',
                action: 'amem_search',
                query: q,
                limit: 30,
              })
            : await api({
                op: 'memory_suite',
                action: 'amem_list',
                limit: 40,
              });
          if (!isCurrent()) return;
          list.replaceChildren();
          for (const n of res.notes || []) {
            const b = el('button', n.context || n.id);
            b.type = 'button';
            b.append(
              el('small', `${(n.tags || []).join(', ')} · ${(n.links || []).length} links`),
            );
            b.onclick = () => {
              if (!confirmArchitectureDraft('open another record?')) return;
              architectureDraftBaseline = null;
              detail.innerHTML = `<div class="mb-row"><strong>A-MEM ${escapeHtml(n.id)}</strong><button id="am-del" type="button">Delete</button></div><pre>${escapeHtml(JSON.stringify(n, null, 2))}</pre>`;
              $('#am-del').onclick = () =>
                deleteArchitectureRecord($('#am-del'), 'amem_delete', n.id, 'A-MEM note');
            };
            list.append(b);
          }
        } else if (archSubtab === 'magma') {
          if (q) {
            const res = await api({
              op: 'memory_suite',
              action: 'magma_query',
              query: q,
              limit: 20,
            });
            if (!isCurrent()) return;
            detail.innerHTML = `<h3>MAGMA Query (intent: ${escapeHtml(res.intent)})</h3><pre>${escapeHtml(JSON.stringify(res, null, 2))}</pre>`;
          }
          const res = await api({ op: 'memory_suite', action: 'magma_list', limit: 40 });
          if (!isCurrent()) return;
          list.replaceChildren();
          for (const n of res.nodes || []) {
            const b = el('button', `[${n.kind}] ${n.content.slice(0, 60)}`);
            b.type = 'button';
            b.append(el('small', (n.entities || []).join(', ')));
            b.onclick = () => {
              if (!confirmArchitectureDraft('open another record?')) return;
              architectureDraftBaseline = null;
              detail.innerHTML = `<div class="mb-row"><strong>MAGMA Node ${escapeHtml(n.id)}</strong><button id="mg-del" type="button">Delete</button></div><pre>${escapeHtml(JSON.stringify(n, null, 2))}</pre>`;
              $('#mg-del').onclick = () =>
                deleteArchitectureRecord($('#mg-del'), 'magma_delete', n.id, 'MAGMA node');
            };
            list.append(b);
          }
        } else if (archSubtab === 'eggent') {
          const res = await api({
            op: 'memory_suite',
            action: 'eggent_query',
            query: q,
            limit: 20,
          });
          if (!isCurrent()) return;
          list.replaceChildren();
          for (const ep of res.episodes || []) {
            const b = el('button', `[${ep.outcome}] ${ep.goal.slice(0, 60)}`);
            b.type = 'button';
            b.append(
              el('small', `${ep.trajectory.length} steps · ${ep.transitions.length} transitions`),
            );
            b.onclick = () => {
              if (!confirmArchitectureDraft('open another record?')) return;
              architectureDraftBaseline = null;
              detail.innerHTML = `<h3>egGENT Trajectory</h3><pre>${escapeHtml(JSON.stringify(ep, null, 2))}</pre>`;
            };
            list.append(b);
          }
        } else if (archSubtab === 'gam') {
          if (q) {
            const res = await api({ op: 'memory_suite', action: 'gam_research', query: q, maxHops: 3, budgetChars: 6000 });
            if (!isCurrent()) return;
            detail.innerHTML = `<h3>GAM Research (${res.hops.length} hops · coverage ${escapeHtml(res.coverage)})</h3><pre>${escapeHtml(JSON.stringify(res, null, 2))}</pre>`;
          }
          const res = await api({ op: 'memory_suite', action: 'gam_list', limit: 40 });
          if (!isCurrent()) return;
          list.replaceChildren();
          for (const p of res.pages || []) {
            const b = el('button', p.title);
            b.type = 'button'; b.append(el('small', p.abstract));
            b.onclick = () => {
              if (!confirmArchitectureDraft('open another record?')) return;
              architectureDraftBaseline = null;
              detail.innerHTML = `<div class="mb-row"><strong>GAM Page ${escapeHtml(p.id)}</strong><button id="gp-del" type="button">Delete</button></div><pre>${escapeHtml(JSON.stringify(p, null, 2))}</pre>`;
              $('#gp-del').onclick = () =>
                deleteArchitectureRecord($('#gp-del'), 'gam_delete', p.id, 'GAM page');
            };
            list.append(b);
          }
        }
        if (!list.children.length) {
          list.append(el(
            'p',
            q ? 'No records match this query.' : 'No records in this view.',
            { role: 'status' },
          ));
        }
        list.removeAttribute('aria-busy');
        return true;
      } catch (error) {
        if (isCurrent()) {
          list.removeAttribute('aria-busy');
          detail.replaceChildren(el('p', 'Previously selected details were cleared because this view could not be refreshed. Retry before opening a record.'));
          showLoadError(list, 'Memory architecture data', error, loadSubtab);
        }
        return false;
      }
    }

    async function refreshAfterArchitectureMutation() {
      const refreshed = await runAction(loadSubtab);
      const preferredTarget = refreshed ? $('#a-new') : null;
      const focusTarget = preferredTarget || $('#a-list button');
      if (focusTarget) {
        if (focusTarget === preferredTarget) focusTarget.focus({ preventScroll: true });
        else focusTarget.focus();
      }
      renderInspectorStats();
    }

    function editStruct(rec = null) {
      if (!confirmArchitectureDraft(rec ? 'open another record?' : 'create a new record?')) return;
      architectureDraftBaseline = null;
      detail.innerHTML = `
        <div class="mb-row">
          <strong>${rec ? 'StructMem ' + escapeHtml(rec.id) : 'New StructMem Record'}</strong>
          <button type="button" id="sm-save" class="primary">Save</button>
          ${rec ? '<button type="button" id="sm-del">Delete</button>' : ''}
        </div>
        <label>Schema
          <select id="sm-schema">
            <option>entity</option>
            <option>file_summary</option>
            <option>api_contract</option>
            <option>error_pattern</option>
            <option>decision</option>
            <option>config</option>
            <option>dependency</option>
          </select>
        </label>
        <label>Data JSON
          <textarea id="sm-data" rows="8" spellcheck="false" aria-describedby="sm-data-help"></textarea>
        </label>
        <p id="sm-data-help">Use a JSON object like the example in the field; replace its values with details from this record.</p>
        <label>Tags (comma-separated)
          <input id="sm-tags">
        </label>
      `;
      $('#sm-schema').value = rec?.schema || 'file_summary';
      $('#sm-data').value = JSON.stringify(
        rec?.data || { path: 'src/app.js', purpose: 'Describe the file' },
        null,
        2,
      );
      $('#sm-tags').value = (rec?.tags || []).join(', ');
      rememberArchitectureDraft();
      if (!rec) $('#sm-schema').focus();
      const saveButton = $('#sm-save');
      saveButton.onclick = () => {
        const dataField = $('#sm-data');
        dataField.removeAttribute('aria-invalid');
        dataField.removeAttribute('aria-errormessage');
        let data;
        try { data = JSON.parse(dataField.value); }
        catch {
          markFieldError(dataField, 'Enter valid JSON for StructMem data.');
          dataField.focus();
          return;
        }
        if (!data || typeof data !== 'object' || Array.isArray(data)) {
          markFieldError(dataField, 'StructMem data must be a JSON object.');
          dataField.focus();
          return;
        }
        return withBusyEditor(saveButton, 'Saving…', async () => {
          try {
            const res = await api({ op: 'memory_suite', action: 'struct_store', ...(rec?.id ? { id: rec.id } : {}), schema: $('#sm-schema').value, data, tags: $('#sm-tags').value.split(',').map(s => s.trim()).filter(Boolean) });
            status('Saved StructMem ' + res.id);
            rememberArchitectureDraft();
            if (!rec && saveButton.isConnected && renderSequence === architectureRenderSequence && archSubtab === 'structmem') {
              architectureDraftBaseline = null;
              detail.replaceChildren(el('p', `Created StructMem ${res.id}. Select it to edit, or choose + New to add another record.`));
            }
            await refreshAfterArchitectureMutation();
          } catch (e) { status(errorMessage(e), true); }
        });
      };
      if (rec?.id) $('#sm-del').onclick = () => {
        return deleteArchitectureRecord($('#sm-del'), 'struct_delete', rec.id, 'StructMem record');
      };
    }

    $('#a-go').onclick = () => loadSubtab().catch(e => status(errorMessage(e), true));
    $('#a-q').oninput = () => {
      $('#a-clear').hidden = !$('#a-q').value.trim();
    };
    $('#a-clear').onclick = () => {
      const input = $('#a-q');
      const previous = input.value;
      input.value = '';
      $('#a-clear').hidden = true;
      loadSubtab().then((refreshed) => {
        if (!refreshed) {
          input.value = previous;
          $('#a-clear').hidden = !previous.trim();
          return;
        }
        input.focus({ preventScroll: true });
      }).catch((error) => {
        input.value = previous;
        $('#a-clear').hidden = !previous.trim();
        status(errorMessage(error), true);
      });
    };
    $('#a-q').addEventListener('keydown', event => {
      if (event.key !== 'Enter') return;
      event.preventDefault();
      $('#a-go').click();
    });
    $('#a-new').onclick = () => {
      if (archSubtab === 'structmem') return editStruct(null);
      if (archSubtab === 'amem') {
        if (!confirmArchitectureDraft('create a new note?')) return;
        architectureDraftBaseline = null;
        detail.innerHTML = `
          <div class="mb-row">
            <strong>New A-MEM Note</strong>
            <button id="am-add" class="primary" type="button">Save Note</button>
          </div>
          <label>Context
            <input id="am-ctx">
          </label>
          <label>Content
            <textarea id="am-txt" rows="6"></textarea>
          </label>
          <label>Tags
            <input id="am-tags">
          </label>
        `;
        rememberArchitectureDraft();
        $('#am-add').onclick = () => {
          if (!requireTextFields([['#am-ctx', 'the note context'], ['#am-txt', 'the note content']])) return;
          const button = $('#am-add');
          return withBusyEditor(button, 'Saving…', () => runAction(async () => {
            await api({ op: 'memory_suite', action: 'amem_add', context: $('#am-ctx').value, content: $('#am-txt').value, tags: $('#am-tags').value.split(',').map(s => s.trim()).filter(Boolean) });
            status('Saved A-MEM note');
            architectureDraftBaseline = null;
            if (button.isConnected && renderSequence === architectureRenderSequence && archSubtab === 'amem') detail.replaceChildren(el('p', 'A-MEM note saved. Choose + New to add another note.'));
            await refreshAfterArchitectureMutation();
          }));
        };
        $('#am-ctx').focus();
      } else if (archSubtab === 'magma') {
        if (!confirmArchitectureDraft('create a new node?')) return;
        architectureDraftBaseline = null;
        detail.innerHTML = `
          <div class="mb-row">
            <strong>New MAGMA Node</strong>
            <button id="mg-add" class="primary" type="button">Add Node</button>
          </div>
          <label>Kind
            <input id="mg-kind" value="observation">
          </label>
          <label>Content
            <textarea id="mg-txt" rows="5"></textarea>
          </label>
          <label>Entities (comma-separated)
            <input id="mg-ent">
          </label>
        `;
        rememberArchitectureDraft();
        $('#mg-add').onclick = () => {
          if (!requireTextFields([['#mg-kind', 'a node kind'], ['#mg-txt', 'the node content']])) return;
          const button = $('#mg-add');
          return withBusyEditor(button, 'Saving…', () => runAction(async () => {
            await api({ op: 'memory_suite', action: 'magma_add', kind: $('#mg-kind').value, content: $('#mg-txt').value, entities: $('#mg-ent').value.split(',').map(s => s.trim()).filter(Boolean) });
            status('Added MAGMA node');
            architectureDraftBaseline = null;
            if (button.isConnected && renderSequence === architectureRenderSequence && archSubtab === 'magma') detail.replaceChildren(el('p', 'MAGMA node added. Choose + New to add another node.'));
            await refreshAfterArchitectureMutation();
          }));
        };
        $('#mg-kind').focus();
      } else if (archSubtab === 'gam') {
        if (!confirmArchitectureDraft('create a new page?')) return;
        architectureDraftBaseline = null;
        detail.innerHTML = `
          <div class="mb-row">
            <strong>New GAM Page</strong>
            <button id="gp-add" class="primary" type="button">Memorize Page</button>
          </div>
          <label>Title
            <input id="gp-title">
          </label>
          <label>Body
            <textarea id="gp-body" rows="6"></textarea>
          </label>
        `;
        rememberArchitectureDraft();
        $('#gp-add').onclick = () => {
          if (!requireTextFields([['#gp-title', 'a page title'], ['#gp-body', 'the page body']])) return;
          const button = $('#gp-add');
          return withBusyEditor(button, 'Saving…', () => runAction(async () => {
            await api({ op: 'memory_suite', action: 'gam_memorize', title: $('#gp-title').value, body: $('#gp-body').value });
            status('Memorized GAM page');
            architectureDraftBaseline = null;
            if (button.isConnected && renderSequence === architectureRenderSequence && archSubtab === 'gam') detail.replaceChildren(el('p', 'GAM page saved. Choose + New to add another page.'));
            await refreshAfterArchitectureMutation();
          }));
        };
        $('#gp-title').focus();
      }
    };
    await loadSubtab();
  }

  // ------------------------------------------------ Browser & Chat Storage
  function renderBrowserData() {
    const side = $('#mb-sidebar'), detail = $('#mb-detail');
    const keys = [];
    try {
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (isAgentStorageKey(k)) keys.push(k);
      }
    } catch (error) {
      showLoadError(side, 'Browser storage', error, renderBrowserData);
      detail.replaceChildren(el('p', 'Browser storage is unavailable in this browser context.'));
      return;
    }
    keys.sort();
    if (selectedBrowserKey && !keys.includes(selectedBrowserKey)) selectedBrowserKey = '';
    side.innerHTML = `<div class="mb-row"><strong>Browser Storage (${keys.length})</strong><button type="button" id="b-new">+ New Key</button></div><div class="mb-list" id="b-list"></div>`;
    const list = $('#b-list');
    if (!detail.querySelector('#b-key')) {
      detail.replaceChildren(el(
        'p',
        keys.length
          ? 'Select an agent-related browser key to inspect or edit its value.'
          : 'No AI Chat or Agent localStorage keys on this origin yet. Create one with + New Key.',
        { role: 'status' },
      ));
    }
    function openKey(k = '') {
      if (browserDraftChanged()) {
        if (!confirm('Discard unsaved browser storage changes and open another key?')) {
          status('Change canceled. Your browser storage draft is still open.');
          return;
        }
        browserDraft = null;
      }
      selectedBrowserKey = k;
      detail.innerHTML = `
        <div class="mb-row">
          <input id="b-key" class="mb-fill" aria-label="Browser storage key" placeholder="Agent-related localStorage key" ${k ? 'readonly' : ''}>
          <button type="button" id="b-save" class="primary">Save</button>
          ${k ? '<button type="button" id="b-del">Delete</button>' : ''}
        </div>
        <textarea id="b-val" rows="16" spellcheck="false"></textarea>
      `;
      $('#b-key').value = k;
      if (k) {
        let raw;
        try { raw = localStorage.getItem(k) || ''; }
        catch (error) {
          showLoadError(detail, 'Browser key', error, () => openKey(k));
          return;
        }
        try { $('#b-val').value = JSON.stringify(JSON.parse(raw), null, 2); } catch { $('#b-val').value = raw; }
      }
      browserDraft = { key: $('#b-key').value, value: $('#b-val').value };
      $('#b-save').onclick = () => {
        const keyField = $('#b-key');
        clearFieldError(keyField);
        const key = keyField.value.trim();
        if (!key) {
          markFieldError(keyField, 'Enter a browser storage key first.');
          keyField.focus();
          return;
        }
        if (!isAgentStorageKey(key)) {
          markFieldError(keyField, 'Use an agent-related key beginning with suite-agent, suite-ai, agent-, or codeix-agent.');
          keyField.focus();
          return;
        }
        runAction(() => {
          if (key !== browserDraft?.key && localStorage.getItem(key) !== null && !confirm(`Replace the existing browser key “${key}”?`)) {
            status('Replacement canceled. The existing browser key and your draft are unchanged.');
            return;
          }
          localStorage.setItem(key, $('#b-val').value);
          keyField.value = key;
          browserDraft = { key, value: $('#b-val').value };
          selectedBrowserKey = key;
          status('Saved ' + key);
          render();
        });
      };
      if (k) $('#b-del').onclick = () => {
        if (!confirm('Delete ' + k + '?')) {
          status('Deletion canceled. The browser key and editor are unchanged.');
          return;
        }
        runAction(() => {
          localStorage.removeItem(k);
          browserDraft = null;
          selectedBrowserKey = '';
          detail.replaceChildren(el('p', 'Key deleted. Select another key or create a new one.'));
          status('Deleted ' + k);
          render();
        });
      };
      (k ? $('#b-val') : $('#b-key')).focus();
    }
    $('#b-new').onclick = () => openKey('');
    for (const k of keys) {
      const b = el('button', k); b.type = 'button';
      if (k === selectedBrowserKey) b.setAttribute('aria-current', 'true');
      b.onclick = () => openKey(k);
      list.append(b);
    }
  }

  async function render() {
    if (rendering) {
      renderAgain = true;
      return;
    }
    rendering = true;
    try {
      do {
        renderAgain = false;
        void renderInspectorStats();
        if (activeTab === 'sessions') await renderSessions();
        else if (activeTab === 'memory') await renderMemory();
        else if (activeTab === 'architectures') await renderArchitectures();
        else renderBrowserData();
      } while (renderAgain);
    } catch (e) { status(errorMessage(e), true); }
    finally {
      rendering = false;
      if (renderAgain) render();
    }
  }

  render();
})();
