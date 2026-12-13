/* Read-only live run inspector. Its requests never execute tools, apply edits or stop the loop. */
(function () {
  'use strict';
  const base = new URL('./', document.currentScript.src);
  const css = document.createElement('link');
  css.rel = 'stylesheet';
  css.href = new URL('inspect.css?v=inspect-touch-input-zoom-20261213', base);
  document.head.append(css);

  const modal = document.createElement('dialog');
  modal.id = 'ag-inspect-dialog';
  modal.setAttribute('aria-labelledby', 'ai-title');
  modal.innerHTML = `
    <div class="ai-head">
      <h2 id="ai-title">Inspect run files</h2>
      <button type="button" id="ai-close" aria-label="Close run inspector">×</button>
    </div>
    <p id="ai-session"></p>
    <p class="ai-note">Read-only server workspace changes since this run started, including command and external edits. Browser-only project proposals are reviewed in the editor. Recovery copies may differ from the initial manifest; their provenance is shown below.</p>
    <div class="ai-toolbar">
      <button type="button" id="ai-refresh">Refresh</button>
      <label><input id="ai-auto" type="checkbox" checked> Live · every 5 seconds</label>
      <input id="ai-search" type="search" aria-label="Filter changed file paths" placeholder="Find file…">
      <select id="ai-kind" aria-label="Filter file changes">
        <option value="">All changes</option>
        <option value="added">Added</option>
        <option value="modified">Changed</option>
        <option value="deleted">Removed</option>
      </select>
    </div>
    <p id="ai-counts"></p>
    <p id="ai-filter-status" class="ai-sr-only" role="status" aria-live="polite" aria-atomic="true"></p>
    <div class="ai-layout">
      <nav aria-label="Changed files">
        <div id="ai-files"></div>
        <button type="button" id="ai-more" hidden>Show more files</button>
      </nav>
      <section aria-label="Selected file inspection">
        <h3 id="ai-path">Select a file</h3>
        <p id="ai-info"></p>
        <p id="ai-baseline"></p>
        <div class="ai-toolbar">
          <select id="ai-mode" aria-label="File inspection view">
            <option value="compare">Before / after</option>
            <option value="diff">Unified diff</option>
          </select>
          <button type="button" id="ai-prev" disabled>Previous page</button>
          <button type="button" id="ai-next" disabled>Next page</button>
          <button type="button" id="ai-download" disabled>Download patch</button>
        </div>
        <p
          id="ai-patch-help"
          class="ai-note"
          role="status"
          aria-live="polite"
          aria-atomic="true"
          hidden
        ></p>
        <div id="ai-compare" class="ai-compare">
          <div>
            <h4>Recovery / absence baseline</h4>
            <pre id="ai-before"></pre>
          </div>
          <div>
            <h4>Current file</h4>
            <pre id="ai-after"></pre>
          </div>
        </div>
        <pre id="ai-diff" hidden></pre>
        <p id="ai-page"></p>
        <p id="ai-file-error" role="alert"></p>
      </section>
    </div>
    <p id="ai-status" role="status" aria-live="polite"></p>
  `;
  document.body.append(modal);

  const q = (id) => document.getElementById(id);
  const PAGE = 12000;
  let session = null,
    dialogOrigin = null,
    files = [],
    chosen = null,
    detail = null,
    offset = 0,
    patch = null,
    limit = 200,
    listSerial = 0,
    readSerial = 0,
    listBusy = false,
    patchLoading = false,
    timer = null,
    listController = null,
    readController = null,
    lastList = '';
  let selectedHiddenByFilters = false;

  q('ai-path').setAttribute('aria-live', 'polite');
  q('ai-path').setAttribute('aria-atomic', 'true');
  let filterAnnouncementTimer = 0;
  const fileList = q('ai-files');
  const filePanel = modal.querySelector('[aria-label="Selected file inspection"]');

  function status(message, error = false) {
    const output = q('ai-status');
    output.classList.toggle('ai-error', error);
    output.setAttribute('role', error ? 'alert' : 'status');
    output.setAttribute('aria-live', error ? 'assertive' : 'polite');
    output.textContent = message;
  }
  async function api(data, signal) {
    let response;
    try {
      response = await (window.SuiteAgentHttpFetch || fetch)('/api/agent', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Architex-Request': '1',
        },
        body: JSON.stringify({ ...data, session: session.id }),
        credentials: 'same-origin',
        redirect: 'error',
        signal,
      });
    } catch (error) {
      if (error?.name === 'AbortError') throw error;
      throw Error(
        'Could not reach the coding agent. Check the connection and try again.',
      );
    }

    let value;
    try {
      value = await response.json();
    } catch {
      throw Error('Update and restart the suite server to use live inspection.');
    }
    if (!response.ok) throw Error(value?.error || 'Inspection request failed.');
    return value;
  }
  function controls() {
    const hasDetail = Boolean(detail);
    const diffMode = q('ai-mode').value === 'diff';
    const hasPatch = Boolean(detail?.patchAvailable);
    q('ai-prev').disabled = !hasDetail || offset === 0;
    q('ai-next').disabled =
      !hasDetail ||
      (diffMode
        ? !patch || offset + PAGE >= patch.length
        : detail.done);
    const downloadButton = q('ai-download');
    downloadButton.disabled = !hasPatch || patchLoading;
    downloadButton.textContent = patchLoading ? 'Preparing patch…' : 'Download patch';
    downloadButton.setAttribute('aria-busy', String(patchLoading));
    const diffOption = q('ai-mode').querySelector('[value=diff]');
    diffOption.disabled = !hasPatch;
    const patchHelp = q('ai-patch-help');
    patchHelp.hidden = hasPatch;
    const hasReadableComparison =
      (detail?.baselineKind === 'absent' && detail.after?.missing) ||
      (detail?.before?.available &&
        !detail.before.binary &&
        detail.after?.available &&
        !detail.after.binary);
    const patchMessage = !hasDetail
      ? 'Select a file to check whether a text patch is available.'
      : hasReadableComparison
        ? 'There are no text differences from the current baseline, so there is no patch to download.'
        : 'A text patch is unavailable because the baseline or current file is binary, or no recovery copy was retained.';
    if (patchHelp.textContent !== patchMessage)
      patchHelp.textContent = patchMessage;
    for (const control of [downloadButton, diffOption]) {
      if (control.disabled && !(control === downloadButton && patchLoading)) {
        control.setAttribute('aria-describedby', patchHelp.id);
      } else {
        control.removeAttribute('aria-describedby');
      }
    }
  }
  function focusPageControl(id) {
    const control = q(id);
    const opposite = q(id === 'ai-prev' ? 'ai-next' : 'ai-prev');
    const target = control.disabled
      ? opposite.disabled
        ? q('ai-search')
        : opposite
      : control;
    target.focus({ preventScroll: true });
  }
  function restorePageFocus(id, request) {
    const restore = () => {
      if (modal.open) focusPageControl(id);
    };
    Promise.resolve(request).then(restore, restore);
  }
  function filteredFiles() {
    const search = q('ai-search').value
      .normalize('NFKC')
      .toLocaleLowerCase()
      .trim();
    const kind = q('ai-kind').value;
    return files.filter(
      (file) =>
        (!kind || file.status === kind) &&
        file.path.normalize('NFKC').toLocaleLowerCase().includes(search),
    );
  }
  function list(filtered = filteredFiles()) {
    const counts = {
      added: files.filter((file) => file.status === 'added').length,
      changed: files.filter((file) => file.status === 'modified').length,
      removed: files.filter((file) => file.status === 'deleted').length,
    };
    q('ai-counts').textContent =
      `${counts.added} added · ${counts.changed} changed · ${counts.removed} removed · showing ${Math.min(limit, filtered.length)} of ${filtered.length} matching`;

    const target = q('ai-files');
    const hasFilters = Boolean(q('ai-search').value.trim() || q('ai-kind').value);
    const focusedButton = target.contains(document.activeElement)
      ? document.activeElement.closest('.ai-file')
      : null;
    const focusedPath = focusedButton?.dataset.path;
    target.replaceChildren();
    for (const file of filtered.slice(0, limit)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.dataset.path = file.path;
      button.className = 'ai-file ai-' + file.status;
      if (chosen?.path === file.path) button.setAttribute('aria-current', 'true');

      const badge = document.createElement('span');
      badge.textContent = {
        added: 'Added',
        modified: 'Changed',
        deleted: 'Removed',
      }[file.status];
      const label = document.createElement('span');
      label.textContent = file.path;
      button.append(badge, label);
      button.onclick = () => select(file);
      target.append(button);
    }
    if (!filtered.length) {
      const empty = document.createElement('p');
      empty.textContent = hasFilters
        ? 'No changed files match these filters.'
        : 'No workspace differences from this run’s initial manifest.';
      target.append(empty);
      if (hasFilters) {
        const clearFilters = document.createElement('button');
        clearFilters.type = 'button';
        clearFilters.textContent = 'Clear file filters';
        clearFilters.onclick = () => {
          q('ai-search').value = '';
          q('ai-kind').value = '';
          limit = 200;
          list();
          clearTimeout(filterAnnouncementTimer);
          filterAnnouncementTimer = 0;
          announceFilterResults();
          q('ai-search').focus();
        };
        target.append(clearFilters);
      }
    }
    q('ai-more').hidden = filtered.length <= limit;

    if (focusedPath) {
      const restored = [...target.querySelectorAll('.ai-file')].find(
        (button) => button.dataset.path === focusedPath,
      );
      (restored || q('ai-search')).focus({ preventScroll: true });
    }
  }
  function selectionFilterMessage(filtered = filteredFiles()) {
    const selectionHidden = Boolean(
      chosen && !filtered.some((file) => file.path === chosen.path),
    );
    if (selectionHidden === selectedHiddenByFilters) return '';
    selectedHiddenByFilters = selectionHidden;
    return selectionHidden
      ? 'The selected file remains open but is hidden by the current filters.'
      : 'The selected file is visible in the list again.';
  }
  function announceFilterResults() {
    const output = q('ai-filter-status');
    output.textContent = '';
    requestAnimationFrame(() => {
      if (modal.open) output.textContent = q('ai-counts').textContent;
    });
  }
  function clearFile(message = 'Select a file.') {
    readSerial++;
    readController?.abort();
    chosen = null;
    selectedHiddenByFilters = false;
    detail = null;
    patch = null;
    offset = 0;
    q('ai-path').textContent = message;
    q('ai-info').textContent = '';
    q('ai-baseline').textContent = '';
    q('ai-before').textContent = '';
    q('ai-after').textContent = '';
    q('ai-diff').textContent = '';
    q('ai-file-error').textContent = '';
    q('ai-page').textContent = '';
    filePanel.setAttribute('aria-busy', 'false');
    controls();
  }
  function show(value) {
    detail = value;
    const before = value.before;
    const after = value.after;
    q('ai-path').textContent = value.path;
    q('ai-info').textContent =
      value.status + ' · ' + after.bytes + ' current bytes · SHA-256 ' + value.hash;
    q('ai-baseline').textContent = value.baselineNote;

    let beforeText;
    if (before.binary) {
      beforeText = 'Binary recovery copy.';
    } else if (!before.available) {
      beforeText = 'Original content unavailable; no recovery copy was retained.';
    } else if (before.text) {
      beforeText = before.text;
    } else if (value.baselineKind === 'absent') {
      beforeText = 'File absent before this change.';
    } else {
      beforeText = 'Empty baseline.';
    }
    q('ai-before').textContent = beforeText;

    let afterText;
    if (after.missing) {
      afterText = 'File removed.';
    } else if (after.binary) {
      afterText = 'Binary file; text preview unavailable.';
    } else {
      afterText = after.text || 'Empty file.';
    }
    q('ai-after').textContent = afterText;
    q('ai-page').textContent =
      'Character offset ' +
      offset +
      ' · baseline ' +
      before.totalCharacters +
      ' characters · current ' +
      after.totalCharacters +
      ' characters';

    if (!value.patchAvailable && q('ai-mode').value === 'diff')
      q('ai-mode').value = 'compare';
    q('ai-compare').hidden = q('ai-mode').value !== 'compare';
    q('ai-diff').hidden = q('ai-mode').value !== 'diff';
    controls();
  }
  async function select(file, page = 0, preserve = false) {
    const ticket = ++readSerial;
    readController?.abort();
    const controller = new AbortController();
    readController = controller;

    const old = preserve ? detail : null;
    const oldOffset = offset;
    chosen = file;
    selectedHiddenByFilters = false;
    offset = page;
    if (!preserve) {
      detail = null;
      patch = null;
      q('ai-info').textContent = '';
      q('ai-baseline').textContent = '';
      q('ai-diff').textContent = '';
      q('ai-page').textContent = '';
    }
    q('ai-file-error').textContent = '';
    q('ai-path').textContent = file.path;
    q('ai-before').textContent = q('ai-after').textContent = 'Loading…';
    filePanel.setAttribute('aria-busy', 'true');
    controls();
    list();

    try {
      const value = await api(
        {
          op: 'inspect_preview',
          path: file.path,
          expectedHash: file.hash,
          ...(old ? { expectedBeforeHash: old.beforeHash } : {}),
          offset: page,
          limit: PAGE,
        },
        controller.signal,
      );
      if (ticket !== readSerial || !modal.open) return false;

      show(value);
      if (q('ai-mode').value === 'diff') await diff();
      return ticket === readSerial && modal.open;
    } catch (error) {
      if (ticket !== readSerial || error?.name === 'AbortError') return false;
      const message = error?.message || String(error);
      if (old) {
        offset = oldOffset;
        show(old);
        q('ai-file-error').textContent =
          message + ' Existing preview retained. Retry the page or Refresh.';
        return false;
      }

      detail = null;
      patch = null;
      q('ai-before').textContent = q('ai-after').textContent = '';
      q('ai-diff').textContent = '';
      q('ai-file-error').textContent =
        message + ' Refresh to inspect the latest revision.';
      controls();
      return false;
    } finally {
      if (ticket === readSerial) filePanel.setAttribute('aria-busy', 'false');
    }
  }
  let lastRefreshError = '';
  async function refresh(announce = true) {
    if (!session || listBusy || !modal.open) return;
    listBusy = true;
    const ticket = ++listSerial;
    const controller = new AbortController();
    listController = controller;
    const refreshHadFocus = document.activeElement === q('ai-refresh');
    q('ai-refresh').disabled = true;
    fileList.setAttribute('aria-busy', 'true');
    if (announce) status('Loading changed files…');

    let selectionChanged = false;
    try {
      const result = await api({ op: 'changes' }, controller.signal);
      if (ticket !== listSerial || !modal.open) return;

      files = result.changes;
      const recovered = Boolean(lastRefreshError);
      lastRefreshError = '';
      const signature = JSON.stringify(files);
      const listChanged = signature !== lastList;
      if (listChanged) lastList = signature;

      const updated = chosen && files.find((file) => file.path === chosen.path);
      if (chosen && !updated) {
        clearFile('This file no longer differs from the run baseline.');
        selectionChanged = true;
        status('The selected file no longer differs from the run baseline.');
      } else if (
        updated &&
        (!detail ||
          updated.hash !== chosen.hash ||
          updated.recoverable !== chosen.recoverable ||
          updated.status !== chosen.status)
      ) {
        const loaded = await select(updated);
        if (ticket !== listSerial || !modal.open) return;
        if (loaded) {
          selectionChanged = true;
          status('Selected file changed; showing its latest revision from the first page.');
        } else if (chosen?.path === updated.path && !detail) {
          selectionChanged = true;
          status(
            'Selected file changed, but its latest preview could not be loaded. See the file error for details.',
          );
        }
      }

      const filtered = filteredFiles();
      if (listChanged) list(filtered);
      const filterMessage = selectionFilterMessage(filtered);
      if (filterMessage) {
        const previousMessage = q('ai-status').textContent;
        status(
          selectionChanged && previousMessage
            ? previousMessage + ' ' + filterMessage
            : filterMessage,
        );
        selectionChanged = true;
      }
      if (announce && !selectionChanged) {
        status(
          'Refreshed ' +
            new Date().toLocaleTimeString() +
            '. The run continues independently.',
        );
      } else if (!announce && recovered && !selectionChanged) {
        status(
          'Refresh recovered at ' +
            new Date().toLocaleTimeString() +
            '. The run continues independently.',
        );
      }
    } catch (error) {
      if (ticket === listSerial && error?.name !== 'AbortError') {
        const message =
          (error?.message || String(error)) +
          ' Existing preview retained. Retry Refresh.';
        if (announce || message !== lastRefreshError) status(message, true);
        lastRefreshError = message;
      }
    } finally {
      if (ticket === listSerial) {
        listBusy = false;
        q('ai-refresh').disabled = false;
        fileList.setAttribute('aria-busy', 'false');
        if (
          refreshHadFocus &&
          document.activeElement === document.body &&
          modal.open
        ) {
          q('ai-refresh').focus({ preventScroll: true });
        }
      }
    }
  }
  async function getPatch() {
    if (!detail?.patchAvailable)
      throw Error('A textual recovery baseline is unavailable.');
    const ticket = readSerial;
    const value = await api(
      {
        op: 'inspect_patch',
        path: chosen.path,
        expectedHash: detail.hash,
        expectedBeforeHash: detail.beforeHash,
      },
      readController?.signal,
    );
    if (ticket !== readSerial || !modal.open) return null;
    patch = value.patch;
    return patch;
  }
  async function diff() {
    if (!detail) return;
    const ticket = readSerial;
    try {
      if (patch === null) await getPatch();
      if (ticket !== readSerial || patch === null || !modal.open) return;

      q('ai-compare').hidden = true;
      q('ai-diff').hidden = false;
      q('ai-diff').textContent =
        patch.slice(offset, offset + PAGE) ||
        'No text differences from the stated recovery baseline.';
      q('ai-page').textContent =
        'Diff character offset ' + offset + ' / ' + patch.length;
      controls();
    } catch (error) {
      if (ticket !== readSerial || error?.name === 'AbortError') return;
      q('ai-file-error').textContent = error?.message || String(error);
    }
  }
  q('ai-mode').onchange = () => {
    offset = 0;
    if (q('ai-mode').value === 'diff') diff();
    else if (chosen) select(chosen);
  };
  q('ai-prev').onclick = () => {
    offset = Math.max(0, offset - PAGE);
    const request =
      q('ai-mode').value === 'diff'
        ? diff()
        : select(chosen, offset, true);
    restorePageFocus('ai-prev', request);
  };
  q('ai-next').onclick = () => {
    offset = q('ai-mode').value === 'diff' ? offset + PAGE : detail.nextOffset;
    const request =
      q('ai-mode').value === 'diff'
        ? diff()
        : select(chosen, offset, true);
    restorePageFocus('ai-next', request);
  };
  q('ai-download').onclick = async () => {
    if (patchLoading || !detail?.patchAvailable) return;
    const ticket = readSerial;
    const path = chosen?.path;
    patchLoading = true;
    controls();
    try {
      const text = patch === null ? await getPatch() : patch;
      if (ticket !== readSerial || text === null) return;

      const url = URL.createObjectURL(
        new Blob([text], { type: 'text/x-diff' }),
      );
      const link = document.createElement('a');
      link.href = url;
      link.download = path.split('/').at(-1) + '.patch';
      try {
        const destination =
          window.SuiteDiskUI?.getDestination?.() || 'computer';
        const prepared = window.SuiteDiskUI
          ? await SuiteDiskUI.download(link)
          : (link.click(), true);
        if (prepared === false)
          throw Error('Could not prepare this patch. Check the Virtual disk status and retry.');
        status(
          destination === 'disk'
            ? 'Patch prepared for saving to Virtual disk: ' + path + '.'
            : 'Patch download started for ' + path + '.',
        );
      } finally {
        setTimeout(() => URL.revokeObjectURL(url), 30000);
      }
    } catch (error) {
      if (ticket !== readSerial || error?.name === 'AbortError') return;
      q('ai-file-error').textContent = error?.message || String(error);
    } finally {
      patchLoading = false;
      controls();
    }
  };
  q('ai-refresh').onclick = refresh;
  q('ai-search').addEventListener('input', () => {
    clearTimeout(filterAnnouncementTimer);
    limit = 200;
    const filtered = filteredFiles();
    list(filtered);
    const message = selectionFilterMessage(filtered);
    if (message) status(message);
    filterAnnouncementTimer = setTimeout(() => {
      filterAnnouncementTimer = 0;
      announceFilterResults();
    }, 550);
  });
  q('ai-kind').addEventListener('change', () => {
    clearTimeout(filterAnnouncementTimer);
    filterAnnouncementTimer = 0;
    limit = 200;
    const filtered = filteredFiles();
    list(filtered);
    const message = selectionFilterMessage(filtered);
    if (message) status(message);
    announceFilterResults();
  });
  q('ai-more').onclick = () => {
    limit += 200;
    list();
    if (q('ai-more').hidden) {
      const last = fileList.querySelector('.ai-file:last-child');
      (last || q('ai-search')).focus({ preventScroll: true });
    }
  };

  let openSequence = 0;
  function stopAutoRefresh() {
    clearInterval(timer);
    timer = null;
  }
  function close() {
    openSequence++;
    listSerial++;
    readSerial++;
    clearTimeout(filterAnnouncementTimer);
    filterAnnouncementTimer = 0;
    listBusy = false;
    listController?.abort();
    readController?.abort();
    fileList.setAttribute('aria-busy', 'false');
    filePanel.setAttribute('aria-busy', 'false');
    stopAutoRefresh();
    modal.close();
  }
  modal.addEventListener('close', () => {
    const origin = dialogOrigin;
    dialogOrigin = null;
    const originIsAvailable =
      origin?.isConnected &&
      !origin.matches(':disabled') &&
      origin.getClientRects().length > 0 &&
      !origin.closest('[inert]');
    const target = originIsAvailable
      ? origin
      : document.querySelector('#ag-inspect');
    const topDialog = [...document.querySelectorAll('dialog[open]')].at(-1);
    if (
      target?.isConnected &&
      !target.matches(':disabled') &&
      target.getClientRects().length > 0 &&
      (!topDialog || topDialog.contains(target))
    ) {
      target.focus({ preventScroll: true });
    }
  });
  q('ai-close').onclick = close;
  modal.addEventListener('cancel', (event) => {
    event.preventDefault();
    close();
  });
  modal.addEventListener('keydown', (event) => event.stopPropagation());

  async function open(value) {
    if (!value?.id)
      throw Error('Start or load an agent run before inspecting its files.');
    const ticket = ++openSequence;
    listSerial++;
    readSerial++;
    listController?.abort();
    readController?.abort();
    stopAutoRefresh();
    listBusy = false;
    lastRefreshError = '';
    session = { id: value.id, workspace: value.workspace };
    files = [];
    lastList = '';
    limit = 200;
    clearFile();
    q('ai-session').textContent =
      'Run ' + session.id + ' · ' + (session.workspace || 'Server workspace');
    q('ai-refresh').disabled = false;
    list();
    if (!modal.open) {
      dialogOrigin = document.activeElement;
      modal.showModal();
    }
    q('ai-search').focus({ preventScroll: true });
    await refresh();
    if (ticket !== openSequence || !modal.open || session?.id !== value.id)
      return;
    timer = setInterval(() => {
      if (
        ticket === openSequence &&
        q('ai-auto').checked &&
        !document.hidden
      ) {
        refresh(false);
      }
    }, 5000);
  }
  window.SuiteAgentInspector = { open };
})();
