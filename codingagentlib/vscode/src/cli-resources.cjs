'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { GlobalResourceLibrary } = require('./global-resource-library.cjs');
const AgentLibrary = require('./agent-library.cjs');
const ResourceSources = require('./resource-sources.cjs');
const Workflow = require('./visual-workflow.cjs');
const WorkflowEngines = require('./workflow-engines.cjs');
const N8nPublisher = require('./n8n-publisher.cjs');

const KINDS = new Set(['skills', 'agents', 'workflows']);

async function readFile(file, limit = 64 * 1024) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > limit) throw Error('Input must be a regular file no larger than ' + limit + ' bytes.');
  return fs.readFile(file, 'utf8');
}

function requireArgs(args, count, usage) {
  if (args.length < count) throw Error('Usage: ' + usage);
}

function exactKeys(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error(label + ' must be a JSON object.');
  const unexpected = Object.keys(value).find(key => !allowed.includes(key));
  if (unexpected) throw Error(label + ' has unsupported field "' + unexpected + '".');
}

function workflowEditValue(value, label) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) throw Error(label + ' must be a non-empty string no longer than 200 characters.');
  return value;
}

function validateEditNodePatch(patch, label) {
  exactKeys(patch, ['label', 'kind', 'ref', 'args', 'dependsOn', 'onFailure', 'timeoutMs', 'condition'], label);
  if (!Object.keys(patch).length) throw Error(label + ' must change at least one node field.');
  const clean = { ...patch };
  if (Object.hasOwn(clean, 'label')) clean.label = workflowEditValue(clean.label, label + '.label');
  if (Object.hasOwn(clean, 'kind') && !Workflow.ALLOWED_KINDS.includes(clean.kind)) throw Error(label + '.kind is unsupported.');
  if (Object.hasOwn(clean, 'ref')) clean.ref = workflowEditValue(clean.ref, label + '.ref');
  if (Object.hasOwn(clean, 'args') && (!clean.args || typeof clean.args !== 'object' || Array.isArray(clean.args))) throw Error(label + '.args must be a JSON object.');
  if (Object.hasOwn(clean, 'dependsOn') && (!Array.isArray(clean.dependsOn) || clean.dependsOn.length > 100 || clean.dependsOn.some(id => typeof id !== 'string' || !id.trim() || id.length > 100) || new Set(clean.dependsOn).size !== clean.dependsOn.length)) throw Error(label + '.dependsOn must be an array of at most 100 unique node IDs.');
  if (Object.hasOwn(clean, 'onFailure') && !Workflow.ON_FAILURE_MODES.includes(clean.onFailure)) throw Error(label + '.onFailure is unsupported.');
  if (Object.hasOwn(clean, 'timeoutMs') && clean.timeoutMs !== null && (!Number.isInteger(clean.timeoutMs) || clean.timeoutMs < 1 || clean.timeoutMs > 600000)) throw Error(label + '.timeoutMs must be null or an integer from 1 to 600000.');
  if (Object.hasOwn(clean, 'timeoutMs') && clean.timeoutMs === null) clean.timeoutMs = undefined;
  if (Object.hasOwn(clean, 'condition') && (typeof clean.condition !== 'string' || clean.condition.length > 1000)) throw Error(label + '.condition must be a string no longer than 1000 characters.');
  return clean;
}

async function applyWorkflowEdits(workflow, inputPath, workspace) {
  if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow)) throw Error('Workflow must be a JSON object.');
  if (workflow.name !== undefined && typeof workflow.name !== 'string' || workflow.description !== undefined && typeof workflow.description !== 'string' || workflow.inputs !== undefined && (!workflow.inputs || typeof workflow.inputs !== 'object' || Array.isArray(workflow.inputs)) || workflow.nodes !== undefined && !Array.isArray(workflow.nodes)) throw Error('Workflow metadata or node list is not valid native workflow data.');
  const patch = JSON.parse(await readFile(path.resolve(workspace, inputPath)));
  exactKeys(patch, ['operations'], 'Workflow edit file');
  if (!Array.isArray(patch.operations) || !patch.operations.length || patch.operations.length > 100) throw Error('Workflow edit file must contain 1–100 operations.');
  let edited = {
    ...workflow,
    name: workflow.name || 'Visual Workflow',
    description: workflow.description || '',
    inputs: workflow.inputs || {},
    nodes: [...(workflow.nodes || [])],
  };
  const addedNodeIds = [];
  for (let index = 0; index < patch.operations.length; index++) {
    const operation = patch.operations[index];
    if (!operation || typeof operation !== 'object' || Array.isArray(operation) || typeof operation.op !== 'string') throw Error('Workflow operation #' + (index + 1) + ' must be an object with an op field.');
    const label = 'Workflow operation #' + (index + 1);
    switch (operation.op) {
      case 'set': {
        exactKeys(operation, ['op', 'name', 'description', 'inputs'], label);
        const keys = Object.keys(operation).filter(key => key !== 'op');
        if (!keys.length) throw Error(label + ' must set name, description or inputs.');
        if (Object.hasOwn(operation, 'name') && (typeof operation.name !== 'string' || operation.name.length > 120)) throw Error(label + '.name must be a string no longer than 120 characters.');
        if (Object.hasOwn(operation, 'description') && (typeof operation.description !== 'string' || operation.description.length > 1000)) throw Error(label + '.description must be a string no longer than 1000 characters.');
        if (Object.hasOwn(operation, 'inputs') && (!operation.inputs || typeof operation.inputs !== 'object' || Array.isArray(operation.inputs))) throw Error(label + '.inputs must be a JSON object.');
        edited = { ...edited, ...Object.fromEntries(keys.map(key => [key, operation[key]])) };
        break;
      }
      case 'add': {
        exactKeys(operation, ['op', 'id', 'kind', 'ref', 'label', 'args', 'dependsOn', 'onFailure', 'timeoutMs', 'condition'], label);
        const node = validateEditNodePatch(Object.fromEntries(Object.entries(operation).filter(([key]) => key !== 'op' && key !== 'id')), label);
        if (!node.kind || !node.ref) throw Error(label + ' add requires kind and ref.');
        const before = edited.nodes?.length || 0;
        edited = Workflow.addNode(edited, node);
        const created = edited.nodes.at(-1);
        if (edited.nodes.length !== before + 1) throw Error(label + ' could not add a node.');
        if (operation.id !== undefined) {
          const id = workflowEditValue(operation.id, label + '.id');
          if (!/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(id) || edited.nodes.some(item => item.id === id && item !== created)) throw Error(label + '.id is invalid or already used.');
          created.id = id;
        }
        addedNodeIds.push(created.id);
        if (node.onFailure !== undefined) created.onFailure = node.onFailure;
        if (node.timeoutMs !== undefined) created.timeoutMs = node.timeoutMs;
        if (node.condition !== undefined) created.condition = node.condition;
        break;
      }
      case 'update': {
        exactKeys(operation, ['op', 'id', 'patch'], label);
        const id = workflowEditValue(operation.id, label + '.id');
        if (!edited.nodes?.some(node => node.id === id)) throw Error(label + ' refers to missing node "' + id + '".');
        const nodePatch = validateEditNodePatch(operation.patch, label + '.patch');
        edited = Workflow.updateNode(edited, id, nodePatch);
        break;
      }
      case 'duplicate': {
        exactKeys(operation, ['op', 'id'], label);
        const id = workflowEditValue(operation.id, label + '.id');
        if (!edited.nodes?.some(node => node.id === id)) throw Error(label + ' refers to missing node "' + id + '".');
        const before = edited.nodes.length;
        edited = Workflow.duplicateNode(edited, id);
        if (edited.nodes.length !== before + 1) throw Error(label + ' could not duplicate the node.');
        addedNodeIds.push(edited.nodes.at(-1).id);
        break;
      }
      case 'remove': {
        exactKeys(operation, ['op', 'id'], label);
        const id = workflowEditValue(operation.id, label + '.id');
        if (!edited.nodes?.some(node => node.id === id)) throw Error(label + ' refers to missing node "' + id + '".');
        edited = Workflow.removeNode(edited, id);
        break;
      }
      case 'connect':
      case 'disconnect': {
        exactKeys(operation, ['op', 'from', 'to'], label);
        const from = workflowEditValue(operation.from, label + '.from');
        const to = workflowEditValue(operation.to, label + '.to');
        if (operation.op === 'connect') edited = Workflow.connectNodes(edited, from, to);
        else edited = Workflow.disconnectNodes(edited, from, to);
        if (edited === workflow || !edited.nodes?.some(node => node.id === from) || !edited.nodes?.some(node => node.id === to)) throw Error(label + ' refers to a missing node.');
        break;
      }
      case 'move': {
        exactKeys(operation, ['op', 'id', 'delta'], label);
        const id = workflowEditValue(operation.id, label + '.id');
        if (!Number.isInteger(operation.delta) || !operation.delta || Math.abs(operation.delta) > 100) throw Error(label + '.delta must be an integer from -100 to 100, excluding zero.');
        const nodeIndex = edited.nodes?.findIndex(node => node.id === id) ?? -1;
        if (nodeIndex < 0) throw Error(label + ' refers to missing node "' + id + '".');
        if (nodeIndex + operation.delta < 0 || nodeIndex + operation.delta >= edited.nodes.length) throw Error(label + ' would move the node outside the workflow order.');
        edited = Workflow.moveNode(edited, id, operation.delta);
        break;
      }
      default: throw Error(label + ' has unsupported op "' + operation.op + '".');
    }
  }
  if (typeof edited.name !== 'string' || edited.name.length > 120 || typeof edited.description !== 'string' || edited.description.length > 1000 || !edited.inputs || typeof edited.inputs !== 'object' || Array.isArray(edited.inputs)) throw Error('Workflow metadata is invalid; name, description and inputs must use the native workflow format.');
  const report = Workflow.validateWorkflow(edited);
  if (!report.valid) throw Error(report.errors[0] || 'Invalid visual workflow.');
  return { workflow: edited, addedNodeIds, operations: patch.operations.map(operation => operation.op) };
}

