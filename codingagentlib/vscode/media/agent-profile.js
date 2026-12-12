(() => {
  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  let profile = null, sourcePath = '', active = false, dirty = false;
  let resourceCatalog = { skills: [], workflows: [], agents: [], tools: [] };
  let draftId = '';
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
    else { element.type = 'text'; element.maxLength = options.max || 2000; }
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
      });
      const grid = node('div', 'card-grid'); render(grid, item); element.append(grid); container.append(element);
    });
  }
  function renderResources() {
    const root = $('profile-resources');
    if (!root || !profile) return;
    root.replaceChildren();
    for (const [category, label] of [['skills', 'Skills'], ['workflows', 'Workflows'], ['agents', 'Agent personas'], ['tools', 'Tools']]) {
      const group = node('section', 'resource-group');
      group.append(node('h3', '', label));
      const selected = new Set(profile.resources?.[category] || []);
      const available = Array.isArray(resourceCatalog[category]) ? resourceCatalog[category] : [];
      const choices = [...available];
      for (const id of selected) if (!choices.some(item => item.id.toLocaleLowerCase() === id.toLocaleLowerCase())) {
        choices.push({ id, title: id, description: 'Unavailable or disabled in the current resource catalog.', unavailable: true });
      }
      if (!choices.length) group.append(node('p', 'muted', `No ${label.toLocaleLowerCase()} are available in this workspace.`));
      for (const item of choices) {
        const checked = [...selected].some(id => id.toLocaleLowerCase() === item.id.toLocaleLowerCase());
        const option = node('label', 'resource-option');
        const input = node('input'); input.type = 'checkbox'; input.checked = checked;
        input.dataset.category = category; input.dataset.resourceId = item.id;
        input.disabled = item.unavailable === true && !checked;
        const text = node('span'); text.append(node('span', '', item.title || item.id));
        const detail = [item.source, item.description].filter(Boolean).join(' · ');
        if (detail) text.append(node('span', 'resource-description', detail));
        option.append(input, text); group.append(option);
      }
      root.append(group);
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
      grid.append(field('Concept ID', 'id', item.id), field('Preferred term', 'preferred', item.preferred));
      grid.append(field('Aliases · comma separated', 'aliases', (item.aliases || []).join(', '), { wide: true }), field('Definition', 'definition', item.definition, { wide: true, multiline: true }));
    }, index => profile.ontology.terms.splice(index, 1));
    renderRows($('stages'), profile.workflow.stages, 'Stage', 'No stages yet. Add the stages your work usually passes through.', (grid, item) => {
      grid.append(field('Stage ID', 'id', item.id), field('Stage name', 'name', item.name));
      grid.append(field('Intent', 'intent', item.intent, { wide: true, multiline: true }), field('Completion evidence', 'completionEvidence', item.completionEvidence, { wide: true, multiline: true }));
    }, index => profile.workflow.stages.splice(index, 1));
    renderRows($('transitions'), profile.workflow.transitions, 'Transition', 'No transitions yet. Add a condition to describe when work can move between stages.', (grid, item) => {
      grid.append(field('From stage ID', 'from', item.from), field('To stage ID', 'to', item.to));
      grid.append(field('Condition', 'when', item.when, { wide: true, multiline: true }));
    }, index => profile.workflow.transitions.splice(index, 1));
    renderRows($('constraints'), profile.constraints, 'Constraint', 'No constraints yet. Add rules or preferences to guide the harness.', (grid, item) => {
      grid.append(field('Constraint ID', 'id', item.id), selectField('Strength', 'strength', item.strength || 'must', [['must', 'Must'], ['should', 'Should']]));
      grid.append(field('Applies to', 'scope', item.scope || 'all work'), field('Rule', 'rule', item.rule, { wide: true, multiline: true }));
      grid.append(field('Rationale', 'rationale', item.rationale, { wide: true, multiline: true }));
    }, index => profile.constraints.splice(index, 1));
    const included = Object.keys(profile.configuration?.settings || {}).length;
    $('config-summary').textContent = included ? `${included} non-secret settings are included. Loading the profile does not apply them.` : 'This profile does not include a settings snapshot.';
    $('apply-config').hidden = !included;
    $('remove-config').hidden = !included;
    $('status').textContent = (sourcePath ? `Loaded from ${sourcePath}` : active ? 'Active in this workspace' : 'Starter profile · save to activate') + (dirty ? ' · unsaved changes' : '');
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
  function markDirty() {
    if (!profile) return;
    dirty = true;
    $('status').textContent = (sourcePath ? `Loaded from ${sourcePath}` : active ? 'Active in this workspace' : 'Starter profile') + ' · unsaved changes';
  }
  function setStatus(message, error = false) {
    $('status').textContent = message;
    $('status').classList.toggle('error', error);
  }
  function send(command, extra = {}) { vscode.postMessage({ command, ...extra }); }

  for (const id of ['profile-name', 'profile-id', 'profile-description', 'workflow-name', 'workflow-description']) $(id).addEventListener('input', markDirty);
  for (const id of ['run-default-edits', 'run-default-commands', 'worktree-backend']) $(id).addEventListener('change', markDirty);
  $('profile-resources').addEventListener('change', event => {
    const input = event.target;
    const category = input?.dataset?.category, id = input?.dataset?.resourceId;
    if (!['skills', 'workflows', 'agents', 'tools'].includes(category) || !id) return;
    const selected = new Set(profile.resources[category]);
    if (input.checked) selected.add(id);
    else for (const prior of selected) if (prior.toLocaleLowerCase() === id.toLocaleLowerCase()) selected.delete(prior);
    const limit = { skills: 8, workflows: 8, agents: 4, tools: 20 }[category];
    if (selected.size > limit) { input.checked = false; setStatus(`Profiles can select at most ${limit} ${category}.`, true); return; }
    profile.resources[category] = [...selected]; renderResources(); markDirty();
  });
  for (const id of ['terms', 'stages', 'transitions', 'constraints']) $(id).addEventListener('input', markDirty);
  for (const id of ['terms', 'stages', 'transitions', 'constraints']) $(id).addEventListener('change', markDirty);
  $('refresh').addEventListener('click', () => send('refreshProfile'));
  $('new-profile').addEventListener('click', () => {
    if (dirty && !confirm('Discard unsaved profile edits?')) return;
    profile = { format: 'rabbithole-agent-profile/v1', id: 'new-profile', name: 'New agent profile', description: '', runDefaults: { allowEdits: true, allowCommands: true }, worktreeManagement: { backend: 'inherit' }, ontology: { terms: [] }, workflow: { name: '', description: '', stages: [], transitions: [] }, constraints: [], resources: { skills: [], workflows: [], agents: [], tools: [] } };
    sourcePath = ''; active = false; draftId = ''; dirty = true; renderAll(); setStatus('New profile draft. Save it to a JSON file.');
  });
  $('load-profile').addEventListener('click', () => send('loadProfile'));
  $('save-profile').addEventListener('click', () => send('saveProfile', { profile: collect(), saveAs: false }));
  $('save-profile-as').addEventListener('click', () => send('saveProfile', { profile: collect(), saveAs: true }));
  $('add-term').addEventListener('click', () => { profile = collect(); profile.ontology.terms.push({ id: `concept-${profile.ontology.terms.length + 1}`, preferred: '', aliases: [], definition: '' }); renderAll(); markDirty(); });
  $('add-stage').addEventListener('click', () => { profile = collect(); profile.workflow.stages.push({ id: `stage-${profile.workflow.stages.length + 1}`, name: '', intent: '', completionEvidence: '' }); renderAll(); markDirty(); });
  $('add-transition').addEventListener('click', () => { profile = collect(); const stages = profile.workflow.stages; profile.workflow.transitions.push({ from: stages[0]?.id || '', to: stages[1]?.id || '', when: '' }); renderAll(); markDirty(); });
  $('add-constraint').addEventListener('click', () => { profile = collect(); profile.constraints.push({ id: `constraint-${profile.constraints.length + 1}`, strength: 'must', scope: 'all work', rule: '', rationale: '' }); renderAll(); markDirty(); });
  $('capture-config').addEventListener('click', () => { profile = collect(); send('captureConfiguration'); });
  $('remove-config').addEventListener('click', () => { profile = collect(); delete profile.configuration; renderAll(); markDirty(); });
  $('apply-config').addEventListener('click', () => send('applyConfiguration', { profile: collect() }));

  window.addEventListener('message', event => {
    const message = event.data;
    if (message?.kind === 'state') {
      const generated = message.state?.draft;
      if (generated?.profile && generated.id !== draftId) {
        if (dirty && !confirm('Discard unsaved profile edits and open the AI generated draft?')) return;
        profile = generated.profile; sourcePath = ''; active = false; draftId = generated.id; dirty = true;
        resourceCatalog = message.state.resourceCatalog || resourceCatalog; renderAll();
        setStatus('AI generated draft · review and save it to activate this profile.');
        send('acceptGeneratedProfileDraft', { draftId });
        return;
      }
      if (generated?.profile && generated.id === draftId) return;
      if (dirty && !confirm('Discard unsaved profile edits and reload the active profile?')) return;
      profile = message.state.profile; sourcePath = message.state.sourcePath || ''; active = message.state.active === true; dirty = false;
      resourceCatalog = message.state.resourceCatalog || resourceCatalog; renderAll();
    } else if (message?.kind === 'actionComplete') {
      if (message.command === 'captureConfiguration' && message.result?.settings) {
        profile.configuration = { settings: message.result.settings }; dirty = true; renderAll();
        setStatus('Current non-secret settings added to this profile. Save the profile to keep them.');
      } else if (['saveProfile', 'loadProfile'].includes(message.command) && message.result?.ok) {
        dirty = false;
        draftId = '';
        if (message.result.profile) profile = message.result.profile;
        if (message.result.sourcePath) sourcePath = message.result.sourcePath;
        renderAll();
      } else if (message.command === 'applyConfiguration' && message.result?.applied !== undefined) {
        setStatus(`Applied ${message.result.applied} settings. Permission grants and approval controls were not changed.`);
      }
    } else if (message?.kind === 'error') setStatus(message.text || 'The profile action failed.', true);
  });
  vscode.postMessage({ command: 'ready' });
})();
