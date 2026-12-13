'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn, execFile } = require('node:child_process');

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const HOST_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const FLEET_DEFINITION_FORMAT = 'codingagentlib/agent-fleet-definition-v1';
const clone = value => JSON.parse(JSON.stringify(value));
const byteLength = value => Buffer.byteLength(value, 'utf8');

function portable(value, depth = 0, seen = new WeakSet()) {
  if (depth > 12) throw Error('Agent Trail data exceeds the nesting limit.');
  if (value === null || typeof value === 'boolean') return;
  if (typeof value === 'string') {
    if (value.length > 65536 || /[\uD800-\uDFFF]/u.test(value.replace(/[\uD800-\uDBFF][\uDC00-\uDFFF]/g, ''))) throw Error('Agent Trail strings must be bounded valid Unicode.');
    return;
  }
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) throw Error('Agent Trail numbers must be safe integers for cross-SDK verification.');
    return;
  }
  if (!value || typeof value !== 'object' || seen.has(value)) throw Error('Agent Trail data must be acyclic JSON.');
  seen.add(value);
  if (Array.isArray(value)) {
    if (value.length > 1024) throw Error('Agent Trail arrays exceed the item limit.');
    for (const item of value) portable(item, depth + 1, seen);
  } else {
    const keys = Object.keys(value);
    if (keys.length > 1024 || keys.some(key => !/^[A-Za-z0-9._-]{1,128}$/.test(key))) throw Error('Agent Trail object keys must be bounded ASCII identifiers.');
    for (const key of keys) portable(value[key], depth + 1, seen);
  }
  seen.delete(value);
}

function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

function hashTrailValue(value) {
  const body = canonicalJson(value);
  if (Buffer.byteLength(body, 'utf8') > 65536) throw Error('Agent Trail events are limited to 64 KiB.');
  return crypto.createHash('sha256').update(body).digest('hex');
}

function normalizeFleet(input) {
  if (!input || typeof input !== 'object' || !ID.test(input.id || '') || !Array.isArray(input.pods)
      || input.pods.length < 1 || input.pods.length > 32) throw Error('Fleet requires an id and 1..32 pods.');
  const podIds = new Set();
  const pods = input.pods.map((pod) => {
    if (!pod || !ID.test(pod.id || '') || podIds.has(pod.id) || !Array.isArray(pod.agents)
        || pod.agents.length < 1 || pod.agents.length > 16) throw Error('Each pod needs a unique id and 1..16 agents.');
    podIds.add(pod.id);
    const agentIds = new Set();
    const agents = pod.agents.map((agent) => {
      if (!agent || !ID.test(agent.id || '') || agentIds.has(agent.id) || typeof agent.run !== 'function') throw Error('Each agent needs a unique id and run callback.');
      agentIds.add(agent.id);
      return { id: agent.id, run: agent.run };
    });
    return { id: pod.id, agents };
  });
  const maxConcurrency = input.maxConcurrency === undefined ? 4 : input.maxConcurrency;
  if (!Number.isSafeInteger(maxConcurrency) || maxConcurrency < 1 || maxConcurrency > 32) throw Error('maxConcurrency must be 1..32.');
  return { id: input.id, pods, maxConcurrency };
}