async function applyN8nWorkflowEdits(workflow, inputPath, workspace) {
  let edited = WorkflowEngines.validateN8n(workflow);
  const patch = JSON.parse(await readFile(path.resolve(workspace, inputPath)));
  exactKeys(patch, ['operations'], 'n8n workflow edit file');
  if (!Array.isArray(patch.operations) || !patch.operations.length || patch.operations.length > 100) throw Error('n8n workflow edit file must contain 1–100 operations.');
  const renameNode = (node, nextName) => {
    const priorName = node.name;
    if (edited.nodes.some(item => item !== node && item.name === nextName)) throw Error('n8n node name “' + nextName + '” is already used.');
    node.name = nextName;
    if (priorName === nextName) return;
    const connections = {};
    for (const [source, outputs] of Object.entries(edited.connections)) {
      connections[source === priorName ? nextName : source] = Object.fromEntries(Object.entries(outputs).map(([type, ports]) => [type, ports.map(port => port.map(edge => edge.node === priorName ? { ...edge, node: nextName } : edge))]));
    }
    edited.connections = connections;
  };
  const edgeFields = ['op', 'from', 'outputType', 'outputIndex', 'to', 'inputType', 'inputIndex'];
  for (let index = 0; index < patch.operations.length; index++) {
    const operation = patch.operations[index];
    if (!operation || typeof operation !== 'object' || Array.isArray(operation) || typeof operation.op !== 'string') throw Error('n8n workflow operation #' + (index + 1) + ' must be an object with an op field.');
    const label = 'n8n workflow operation #' + (index + 1);
    switch (operation.op) {
      case 'set': {
        exactKeys(operation, ['op', 'name', 'description'], label);
        const fields = Object.keys(operation).filter(key => key !== 'op');
        if (!fields.length) throw Error(label + ' must set name or description.');
        if (Object.hasOwn(operation, 'name') && (typeof operation.name !== 'string' || !operation.name.trim() || operation.name.length > 120)) throw Error(label + '.name must be non-empty text no longer than 120 characters.');
        if (Object.hasOwn(operation, 'description') && (typeof operation.description !== 'string' || operation.description.length > 2000)) throw Error(label + '.description must be text no longer than 2000 characters.');
        for (const field of fields) edited[field] = operation[field];
        break;
      }
      case 'update-node': {
        exactKeys(operation, ['op', 'name', 'patch'], label);
        const name = workflowEditValue(operation.name, label + '.name');
        const node = edited.nodes.find(item => item.name === name);
        if (!node) throw Error(label + ' refers to missing n8n node “' + name + '”.');
        exactKeys(operation.patch, ['name', 'type', 'parameters'], label + '.patch');
        if (!Object.keys(operation.patch).length) throw Error(label + '.patch must change at least one node field.');
        const nextName = Object.hasOwn(operation.patch, 'name') ? operation.patch.name : node.name;
        if (Object.hasOwn(operation.patch, 'name') && (typeof nextName !== 'string' || !nextName.trim() || nextName.length > 120)) throw Error(label + '.patch.name must be non-empty text no longer than 120 characters.');
        if (Object.hasOwn(operation.patch, 'type') && (typeof operation.patch.type !== 'string' || !operation.patch.type.trim() || operation.patch.type.length > 200)) throw Error(label + '.patch.type must be non-empty text no longer than 200 characters.');
        if (Object.hasOwn(operation.patch, 'parameters') && (!operation.patch.parameters || typeof operation.patch.parameters !== 'object' || Array.isArray(operation.patch.parameters))) throw Error(label + '.patch.parameters must be a JSON object.');
        if (Object.hasOwn(operation.patch, 'name')) renameNode(node, nextName);
        if (Object.hasOwn(operation.patch, 'type')) node.type = operation.patch.type;
        if (Object.hasOwn(operation.patch, 'parameters')) node.parameters = operation.patch.parameters;
        break;
      }
      case 'add-node': {
        exactKeys(operation, ['op', 'node'], label);
        if (!operation.node || typeof operation.node !== 'object' || Array.isArray(operation.node)) throw Error(label + '.node must be a complete n8n node object.');
        if (edited.nodes.some(node => node.name === operation.node.name || operation.node.id && node.id === operation.node.id)) throw Error(label + ' duplicates an existing n8n node name or ID.');
        edited.nodes.push(operation.node);
        break;
      }
      case 'remove-node': {
        exactKeys(operation, ['op', 'name'], label);
        const name = workflowEditValue(operation.name, label + '.name');
        if (!edited.nodes.some(node => node.name === name)) throw Error(label + ' refers to missing n8n node “' + name + '”.');
        edited.nodes = edited.nodes.filter(node => node.name !== name);
        const connections = {};
        for (const [source, outputs] of Object.entries(edited.connections)) {
          if (source === name) continue;
          connections[source] = Object.fromEntries(Object.entries(outputs).map(([type, ports]) => [type, ports.map(port => port.filter(edge => edge.node !== name))]));
        }
        edited.connections = connections;
        break;
      }
      case 'connection.add':
      case 'connection.remove': {
        exactKeys(operation, edgeFields, label);
        const from = workflowEditValue(operation.from, label + '.from');
        const to = workflowEditValue(operation.to, label + '.to');
        if (!edited.nodes.some(node => node.name === from) || !edited.nodes.some(node => node.name === to)) throw Error(label + ' refers to a missing n8n node.');
        if (typeof operation.outputType !== 'string' || !/^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(operation.outputType)) throw Error(label + '.outputType is invalid.');
        if (typeof operation.inputType !== 'string' || !operation.inputType.trim() || operation.inputType.length > 80) throw Error(label + '.inputType is invalid.');
        if (!Number.isInteger(operation.outputIndex) || operation.outputIndex < 0 || operation.outputIndex > 63 || !Number.isInteger(operation.inputIndex) || operation.inputIndex < 0 || operation.inputIndex > 63) throw Error(label + ' outputIndex and inputIndex must be integers from 0 to 63.');
        if (operation.op === 'connection.add') {
          const outputs = edited.connections[from] || (edited.connections[from] = {});
          const ports = outputs[operation.outputType] || (outputs[operation.outputType] = []);
          while (ports.length <= operation.outputIndex) ports.push([]);
          const port = ports[operation.outputIndex];
          if (port.some(edge => edge.node === to && edge.type === operation.inputType && edge.index === operation.inputIndex)) throw Error(label + ' duplicates an existing n8n connection.');
          port.push({ node: to, type: operation.inputType, index: operation.inputIndex });
        } else {
          const port = edited.connections[from]?.[operation.outputType]?.[operation.outputIndex];
          const edgeIndex = port?.findIndex(edge => edge.node === to && edge.type === operation.inputType && edge.index === operation.inputIndex) ?? -1;
          if (edgeIndex < 0) throw Error(label + ' does not match an existing n8n connection.');
          port.splice(edgeIndex, 1);
        }
        break;
      }
      case 'set-connections': {
        exactKeys(operation, ['op', 'connections'], label);
        const candidate = WorkflowEngines.validateN8n({ ...edited, connections: operation.connections });
        edited.connections = candidate.connections;
        break;
      }
      default: throw Error(label + ' has unsupported op “' + operation.op + '”.');
    }
  }
  const result = WorkflowEngines.validateN8n(edited);
  if (typeof result.name !== 'string' || !result.name.trim() || result.name.length > 120) throw Error('n8n workflow name is required and must be at most 120 characters.');
  if (result.description !== undefined && (typeof result.description !== 'string' || result.description.length > 2000)) throw Error('n8n workflow description must be text no longer than 2000 characters.');
  return { workflow: result, operations: patch.operations.map(operation => operation.op) };
}

