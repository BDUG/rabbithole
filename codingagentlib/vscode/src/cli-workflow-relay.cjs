'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const { Buffer } = require('node:buffer');
const { localTransport } = require('./provider.cjs');
const AgentLibrary = require('./agent-library.cjs');

const INPUT_TYPES = Object.freeze({
  string: value => typeof value === 'string',
  number: value => typeof value === 'number' && Number.isFinite(value),
  boolean: value => typeof value === 'boolean',
  object: value => !!value && typeof value === 'object' && !Array.isArray(value),
  array: Array.isArray,
});

function safeJson(value, depth = 0) {
  if (depth > 20) throw Error('Workflow inputs exceed the supported nesting depth.');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (Array.isArray(value)) { for (const item of value) safeJson(item, depth + 1); return; }
  if (!value || typeof value !== 'object' || ![null, Object.prototype].includes(Object.getPrototypeOf(value))) throw Error('Workflow inputs must contain plain JSON values.');
  for (const [key, item] of Object.entries(value)) {
    if (['__proto__', 'prototype', 'constructor'].includes(key)) throw Error('Workflow inputs contain a prohibited property.');
    safeJson(item, depth + 1);
  }
}

function prepareInputs(definition, provided) {
  const specs = definition.inputs || {};
  if (!provided || typeof provided !== 'object' || Array.isArray(provided)) throw Error('Workflow input file must contain a JSON object.');
  safeJson(provided);
  const unknown = Object.keys(provided).filter(name => !Object.hasOwn(specs, name));
  if (unknown.length) throw Error('Unknown workflow input: ' + unknown[0]);
  const values = {};
  for (const [name, spec] of Object.entries(specs)) {
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/.test(name) || !spec || typeof spec !== 'object' || !INPUT_TYPES[spec.type]) throw Error(`Workflow input “${name}” has an unsupported type or name.`);
    if (Object.hasOwn(provided, name)) values[name] = provided[name];
    else if (Object.hasOwn(spec, 'default')) values[name] = spec.default;
    else if (spec.required === true) throw Error('Missing workflow input: ' + name);
    if (Object.hasOwn(values, name) && !INPUT_TYPES[spec.type](values[name])) throw Error('Input type mismatch: ' + name);
  }
  safeJson(values);
  if (Buffer.byteLength(JSON.stringify(values), 'utf8') > 65536) throw Error('Workflow inputs must stay within 64 KiB.');
  return values;
}

function stableWorkflowJson(value) {
  return JSON.stringify(value, (key, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(name => [name, item[name]]))
    : item);
}

function redactWorkflowValue(value, key = '') {
  if (/(?:api.?key|token|password|secret|authorization|credential)/i.test(key)) return '[redacted]';
  if (Array.isArray(value)) return value.map(item => redactWorkflowValue(item));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([name, item]) => [name, redactWorkflowValue(item, name)]));
  return typeof value === 'string' && value.length > 240 ? value.slice(0, 240) + '…' : value;
}

function terminalText(value, limit = 1000) {
  return String(value || '').replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s{2,}/g, ' ').slice(0, limit);
}

function relayBase(raw) {
  let url;
  try { url = new URL(raw || 'http://127.0.0.1:8000'); }
  catch { throw Error('Enter a valid local relay URL.'); }
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      || url.username || url.password || url.search || url.hash) {
    throw Error('The local workflow engine requires a loopback HTTP relay URL without credentials or query values.');
  }
  return url;
}

async function relayAgentCall(root, data, signal) {
  const response = await localTransport(new URL('/api/agent', root.origin).href, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', 'X-Architex-Request': '1' },
    body: JSON.stringify(data), signal,
  });
  let body;
  try { body = await response.json(); }
  catch { throw Error('The local relay returned an unreadable Coding Agent response.'); }
  if (!response.ok || body?.error) throw Error(String(body?.error || `The local relay Coding Agent returned HTTP ${response.status}.`));
  return body;
}

