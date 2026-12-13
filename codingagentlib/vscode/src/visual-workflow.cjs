'use strict';

const ALLOWED_KINDS = ['agent', 'skill', 'tool', 'reviewer'];
const ON_FAILURE_MODES = ['stop', 'continue', 'retry'];
const MAX_WORKFLOW_STEPS = 100;

let idCounter = 0;
function nextNodeId(nodes) {
  const existing = new Set((nodes || []).map((n) => n.id));
  let idx = (nodes || []).length + 1;
  let candidate;
  do {
    idCounter = (idCounter + 1) % 46656;
    candidate = `n${idx}_${Date.now().toString(36).slice(-4)}${idCounter.toString(36)}`;
    idx++;
  } while (existing.has(candidate));
  return candidate;
}

function emptyWorkflow(name = 'Visual Workflow') {
  return {
    id: 'visual-workflow-' + Date.now().toString(36),
    name,
    description: 'Visual workflow of agents, skills, tools, and parallel review steps.',
    inputs: {},
    nodes: [],
  };
}

const TEMPLATES = [
  {
    id: 'implement-verify-review',
    name: 'Implement, Verify & Review',
    description: 'Plan, implement changes, run verification, and run parallel review.',
    nodes: [
      { id: 'plan', kind: 'agent', ref: 'planner', label: 'Plan changes', args: {}, dependsOn: [] },
      { id: 'impl', kind: 'agent', ref: 'implementer', label: 'Implement solution', args: {}, dependsOn: ['plan'] },
      { id: 'verify', kind: 'tool', ref: 'python3', label: 'Run verification', args: {}, dependsOn: ['impl'] },
      { id: 'review', kind: 'reviewer', ref: 'parallel-reviewer', label: 'Parallel Review', args: {}, dependsOn: ['verify'] },
    ],
  },
  {
    id: 'parallel-audit',
    name: 'Parallel Security & Quality Audit',
    description: 'Run skill audit and tool checks in parallel before synthesizing.',
    nodes: [
      { id: 'sec', kind: 'skill', ref: 'sec-audit', label: 'Security audit', args: {}, dependsOn: [] },
      { id: 'diag', kind: 'tool', ref: 'read_file', label: 'Inspect target files', args: {}, dependsOn: [] },
      { id: 'judge', kind: 'reviewer', ref: 'parallel-reviewer', label: 'Synthesize & Judge', args: {}, dependsOn: ['sec', 'diag'] },
    ],
  },
];

function fromTemplate(templateId) {
  const tpl = TEMPLATES.find((t) => t.id === templateId);
  if (!tpl) throw Error('Unknown workflow template: ' + templateId);
  return {
    id: tpl.id + '-' + Date.now().toString(36).slice(-4),
    name: tpl.name,
    description: tpl.description,
    inputs: {},
    nodes: tpl.nodes.map((n) => ({ ...n, args: { ...(n.args || {}) }, dependsOn: [...(n.dependsOn || [])] })),
  };
}

function hasCycle(nodes, fromId, toId) {
  if (fromId === toId) return true;
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const stack = [fromId];
  const seen = new Set();
  while (stack.length) {
    const cur = stack.pop();
    if (cur === toId) return true;
    if (seen.has(cur)) continue;
    seen.add(cur);
    const node = byId.get(cur);
    for (const dep of node?.dependsOn || []) stack.push(dep);
  }
  return false;
}

