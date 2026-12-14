(() => {
  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  let profile = null, sourcePath = '', active = false, dirty = false;
  const STAGE_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,79}$/i;
  const RESOURCE_LABELS = { skills: 'Skills', workflows: 'Workflows', agents: 'Agent personas', tools: 'Tools' };
  let resourceCatalog = { skills: [], workflows: [], agents: [], tools: [] };
  let draftId = '';
  let pendingOperation = '';
  let pendingFocusId = '';
  const esc = value => String(value || '');

  function node(tag, className = '', value = '') {
    const element = document.createElement(tag);
    if (className) element.className = className;
    if (value) element.textContent = value;
    return element;
  }
  function field(label, key, value, options = {}) {
    const wrapper = node('label', options.wide ? 'wide' : '');
    wrapper.append(document.createTextNode(label));
    const element = node(options.multiline ? 'textarea' : 'input');
    element.dataset.key = key;
    if (options.multiline) element.rows = options.rows || 2;
    else element.type = 'text';
    element.maxLength = options.max || 2000;
    element.value = esc(value);
    wrapper.append(element);
    return wrapper;
  }
  function selectField(label, key, value, options) {
    const wrapper = node('label');
    wrapper.append(document.createTextNode(label));
    const select = node('select');
    select.dataset.key = key;
    for (const [optionValue, title] of options) {
      const option = node('option', '', title); option.value = optionValue; select.append(option);
    }
    select.value = value;
    wrapper.append(select);
    return wrapper;
  }
  function card(title, index, onRemove) {
    const element = node('article', 'card');
    const heading = node('div', 'card-title');
    const itemTitle = `${title} ${index + 1}`;
    heading.append(node('span', '', itemTitle));
    const remove = node('button', 'danger', 'Remove');
    remove.type = 'button';
    remove.setAttribute('aria-label', `Remove ${itemTitle}`);
    remove.addEventListener('click', onRemove);
    heading.append(remove); element.append(heading);
    return element;
  }
  function renderRows(container, items, title, emptyMessage, render, remove) {
    container.replaceChildren();
    if (!items.length) {
      container.append(node('p', 'empty-state', emptyMessage));
      return;
    }
    items.forEach((item, index) => {
      const element = card(title, index, () => {
        profile = collect();
        remove(index);
        renderAll();
        markDirty();
        const cards = [...container.querySelectorAll('.card')];
        const target = cards[Math.min(index, cards.length - 1)]?.querySelector('.card-grid input, .card-grid textarea, .card-grid select');
        const addButton = { terms: 'add-term', stages: 'add-stage', transitions: 'add-transition', constraints: 'add-constraint' }[container.id];
        (target || $(addButton))?.focus();
      });
      const grid = node('div', 'card-grid'); render(grid, item); element.append(grid); container.append(element);
    });
  }
  function focusRowField(containerId, index) {
    const card = $(containerId)?.querySelectorAll('.card')[index];
    card?.querySelector('.card-grid input, .card-grid textarea, .card-grid select')?.focus();
  }
  function nextRowId(items, prefix) {
    const ids = new Set(items.map(item => String(item.id || '').trim().toLowerCase()));
    let index = items.length + 1;
    while (ids.has(`${prefix}-${index}`.toLowerCase())) index++;
    return `${prefix}-${index}`;
  }
  function updateAddButton(id, label, count, limit) {
    const button = $(id);
    if (!button) return;
    button.disabled = count >= limit;
    button.textContent = count >= limit
      ? `${label} limit reached (${count}/${limit})`
      : `${label} (${count}/${limit})`;
  }
  function transitionStageIds() {
    const seen = new Set();
    const stageIds = $('stages')
      ? [...$('stages').querySelectorAll('[data-key="id"]')].map(input => input.value.trim())
      : (profile?.workflow?.stages || []).map(stage => String(stage.id || '').trim());
    return stageIds.filter(id => {
      if (!STAGE_ID_PATTERN.test(id) || seen.has(id)) return false;
      seen.add(id);
      return true;
    });
  }
  function transitionStageOptions(currentValue = '') {
    const stages = $('stages')
      ? [...$('stages').querySelectorAll('.card')].map(stage => ({
        id: stage.querySelector('[data-key="id"]')?.value.trim() || '',
        name: stage.querySelector('[data-key="name"]')?.value.trim() || '',
      }))
      : (profile?.workflow?.stages || []);
    const options = [['', 'Choose a stage']];
    const seen = new Set();
    for (const stage of stages) {
      const id = String(stage.id || '').trim();
      if (!STAGE_ID_PATTERN.test(id) || seen.has(id)) continue;
      seen.add(id);
      options.push([id, `${stage.name || id} · ${id}`]);
    }
    if (currentValue && !seen.has(currentValue)) {
      options.push([currentValue, `Missing or invalid stage · ${currentValue}`]);
    }
    return options;
  }
  function syncTransitionStageOptions() {
    for (const select of $('transitions').querySelectorAll('select[data-key="from"], select[data-key="to"]')) {
      const currentValue = select.value;
      select.replaceChildren(...transitionStageOptions(currentValue).map(([value, title]) => {
        const option = node('option', '', title);
        option.value = value;
        return option;
      }));
      select.value = currentValue;
    }
  }
  function updateTransitionAddButton() {
    const count = profile?.workflow?.transitions?.length || 0;
    updateAddButton('add-transition', 'Add transition', count, 100);
    const button = $('add-transition');
    const atLimit = count >= 100;
    const canAdd = transitionStageIds().length >= 2;
    const emptyState = $('transitions').querySelector('.empty-state');
    if (emptyState) {
      emptyState.textContent = canAdd
        ? 'No transitions yet. Add a condition to describe when work can move between stages.'
        : 'Add at least two stages with valid, unique IDs before defining transitions.';
    }
    const setHelp = text => {
      const help = $('transition-help');
      if (help.textContent !== text) help.textContent = text;
    };
    if (!atLimit && !canAdd) {
      button.disabled = true;
      button.textContent = 'Add transition (add 2 stages first)';
      button.title = 'Add two stages with valid, unique IDs before creating a transition.';
      setHelp('Add at least two stages with valid, unique IDs before defining transitions.');
    } else if (atLimit) {
      button.title = 'Profiles can contain at most 100 transitions. Remove one before adding another.';
      setHelp('Profiles can contain at most 100 transitions. Remove one before adding another.');
    } else {
      button.title = 'Create a transition between the first two stages; you can edit both endpoints.';
      setHelp('Describe when the agent may move between stages. New transitions use the first two stages; edit the endpoints as needed.');
    }
  }
  function renderResources() {
    const root = $('profile-resources');
    if (!root || !profile) return;
    root.replaceChildren();
    for (const [category, label] of Object.entries(RESOURCE_LABELS)) {
      const group = node('section', 'resource-group');
      const selected = new Set(profile.resources?.[category] || []);
      const heading = node('h3', '', `${label} (${selected.size})`);
      heading.setAttribute('aria-live', 'polite');
      group.append(heading);
      const available = Array.isArray(resourceCatalog[category]) ? resourceCatalog[category] : [];
      const choices = [...available];
      for (const id of selected) if (!choices.some(item => item.id.toLowerCase() === id.toLowerCase())) {
        choices.push({ id, title: id, description: 'Unavailable or disabled in the current resource catalog.', unavailable: true });
      }
      if (!choices.length) group.append(node('p', 'muted', `No ${label.toLocaleLowerCase()} are available in this workspace.`));
      for (const item of choices) {
        const checked = [...selected].some(id => id.toLowerCase() === item.id.toLowerCase());
        const option = node('label', 'resource-option');
        const input = node('input'); input.type = 'checkbox'; input.checked = checked;
        input.dataset.category = category; input.dataset.resourceId = item.id;
        input.dataset.unavailable = String(item.unavailable === true);
        input.disabled = item.unavailable === true && !checked;
        const text = node('span'); text.append(node('span', '', item.title || item.id));
        const detail = [item.source, item.description].filter(Boolean).join(' · ');
        if (detail) text.append(node('span', 'resource-description', detail));
        option.append(input, text); group.append(option);
      }
      root.append(group);
    }
  }
  function updateResourceGroup(group, category, selectedCount) {
    if (!group) return;
    const label = RESOURCE_LABELS[category];
    const heading = group.querySelector('h3');
    if (heading) heading.textContent = `${label} (${selectedCount})`;
    for (const input of group.querySelectorAll('input[type="checkbox"]')) {
      const checked = input.checked;
      const unavailable = input.dataset.unavailable === 'true';
      input.disabled = !checked && unavailable;
      input.title = '';
    }
  }
  function renderAll() {
    if (!profile) return;
    $('profile-name').value = profile.name || '';
    $('profile-id').value = profile.id || '';
    $('profile-description').value = profile.description || '';
    $('run-default-edits').checked = profile.runDefaults?.allowEdits !== false;
    $('run-default-commands').checked = profile.runDefaults?.allowCommands !== false;
    $('worktree-backend').value = profile.worktreeManagement?.backend || 'inherit';
    renderResources();
    $('workflow-name').value = profile.workflow?.name || '';
    $('workflow-description').value = profile.workflow?.description || '';
    renderRows($('terms'), profile.ontology.terms, 'Term', 'No terms yet. Add one to map project vocabulary to a stable concept.', (grid, item) => {
      grid.append(field('Concept ID', 'id', item.id, { max: 80 }), field('Preferred term', 'preferred', item.preferred, { max: 120 }));
      const aliases = field('Aliases · comma separated', 'aliases', (item.aliases || []).join(', '), { wide: true, max: 2419 });
      const aliasInput = aliases.querySelector('[data-key="aliases"]');
      const hint = node('small', 'field-hint', 'Up to 20 aliases, 120 characters each. Separate aliases with commas.');
      hint.id = `term-alias-hint-${profile.ontology.terms.indexOf(item)}`;
      aliasInput.setAttribute('aria-describedby', hint.id);
      aliases.append(hint);
      grid.append(aliases, field('Definition', 'definition', item.definition, { wide: true, multiline: true, max: 2000 }));
    }, index => profile.ontology.terms.splice(index, 1));
    renderRows($('stages'), profile.workflow.stages, 'Stage', 'No stages yet. Add the stages your work usually passes through.', (grid, item) => {
      grid.append(field('Stage ID', 'id', item.id, { max: 80 }), field('Stage name', 'name', item.name, { max: 120 }));
      grid.append(field('Intent', 'intent', item.intent, { wide: true, multiline: true, max: 2000 }), field('Completion evidence', 'completionEvidence', item.completionEvidence, { wide: true, multiline: true, max: 2000 }));
    }, index => profile.workflow.stages.splice(index, 1));
    renderRows($('transitions'), profile.workflow.transitions, 'Transition', 'No transitions yet. Add a condition to describe when work can move between stages.', (grid, item) => {
      grid.append(
        selectField('From stage', 'from', item.from, transitionStageOptions(item.from)),
        selectField('To stage', 'to', item.to, transitionStageOptions(item.to)),
      );
      grid.append(field('Condition', 'when', item.when, { wide: true, multiline: true, max: 1000 }));
    }, index => profile.workflow.transitions.splice(index, 1));
    renderRows($('constraints'), profile.constraints, 'Constraint', 'No constraints yet. Add rules or preferences to guide the harness.', (grid, item) => {
      grid.append(field('Constraint ID', 'id', item.id, { max: 80 }), selectField('Strength', 'strength', item.strength || 'must', [['must', 'Must'], ['should', 'Should']]));
      grid.append(field('Applies to', 'scope', item.scope || 'all work', { max: 200 }), field('Rule', 'rule', item.rule, { wide: true, multiline: true, max: 2000 }));
      grid.append(field('Rationale', 'rationale', item.rationale, { wide: true, multiline: true, max: 1000 }));
    }, index => profile.constraints.splice(index, 1));
    updateAddButton('add-term', 'Add term', profile.ontology.terms.length, 100);
    updateAddButton('add-stage', 'Add stage', profile.workflow.stages.length, 50);
    updateTransitionAddButton();
    updateAddButton('add-constraint', 'Add constraint', profile.constraints.length, 100);
    const included = Object.keys(profile.configuration?.settings || {}).length;
    $('config-summary').textContent = included ? `${included} non-secret settings are included. Loading the profile does not apply them.` : 'This profile does not include a settings snapshot.';
    $('apply-config').hidden = !included;
    $('remove-config').hidden = !included;
    $('status').textContent = (active ? 'Active in this workspace' : (sourcePath ? `Loaded from ${sourcePath} · not active` : 'Starter profile · save or activate')) + (dirty ? ' · unsaved changes' : '');
    $('status').classList.remove('error');
  }
  function collect() {
    const readRows = (container, keys) => [...container.querySelectorAll('.card')].map(element => {
      const row = {};
      for (const input of element.querySelectorAll('[data-key]')) row[input.dataset.key] = input.value;
      for (const key of keys) if (row[key] === undefined) row[key] = '';
      return row;
    });
    return {
      format: 'rabbithole-agent-profile/v1',
      id: $('profile-id').value,
      name: $('profile-name').value,
      description: $('profile-description').value,
      runDefaults: { allowEdits: $('run-default-edits').checked, allowCommands: $('run-default-commands').checked },
      worktreeManagement: { backend: $('worktree-backend').value },
      resources: profile.resources || { skills: [], workflows: [], agents: [], tools: [] },
      ontology: { terms: readRows($('terms'), ['id', 'preferred', 'definition']).map(row => ({ ...row, aliases: row.aliases.split(',').map(value => value.trim()).filter(Boolean) })) },
      workflow: {
        name: $('workflow-name').value,
        description: $('workflow-description').value,
        stages: readRows($('stages'), ['id', 'name', 'intent', 'completionEvidence']),
        transitions: readRows($('transitions'), ['from', 'to', 'when']),
      },
      constraints: readRows($('constraints'), ['id', 'strength', 'scope', 'rule', 'rationale']),
      ...(profile.configuration ? { configuration: profile.configuration } : {}),
    };
  }
  function aliasInputError(input) {
    const aliases = input.value.split(',').map(value => value.trim()).filter(Boolean);
    if (aliases.length > 20) return 'Use at most 20 aliases for each concept.';
    if (aliases.some(alias => alias.length > 120)) return 'Keep each alias to 120 characters or fewer.';
    return '';
  }
  function updateAliasFieldStatus(input) {
    if (input?.dataset?.key !== 'aliases') return;
    const error = aliasInputError(input);
    input.setAttribute('aria-invalid', String(Boolean(error)));
    if (error) {
      const index = [...$('terms').querySelectorAll('.card')].indexOf(input.closest('.card')) + 1;
      setStatus(`Term ${index}: ${error}`, true);
    }
  }
  function validateAliases() {
    for (const [index, input] of [...$('terms').querySelectorAll('[data-key="aliases"]')].entries()) {
      const error = aliasInputError(input);
      input.setAttribute('aria-invalid', String(Boolean(error)));
      if (error) {
        setStatus(`Term ${index + 1}: ${error}`, true);
        input.focus();
        return false;
      }
    }
    return true;
  }
  function markDirty() {
    if (!profile) return;
    dirty = true;
    $('status').classList.remove('error');
    $('status').textContent = (active ? 'Active in this workspace' : sourcePath ? `Loaded from ${sourcePath} · not active` : 'Starter profile') + ' · unsaved changes';
  }
  function setStatus(message, error = false) {
    $('status').textContent = message;
    $('status').classList.toggle('error', error);
  }
  function send(command, extra = {}) { vscode.postMessage({ command, ...extra }); }
  function setPendingOperation(command = '', saveAs = false) {
    if (command && !pendingOperation) pendingFocusId = document.activeElement?.id || '';
    pendingOperation = command;
    const busy = Boolean(command);
    const actions = document.querySelector('.toolbar-actions');
    actions.inert = busy;
    actions.setAttribute('aria-busy', String(busy));
    for (const section of document.querySelectorAll('.profile-fields, .editor-section')) {
      section.inert = busy;
      section.setAttribute('aria-busy', String(busy));
    }
    $('save-profile').textContent = command === 'saveProfile' && !saveAs ? 'Saving…' : 'Save profile';
    $('save-profile-as').textContent = command === 'saveProfile' && saveAs ? 'Saving…' : 'Save as…';
    $('load-profile').textContent = command === 'loadProfile' ? 'Loading…' : 'Load profile…';
    $('import-package').textContent = command === 'importAgentPackage' ? 'Importing…' : 'Import package…';
    if (!busy && pendingFocusId) {
      const target = $(pendingFocusId);
      pendingFocusId = '';
      if (target && !target.disabled && target.getClientRects().length) target.focus({ preventScroll: true });
    }
  }

  for (const id of ['profile-name', 'profile-id', 'profile-description', 'workflow-name', 'workflow-description']) $(id).addEventListener('input', markDirty);
  for (const id of ['run-default-edits', 'run-default-commands', 'worktree-backend']) $(id).addEventListener('change', markDirty);
  $('profile-resources').addEventListener('change', event => {
    const input = event.target;
    const category = input?.dataset?.category, id = input?.dataset?.resourceId;
    if (!['skills', 'workflows', 'agents', 'tools'].includes(category) || !id) return;
    const hadFocus = document.activeElement === input;
    const selected = new Set(profile.resources[category]);
    if (input.checked) selected.add(id);
    else for (const prior of selected) if (prior.toLowerCase() === id.toLowerCase()) selected.delete(prior);
    profile.resources[category] = [...selected];
    updateResourceGroup(input.closest('.resource-group'), category, selected.size);
    if (input.dataset.unavailable === 'true' && !input.checked) {
      input.disabled = true;
      if (hadFocus) {
        const inputs = [...$('profile-resources').querySelectorAll('input[type="checkbox"]')];
        const index = inputs.indexOf(input);
        const next = inputs.slice(index + 1).find(candidate => !candidate.disabled)
          || inputs.slice(0, index).reverse().find(candidate => !candidate.disabled);
        next?.focus();
      }
    }
    markDirty();
  });
  for (const id of ['terms', 'stages', 'transitions', 'constraints']) {
    $(id).addEventListener('input', event => {
      markDirty();
      if (id === 'terms') updateAliasFieldStatus(event.target);
      if (id === 'stages') {
        syncTransitionStageOptions();
        updateTransitionAddButton();
      }
    });
    $(id).addEventListener('change', event => {
      markDirty();
      if (id === 'terms') updateAliasFieldStatus(event.target);
      if (id === 'stages') {
        syncTransitionStageOptions();
        updateTransitionAddButton();
      }
    });
  }
  $('refresh').addEventListener('click', () => {
    if (pendingOperation) return;
    if (dirty && !confirm('Discard unsaved profile edits and reload the active profile?')) return;
    setPendingOperation('refreshProfile');
    setStatus('Refreshing profile…');
    send('refreshProfile');
  });
  $('new-profile').addEventListener('click', () => {
    if (dirty && !confirm('Discard unsaved profile edits?')) return;
    profile = { format: 'rabbithole-agent-profile/v1', id: 'new-profile', name: 'New agent profile', description: '', runDefaults: { allowEdits: true, allowCommands: true }, worktreeManagement: { backend: 'inherit' }, ontology: { terms: [] }, workflow: { name: '', description: '', stages: [], transitions: [] }, constraints: [], resources: { skills: [], workflows: [], agents: [], tools: [] } };
    sourcePath = ''; active = false; draftId = ''; dirty = true; renderAll(); setStatus('New profile draft. Save it to a JSON file.');
  });
  $('load-profile').addEventListener('click', () => {
    if (pendingOperation) return;
    if (dirty && !confirm('Discard unsaved profile edits and load another profile?')) return;
    setPendingOperation('loadProfile');
    setStatus('Choose a profile to load…');
    send('loadProfile');
  });
  $('import-package').addEventListener('click', () => {
    if (pendingOperation) return;
    if (dirty && !confirm('Discard unsaved profile edits and import a package?')) return;
    setPendingOperation('importAgentPackage'); setStatus('Choose an agent package…'); send('importAgentPackage');
  });
  $('export-package').addEventListener('click', () => {
    if (pendingOperation) return;
    if (!validateAliases()) return;
    setPendingOperation('exportAgentPackage'); setStatus('Preparing agent package export…'); send('exportAgentPackage', { profile: collect() });
  });
  $('save-profile').addEventListener('click', () => {
    if (pendingOperation) return;
    if (!validateAliases()) return;
    setPendingOperation('saveProfile');
    setStatus('Saving profile…');
    send('saveProfile', { profile: collect(), saveAs: false });
  });
  $('save-profile-as').addEventListener('click', () => {
    if (pendingOperation) return;
    if (!validateAliases()) return;
    setPendingOperation('saveProfile', true);
    setStatus('Choose where to save this profile…');
    send('saveProfile', { profile: collect(), saveAs: true });
  });
  $('activate-profile').addEventListener('click', () => {
    if (pendingOperation) return;
    if (!validateAliases()) return;
    setPendingOperation('activateProfile');
    setStatus('Activating profile…');
    send('activateProfile', { profile: collect() });
  });
  $('add-term').addEventListener('click', () => {
    profile = collect();
    profile.ontology.terms.push({ id: nextRowId(profile.ontology.terms, 'concept'), preferred: '', aliases: [], definition: '' });
    renderAll(); markDirty(); focusRowField('terms', profile.ontology.terms.length - 1);
  });
  $('add-stage').addEventListener('click', () => {
    profile = collect();
    profile.workflow.stages.push({ id: nextRowId(profile.workflow.stages, 'stage'), name: '', intent: '', completionEvidence: '' });
    renderAll(); markDirty(); focusRowField('stages', profile.workflow.stages.length - 1);
  });
  $('add-transition').addEventListener('click', () => {
    profile = collect();
    const stageIds = transitionStageIds();
    if (stageIds.length < 2) {
      setStatus('Add two stages with valid, unique IDs before creating a transition.', true);
      updateTransitionAddButton();
      return;
    }
    profile.workflow.transitions.push({ from: stageIds[0], to: stageIds[1], when: '' });
    renderAll(); markDirty(); focusRowField('transitions', profile.workflow.transitions.length - 1);
  });
  $('add-constraint').addEventListener('click', () => {
    profile = collect();
    profile.constraints.push({ id: nextRowId(profile.constraints, 'constraint'), strength: 'must', scope: 'all work', rule: '', rationale: '' });
    renderAll(); markDirty(); focusRowField('constraints', profile.constraints.length - 1);
  });
  $('capture-config').addEventListener('click', () => {
    if (pendingOperation) return;
    profile = collect();
    setPendingOperation('captureConfiguration');
    setStatus('Capturing current non-secret settings…');
    send('captureConfiguration');
  });
  $('remove-config').addEventListener('click', () => { profile = collect(); delete profile.configuration; renderAll(); markDirty(); });
  $('apply-config').addEventListener('click', () => {
    if (pendingOperation) return;
    if (!validateAliases()) return;
    setPendingOperation('applyConfiguration');
    setStatus('Review the confirmation to apply profile settings…');
    send('applyConfiguration', { profile: collect() });
  });

  window.addEventListener('message', event => {
    const message = event.data;
    if (message?.kind === 'state') {
      if (pendingOperation && pendingOperation !== 'refreshProfile') return;
      const refreshing = pendingOperation === 'refreshProfile';
      if (refreshing) setPendingOperation('');
      const generated = message.state?.draft;
      if (generated?.profile && generated.id !== draftId) {
        if (dirty && !confirm('Discard unsaved profile edits and open the AI generated draft?')) return;
        profile = generated.profile; sourcePath = ''; active = false; draftId = generated.id; dirty = true;
        resourceCatalog = message.state.resourceCatalog || resourceCatalog; renderAll();
        setStatus('AI generated draft · review, then activate it when ready.');
        send('acceptGeneratedProfileDraft', { draftId });
        return;
      }
      if (generated?.profile && generated.id === draftId) return;
      if (dirty && !refreshing && !confirm('Discard unsaved profile edits and reload the active profile?')) return;
      profile = message.state.profile; sourcePath = message.state.sourcePath || ''; active = message.state.active === true; dirty = false;
      resourceCatalog = message.state.resourceCatalog || resourceCatalog; renderAll();
    } else if (message?.kind === 'actionComplete') {
      if (message.command === pendingOperation && message.command !== 'refreshProfile') setPendingOperation('');
      if (message.command === 'captureConfiguration' && message.result?.settings) {
        profile.configuration = { settings: message.result.settings }; dirty = true; renderAll();
        setStatus('Current non-secret settings added to this profile. Save the profile to keep them.');
      } else if (['saveProfile', 'loadProfile', 'activateProfile'].includes(message.command) && message.result?.ok) {
        dirty = false;
        draftId = '';
        if (message.result.profile) profile = message.result.profile;
        if (message.result.sourcePath) sourcePath = message.result.sourcePath;
        active = message.command === 'activateProfile';
        renderAll();
      } else if (message.command === 'importAgentPackage' && message.result?.ok) {
        profile = message.result.profile; sourcePath = message.result.sourcePath || ''; active = false; draftId = ''; dirty = false; renderAll();
        setStatus(`Imported ${message.result.importedFormat.toUpperCase()} profile · review and save to keep these changes.`);
      } else if (message.command === 'exportAgentPackage' && message.result?.ok) {
        setStatus(`Exported ${message.result.format.toUpperCase()} profile with ${message.result.sections.length} selected sections to ${message.result.sourcePath}.`);
      } else if (['saveProfile', 'loadProfile', 'activateProfile', 'importAgentPackage', 'exportAgentPackage'].includes(message.command) && message.result?.cancelled) {
        setStatus(`${message.command === 'loadProfile' ? 'Load' : message.command === 'activateProfile' ? 'Activation' : 'Save'} canceled. Your profile edits are still open.`);
      } else if (message.command === 'applyConfiguration' && message.result?.applied !== undefined) {
        setStatus(`Applied ${message.result.applied} settings. Permission grants and approval controls were not changed.`);
      } else if (message.command === 'applyConfiguration' && message.result?.cancelled) {
        setStatus('Applying profile settings canceled.');
      }
    } else if (message?.kind === 'error') {
      if (message.command === pendingOperation || !message.command && pendingOperation === 'refreshProfile') setPendingOperation('');
      setStatus(message.text || 'The profile action failed.', true);
    }
  });
  vscode.postMessage({ command: 'ready' });
})();