function library(storageRoot) {
  if (!storageRoot) throw Error('Set --global-storage to RabbitHole globalStorageUri, or RABBITHOLE_GLOBAL_STORAGE.');
  return new GlobalResourceLibrary(storageRoot);
}

async function resources(args, values) {
  const [action, ...rest] = args;
  if (action === 'session') return sessionResources(rest, values);
  const store = library(values.globalStorage || process.env.RABBITHOLE_GLOBAL_STORAGE);
  if (action === 'ontology') {
    const Ontology = require('../../javascript/ontology.js');
    const ontology = Ontology.normalize((await store.read()).ontology);
    const query = rest[0] || values.query;
    return query ? Ontology.mapTerm(ontology, query) : ontology;
  }
  if (action === 'ontology-save') {
    const file = rest[0];
    requireArgs(rest, 1, 'resources ontology-save ONTOLOGY.json');
    const payload = JSON.parse(await readFile(file, 1024 * 1024));
    return { ontology: await store.setOntology(payload) };
  }
  if (action === 'mcp') {
    const Ontology = require('../../javascript/ontology.js');
    const { serveStdio } = require('../../javascript/ontology-mcp.js');
    const service = Ontology.mcpService(async () => (await store.read()).ontology);
    await serveStdio(service);
    return { served: true };
  }
  if (action === 'list') {
    const catalog = await store.read();
    const summarize = kind => catalog[kind].map(item => ({
      id: item.id,
      description: item.description,
      sha256: item.sha256,
      updatedAt: item.updatedAt,
      enabled: !catalog.disabledResources[kind].includes(item.id),
    }));
    return {
      path: store.filePath,
      skills: summarize('skills'), agents: summarize('agents'), workflows: summarize('workflows'),
      ontology: { format: catalog.ontology.format, concepts: catalog.ontology.terms.length },
      disabledTools: catalog.disabledTools,
      sources: catalog.sources,
    };
  }
  if (action === 'read') {
    requireArgs(rest, 2, 'resources read KIND ID');
    const [kind, id] = rest;
    if (!KINDS.has(kind)) throw Error('KIND must be skills, agents or workflows.');
    const catalog = await store.read();
    const item = catalog[kind].find(entry => entry.id === id);
    if (!item) throw Error('Global ' + kind.slice(0, -1) + ' not found: ' + id);
    return item;
  }
  if (action === 'save') {
    requireArgs(rest, 4, 'resources save KIND ID DESCRIPTION CONTENT_FILE [EXPECTED_SHA256]');
    const [kind, id, description, file, expectedHash] = rest;
    if (!KINDS.has(kind)) throw Error('KIND must be skills, agents or workflows.');
    let content = await readFile(file);
    if (kind === 'workflows') {
      const parsed = JSON.parse(content);
      const visual = parsed.format === 'suite-tool-workflow/v2' || Array.isArray(parsed.steps) ? Workflow.fromSuiteWorkflow(parsed) : parsed;
      const report = Workflow.validateWorkflow(visual);
      if (!report.valid) throw Error(report.errors[0] || 'Invalid visual workflow.');
      content = JSON.stringify({ ...Workflow.toSuiteWorkflowV2(visual), id }, null, 2) + '\n';
    }
    return store.save(kind, { id, description, content }, { expectedHash: expectedHash || null });
  }
  if (action === 'remove') {
    requireArgs(rest, 3, 'resources remove KIND ID EXPECTED_SHA256');
    const [kind, id, hash] = rest;
    if (!KINDS.has(kind)) throw Error('KIND must be skills, agents or workflows.');
    return { removed: await store.remove(kind, id, hash) };
  }
  if (action === 'enable') {
    requireArgs(rest, 3, 'resources enable KIND ID on|off');
    const [kind, id, state] = rest;
    if (!['on', 'off'].includes(state)) throw Error('Set resource state to on or off.');
    return { disabled: await store.setResourceEnabled(kind, id, state === 'on') };
  }
  if (action === 'tool-enable') {
    requireArgs(rest, 2, 'resources tool-enable TOOL_ID on|off');
    const [id, state] = rest;
    if (!['on', 'off'].includes(state)) throw Error('Set tool state to on or off.');
    return { disabledTools: await store.setToolEnabled(id, state === 'on') };
  }
  if (action === 'sources') {
    const [sourceAction, ...sourceArgs] = rest;
    if (sourceAction === 'list') return (await store.read()).sources;
    if (sourceAction === 'add') {
      requireArgs(sourceArgs, 4, 'resources sources add ID CATEGORY TITLE HTTPS_URL');
      const [id, category, title, url] = sourceArgs;
      return { sources: await store.addSource({ id, category, title, url }) };
    }
    if (sourceAction === 'remove') {
      requireArgs(sourceArgs, 1, 'resources sources remove ID');
      return { sources: await store.removeSource(sourceArgs[0]) };
    }
    if (sourceAction === 'restore-defaults') return { sources: await store.restoreDefaultSources() };
    if (sourceAction === 'discover' || sourceAction === 'fetch') {
      requireArgs(sourceArgs, sourceAction === 'fetch' ? 2 : 1, sourceAction === 'fetch' ? 'resources sources fetch SOURCE_ID CANDIDATE_ID' : 'resources sources discover SOURCE_ID');
      const catalog = await store.read();
      const source = catalog.sources.find(item => item.id === sourceArgs[0]);
      if (!source) throw Error('Resource source not found: ' + sourceArgs[0]);
      const discovery = await ResourceSources.discoverSource(source, { search: values.query || '', cursor: values.cursor || '' });
      if (sourceAction === 'discover') return discovery;
      const candidate = discovery.candidates.find(item => item.id === sourceArgs[1]);
      if (!candidate) throw Error('Candidate not found. Run source discovery again and choose one of its IDs.');
      if (candidate.category === 'mcp') return candidate;
      const fetched = await ResourceSources.fetchCandidate(candidate.url, candidate.category);
      return ResourceSources.prepareResourceDraft({ ...fetched, sourceUrl: fetched.url });
    }
  }
  throw Error('Unknown resources action. Use list, read, ontology, ontology-save, mcp, save, remove, enable, tool-enable or sources.');
}

