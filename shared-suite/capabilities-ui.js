(function () {
  'use strict';

  const workspace = window.SuiteWorkspace;
  const adapter = window.SuiteWorkspaceAdapter;
  const capabilities = window.SuiteCapabilities;
  if (!workspace || !adapter || !capabilities) return;

  const translate = (source, fallback = source) =>
    window.TLALI18N?.t(source, fallback) ?? fallback;
  const modal = document.querySelector('#suite-workspace');
  const make = (tag, text) => {
    const node = document.createElement(tag);
    if (text !== undefined) node.textContent = text;
    return node;
  };

  const tab = make('button', translate('Tool actions'));
  tab.type = 'button';
  tab.id = 'sw-tab-tools';
  tab.dataset.panel = 'tools';
  tab.setAttribute('aria-controls', 'sw-tools');
  tab.setAttribute('role', 'tab');
  tab.setAttribute('aria-selected', 'false');
  tab.tabIndex = -1;
  tab.onclick = () => workspace.open('tools');
  modal.querySelector('.sw-tabs').append(tab);

  const panel = make('section');
  panel.id = 'sw-tools';
  panel.className = 'sw-panel';
  panel.hidden = true;
  panel.setAttribute('role', 'tabpanel');
  panel.setAttribute('aria-labelledby', tab.id);
  panel.tabIndex = 0;
  panel.innerHTML = `
    <h3>Editing actions for this tool</h3>
    <p>Prepare changes using the native document validator. Inspect the preview and Apply reviewed changes to save a recovery point and update the editor. These actions never execute code, web calls, workflows or AI requests.</p>
    <div id="sc-actions" class="sw-list"></div>
    <h3>Portable inventory</h3>
    <p>Export structured objects, source references or task data for this app. CSV protects formula-like strings as text; JSON preserves exact values.</p>
    <div class="sw-row">
      <select id="sc-format" aria-label="Inventory format">
        <option value="json">JSON</option>
        <option value="md">Markdown</option>
        <option value="csv">CSV</option>
        <option value="sheetix">sheetiX workbook</option>
      </select>
      <button id="sc-export" type="button">Export inventory</button>
      <button id="sc-view" type="button">Refresh inventory</button>
      <button id="sc-ai" type="button">Draft a tool review in AI chat</button>
    </div>
    <pre id="sc-inventory"></pre>
    <p id="sc-status" role="status"></p>
  `;
  modal.querySelector('#sw-review').before(panel);

  const query = selector => panel.querySelector(selector);
  const status = (message, isError = false) => {
    const output = query('#sc-status');
    output.classList.toggle('sw-error', isError);
    output.setAttribute('role', isError ? 'alert' : 'status');
    output.setAttribute('aria-live', isError ? 'assertive' : 'polite');
    output.textContent = message;
  };
  const searchText = value => String(value ?? '').normalize('NFKC').toLowerCase();

  async function run(action) {
    try {
      await action();
    } catch (error) {
      status(error?.message || String(error), true);
    }
  }

  const actionSearch = make('input');
  actionSearch.type = 'search';
  actionSearch.id = 'sc-action-query';
  actionSearch.placeholder = 'Find an editing action…';
  actionSearch.setAttribute('aria-label', 'Find editing actions');
  actionSearch.setAttribute('aria-describedby', 'sc-action-count');

  const actionReset = make('button', 'Clear action search');
  actionReset.type = 'button';
  actionReset.id = 'sc-action-reset';

  const actionCount = make('p');
  actionCount.id = 'sc-action-count';
  actionCount.setAttribute('role', 'status');

  const actionSearchRow = make('div');
  actionSearchRow.className = 'sw-row';
  actionSearchRow.append(actionSearch, actionReset);
  query('#sc-actions').before(actionSearchRow, actionCount);

  function filterActions() {
    const terms = searchText(actionSearch.value).trim().split(/\s+/).filter(Boolean);
    const rows = [...query('#sc-actions').children];
    let shown = 0;

    for (const row of rows) {
      row.hidden = !terms.every(term => row.dataset.search.includes(term));
      if (!row.hidden) shown += 1;
    }

    if (!rows.length) {
      actionCount.textContent = 'No editing actions are available for this tool.';
    } else if (!shown && terms.length) {
      actionCount.textContent =
        `No editing actions match “${actionSearch.value.trim()}”. Clear the search to show all ${rows.length} actions.`;
    } else {
      actionCount.textContent = `${shown} of ${rows.length} editing actions`;
    }
    actionReset.disabled = !actionSearch.value;
  }

  function renderAction(operation) {
    const row = make('div');
    row.className = 'sw-item sc-action';
    row.dataset.search = searchText(`${operation.title} ${operation.description}`);
    row.append(make('strong', operation.title), make('p', operation.description));

    let input;
    if (operation.input) {
      const label = make('label', operation.input.label);
      input = make('input');
      input.type = operation.input.type;
      input.value = operation.input.value;
      input.setAttribute('aria-label', operation.input.label);
      label.append(input);
      row.append(label);
    }

    const preview = make('button', `Preview ${operation.title}`);
    preview.type = 'button';
    preview.dataset.action = operation.id;
    preview.onclick = () => run(async () => {
      if (adapter.isBusy()) throw Error('Finish the active operation first.');
      await workspace.review(
        capabilities.apply(adapter.name, operation.id, adapter.snapshot(), input?.value),
        operation.title,
      );
      status(`See the review status below for ${operation.title}.`);
    });
    row.append(preview);
    return row;
  }

  for (const operation of capabilities.actions(adapter.name)) {
    query('#sc-actions').append(renderAction(operation));
  }
  actionSearch.addEventListener('input', filterActions);
  actionReset.onclick = () => {
    actionSearch.value = '';
    filterActions();
    actionSearch.focus();
  };
  filterActions();

  function inventoryRows() {
    if (adapter.isBusy()) throw Error('Finish the active operation first.');
    return capabilities.inventory(adapter.name, adapter.snapshot());
  }

  query('#sc-view').onclick = () => run(() => {
    const rows = inventoryRows();
    query('#sc-inventory').textContent = JSON.stringify(rows.slice(0, 100), null, 2);
    status(`${rows.length} inventory items${rows.length > 100 ? ' · showing the first 100; exports include every item.' : '.'}`);
  });

  async function exportInventory() {
    const inventoryUI = window.SuiteInventoryUI;
    const rows = inventoryUI ? inventoryUI.exportRows() : inventoryRows();
    const format = query('#sc-format').value;
    let text;
    if (format === 'sheetix') text = JSON.stringify(capabilities.workbook(rows, adapter.name), null, 2);
    else if (format === 'json') text = JSON.stringify({ tool: adapter.name, items: rows }, null, 2);
    else if (format === 'csv') text = capabilities.csv(rows);
    else text = `# ${adapter.name} inventory\n\n${capabilities.markdown(rows)}`;

    const type = ['json', 'sheetix'].includes(format)
      ? 'application/json'
      : format === 'csv' ? 'text/csv' : 'text/markdown';
    const blob = new Blob([text], { type });
    const url = URL.createObjectURL(blob);
    const anchor = make('a');
    const scope = inventoryUI?.scope() || 'all';
    const scopePrefix = scope !== 'all' ? `${scope}.` : '';
    const extension = format === 'sheetix' ? 'sheetix.json' : format;
    anchor.href = url;
    anchor.download = `${adapter.name}.inventory.${scopePrefix}${extension}`;

    try {
      const toDisk = SuiteDiskUI.getDestination?.() === 'disk';
      const prepared = await SuiteDiskUI.download(anchor);
      if (prepared === false)
        throw Error("Could not prepare this inventory export. Check the Virtual disk status and retry.");
      const itemLabel = scope === 'all' ? 'inventory item' : `${scope} inventory item`;
      const itemCount = `${rows.length.toLocaleString()} ${itemLabel}${rows.length === 1 ? '' : 's'}`;
      status(toDisk
        ? `Inventory export prepared for saving to Virtual disk: ${itemCount}.`
        : `Inventory export download started: ${itemCount}.`);
    } finally {
      setTimeout(() => URL.revokeObjectURL(url), 30_000);
    }
  }
  query('#sc-export').onclick = () => run(exportInventory);

  async function draftToolReview() {
    const isCodeIx = adapter.name === 'codeiX';
    const isShellIx = adapter.name === 'shelliX';
    const input = document.querySelector(
      isCodeIx ? '#ag-goal' : isShellIx ? '#prompt' : '#sai-prompt',
    );
    const chatPanel = isCodeIx || isShellIx ? null : document.querySelector('#sai-panel');
    if (!input || input.disabled || input.readOnly || (!isCodeIx && !isShellIx && !chatPanel)) {
      throw Error('The chat input is unavailable right now.');
    }
    if (
      input.value.trim() &&
      !window.confirm("Append the tool review to your existing chat draft?")
    ) {
      status('Tool review draft canceled. Your existing chat draft is unchanged.');
      return;
    }

    const actionTitles = capabilities
      .actions(adapter.name)
      .map((action) => action.title)
      .join("; ");
    const draft = [
      `Review this ${adapter.name} document for editing quality, missing information and interoperability. Consider the tool-specific actions: ${actionTitles}.`,
      "Ask about uncertain facts, preserve stable IDs and unrelated content, and return complete reviewable edits using the supplied schema. State concrete verification steps without claiming execution.",
    ].join(" ");
    const combined =
      input.value + (input.value.trim() ? "\n\n" : "") + draft;
    const maxLength = input.maxLength > 0 ? input.maxLength : 100000;
    if (combined.length > maxLength) {
      throw Error(
        "The review draft is too long. Shorten the existing request, then try again.",
      );
    }
    if (isCodeIx) {
      document.body.classList.remove("agent-hidden");
    } else if (isShellIx) {
      if (document.querySelector('#agent-input')?.hidden)
        window.ShelliXTerminal?.mode('agent', false);
      if (document.querySelector('#agent-input')?.hidden)
        throw Error('Finish the active shell operation before opening the agent composer.');
    } else {
      chatPanel.hidden = false;
    }
    if (!isShellIx) {
      document
        .querySelector(isCodeIx ? "#suite-agent-open" : "#suite-chat-tab")
        ?.click();
    }
    if (
      !input.isConnected ||
      input.disabled ||
      input.readOnly ||
      !input.getClientRects().length
    )
      throw Error(
        "The AI composer did not open. Open it manually and retry the draft.",
      );
    input.value = combined;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    modal.close();
    input.focus();
  }
  query('#sc-ai').onclick = () => run(draftToolReview);

  const inventoryScript = document.createElement('script');
  inventoryScript.src = new URL(
    'inventory-browser.js?v=inventory-live-region-order-20261213',
    document.currentScript.src,
  ).href;
  inventoryScript.onerror = () => {
    inventoryScript.remove();
    status('Inventory browser could not load. Refresh the page to retry; basic inventory export remains available.', true);
  };
  document.head.append(inventoryScript);

  window.SuiteToolActions = {
    open: () => workspace.open('tools'),
    actions: () => capabilities.actions(adapter.name),
    inventory: inventoryRows,
  };
})();