function validateWorkflow(wf) {
  const errors = [];
  const warnings = [];
  if (!wf || typeof wf !== 'object') {
    return { valid: false, errors: ['Workflow must be an object.'], warnings, layers: [] };
  }
  const nodes = Array.isArray(wf.nodes) ? wf.nodes : [];
  if (nodes.length > MAX_WORKFLOW_STEPS) {
    errors.push(`A workflow can contain at most ${MAX_WORKFLOW_STEPS} steps.`);
  }
  if (!nodes.length) {
    warnings.push('Workflow has no steps yet.');
    return { valid: true, errors, warnings, layers: [] };
  }
  const byId = new Map();
  for (let i = 0; i < nodes.length; i++) {
    const n = nodes[i];
    if (!n || typeof n !== 'object') {
      errors.push(`Step #${i + 1} is invalid.`);
      continue;
    }
    if (!n.id || typeof n.id !== 'string') {
      errors.push(`Step #${i + 1} is missing an id.`);
      continue;
    }
    if (byId.has(n.id)) {
      errors.push(`Duplicate step id "${n.id}".`);
    } else {
      byId.set(n.id, n);
    }
    if (!ALLOWED_KINDS.includes(n.kind)) {
      errors.push(`Step "${n.label || n.id}" has unsupported kind "${n.kind}".`);
    }
    if (!String(n.ref || '').trim()) {
      errors.push(`Step "${n.label || n.id}" must select a target ref.`);
    }
    if (n._argsError) {
      errors.push(`Step "${n.label || n.id}" has invalid JSON args: ${n._argsError}`);
    } else if (n.args !== undefined && (typeof n.args !== 'object' || n.args === null || Array.isArray(n.args))) {
      errors.push(`Step "${n.label || n.id}" args must be a JSON object.`);
    }
    if (n.onFailure !== undefined && !ON_FAILURE_MODES.includes(n.onFailure)) {
      errors.push(`Step "${n.label || n.id}" has invalid onFailure mode "${n.onFailure}".`);
    }
  }

  for (const n of nodes) {
    if (!n?.id) continue;
    for (const dep of n.dependsOn || []) {
      if (dep === n.id) errors.push(`Step "${n.label || n.id}" cannot depend on itself.`);
      else if (!byId.has(dep)) errors.push(`Step "${n.label || n.id}" depends on missing step "${dep}".`);
    }
  }

  // Kahn's algorithm for cycle detection + parallel execution layers
  const inDegree = new Map();
  const dependents = new Map();
  for (const n of byId.values()) {
    const validDeps = [...new Set((n.dependsOn || []).filter((d) => byId.has(d) && d !== n.id))];
    inDegree.set(n.id, validDeps.length);
    for (const d of validDeps) {
      if (!dependents.has(d)) dependents.set(d, []);
      dependents.get(d).push(n.id);
    }
  }

  const layers = [];
  let queue = [...byId.keys()].filter((id) => inDegree.get(id) === 0);
  let visited = 0;
  while (queue.length) {
    layers.push(queue);
    const nextQueue = [];
    for (const id of queue) {
      visited++;
      for (const child of dependents.get(id) || []) {
        const deg = inDegree.get(child) - 1;
        inDegree.set(child, deg);
        if (deg === 0) nextQueue.push(child);
      }
    }
    queue = nextQueue;
  }

  if (visited < byId.size) {
    errors.push('Workflow graph contains a dependency cycle.');
  }

  if (!String(wf.name || '').trim()) {
    warnings.push('Workflow name is empty.');
  }

  return { valid: errors.length === 0, errors, warnings, layers };
}

function executionLayers(wf) {
  const report = validateWorkflow(wf);
  if (!report.valid) throw Error(report.errors[0] || 'Invalid workflow graph.');
  const byId = new Map((wf.nodes || []).map((n) => [n.id, n]));
  return report.layers.map((layer) => layer.map((id) => byId.get(id)).filter(Boolean));
}

function topologicalOrder(wf) {
  return executionLayers(wf).flat();
}

function addNode(wf, { kind = 'tool', ref = '', label = '', args = {}, dependsOn } = {}) {
  if (!ALLOWED_KINDS.includes(kind)) throw Error('Unsupported workflow node kind: ' + kind);
  const nodes = [...(wf.nodes || [])];
  if (nodes.length >= MAX_WORKFLOW_STEPS) {
    throw Error(`A workflow can contain at most ${MAX_WORKFLOW_STEPS} steps.`);
  }
  const id = nextNodeId(nodes);
  const prev = nodes.at(-1);
  nodes.push({
    id,
    kind,
    ref: String(ref || '').trim(),
    label: String(label || ref || kind).trim(),
    args: args && typeof args === 'object' && !Array.isArray(args) ? args : {},
    dependsOn: Array.isArray(dependsOn) ? [...dependsOn] : (prev ? [prev.id] : []),
  });
  return { ...wf, nodes };
}

function updateNode(wf, id, patch = {}) {
  const nodes = (wf.nodes || []).map((n) => (n.id === id ? { ...n, ...patch } : { ...n, dependsOn: [...(n.dependsOn || [])] }));
  if (patch.dependsOn !== undefined) {
    const report = validateWorkflow({ ...wf, nodes });
    if (!report.valid && report.errors.some((e) => /cycle/i.test(e))) {
      throw Error('Connection would create a cycle.');
    }
  }
  return { ...wf, nodes };
}

