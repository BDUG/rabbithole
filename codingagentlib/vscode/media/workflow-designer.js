(() => {
  'use strict';

  const vscode = acquireVsCodeApi();
  const $ = id => document.getElementById(id);
  const kinds = ['agent', 'skill', 'tool', 'reviewer'];
  const failureModes = ['stop', 'continue', 'retry'];
  const MAX_WORKFLOW_STEPS = 100;
  const templates = {
    'implement-verify-review': {
      id: 'implement-verify-review', name: 'Implement, verify and review',
      description: 'Plan, implement changes, run verification, and review the result.', inputs: {},
      nodes: [
        { id: 'plan', kind: 'agent', ref: 'planner', label: 'Plan changes', args: {}, dependsOn: [] },
        { id: 'implement', kind: 'agent', ref: 'implementer', label: 'Implement solution', args: {}, dependsOn: ['plan'] },
        { id: 'verify', kind: 'tool', ref: 'run_command', label: 'Run verification', args: {}, dependsOn: ['implement'] },
        { id: 'review', kind: 'reviewer', ref: 'parallel-reviewer', label: 'Review changes', args: {}, dependsOn: ['verify'] },
      ],
    },
    'parallel-audit': {
      id: 'parallel-audit', name: 'Parallel security and quality audit',
      description: 'Run independent checks in parallel, then synthesize their findings.', inputs: {},
      nodes: [
        { id: 'security', kind: 'skill', ref: 'security-audit', label: 'Security audit', args: {}, dependsOn: [] },
        { id: 'quality', kind: 'tool', ref: 'read_file', label: 'Inspect target files', args: {}, dependsOn: [] },
        { id: 'synthesize', kind: 'reviewer', ref: 'parallel-reviewer', label: 'Synthesize findings', args: {}, dependsOn: ['security', 'quality'] },
      ],
    },
  };

  let state = null;
  let records = [];
  let workflow = null;
  let editorView = 'table';
  let origin = null;
  let selectedNodeId = '';
  let dirty = false;
  let inputError = '';
  let pendingSelection = null;
  let loadPending = false;
  let savePending = false;
  let deletePending = false;
  let publishPending = false;

  function post(command, fields = {}) { vscode.postMessage({ command, ...fields }); }
  function setStatus(text, error = false) {
    $('status').textContent = text;
    $('status').classList.toggle('is-error', error);
  }
  function clone(value) { return JSON.parse(JSON.stringify(value)); }
  function hashString(value) {
    let hash = 2166136261;
    for (const char of String(value)) { hash ^= char.charCodeAt(0); hash = Math.imul(hash, 16777619); }
    return (hash >>> 0).toString(16).padStart(8, '0');
  }
  function nextN8nNodeId() {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64; bytes[8] = (bytes[8] & 63) | 128;
    const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  }
  function isN8nWorkflow(value) {
    return !!value && typeof value === 'object' && !Array.isArray(value)
      && (value.format === 'n8n-workflow/v1'
        || Array.isArray(value.nodes) && value.nodes.length > 0
          && value.nodes.every(node => node && typeof node === 'object' && typeof node.name === 'string' && typeof node.type === 'string' && node.kind === undefined)
          && value.connections && typeof value.connections === 'object' && !Array.isArray(value.connections));
  }
  function checkPlainJson(value, depth = 0) {
    if (depth > 20) throw Error('Workflow JSON is nested too deeply.');
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
    if (typeof value === 'number' && Number.isFinite(value)) return;
    if (Array.isArray(value)) { value.forEach(item => checkPlainJson(item, depth + 1)); return; }
    if (!value || typeof value !== 'object') throw Error('Workflow JSON must contain plain JSON values.');
    for (const [key, item] of Object.entries(value)) {
      if (['__proto__', 'prototype', 'constructor'].includes(key)) throw Error('Workflow JSON contains a prohibited property.');
      checkPlainJson(item, depth + 1);
    }
  }
  function graphN8nWorkflow(value) {
    checkPlainJson(value);
    if (!Array.isArray(value.nodes) || value.nodes.length < 1 || value.nodes.length > MAX_WORKFLOW_STEPS || !value.connections || typeof value.connections !== 'object' || Array.isArray(value.connections)) throw Error(`An n8n workflow needs a nodes array of at most ${MAX_WORKFLOW_STEPS} steps and a connections object.`);
    const names = new Set(), nodeIds = new Set();
    for (const [index, node] of value.nodes.entries()) {
      if (!node || typeof node !== 'object' || Array.isArray(node) || typeof node.name !== 'string' || !node.name.trim() || node.name.length > 120 || typeof node.type !== 'string' || !node.type.trim() || node.type.length > 200 || !node.parameters || typeof node.parameters !== 'object' || Array.isArray(node.parameters)) throw Error(`n8n node ${index + 1} needs a name, type and parameters object.`);
      if (names.has(node.name)) throw Error(`n8n node name “${node.name}” is duplicated.`);
      names.add(node.name);
      if (node.id !== undefined) { if (typeof node.id !== 'string' || !node.id || nodeIds.has(node.id)) throw Error(`n8n node ${index + 1} has an invalid or duplicate ID.`); nodeIds.add(node.id); }
      if (node.position !== undefined && (!Array.isArray(node.position) || node.position.length !== 2 || node.position.some(item => typeof item !== 'number' || !Number.isFinite(item)))) throw Error(`n8n node “${node.name}” has an invalid position.`);
    }
    const nodes = value.nodes.map(node => ({
      id: String(node.id || nextN8nNodeId()), kind: 'tool', ref: node.type,
      label: node.name, args: clone(node.parameters), dependsOn: [],
      _engineData: Object.fromEntries(Object.entries(node).filter(([key]) => !['type', 'parameters'].includes(key))),
    }));
    const idByName = new Map(value.nodes.map((node, index) => [node.name, nodes[index].id]));
    for (const [source, outputs] of Object.entries(value.connections)) {
      if (!names.has(source) || !outputs || typeof outputs !== 'object' || Array.isArray(outputs)) throw Error(`n8n connections refer to an unknown source node “${source}”.`);
      for (const [kind, ports] of Object.entries(outputs)) {
        if (!/^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(kind) || !Array.isArray(ports) || ports.length > 64) throw Error(`n8n connections for “${source}” are invalid.`);
        for (const port of ports) {
          if (!Array.isArray(port) || port.length > 128) throw Error(`n8n output connections for “${source}” are invalid.`);
          for (const edge of port) {
            if (!edge || typeof edge !== 'object' || Array.isArray(edge) || !names.has(edge.node) || typeof edge.type !== 'string' || !Number.isInteger(edge.index) || edge.index < 0 || edge.index > 63) throw Error(`n8n connection from “${source}” points to an invalid node.`);
            const target = nodes.find(item => item.id === idByName.get(edge.node));
            const sourceId = idByName.get(source);
            if (target && sourceId && !target.dependsOn.includes(sourceId)) target.dependsOn.push(sourceId);
          }
        }
      }
    }
    const id = String(value.resourceId || (value.format === 'n8n-workflow/v1' ? value.id : `n8n-workflow-${hashString(value.id || value.name || Date.now())}`) || `n8n-workflow-${Date.now().toString(36)}`);
    if (!/^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/.test(id)) throw Error('n8n resource ID must use letters, numbers, dots, underscores or hyphens.');
    return {
      engine: 'n8n', id, name: String(value.name || 'n8n workflow'), description: String(value.description || ''), inputs: {}, nodes,
      remoteId: String(value.format === 'n8n-workflow/v1' ? value.n8nRemoteId || '' : value.id && /^[a-z0-9-]{8,100}$/i.test(value.id) ? value.id : ''),
      engineMetadata: Object.fromEntries(Object.entries(value).filter(([key]) => !['id', 'resourceId', 'n8nRemoteId', 'name', 'description', 'nodes', 'connections', 'format'].includes(key))),
      engineConnections: clone(value.connections), connectionsDirty: false,
    };
  }
  function n8nConnections() {
    if (!workflow.connectionsDirty && workflow.engineConnections && typeof workflow.engineConnections === 'object') {
      const byOriginalName = new Map(workflow.nodes.filter(node => typeof node._engineData?.name === 'string').map(node => [node._engineData.name, node]));
      const nameById = new Map(workflow.nodes.map(node => [node.id, String(node.label || node.ref || node.id)]));
      const result = {};
      for (const [source, outputs] of Object.entries(workflow.engineConnections)) {
        const sourceNode = byOriginalName.get(source);
        if (!sourceNode) continue;
        const mapped = {};
        for (const [type, ports] of Object.entries(outputs || {})) {
          mapped[type] = (ports || []).map(port => (port || []).filter(edge => byOriginalName.has(edge.node)).map(edge => ({
            ...clone(edge), node: nameById.get(byOriginalName.get(edge.node).id),
          })));
        }
        result[String(sourceNode.label || sourceNode.ref || sourceNode.id)] = mapped;
      }
      return result;
    }
    const names = new Map(workflow.nodes.map(node => [node.id, String(node.label || node.ref || node.id)]));
    const connections = {};
    for (const target of workflow.nodes) for (const sourceId of target.dependsOn || []) {
      const sourceName = names.get(sourceId), targetName = names.get(target.id);
      if (!sourceName || !targetName) continue;
      if (!connections[sourceName]) connections[sourceName] = { main: [[]] };
      connections[sourceName].main[0].push({ node: targetName, type: 'main', index: 0 });
    }
    return connections;
  }
  function n8nJson({ resource = false, includeRemoteId = true } = {}) {
    const nodes = workflow.nodes.map(node => ({
      ...(node._engineData && typeof node._engineData === 'object' ? clone(node._engineData) : {}),
      id: String(node._engineData?.id || node.id), name: String(node.label || node.ref || node.id), type: String(node.ref || ''), parameters: clone(node.args || {}),
    }));
    const raw = {
      ...(workflow.engineMetadata && typeof workflow.engineMetadata === 'object' ? clone(workflow.engineMetadata) : {}),
      name: String(workflow.name || 'n8n workflow'), nodes, connections: n8nConnections(),
      description: String(workflow.description || ''),
      settings: workflow.engineMetadata?.settings && typeof workflow.engineMetadata.settings === 'object' ? clone(workflow.engineMetadata.settings) : {},
    };
    if (includeRemoteId && workflow.remoteId) raw.id = String(workflow.remoteId);
    if (resource) { raw.format = 'n8n-workflow/v1'; raw.resourceId = String(workflow.id); raw.id = String(workflow.id); raw.n8nRemoteId = String(workflow.remoteId || ''); }
    checkPlainJson(raw);
    if (new TextEncoder().encode(JSON.stringify(raw)).length > 65536) throw Error('Workflow JSON must stay within 64 KiB.');
    return raw;
  }
  function complexN8nConnections() {
    const connections = workflow?.engineConnections || {};
    for (const outputs of Object.values(connections)) {
      if (!outputs || typeof outputs !== 'object' || Array.isArray(outputs)) return true;
      if (Object.keys(outputs).some(type => type !== 'main')) return true;
      const ports = outputs.main;
      if (ports !== undefined && (!Array.isArray(ports) || ports.length > 1 || ports.some(port => !Array.isArray(port) || port.some(edge => edge.type !== 'main' || edge.index !== 0)))) return true;
    }
    return false;
  }
  function cleanWorkflow(value) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Expected a workflow JSON object.');
    if (value.engine === 'n8n') {
      if (!Array.isArray(value.nodes) || !value.nodes.every(node => node && typeof node.id === 'string' && typeof node.label === 'string' && typeof node.ref === 'string' && node.kind === 'tool' && node.args && typeof node.args === 'object' && !Array.isArray(node.args) && Array.isArray(node.dependsOn))) throw Error('n8n workflow editor data is invalid.');
      return clone(value);
    }
    if (isN8nWorkflow(value)) return graphN8nWorkflow(value);
    if (value.format !== undefined && value.format !== 'suite-tool-workflow/v2') throw Error('This file uses another workflow format. Its contents remain inert; recreate the steps in the native designer.');
    if (value.format === 'suite-tool-workflow/v2' && !Array.isArray(value.steps)) throw Error('suite-tool-workflow/v2 workflows need a steps array.');
    if (value.inputs !== undefined && (!value.inputs || typeof value.inputs !== 'object' || Array.isArray(value.inputs))) throw Error('Workflow inputs must be a JSON object.');
    if (Array.isArray(value.nodes)) {
      if (value.nodes.some(node => !node || typeof node !== 'object' || Array.isArray(node) || typeof node.id !== 'string' || !kinds.includes(node.kind) || !String(node.ref || '').trim() || node.args !== undefined && (!node.args || typeof node.args !== 'object' || Array.isArray(node.args)) || node.dependsOn !== undefined && (!Array.isArray(node.dependsOn) || node.dependsOn.some(id => typeof id !== 'string')) || node.onFailure !== undefined && !failureModes.includes(node.onFailure) || node.timeoutMs !== undefined && (!Number.isInteger(node.timeoutMs) || node.timeoutMs < 1 || node.timeoutMs > 600000) || node.condition !== undefined && typeof node.condition !== 'string')) throw Error('Native workflow nodes need a supported type, target and valid settings.');
      return {
        id: String(value.id || 'visual-workflow'), name: String(value.name || value.id || 'Visual workflow'),
        description: String(value.description || ''), inputs: value.inputs || {},
        nodes: value.nodes.map(node => ({ ...node, args: node.args && typeof node.args === 'object' && !Array.isArray(node.args) ? clone(node.args) : {}, dependsOn: Array.isArray(node.dependsOn) ? [...node.dependsOn] : [] })),
      };
    }
    if (!Array.isArray(value.steps)) throw Error('A native workflow must contain a nodes or steps array.');
    if (value.steps.some(step => !step || typeof step !== 'object' || Array.isArray(step) || !kinds.includes(step.kind) || !String(step.ref || step.tool || '').trim() || step.args !== undefined && (!step.args || typeof step.args !== 'object' || Array.isArray(step.args)) || step.dependsOn !== undefined && (!Array.isArray(step.dependsOn) || step.dependsOn.some(id => typeof id !== 'string')) || step.onFailure !== undefined && !failureModes.includes(step.onFailure) || step.timeoutMs !== undefined && (!Number.isInteger(step.timeoutMs) || step.timeoutMs < 1 || step.timeoutMs > 600000) || step.condition !== undefined && typeof step.condition !== 'string')) throw Error('Native workflow steps need a supported type, target and valid settings.');
    return {
      id: String(value.id || 'visual-workflow'), name: String(value.name || value.id || 'Visual workflow'),
      description: String(value.description || ''), inputs: value.inputs || {},
      nodes: value.steps.map((step, index) => ({
        id: String(step.id || `step-${index + 1}`), kind: step.kind,
        ref: String(step.ref || step.tool || ''), label: String(step.label || step.ref || step.tool || `Step ${index + 1}`),
        args: step.args && typeof step.args === 'object' && !Array.isArray(step.args) ? clone(step.args) : {},
        dependsOn: Array.isArray(step.dependsOn) ? [...step.dependsOn] : [],
        ...(step.onFailure ? { onFailure: step.onFailure } : {}), ...(step.timeoutMs ? { timeoutMs: step.timeoutMs } : {}),
        ...(step.condition ? { condition: step.condition } : {}),
      })),
    };
  }
  function workflowKey(item) { return item.source === 'global' ? `global:${item.id}` : item.path ? `workspace:${item.path}` : `${item.source || 'resource'}:${item.id}`; }
  function workflowRecordsFrom(nextState) {
    const items = nextState?.catalog?.workflows || [];
    return items.filter(item => item && item.visual === true && typeof item.content === 'string');
  }
  function renderWorkflowPicker() {
    const picker = $('workflow-picker');
    picker.replaceChildren();
    const blank = document.createElement('option'); blank.value = ''; blank.textContent = 'Choose a saved workflow…'; picker.append(blank);
    for (const item of records) {
      const option = document.createElement('option');
      option.value = workflowKey(item);
      option.textContent = `${item.title || item.id} · ${item.source === 'global' ? 'Global' : item.source === 'workspace' ? 'Workspace' : 'Native'}`;
      picker.append(option);
    }
    const activeRecord = records.find(item => origin && (origin.source === 'global' && item.source === 'global' && item.id === origin.globalId || origin.source === 'workspace' && item.path === origin.path));
    picker.value = activeRecord ? workflowKey(activeRecord) : '';
  }
  function targetOptions(kind) {
    const catalog = state?.catalog || {};
    const source = kind === 'tool' ? catalog.tools : kind === 'agent' ? catalog.agents : kind === 'skill' ? catalog.skills : [];
    const values = (source || []).filter(item => item && !item.disabled).map(item => ({ value: String(item.id || item.name || ''), label: String(item.title || item.name || item.id || '') })).filter(item => item.value);
    if (kind === 'reviewer') values.push({ value: 'parallel-reviewer', label: 'Parallel reviewer' });
    return [...new Map(values.map(item => [item.value, item])).values()];
  }
  function renderTargets() {
    const kind = $('new-node-kind').value;
    const list = $('workflow-targets');
    list.replaceChildren();
    for (const item of workflow?.engine === 'n8n' ? [] : targetOptions(kind)) {
      const option = document.createElement('option'); option.value = item.value; option.label = item.label; list.append(option);
    }
    const input = $('new-node-ref');
    input.setAttribute('list', workflow?.engine === 'n8n' ? '' : 'workflow-targets');
    if (!input.value.trim()) input.value = workflow?.engine === 'n8n' ? '' : targetOptions(kind)[0]?.value || (kind === 'reviewer' ? 'parallel-reviewer' : '');
  }
  function newWorkflow(name = 'New workflow') {
    workflow = { id: `workflow-${Date.now().toString(36)}`, name, description: '', inputs: {}, nodes: [] };
    origin = null;
    selectedNodeId = '';
    dirty = true;
    inputError = '';
    savePending = false;
    loadPending = false;
    deletePending = false;
    publishPending = false;
    editorView = 'table';
    updateSaveLock();
    $('designer').hidden = false;
    syncFields();
    setStatus('New workflow draft. Add steps and save it to the global library.');
  }
  function newN8nWorkflow() {
    const stamp = Date.now().toString(36);
    const triggerId = nextN8nNodeId();
    workflow = {
      engine: 'n8n', id: `n8n-workflow-${stamp}`, name: 'New n8n workflow', description: '', inputs: {},
      nodes: [
        { id: triggerId, kind: 'tool', ref: 'n8n-nodes-base.manualTrigger', label: 'When manually executed', args: {}, dependsOn: [], _engineData: { id: triggerId, name: 'When manually executed', typeVersion: 1, position: [240, 300] } },
      ], remoteId: '', engineMetadata: { settings: {} },
      engineConnections: {}, connectionsDirty: false,
    };
    origin = null; selectedNodeId = triggerId; dirty = true; inputError = ''; loadPending = false; savePending = false; deletePending = false; publishPending = false; editorView = 'table';
    updateSaveLock();
    $('designer').hidden = false;
    syncFields();
    setStatus('New n8n workflow draft. Edit in the table or graph, then save locally or publish an inactive draft to n8n.');
  }
  function applyWorkflow(raw, nextOrigin = null) {
    workflow = cleanWorkflow(raw);
    origin = nextOrigin;
    editorView = 'table';
    selectedNodeId = workflow.nodes[0]?.id || '';
    dirty = false;
    inputError = '';
    loadPending = false;
    savePending = false;
    deletePending = false;
    publishPending = false;
    updateSaveLock();
    $('designer').hidden = false;
    syncFields();
    setStatus(`Loaded “${workflow.name}”. Definitions are saved as inert resources; loading never runs a workflow.`);
  }
  function syncFields() {
    if (!workflow) return;
    const nativeN8n = workflow.engine === 'n8n';
    $('designer-eyebrow').textContent = nativeN8n ? 'AGENT RESOURCES · N8N WORKFLOW' : 'AGENT RESOURCES · NATIVE WORKFLOWS';
    $('designer-intro').textContent = nativeN8n
      ? 'Create or edit n8n-native workflow JSON. Saving keeps a local definition; publishing sends it to your n8n API, with activation as a separate explicit choice.'
      : 'Build reusable agent, skill, tool and review workflows. Saved definitions stay inert until a coding agent explicitly uses them.';
    $('workflow-name').value = workflow.name || '';
    $('workflow-id').value = workflow.id || '';
    $('workflow-id').readOnly = origin?.source === 'global' || origin?.source === 'workspace';
    $('workflow-description').value = workflow.description || '';
    $('workflow-inputs').value = JSON.stringify(workflow.inputs || {}, null, 2);
    $('workflow-inputs').closest('label').hidden = nativeN8n;
    $('new-node-kind').closest('label').hidden = nativeN8n;
    $('new-node-ref').value = '';
    $('new-node-ref').placeholder = nativeN8n ? 'n8n node type' : 'Choose or enter a target';
    $('new-node-ref').setAttribute('list', nativeN8n ? '' : 'workflow-targets');
    $('view-note').textContent = nativeN8n
      ? complexN8nConnections() ? 'The graph summarizes prerequisites. Branch and output connections are preserved; their dependency editing is disabled.' : 'The table and graph edit the same n8n nodes and simple main connections.'
      : 'The table and graph edit the same workflow.';
    $('save-workflow').textContent = origin?.source === 'workspace' ? 'Save project workflow' : 'Save globally';
    $('delete-workflow').hidden = !(origin?.source === 'global' || origin?.source === 'workspace' && origin.path);
    $('new-n8n-workflow').hidden = nativeN8n;
    $('publish-n8n-workflow').hidden = !nativeN8n;
    $('run-relay-workflow').hidden = nativeN8n;
    $('draft-workflow').disabled = nativeN8n;
    $('draft-workflow').title = nativeN8n ? 'Prompt drafting is available for native Suite workflows.' : '';
    renderTargets();
    renderWorkflowPicker();
    renderViewMode();
    renderTable();
    renderGraph();
    renderInspector();
    renderValidation();
  }
  function renderViewMode() {
    $('table-panel').hidden = editorView !== 'table';
    $('graph-panel').hidden = editorView !== 'graph';
    $('view-table').setAttribute('aria-pressed', String(editorView === 'table'));
    $('view-graph').setAttribute('aria-pressed', String(editorView === 'graph'));
  }
  function selectNode(id) {
    selectedNodeId = id;
    for (const row of document.querySelectorAll('#workflow-rows tr[data-node-id]')) {
      const selected = row.dataset.nodeId === id;
      row.classList.toggle('is-selected', selected);
      row.querySelector('.row-select')?.setAttribute('aria-pressed', String(selected));
    }
    for (const button of document.querySelectorAll('#graph-nodes .graph-node[data-node-id]')) {
      button.setAttribute('aria-pressed', String(button.dataset.nodeId === id));
    }
    renderInspector();
    renderValidation();
  }
  function renderTable() {
    const body = $('workflow-rows');
    if (!body) return;
    body.replaceChildren();
    for (const [index, node] of (workflow?.nodes || []).entries()) {
      const row = document.createElement('tr');
      row.dataset.nodeId = node.id;
      row.classList.toggle('is-selected', node.id === selectedNodeId);
      row.addEventListener('click', event => { if (event.target.closest('input,select,button')) return; selectNode(node.id); });
      const selectCell = document.createElement('td');
      const select = document.createElement('button'); select.type = 'button'; select.className = 'row-select'; select.textContent = `Step ${index + 1}`; select.setAttribute('aria-pressed', String(node.id === selectedNodeId));
      select.onclick = () => selectNode(node.id);
      selectCell.append(select);
      const idCell = document.createElement('td');
      const id = document.createElement('input'); id.value = node.id; id.maxLength = 100; id.readOnly = workflow.engine === 'n8n'; id.setAttribute('aria-label', `ID for step ${index + 1}`);
      id.addEventListener('change', () => {
        const nextId = id.value.trim();
        if (!nextId || nextId === node.id) { id.value = node.id; return; }
        if (workflow.nodes.some(item => item !== node && item.id === nextId)) { id.value = node.id; setStatus(`Step ID “${nextId}” already exists.`, true); return; }
        const previousId = node.id;
        node.id = nextId;
        for (const item of workflow.nodes) {
          item.dependsOn = (item.dependsOn || []).map(dep => dep === previousId ? nextId : dep);
        }
        if (selectedNodeId === previousId) selectedNodeId = nextId;
        id.value = nextId;
        row.dataset.nodeId = nextId;
        for (const input of document.querySelectorAll('#workflow-rows input[aria-label^="Dependencies for step"]')) {
          const item = workflow.nodes.find(candidate => candidate.id === input.closest('tr')?.dataset.nodeId);
          if (item) input.value = (item.dependsOn || []).join(', ');
        }
        setDirty(); renderGraph(); renderInspector();
      });
      idCell.append(id);
      const labelCell = document.createElement('td');
      const label = document.createElement('input'); label.value = node.label || ''; label.maxLength = 120; label.setAttribute('aria-label', `Label for step ${index + 1}`);
      label.addEventListener('input', () => { node.label = label.value; setDirty(); });
      label.addEventListener('change', () => { renderGraph(); renderInspector(); }); labelCell.append(label);
      const kindCell = document.createElement('td');
      if (workflow.engine === 'n8n') {
        const type = document.createElement('input'); type.value = node.ref || ''; type.maxLength = 200; type.setAttribute('aria-label', `n8n node type for step ${index + 1}`);
        type.addEventListener('input', () => { node.ref = type.value; setDirty(); });
        type.addEventListener('change', () => { renderGraph(); renderInspector(); }); kindCell.append(type);
      } else {
        const kind = document.createElement('select'); kind.setAttribute('aria-label', `Type for step ${index + 1}`);
        for (const value of kinds) { const option = document.createElement('option'); option.value = value; option.textContent = value; kind.append(option); }
        kind.value = node.kind;
        kind.addEventListener('change', () => { node.kind = kind.value; setDirty(); renderGraph(); renderInspector(); }); kindCell.append(kind);
      }
      const refCell = document.createElement('td');
      const ref = document.createElement('input'); ref.value = workflow.engine === 'n8n' ? JSON.stringify(node.args || {}) : node.ref || ''; ref.maxLength = workflow.engine === 'n8n' ? 2000 : 200; ref.setAttribute('aria-label', `${workflow.engine === 'n8n' ? 'Parameters JSON' : 'Target'} for step ${index + 1}`);
      if (workflow.engine === 'n8n') { ref.readOnly = true; ref.title = 'Edit parameters in the selected step inspector.'; }
      else { ref.addEventListener('input', () => { node.ref = ref.value; setDirty(); }); ref.addEventListener('change', () => { renderGraph(); renderInspector(); }); }
      refCell.append(ref);
      const depsCell = document.createElement('td');
      const deps = document.createElement('input'); deps.value = (node.dependsOn || []).join(', '); deps.placeholder = 'Step IDs'; deps.setAttribute('aria-label', `Dependencies for step ${index + 1}, comma-separated step IDs`);
      const complexConnections = workflow.engine === 'n8n' && complexN8nConnections();
      deps.disabled = complexConnections;
      if (complexConnections) deps.title = 'This n8n workflow uses branch or output connections that the dependency table cannot safely rewrite.';
      deps.addEventListener('change', () => {
        const next = [...new Set(deps.value.split(',').map(value => value.trim()).filter(Boolean))];
        node.dependsOn = next;
        if (workflow.engine === 'n8n') workflow.connectionsDirty = true;
        deps.value = next.join(', ');
        setDirty(); renderGraph(); renderInspector();
      }); depsCell.append(deps);
      row.append(selectCell, idCell, labelCell, kindCell, refCell, depsCell);
      body.append(row);
    }
  }
  function setDirty() {
    dirty = true;
    renderValidation();
  }
  function report() {
    const errors = [];
    const warnings = [];
    if (!workflow || !Array.isArray(workflow.nodes)) return { errors: ['Workflow nodes are invalid.'], warnings, layers: [] };
    const idPattern = origin?.source === 'workspace' ? /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,99}$/ : /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,99}$/;
    if (!idPattern.test(String(workflow.id || ''))) errors.push(origin?.source === 'workspace' ? 'Project workflow IDs must use 1–100 letters, numbers, underscores or hyphens.' : 'Workflow ID must use 1–100 letters, numbers, dots, underscores or hyphens.');
    if (!String(workflow.name || '').trim()) errors.push('Workflow name is required.');
    if (inputError) errors.push(inputError);
    if (workflow.nodes.length > MAX_WORKFLOW_STEPS) errors.push(`A workflow can contain at most ${MAX_WORKFLOW_STEPS} steps.`);
    const ids = new Set();
    for (const node of workflow.nodes) {
      if (!node || typeof node !== 'object' || !String(node.id || '').trim()) { errors.push('Every step needs an ID.'); continue; }
      if (ids.has(node.id)) errors.push(`Duplicate step ID “${node.id}”.`);
      ids.add(node.id);
      if (!kinds.includes(node.kind)) errors.push(`Step “${node.label || node.id}” has an unsupported type.`);
      if (!String(node.ref || '').trim()) errors.push(`Step “${node.label || node.id}” needs a target.`);
      if (workflow.engine === 'n8n' && workflow.nodes.some(other => other !== node && other.label === node.label)) errors.push(`n8n node name “${node.label}” is duplicated.`);
      if (workflow.engine === 'n8n' && !String(node.label || '').trim()) errors.push(`n8n node “${node.id}” needs a name.`);
      if (!node.args || typeof node.args !== 'object' || Array.isArray(node.args)) errors.push(`Arguments for “${node.label || node.id}” must be a JSON object.`);
      if (node._argsError) errors.push(`Arguments for “${node.label || node.id}” are not valid JSON.`);
      if (node.onFailure !== undefined && !failureModes.includes(node.onFailure)) errors.push(`Step “${node.label || node.id}” has an invalid failure mode.`);
      if (node.timeoutMs !== undefined && (!Number.isInteger(node.timeoutMs) || node.timeoutMs < 1 || node.timeoutMs > 600000)) errors.push(`Timeout for “${node.label || node.id}” must be 1–600000 milliseconds.`);
      if (!Array.isArray(node.dependsOn)) errors.push(`Dependencies for “${node.label || node.id}” must be a list.`);
    }
    for (const node of workflow.nodes) {
      if (!node || !Array.isArray(node.dependsOn)) continue;
      for (const dep of node.dependsOn) {
        if (dep === node.id) errors.push(`Step “${node.label || node.id}” cannot depend on itself.`);
        else if (!ids.has(dep)) errors.push(`Step “${node.label || node.id}” depends on missing step “${dep}”.`);
      }
    }
    const pending = new Map(workflow.nodes.map(node => [node.id, new Set((node.dependsOn || []).filter(id => ids.has(id) && id !== node.id))]));
    const layers = [];
    let remaining = new Set(ids);
    while (remaining.size) {
      const ready = workflow.nodes.filter(node => remaining.has(node.id) && [...(pending.get(node.id) || [])].every(dep => !remaining.has(dep))).map(node => node.id);
      if (!ready.length) {
        if (workflow.engine === 'n8n') { layers.push([...remaining]); remaining.clear(); break; }
        errors.push('Workflow graph contains a dependency cycle.'); break;
      }
      layers.push(ready);
      for (const id of ready) remaining.delete(id);
    }
    try {
      if (workflow.engine === 'n8n') {
        const bytes = new TextEncoder().encode(JSON.stringify(n8nJson({ resource: true }))).length;
        if (bytes > 65536) errors.push('Workflow JSON must stay within 64 KiB.');
        if (!workflow.nodes.length) warnings.push('Add at least one node before publishing.');
        return { errors: [...new Set(errors)], warnings, layers };
      }
      const steps = workflow.nodes.map(node => ({
        id: node.id, kind: node.kind,
        tool: node.kind === 'tool' ? (node.ref || 'read_file') : node.kind === 'reviewer' ? 'summarize_research' : node.kind,
        ref: node.ref, label: node.label, args: node.args || {}, dependsOn: node.dependsOn || [],
        ...(node.onFailure && node.onFailure !== 'stop' ? { onFailure: node.onFailure } : {}),
        ...(Number.isInteger(node.timeoutMs) && node.timeoutMs > 0 ? { timeoutMs: node.timeoutMs } : {}),
        ...(typeof node.condition === 'string' && node.condition.trim() ? { condition: node.condition.trim() } : {}),
      }));
      const bytes = new TextEncoder().encode(JSON.stringify({ format: 'suite-tool-workflow/v2', id: workflow.id, name: workflow.name, description: workflow.description || '', inputs: workflow.inputs || {}, steps })).length;
      if (bytes > 65536) errors.push('Workflow JSON must stay within 64 KiB.');
    } catch { errors.push('Workflow settings must contain valid JSON values.'); }
    if (!workflow.nodes.length) warnings.push('Add at least one step before saving.');
    return { errors: [...new Set(errors)], warnings, layers };
  }
  function renderValidation() {
    const target = $('validation');
    const current = report();
    const error = current.errors[0];
    const warning = current.warnings[0];
    const errorCount = current.errors.length;
    target.textContent = errorCount > 1
      ? `${errorCount} validation issues. First: ${error}`
      : error || warning || (dirty ? 'Unsaved changes.' : 'Workflow is valid.');
    target.classList.toggle('is-error', !!error);
    target.classList.toggle('is-warn', !error && !!warning);
    const errorDetails = $('validation-details');
    const errorList = $('validation-errors');
    errorDetails.hidden = errorCount < 2;
    if (errorCount >= 2) {
      $('validation-details-summary').textContent = `Show all ${errorCount} validation issues`;
      errorList.replaceChildren(...current.errors.map(message => {
        const item = document.createElement('li');
        item.textContent = message;
        return item;
      }));
    } else {
      errorDetails.open = false;
      errorList.replaceChildren();
    }
    $('save-workflow').disabled = savePending || !!error || !workflow?.nodes?.length;
    $('draft-workflow').disabled = !!error || !workflow?.nodes?.length || workflow?.engine === 'n8n';
    $('export-workflow').disabled = !!error || !workflow?.nodes?.length;
    const relayIssue = relayCapabilityError();
    $('run-relay-workflow').disabled = !!error || !!relayIssue || !workflow?.nodes?.length || workflow?.engine === 'n8n';
    $('run-relay-workflow').title = relayIssue || 'Run supported native tool steps through the local relay after explicit permission review.';
    $('publish-n8n-workflow').disabled = !!error || !workflow?.nodes?.length || workflow?.engine !== 'n8n';
    const atStepLimit = (workflow?.nodes?.length || 0) >= MAX_WORKFLOW_STEPS;
    const stepCount = `${workflow?.nodes?.length || 0}/${MAX_WORKFLOW_STEPS} steps`;
    if ($('step-count').textContent !== stepCount) $('step-count').textContent = stepCount;
    $('add-node').disabled = atStepLimit;
    $('add-node').title = atStepLimit ? `Workflows can contain at most ${MAX_WORKFLOW_STEPS} steps.` : 'Add a step to this workflow.';
    $('duplicate-node').disabled = atStepLimit || !selectedNodeId;
    $('duplicate-node').title = atStepLimit ? `Workflows can contain at most ${MAX_WORKFLOW_STEPS} steps.` : 'Duplicate the selected step.';
  }
  function updateSaveLock() {
    const locked = loadPending || savePending || deletePending || publishPending;
    $('designer').inert = locked;
    $('workflow-actions').inert = locked;
    $('designer').setAttribute('aria-busy', String(locked));
    $('workflow-actions').setAttribute('aria-busy', String(locked));
    $('save-workflow').textContent = savePending ? 'Saving…' : publishPending ? 'Publishing…' : origin?.source === 'workspace' ? 'Save project workflow' : 'Save globally';
    $('publish-n8n-workflow').textContent = publishPending ? 'Publishing…' : 'Publish to n8n';
  }
  function relayCapabilityError() {
    if (!workflow || workflow.engine === 'n8n') return 'Select a native Suite workflow.';
    if (!workflow.nodes.length || workflow.nodes.length > 16) return 'The relay accepts 1–16 native tool steps per run.';
    if (workflow.nodes.some(node => node.kind !== 'tool')) return 'Relay execution supports native tool steps only; agent, skill and reviewer references remain available for prompt drafting.';
    if (workflow.nodes.some(node => node.onFailure && node.onFailure !== 'stop' || Number.isInteger(node.timeoutMs) || typeof node.condition === 'string' && node.condition.trim())) return 'Relay execution currently supports stop-on-failure steps without per-step timeout or condition settings.';
    if (workflow.nodes.some(node => !/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/.test(node.id))) return 'Relay step IDs must use 1–80 letters, numbers, underscores or hyphens.';
    return '';
  }
  function layout() {
    const nodes = workflow?.nodes || [];
    const valid = report();
    const depth = new Map();
    for (const [layerIndex, layer] of valid.layers.entries()) {
      for (const id of layer) depth.set(id, layerIndex);
    }
    for (const node of nodes) if (!depth.has(node.id)) depth.set(node.id, 0);
    const grouped = new Map();
    for (const node of nodes) {
      const column = depth.get(node.id) || 0;
      if (!grouped.has(column)) grouped.set(column, []);
      grouped.get(column).push(node);
    }
    const positions = new Map();
    for (const [column, group] of grouped) group.forEach((node, row) => positions.set(node.id, { x: 34 + column * 250, y: 30 + row * 116 }));
    const columns = Math.max(1, ...[...grouped.keys()].map(value => value + 1));
    const rows = Math.max(1, ...[...grouped.values()].map(group => group.length));
    return { positions, width: Math.max(760, 68 + columns * 250), height: Math.max(340, 60 + rows * 116) };
  }
  function renderGraph() {
    const host = $('graph-nodes');
    const svg = $('graph-edges');
    const canvas = $('graph-canvas');
    host.replaceChildren(); svg.replaceChildren();
    const nodes = workflow?.nodes || [];
    const view = layout();
    canvas.style.width = `${view.width}px`;
    canvas.style.height = `${view.height}px`;
    svg.setAttribute('viewBox', `0 0 ${view.width} ${view.height}`);
    svg.setAttribute('width', String(view.width));
    svg.setAttribute('height', String(view.height));
    if (!nodes.length) {
      const empty = document.createElement('div'); empty.className = 'graph-empty'; empty.textContent = 'Add a step to start the workflow. Independent steps can run in parallel; dependency arrows show the handoff order.'; host.append(empty);
      return;
    }
    const ns = 'http://www.w3.org/2000/svg';
    for (const node of nodes) {
      const target = view.positions.get(node.id);
      for (const depId of node.dependsOn || []) {
        const source = view.positions.get(depId);
        if (!source || !target) continue;
        const startX = source.x + 196, startY = source.y + 38, endX = target.x, endY = target.y + 38;
        const bend = Math.max(35, (endX - startX) / 2);
        const path = document.createElementNS(ns, 'path');
        path.setAttribute('d', `M ${startX} ${startY} C ${startX + bend} ${startY}, ${endX - bend} ${endY}, ${endX - 7} ${endY}`);
        path.setAttribute('class', 'edge-path');
        svg.append(path);
        const arrow = document.createElementNS(ns, 'path');
        arrow.setAttribute('d', `M ${endX} ${endY} L ${endX - 9} ${endY - 5} L ${endX - 9} ${endY + 5} Z`);
        arrow.setAttribute('class', 'edge-arrow');
        svg.append(arrow);
      }
    }
    for (const node of nodes) {
      const pos = view.positions.get(node.id);
      const card = document.createElement('button');
      card.type = 'button'; card.className = 'graph-node'; card.style.left = `${pos.x}px`; card.style.top = `${pos.y}px`;
      card.dataset.nodeId = node.id;
      card.setAttribute('aria-pressed', String(node.id === selectedNodeId));
      card.setAttribute('aria-label', `${node.kind} step ${node.label || node.id}, target ${node.ref || 'unset'}, ${node.dependsOn?.length || 0} prerequisites`);
      const kind = document.createElement('span'); kind.className = 'node-kind'; kind.textContent = workflow.engine === 'n8n' ? 'n8n' : node.kind;
      const label = document.createElement('span'); label.className = 'node-label'; label.textContent = node.label || node.id;
      const ref = document.createElement('span'); ref.className = 'node-ref'; ref.textContent = node.ref || 'Choose a target';
      card.append(kind, label, ref);
      card.addEventListener('click', () => selectNode(node.id));
      host.append(card);
    }
  }
  function renderInspector() {
    const node = workflow?.nodes?.find(item => item.id === selectedNodeId);
    $('inspector-empty').hidden = !!node;
    $('inspector-fields').hidden = !node;
    $('inspector-title').textContent = node ? `Step · ${node.id}` : 'Step settings';
    if (!node) return;
    $('node-label').value = node.label || '';
    $('node-kind').value = kinds.includes(node.kind) ? node.kind : 'tool';
    $('node-ref').value = node.ref || '';
    $('node-args').value = node._rawArgs ?? JSON.stringify(node.args || {}, null, 2);
    $('node-on-failure').value = failureModes.includes(node.onFailure) ? node.onFailure : 'stop';
    $('node-timeout').value = Number.isInteger(node.timeoutMs) ? String(node.timeoutMs) : '';
    $('node-condition').value = node.condition || '';
    const n8n = workflow.engine === 'n8n';
    $('node-kind').closest('label').hidden = n8n;
    $('node-ref').closest('label').hidden = n8n;
    $('args-label').textContent = n8n ? 'Parameters JSON' : 'Arguments JSON';
    $('node-on-failure').closest('label').hidden = n8n;
    $('node-timeout').closest('label').hidden = n8n;
    $('node-condition').closest('label').hidden = n8n;
    $('duplicate-node').hidden = n8n;
    const dependencies = $('node-dependencies');
    dependencies.replaceChildren();
    for (const candidate of workflow.nodes) {
      if (candidate.id === node.id) continue;
      const option = document.createElement('option'); option.value = candidate.id; option.textContent = `${candidate.label || candidate.id} · ${candidate.id}`;
      option.selected = (node.dependsOn || []).includes(candidate.id);
      dependencies.append(option);
    }
    dependencies.disabled = n8n && complexN8nConnections();
    $('dependencies-help').textContent = n8n && complexN8nConnections()
      ? 'This workflow has branched or typed n8n outputs. Its original connections stay intact; dependency editing is disabled to avoid flattening them.'
      : 'Choose prerequisite steps; use Ctrl-click or Command-click on macOS to select more than one. Leave empty to let the step run without prerequisites.';
  }
  function updateNode(patch, { graph = true, inspector = true } = {}) {
    if (!workflow || !selectedNodeId) return;
    if (workflow.engine === 'n8n' && Object.hasOwn(patch, 'dependsOn')) workflow.connectionsDirty = true;
    workflow.nodes = workflow.nodes.map(node => node.id === selectedNodeId ? { ...node, ...patch } : node);
    setDirty();
    if (graph) renderGraph();
    if (inspector) renderInspector();
  }
  function nextNodeId() {
    const used = new Set((workflow?.nodes || []).map(node => node.id));
    let id;
    do { id = `step-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`; } while (used.has(id));
    return id;
  }
  function addNode(kind, ref, fields = {}) {
    if (!workflow) newWorkflow();
    if (workflow.nodes.length >= MAX_WORKFLOW_STEPS) { setStatus(`Workflows can contain at most ${MAX_WORKFLOW_STEPS} steps.`, true); return; }
    const target = String(ref || '').trim();
    if (!target) { setStatus('Choose or enter a target before adding a step.', true); $('new-node-ref').focus(); return; }
    const prior = workflow.nodes.at(-1);
    const complexConnections = workflow.engine === 'n8n' && complexN8nConnections();
    const nodeId = workflow.engine === 'n8n' ? nextN8nNodeId() : nextNodeId();
    const node = {
      id: nodeId, kind: workflow.engine === 'n8n' ? 'tool' : kinds.includes(kind) ? kind : 'tool',
      ref: target, label: target, args: {}, dependsOn: prior && !complexConnections ? [prior.id] : [], ...fields,
      ...(workflow.engine === 'n8n' ? { _engineData: { id: nodeId, typeVersion: 1, position: [240 + workflow.nodes.length * 220, 300] } } : {}),
    };
    workflow.nodes.push(node); selectedNodeId = node.id;
    if (workflow.engine === 'n8n' && node.dependsOn.length) workflow.connectionsDirty = true;
    setDirty(); renderTable(); renderGraph(); renderInspector(); setStatus(`Added ${node.kind} step “${node.label}”.`);
  }
  function itemForKey(key) { return records.find(item => workflowKey(item) === key); }
  function requestLoad(item) {
    if (!item) return;
    if (loadPending || deletePending) return;
    if (savePending || publishPending) {
      pendingSelection = {
        id: item.id,
        source: item.source,
        path: item.path,
        ...(typeof item.content === 'string' ? { content: item.content } : {}),
        ...(item.contentOnly ? { contentOnly: true } : {}),
        ...(item.source === 'global' ? { globalId: item.id } : {}),
      };
      setStatus(`This workflow will open when the current ${publishPending ? 'publish' : 'save'} finishes.`);
      return;
    }
    if (dirty && !globalThis.confirm('Discard unsaved workflow changes?')) { renderWorkflowPicker(); return; }
    $('workflow-picker').value = workflowKey(item);
    loadPending = true;
    updateSaveLock();
    setStatus(`Loading “${item.title || item.id}”…`);
    if (item.contentOnly) post('loadVisualWorkflow', { id: item.id, source: item.source, content: item.content });
    else if (item.source === 'global') post('loadVisualWorkflow', { id: item.id, globalId: item.id, expectedHash: item.expectedHash });
    else if (item.source === 'workspace' && item.path) post('loadVisualWorkflow', { id: item.id, path: item.path, expectedHash: item.expectedHash });
    else post('loadVisualWorkflow', { id: item.id, source: item.source, content: item.content });
  }
  function openPendingSelection() {
    if (!pendingSelection) return;
    const selection = pendingSelection;
    pendingSelection = null;
    const match = records.find(item =>
      selection.globalId && item.source === 'global' && item.id === selection.globalId
      || selection.path && item.path === selection.path
      || selection.id && item.id === selection.id && (!selection.source || item.source === selection.source));
    if (match) requestLoad(match);
    else if (selection.content) requestLoad({ ...selection, contentOnly: true });
    else setStatus('That workflow is no longer available. Refresh the resource list and choose it again.', true);
  }
  function acceptState(nextState) {
    state = nextState || {};
    records = workflowRecordsFrom(state);
    renderTargets(); renderWorkflowPicker();
    if (pendingSelection) {
      openPendingSelection();
    } else if (!workflow && records.length) setStatus(`${records.length} saved workflow${records.length === 1 ? '' : 's'} available. Choose one or create a new workflow.`);
    else if (!records.length && !workflow) setStatus('No saved workflows yet. Create a workflow or open one from Agent Resources.');
  }
  function exportWorkflow() {
    if (!workflow) return;
    const validation = report();
    if (validation.errors.length) { setStatus(validation.errors[0], true); return; }
    if (workflow.engine === 'n8n') {
      try {
        const url = URL.createObjectURL(new Blob([JSON.stringify(n8nJson(), null, 2) + '\n'], { type: 'application/json' }));
        const link = document.createElement('a'); link.href = url; link.download = `${workflow.id || 'n8n-workflow'}.json`; link.click();
        setTimeout(() => URL.revokeObjectURL(url), 30000);
        setStatus('Exported native n8n workflow JSON. Export does not publish or execute it.');
      } catch (error) { setStatus(error.message, true); }
      return;
    }
    const ordered = validation.layers.flat().map(id => workflow.nodes.find(node => node.id === id));
    const steps = ordered.map(node => ({
      id: node.id, kind: node.kind,
      tool: node.kind === 'tool' ? (node.ref || 'read_file') : node.kind === 'reviewer' ? 'summarize_research' : node.kind,
      ref: node.ref, label: node.label, args: node.args || {}, dependsOn: node.dependsOn || [],
      ...(node.onFailure && node.onFailure !== 'stop' ? { onFailure: node.onFailure } : {}),
      ...(Number.isInteger(node.timeoutMs) && node.timeoutMs > 0 ? { timeoutMs: node.timeoutMs } : {}),
      ...(typeof node.condition === 'string' && node.condition.trim() ? { condition: node.condition.trim() } : {}),
    }));
    const output = { format: 'suite-tool-workflow/v2', id: workflow.id, name: workflow.name, description: workflow.description || '', inputs: workflow.inputs || {}, steps };
    const url = URL.createObjectURL(new Blob([JSON.stringify(output, null, 2) + '\n'], { type: 'application/json' }));
    const link = document.createElement('a'); link.href = url; link.download = `${workflow.id || 'workflow'}.json`; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 30000);
    setStatus('Exported native suite-tool-workflow/v2 JSON.');
  }
  function save() {
    if (!workflow || loadPending || savePending || deletePending || publishPending) return;
    const validation = report();
    if (validation.errors.length) { setStatus(validation.errors[0], true); return; }
    let clean;
    try {
      clean = workflow.engine === 'n8n'
        ? n8nJson({ resource: true })
        : { ...workflow, nodes: workflow.nodes.map(({ _rawArgs, _argsError, ...node }) => node) };
    } catch (error) { setStatus(error.message, true); return; }
    savePending = true;
    updateSaveLock();
    renderValidation();
    post('saveVisualWorkflow', { workflow: clean, ...(origin?.source === 'workspace' ? { path: origin.path, expectedHash: origin.expectedHash } : { globalId: origin?.source === 'global' ? origin.globalId : null, expectedHash: origin?.source === 'global' ? origin.expectedHash : null }) });
  }

  const viewSections = ['resources', 'workflow'];
  for (const section of viewSections) document.querySelector(`[data-view-section="${section}"]`)?.addEventListener('click', () => {
    post('selectResourceSection', { section });
  });
  $('view-tabs').addEventListener('keydown', event => {
    const active = document.querySelector('#view-tabs [aria-current="page"]')?.dataset.viewSection || 'workflow';
    const index = viewSections.indexOf(active);
    const next = event.key === 'ArrowRight' ? (index + 1) % viewSections.length
      : event.key === 'ArrowLeft' ? (index + viewSections.length - 1) % viewSections.length
      : event.key === 'Home' ? 0
      : event.key === 'End' ? viewSections.length - 1
      : -1;
    if (next < 0) return;
    event.preventDefault();
    const section = viewSections[next];
    document.querySelector(`[data-view-section="${section}"]`)?.focus();
    post('selectResourceSection', { section });
  });

  $('refresh').addEventListener('click', () => post('refreshResources'));
  $('workflow-inputs').maxLength = 65536;
  $('node-args').maxLength = 65536;
  $('new-workflow').addEventListener('click', () => { if (!dirty || globalThis.confirm('Discard unsaved workflow changes?')) newWorkflow(); });
  $('new-n8n-workflow').addEventListener('click', () => { if (!dirty || globalThis.confirm('Discard unsaved workflow changes?')) newN8nWorkflow(); });
  $('view-table').addEventListener('click', () => { editorView = 'table'; renderViewMode(); });
  $('view-graph').addEventListener('click', () => { editorView = 'graph'; renderViewMode(); });
  $('workflow-picker').addEventListener('change', event => { const item = itemForKey(event.target.value); if (item) requestLoad(item); });
  $('new-node-kind').addEventListener('change', () => { $('new-node-ref').value = ''; renderTargets(); });
  $('add-node').addEventListener('click', () => addNode(workflow?.engine === 'n8n' ? 'tool' : $('new-node-kind').value, $('new-node-ref').value));
  $('apply-template').addEventListener('click', () => {
    const template = templates[$('template-picker').value];
    if (!template) { setStatus('Choose a starter workflow first.', true); return; }
    if (dirty && !globalThis.confirm('Replace the current draft with this starter?')) return;
    applyWorkflow({ ...clone(template), id: `workflow-${Date.now().toString(36)}` }); setDirty(); setStatus('Starter loaded. Review the targets and dependencies before saving.');
  });
  $('workflow-name').addEventListener('input', event => { workflow.name = event.target.value; setDirty(); renderGraph(); });
  $('workflow-id').addEventListener('input', event => { workflow.id = event.target.value.trim(); setDirty(); renderValidation(); });
  $('workflow-description').addEventListener('input', event => { workflow.description = event.target.value; setDirty(); });
  $('workflow-inputs').addEventListener('input', event => {
    try { const value = JSON.parse(event.target.value || '{}'); if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(); workflow.inputs = value; inputError = ''; }
    catch { inputError = 'Workflow inputs must be a valid JSON object.'; }
    setDirty();
  });
  $('node-label').addEventListener('input', event => updateNode({ label: event.target.value }, { inspector: false }));
  $('node-kind').addEventListener('change', event => updateNode({ kind: event.target.value }));
  $('node-ref').addEventListener('input', event => updateNode({ ref: event.target.value }, { inspector: false }));
  $('node-args').addEventListener('input', event => {
    try { const args = JSON.parse(event.target.value || '{}'); if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error(); updateNode({ args, _rawArgs: undefined, _argsError: '' }, { graph: false, inspector: false }); }
    catch { updateNode({ _rawArgs: event.target.value, _argsError: 'invalid JSON' }, { graph: false, inspector: false }); }
  });
  $('node-dependencies').addEventListener('change', event => updateNode({ dependsOn: [...event.target.selectedOptions].map(option => option.value) }));
  $('node-on-failure').addEventListener('change', event => updateNode({ onFailure: event.target.value }, { graph: false }));
  $('node-timeout').addEventListener('input', event => updateNode({ timeoutMs: event.target.value === '' ? undefined : Number(event.target.value) }, { graph: false, inspector: false }));
  $('node-condition').addEventListener('input', event => updateNode({ condition: event.target.value }, { graph: false, inspector: false }));
  $('duplicate-node').addEventListener('click', () => {
    const source = workflow?.nodes?.find(node => node.id === selectedNodeId); if (!source) return;
    if (workflow.nodes.length >= MAX_WORKFLOW_STEPS) { setStatus(`Workflows can contain at most ${MAX_WORKFLOW_STEPS} steps.`, true); return; }
    const copy = { ...clone(source), id: nextNodeId(), label: `${source.label || source.ref} (copy)`, dependsOn: [...(source.dependsOn || [])] };
    workflow.nodes.push(copy); selectedNodeId = copy.id; setDirty(); renderTable(); renderGraph(); renderInspector();
  });
  $('remove-node').addEventListener('click', () => {
    if (!workflow || !selectedNodeId) return;
    workflow.nodes = workflow.nodes.filter(node => node.id !== selectedNodeId).map(node => ({ ...node, dependsOn: (node.dependsOn || []).filter(id => id !== selectedNodeId) }));
    selectedNodeId = workflow.nodes[0]?.id || ''; setDirty(); renderTable(); renderGraph(); renderInspector();
  });
  $('save-workflow').addEventListener('click', save);
  $('export-workflow').addEventListener('click', exportWorkflow);
  $('run-relay-workflow').addEventListener('click', () => {
    const issue = relayCapabilityError();
    if (issue) { setStatus(issue, true); return; }
    post('runRelayWorkflow', { workflow: { ...workflow, nodes: workflow.nodes.map(({ _rawArgs, _argsError, ...node }) => node) } });
  });
  $('publish-n8n-workflow').addEventListener('click', () => {
    if (loadPending || publishPending || savePending || deletePending) return;
    if (workflow?.engine !== 'n8n') { setStatus('Select an n8n workflow first.', true); return; }
    const validation = report();
    if (validation.errors.length) { setStatus(validation.errors[0], true); return; }
    try {
      publishPending = true;
      updateSaveLock();
      setStatus('Publishing workflow to n8n…');
      post('publishN8nWorkflow', {
        workflow: n8nJson({ resource: true }),
        origin: origin?.source === 'workspace' ? { source: 'workspace', path: origin.path, expectedHash: origin.expectedHash } : origin?.source === 'global' ? { source: 'global', globalId: origin.globalId, expectedHash: origin.expectedHash } : null,
      });
    } catch (error) {
      publishPending = false;
      updateSaveLock();
      setStatus(error.message, true);
    }
  });
  $('draft-workflow').addEventListener('click', () => {
    const validation = report();
    if (validation.errors.length) {
      setStatus(validation.errors[0], true);
      return;
    }
    const workflowForDraft = {
      ...workflow,
      nodes: workflow.nodes.map(({ _rawArgs, _argsError, ...node }) => node),
    };
    post('draftVisualWorkflow', { workflow: workflowForDraft });
  });
  $('delete-workflow').addEventListener('click', () => {
    if (!origin || !workflow || loadPending || savePending || deletePending || publishPending) return;
    if (dirty && !globalThis.confirm(`Delete the saved workflow and discard your unsaved changes to “${workflow.name}”?`)) {
      setStatus('Delete canceled. Your unsaved workflow changes are still open.');
      return;
    }
    deletePending = true;
    updateSaveLock();
    setStatus(`Deleting “${workflow.name}”…`);
    post('deleteVisualWorkflow', { id: workflow.id, ...(origin.source === 'global' ? { globalId: origin.globalId, expectedHash: origin.expectedHash } : { path: origin.path, expectedHash: origin.expectedHash }) });
  });
  $('import-workflow').addEventListener('change', async event => {
    const file = event.target.files?.[0];
    if (!file) return;
    try {
      if (file.size > 64 * 1024) throw Error('Workflow files are limited to 64 KiB.');
      if (dirty && !globalThis.confirm('Replace the current draft with this import?')) return;
      applyWorkflow(JSON.parse(await file.text()));
      setDirty();
      setStatus('Imported workflow as inert draft. Review each step before saving.');
    } catch (error) { setStatus(`Could not import workflow JSON: ${error.message}`, true); }
    finally { event.target.value = ''; }
  });

  window.addEventListener('message', event => {
    const message = event.data || {};
    if (message.kind === 'state') { acceptState(message.state); return; }
    if (message.kind === 'openDesigner') {
      const selection = message.selection || {};
      if (selection.id || selection.path || selection.globalId || selection.content) {
        pendingSelection = selection;
        if (records.length) acceptState(state);
      } else if (!workflow) setStatus('Choose a saved workflow, create a new one, or open a workflow from Agent Resources.');
      return;
    }
    if (message.kind === 'visualWorkflowLoaded' && message.workflow) {
      try { applyWorkflow(message.workflow, { source: message.source || 'workspace', path: message.path || null, globalId: message.globalId || null, expectedHash: message.expectedHash || null }); }
      catch (error) {
        loadPending = false;
        updateSaveLock();
        renderWorkflowPicker();
        setStatus(error.message, true);
      }
      return;
    }
    if (message.kind === 'visualWorkflowSaved' && message.workflow) {
      try { applyWorkflow(message.workflow, { source: message.source || 'global', path: message.path || null, globalId: message.globalId || null, expectedHash: message.expectedHash || null }); setStatus(`Saved “${workflow.name}”. It is now available in the shared Agent Resources workflow library.`); }
      catch (error) {
        savePending = false;
        updateSaveLock();
        renderValidation();
        setStatus(error.message, true);
      }
      return;
    }
    if (message.kind === 'visualWorkflowDeleted') {
      origin = null; dirty = false; newWorkflow(); setStatus('Workflow deleted. The editor is ready for another workflow.'); return;
    }
    if (message.kind === 'actionComplete' && message.command === 'draftVisualWorkflow') { setStatus('Prompt draft added to RabbitHole. Review it in the composer before starting a run.'); return; }
    if (message.kind === 'actionComplete' && message.command === 'deleteVisualWorkflow') {
      deletePending = false;
      updateSaveLock();
      if (message.result?.cancelled) setStatus('Workflow deletion canceled.');
      else if (message.result?.deleted === false) setStatus('Workflow was not deleted. Refresh the library and try again.', true);
      return;
    }
    if (message.kind === 'actionComplete' && message.command === 'runRelayWorkflow') {
      const result = message.result || {};
      if (result.cancelled) { setStatus('Relay workflow run cancelled before execution.'); return; }
      setStatus(`Relay workflow ${result.status || 'finished'}: ${result.completedSteps || 0}/${result.totalSteps || 0} steps. Audit session ${result.sessionId || 'is available in the relay'}.`);
      return;
    }
    if (message.kind === 'actionComplete' && message.command === 'publishN8nWorkflow') {
      publishPending = false;
      updateSaveLock();
      const result = message.result || {};
      if (result.cancelled) { setStatus('n8n publish cancelled. No workflow was sent.'); return; }
      if (result.remoteId && workflow?.engine === 'n8n') {
        workflow.remoteId = String(result.remoteId);
        dirty = true;
        save();
        const state = result.activationFailed ? 'saved, but activation state could not be changed' : result.active ? 'published active' : 'saved as an inactive draft';
        setStatus(`n8n workflow ${result.remoteId} ${state}. Saving its remote ID to this resource…`);
      }
      return;
    }
    if (message.kind === 'error') {
      if (message.command === 'loadVisualWorkflow') {
        loadPending = false;
        updateSaveLock();
        renderWorkflowPicker();
      }
      if (message.command === 'deleteVisualWorkflow') {
        deletePending = false;
        updateSaveLock();
      }
      if (message.command === 'publishN8nWorkflow') {
        publishPending = false;
        updateSaveLock();
      }
      if (message.command === 'saveVisualWorkflow') {
        savePending = false;
        updateSaveLock();
        renderValidation();
      }
      setStatus(message.text || 'Workflow action failed.', true);
      if (message.command === 'publishN8nWorkflow' || message.command === 'saveVisualWorkflow') {
        openPendingSelection();
      }
      return;
    }
  });

  renderTargets();
  renderValidation();
  post('refreshResources');
})();
