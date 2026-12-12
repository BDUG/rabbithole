'use strict';

const crypto = require('node:crypto');

const MAX_BYTES = 64 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const TOOL_ID = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,79}$/;

function clone(value) { return JSON.parse(JSON.stringify(value)); }

function safeJson(value, depth = 0) {
  if (depth > 20) throw Error('Workflow data exceeds the supported nesting depth.');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) { for (const item of value) safeJson(item, depth + 1); return; }
  if (!value || typeof value !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(value))) throw Error('Workflow data must contain plain JSON values.');
  for (const [key, item] of Object.entries(value)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) throw Error('Workflow data contains a prohibited property.');
    safeJson(item, depth + 1);
  }
}

function isN8nWorkflow(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && (value.format === 'n8n-workflow/v1'
      || Array.isArray(value.nodes) && value.nodes.length > 0
        && value.nodes.every(node => node && typeof node === 'object' && typeof node.name === 'string' && typeof node.type === 'string' && node.kind === undefined)
        && value.connections && typeof value.connections === 'object' && !Array.isArray(value.connections));
}

function validateN8n(value) {
  if (!isN8nWorkflow(value)) throw Error('Expected an n8n workflow JSON object with nodes and connections.');
  safeJson(value);
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_BYTES) throw Error('Workflow JSON must stay within 64 KiB.');
  if (!Array.isArray(value.nodes) || value.nodes.length < 1 || value.nodes.length > 100) throw Error('An n8n workflow needs 1–100 nodes.');
  if (!value.connections || typeof value.connections !== 'object' || Array.isArray(value.connections)) throw Error('n8n workflow connections must be a JSON object.');
  const names = new Set(), ids = new Set();
  for (const [index, node] of value.nodes.entries()) {
    if (!node || typeof node !== 'object' || Array.isArray(node) || typeof node.name !== 'string' || !node.name.trim() || node.name.length > 120 || typeof node.type !== 'string' || !node.type.trim() || node.type.length > 200 || !node.parameters || typeof node.parameters !== 'object' || Array.isArray(node.parameters)) throw Error(`n8n node ${index + 1} needs a name, type and parameters object.`);
    if (names.has(node.name)) throw Error(`n8n node name “${node.name}” is duplicated.`);
    names.add(node.name);
    if (node.id !== undefined) {
      if (typeof node.id !== 'string' || !node.id || node.id.length > 120 || ids.has(node.id)) throw Error(`n8n node ${index + 1} has an invalid or duplicate ID.`);
      ids.add(node.id);
    }
    if (node.position !== undefined && (!Array.isArray(node.position) || node.position.length !== 2 || node.position.some(item => typeof item !== 'number' || !Number.isFinite(item)))) throw Error(`n8n node “${node.name}” has an invalid position.`);
  }
  for (const [source, outputs] of Object.entries(value.connections)) {
    if (!names.has(source) || !outputs || typeof outputs !== 'object' || Array.isArray(outputs)) throw Error(`n8n connections refer to an unknown source node “${source}”.`);
    for (const [kind, ports] of Object.entries(outputs)) {
      if (!/^[A-Za-z][A-Za-z0-9_-]{0,40}$/.test(kind) || !Array.isArray(ports) || ports.length > 64) throw Error(`n8n connections for “${source}” are invalid.`);
      for (const port of ports) {
        if (!Array.isArray(port) || port.length > 128) throw Error(`n8n output connections for “${source}” are invalid.`);
        for (const edge of port) if (!edge || typeof edge !== 'object' || Array.isArray(edge) || !names.has(edge.node) || typeof edge.type !== 'string' || !Number.isInteger(edge.index) || edge.index < 0 || edge.index > 63) throw Error(`n8n connection from “${source}” points to an invalid node.`);
      }
    }
  }
  return clone(value);
}