function duplicateNode(wf, id) {
  const nodes = [...(wf.nodes || [])];
  const src = nodes.find((n) => n.id === id);
  if (!src) return wf;
  if (nodes.length >= MAX_WORKFLOW_STEPS) {
    throw Error(`A workflow can contain at most ${MAX_WORKFLOW_STEPS} steps.`);
  }
  const copyId = nextNodeId(nodes);
  nodes.push({
    ...src,
    id: copyId,
    label: (src.label || src.ref || src.kind) + ' (copy)',
    args: src.args ? JSON.parse(JSON.stringify(src.args)) : {},
    dependsOn: [...(src.dependsOn || [])],
  });
  return { ...wf, nodes };
}

function connectNodes(wf, fromId, toId) {
  const nodes = (wf.nodes || []).map((n) => ({ ...n, dependsOn: [...(n.dependsOn || [])] }));
  const target = nodes.find((n) => n.id === toId);
  if (!target || !nodes.some((n) => n.id === fromId)) return wf;
  if (hasCycle(nodes, fromId, toId)) throw Error('Connection would create a cycle.');
  if (!target.dependsOn.includes(fromId)) target.dependsOn.push(fromId);
  return { ...wf, nodes };
}

function disconnectNodes(wf, fromId, toId) {
  const nodes = (wf.nodes || []).map((n) =>
    n.id === toId
      ? { ...n, dependsOn: (n.dependsOn || []).filter((d) => d !== fromId) }
      : { ...n, dependsOn: [...(n.dependsOn || [])] }
  );
  return { ...wf, nodes };
}

function removeNode(wf, id) {
  const nodes = (wf.nodes || [])
    .filter((n) => n.id !== id)
    .map((n) => ({ ...n, dependsOn: (n.dependsOn || []).filter((d) => d !== id) }));
  return { ...wf, nodes };
}

function moveNode(wf, id, delta) {
  const nodes = [...(wf.nodes || [])];
  const idx = nodes.findIndex((n) => n.id === id);
  const next = idx + delta;
  if (idx < 0 || next < 0 || next >= nodes.length) return wf;
  const [item] = nodes.splice(idx, 1);
  nodes.splice(next, 0, item);
  return { ...wf, nodes };
}

function fromSuiteWorkflow(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Expected a native workflow JSON object.');
  if (raw.format === 'rabbithole-agent-workflow/v1') {
    if (!Array.isArray(raw.steps) || raw.steps.length > 64) throw Error('RabbitHole agent workflows need at most 64 steps.');
    const steps = raw.steps.map(step => {
      if (!step || !['agent', 'skill', 'tool', 'mcp'].includes(step.kind) || typeof step.ref !== 'string' || !step.ref.trim() || !step.args || typeof step.args !== 'object' || Array.isArray(step.args)) throw Error('RabbitHole agent workflow steps are invalid.');
      return {
        id: step.id,
        kind: step.kind === 'mcp' ? 'tool' : step.kind,
        ref: step.kind === 'mcp' ? 'mcp:' + step.ref : step.ref,
        label: step.label || step.ref,
        args: step.args,
        dependsOn: step.dependsOn || [],
      };
    });
    return fromSuiteWorkflow({ format: 'suite-tool-workflow/v2', id: raw.id, name: raw.name, description: raw.description, inputs: raw.inputs || {}, steps });
  }
  if (raw.format !== undefined && raw.format !== 'suite-tool-workflow/v2') throw Error('This workflow uses another format. Recreate it in the native designer with connected tools.');
  if (raw.format === 'suite-tool-workflow/v2' && !Array.isArray(raw.steps)) throw Error('suite-tool-workflow/v2 workflows need a steps array.');
  if (raw.inputs !== undefined && (!raw.inputs || typeof raw.inputs !== 'object' || Array.isArray(raw.inputs))) throw Error('Workflow inputs must be a JSON object.');
  const steps = Array.isArray(raw.steps) ? raw.steps : [];
  if (steps.some(step => !step || typeof step !== 'object' || Array.isArray(step) || !ALLOWED_KINDS.includes(step.kind) || !String(step.ref || step.tool || '').trim() || step.args !== undefined && (!step.args || typeof step.args !== 'object' || Array.isArray(step.args)) || step.dependsOn !== undefined && (!Array.isArray(step.dependsOn) || step.dependsOn.some(id => typeof id !== 'string')) || step.onFailure !== undefined && !ON_FAILURE_MODES.includes(step.onFailure) || step.timeoutMs !== undefined && (!Number.isInteger(step.timeoutMs) || step.timeoutMs < 1 || step.timeoutMs > 600000) || step.condition !== undefined && typeof step.condition !== 'string')) throw Error('Native workflow steps need a supported kind, target ref and valid settings.');
  return {
    id: String(raw.id || 'visual-workflow'),
    name: String(raw.name || raw.id || 'Visual Workflow'),
    description: String(raw.description || ''),
    inputs: raw.inputs && typeof raw.inputs === 'object' && !Array.isArray(raw.inputs) ? raw.inputs : {},
    nodes: steps.map((s, idx) => ({
      id: String(s.id || `n${idx + 1}`),
      kind: ALLOWED_KINDS.includes(s.kind) ? s.kind : 'tool',
      ref: String(s.ref || s.tool || ''),
      label: String(s.label || s.ref || s.tool || `Step ${idx + 1}`),
      args: s.args && typeof s.args === 'object' && !Array.isArray(s.args) ? s.args : {},
      dependsOn: Array.isArray(s.dependsOn) ? s.dependsOn.map(String) : [],
      ...(ON_FAILURE_MODES.includes(s.onFailure) ? { onFailure: s.onFailure } : {}),
      ...(Number.isInteger(s.timeoutMs) && s.timeoutMs > 0 ? { timeoutMs: s.timeoutMs } : {}),
      ...(typeof s.condition === 'string' && s.condition.trim() ? { condition: s.condition.trim() } : {}),
    })),
  };
}