function normalizeFleetDefinition(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) || input.format !== FLEET_DEFINITION_FORMAT
      || typeof input.id !== 'string' || !HOST_ID.test(input.id) || typeof input.name !== 'string' || !input.name.trim() || byteLength(input.name) > 120
      || !Array.isArray(input.pods) || input.pods.length < 1 || input.pods.length > 8) throw Error('Portable host fleet definitions require 1..8 pods.');
  const podIds = new Set(), agentIds = new Set();
  let totalAgents = 0;
  const pods = input.pods.map((pod, index) => {
    if (!pod || typeof pod !== 'object' || Array.isArray(pod) || typeof pod.id !== 'string' || !HOST_ID.test(pod.id) || podIds.has(pod.id)
        || !Array.isArray(pod.agents) || pod.agents.length < 1 || pod.agents.length > 16) throw Error(`Fleet pod ${index + 1} needs a unique id and 1..16 agents.`);
    podIds.add(pod.id); totalAgents += pod.agents.length;
    if (totalAgents > 16) throw Error('Portable host fleet definitions support at most 16 total agents.');
    const agents = pod.agents.map((agent, agentIndex) => {
      if (!agent || typeof agent !== 'object' || Array.isArray(agent) || typeof agent.id !== 'string' || !HOST_ID.test(agent.id) || agentIds.has(agent.id)) throw Error(`Fleet pod ${pod.id} has an invalid or duplicate agent id.`);
      agentIds.add(agent.id);
      const title = agent.title === undefined ? agent.id : agent.title;
      const model = agent.model === undefined ? '' : agent.model;
      const instructions = agent.instructions === undefined ? '' : agent.instructions;
      if (typeof title !== 'string' || typeof model !== 'string' || typeof instructions !== 'string' || byteLength(title.trim()) > 80 || byteLength(model.trim()) > 120 || byteLength(instructions.trim()) > 1000) throw Error(`Fleet agent ${agent.id} exceeds its text limits.`);
      if (agent.allowEdits !== undefined && typeof agent.allowEdits !== 'boolean' || agent.allowCommands !== undefined && typeof agent.allowCommands !== 'boolean' || agent.enabled !== undefined && typeof agent.enabled !== 'boolean') throw Error(`Fleet agent ${agent.id} has invalid policy values.`);
      return { id: agent.id, title: title.trim(), enabled: agent.enabled !== false, model: model.trim(), instructions: instructions.trim(),
        allowEdits: agent.allowEdits === true, allowCommands: agent.allowCommands === true };
    });
    const title = pod.title === undefined ? pod.id : pod.title;
    if (typeof title !== 'string' || byteLength(title.trim()) > 80 || pod.enabled !== undefined && typeof pod.enabled !== 'boolean') throw Error(`Fleet pod ${pod.id} has invalid metadata.`);
    return { id: pod.id, title: title.trim(), enabled: pod.enabled !== false, agents };
  });
  for (const [field, max, fallback] of [['maxConcurrency', 8, 3], ['maxModelCalls', 10000, 500], ['maxChildSteps', 1000, 60]]) {
    const value = input[field] === undefined ? fallback : input[field];
    if (!Number.isSafeInteger(value) || value < 1 || value > max) throw Error(`${field} must be 1..${max}.`);
  }
  if (input.description !== undefined && (typeof input.description !== 'string' || byteLength(input.description) > 1000)) throw Error('Fleet description must be at most 1000 bytes.');
  return { format: FLEET_DEFINITION_FORMAT, id: input.id, name: input.name.trim(), ...(input.description ? { description: input.description.trim() } : {}),
    maxConcurrency: input.maxConcurrency ?? 3, maxModelCalls: input.maxModelCalls ?? 500, maxChildSteps: input.maxChildSteps ?? 60, pods };
}

function fleetDefinitionFromConfig(config, { id, name, description } = {}) {
  if (!config || typeof config !== 'object' || !Array.isArray(config.pods) || !Array.isArray(config.roles)) throw Error('Multi-agent config must include pods and roles.');
  const pods = config.pods.map(pod => ({ ...pod, agents: config.roles.filter(role => role.podId === pod.id).map(role => ({
    id: role.id, title: role.title, enabled: role.enabled, model: role.model, instructions: role.instructions,
    allowEdits: role.allowEdits, allowCommands: role.allowCommands,
  })) })).filter(pod => pod.agents.length);
  return normalizeFleetDefinition({ format: FLEET_DEFINITION_FORMAT, id, name, description,
    maxConcurrency: config.maxConcurrency, maxModelCalls: config.maxModelCalls, maxChildSteps: config.maxChildSteps, pods });
}

function fleetDefinitionToConfig(input) {
  const fleet = normalizeFleetDefinition(input);
  return { enabled: true, maxConcurrency: fleet.maxConcurrency, maxModelCalls: fleet.maxModelCalls, maxChildSteps: fleet.maxChildSteps,
    pods: fleet.pods.map(({ id, title, enabled }) => ({ id, title, enabled })),
    roles: fleet.pods.flatMap(pod => pod.agents.map(agent => ({ ...agent, podId: pod.id }))) };
}