const SESSION_RESOURCE_KINDS = ['skills', 'agents', 'tools'];

function normalizeSessionPolicy(value) {
  const disabled = {};
  for (const kind of SESSION_RESOURCE_KINDS) {
    const source = Array.isArray(value?.disabled?.[kind]) ? value.disabled[kind] : [];
    const unique = new Map();
    for (const item of source) {
      if (typeof item !== 'string' || !item.trim() || item.length > 120 || /[\r\n]/.test(item) || kind === 'tools' && !/^[A-Za-z0-9_]{1,120}$/.test(item)) continue;
      const clean = item.trim();
      if (!unique.has(clean.toLowerCase())) unique.set(clean.toLowerCase(), clean);
    }
    disabled[kind] = [...unique.values()].slice(0, 100);
  }
  const activeAgent = typeof value?.activeAgent === 'string' && value.activeAgent.trim() && value.activeAgent.length <= 120 && !/[\r\n]/.test(value.activeAgent)
    ? value.activeAgent.trim().slice(0, 120)
    : null;
  return { version: 1, disabled, activeAgent };
}

function sessionPolicy(events) {
  const event = [...(Array.isArray(events) ? events : [])].reverse()
    .find(item => item?.kind === 'user' && item.value?.status === 'resource_session_policy');
  return normalizeSessionPolicy(event?.value?.policy);
}

async function sessionResources(args, values) {
  const [action, ...rest] = args;
  const worker = values.sessionResourceWorker;
  if (!worker) throw Error('Session resource operations require the native worker.');
  if (action === 'list') {
    if (rest.length !== 1) throw Error('Usage: resources session list SESSION_ID');
    requireArgs(rest, 1, 'resources session list SESSION_ID');
    const [sessionId] = rest;
    const saved = await worker.dispatch({ op: 'session', session: sessionId });
    return { sessionId, policy: sessionPolicy(saved.events), status: saved.status };
  }
  if (action !== 'set' && action !== 'agent') {
    throw Error('Use resources session list|set|agent.');
  }
  if (action === 'set' && rest.length !== 4) throw Error('Usage: resources session set SESSION_ID skills|agents|tools NAME on|off');
  if (action === 'agent' && rest.length !== 2) throw Error('Usage: resources session agent SESSION_ID NAME|auto');
  const [sessionId, kind, id, state] = rest;
  if (!sessionId) throw Error('A saved session ID is required.');
  const saved = await worker.dispatch({ op: 'session', session: sessionId });
  if (!Array.isArray(saved.events)) throw Error('The saved session has no readable event history.');
  if (saved.status === 'complete') throw Error('Completed sessions cannot be changed.');
  if (saved.status === 'running') throw Error('This session is running. Stop it before changing resources.');
  if (saved.pending !== null && saved.pending !== undefined) throw Error('This session has a pending model turn. Resume or resolve it before changing resources.');

  const policy = sessionPolicy(saved.events);
  if (action === 'set') {
    if (!SESSION_RESOURCE_KINDS.includes(kind)) throw Error('KIND must be skills, agents or tools.');
    if (typeof id !== 'string' || !id.trim() || id.length > 120 || /[\r\n]/.test(id)) throw Error('Resource ID must contain 1–120 characters on one line.');
    if (kind === 'tools' && !/^[A-Za-z0-9_]{1,120}$/.test(id)) throw Error('Tool ID must use letters, numbers or underscores.');
    if (!['on', 'off'].includes(state)) throw Error('Set resource state to on or off.');
    const resourceId = kind === 'tools' ? id.trim() : await resolveSessionResourceId(kind, id, values.workspace, values.globalStorage || process.env.RABBITHOLE_GLOBAL_STORAGE || null);
    const current = policy.disabled[kind];
    const matches = value => value.toLowerCase() === resourceId.toLowerCase();
    if (state === 'off' && !current.some(matches)) {
      if (current.length >= 100) throw Error('A session may disable at most 100 resources in one category.');
      current.push(resourceId);
    }
    if (state === 'on') policy.disabled[kind] = current.filter(value => !matches(value));
    if (kind === 'agents' && state === 'off' && matches(policy.activeAgent || '')) policy.activeAgent = null;
  } else {
    if (typeof kind !== 'string' || !kind.trim() || kind.length > 120 || /[\r\n]/.test(kind)) throw Error('Agent name must contain 1–120 characters on one line, or use auto.');
    const selected = kind.trim().toLowerCase() === 'auto'
      ? null
      : await resolveSessionResourceId('agents', kind, values.workspace, values.globalStorage || process.env.RABBITHOLE_GLOBAL_STORAGE || null);
    if (selected && policy.disabled.agents.some(value => value.toLowerCase() === selected.toLowerCase())) {
      throw Error('The selected agent is disabled for this session. Enable it first with resources session set.');
    }
    policy.activeAgent = selected;
  }
  policy.disabled = Object.fromEntries(SESSION_RESOURCE_KINDS.map(name => [name, [...new Set(policy.disabled[name])].slice(0, 100)]));
  const value = {
    status: 'resource_session_policy',
    policy,
    text: 'Headless session resource switches for later CLI runs. These switches do not grant workspace, command, network or edit permissions.',
  };
  const updated = await worker.dispatch({ op: 'event', session: sessionId, value });
  return { sessionId, policy, status: updated.status };
}

