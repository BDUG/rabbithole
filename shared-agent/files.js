(function () {
  'use strict';

  const query = (selector) => document.querySelector(selector);
  const session = new URLSearchParams(location.search).get('session');
  const pageSize = 12000;
  let files = [];
  let cursor = 0;
  let listDone = true;
  let selected = null;
  let offset = 0;
  let page = null;
  let busy = false;
  let focusLastFileAfterLoad = false;
  let filterAnnouncementTimer = 0;

  function setStatus(message, error = false) {
    const status = query('#status');
    status.classList.toggle('error', error);
    status.setAttribute('role', error ? 'alert' : 'status');
    status.setAttribute('aria-live', error ? 'assertive' : 'polite');
    status.textContent = message;
  }

  function clearViewer(label) {
    page = null;
    query('#content').textContent = '';
    query('#info').textContent = '';
    query('#previous').disabled = true;
    query('#next').disabled = true;
    if (label) query('#path').textContent = label;
  }

  function searchText(value) {
    return String(value ?? '').normalize('NFKC').toLocaleLowerCase();
  }

  function filteredFiles(filter = searchText(query('#filter').value.trim())) {
    return files.filter(file => searchText(file.path).includes(filter));
  }

  function itemLabel() {
    return query('#source').value === 'artifacts' ? 'working scripts' : 'files';
  }

  function syncSourceLabels() {
    const scripts = query('#source').value === 'artifacts';
    const label = scripts ? 'working scripts' : 'workspace files';
    query('#list').closest('nav').setAttribute('aria-label', label);
    query('#list').setAttribute(
      'aria-label',
      scripts ? 'Available working scripts' : 'Available workspace files',
    );
    query('#file-list-help').textContent =
      'Use ↑/↓ to move through ' + label + ', Home/End to jump, and Enter or Space to open.';
    query('#more').textContent = scripts ? 'Load more scripts' : 'Load more files';
    query('#filter').placeholder = scripts ? 'Script path' : 'File path';
    query('#filter').setAttribute(
      'aria-label',
      scripts ? 'Filter working scripts' : 'Filter workspace files',
    );
  }

  async function api(op, args = {}) {
    if (!session) throw Error('Open this window from a loaded coding agent session.');

    let response;
    try {
      response = await fetch('/api/agent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Architex-Request': '1' },
        credentials: 'same-origin',
        redirect: 'error',
        body: JSON.stringify({ op, session, ...args })
      });
    } catch {
      throw Error('Could not reach the coding agent. Check the connection and try again.');
    }

    let data;
    try {
      data = await response.json();
    } catch {
      throw Error('The coding agent returned an invalid response. Refresh and try again.');
    }
    if (!response.ok) throw Error(data.error || 'Runtime request failed');
    return data;
  }

  function render({ focusPath: requestedFocusPath } = {}) {
    const filter = searchText(query('#filter').value.trim());
    const visibleFiles = filteredFiles(filter);
    query('#filter-count').textContent =
      `${visibleFiles.length} of ${files.length} loaded ${itemLabel()} match.` +
      (listDone ? '' : ` Search covers loaded ${itemLabel()}; load more to include later results.`);
    const list = query('#list');
    const navigation = list.closest('nav');
    const navigationScrollTop = navigation?.scrollTop ?? 0;
    const focusedPath = document.activeElement?.closest('#list button')?.dataset.path;
    const listHadFocus = Boolean(focusedPath || document.activeElement?.closest('#list'));
    list.replaceChildren();

    if (!visibleFiles.length) {
      const empty = document.createElement('p');
      const label = itemLabel();
      const canLoadMore = query('#source').value === 'files' && !listDone;
      if (filter) {
        empty.textContent = !canLoadMore
          ? `No ${label} match this filter.`
          : `No loaded ${label} match this filter. Load more ${label} to search additional results.`;
      } else {
        empty.textContent = !canLoadMore
          ? `No ${label} available.`
          : `No ${label} loaded yet. Load more ${label} to continue.`;
      }
      list.append(empty);
      if (filter) {
        const clearFilter = document.createElement('button');
        clearFilter.type = 'button';
        clearFilter.textContent = 'Clear search and show loaded ' + label;
        clearFilter.onclick = () => {
          query('#filter').value = '';
          render();
          query('#filter').focus();
          setStatus(`Showing ${files.length} loaded ${label}.` + (listDone ? '' : ` Load more ${label} to include later results.`));
        };
        list.append(clearFilter);
      }
      if (listHadFocus) query('#filter').focus();
      if (navigation) navigation.scrollTop = navigationScrollTop;
      return;
    }

    const focusTargetPath = requestedFocusPath || focusedPath;
    const tabbablePath = visibleFiles.some(file => file.path === focusTargetPath)
      ? focusTargetPath
      : visibleFiles.some(file => file.path === selected)
        ? selected
        : visibleFiles[0].path;
    for (const file of visibleFiles) {
      const button = document.createElement('button');
      button.dataset.path = file.path;
      button.tabIndex = file.path === tabbablePath ? 0 : -1;
      button.textContent = file.path + (file.bytes !== undefined ? ' · ' + file.bytes + ' bytes' : '');
      button.setAttribute('aria-current', String(file.path === selected));
      button.onclick = () => run(async () => {
        selected = file.path;
        offset = 0;
        clearViewer(file.path);
        render({ focusPath: file.path });
        await read();
      }, 'Reading ' + file.path + '…');
      list.append(button);
    }

    if (listHadFocus) {
      const restored = [...list.querySelectorAll('button')].find(button => button.dataset.path === focusTargetPath);
      (restored || query('#filter')).focus();
    }
    if (navigation) navigation.scrollTop = navigationScrollTop;
  }

  query('#list').addEventListener('keydown', event => {
    const current = event.target.closest('button[data-path]');
    if (!current) return;
    const buttons = [...query('#list').querySelectorAll('button[data-path]')];
    const index = buttons.indexOf(current);
    if (index < 0) return;
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
    const next = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : event.key === 'ArrowDown'
          ? Math.min(index + 1, buttons.length - 1)
          : event.key === 'ArrowUp'
            ? Math.max(index - 1, 0)
            : index;
    event.preventDefault();
    if (next === index) return;
    current.tabIndex = -1;
    buttons[next].tabIndex = 0;
    buttons[next].focus();
  });

  async function read({ announce = true, preserveScroll = false } = {}) {
    if (!selected) return;
    const source = query('#source').value;
    const value = await api(source === 'files' ? 'file' : 'script_read', {
      path: selected,
      offset,
      limit: pageSize
    });

    if (offset && page && page.hash !== value.hash) {
      offset = 0;
      page = null;
      clearViewer(selected);
      const error = Error('File changed between pages. Refresh to read from the beginning.');
      error.code = 'file_changed_between_pages';
      throw error;
    }

    const content = query('#content');
    const unchangedPage = page?.hash === value.hash && page?.offset === value.offset;
    const previousScrollTop = content.scrollTop;
    page = value;
    query('#path').textContent = selected;
    if (!unchangedPage) content.textContent = value.text;
    if (preserveScroll) {
      const maxScroll = Math.max(0, content.scrollHeight - content.clientHeight);
      content.scrollTop = Math.min(previousScrollTop, maxScroll);
    }
    const characterRange = value.totalCharacters
      ? `${value.offset + 1}–${value.nextOffset} of ${value.totalCharacters}`
      : '0 of 0';
    query('#info').textContent = `Characters ${characterRange} · SHA-256 ${value.hash}`;
    query('#previous').disabled = offset === 0;
    query('#next').disabled = value.done;
    if (announce) {
      setStatus(`Loaded ${selected} · characters ${characterRange}`);
    }
  }

  function autoRefreshAvailable() {
    if (query('#source').value === 'artifacts') return true;
    return listDone && files.length <= 100;
  }

  async function refresh(more = false, { reloadSelected = true, announce = true } = {}) {
    const source = query('#source').value;
    syncSourceLabels();
    const value = await api(source, { cursor: more ? cursor : 0, limit: 100 });
    const incoming = value.files || value.scripts.map(path => ({ path }));
    files = more ? files.concat(incoming) : incoming;
    cursor = value.nextCursor || 0;
    listDone = value.done === undefined ? true : Boolean(value.done);
    query('#more').hidden = source !== 'files' || listDone;

    const selectionRemoved = !more && listDone && selected && !files.some(file => file.path === selected);
    if (selectionRemoved) {
      selected = null;
      offset = 0;
      clearViewer('Select a file or script');
      setStatus('The selected item is no longer available. Choose another item.');
    }

    render();
    if (more && listDone) {
      // The list is inert while run() is loading. Move focus after it clears.
      focusLastFileAfterLoad = true;
    }

    if (!more && reloadSelected && selected && !selectionRemoved) {
      if (announce) offset = 0;
      const previousHash = page?.hash;
      if (announce) page = null;
      try {
        await read({ announce, preserveScroll: !announce });
      } catch (error) {
        if (announce || error.code !== 'file_changed_between_pages') throw error;
        await read({ announce: false, preserveScroll: true });
      }
      if (!announce && previousHash && page?.hash !== previousHash) {
        setStatus(`Selected item updated · ${selected}`);
      }
    }

    if (announce) {
      const filter = searchText(query('#filter').value.trim());
      const matchingCount = filteredFiles(filter).length;
      const update = [
        `Session ${session}`,
        `Showing ${matchingCount} of ${files.length} loaded ${itemLabel()}`,
        `Updated ${new Date().toLocaleTimeString()}`,
      ].join(' · ');
      const autoRefreshNote = query('#auto').checked && !autoRefreshAvailable()
        ? ' · Automatic refresh pauses while this list spans multiple pages'
        : '';
      setStatus((selectionRemoved ? 'The selected item is no longer available. ' : '') + update + autoRefreshNote);
    } else if (query('#status').classList.contains('error')) {
      setStatus(`Automatic refresh recovered · Updated ${new Date().toLocaleTimeString()}`);
    }
  }

  async function run(action, message = 'Working…') {
    if (busy) return;
    busy = true;
    const list = query('#list');
    const focusedPath = document.activeElement?.closest('#list button')?.dataset.path;
    const focusedControl = document.activeElement?.matches(
      '#source, #refresh, #more, #previous, #next',
    )
      ? document.activeElement.id
      : null;
    list.inert = true;
    list.setAttribute('aria-busy', 'true');
    query('#source').disabled = true;
    query('#refresh').disabled = true;
    query('#more').disabled = true;
    query('#previous').disabled = true;
    query('#next').disabled = true;
    if (message) setStatus(message);

    try {
      await action();
    } catch (error) {
      const message = error?.message || String(error);
      const announcement = query('#info').textContent
        ? `${message} The displayed page is from the last successful read.`
        : message;
      const status = query('#status');
      if (status.textContent !== announcement || !status.classList.contains('error')) {
        setStatus(announcement, true);
      }
    } finally {
      busy = false;
      list.inert = false;
      list.setAttribute('aria-busy', 'false');
      query('#source').disabled = false;
      query('#refresh').disabled = false;
      query('#more').disabled = false;
      query('#previous').disabled = offset === 0;
      query('#next').disabled = !page || page.done;
      if (focusLastFileAfterLoad) {
        focusLastFileAfterLoad = false;
        const buttons = [...list.querySelectorAll('button[data-path]')];
        const lastFile = buttons[buttons.length - 1];
        if (lastFile) {
          buttons.forEach(button => { button.tabIndex = Number(button === lastFile); });
          lastFile.focus({ preventScroll: true });
        } else {
          query('#filter').focus({ preventScroll: true });
        }
      }
      if (focusedPath && document.activeElement === document.body) {
        const row = [...list.querySelectorAll('button')]
          .find(button => button.dataset.path === focusedPath);
        (row || query('#filter')).focus({ preventScroll: true });
      }
      if (focusedControl && document.activeElement === document.body) {
        const control = query(`#${focusedControl}`);
        const fallback = focusedControl === 'previous'
          ? query('#next')
          : focusedControl === 'next'
            ? query('#previous')
            : query('#filter');
        const target = !control.disabled && !control.hidden ? control : fallback;
        if (!target.disabled && !target.hidden) target.focus({ preventScroll: true });
      }
    }
  }

  query('#refresh').onclick = () => run(() => refresh(), `Refreshing ${itemLabel()} list…`);
  query('#more').onclick = () => run(() => refresh(true), `Loading more ${itemLabel()}…`);
  query('#filter').oninput = () => {
    clearTimeout(filterAnnouncementTimer);
    render();
    filterAnnouncementTimer = setTimeout(() => {
      filterAnnouncementTimer = 0;
      const filter = searchText(query('#filter').value.trim());
      const matches = filteredFiles(filter);
      const selection = selected
        ? matches.some(file => file.path === selected)
          ? ` ${selected} remains open.`
          : ` ${selected} remains open but is hidden by the filter.`
        : '';
      setStatus(query('#filter-count').textContent + selection);
    }, 550);
  };
  window.addEventListener('pagehide', () => clearTimeout(filterAnnouncementTimer), { once: true });
  query('#source').onchange = () => run(async () => {
    syncSourceLabels();
    selected = null;
    files = [];
    cursor = 0;
    listDone = true;
    offset = 0;
    query('#more').hidden = true;
    clearViewer('Select a file or script');
    render();
    await refresh();
  }, `Loading ${itemLabel()}…`);
  query('#auto').onchange = () => {
    if (!query('#auto').checked) {
      setStatus('Automatic refresh off.');
      return;
    }
    setStatus(autoRefreshAvailable()
      ? `Automatic refresh enabled for the ${itemLabel()} list and open page.`
      : 'Automatic refresh pauses while this list spans multiple pages.');
  };
  query('#previous').onclick = () => run(async () => {
    const previousPage = page, previousOffset = offset;
    offset = Math.max(0, offset - pageSize);
    try { await read(); }
    catch (error) {
      if (page === previousPage) offset = previousOffset;
      throw error;
    }
  }).then(() => {
    if (query('#previous').disabled) {
      (query('#next').disabled ? query('#filter') : query('#next')).focus({
        preventScroll: true,
      });
    }
  });
  query('#next').onclick = () => run(async () => {
    const previousPage = page, previousOffset = offset;
    offset = page.nextOffset;
    try { await read(); }
    catch (error) {
      if (page === previousPage) offset = previousOffset;
      throw error;
    }
  }).then(() => {
    if (query('#next').disabled) query('#previous').focus({ preventScroll: true });
  });

  setInterval(() => {
    if (query('#auto').checked && !document.hidden && autoRefreshAvailable()) {
      run(() => refresh(false, { announce: false }), '');
    }
  }, 5000);
  run(() => refresh());
})();