async function runRelayWorkflow({ compiled, name, inputs = {}, workspace, relayUrl, confirm } = {}) {
  if (!compiled?.definition || !Array.isArray(compiled.ordered) || typeof compiled.id !== 'string') throw Error('Select a native tool workflow first.');
  if (typeof confirm !== 'function') throw Error('Workflow execution requires a confirmation handler.');
  const workspaceRoot = path.resolve(workspace || '.');
  const values = prepareInputs(compiled.definition, inputs);
  const root = relayBase(relayUrl);
  const workAbort = new AbortController();
  let interrupted = '', sessionId = '', retainSession = false, finished = false, cancelPromise = null;
  const signalFor = timeoutMs => AbortSignal.any([workAbort.signal, AbortSignal.timeout(timeoutMs)]);
  const onSignal = signal => {
    interrupted = signal;
    workAbort.abort();
    if (sessionId) cancelPromise = relayAgentCall(root, { op: 'cancel', session: sessionId }, AbortSignal.timeout(3000)).catch(() => {});
  };
  const onInterrupt = () => onSignal('SIGINT');
  const onTerminate = () => onSignal('SIGTERM');
  process.once('SIGINT', onInterrupt);
  process.once('SIGTERM', onTerminate);
  try {
    const workflowName = terminalText(name || compiled.definition.name, 120);
    const health = await relayAgentCall(root, { op: 'health' }, signalFor(15000));
    if (health.enabled !== true || typeof health.workspace !== 'string') throw Error('The local relay workflow engine is disabled or has no configured workspace.');
    if (path.resolve(health.workspace) !== workspaceRoot) throw Error(`The relay is configured for “${terminalText(health.workspace)}”, while the selected workspace is “${terminalText(workspaceRoot)}”. Configure the relay for this workspace before running.`);
    const available = new Map((health.tools || []).filter(tool => tool && typeof tool.name === 'string').map(tool => [tool.name, tool]));
    const permissions = { edits: false, commands: false };
    const stepSummary = [];
    for (const step of compiled.ordered) {
      const tool = available.get(step.ref);
      if (!tool) throw Error(`Relay tool “${step.ref}” is unavailable in this workspace.`);
      const declared = Array.isArray(tool.permissions) ? tool.permissions : ['edits', 'commands'];
      if (declared.includes('edits')) permissions.edits = true;
      if (declared.includes('commands')) permissions.commands = true;
      const stepArgs = AgentLibrary.redactSecrets(JSON.stringify(redactWorkflowValue(step.args)));
      stepSummary.push(`${terminalText(step.id, 80)}: ${terminalText(step.ref, 120)}${declared.includes('edits') ? ' · edits' : ''}${declared.includes('commands') ? ' · commands' : ''} · ${stepArgs.slice(0, 300)}`);
    }
    const listing = await relayAgentCall(root, { op: 'workflow_list', query: compiled.id, limit: 10, includeDisabled: true }, signalFor(15000));
    const existingSummary = (listing.workflows || []).find(item => item.id === compiled.id);
    const existing = existingSummary
      ? await relayAgentCall(root, { op: 'workflow_read', id: compiled.id, revision: existingSummary.revision }, signalFor(15000))
      : null;
    const saveVersion = !existing || existing.enabled !== true || stableWorkflowJson(existing.definition) !== stableWorkflowJson(compiled.definition);
    permissions.edits = permissions.edits || saveVersion;
    const session = await relayAgentCall(root, {
      op: 'start',
      goal: `Run visual workflow “${workflowName}” from Agent Resources. Steps are fixed by the reviewed workflow definition.`,
      tool: 'RabbitHole Agent Resources workflow', allowEdits: false, allowCommands: false, rememberSessions: false,
    }, signalFor(15000));
    sessionId = String(session.id || '');
    if (!/^[a-f0-9]{32}$/.test(sessionId)) throw Error('The relay did not create a valid workflow audit session.');

    try {
      const preview = await relayAgentCall(root, { op: 'workflow_preflight', session: sessionId, definition: compiled.definition, inputs: values }, signalFor(30000));
      const staticIssues = (preview.steps || []).flatMap(step => (step.issues || [])
        .filter(issue => issue !== 'File/script edit permission is disabled' && issue !== 'Commands were not enabled for this session')
        .map(issue => `${step.id}: ${issue}`));
      if (staticIssues.length) throw Error(`Relay preflight found blocked steps: ${staticIssues.join('; ')}`);
      const labels = [
        `Workspace: ${terminalText(workspaceRoot, 1000)}`,
        `Workflow store: local relay SQLite · ${saveVersion ? 'a new revision will be saved' : 'using the current revision'}`,
        `Inputs: ${AgentLibrary.redactSecrets(JSON.stringify(redactWorkflowValue(values))).slice(0, 800)}`,
        `Relay permissions: edit ${permissions.edits ? 'enabled' : 'disabled'}${saveVersion ? ' to save the workflow version' : ''}; commands ${permissions.commands ? 'enabled and checked against the relay policy' : 'disabled'}. ${permissions.commands ? terminalText(AgentLibrary.redactSecrets(String(health.commandPolicyNote || 'Command allowlist applies.'))) : ''}`,
        `Steps:\n${stepSummary.slice(0, 16).join('\n')}`,
      ];
      let approved;
      try { approved = await confirm({ title: `Run “${workflowName}” in the local relay?`, detail: labels.join('\n\n') }); }
      catch (error) { if (interrupted) return { cancelled: true, status: 'cancelled' }; throw error; }
      if (interrupted) return { cancelled: true, status: 'cancelled' };
      if (!approved) return { cancelled: true };
      retainSession = true;
      await relayAgentCall(root, { op: 'session_update', session: sessionId, allowEdits: permissions.edits, allowCommands: permissions.commands }, signalFor(15000));
      const checked = await relayAgentCall(root, { op: 'workflow_preflight', session: sessionId, definition: compiled.definition, inputs: values }, signalFor(30000));
      if (checked.permissionsReady !== true) throw Error(`Relay preflight blocked this workflow: ${(checked.steps || []).flatMap(step => (step.issues || []).map(issue => `${step.id}: ${issue}`)).join('; ')}`);
      const record = saveVersion
        ? await relayAgentCall(root, { op: 'workflow_save', session: sessionId, id: compiled.id, expectedRevision: existing?.revision || 0, definition: compiled.definition, enabled: true }, signalFor(30000))
        : existing;
      const revision = record?.revision;
      if (!Number.isInteger(revision) || revision < 1) throw Error('The relay did not return a pinned workflow revision.');
      const callId = () => `wf_designer_${crypto.randomBytes(12).toString('hex')}`;
      const read = await relayAgentCall(root, { op: 'tool', session: sessionId, tool: 'workflow_read', args: { id: compiled.id, revision }, callId: callId(), expectedUserRevision: -1 }, signalFor(30000));
      if (read.ok !== true) throw Error(read.error || 'The relay could not pin the saved workflow revision.');

      let runResponse, runError = '', cancellationRequested = false;
      try {
        runResponse = await relayAgentCall(root, { op: 'tool', session: sessionId, tool: 'workflow_run', args: { id: compiled.id, revision, inputs: values, maxSteps: 16 }, callId: callId(), expectedUserRevision: -1 }, signalFor(3 * 60 * 60 * 1000));
      } catch (error) {
        runError = String(error?.message || error);
        cancellationRequested = !!interrupted;
      }
      if (cancelPromise) await cancelPromise;
      const events = await relayAgentCall(root, { op: 'events', session: sessionId, after: -1 }, AbortSignal.timeout(10000)).catch(() => ({ events: [] }));
      const observations = events.events || [];
      const workflowObservation = [...observations].reverse().find(event => event.kind === 'observation' && event.value?.tool === 'workflow_run');
      const result = runResponse?.result || workflowObservation?.value?.result || {};
      const status = interrupted ? 'cancelled' : result.status || (runError ? 'failed' : 'unknown');
      const stepCount = result.steps?.length || observations.filter(event => event.kind === 'observation' && /^wf_[a-f0-9]{32}_\d+$/.test(String(event.value?.id || ''))).length;
      const reason = AgentLibrary.redactSecrets(terminalText(result.reason || runError, 1000));
      const summary = interrupted
        ? 'Relay workflow was cancelled. Inspect completed steps and side effects before retrying.'
        : result.status === 'failed' || result.status === 'interrupted'
          ? `Relay workflow ${result.status}: ${reason || 'inspect the audit session for details'}`
          : runError ? `Relay workflow stopped with an error: ${reason}`
            : `Relay workflow ${status}: ${stepCount}/${result.totalSteps || compiled.ordered.length} step(s) completed.`;
      await relayAgentCall(root, { op: 'finish', session: sessionId, outcome: 'partial', summary, expectedUserRevision: -1 }, AbortSignal.timeout(10000));
      finished = true;
      if (runError && !interrupted) throw Error(`${summary} Audit session: ${sessionId}`);
      return { sessionId, status, completedSteps: stepCount, totalSteps: result.totalSteps || compiled.ordered.length, revision };
    } finally {
      if (retainSession && !finished) {
        await relayAgentCall(root, { op: 'finish', session: sessionId, outcome: 'partial', summary: 'Workflow run stopped before a complete result was returned; inspect the relay audit before retrying.', expectedUserRevision: -1 }, AbortSignal.timeout(10000)).catch(() => {});
      } else if (!retainSession && sessionId) {
        await relayAgentCall(root, { op: 'session_delete', session: sessionId }, AbortSignal.timeout(10000)).catch(() => {});
      }
    }
  } finally {
    process.removeListener('SIGINT', onInterrupt);
    process.removeListener('SIGTERM', onTerminate);
    if (cancelPromise) await cancelPromise;
  }
}

module.exports = { prepareInputs, runRelayWorkflow };