async function resolveSessionResourceId(kind, id, workspace, globalStorage) {
  const projectItems = kind === 'agents'
    ? await AgentLibrary.discoverAgents(workspace)
    : await AgentLibrary.discoverSkills(workspace);
  const globalItems = globalStorage ? (await library(globalStorage).read())[kind] : [];
  const item = [...projectItems, ...globalItems].find(entry => [entry.name, entry.id]
    .some(value => typeof value === 'string' && value.trim().toLowerCase() === id.trim().toLowerCase()));
  if (!item) throw Error((kind === 'agents' ? 'Agent' : 'Skill') + ' resource not found: ' + id);
  return String(item.name || item.id);
}

async function resolvedSessionPolicy(events, workspace, globalStorage) {
  const policy = sessionPolicy(events);
  const [agents, skills, global] = await Promise.all([
    AgentLibrary.discoverAgents(workspace),
    AgentLibrary.discoverSkills(workspace),
    globalStorage ? library(globalStorage).read() : Promise.resolve(null),
  ]);
  const known = (projectItems, globalItems) => new Set([
    ...projectItems.map(item => String(item.name || item.id || '').toLowerCase()),
    ...(globalItems || []).map(item => String(item.name || item.id || '').toLowerCase()),
  ].filter(Boolean));
  const knownAgents = known(agents, global?.agents);
  const knownSkills = known(skills, global?.skills);
  const globallyDisabledAgents = new Set((global?.disabledResources?.agents || []).map(name => String(name).toLowerCase()));
  policy.disabled.agents = policy.disabled.agents.filter(name => knownAgents.has(name.toLowerCase()));
  policy.disabled.skills = policy.disabled.skills.filter(name => knownSkills.has(name.toLowerCase()));
  if (policy.activeAgent && (!knownAgents.has(policy.activeAgent.toLowerCase())
    || globallyDisabledAgents.has(policy.activeAgent.toLowerCase())
    || policy.disabled.agents.some(name => name.toLowerCase() === policy.activeAgent.toLowerCase()))) {
    policy.activeAgent = null;
  }
  return policy;
}

async function skills(args, workspace, values) {
  const [action, ...rest] = args;
  const projectSkills = await AgentLibrary.discoverSkills(workspace);
  const globalStorage = values.globalStorage || process.env.RABBITHOLE_GLOBAL_STORAGE;
  const globalCatalog = globalStorage ? await library(globalStorage).read() : null;
  const disabled = new Set((globalCatalog?.disabledResources?.skills || []).map(id => id.toLowerCase()));
  const globalSkills = globalCatalog?.skills || [];
  const merged = new Map(projectSkills.map(skill => [skill.name.toLowerCase(), skill]));
  for (const skill of globalSkills) merged.set(skill.name.toLowerCase(), skill);
  const available = [...merged.values()];
  if (action === 'list') return available.map(({ name, id, description, path: file, sha256, source }) => ({ name: name || id, description, path: file || null, sha256, source: source || 'project', enabled: source !== 'global' || !disabled.has(String(id || name).toLowerCase()) }));
  if (action === 'read') {
    requireArgs(rest, 1, 'skills read NAME');
    const item = available.find(skill => skill.name.toLowerCase() === rest[0].toLowerCase());
    if (!item) throw Error('Workspace skill not found: ' + rest[0]);
    return item;
  }
  if (action === 'save') {
    requireArgs(rest, 3, 'skills save ID DESCRIPTION CONTENT_FILE [--path PATH --expected-hash HASH]');
    const [id, description, file] = rest;
    const body = await readFile(file);
    const pathOption = values.path || null;
    const hashOption = values.expectedHash || null;
    if (pathOption && !hashOption) throw Error('Editing a skill requires --expected-hash SHA256.');
    return AgentLibrary.saveWorkspaceSkill(workspace, { id, description, body, ...(pathOption ? { path: pathOption, expectedHash: hashOption } : {}) });
  }
  if (action === 'remove') {
    requireArgs(rest, 2, 'skills remove PATH EXPECTED_SHA256');
    return { removed: await AgentLibrary.deleteWorkspaceSkill(workspace, rest[0], rest[1]) };
  }
  throw Error('Unknown skills action. Use list, read, save or remove.');
}

async function agents(args, workspace, values) {
  const [action = 'list', name] = args;
  const project = await AgentLibrary.discoverAgents(workspace);
  const globalStorage = values.globalStorage || process.env.RABBITHOLE_GLOBAL_STORAGE;
  const globalCatalog = globalStorage ? await library(globalStorage).read() : null;
  const disabled = new Set((globalCatalog?.disabledResources?.agents || []).map(id => id.toLowerCase()));
  const merged = new Map(project.map(item => [item.name.toLowerCase(), item]));
  for (const agent of globalCatalog?.agents || []) merged.set(agent.name.toLowerCase(), agent);
  const catalog = [...merged.values()];
  if (action === 'list') return catalog.map(({ name: id, id: resourceId, source, description }) => ({ name: id, source: source || 'project', description, enabled: source !== 'global' || !disabled.has(String(resourceId || id).toLowerCase()) }));
  if (action === 'read') {
    if (!name) throw Error('Usage: agents read NAME');
    const item = catalog.find(agent => agent.name.toLowerCase() === name.toLowerCase());
    if (!item) throw Error('Agent persona not found: ' + name);
    return item;
  }
  throw Error('Unknown agents action. Use list or read.');
}