function graphFromN8n(value) {
  const raw = validateN8n(value);
  const identity = String(raw.id || raw.name || crypto.randomBytes(8).toString('hex'));
  const resourceId = String(raw.resourceId || `n8n-workflow-${crypto.createHash('sha256').update(identity).digest('hex').slice(0, 16)}`);
  if (!ID.test(resourceId)) throw Error('n8n resource ID must use letters, numbers, dots, underscores or hyphens.');
  const ids = new Set();
  const nodes = raw.nodes.map((node, index) => {
    let nodeId = String(node.id || crypto.randomUUID());
    if (ids.has(nodeId)) nodeId = `n8n-node-${index + 1}-${crypto.createHash('sha1').update(nodeId).digest('hex').slice(0, 6)}`;
    ids.add(nodeId);
    return {
      id: nodeId,
      kind: 'tool',
      ref: node.type,
      label: node.name,
      args: clone(node.parameters),
      dependsOn: [],
      _engineData: Object.fromEntries(Object.entries(node).filter(([key]) => !['type', 'parameters'].includes(key))),
    };
  });
  const idByName = new Map(raw.nodes.map((node, index) => [node.name, nodes[index].id]));
  for (const [source, outputs] of Object.entries(raw.connections)) {
    const sourceId = idByName.get(source);
    for (const ports of Object.values(outputs || {})) for (const port of ports || []) for (const edge of port || []) {
      const targetId = idByName.get(edge.node);
      const target = nodes.find(item => item.id === targetId);
      if (target && sourceId && !target.dependsOn.includes(sourceId)) target.dependsOn.push(sourceId);
    }
  }
  const metadata = Object.fromEntries(Object.entries(raw).filter(([key]) => !['id', 'resourceId', 'n8nRemoteId', 'name', 'description', 'nodes', 'connections', 'format'].includes(key)));
  return {
    engine: 'n8n',
    id: resourceId,
    name: String(raw.name || 'n8n workflow'),
    description: String(raw.description || ''),
    inputs: {},
    nodes,
    remoteId: String(raw.format === 'n8n-workflow/v1' ? raw.n8nRemoteId || '' : raw.id && /^[a-z0-9-]{8,100}$/i.test(raw.id) ? raw.id : ''),
    engineMetadata: metadata,
    engineConnections: clone(raw.connections),
    connectionsDirty: false,
  };
}

function n8nConnections(workflow) {
  if (!workflow.connectionsDirty && workflow.engineConnections && typeof workflow.engineConnections === 'object') {
    const nodeByOriginalName = new Map(workflow.nodes.filter(node => typeof node._engineData?.name === 'string').map(node => [node._engineData.name, node]));
    const nameByNode = new Map(workflow.nodes.map(node => [node.id, String(node.label || node.ref || node.id)]));
    const connections = {};
    for (const [source, outputs] of Object.entries(workflow.engineConnections)) {
      const sourceNode = nodeByOriginalName.get(source);
      if (!sourceNode) continue;
      const nextOutputs = {};
      for (const [kind, ports] of Object.entries(outputs || {})) {
        nextOutputs[kind] = (ports || []).map(port => (port || []).filter(edge => nodeByOriginalName.has(edge.node)).map(edge => ({
          ...clone(edge),
          node: nameByNode.get(nodeByOriginalName.get(edge.node).id),
        })));
      }
      connections[String(sourceNode.label || sourceNode.ref || sourceNode.id)] = nextOutputs;
    }
    return connections;
  }
  const names = new Map(workflow.nodes.map(node => [node.id, String(node.label || node.ref || node.id)]));
  const connections = {};
  for (const target of workflow.nodes) {
    for (const sourceId of target.dependsOn || []) {
      const sourceName = names.get(sourceId), targetName = names.get(target.id);
      if (!sourceName || !targetName) continue;
      if (!connections[sourceName]) connections[sourceName] = { main: [[]] };
      connections[sourceName].main[0].push({ node: targetName, type: 'main', index: 0 });
    }
  }
  return connections;
}

function toN8nWorkflow(workflow, { resource = false, includeRemoteId = true } = {}) {
  if (!workflow || workflow.engine !== 'n8n' || !Array.isArray(workflow.nodes)) throw Error('Select an n8n workflow first.');
  const nodes = workflow.nodes.map(node => ({
    ...(node._engineData && typeof node._engineData === 'object' ? clone(node._engineData) : {}),
    id: String(node._engineData?.id || node.id),
    name: String(node.label || node.ref || node.id),
    type: String(node.ref || ''),
    parameters: clone(node.args || {}),
  }));
  const raw = {
    ...(workflow.engineMetadata && typeof workflow.engineMetadata === 'object' ? clone(workflow.engineMetadata) : {}),
    name: String(workflow.name || 'n8n workflow'),
    description: String(workflow.description || ''),
    nodes,
    connections: n8nConnections(workflow),
    settings: workflow.engineMetadata?.settings && typeof workflow.engineMetadata.settings === 'object' ? clone(workflow.engineMetadata.settings) : {},
  };
  if (includeRemoteId && workflow.remoteId) raw.id = String(workflow.remoteId);
  if (resource) {
    raw.format = 'n8n-workflow/v1';
    raw.id = String(workflow.id || 'n8n-workflow');
    raw.resourceId = String(workflow.id || 'n8n-workflow');
    raw.n8nRemoteId = String(workflow.remoteId || '');
  }
  safeJson(raw);
  if (Buffer.byteLength(JSON.stringify(raw), 'utf8') > MAX_BYTES) throw Error('Workflow JSON must stay within 64 KiB.');
  validateN8n({ ...raw, format: 'n8n-workflow/v1' });
  return raw;
}