function instantiateFleetDefinition(input, handlers) {
  const definition = normalizeFleetDefinition(input);
  if (!handlers || typeof handlers !== 'object' || Array.isArray(handlers)) throw Error('Fleet agent callbacks must be supplied by the host.');
  const pods = definition.pods.filter(pod => pod.enabled).map(pod => ({
    id: pod.id,
    agents: pod.agents.filter(agent => agent.enabled).map(agent => {
      const run = handlers[agent.id];
      if (typeof run !== 'function') throw Error(`No host callback is registered for fleet agent ${agent.id}.`);
      return { id: agent.id, run };
    }),
  })).filter(pod => pod.agents.length);
  if (!pods.length) throw Error('Fleet definition has no enabled agents.');
  return normalizeFleet({ id: definition.id, maxConcurrency: definition.maxConcurrency, pods });
}

function createAgentTrail({ id = crypto.randomUUID(), clock = () => new Date().toISOString() } = {}) {
  if (!ID.test(id)) throw Error('Invalid trail id.');
  const events = [];
  function append(type, data = {}) {
    if (!/^[a-z][a-z0-9._-]{0,63}$/.test(type) || !data || typeof data !== 'object' || Array.isArray(data)) throw Error('Invalid trail event.');
    portable(data);
    const prior = events.at(-1)?.hash || '0'.repeat(64);
    const event = { sequence: events.length, timestamp: clock(), type, data: clone(data), previousHash: prior };
    event.hash = hashTrailValue(event);
    events.push(event);
    return clone(event);
  }
  return {
    id,
    append,
    snapshot: () => ({ format: 'codingagentlib/agent-trail-v1', id, events: clone(events) }),
    query: ({ type, after = -1, limit = 100 } = {}) => {
      if (!Number.isSafeInteger(after) || after < -1 || !Number.isSafeInteger(limit) || limit < 1 || limit > 1000) throw Error('Invalid trail query bounds.');
      return clone(events.filter(event => event.sequence > after && (!type || event.type === type)).slice(0, limit));
    }
  };
}

function verifyAgentTrail(document) {
  if (!document || document.format !== 'codingagentlib/agent-trail-v1' || !ID.test(document.id || '') || !Array.isArray(document.events) || document.events.length > 100000) return false;
  let prior = '0'.repeat(64);
  for (let i = 0; i < document.events.length; i++) {
    const event = document.events[i];
    if (!event || event.sequence !== i || event.previousHash !== prior || typeof event.timestamp !== 'string' || !/^[a-z][a-z0-9._-]{0,63}$/.test(event.type || '')) return false;
    const { hash, ...body } = event;
    try { portable(body); if (hashTrailValue(body) !== hash) return false; } catch { return false; }
    prior = hash;
  }
  return true;
}

async function runFleet(input, { signal, trail = createAgentTrail() } = {}) {
  const fleet = normalizeFleet(input);
  const queue = fleet.pods.flatMap(pod => pod.agents.map(agent => ({ podId: pod.id, agent })));
  const results = new Array(queue.length);
  let cursor = 0;
  trail.append('fleet.started', { fleetId: fleet.id, pods: fleet.pods.length, agents: queue.length });
  async function worker() {
    while (true) {
      const index = cursor++;
      if (index >= queue.length) return;
      const { podId, agent } = queue[index];
      if (signal?.aborted) { results[index] = { podId, agentId: agent.id, status: 'cancelled' }; continue; }
      trail.append('agent.started', { podId, agentId: agent.id });
      try {
        const value = await agent.run({ signal, fleetId: fleet.id, podId, agentId: agent.id, trail });
        results[index] = { podId, agentId: agent.id, status: 'completed', value };
        trail.append('agent.completed', { podId, agentId: agent.id });
      } catch (error) {
        results[index] = { podId, agentId: agent.id, status: 'failed', error: String(error?.message || error).slice(0, 1000) };
        trail.append('agent.failed', { podId, agentId: agent.id, error: String(error?.message || error).slice(0, 1000) });
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(fleet.maxConcurrency, queue.length) }, worker));
  const status = results.some(result => result.status === 'failed') ? 'failed' : results.some(result => result.status === 'cancelled') ? 'cancelled' : 'completed';
  trail.append('fleet.finished', { fleetId: fleet.id, status });
  return { format: 'codingagentlib/agent-fleet-result-v1', fleetId: fleet.id, status, results, trail: trail.snapshot() };
}