function validateWorkflowResource(raw, id, scope) {
  const errors = [], warnings = [];
  const idPattern = scope === 'project'
    ? /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/
    : /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
  if (!idPattern.test(String(id || ''))) errors.push(scope === 'project'
    ? 'Project workflow IDs must use 1–100 letters, numbers, underscores or hyphens.'
    : 'Workflow IDs must use 1–100 letters, numbers, dots, underscores or hyphens.');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    errors.push('Workflow must be a JSON object.');
    return { valid: false, id, scope, errors, warnings, layers: [] };
  }
  if (WorkflowEngines.isN8nWorkflow(raw)) {
    try { WorkflowEngines.validateN8n(raw); }
    catch (error) { errors.push(String(error?.message || error)); }
    if (!String(raw.name || '').trim()) errors.push('Workflow name is required.');
    let layers = [];
    if (!errors.length) {
      try {
        const graph = WorkflowEngines.graphFromN8n(raw);
        const remaining = new Set(graph.nodes.map(node => node.id));
        while (remaining.size) {
          const ready = graph.nodes.filter(node => remaining.has(node.id) && (node.dependsOn || []).every(dependency => !remaining.has(dependency)));
          if (!ready.length) { layers.push([...remaining]); break; }
          layers.push(ready.map(node => node.id));
          for (const node of ready) remaining.delete(node.id);
        }
      } catch (error) { errors.push(String(error?.message || error)); }
    }
    return { valid: errors.length === 0, id, scope, engine: 'n8n', stepCount: raw.nodes?.length || 0, errors, warnings, layers };
  }

  let visual;
  try {
    if (raw.format !== undefined && raw.format !== 'suite-tool-workflow/v2') throw Error('Workflow uses an unsupported format.');
    visual = raw.format === 'suite-tool-workflow/v2' || Array.isArray(raw.steps) ? Workflow.fromSuiteWorkflow(raw) : raw;
  } catch (error) {
    errors.push(String(error?.message || error));
    return { valid: false, id, scope, engine: 'native', stepCount: 0, errors, warnings, layers: [] };
  }
  if (!Array.isArray(visual.nodes)) errors.push('Workflow nodes are invalid.');
  const validationNodes = (Array.isArray(visual.nodes) ? visual.nodes : []).map(node => {
    if (!node || typeof node !== 'object' || Array.isArray(node) || node.dependsOn === undefined || Array.isArray(node.dependsOn)) return node;
    errors.push(`Dependencies for “${node.label || node.id || 'step'}” must be a list.`);
    return { ...node, dependsOn: [] };
  });
  const report = Workflow.validateWorkflow({ ...visual, nodes: validationNodes });
  errors.push(...report.errors);
  warnings.push(...report.warnings);
  if (!String(visual.name || '').trim()) errors.push('Workflow name is required.');
  for (const node of visual.nodes || []) {
    if (node?.timeoutMs !== undefined && (!Number.isInteger(node.timeoutMs) || node.timeoutMs < 1 || node.timeoutMs > 600000)) errors.push(`Timeout for “${node.label || node.id}” must be 1–600000 milliseconds.`);
  }
  try {
    const supplied = {};
    for (const [name, spec] of Object.entries(visual.inputs || {})) {
      if (spec?.required !== true || Object.hasOwn(spec, 'default')) continue;
      supplied[name] = spec.type === 'string' ? ''
        : spec.type === 'number' ? 0
          : spec.type === 'boolean' ? false
            : spec.type === 'object' ? {}
              : spec.type === 'array' ? [] : null;
    }
    require('./cli-workflow-relay.cjs').prepareInputs(visual, supplied);
  } catch (error) { errors.push(String(error?.message || error)); }
  if (!errors.length) {
    try {
      const normalized = Workflow.toSuiteWorkflowV2(visual);
      if (Buffer.byteLength(JSON.stringify(normalized), 'utf8') > 64 * 1024) errors.push('Workflow JSON must stay within 64 KiB.');
    } catch (error) { errors.push(String(error?.message || error)); }
  }
  return {
    valid: errors.length === 0, id, scope, engine: 'native',
    stepCount: Array.isArray(visual.nodes) ? visual.nodes.length : 0,
    inputCount: Object.keys(visual.inputs || {}).length,
    errors: [...new Set(errors)], warnings: [...new Set(warnings)], layers: report.layers,
  };
}

