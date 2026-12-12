'use strict';
(() => {
  const text = (document, tag, value, className = '') => {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (value !== undefined) element.textContent = value;
    return element;
  };

  function create({ document, root, post, openTask }) {
    let state = {};
    let editingId = '';
    let savePending = false;
    let workspaceKey = '';
    const send = (command, extra = {}) => post(command, { ...extra, workspaceIdentityKey: state.workspaceIdentityKey || '' });
    const panel = root;
    panel.classList.add('multiplexer-evaluations', 'tool-tab-panel');
    panel.id = 'evaluation-panel';
    panel.setAttribute('role', 'tabpanel');
    panel.setAttribute('aria-labelledby', 'tab-evals');
    panel.hidden = true;

    const header = text(document, 'div', undefined, 'section-head evaluation-header');
    const titleBlock = document.createElement('div');
    titleBlock.append(text(document, 'h2', 'Agent evaluations'));
    titleBlock.append(text(document, 'p', 'Reusable suites run the same prompts from one pinned Git commit. Each case gets its own task and worktree.', 'hint'));
    const actions = text(document, 'div', undefined, 'actions');
    const newButton = text(document, 'button', 'New suite'); newButton.type = 'button';
    const importButton = text(document, 'button', 'Import JSON'); importButton.type = 'button';
    const refreshButton = text(document, 'button', 'Refresh'); refreshButton.type = 'button';
    actions.append(newButton, importButton, refreshButton);
    header.append(titleBlock, actions);
    const guidance = text(document, 'p', 'Runs create normal Multiplexer tasks. Agent run approvals, workspace trust, task permissions and command allowlists still apply. A case passes only when every declared verification command has a current passing receipt. Worktree changes are never merged automatically.', 'evaluation-guidance');
    const status = text(document, 'p', '', 'evaluation-status');
    status.setAttribute('role', 'status'); status.setAttribute('aria-live', 'polite');
    const storage = text(document, 'p', '', 'hint evaluation-storage');
    const suitesHeading = text(document, 'h3', 'Suites');
    const suites = text(document, 'div', undefined, 'evaluation-suite-list');
    const runsHeading = text(document, 'h3', 'Run history');
    const runsActions = text(document, 'div', undefined, 'evaluation-runs-actions');
    const stopButton = text(document, 'button', 'Stop evaluation'); stopButton.type = 'button'; stopButton.className = 'danger'; stopButton.hidden = true;
    runsActions.append(stopButton);
    const runs = text(document, 'div', undefined, 'evaluation-run-list');
    panel.append(header, guidance, status, storage, suitesHeading, suites, runsActions, runsHeading, runs);

    const dialog = document.createElement('dialog');
    dialog.className = 'evaluation-editor-dialog';
    dialog.setAttribute('aria-labelledby', 'evaluation-editor-title');
    const form = document.createElement('form'); form.method = 'dialog';
    const dialogHeader = text(document, 'div', undefined, 'section-head');
    const dialogTitle = text(document, 'h2', 'New evaluation suite'); dialogTitle.id = 'evaluation-editor-title';
    const closeButton = text(document, 'button', 'Close'); closeButton.type = 'button';
    dialogHeader.append(dialogTitle, closeButton);
    const fields = text(document, 'div', undefined, 'evaluation-suite-fields');
    const suiteName = document.createElement('input'); suiteName.type = 'text'; suiteName.required = true; suiteName.maxLength = 100;
    const suiteDescription = document.createElement('textarea'); suiteDescription.rows = 2; suiteDescription.maxLength = 2000;
    const agent = document.createElement('select');
    const provider = document.createElement('select');
    const model = document.createElement('input'); model.type = 'text'; model.maxLength = 200; model.placeholder = 'Use the provider default';
    fields.append(field('Suite name', suiteName), field('Description', suiteDescription), field('Agent', agent), field('Provider', provider), field('Model override', model));
    const casesHeading = text(document, 'h3', 'Cases');
    const caseList = text(document, 'div', undefined, 'evaluation-case-editor-list');
    const addCase = text(document, 'button', 'Add case'); addCase.type = 'button';
    const editorStatus = text(document, 'p', '', 'evaluation-status'); editorStatus.setAttribute('role', 'status'); editorStatus.setAttribute('aria-live', 'polite');
    const dialogActions = text(document, 'div', undefined, 'actions');
    const cancelButton = text(document, 'button', 'Cancel'); cancelButton.type = 'button';
    const saveButton = text(document, 'button', 'Save suite'); saveButton.type = 'submit'; saveButton.className = 'primary';
    dialogActions.append(cancelButton, saveButton);
    form.append(dialogHeader, fields, casesHeading, caseList, addCase, editorStatus, dialogActions);
    dialog.append(form); panel.append(dialog);

    function field(label, control, hintText = '') {
      const wrapper = text(document, 'label', undefined, 'evaluation-field');
      wrapper.append(text(document, 'span', label), control);
      if (hintText) wrapper.append(text(document, 'small', hintText, 'hint'));
      return wrapper;
    }

    function setStatus(message, isError = false, inDialog = false) {
      const target = inDialog ? editorStatus : status;
      target.textContent = message || '';
      target.classList.toggle('error', isError);
    }

    function options(select, choices, selected, firstLabel) {
      select.replaceChildren();
      const first = text(document, 'option', firstLabel); first.value = '';
      select.append(first);
      for (const choice of choices) {
        if (!choice || typeof choice.id !== 'string') continue;
        const option = text(document, 'option', choice.label || choice.name || choice.id);
        option.value = choice.id;
        select.append(option);
      }
      if (selected && !choices.some(choice => choice?.id === selected)) {
        const missing = text(document, 'option', `${selected} (unavailable)`);
        missing.value = selected;
        select.append(missing);
      }
      select.value = selected || '';
    }

    function caseEditor(item, index, total) {
      const box = text(document, 'fieldset', undefined, 'evaluation-case-editor');
      const legend = text(document, 'legend', `Case ${index + 1}`);
      const remove = text(document, 'button', 'Remove case'); remove.type = 'button'; remove.disabled = total <= 1;
      remove.setAttribute('aria-label', `Remove case ${index + 1}`);
      legend.append(document.createTextNode(' '), remove);
      const titleInput = document.createElement('input'); titleInput.type = 'text'; titleInput.required = true; titleInput.maxLength = 160; titleInput.value = item.title || '';
      const promptInput = document.createElement('textarea'); promptInput.required = true; promptInput.rows = 4; promptInput.maxLength = 20000; promptInput.value = item.prompt || '';
      const commandInput = document.createElement('textarea'); commandInput.required = true; commandInput.rows = 5; commandInput.spellcheck = false;
      commandInput.value = JSON.stringify(item.verificationCommands || [], null, 2);
      commandInput.setAttribute('aria-label', `Verification commands for case ${index + 1}`);
      const commandHint = text(document, 'small', 'Enter a JSON array of literal executable checks, for example: [{"name":"Tests pass","command":"npm","args":["test"],"cwd":".","timeout":120000}]. Each command must match a successful native task receipt.', 'hint');
      box.append(legend, field('Case title', titleInput), field('Prompt for the agent', promptInput), field('Verification commands (JSON)', commandInput, 'Commands use the task worktree and existing host permissions. Shell strings are not interpreted.'));
      box.append(commandHint);
      remove.onclick = () => {
        if (total <= 1) return;
        const current = collectCases();
        current.splice(index, 1);
        renderCases(current);
      };
      box._inputs = { titleInput, promptInput, commandInput };
      return box;
    }

    function collectCases() {
      return [...caseList.querySelectorAll('.evaluation-case-editor')].map(box => {
        const { titleInput, promptInput, commandInput } = box._inputs;
        let verificationCommands;
        try { verificationCommands = JSON.parse(commandInput.value); }
        catch { throw Error(`Case “${titleInput.value || 'Untitled'}” verification commands must be valid JSON.`); }
        if (!Array.isArray(verificationCommands)) throw Error(`Case “${titleInput.value || 'Untitled'}” verification commands must be a JSON array.`);
        return { id: box.dataset.caseId || '', title: titleInput.value, prompt: promptInput.value, verificationCommands };
      });
    }

    function renderCases(items) {
      caseList.replaceChildren();
      const safe = Array.isArray(items) && items.length ? items.slice(0, 40) : [{ title: '', prompt: '', verificationCommands: [] }];
      safe.forEach((item, index) => {
        const box = caseEditor(item, index, safe.length);
        box.dataset.caseId = item.id || '';
        caseList.append(box);
      });
    }

    function openEditor(suite = null) {
      editingId = suite?.id || '';
      savePending = false;
      dialogTitle.textContent = suite ? 'Edit evaluation suite' : 'New evaluation suite';
      saveButton.textContent = suite ? 'Save changes' : 'Save suite';
      suiteName.value = suite?.name || '';
      suiteDescription.value = suite?.description || '';
      model.value = suite?.modelId || '';
      options(agent, state.agents || [], suite?.agentId || '', 'Workspace default agent');
      options(provider, state.providers || [], suite?.providerId === 'default' ? '' : suite?.providerId || '', 'Default provider');
      renderCases(suite?.cases || [{ title: '', prompt: '', verificationCommands: [] }]);
      setStatus('', false, true);
      dialog.showModal();
      suiteName.focus({ preventScroll: true });
    }

    function suiteCard(suite, busy) {
      const card = text(document, 'article', undefined, 'evaluation-suite-card');
      const top = text(document, 'div', undefined, 'evaluation-suite-card-head');
      const names = document.createElement('div');
      names.append(text(document, 'h4', suite.name));
      names.append(text(document, 'p', `${suite.cases.length} case${suite.cases.length === 1 ? '' : 's'} · ${suite.providerId === 'default' ? 'Default provider' : (state.providers || []).find(item => item.id === suite.providerId)?.label || suite.providerId}${suite.modelId ? ` · ${suite.modelId}` : ''}`, 'hint'));
      const buttons = text(document, 'div', undefined, 'actions evaluation-suite-actions');
      const action = (label, callback, options = {}) => { const button = text(document, 'button', label); button.type = 'button'; button.disabled = !!options.disabled; if (options.className) button.className = options.className; button.onclick = callback; buttons.append(button); return button; };
      action('Run', () => { setStatus(`Preparing “${suite.name}”…`); send('runEvaluationSuite', { id: suite.id }); }, { className: 'primary', disabled: busy });
      action('Edit', () => openEditor(suite), { disabled: busy });
      action('Duplicate', () => send('duplicateEvaluationSuite', { id: suite.id }), { disabled: busy });
      action('Export', () => send('exportEvaluationSuite', { id: suite.id }), { disabled: busy });
      action('Delete', () => send('deleteEvaluationSuite', { id: suite.id }), { disabled: busy, className: 'danger' });
      top.append(names, buttons); card.append(top);
      if (suite.description) card.append(text(document, 'p', suite.description, 'evaluation-description'));
      const details = text(document, 'details', undefined, 'evaluation-suite-cases');
      details.append(text(document, 'summary', 'View case prompts and checks'));
      for (const item of suite.cases) {
        const row = text(document, 'section', undefined, 'evaluation-case-summary');
        row.append(text(document, 'h5', item.title), text(document, 'p', item.prompt, 'evaluation-prompt'));
        row.append(text(document, 'small', `${item.verificationCommands.length} verification check${item.verificationCommands.length === 1 ? '' : 's'}: ${item.verificationCommands.map(check => check.name).join(', ')}`, 'hint'));
        details.append(row);
      }
      card.append(details);
      return card;
    }

    function runCard(run, busy) {
      const details = text(document, 'details', undefined, 'evaluation-run-card');
      const passed = Number.isInteger(run.passed) ? run.passed : 0;
      const failed = Number.isInteger(run.failed) ? run.failed : 0;
      const percent = Number.isInteger(run.completionPercent) ? run.completionPercent : 0;
      const summary = text(document, 'summary', `${run.suiteName} · ${passed}/${run.total} passed · ${failed} failed · ${percent}% complete · ${run.status}`);
      const model = [run.agent?.providerId && run.agent.providerId !== 'default' ? run.agent.providerId : '', run.agent?.modelId || ''].filter(Boolean).join(' · ');
      const meta = text(document, 'p', `Started ${new Date(run.startedAt).toLocaleString()}${model ? ` · ${model}` : ''} · base ${run.sourceCommit || 'unavailable'}${run.finishedAt ? ` · finished ${new Date(run.finishedAt).toLocaleString()}` : ''}`, 'hint');
      details.append(summary, meta);
      for (const item of run.cases || []) {
        const row = text(document, 'article', undefined, `evaluation-result evaluation-result-${item.result?.status || 'pending'}`);
        const heading = text(document, 'div', undefined, 'evaluation-result-heading');
        heading.append(text(document, 'strong', item.definition.title), text(document, 'span', item.result?.status || 'pending', 'evaluation-result-status'));
        const task = (state.tasks || []).find(value => value.id === item.taskId);
        const open = text(document, 'button', task ? `Open task · ${task.status}` : 'Task unavailable'); open.type = 'button'; open.disabled = !task; open.onclick = () => openTask(item.taskId);
        heading.append(open); row.append(heading);
        const attemptId = item.result?.attemptId || item.attemptId;
        if (attemptId) row.append(text(document, 'small', `Graded attempt ${attemptId}`, 'hint'));
        const usage = item.result?.usage;
        if (usage) {
          const available = [];
          if (Number.isSafeInteger(usage.calls)) available.push(`${usage.calls} model calls`);
          if (Number.isSafeInteger(usage.elapsedMs)) available.push(`${(usage.elapsedMs / 1000).toFixed(1)} s`);
          if (Number.isSafeInteger(usage.totalTokens)) available.push(`${usage.totalTokens.toLocaleString()} reported tokens`);
          if (available.length) row.append(text(document, 'small', `Reported usage · ${available.join(' · ')}`, 'hint'));
        }
        if (item.result?.checks?.length) {
          const checks = text(document, 'ul', undefined, 'evaluation-checks');
          for (const check of item.result.checks) checks.append(text(document, 'li', `${check.name}: ${check.status}`));
          row.append(checks);
        }
        details.append(row);
      }
      const actions = text(document, 'div', undefined, 'actions');
      const remove = text(document, 'button', 'Remove report'); remove.type = 'button'; remove.className = 'danger'; remove.disabled = busy; remove.onclick = () => send('deleteEvaluationRun', { id: run.id }); actions.append(remove); details.append(actions);
      return details;
    }

    function render(data = {}) {
      state = data || {};
      if (workspaceKey && workspaceKey !== (state.workspaceIdentityKey || '') && dialog.open && !savePending) { dialog.close(); editingId = ''; }
      workspaceKey = state.workspaceIdentityKey || '';
      const evaluation = state.evaluations || { suites: [], runs: [] };
      const busy = !!(state.activeEvaluationRunId || state.workspaceSwitchBusy || state.queueActive || state.activeTaskId || state.launchingTaskId || state.activeTaskIds?.length);
      const unavailable = !state.hasWorkspace || !!state.evaluationLoadError || !!state.evaluationSaveError;
      newButton.disabled = !state.hasWorkspace || !!state.evaluationLoadError || busy;
      importButton.disabled = !state.hasWorkspace || !!state.evaluationLoadError || busy;
      refreshButton.disabled = false;
      stopButton.hidden = !state.activeEvaluationRunId;
      stopButton.disabled = !state.activeEvaluationRunId;
      stopButton.textContent = state.activeEvaluationRunId ? 'Stop evaluation' : 'Stopping…';
      storage.textContent = !state.hasWorkspace ? 'Open a workspace folder to manage evaluation suites.' : state.evaluationRemote ? 'Suite definitions and run reports use the shared workspace store.' : 'Suite definitions and run reports are stored in .codingagentlib/multiplexer/evals-v1.json.';
      const errors = [state.evaluationLoadError, state.evaluationSaveError].filter(Boolean);
      if (errors.length) setStatus(errors.join(' '), true);
      else if (!dialog.open) setStatus('');
      suites.replaceChildren();
      if (evaluation.suites?.length) evaluation.suites.forEach(suite => suites.append(suiteCard(suite, busy || unavailable)));
      else suites.append(text(document, 'p', state.hasWorkspace ? 'No suites yet. Create a suite or import a versioned JSON file.' : 'Open a workspace folder to create or import suites.', 'hint'));
      runs.replaceChildren();
      if (evaluation.runs?.length) evaluation.runs.forEach(run => runs.append(runCard(run, busy)));
      else runs.append(text(document, 'p', 'Evaluation reports will appear here after a run starts.', 'hint'));
    }

    function handleMessage(data) {
      if (data.kind === 'evaluationSuiteSaved') {
        if (dialog.open) dialog.close();
        editingId = ''; savePending = false;
        setStatus(`Saved evaluation suite “${String(data.name || '').slice(0, 100)}”.`);
      } else if (data.kind === 'error' && (String(data.command || '').includes('Evaluation') || String(data.command || '').toLowerCase().includes('evaluation'))) {
        savePending = false; saveButton.disabled = false; closeButton.disabled = false;
        setStatus(String(data.text || 'Evaluation action failed.'), true, dialog.open);
      } else if (data.kind === 'status' && typeof data.text === 'string' && data.text.toLowerCase().includes('evaluation')) {
        setStatus(data.text);
      } else if (data.kind === 'refreshProgress' && data.active === false && !data.error) {
        setStatus('Evaluation suites refreshed.');
      }
    }

    newButton.onclick = () => openEditor();
    importButton.onclick = () => send('importEvaluationSuite');
    refreshButton.onclick = () => { setStatus('Refreshing evaluation suites…'); send('refresh'); };
    stopButton.onclick = () => { stopButton.disabled = true; stopButton.textContent = 'Stopping…'; send('stopEvaluationRun'); };
    addCase.onclick = () => {
      if (caseList.children.length >= 40) { setStatus('A suite can contain up to 40 cases.', true, true); return; }
      const current = collectCases(); current.push({ title: '', prompt: '', verificationCommands: [] }); renderCases(current);
      caseList.lastElementChild?.querySelector('input')?.focus({ preventScroll: true });
    };
    const closeEditor = () => { if (savePending) return; dialog.close(); };
    closeButton.onclick = cancelButton.onclick = closeEditor;
    dialog.addEventListener('cancel', event => { if (savePending) event.preventDefault(); });
    form.addEventListener('submit', event => {
      event.preventDefault();
      if (savePending) return;
      try {
        const suite = {
          ...(editingId ? { id: editingId } : {}), name: suiteName.value, description: suiteDescription.value,
          agentId: agent.value, providerId: provider.value || 'default', modelId: model.value,
          cases: collectCases(),
        };
        if (!suite.name.trim()) throw Error('Enter a suite name.');
        if (!suite.cases.length) throw Error('Add at least one case.');
        savePending = true; saveButton.disabled = true; closeButton.disabled = true;
        setStatus('Saving suite…'); send('saveEvaluationSuite', { suite });
      } catch (error) { setStatus(String(error.message || error), true, true); }
    });
    return { render, handleMessage };
  }

  window.RabbitHoleEvaluations = { create };
})();