function toSuiteWorkflowV2(wf) {
  const report = validateWorkflow(wf);
  if (!report.valid) throw Error(report.errors[0] || 'Invalid visual workflow');
  const ordered = topologicalOrder(wf);
  const steps = ordered.map((n) => ({
    id: n.id,
    kind: n.kind,
    tool: n.kind === 'tool' ? (n.ref || 'read_file') : n.kind === 'reviewer' ? 'summarize_research' : n.kind,
    ref: n.ref,
    label: n.label,
    args: n.args || {},
    dependsOn: n.dependsOn || [],
    ...(n.onFailure && n.onFailure !== 'stop' ? { onFailure: n.onFailure } : {}),
    ...(Number.isInteger(n.timeoutMs) && n.timeoutMs > 0 ? { timeoutMs: n.timeoutMs } : {}),
    ...(typeof n.condition === 'string' && n.condition.trim() ? { condition: n.condition.trim() } : {}),
  }));
  return {
    format: 'suite-tool-workflow/v2',
    id: wf.id || 'visual-workflow',
    name: wf.name || 'Visual Workflow',
    description: wf.description || '',
    inputs: wf.inputs && typeof wf.inputs === 'object' ? wf.inputs : {},
    steps,
  };
}

function toRunPrompt(wf) {
  const nodes = wf?.nodes || [];
  if (!nodes.length) return '';
  const report = validateWorkflow(wf);
  const ordered = report.valid ? topologicalOrder(wf) : nodes;
  const lines = [`Execute visual workflow "${wf.name || 'Visual Workflow'}":`];
  ordered.forEach((n, idx) => {
    const deps = n.dependsOn?.length ? ` (after ${n.dependsOn.join(', ')})` : '';
    const refPart = n.ref ? ` [${n.ref}]` : '';
    const policy = n.onFailure && n.onFailure !== 'stop' ? ` {onFailure: ${n.onFailure}}` : '';
    const cond = n.condition ? ` {when: ${n.condition}}` : '';
    lines.push(`${idx + 1}. (${n.kind})${refPart} ${n.label}${deps}${policy}${cond}`);
  });
  return lines.join('\n');
}

module.exports = {
  ALLOWED_KINDS,
  ON_FAILURE_MODES,
  MAX_WORKFLOW_STEPS,
  TEMPLATES,
  emptyWorkflow,
  fromTemplate,
  validateWorkflow,
  executionLayers,
  topologicalOrder,
  addNode,
  updateNode,
  duplicateNode,
  connectNodes,
  disconnectNodes,
  removeNode,
  moveNode,
  fromSuiteWorkflow,
  toSuiteWorkflowV2,
  toRunPrompt,
};