async function workflows(args, workspace, values) {
  const [action = 'list', ...rest] = args;
  const global = values.globalStorage || process.env.RABBITHOLE_GLOBAL_STORAGE;
  const projectItems = await AgentLibrary.discoverProjectWorkflows(workspace);
  const globalStore = global ? library(global) : null;
  const globalCatalog = globalStore ? await globalStore.read() : null;
  if (action === 'list') {
    return [
      ...projectItems.map(item => ({ id: item.id, name: item.name, description: item.description, path: item.path, sha256: item.sha256, scope: 'project', format: item.format || 'inert-source' })),
      ...(globalCatalog?.workflows || []).map(item => ({ id: item.id, name: item.name, description: item.description, sha256: item.sha256, scope: 'global', enabled: !globalCatalog.disabledResources.workflows.includes(item.id), format: WorkflowEngines.isN8nWorkflow(JSON.parse(item.content)) ? 'n8n-workflow/v1' : 'suite-tool-workflow/v2' })),
    ];
  }
  if (action === 'export') {
    requireArgs(rest, 1, 'workflows export ID --output FILE');
    if (!values.output) throw Error('workflows export requires --output FILE.');
    const id = rest[0];
    const project = projectItems.find(item => item.id === id);
    const globalItem = globalCatalog?.workflows.find(item => item.id === id);
    let raw;
    let expectedHash;
    if (project) {
      if (!project.path.endsWith('.json')) throw Error('Only JSON workflow resources can be exported as workflow JSON.');
      raw = await AgentLibrary.readProjectWorkflow(workspace, project.path, project.sha256);
      expectedHash = project.sha256;
    } else if (globalItem) {
      try { raw = JSON.parse(globalItem.content); }
      catch { throw Error('Global workflow content is not valid JSON.'); }
      expectedHash = globalItem.sha256;
    } else throw Error('Workflow not found: ' + id);
    const outputPath = path.resolve(workspace, values.output);
    await fs.writeFile(outputPath, JSON.stringify(raw, null, 2) + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
    return { id, scope: project ? 'project' : 'global', sha256: expectedHash, outputPath, format: WorkflowEngines.isN8nWorkflow(raw) ? 'n8n-workflow/v1' : 'suite-tool-workflow/v2' };
  }
  if (action === 'read' || action === 'prompt' || action === 'validate') {
    if (rest.length !== 1) throw Error('Usage: workflows ' + action + ' ID');
    const id = rest[0];
    const project = projectItems.find(item => item.id === id);
    const globalItem = globalCatalog?.workflows.find(item => item.id === id);
    const raw = project ? (project.path.endsWith('.json') ? await AgentLibrary.readProjectWorkflow(workspace, project.path, project.sha256) : project) : globalItem ? JSON.parse(globalItem.content) : null;
    if (!raw) throw Error('Workflow not found: ' + id);
    if (action === 'read') return { scope: project ? 'project' : 'global', workflow: raw };
    if (action === 'validate' && project && !project.path.endsWith('.json')) return {
      valid: false, id, scope: 'project', engine: 'unknown', stepCount: 0,
      errors: ['Only JSON visual or n8n workflows can be validated.'], warnings: [], layers: [],
    };
    if (action === 'validate') return validateWorkflowResource(raw, id, project ? 'project' : 'global');
    if (!raw.steps && !raw.nodes) throw Error('This source is not a native visual workflow.');
    const prompt = Workflow.toRunPrompt(raw.format === 'suite-tool-workflow/v2' || Array.isArray(raw.steps) ? Workflow.fromSuiteWorkflow(raw) : raw);
    if (values.output) {
      const outputPath = path.resolve(workspace, values.output);
      await fs.writeFile(outputPath, prompt + '\n', { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      return { id, prompt, outputPath };
    }
    return { id, prompt };
  }
  if (action === 'publish-n8n') {
    if (rest.length !== 1) throw Error('Usage: workflows publish-n8n ID --n8n-api-base URL [--n8n-api-key-env NAME] [--active]');
    const id = rest[0];
    const project = projectItems.find(item => item.id === id);
    const globalItem = globalCatalog?.workflows.find(item => item.id === id);
    const selected = project || globalItem;
    if (!selected) throw Error('Workflow not found: ' + id);
    let raw;
    if (project) {
      if (!project.path.endsWith('.json')) throw Error('n8n publishing requires a JSON workflow resource.');
      raw = await AgentLibrary.readProjectWorkflow(workspace, project.path, project.sha256);
    } else {
      try { raw = JSON.parse(globalItem.content); }
      catch { throw Error('The selected global workflow contains invalid JSON.'); }
    }
    if (!WorkflowEngines.isN8nWorkflow(raw)) throw Error('Only n8n-native workflow resources can be published to n8n.');
    const apiBase = values.n8nApiBase || process.env.RABBITHOLE_N8N_API_BASE;
    if (!apiBase) throw Error('Provide --n8n-api-base URL or set RABBITHOLE_N8N_API_BASE.');
    const apiKeyEnv = values.n8nApiKeyEnv || 'RABBITHOLE_N8N_API_KEY';
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(apiKeyEnv)) throw Error('--n8n-api-key-env must be a valid environment variable name.');
    const result = await N8nPublisher.publishN8nWorkflow({
      workflow: raw,
      apiBase,
      apiKey: process.env[apiKeyEnv] || '',
      active: values.active === true,
    });
    const graph = WorkflowEngines.graphFromN8n(raw);
    const updated = WorkflowEngines.toN8nWorkflow(graph, { resource: true });
    updated.id = id;
    updated.resourceId = id;
    updated.n8nRemoteId = result.remoteId;
    try {
      if (project) {
        const saved = await AgentLibrary.saveProjectWorkflow(workspace, updated, { sourcePath: project.path, expectedHash: project.sha256 });
        return { ...result, resourceSaved: true, resourcePath: saved.path, resourceHash: saved.sha256 };
      }
      const saved = await globalStore.save('workflows', {
        id,
        description: updated.description,
        content: JSON.stringify(updated, null, 2),
      }, { expectedHash: globalItem.sha256 });
      return { ...result, resourceSaved: true, resourceHash: saved.sha256 };
    } catch (error) {
      throw Error(`n8n workflow ${result.remoteId} was published, but its ID could not be saved to the local resource: ${String(error?.message || error)}`);
    }
  }
  if (action === 'run-relay') {
    if (rest.length !== 1) throw Error('Usage: workflows run-relay ID [--input INPUTS.json] [--relay-url URL] [--yes]');
    const id = rest[0];
    const project = projectItems.find(item => item.id === id);
    const globalItem = globalCatalog?.workflows.find(item => item.id === id);
    const selected = project || globalItem;
    if (!selected) throw Error('Workflow not found: ' + id);
    let raw;
    if (project) {
      if (!project.path.endsWith('.json')) throw Error('Relay execution requires a JSON workflow resource.');
      raw = await AgentLibrary.readProjectWorkflow(workspace, project.path, project.sha256);
    } else {
      try { raw = JSON.parse(globalItem.content); }
      catch { throw Error('The selected global workflow contains invalid JSON.'); }
    }
    if (WorkflowEngines.isN8nWorkflow(raw)) throw Error('The local Suite relay runs native tool workflows; n8n workflows use workflows publish-n8n.');
    const visual = WorkflowEngines.isN8nWorkflow(raw)
      ? WorkflowEngines.graphFromN8n(raw)
      : raw.format === 'suite-tool-workflow/v2' || Array.isArray(raw.steps) ? Workflow.fromSuiteWorkflow(raw) : raw;
    const compiled = WorkflowEngines.toRelayDefinition(visual);
    let inputs = {};
    if (values.input) {
      try { inputs = JSON.parse(await readFile(path.resolve(workspace, values.input))); }
      catch (error) { throw Error('Workflow inputs must be valid JSON: ' + String(error?.message || error)); }
    }
    return require('./cli-workflow-relay.cjs').runRelayWorkflow({
      compiled,
      name: visual.name || selected.name || id,
      inputs,
      workspace,
      relayUrl: values.relayUrl || process.env.RABBITHOLE_RELAY_URL,
      confirm: values.confirmWorkflowRun,
    });
  }
  if (action === 'edit') {
    requireArgs(rest, 2, 'workflows edit ID OPERATIONS.json --scope project|global --expected-hash SHA256');
    const [id, inputPath] = rest;
    const scope = values.scope;
    if (!values.expectedHash) throw Error('Workflow editing requires --expected-hash SHA256 from workflows list.');
    if (scope !== 'project' && scope !== 'global') throw Error('--scope must be project or global.');
    let raw;
    let project = null;
    let globalItem = null;
    if (scope === 'project') {
      project = projectItems.find(item => item.id === id);
      if (!project) throw Error('Project workflow not found: ' + id);
      if (!project.path.endsWith('.json')) throw Error('Only native JSON project workflows can be edited.');
      raw = await AgentLibrary.readProjectWorkflow(workspace, project.path, values.expectedHash);
    } else {
      globalItem = globalCatalog?.workflows.find(item => item.id === id);
      if (!globalItem) throw Error('Global workflow not found: ' + id);
      if (globalItem.sha256 !== values.expectedHash) throw Error('Global workflow changed. Refresh workflows list before editing.');
      try { raw = JSON.parse(globalItem.content); }
      catch { throw Error('Global workflow content is not valid JSON.'); }
    }
    if (raw.format !== undefined && raw.format !== 'suite-tool-workflow/v2') throw Error('Only native visual workflows can be edited with workflows edit.');
    const visual = raw.format === 'suite-tool-workflow/v2' || Array.isArray(raw.steps) ? Workflow.fromSuiteWorkflow(raw) : raw;
    const result = await applyWorkflowEdits(visual, inputPath, workspace);
    const definition = { ...Workflow.toSuiteWorkflowV2(result.workflow), id };
    let saved;
    if (scope === 'project') {
      saved = await AgentLibrary.saveProjectWorkflow(workspace, definition, { sourcePath: project.path, expectedHash: values.expectedHash });
    } else {
      saved = await globalStore.save('workflows', { id, description: definition.description, content: JSON.stringify(definition, null, 2) }, { expectedHash: values.expectedHash });
    }
    return { id, scope, ...saved, operations: result.operations, addedNodeIds: result.addedNodeIds, executed: false };
  }
  if (action === 'edit-n8n') {
    if (rest.length !== 2) throw Error('Usage: workflows edit-n8n ID OPERATIONS.json --scope project|global --expected-hash SHA256');
    const [id, inputPath] = rest;
    const scope = values.scope;
    if (!values.expectedHash) throw Error('n8n workflow editing requires --expected-hash SHA256 from workflows list.');
    if (scope !== 'project' && scope !== 'global') throw Error('--scope must be project or global.');
    let project = null, globalItem = null, raw;
    if (scope === 'project') {
      project = projectItems.find(item => item.id === id);
      if (!project) throw Error('Project workflow not found: ' + id);
      if (!project.path.endsWith('.json')) throw Error('Only n8n JSON workflows can be edited with workflows edit-n8n.');
      raw = await AgentLibrary.readProjectWorkflow(workspace, project.path, values.expectedHash);
    } else {
      globalItem = globalCatalog?.workflows.find(item => item.id === id);
      if (!globalItem) throw Error('Global workflow not found: ' + id);
      if (globalItem.sha256 !== values.expectedHash) throw Error('Global workflow changed. Refresh workflows list before editing.');
      try { raw = JSON.parse(globalItem.content); }
      catch { throw Error('Global workflow content is not valid JSON.'); }
    }
    if (!WorkflowEngines.isN8nWorkflow(raw)) throw Error('Only n8n workflow resources can be edited with workflows edit-n8n.');
    const result = await applyN8nWorkflowEdits(raw, inputPath, workspace);
    const remoteId = raw.format === 'n8n-workflow/v1' ? raw.n8nRemoteId : raw.id;
    const definition = {
      ...result.workflow,
      format: 'n8n-workflow/v1', id, resourceId: id,
      n8nRemoteId: typeof remoteId === 'string' ? remoteId : '',
    };
    WorkflowEngines.validateN8n(definition);
    let saved;
    if (scope === 'project') {
      saved = await AgentLibrary.saveProjectWorkflow(workspace, definition, { sourcePath: project.path, expectedHash: values.expectedHash });
    } else {
      saved = await globalStore.save('workflows', { id, description: definition.description || '', content: JSON.stringify(definition, null, 2) }, { expectedHash: values.expectedHash });
    }
    return { id, scope, ...saved, format: 'n8n-workflow/v1', operations: result.operations, executed: false };
  }
  if (action === 'save-n8n') {
    requireArgs(rest, 2, 'workflows save-n8n ID N8N_WORKFLOW.json [--scope project|global --source-path PATH --expected-hash SHA256]');
    const [id, file] = rest;
    const raw = JSON.parse(await readFile(file));
    if (WorkflowEngines.isN8nWorkflow(raw)) throw Error('Use workflows save-n8n for n8n workflow JSON.');
    const validated = WorkflowEngines.validateN8n(raw);
    const remoteId = raw.format === 'n8n-workflow/v1' ? raw.n8nRemoteId : raw.id;
    const definition = {
      ...validated,
      format: 'n8n-workflow/v1',
      id,
      resourceId: id,
      n8nRemoteId: typeof remoteId === 'string' ? remoteId : '',
    };
    WorkflowEngines.validateN8n(definition);
    const scope = values.scope || 'project';
    let saved;
    if (scope === 'global') {
      if (!globalStore) throw Error('Global workflow saves require --global-storage PATH.');
      saved = await globalStore.save('workflows', { id, description: definition.description || '', content: JSON.stringify(definition, null, 2) }, { expectedHash: values.expectedHash || null });
    } else if (scope === 'project') {
      saved = await AgentLibrary.saveProjectWorkflow(workspace, definition, { sourcePath: values.sourcePath || null, expectedHash: values.expectedHash || null });
    } else throw Error('--scope must be project or global.');
    return { id, scope, ...saved, format: 'n8n-workflow/v1', executed: false };
  }
  if (action === 'save') {
    requireArgs(rest, 2, 'workflows save ID CONTENT_FILE [--scope project|global] [--expected-hash SHA256]');
    const [id, file] = rest;
    const raw = JSON.parse(await readFile(file));
    const visual = raw.format === 'suite-tool-workflow/v2' || Array.isArray(raw.steps) ? Workflow.fromSuiteWorkflow(raw) : raw;
    const report = Workflow.validateWorkflow(visual);
    if (!report.valid) throw Error(report.errors[0] || 'Invalid visual workflow.');
    const definition = { ...Workflow.toSuiteWorkflowV2(visual), id };
    const scope = values.scope || 'project';
    if (scope === 'global') {
      if (!globalStore) throw Error('Global workflow saves require --global-storage PATH.');
      return globalStore.save('workflows', { id, description: definition.description, content: JSON.stringify(definition, null, 2) }, { expectedHash: values.expectedHash || null });
    }
    if (scope !== 'project') throw Error('--scope must be project or global.');
    return AgentLibrary.saveProjectWorkflow(workspace, definition, { sourcePath: values.sourcePath || null, expectedHash: values.expectedHash || null });
  }
  if (action === 'remove') {
    requireArgs(rest, 1, 'workflows remove ID --scope project|global --expected-hash SHA256');
    const id = rest[0], scope = values.scope;
    if (!values.expectedHash) throw Error('Workflow removal requires --expected-hash SHA256.');
    if (scope === 'global') {
      if (!globalStore) throw Error('Global workflow removal requires --global-storage PATH.');
      return { removed: await globalStore.remove('workflows', id, values.expectedHash) };
    }
    if (scope !== 'project') throw Error('--scope must be project or global.');
    const selected = projectItems.find(item => item.id === id);
    if (!selected) throw Error('Project workflow not found: ' + id);
    return { removed: await AgentLibrary.deleteProjectWorkflow(workspace, selected.path, values.expectedHash) };
  }
  throw Error('Unknown workflows action. Use list, read, validate, prompt, edit, edit-n8n, save, save-n8n, remove, publish-n8n or run-relay.');
}

function isMutation(group, args, values) {
  const [first, second] = args;
  if (group === 'resources') return ['save', 'remove', 'enable', 'tool-enable', 'ontology-save'].includes(first) || first === 'sources' && ['add', 'remove', 'restore-defaults'].includes(second) || first === 'session' && ['set', 'agent'].includes(second);
  if (group === 'skills') return ['save', 'remove'].includes(first);
  if (group === 'workflows') return ['edit', 'edit-n8n', 'save', 'save-n8n', 'remove', 'publish-n8n'].includes(first);
  return false;
}

async function run({ group, args, workspace, values, worker = null }) {
  const root = path.resolve(workspace || '.');
  await fs.realpath(root);
  if (group === 'resources') return resources(args, { ...values, workspace: root, sessionResourceWorker: worker });
  if (group === 'skills') return skills(args, root, values);
  if (group === 'agents') return agents(args, root, values);
  if (group === 'workflows') return workflows(args, root, values);
  throw Error('Unknown resource command group.');
}

module.exports = { run, isMutation, sessionPolicy, resolvedSessionPolicy };