function toN8nApiPayload(workflow) {
  const raw = toN8nWorkflow(workflow, { includeRemoteId: false });
  const payload = { name: raw.name, description: raw.description, nodes: raw.nodes, connections: raw.connections };
  for (const key of ['settings', 'staticData', 'pinData']) {
    if (raw[key] !== undefined) payload[key] = raw[key];
  }
  safeJson(payload);
  if (Buffer.byteLength(JSON.stringify(payload), 'utf8') > MAX_BYTES) throw Error('Workflow JSON must stay within 64 KiB.');
  return payload;
}

function toRelayDefinition(workflow) {
  if (!workflow || workflow.engine === 'n8n') throw Error('Only native Suite tool workflows can run in the local relay.');
  const nodes = Array.isArray(workflow.nodes) ? workflow.nodes : [];
  if (!nodes.length || nodes.length > 16) throw Error('The local relay supports 1–16 native tool steps per run.');
  if (nodes.some(node => !node || typeof node !== 'object' || Array.isArray(node))) throw Error('Relay workflow steps must be objects.');
  if (nodes.some(node => node.kind !== 'tool')) throw Error('The local relay runs native tool steps. Agent, skill and reviewer references stay available for prompt drafting and orchestration.');
  const ids = new Set();
  for (const node of nodes) {
    if (!node || typeof node !== 'object' || Array.isArray(node) || typeof node.id !== 'string' || !TOOL_ID.test(node.id) || ids.has(node.id)) throw Error('Relay workflow steps need unique IDs using letters, numbers, underscores or hyphens (1–80 characters).');
    ids.add(node.id);
    if (!Array.isArray(node.dependsOn) || node.dependsOn.some(id => typeof id !== 'string')) throw Error(`Dependencies for “${node.label || node.id}” must be a list of step IDs.`);
    if (node.onFailure !== undefined && node.onFailure !== 'stop' || node.timeoutMs !== undefined || node.condition !== undefined && (typeof node.condition !== 'string' || node.condition.trim())) throw Error('The local relay executor currently supports stop-on-failure steps without per-step timeout or condition settings.');
    if (typeof node.ref !== 'string' || !node.ref.trim()) throw Error(`Step “${node.label || node.id}” needs a native tool target.`);
    if (!node.args || typeof node.args !== 'object' || Array.isArray(node.args)) throw Error(`Arguments for “${node.label || node.id}” must be an object.`);
  }
  for (const node of nodes) for (const dependency of node.dependsOn) {
    if (dependency === node.id) throw Error(`Step “${node.label || node.id}” cannot depend on itself.`);
    if (!ids.has(dependency)) throw Error(`Step “${node.label || node.id}” depends on missing step “${dependency}”.`);
  }
  const ordered = [];
  const remaining = new Set(nodes.map(node => node.id));
  while (remaining.size) {
    const ready = nodes.filter(node => remaining.has(node.id) && (node.dependsOn || []).every(id => !remaining.has(id)));
    if (!ready.length) throw Error('Workflow dependencies contain a cycle or missing step.');
    for (const node of ready) { ordered.push(node); remaining.delete(node.id); }
  }
  const used = new Set();
  const steps = ordered.map(node => {
    if (!TOOL_ID.test(node.id) || used.has(node.id)) throw Error(`Step ID “${node.id}” cannot be used by the relay workflow store.`);
    used.add(node.id);
    return { id: node.id, tool: node.ref, args: clone(node.args), dependsOn: [...(node.dependsOn || [])] };
  });
  const inputs = workflow.inputs === undefined ? {} : workflow.inputs;
  if (!inputs || typeof inputs !== 'object' || Array.isArray(inputs)) throw Error('Workflow inputs must be a JSON object.');
  const definition = { format: 'suite-tool-workflow/v2', name: String(workflow.name || ''), description: String(workflow.description || workflow.name || ''), inputs: clone(inputs), steps };
  safeJson(definition);
  if (Buffer.byteLength(JSON.stringify(definition), 'utf8') > MAX_BYTES) throw Error('Workflow JSON must stay within 64 KiB.');
  return { definition, ordered, id: 'vscode_' + crypto.createHash('sha256').update(String(workflow.id || workflow.name || 'workflow')).digest('hex').slice(0, 40) };
}

module.exports = { isN8nWorkflow, validateN8n, graphFromN8n, toN8nWorkflow, toN8nApiPayload, toRelayDefinition };