async function dockerCommand({ workspace, image, command, args = [], timeoutMs = 120000, maxOutputBytes = 1024 * 1024, network = 'none', signal } = {}) {
  if (typeof workspace !== 'string' || !path.isAbsolute(workspace)) throw Error('Docker isolation requires an absolute workspace path.');
  if (typeof image !== 'string' || image.startsWith('-') || image.length > 512 || !/@sha256:[a-f0-9]{64}$/.test(image)) throw Error('Docker isolation requires a digest-pinned image.');
  if (typeof command !== 'string' || !command || command.length > 4096 || command.startsWith('-') || command.includes('\0') || !Array.isArray(args) || args.length > 128 || args.some(arg => typeof arg !== 'string' || arg.length > 4096 || arg.includes('\0'))) throw Error('Invalid container command.');
  if (network !== 'none') throw Error('Isolationist agents require Docker network=none.');
  if (signal?.aborted) throw Object.assign(Error('Docker command was cancelled before launch.'), { name: 'AbortError' });
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 3600000 || !Number.isSafeInteger(maxOutputBytes) || maxOutputBytes < 1024 || maxOutputBytes > 16 * 1024 * 1024) throw Error('Docker resource limits are outside supported bounds.');
  const root = await fs.realpath(workspace);
  if (root.includes(',')) throw Error('Docker isolation does not support workspace paths containing commas.');
  const stat = await fs.stat(root);
  if (!stat.isDirectory()) throw Error('Docker workspace must be a directory.');
  if (process.getuid?.() === 0) throw Error('Docker isolation refuses to run as the host root user.');
  const containerName = `rabbithole-agent-${process.pid}-${crypto.randomUUID()}`;
  const cleanup = async () => {
    const runDocker = (argv) => new Promise(resolve => {
      const child = execFile('docker', argv, { timeout: 5000, windowsHide: true }, () => resolve());
      child.once('error', () => resolve());
    });
    await runDocker(['stop', '--time', '2', containerName]);
    await runDocker(['rm', '--force', containerName]);
  };
  const dockerArgs = ['run', '--rm', '--name', containerName, '--pull=never', '--init', '--stop-timeout=2', '--network=none', '--read-only', '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m', '--cap-drop=ALL', '--security-opt=no-new-privileges', '--pids-limit=256', '--memory=2g', '--cpus=2', '--user', `${process.getuid?.() ?? 1000}:${process.getgid?.() ?? 1000}`, '--mount', `type=bind,source=${root},target=/workspace`, '-w', '/workspace', image, command, ...args];
  return new Promise((resolve, reject) => {
    const child = spawn('docker', dockerArgs, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
    let stdout = Buffer.alloc(0), stderr = Buffer.alloc(0), settled = false;
    let timedOut = false, cancelled = false, killTimer = null;
    const collect = (target, chunk) => Buffer.concat([target, chunk]).subarray(-maxOutputBytes);
    child.stdout.on('data', chunk => { stdout = collect(stdout, chunk); });
    child.stderr.on('data', chunk => { stderr = collect(stderr, chunk); });
    const terminate = () => { child.kill('SIGTERM'); killTimer = setTimeout(() => child.kill('SIGKILL'), 3000); };
    const onAbort = () => { cancelled = true; terminate(); };
    const timer = setTimeout(() => { timedOut = true; terminate(); }, timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    child.once('error', async error => { if (!settled) { settled = true; clearTimeout(timer); clearTimeout(killTimer); signal?.removeEventListener('abort', onAbort); await cleanup(); reject(error); } });
    child.once('close', async (code, exitSignal) => {
      clearTimeout(timer); clearTimeout(killTimer); if (settled) return; settled = true;
      signal?.removeEventListener('abort', onAbort);
      await cleanup();
      resolve({ code, signal: exitSignal, stdout: stdout.toString('utf8'), stderr: stderr.toString('utf8'), timedOut, cancelled });
    });
  });
}

module.exports = { FLEET_DEFINITION_FORMAT, normalizeFleet, normalizeFleetDefinition, instantiateFleetDefinition, fleetDefinitionFromConfig, fleetDefinitionToConfig, runFleet, createAgentTrail, verifyAgentTrail, dockerCommand };
