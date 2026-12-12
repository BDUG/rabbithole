'use strict';

const MAX_TASKS = 100;
const MAX_GOAL = 20000;
const MAX_SKILLS = 8;
const MAX_SHARED_SKILL_REFS = 20;
const MAX_TASK_MESSAGES = 20;
const MAX_TASK_COMMENTS = 20;
const MAX_TASK_COMMENT_BYTES = 2000;
const MAX_TASK_ATTEMPTS = 20;
const MAX_TASK_OUTPUT_BYTES = 12 * 1024;
const MAX_FLOW_BYTES = 1_000_000;
const MAX_TASK_TEMPLATES = 50;
const MAX_TASK_TEMPLATE_BYTES = 512_000;
const STATUSES = new Set(['draft', 'queued', 'scheduled', 'running', 'paused', 'review', 'completed', 'failed', 'cancelled', 'interrupted']);
const path = require('node:path');
const MultiplexerCli = require('./multiplexer-cli.cjs');
const WorktreeSetup = require('./worktree-setup.cjs');
const Verification = require('./verification.cjs');

function boundedText(value, label, max, required = false) {
  if (typeof value !== 'string') throw Error(label + ' must be text');
  const text = value.trim();
  if (required && !text) throw Error(label + ' is required');
  if (Buffer.byteLength(text, 'utf8') > max) throw Error(label + ' exceeds ' + max + ' bytes');
  return text;
}

const TRACKER_PROVIDERS = new Set(['jira','linear','shortcut','azure_devops','github','github_projects','gitlab','youtrack','plane','openproject','redmine','taiga']);
function normalizeTrackerLink(raw) {
  if (raw === undefined || raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('External tracker link must be an object.');
  const provider = boundedText(raw.provider || '', 'External tracker provider', 40, true);
  if (!TRACKER_PROVIDERS.has(provider)) throw Error('External tracker provider is unsupported.');
  const id = boundedText(String(raw.id || ''), 'External tracker ID', 200, true);
  const remoteKey = boundedText(String(raw.remoteKey || ''), 'External tracker key', 200, true);
  const baseUrl = boundedText(raw.baseUrl || '', 'External tracker base URL', 1000);
  const url = boundedText(raw.url || '', 'External tracker URL', 1000);
  if (url) {
    let parsed;
    try { parsed = new URL(url); } catch { throw Error('External tracker URL is invalid.'); }
    if (!['http:', 'https:'].includes(parsed.protocol) || parsed.username || parsed.password || parsed.search || parsed.hash) throw Error('External tracker URL is invalid.');
  }
  const summaryHash = boundedText(raw.summaryHash || '', 'External tracker summary hash', 64);
  const descriptionHash = boundedText(raw.descriptionHash || '', 'External tracker description hash', 64);
  if ((summaryHash && !/^[a-f0-9]{64}$/.test(summaryHash)) || (descriptionHash && !/^[a-f0-9]{64}$/.test(descriptionHash))) throw Error('External tracker sync hash is invalid.');
  const jiraVersion = raw.jiraVersion === '2' ? '2' : '3';
  return {
    provider, id, remoteKey, baseUrl, url,
    target: boundedText(raw.target || '', 'External tracker target', 500),
    workspace: boundedText(raw.workspace || '', 'External tracker workspace', 200),
    projectId: boundedText(raw.projectId || '', 'External tracker project ID', 200),
    ...(provider === 'jira' ? { jiraVersion, jiraUser: boundedText(raw.jiraUser || '', 'Jira account', 320) } : {}),
    summaryHash, descriptionHash,
    remoteStatus: boundedText(raw.remoteStatus || '', 'External tracker status', 80),
    syncedAt: Number.isSafeInteger(raw.syncedAt) && raw.syncedAt >= 0 ? raw.syncedAt : 0,
  };
}

function normalizeDueDate(value) {
  if (value === undefined || value === null || value === '') return '';
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) throw Error('Task due date must use YYYY-MM-DD.');
  const date = new Date(`${value}T00:00:00.000Z`);
  if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== value) throw Error('Task due date is not a valid calendar date.');
  return value;
}

const DATA_TYPES = new Set(['string', 'number', 'integer', 'boolean']);
function normalizeDataSchema(raw, label = 'Data schema') {
  if (raw === undefined || raw === null) return null;
  if (Buffer.byteLength(JSON.stringify(raw), 'utf8') > 4096) throw Error(label + ' exceeds 4 KB.');
  let totalFields = 0;
  function normalizeObject(node, depth) {
    if (!node || typeof node !== 'object' || Array.isArray(node) || node.type !== 'object' || !node.properties || typeof node.properties !== 'object' || Array.isArray(node.properties)) throw Error(label + ' must use object schemas.');
    if (depth > 3) throw Error(label + ' supports nested objects up to depth 3.');
    const keys = Object.keys(node.properties);
    totalFields += keys.length;
    if (keys.length > 16 || totalFields > 64 || keys.some((key) => !/^[A-Za-z0-9_-]{1,64}$/.test(key))) throw Error(label + ' has invalid or too many fields.');
    const properties = [];
    for (const key of keys) {
      const property = node.properties[key];
      if (property?.type === 'object') properties.push([key, normalizeObject(property, depth + 1)]);
      else if (DATA_TYPES.has(property?.type)) properties.push([key, { type: property.type }]);
      else throw Error(label + ' supports nested objects and string, number, integer and boolean fields.');
    }
    const required = node.required === undefined ? [] : node.required;
    if (!Array.isArray(required) || required.length > keys.length || required.some((key) => !keys.includes(key))) throw Error(label + ' has invalid required fields.');
    if (node.additionalProperties === true) throw Error(label + ' must reject undeclared fields.');
    return { type: 'object', properties: Object.fromEntries(properties), required: [...new Set(required)], additionalProperties: false };
  }
  return normalizeObject(raw, 1);
}

function validateStructuredData(schema, data, label = 'Structured data') {
  if (!schema) return data === undefined || data === null;
  try { if (Buffer.byteLength(JSON.stringify(data), 'utf8') > 8192) return false; } catch { return false; }
  function validateObject(objectSchema, value, depth) {
    if (depth > 3 || !value || typeof value !== 'object' || Array.isArray(value)) return false;
    if (objectSchema.required.some((key) => !Object.hasOwn(value, key))) return false;
    if (Object.keys(value).some((key) => !Object.hasOwn(objectSchema.properties, key))) return false;
    return Object.entries(value).every(([key, item]) => {
      const property = objectSchema.properties[key];
      const type = property.type;
      return type === 'object' ? validateObject(property, item, depth + 1)
        : type === 'string' ? typeof item === 'string'
        : type === 'number' ? typeof item === 'number' && Number.isFinite(item)
        : type === 'integer' ? Number.isSafeInteger(item)
        : typeof item === 'boolean';
    });
  }
  return validateObject(schema, data, 1);
}

function normalizeTaskUsage(raw) {
  if (raw === undefined || raw === null) return null;
  const count = (value, label) => { if (!Number.isSafeInteger(value) || value < 0) throw Error('Invalid task usage ' + label); return value; };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid task usage summary');
  const usage = { calls: count(raw.calls, 'call count'), failures: count(raw.failures, 'failure count'), retries: count(raw.retries, 'retry count'), elapsedMs: raw.elapsedMs === null ? null : count(raw.elapsedMs, 'elapsed time'), fields: {} };
  if (usage.failures > usage.calls || usage.retries > usage.calls || !raw.fields || typeof raw.fields !== 'object' || Array.isArray(raw.fields)) throw Error('Invalid task usage counters');
  for (const key of ['inputTokens', 'outputTokens', 'totalTokens', 'cachedInputTokens', 'reasoningTokens']) {
    const row = raw.fields[key];
    if (!row || typeof row !== 'object' || Array.isArray(row)) throw Error('Invalid task token usage');
    usage.fields[key] = { tokens: row.tokens === null ? null : count(row.tokens, key + ' tokens'), reports: count(row.reports, key + ' report count') };
  }
  return usage;
}

function normalizeResolutionBoard(raw) {
  if (raw === undefined || raw === null) return null;
  const allowedFields = new Set(['format', 'id', 'status', 'attempt', 'limit', 'startedAt', 'updatedAt', 'finishedAt', 'summary', 'agents']);
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || Object.keys(raw).some(key => !allowedFields.has(key))
    || raw.format !== 'codingagentlib/resolution-board/v1') throw Error('Invalid task Resolution Board.');
  const status = String(raw.status || 'running');
  if (!['running', 'completed', 'review', 'needs_input', 'failed', 'cancelled', 'blocked'].includes(status)) throw Error('Invalid Resolution Board status.');
  const id = boundedText(raw.id || '', 'Resolution Board ID', 64, true);
  if (!/^[A-Za-z0-9_-]+$/.test(id)) throw Error('Invalid Resolution Board ID.');
  if (!Number.isInteger(raw.attempt) || raw.attempt < 0 || raw.attempt > MAX_TASK_ATTEMPTS
    || !Number.isInteger(raw.limit) || raw.limit < 1 || raw.limit > MAX_TASK_ATTEMPTS || raw.attempt > raw.limit
    || !Number.isSafeInteger(raw.startedAt) || raw.startedAt < 0 || !Number.isSafeInteger(raw.updatedAt) || raw.updatedAt < raw.startedAt
    || (raw.finishedAt !== undefined && (!Number.isSafeInteger(raw.finishedAt) || raw.finishedAt < raw.startedAt))) throw Error('Invalid Resolution Board timing or attempt count.');
  if (!Array.isArray(raw.agents) || raw.agents.length < 2 || raw.agents.length > 16) throw Error('A Resolution Board requires 2–16 agents.');
  const seen = new Set();
  const agents = raw.agents.map((agent) => {
    if (!agent || typeof agent !== 'object' || Array.isArray(agent)
      || Object.keys(agent).some(key => !['id', 'title', 'status', 'summary', 'updatedAt'].includes(key))) throw Error('Invalid Resolution Board agent.');
    const agentId = boundedText(agent.id || '', 'Resolution Board agent ID', 64, true);
    const title = boundedText(agent.title || '', 'Resolution Board agent title', 80, true);
    const agentStatus = String(agent.status || 'pending');
    if (!/^[A-Za-z0-9_-]+$/.test(agentId) || seen.has(agentId)
      || !['pending', 'running', 'complete', 'failed', 'paused', 'skipped', 'cancelled'].includes(agentStatus)) throw Error('Invalid Resolution Board agent metadata.');
    seen.add(agentId);
    return { id: agentId, title, status: agentStatus,
      summary: boundedText(agent.summary || '', 'Resolution Board agent summary', 1200),
      updatedAt: Number.isSafeInteger(agent.updatedAt) && agent.updatedAt >= raw.startedAt ? agent.updatedAt : raw.startedAt };
  });
  return { format: raw.format, id, status, attempt: raw.attempt, limit: raw.limit, startedAt: raw.startedAt, updatedAt: raw.updatedAt,
    ...(Number.isSafeInteger(raw.finishedAt) ? { finishedAt: raw.finishedAt } : {}),
    summary: boundedText(raw.summary || '', 'Resolution Board summary', 2000), agents };
}

function normalizeTaskExecutionSandbox(raw) {
  if (raw === undefined || raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)
    || Object.keys(raw).some(key => !['profile', 'bubblewrapPath', 'bubblewrapVersion', 'executables', 'readOnlyRuntimePaths', 'writablePaths', 'network'].includes(key))
    || raw.profile !== 'linux-bubblewrap-workspace-v1' || typeof raw.bubblewrapPath !== 'string' || !path.isAbsolute(raw.bubblewrapPath)
    || typeof raw.bubblewrapVersion !== 'string' || !/^bubblewrap [0-9][A-Za-z0-9.+-]*$/.test(raw.bubblewrapVersion)
    || !Array.isArray(raw.executables) || raw.executables.length > 64
    || raw.executables.some(item => !item || typeof item !== 'object' || Array.isArray(item)
      || Object.keys(item).some(key => !['name', 'path'].includes(key)) || typeof item.name !== 'string'
      || !/^[A-Za-z0-9][A-Za-z0-9_.+-]*$/.test(item.name) || typeof item.path !== 'string' || !path.isAbsolute(item.path))
    || new Set(raw.executables.map(item => item.name)).size !== raw.executables.length
    || raw.readOnlyRuntimePaths !== undefined && (!Array.isArray(raw.readOnlyRuntimePaths) || raw.readOnlyRuntimePaths.length > 64
      || raw.readOnlyRuntimePaths.some(item => !item || typeof item !== 'object' || Array.isArray(item)
        || Object.keys(item).some(key => !['name', 'hostPath', 'sandboxPath'].includes(key))
        || typeof item.name !== 'string' || !item.name.trim() || Buffer.byteLength(item.name, 'utf8') > 120
        || typeof item.hostPath !== 'string' || !path.isAbsolute(item.hostPath) || /[\u0000-\u001f\u007f]/.test(item.hostPath)
        || typeof item.sandboxPath !== 'string' || !path.isAbsolute(item.sandboxPath) || /[\u0000-\u001f\u007f]/.test(item.sandboxPath))
      || new Set(raw.readOnlyRuntimePaths.map(item => item.sandboxPath)).size !== raw.readOnlyRuntimePaths.length)
    || !Array.isArray(raw.writablePaths) || JSON.stringify(raw.writablePaths) !== JSON.stringify(['/workspace', '/tmp'])
    || raw.network !== 'unshared') throw Error('Invalid task execution sandbox receipt');
  const normalized = {
    profile: raw.profile, bubblewrapPath: raw.bubblewrapPath, bubblewrapVersion: raw.bubblewrapVersion,
    executables: raw.executables.map(item => ({ name: item.name, path: item.path })),
  };
  if (raw.readOnlyRuntimePaths !== undefined) normalized.readOnlyRuntimePaths = raw.readOnlyRuntimePaths.map(item => ({ name: item.name, hostPath: item.hostPath, sandboxPath: item.sandboxPath }));
  normalized.writablePaths = [...raw.writablePaths];
  normalized.network = raw.network;
  return normalized;
}

function normalizeSetupReceipt(raw, label = 'Worktree setup') {
  const subject = String(label || 'Worktree setup');
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Invalid ' + subject.toLowerCase() + ' receipt');
  const fingerprint = boundedText(raw.fingerprint || '', subject + ' fingerprint', 64, true);
  const runtimeVersion = raw.runtimeVersion === undefined ? 1 : raw.runtimeVersion;
  const outputTail = raw.outputTail === undefined ? '' : raw.outputTail;
  if (!/^[a-f0-9]{64}$/.test(fingerprint) || !Number.isSafeInteger(raw.startedAt) || !Number.isSafeInteger(raw.finishedAt)
    || !Number.isInteger(runtimeVersion) || runtimeVersion < 1 || runtimeVersion > WorktreeSetup.ENVIRONMENT_VERSION
    || !Number.isSafeInteger(raw.outputBytes) || raw.outputBytes < 0 || raw.outputBytes > WorktreeSetup.MAX_OUTPUT_BYTES
    || !(raw.exitCode === null || Number.isInteger(raw.exitCode)) || typeof outputTail !== 'string'
    || Buffer.byteLength(outputTail, 'utf8') > WorktreeSetup.MAX_OUTPUT_TAIL_BYTES) throw Error('Invalid ' + subject.toLowerCase() + ' receipt fields');
  return { fingerprint, runtimeVersion, startedAt: raw.startedAt, finishedAt: raw.finishedAt, exitCode: raw.exitCode,
    timedOut: raw.timedOut === true, cancelled: raw.cancelled === true, outputBytes: raw.outputBytes,
    outputTruncated: raw.outputTruncated === true, outputTail };
}

function normalizeTask(raw, { allowStatus = true } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Task must be an object');
  const title = boundedText(raw.title || '', 'Task title', 160, true);
  const status = allowStatus ? String(raw.status || 'queued') : 'queued';
  if (!STATUSES.has(status)) throw Error('Invalid task status');
  const goal = boundedText(raw.goal || '', 'Task goal', MAX_GOAL, status !== 'draft');
  const agentId = boundedText(raw.agentId || '', 'Agent persona', 120);
  const priority = raw.priority === undefined || raw.priority === null || raw.priority === '' ? 'normal' : String(raw.priority);
  if (!['urgent', 'high', 'normal', 'low'].includes(priority)) throw Error('Task priority must be urgent, high, normal or low.');
  const dueDate = normalizeDueDate(raw.dueDate);
  const labelsRaw = raw.labels === undefined || raw.labels === null ? [] : raw.labels;
  if (!Array.isArray(labelsRaw) || labelsRaw.length > 8) throw Error('Choose at most 8 task labels.');
  const labels = [...new Map(labelsRaw.map((value) => {
    const label = boundedText(value, 'Task label', 32, true);
    if (label.includes(',')) throw Error('Task labels cannot contain commas.');
    return [label.toLowerCase(), label];
  })).values()];
  const providerId = boundedText(raw.providerId || 'default', 'Model provider', 80, true);
  const modelId = raw.modelId === undefined || raw.modelId === null || raw.modelId === '' ? '' : boundedText(raw.modelId, 'Model ID', 200, true);
  const executor = raw.executor === undefined ? 'builtin' : raw.executor;
  if (!['builtin', 'cli'].includes(executor)) throw Error('Invalid task executor');
  const mode = raw.mode === undefined ? 'build' : raw.mode;
  if (!['plan', 'build'].includes(mode) || (executor === 'cli' && mode === 'plan')) throw Error('Plan mode requires the built-in Coding Agent executor.');
  if (mode === 'plan' && (raw.edits === true || raw.commands === true)) throw Error('Plan mode cannot enable edits or commands.');
  const cli = executor === 'cli' ? MultiplexerCli.normalizeConfig(raw.cli) : null;
  const cliMode = executor === 'cli' ? (raw.cliMode === undefined ? 'detached' : raw.cliMode) : 'detached';
  if (!['detached', 'terminal'].includes(cliMode)) throw Error('Invalid CLI execution mode');
  const cliRunId = raw.cliRunId === undefined || raw.cliRunId === null || raw.cliRunId === '' ? null : raw.cliRunId;
  if (cliRunId !== null && (executor !== 'cli' || cliMode !== 'terminal' || typeof cliRunId !== 'string' || !/^[a-f0-9]{32}$/.test(cliRunId))) throw Error('Invalid interactive CLI run identity');
  const autoRestartOnHostRestart = executor === 'cli' && cliMode === 'detached' && raw.autoRestartOnHostRestart === true;
  const setup = WorktreeSetup.normalizeConfig(raw.setup);
  const teardown = WorktreeSetup.normalizeConfig(raw.teardown, 'Worktree teardown');
  if (teardown && !setup) throw Error('A worktree teardown command requires a configured worktree setup command.');
  const autoRestartAttempts = raw.autoRestartAttempts === undefined ? 0 : raw.autoRestartAttempts;
  if (!Number.isInteger(autoRestartAttempts) || autoRestartAttempts < 0 || autoRestartAttempts > 1) throw Error('Automatic CLI restart attempts must be 0 or 1');
  const skillNames = raw.skillNames === undefined ? [] : raw.skillNames;
  if (!Array.isArray(skillNames) || skillNames.length > MAX_SKILLS) throw Error('Choose at most ' + MAX_SKILLS + ' skills');
  const skills = [...new Set(skillNames.map((name) => boundedText(name, 'Skill name', 120, true)))];
  const sharedSkillRefsRaw = raw.sharedSkillRefs === undefined ? [] : raw.sharedSkillRefs;
  if (!Array.isArray(sharedSkillRefsRaw) || sharedSkillRefsRaw.length > MAX_SHARED_SKILL_REFS || (executor === 'cli' && sharedSkillRefsRaw.length)) throw Error('Choose at most ' + MAX_SHARED_SKILL_REFS + ' pinned codeiX shared skills for a built-in task.');
  const sharedSkillRefs = sharedSkillRefsRaw.map((skill) => {
    if (!skill || typeof skill !== 'object' || Array.isArray(skill)) throw Error('Pinned codeiX skill reference must be an object.');
    const id = boundedText(skill.id, 'Pinned codeiX skill ID', 120, true);
    const name = boundedText(skill.name, 'Pinned codeiX skill name', 200, true);
    const contentHash = boundedText(skill.contentHash, 'Pinned codeiX skill hash', 64, true).toLowerCase();
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(id) || !/^[a-f0-9]{64}$/.test(contentHash)) throw Error('Pinned codeiX skill reference has an invalid ID or SHA-256 hash.');
    return { id, name, contentHash };
  });
  if (new Set(sharedSkillRefs.map((skill) => skill.id)).size !== sharedSkillRefs.length) throw Error('Pinned codeiX skill IDs must be unique.');
  const toolNamesRaw = raw.toolNames === undefined || raw.toolNames === null ? null : raw.toolNames;
  if (toolNamesRaw !== null && (!Array.isArray(toolNamesRaw) || toolNamesRaw.length > 64 || executor === 'cli')) throw Error('Task tool selection must be a list of at most 64 built-in tools');
  const toolNames = toolNamesRaw === null ? null : [...new Set(toolNamesRaw.map((name) => {
    const value = boundedText(name, 'Task tool name', 100, true);
    if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value)) throw Error('Invalid task tool name');
    return value;
  }))];
  const dependsOnRaw = raw.dependsOn === undefined ? [] : raw.dependsOn;
  if (!Array.isArray(dependsOnRaw) || dependsOnRaw.length > 32) throw Error('A task may depend on at most 32 tasks');
  const dependsOn = [...new Set(dependsOnRaw.map((value) => boundedText(value, 'Dependency task ID', 100, true)))];
  let position = null;
  if (raw.position !== undefined && raw.position !== null) {
    if (!raw.position || typeof raw.position !== 'object' || Array.isArray(raw.position)
      || Object.keys(raw.position).some((key) => !['x', 'y'].includes(key))
      || !Number.isSafeInteger(raw.position.x) || raw.position.x < 0 || raw.position.x > 10000
      || !Number.isSafeInteger(raw.position.y) || raw.position.y < 0 || raw.position.y > 10000) throw Error('Task position must use integer x/y coordinates from 0 to 10000');
    position = { x: raw.position.x, y: raw.position.y };
  }
  const inputSchema = normalizeDataSchema(raw.inputSchema, 'Input schema');
  const outputSchema = normalizeDataSchema(raw.outputSchema, 'Output schema');
  if (executor === 'cli' && (inputSchema || outputSchema)) throw Error('Structured data ports require the built-in Coding Agent executor.');
  if (raw.verificationCommands !== undefined && (!Array.isArray(raw.verificationCommands) || raw.verificationCommands.length > 20)) throw Error('A task may define at most 20 verification commands');
  const verificationCommands = raw.verificationCommands === undefined ? [] : Verification.normalize(raw.verificationCommands);
  if (Buffer.byteLength(JSON.stringify(verificationCommands), 'utf8') > 64 * 1024) throw Error('Task verification definitions exceed 64 KB');
  if (executor === 'cli' && verificationCommands.length) throw Error('Per-task native verification commands require the built-in Coding Agent executor.');
  const resultData = raw.resultData === undefined || raw.resultData === null ? null : raw.resultData;
  if (resultData !== null && (!outputSchema || !validateStructuredData(outputSchema, resultData))) throw Error('Task structured output does not match its declared schema.');
  const id = boundedText(raw.id || '', 'Task ID', 100, true);
  if (!/^[a-zA-Z0-9_-]+$/.test(id)) throw Error('Invalid task ID');
  const createdByTaskId = boundedText(raw.createdByTaskId || '', 'Draft proposer task ID', 100);
  if (createdByTaskId && !/^[a-zA-Z0-9_-]+$/.test(createdByTaskId)) throw Error('Invalid draft proposer task ID');
  const createdByAgentKey = boundedText(raw.createdByAgentKey || '', 'Draft proposer agent key', 180);
  const createdByAgentName = boundedText(raw.createdByAgentName || '', 'Draft proposer agent name', 120);
  const sessionId = boundedText(raw.sessionId || '', 'Session ID', 160);
  const sessionWorkspaceRoot = boundedText(raw.sessionWorkspaceRoot || '', 'Session workspace root', 4096);
  if (sessionWorkspaceRoot && (!path.isAbsolute(sessionWorkspaceRoot) || /[\u0000-\u001f\u007f]/.test(sessionWorkspaceRoot))) throw Error('Invalid task session workspace root');
  const trackerLink = normalizeTrackerLink(raw.trackerLink);
  const multiAgentRoles = raw.multiAgentRoles === undefined || raw.multiAgentRoles === null ? null : (() => {
    if (!Array.isArray(raw.multiAgentRoles) || raw.multiAgentRoles.length > 16) throw Error('Task multi-agent role selection exceeds 16 roles');
    const roles = [...new Set(raw.multiAgentRoles.map((role) => boundedText(role, 'Multi-agent role ID', 64, true)))];
    if (roles.length !== raw.multiAgentRoles.length || roles.some((role) => !/^[A-Za-z0-9_-]+$/.test(role))) throw Error('Task multi-agent role IDs must be unique identifiers');
    return roles;
  })();
  const verificationChecks = raw.verificationChecks === undefined ? [] : raw.verificationChecks;
  if (!Array.isArray(verificationChecks) || verificationChecks.length > 50) throw Error('Verification summary exceeds 50 checks');
  const checks = verificationChecks.map((check) => {
    if (!check || typeof check !== 'object' || Array.isArray(check)) throw Error('Invalid verification summary');
    const name = boundedText(check.name || '', 'Verification name', 120, true);
    const status = String(check.status || 'missing');
    if (!['missing', 'passed', 'failed', 'stale', 'unavailable'].includes(status)) throw Error('Invalid verification status');
    return { name, status, callId: boundedText(check.callId || '', 'Verification receipt ID', 120), reason: boundedText(check.reason || '', 'Verification status', 240), capturedAt: Number.isSafeInteger(check.capturedAt) ? check.capturedAt : Date.now() };
  });
  const rawMessages = raw.messages === undefined ? [] : raw.messages;
  if (!Array.isArray(rawMessages)) throw Error('Task inbox must be a list');
  const legacyComments = rawMessages.filter((message) => message && message.kind === 'comment');
  const inboxMessages = rawMessages.filter((message) => !message || message.kind !== 'comment');
  if (inboxMessages.length > MAX_TASK_MESSAGES) throw Error('Task inbox exceeds ' + MAX_TASK_MESSAGES + ' messages');
  const messages = inboxMessages.map((message) => {
    if (!message || typeof message !== 'object' || Array.isArray(message)) throw Error('Invalid task inbox message');
    const messageId = boundedText(message.id || '', 'Task message ID', 100, true);
    const senderTaskId = boundedText(message.senderTaskId || '', 'Sender task ID', 100, true);
    const senderAgentId = boundedText(message.senderAgentId || '', 'Sender agent ID', 120);
    const senderAgentKey = boundedText(message.senderAgentKey || '', 'Sender agent identity key', 180);
    const senderAgentName = boundedText(message.senderAgentName || '', 'Sender agent display name', 120);
    const senderWorkspaceKey = boundedText(message.senderWorkspaceKey || '', 'Sender workspace identity key', 64);
    const senderWorkspaceName = boundedText(message.senderWorkspaceName || '', 'Sender workspace display name', 120);
    const senderTitle = boundedText(message.senderTitle || 'Agent task', 'Sender task title', 160, true);
    const text = boundedText(message.text || '', 'Task message', 4000, true);
    const status = String(message.status || 'pending');
    const kind = String(message.kind || 'handoff');
    if (!/^[A-Za-z0-9_-]+$/.test(messageId) || !/^[A-Za-z0-9_-]+$/.test(senderTaskId)
      || !['pending', 'accepted', 'delivered', 'dismissed', 'uncertain'].includes(status) || !['handoff', 'status_request'].includes(kind)) throw Error('Invalid task message metadata');
    if (senderWorkspaceKey && !/^workspace:[a-f0-9]{24}$/.test(senderWorkspaceKey)) throw Error('Invalid sender workspace identity key');
    return { id: messageId, kind, senderTaskId, senderAgentId, ...(senderAgentKey ? { senderAgentKey } : {}), ...(senderAgentName ? { senderAgentName } : {}), ...(senderWorkspaceKey ? { senderWorkspaceKey } : {}), ...(senderWorkspaceName ? { senderWorkspaceName } : {}), senderTitle, text, status,
      createdAt: Number.isSafeInteger(message.createdAt) ? message.createdAt : Date.now(),
      ...(Number.isSafeInteger(message.acceptedAt) ? { acceptedAt: message.acceptedAt } : {}),
      ...(Number.isSafeInteger(message.deliveredAt) ? { deliveredAt: message.deliveredAt } : {}),
      ...(Number.isSafeInteger(message.uncertainAt) ? { uncertainAt: message.uncertainAt } : {}),
    };
  });
  const rawComments = raw.comments === undefined ? [] : raw.comments;
  if (!Array.isArray(rawComments) || rawComments.length + legacyComments.length > MAX_TASK_COMMENTS) throw Error('Task discussion exceeds ' + MAX_TASK_COMMENTS + ' comments');
  const commentIds = new Set();
  const comments = [...legacyComments, ...rawComments].map((comment) => {
    if (!comment || typeof comment !== 'object' || Array.isArray(comment)) throw Error('Invalid task comment');
    const commentId = boundedText(comment.id || '', 'Task comment ID', 100, true);
    const senderTaskId = boundedText(comment.senderTaskId || '', 'Comment sender task ID', 100, true);
    const senderAgentId = boundedText(comment.senderAgentId || '', 'Comment sender agent ID', 120);
    const senderAgentKey = boundedText(comment.senderAgentKey || '', 'Comment sender identity key', 180);
    const senderAgentName = boundedText(comment.senderAgentName || '', 'Comment sender name', 120);
    const senderWorkspaceKey = boundedText(comment.senderWorkspaceKey || '', 'Comment sender workspace key', 64);
    const senderWorkspaceName = boundedText(comment.senderWorkspaceName || '', 'Comment sender workspace', 120);
    const senderTitle = boundedText(comment.senderTitle || 'Agent', 'Comment sender title', 160, true);
    const text = boundedText(comment.text || '', 'Task comment', MAX_TASK_COMMENT_BYTES, true);
    if (!/^[A-Za-z0-9_-]+$/.test(commentId) || !/^[A-Za-z0-9_-]+$/.test(senderTaskId) || commentIds.has(commentId)) throw Error('Invalid task comment identity');
    if (senderWorkspaceKey && !/^workspace:[a-f0-9]{24}$/.test(senderWorkspaceKey)) throw Error('Invalid comment sender workspace identity key');
    commentIds.add(commentId);
    return { id: commentId, senderTaskId, senderAgentId, ...(senderAgentKey ? { senderAgentKey } : {}), ...(senderAgentName ? { senderAgentName } : {}), ...(senderWorkspaceKey ? { senderWorkspaceKey } : {}), ...(senderWorkspaceName ? { senderWorkspaceName } : {}), senderTitle, text, createdAt: Number.isSafeInteger(comment.createdAt) ? comment.createdAt : Date.now() };
  });
  const maxRunSeconds = raw.maxRunSeconds === undefined ? 0 : raw.maxRunSeconds;
  if (!Number.isInteger(maxRunSeconds) || maxRunSeconds < 0 || maxRunSeconds > 86400) throw Error('Run timeout must be 0–86400 seconds');
  const resumeOnRateLimit = raw.resumeOnRateLimit === undefined ? executor === 'builtin' : raw.resumeOnRateLimit;
  if (typeof resumeOnRateLimit !== 'boolean' || (executor === 'cli' && resumeOnRateLimit)) throw Error('Provider reset resume is a built-in task option.');
  const resultSummary = boundedText(raw.resultSummary || '', 'Task result summary', 4000);
  const pendingQuestion = boundedText(raw.pendingQuestion || '', 'Pending agent question', 2000);
  const resolutionBoard = normalizeResolutionBoard(raw.resolutionBoard);
  const runAttemptId = boundedText(raw.runAttemptId || '', 'Task run attempt ID', 64);
  const runOwnerActorId = boundedText(raw.runOwnerActorId || '', 'Task run owner actor ID', 128);
  if (runOwnerActorId && !/^[A-Za-z0-9][A-Za-z0-9._:-]*$/.test(runOwnerActorId)) throw Error('Invalid task run owner actor ID');
  const verificationRunAttemptId = boundedText(raw.verificationRunAttemptId || '', 'Verification run attempt ID', 64);
  if ((runAttemptId && !/^[a-f0-9]{24,64}$/i.test(runAttemptId)) || (verificationRunAttemptId && !/^[a-f0-9]{24,64}$/i.test(verificationRunAttemptId))) throw Error('Invalid task run attempt identity');
  const rawAttempts = raw.attemptHistory === undefined ? [] : raw.attemptHistory;
  if (!Array.isArray(rawAttempts) || rawAttempts.length > MAX_TASK_ATTEMPTS) throw Error(`Task attempt history exceeds ${MAX_TASK_ATTEMPTS} records`);
  const attemptHistory = rawAttempts.map((attempt) => {
    if (!attempt || typeof attempt !== 'object' || Array.isArray(attempt)) throw Error('Invalid task attempt record');
    const attemptId = boundedText(attempt.id || '', 'Task attempt ID', 64, true);
    const attemptStatus = String(attempt.status || 'running');
    const attemptExecutor = String(attempt.executor || executor);
    if (!/^[a-f0-9]{24,64}$/i.test(attemptId) || !['running', 'paused', 'review', 'completed', 'failed', 'cancelled', 'interrupted'].includes(attemptStatus) || !['builtin', 'cli'].includes(attemptExecutor)) throw Error('Invalid task attempt metadata');
    if (attempt.reviewDecision !== undefined && !['approved', 'changes_requested'].includes(attempt.reviewDecision)) throw Error('Invalid task review decision');
    const record = { id: attemptId, status: attemptStatus, executor: attemptExecutor,
      startedAt: Number.isSafeInteger(attempt.startedAt) ? attempt.startedAt : Date.now(),
      agentId: boundedText(attempt.agentId || '', 'Attempt agent ID', 120),
      providerId: boundedText(attempt.providerId || '', 'Attempt provider ID', 80),
      modelId: boundedText(attempt.modelId || '', 'Attempt model ID', 200),
      branch: boundedText(attempt.branch || '', 'Attempt worktree branch', 160),
      baseCommit: boundedText(attempt.baseCommit || '', 'Attempt base commit', 64),
      summary: boundedText(attempt.summary || '', 'Attempt summary', 1000),
      ...(Number.isSafeInteger(attempt.finishedAt) ? { finishedAt: attempt.finishedAt } : {}),
      ...(Number.isSafeInteger(attempt.reviewedAt) ? { reviewedAt: attempt.reviewedAt } : {}),
      ...(attempt.reviewDecision ? { reviewDecision: attempt.reviewDecision } : {}),
      ...(attempt.usage !== undefined && attempt.usage !== null ? { usage: normalizeTaskUsage(attempt.usage) } : {}),
      ...(attempt.executionSandbox !== undefined && attempt.executionSandbox !== null ? { executionSandbox: normalizeTaskExecutionSandbox(attempt.executionSandbox) } : {}),
      ...(attempt.sessionId ? { sessionId: boundedText(attempt.sessionId, 'Attempt session ID', 160) } : {}),
      ...(Number.isSafeInteger(attempt.exitCode) || attempt.exitCode === null ? { exitCode: attempt.exitCode } : {}),
    };
    if (record.baseCommit && !/^[a-f0-9]{40,64}$/i.test(record.baseCommit)) throw Error('Invalid attempt base commit');
    return record;
  });
  const rawOutputTail = raw.outputTail === undefined || raw.outputTail === null ? '' : raw.outputTail;
  if (typeof rawOutputTail !== 'string') throw Error('Task output tail must be text');
  let outputBuffer = Buffer.from(rawOutputTail, 'utf8');
  if (outputBuffer.length > MAX_TASK_OUTPUT_BYTES) {
    outputBuffer = outputBuffer.subarray(outputBuffer.length - MAX_TASK_OUTPUT_BYTES);
    while (outputBuffer.length && (outputBuffer[0] & 0xc0) === 0x80) outputBuffer = outputBuffer.subarray(1);
  }
  const outputTail = outputBuffer.toString('utf8');
  const usage = normalizeTaskUsage(raw.usage);
  let executorReceipt = null;
  if (raw.executorReceipt !== undefined && raw.executorReceipt !== null) {
    const receipt = raw.executorReceipt;
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) || typeof receipt.executable !== 'string' || Buffer.byteLength(receipt.executable) > 160
      || !Number.isSafeInteger(receipt.startedAt) || !Number.isSafeInteger(receipt.finishedAt) || !Number.isSafeInteger(receipt.outputBytes) || receipt.outputBytes < 0 || receipt.outputBytes > 1024 * 1024
      || !(receipt.exitCode === null || Number.isInteger(receipt.exitCode))) throw Error('Invalid CLI execution receipt');
    executorReceipt = { executable: receipt.executable, startedAt: receipt.startedAt, finishedAt: receipt.finishedAt, exitCode: receipt.exitCode,
      timedOut: receipt.timedOut === true, cancelled: receipt.cancelled === true, outputBytes: receipt.outputBytes, outputTruncated: receipt.outputTruncated === true };
  }
  const scheduledAt = raw.scheduledAt === undefined || raw.scheduledAt === null ? null : raw.scheduledAt;
  if (status === 'scheduled' && (!Number.isSafeInteger(scheduledAt) || scheduledAt <= 0)) throw Error('Scheduled tasks require a valid run time');
  if (status !== 'scheduled' && scheduledAt !== null) throw Error('Only scheduled tasks may have a run time');
  const resumeScheduled = raw.resumeScheduled === true;
  if (resumeScheduled && (executor !== 'builtin' || !sessionId || !['queued', 'scheduled', 'running'].includes(status))) throw Error('Scheduled session resume requires a queued or scheduled built-in task with a saved session.');
  let worktree;
  if (raw.worktree !== undefined && raw.worktree !== null) {
    if (!raw.worktree || typeof raw.worktree !== 'object' || Array.isArray(raw.worktree)) throw Error('Invalid task worktree metadata');
    const branch = boundedText(raw.worktree.branch || '', 'Worktree branch', 160, true);
    const baseCommit = boundedText(raw.worktree.baseCommit || '', 'Worktree base commit', 64, true);
    const baseBranch = boundedText(raw.worktree.baseBranch || '', 'Worktree base branch', 160);
    const factoryRunId = boundedText(raw.worktree.factoryRunId || '', 'Factory run ID', 100);
    if (!/^rabbithole\/[A-Za-z0-9_-]{1,100}$/.test(branch) || !/^[a-f0-9]{40,64}$/i.test(baseCommit)) throw Error('Invalid task worktree branch or base commit');
    if (factoryRunId && !/^[A-Za-z0-9_-]{1,100}$/.test(factoryRunId)) throw Error('Invalid task factory run ID.');
    if (!['ready', 'merged', 'closed'].includes(raw.worktree.status)) throw Error('Invalid task worktree status');
    const baseSource = ['origin', 'pull-request'].includes(raw.worktree.baseSource) ? raw.worktree.baseSource : 'head';
    const pullRequestNumber = baseSource === 'pull-request' && Number.isSafeInteger(raw.worktree.pullRequestNumber) && raw.worktree.pullRequestNumber >= 1 && raw.worktree.pullRequestNumber <= 1_000_000 ? raw.worktree.pullRequestNumber : undefined;
    if (baseSource === 'pull-request' && !pullRequestNumber) throw Error('Pull request worktree metadata requires a valid pull request number.');
    let publishedPullRequest;
    if (raw.worktree.pullRequest !== undefined && raw.worktree.pullRequest !== null) {
      const pr = raw.worktree.pullRequest;
      if (!pr || typeof pr !== 'object' || Array.isArray(pr) || pr.provider !== 'github'
        || !Number.isSafeInteger(pr.number) || pr.number < 1 || pr.number > 1_000_000
        || typeof pr.isDraft !== 'boolean' || !/^[a-f0-9]{40,64}$/i.test(pr.headSha || '')) throw Error('Invalid published pull request metadata.');
      const url = boundedText(pr.url || '', 'Pull request URL', 2048, true);
      let parsedUrl;
      try { parsedUrl = new URL(url); } catch { throw Error('Invalid pull request URL.'); }
      if (parsedUrl.protocol !== 'https:' || parsedUrl.username || parsedUrl.password || parsedUrl.search || parsedUrl.hash || !/\/pull\/[1-9]\d*$/.test(parsedUrl.pathname)) throw Error('Invalid pull request URL.');
      const baseBranch = boundedText(pr.baseBranch || '', 'Pull request base branch', 240, true);
      if (!/^[A-Za-z0-9._/-]+$/.test(baseBranch) || baseBranch.includes('..') || baseBranch.startsWith('-')) throw Error('Invalid pull request base branch.');
      publishedPullRequest = { provider: 'github', number: pr.number, url, headSha: pr.headSha.toLowerCase(), baseBranch, isDraft: pr.isDraft,
        createdAt: Number.isSafeInteger(pr.createdAt) ? pr.createdAt : Date.now() };
    }
    let factoryEvidence;
    if (raw.worktree.factoryEvidence !== undefined && raw.worktree.factoryEvidence !== null) {
      const evidence = raw.worktree.factoryEvidence;
      if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence) || !/^[a-f0-9]{64}$/i.test(evidence.specSha || '')
        || !/^[a-f0-9]{64}$/i.test(evidence.policySha || '') || !/^[a-f0-9]{40,64}$/i.test(evidence.candidateSha || '')
        || !Array.isArray(evidence.checks) || evidence.checks.length > 20) throw Error('Invalid factory verification evidence.');
      const checks = evidence.checks.map((check) => {
        if (!check || typeof check !== 'object' || Array.isArray(check) || !['passed', 'failed', 'stale', 'unavailable'].includes(check.status)) throw Error('Invalid factory check receipt.');
        if (!Array.isArray(check.args) || check.args.length > 100 || check.args.some(arg => typeof arg !== 'string')) throw Error('Invalid factory check argument receipt.');
        return { name: boundedText(check.name || '', 'Factory check name', 120, true), command: boundedText(check.command || '', 'Factory check command', 1024, true), args: [...check.args], cwd: boundedText(check.cwd || '.', 'Factory check cwd', 1024, true), status: check.status,
          exitCode: Number.isSafeInteger(check.exitCode) ? check.exitCode : null, timedOut: check.timedOut === true,
          startedAt: Number.isSafeInteger(check.startedAt) ? check.startedAt : Date.now(), finishedAt: Number.isSafeInteger(check.finishedAt) ? check.finishedAt : Date.now(),
          candidateSha: boundedText(check.candidateSha || '', 'Factory check candidate SHA', 64, true), output: boundedText(check.output || '', 'Factory check output', 32 * 1024), reason: boundedText(check.reason || '', 'Factory check reason', 500) };
      });
      const passed = evidence.passed === true && checks.length > 0 && checks.every(check => check.status === 'passed' && check.candidateSha === evidence.candidateSha);
      factoryEvidence = { specPath: boundedText(evidence.specPath || '', 'Factory specification path', 1024, true), specSha: evidence.specSha.toLowerCase(), policyPath: boundedText(evidence.policyPath || '', 'Factory policy path', 1024, true), policySha: evidence.policySha.toLowerCase(), candidateSha: evidence.candidateSha.toLowerCase(), checks, passed, capturedAt: Number.isSafeInteger(evidence.capturedAt) ? evidence.capturedAt : Date.now() };
    }
    worktree = { branch, baseCommit: baseCommit.toLowerCase(), baseBranch, baseSource, ...(factoryRunId ? { factoryRunId } : {}), ...(pullRequestNumber ? { pullRequestNumber } : {}), status: raw.worktree.status,
      ...(raw.worktree.path ? { path: boundedText(raw.worktree.path, 'Worktree path', 4096, true) } : {}),
      baseChangesExcluded: raw.worktree.baseChangesExcluded === true,
      createdAt: Number.isSafeInteger(raw.worktree.createdAt) ? raw.worktree.createdAt : Date.now(),
      ...(raw.worktree.mergedAt ? { mergedAt: Number.isSafeInteger(raw.worktree.mergedAt) ? raw.worktree.mergedAt : Date.now() } : {}),
      ...(raw.worktree.closedAt ? { closedAt: Number.isSafeInteger(raw.worktree.closedAt) ? raw.worktree.closedAt : Date.now() } : {}),
      ...(raw.worktree.mergeCommit && /^[a-f0-9]{40,64}$/i.test(raw.worktree.mergeCommit) ? { mergeCommit: raw.worktree.mergeCommit.toLowerCase() } : {}),
      ...(raw.worktree.setupReceipt && typeof raw.worktree.setupReceipt === 'object' ? { setupReceipt: normalizeSetupReceipt(raw.worktree.setupReceipt) } : {}),
      ...(raw.worktree.teardownReceipt && typeof raw.worktree.teardownReceipt === 'object' ? { teardownReceipt: normalizeSetupReceipt(raw.worktree.teardownReceipt, 'Worktree teardown') } : {}),
      ...(publishedPullRequest ? { pullRequest: publishedPullRequest } : {}),
      ...(factoryEvidence ? { factoryEvidence } : {}),
    };
  }
  return {
    id, title, goal, agentId, priority, labels, dueDate, providerId, modelId, executor, mode, cli, cliMode, cliRunId, skillNames: skills, sharedSkillRefs, toolNames, trackerLink, dependsOn, position, inputSchema, outputSchema, resultData, verificationCommands, verificationChecks: checks, messages, comments, createdByTaskId, createdByAgentKey, createdByAgentName,
    edits: raw.edits === true, commands: raw.commands === true, reviewRequired: raw.reviewRequired === true, autoApproveRun: typeof raw.autoApproveRun === 'boolean' ? raw.autoApproveRun : null, setup, teardown,
    autoRestartOnHostRestart, autoRestartAttempts,
    multiAgent: raw.multiAgent === true, multiAgentRoles, maxRunSeconds, resumeOnRateLimit,
    status, scheduledAt, resumeScheduled, sessionId, sessionWorkspaceRoot, executorReceipt, resultSummary, pendingQuestion, resolutionBoard, outputTail, usage,
    createdAt: Number.isSafeInteger(raw.createdAt) ? raw.createdAt : Date.now(),
    updatedAt: Number.isSafeInteger(raw.updatedAt) ? raw.updatedAt : Date.now(),
    lastMessage: boundedText(raw.lastMessage || '', 'Task status message', 1000),
    archived: raw.archived === true, worktree, runAttemptId, runOwnerActorId: status === 'running' ? runOwnerActorId : '', verificationRunAttemptId, attemptHistory,
  };
}

function normalizeTasks(raw) {
  if (!Array.isArray(raw) || raw.length > MAX_TASKS) throw Error('Task board exceeds ' + MAX_TASKS + ' tasks');
  const tasks = raw.map((task) => normalizeTask(task));
  const ids = new Set();
  for (const task of tasks) {
    if (ids.has(task.id)) throw Error('Task IDs must be unique');
    ids.add(task.id);
  }
  const byId = new Map(tasks.map((task) => [task.id, task]));
  for (const task of tasks) for (const dependency of task.dependsOn) if (dependency === task.id || !byId.has(dependency)) throw Error('Task dependency is missing or self-referential');
  const visiting = new Set(), visited = new Set();
  const visit = (id) => { if (visiting.has(id)) throw Error('Task dependency graph contains a cycle'); if (visited.has(id)) return; visiting.add(id); for (const dep of byId.get(id).dependsOn) visit(dep); visiting.delete(id); visited.add(id); };
  for (const task of tasks) visit(task.id);
  return tasks;
}

function validateTaskDataflow(tasksRaw) {
  const tasks = normalizeTasks(tasksRaw);
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const compatible = (produced, accepted, depth = 1) => {
    if (depth > 3) return false;
    if (accepted.type === 'number' && produced.type === 'integer') return true;
    if (produced.type !== accepted.type) return false;
    if (accepted.type !== 'object') return true;
    const producedKeys = Object.keys(produced.properties), acceptedKeys = Object.keys(accepted.properties);
    if (producedKeys.some((key) => !Object.hasOwn(accepted.properties, key))) return false;
    if (accepted.required.some((key) => !produced.required.includes(key))) return false;
    return producedKeys.every((key) => compatible(produced.properties[key], accepted.properties[key], depth + 1));
  };
  for (const task of tasks) {
    if (!task.inputSchema) continue;
    const properties = Object.keys(task.inputSchema.properties);
    if (properties.some((id) => !task.dependsOn.includes(id))) throw Error('Input schema fields must name selected prerequisite task IDs.');
    for (const id of properties) {
      const producer = byId.get(id);
      if (task.inputSchema.required.includes(id) && !producer.outputSchema) throw Error(`Required input from “${producer.title}” needs a declared output schema.`);
      if (producer.outputSchema && !compatible(producer.outputSchema, task.inputSchema.properties[id])) throw Error(`Output schema from “${producer.title}” cannot satisfy this task’s declared input schema.`);
    }
  }
  return tasks;
}

function createTask(data = {}, id = 'mux_' + require('node:crypto').randomBytes(12).toString('hex')) {
  const now = Date.now();
  return normalizeTask({
    id, title: data.title || 'New task', goal: data.goal || '', agentId: data.agentId || '', createdByTaskId: data.createdByTaskId || '', createdByAgentKey: data.createdByAgentKey || '', createdByAgentName: data.createdByAgentName || '', priority: data.priority || 'normal', labels: data.labels || [], dueDate: data.dueDate || '', trackerLink: data.trackerLink || null, mode: data.mode || 'build', position: data.position,
    providerId: data.providerId || 'default', modelId: data.modelId || '', executor: data.executor || 'builtin', cli: data.cli || null, setup: data.setup, teardown: data.teardown, cliMode: data.cliMode, skillNames: data.skillNames || [], sharedSkillRefs: data.sharedSkillRefs || [], toolNames: data.toolNames,
    edits: data.edits, commands: data.commands, reviewRequired: data.reviewRequired, autoApproveRun: typeof data.autoApproveRun === 'boolean' ? data.autoApproveRun : null,
    autoRestartOnHostRestart: data.autoRestartOnHostRestart, autoRestartAttempts: data.autoRestartAttempts,
    multiAgent: data.multiAgent, multiAgentRoles: data.multiAgentRoles, verificationCommands: data.verificationCommands || [],
    maxRunSeconds: data.maxRunSeconds ?? 0, resumeOnRateLimit: data.resumeOnRateLimit === undefined && data.executor === 'cli' ? false : data.resumeOnRateLimit, dependsOn: data.dependsOn || [], inputSchema: data.inputSchema || null, outputSchema: data.outputSchema || null, status: 'draft', createdAt: now, updatedAt: now,
  });
}

const TASK_TEMPLATE_FIELDS = Object.freeze(['title','goal','agentId','priority','labels','dueDate','providerId','modelId','mode','skillNames','sharedSkillRefs','toolNames','edits','commands','multiAgent','multiAgentRoles','verificationCommands','maxRunSeconds','resumeOnRateLimit','reviewRequired','autoApproveRun']);
function normalizeTaskTemplate(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Task template must be an object.');
  const id = boundedText(raw.id, 'Task template ID', 64, true), name = boundedText(raw.name, 'Task template name', 80, true);
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/.test(id)) throw Error('Task template ID is invalid.');
  const source = raw.task && typeof raw.task === 'object' && !Array.isArray(raw.task) ? raw.task : raw;
  boundedText(source.title, 'Task template title', 160, true); boundedText(source.goal, 'Task template goal', MAX_GOAL, true);
  const values = Object.fromEntries(TASK_TEMPLATE_FIELDS.filter(key => Object.hasOwn(source, key)).map(key => [key, source[key]]));
  const task = createTask({ ...values, executor: 'builtin', cli: null, dependsOn: [], position: null, trackerLink: null }, 'mux_task_template');
  const normalized = { id, name, ...Object.fromEntries(TASK_TEMPLATE_FIELDS.map(key => [key, task[key]])) };
  if (Buffer.byteLength(JSON.stringify(normalized), 'utf8') > 64_000) throw Error('Task template exceeds 64 KB.');
  return normalized;
}
function normalizeTaskTemplates(raw) {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw) || raw.length > MAX_TASK_TEMPLATES) throw Error('Task templates must be an array of at most ' + MAX_TASK_TEMPLATES + ' entries.');
  const templates = raw.map(normalizeTaskTemplate), ids = new Set();
  for (const template of templates) { if (ids.has(template.id)) throw Error('Task template IDs must be unique.'); ids.add(template.id); }
  if (Buffer.byteLength(JSON.stringify(templates), 'utf8') > MAX_TASK_TEMPLATE_BYTES) throw Error('Task template library exceeds 512 KB.');
  return templates;
}
function createTaskTemplate(task, name, id = 'mux_template_' + require('node:crypto').randomBytes(10).toString('hex')) {
  if (!task || typeof task !== 'object' || Array.isArray(task) || task.executor === 'cli') throw Error('Only built-in task configurations can be saved as reusable templates.');
  return normalizeTaskTemplate({ id, name, task });
}
function createTaskFromTemplate(raw) {
  const template = normalizeTaskTemplate(raw);
  return createTask(Object.fromEntries(TASK_TEMPLATE_FIELDS.map(key => [key, template[key]])));
}

function duplicateTaskSubgraph(tasksRaw, selectedIds) {
  const tasks = normalizeTasks(tasksRaw);
  if (!Array.isArray(selectedIds) || !selectedIds.length || selectedIds.length > MAX_TASKS) throw Error('Select between 1 and ' + MAX_TASKS + ' tasks to duplicate.');
  const ids = [...new Set(selectedIds)];
  if (ids.length !== selectedIds.length || ids.some((id) => typeof id !== 'string')) throw Error('Selected task IDs must be unique text values.');
  if (tasks.length + ids.length > MAX_TASKS) throw Error('Duplicating these tasks would exceed the 100 task board limit.');
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const sources = ids.map((id) => byId.get(id));
  if (sources.some((task) => !task || task.archived)) throw Error('Select saved, non-archived tasks from this board.');
  if (sources.some((task) => task.status === 'running')) throw Error('Wait for running tasks before duplicating them.');
  const crypto = require('node:crypto'), idMap = new Map(sources.map((task) => [task.id, 'mux_' + crypto.randomBytes(12).toString('hex')]));
  const clones = sources.map((source) => {
    let inputSchema = source.inputSchema;
    if (inputSchema) {
      const properties = Object.fromEntries(Object.entries(inputSchema.properties).map(([key, value]) => [idMap.get(key) || key, value]));
      inputSchema = { ...inputSchema, properties, required: inputSchema.required.map((key) => idMap.get(key) || key) };
    }
    const position = source.position ? { x: Math.min(10000, source.position.x + 40), y: Math.min(10000, source.position.y + 40) } : null;
    return createTask({
      title: (source.title.slice(0, 153) + ' (copy)').slice(0, 160), goal: source.goal,
      agentId: source.agentId, priority: source.priority, labels: source.labels, dueDate: source.dueDate, mode: source.mode, position,
      providerId: source.providerId, modelId: source.modelId, executor: source.executor, cli: source.cli, setup: source.setup, teardown: source.teardown, cliMode: source.cliMode,
      skillNames: source.skillNames, sharedSkillRefs: source.sharedSkillRefs, toolNames: source.toolNames,
      edits: source.edits, commands: source.commands, multiAgent: source.multiAgent, multiAgentRoles: source.multiAgentRoles,
      maxRunSeconds: source.maxRunSeconds, resumeOnRateLimit: source.resumeOnRateLimit, verificationCommands: source.verificationCommands, reviewRequired: source.reviewRequired, autoApproveRun: source.autoApproveRun,
      autoRestartOnHostRestart: source.autoRestartOnHostRestart,
      dependsOn: source.dependsOn.map((id) => idMap.get(id) || id),
      inputSchema, outputSchema: source.outputSchema,
    }, idMap.get(source.id));
  });
  return { tasks: normalizeTasks([...clones, ...tasks]), ids: clones.map((task) => task.id) };
}

function patchTask(task, patch) {
  if (!task || !patch || typeof patch !== 'object' || Array.isArray(patch)) throw Error('Invalid task update');
  if (task.status === 'running') throw Error('Stop the running task before editing it');
  for (const key of Object.keys(patch)) {
    if (key === 'id' && patch.id === task.id) continue;
    if (!['title', 'goal', 'agentId', 'priority', 'labels', 'dueDate', 'trackerLink', 'providerId', 'modelId', 'executor', 'mode', 'cli', 'setup', 'teardown', 'cliMode', 'skillNames', 'sharedSkillRefs', 'toolNames', 'edits', 'commands', 'reviewRequired', 'autoApproveRun', 'autoRestartOnHostRestart', 'multiAgent', 'multiAgentRoles', 'maxRunSeconds', 'resumeOnRateLimit', 'verificationCommands', 'dependsOn', 'position', 'inputSchema', 'outputSchema', 'archived'].includes(key)) throw Error('Task update cannot change ' + key);
  }
  const nextExecutor = patch.executor ?? task.executor, nextCliMode = patch.cliMode ?? task.cliMode;
  const updated = { ...task, ...patch, ...(nextExecutor === 'cli' && !Object.hasOwn(patch, 'toolNames') ? { toolNames: null } : {}), cliRunId: nextExecutor === 'cli' && nextCliMode === 'terminal' ? task.cliRunId : null, worktree: task.worktree, sessionWorkspaceRoot: task.sessionWorkspaceRoot, updatedAt: Math.max(Date.now(), task.updatedAt + 1) };
  if (Object.hasOwn(patch, 'setup') && WorktreeSetup.fingerprint(patch.setup) !== WorktreeSetup.fingerprint(task.setup) && updated.worktree) updated.worktree = { ...updated.worktree, setupReceipt: null };
  if (Object.hasOwn(patch, 'teardown') && WorktreeSetup.fingerprint(patch.teardown, 'Worktree teardown') !== WorktreeSetup.fingerprint(task.teardown, 'Worktree teardown') && updated.worktree) updated.worktree = { ...updated.worktree, teardownReceipt: null };
  if (updated.executor === 'cli' && !Object.hasOwn(patch, 'resumeOnRateLimit')) updated.resumeOnRateLimit = false;
  return normalizeTask(updated);
}

function appendTaskOutput(task, text) {
  if (!task || typeof text !== 'string') throw Error('Invalid task output update');
  const combined = Buffer.concat([Buffer.from(task.outputTail || '', 'utf8'), Buffer.from(text, 'utf8')]);
  let tail = combined.subarray(Math.max(0, combined.length - MAX_TASK_OUTPUT_BYTES));
  while (tail.length && (tail[0] & 0xc0) === 0x80) tail = tail.subarray(1);
  return normalizeTask({ ...task, outputTail: tail.toString('utf8'), updatedAt: Math.max(Date.now(), task.updatedAt + 1) });
}

function setWorktree(task, worktree) {
  if (!task || !worktree || task.status === 'running') throw Error('Cannot set worktree metadata for this task');
  const lastMessage = worktree.baseChangesExcluded
    ? `Task worktree starts from ${worktree.baseSource === 'pull-request' ? `origin pull request #${worktree.pullRequestNumber}` : worktree.baseSource === 'origin' ? 'the fetched origin default branch' : 'committed HEAD'} and excludes the uncommitted changes that were in the base workspace when it was prepared.`
    : '';
  return normalizeTask({ ...task, worktree, ...(lastMessage ? { lastMessage } : {}), updatedAt: Date.now() });
}

function setSessionWorkspaceRoot(task, sessionWorkspaceRoot) {
  if (!task || task.status === 'running') throw Error('Cannot set a session workspace while the task is running');
  return normalizeTask({ ...task, sessionWorkspaceRoot, updatedAt: Date.now() });
}

function transition(task, status, extra = {}) {
  if (!STATUSES.has(status)) throw Error('Invalid task status');
  const allowed = {
    draft: ['queued', 'cancelled'],
    queued: ['scheduled', 'running', 'cancelled'],
    scheduled: ['queued', 'cancelled'],
    running: ['paused', 'review', 'completed', 'failed', 'cancelled', 'interrupted'],
    review: ['running', 'completed', 'cancelled'],
    paused: ['running', 'completed', 'cancelled'],
    failed: ['running', 'completed', 'cancelled'],
    cancelled: ['running'],
    interrupted: ['running', 'completed', 'cancelled'],
    completed: [],
  };
  if (!allowed[task.status].includes(status)) throw Error('Cannot move task from ' + task.status + ' to ' + status);
  let attemptHistory = task.attemptHistory;
  if (task.status === 'running' && status !== 'running' && task.runAttemptId) {
    attemptHistory = attemptHistory.map((attempt) => attempt.id === task.runAttemptId ? {
      ...attempt, status, finishedAt: Date.now(), summary: boundedText(String(extra.lastMessage || extra.resultSummary || task.lastMessage || status), 'Attempt summary', 1000),
      ...(extra.sessionId || task.sessionId ? { sessionId: String(extra.sessionId || task.sessionId).slice(0, 160) } : {}),
      ...(extra.executorReceipt && Object.hasOwn(extra.executorReceipt, 'exitCode') ? { exitCode: extra.executorReceipt.exitCode } : {}),
      ...(extra.attemptUsage ? { usage: normalizeTaskUsage(extra.attemptUsage) } : {}),
    } : attempt);
  }
  return normalizeTask({ ...task, ...extra, runOwnerActorId: status === 'running' ? (extra.runOwnerActorId ?? task.runOwnerActorId) : '', ...(attemptHistory !== task.attemptHistory ? { attemptHistory } : {}), status, updatedAt: Math.max(Date.now(), task.updatedAt + 1) });
}

function beginTaskAttempt(task, id = require('node:crypto').randomBytes(12).toString('hex'), now = Date.now()) {
  if (!task || task.status === 'running' || !/^[a-f0-9]{24,64}$/i.test(id)) throw Error('Cannot start a task attempt in this state');
  const attempt = { id, status: 'running', executor: task.executor, startedAt: now, agentId: task.agentId,
    providerId: task.providerId, modelId: task.modelId, branch: task.worktree?.branch || '', baseCommit: task.worktree?.baseCommit || '' };
  return normalizeTask({ ...task, runAttemptId: id, attemptHistory: [...task.attemptHistory, attempt].slice(-MAX_TASK_ATTEMPTS) });
}

function recordTaskReview(task, attemptId, decision, now = Date.now()) {
  if (!task || task.status !== 'review' || !['approved', 'changes_requested'].includes(decision)) throw Error('A review decision requires a task awaiting human review.');
  const attemptHistory = task.attemptHistory.map((attempt) => attempt.id === attemptId && attempt.status === 'review'
    ? { ...attempt, reviewDecision: decision, reviewedAt: now } : attempt);
  if (attemptHistory.every((attempt, index) => attempt === task.attemptHistory[index])) throw Error('The review attempt is no longer available.');
  return normalizeTask({ ...task, attemptHistory, updatedAt: Math.max(now, task.updatedAt + 1) });
}

function queueTask(task) {
  const normalized = normalizeTask({ ...task, status: 'draft' });
  if (!normalized.goal) throw Error('Task goal is required before queueing');
    return normalizeTask({ ...normalized, autoRestartAttempts: 0, status: 'queued', updatedAt: Date.now() });
}

function moveTaskStatus(task, status) {
  if (!task || task.archived) throw Error('Only active tasks can be moved between states.');
  const updatedAt = Math.max(Date.now(), task.updatedAt + 1);
  if (status === 'draft') {
    if (!['queued', 'scheduled'].includes(task.status)) throw Error('Only queued or scheduled tasks can be moved back to Draft.');
    return normalizeTask({ ...task, status: 'draft', scheduledAt: null, resumeScheduled: false,
      lastMessage: 'Moved back to Draft by the user.', updatedAt });
  }
  if (status === 'cancelled') {
    if (!['draft', 'queued', 'scheduled', 'paused', 'review', 'failed', 'interrupted'].includes(task.status)) throw Error('This task cannot be moved to Cancelled from its current state.');
    const now = Date.now();
    const attemptHistory = task.status === 'paused' && task.runAttemptId
      ? task.attemptHistory.map((attempt) => attempt.id === task.runAttemptId && attempt.status === 'paused'
        ? { ...attempt, status: 'cancelled', finishedAt: now, summary: 'Cancelled manually by the user.' } : attempt)
      : task.attemptHistory;
    return transition(task, status, { scheduledAt: null, resumeScheduled: false, pendingQuestion: '', attemptHistory,
      lastMessage: 'Cancelled manually by the user.' });
  }
  throw Error('Unsupported manual task state move.');
}

function scheduleTask(task, scheduledAt, now = Date.now()) {
  if (!task || !['queued', 'scheduled'].includes(task.status)) throw Error('Only queued tasks can be scheduled');
  if (!Number.isSafeInteger(scheduledAt) || scheduledAt < now + 60_000 || scheduledAt > now + 366 * 24 * 60 * 60 * 1000) throw Error('Choose a run time at least one minute from now and within one year');
  return normalizeTask({ ...task, status: 'scheduled', scheduledAt, updatedAt: now });
}

function scheduleQuotaResume(task, retryAfterMs, now = Date.now()) {
  if (!task || task.status !== 'failed' || task.executor !== 'builtin' || !task.sessionId) throw Error('Provider quota resume requires a failed built-in task with a saved session.');
  if (!Number.isSafeInteger(retryAfterMs) || retryAfterMs <= 0 || retryAfterMs > 366 * 24 * 60 * 60 * 1000) throw Error('Provider reset wait is missing or outside the one-year scheduling limit.');
  const scheduledAt = now + Math.max(60_000, retryAfterMs);
  if (!Number.isSafeInteger(scheduledAt) || scheduledAt > now + 366 * 24 * 60 * 60 * 1000) throw Error('Provider quota reset falls outside the scheduling limit.');
  return normalizeTask({ ...task, status: 'scheduled', scheduledAt, resumeScheduled: true,
    lastMessage: 'Provider rate limit reached. Saved session is scheduled to resume after the reported reset; normal run approval is still required.', updatedAt: now });
}

function unscheduleTask(task) {
  if (!task || task.status !== 'scheduled') throw Error('Task is not scheduled');
  return normalizeTask({ ...task, status: 'queued', scheduledAt: null, updatedAt: Date.now() });
}

function recoverInterrupted(tasks, { shared = false, actorId = '' } = {}) {
  return tasks.map((task) => task.status === 'running' && (!shared || !!task.runOwnerActorId && task.runOwnerActorId === actorId)
    ? normalizeTask({ ...task, status: 'interrupted', runOwnerActorId: '', attemptHistory: task.attemptHistory.map((attempt) => attempt.id === task.runAttemptId && attempt.status === 'running' ? { ...attempt, status: 'interrupted', finishedAt: Date.now(), summary: 'Host stopped while this attempt was running.' } : attempt), messages: task.messages.map((message) => message.status === 'accepted' ? { ...message, status: 'uncertain', uncertainAt: Date.now() } : message), lastMessage: task.executor === 'builtin' && task.sessionId ? 'Host stopped during this task. Inspect the saved session, then explicitly resume it.' : 'Host stopped during this task. Inspect its receipt, then explicitly queue a fresh retry.', updatedAt: Date.now() })
    : task);
}

function appendTaskMessage(task, { id = 'msg_' + require('node:crypto').randomBytes(12).toString('hex'), kind = 'handoff', senderTaskId, senderAgentId = '', senderAgentKey = '', senderAgentName = '', senderWorkspaceKey = '', senderWorkspaceName = '', senderTitle, text, now = Date.now() } = {}) {
  if (!task || !['queued', 'paused', 'failed'].includes(task.status) || task.archived) throw Error('Messages can be sent only to active, non-archived queued, paused or failed tasks.');
  if (task.executor === 'cli' && task.status === 'paused') throw Error('A paused CLI task cannot resume; retry it as a fresh process.');
  if (task.messages.length >= MAX_TASK_MESSAGES) throw Error('Task inbox is full; accept or dismiss messages before receiving more.');
  const message = normalizeTask({ ...task, messages: [...task.messages, { id, kind, senderTaskId, senderAgentId, senderAgentKey, senderAgentName, senderWorkspaceKey, senderWorkspaceName, senderTitle, text, status: 'pending', createdAt: now }], updatedAt: now });
  return message;
}

function appendTaskComment(task, { id = 'comment_' + require('node:crypto').randomBytes(12).toString('hex'), senderTaskId, senderAgentId = '', senderAgentKey = '', senderAgentName = '', senderWorkspaceKey = '', senderWorkspaceName = '', senderTitle, text, now = Date.now() } = {}) {
  if (!task || task.archived) throw Error('Comments can be added only to active, non-archived tasks.');
  if (task.comments.length >= MAX_TASK_COMMENTS) throw Error(`Task discussion has reached its ${MAX_TASK_COMMENTS} comment limit.`);
  return normalizeTask({ ...task, comments: [...task.comments, { id, senderTaskId, senderAgentId, senderAgentKey, senderAgentName, senderWorkspaceKey, senderWorkspaceName, senderTitle, text, createdAt: now }], updatedAt: now });
}

function updateTaskMessage(task, messageId, status, now = Date.now()) {
  if (!task || !['accepted', 'delivered', 'dismissed'].includes(status)) throw Error('Invalid task message update.');
  const messages = task.messages.map((message) => {
    if (message.id !== messageId) return message;
    if (status === 'accepted' && !['pending', 'uncertain'].includes(message.status)) throw Error('Only pending or uncertain messages can be accepted.');
    if (status === 'delivered' && message.status !== 'accepted') throw Error('Only accepted messages can be marked delivered.');
    if (status === 'dismissed' && !['pending', 'accepted', 'uncertain'].includes(message.status)) throw Error('This message can no longer be dismissed.');
    return { ...message, status, ...(status === 'accepted' ? { acceptedAt: now } : {}), ...(status === 'delivered' ? { deliveredAt: now } : {}) };
  });
  if (messages.every((message) => message.id !== messageId)) throw Error('Task message no longer exists.');
  return normalizeTask({ ...task, messages, updatedAt: now });
}

function deliverAcceptedMessages(task, ids, delivered, now = Date.now()) {
  const selected = new Set(ids);
  return normalizeTask({ ...task, messages: task.messages.map((message) => selected.has(message.id) && message.status === 'accepted'
    ? { ...message, status: delivered ? 'delivered' : 'uncertain', ...(delivered ? { deliveredAt: now } : { uncertainAt: now }) }
    : message), updatedAt: now });
}


function importMuxixBoard(bundle, { agents = [], skills = [], providers = [], existingTasks = [] } = {}) {
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle) || bundle.kind !== 'muxix-board' || bundle.version !== 1) throw Error('Choose a supported muxiX task board (version 1).');
  if (typeof bundle.name !== 'string' || bundle.name.trim().length > 160 || !Array.isArray(bundle.tasks) || bundle.tasks.length > 100) throw Error('Invalid muxiX board name or task list.');
  const knownAgents = new Set(agents.map((item) => String(item.id || item.name || '').toLowerCase()).filter(Boolean));
  const knownSkills = new Set(skills.map((item) => String(item.name || item.id || '').toLowerCase()).filter(Boolean));
  const knownProviders = new Set(providers.map((item) => String(item.id || '').toLowerCase()).filter(Boolean));
  const statuses = new Set(['draft', 'queued', 'running', 'paused', 'completed', 'failed', 'cancelled', 'interrupted']);
  const personas = new Set(['coding', 'planner', 'reviewer', 'tester', 'researcher']);
  const seen = new Set(), existing = new Set(existingTasks.map((task) => task.id));
  const sourceIds = new Set(bundle.tasks.map((task) => String(task?.id || '')));
  for (const source of bundle.tasks) { const deps = source?.dependsOn === undefined ? [] : source.dependsOn; if (!Array.isArray(deps) || deps.length > 32 || deps.some((id) => typeof id !== 'string' || !sourceIds.has(id) || id === source.id)) throw Error('MuxiX task has invalid or missing prerequisites.'); }
  const tasks = [];
  let skipped = 0;
  for (const source of bundle.tasks) {
    if (!source || typeof source !== 'object' || Array.isArray(source)) throw Error('MuxiX board contains an invalid task.');
    const sourceId = String(source.id || ''), goal = String(source.goal || '').trim();
    if (!/^[A-Za-z0-9_-]{1,94}$/.test(sourceId) || seen.has(sourceId)) throw Error('MuxiX task IDs must be unique, at most 94 characters, and contain only letters, numbers, underscores or hyphens.');
    seen.add(sourceId);
    if (!goal || Buffer.byteLength(goal, 'utf8') > MAX_GOAL) throw Error('MuxiX task goal is missing or exceeds the VS Code limit.');
    if (!personas.has(source.agent) || !['plan', 'build', 'review'].includes(source.mode) || !statuses.has(source.status)) throw Error('MuxiX task contains an unsupported persona, mode or status.');
    if (source.skills !== undefined && (!Array.isArray(source.skills) || source.skills.length > MAX_SKILLS || source.skills.some((value) => typeof value !== 'string' || value.length > 120))) throw Error('MuxiX task has invalid skills.');
    if (source.tools !== undefined && (!Array.isArray(source.tools) || source.tools.length > 20 || source.tools.some((value) => typeof value !== 'string' || value.length > 120))) throw Error('MuxiX task has invalid tools.');
    const inputSchema = normalizeDataSchema(source.inputSchema, 'MuxiX input schema');
    const outputSchema = normalizeDataSchema(source.outputSchema, 'MuxiX output schema');
    if (source.timeoutSeconds !== undefined && (!Number.isInteger(source.timeoutSeconds) || source.timeoutSeconds < 0 || source.timeoutSeconds > 86400)) throw Error('MuxiX task has an invalid time limit.');
    const id = 'muxix_' + sourceId;
    if (existing.has(id)) { skipped++; continue; }
    const sourceAgentChoice = source.sourceAgentId && knownAgents.has(String(source.sourceAgentId).toLowerCase()) ? String(source.sourceAgentId) : source.agent;
    const availablePersona = sourceAgentChoice === 'coding' ? (knownAgents.has('implementer') ? 'implementer' : '')
      : knownAgents.has(sourceAgentChoice) ? sourceAgentChoice : '';
    const sourceProfile = source.provider === 'relay' ? String(source.model || '') : '';
    const sourceRoute = String(source.sourceProviderId || '');
    const providerId = sourceRoute && knownProviders.has(sourceRoute.toLowerCase()) ? sourceRoute
      : source.provider === 'default' ? 'default'
        : sourceProfile && knownProviders.has(sourceProfile.toLowerCase()) ? sourceProfile : 'default';
    const skillNames = (source.skills || []).filter((name) => knownSkills.has(name.toLowerCase()));
    const notes = [];
    if (source.agent !== 'coding' && !availablePersona) notes.push(`muxiX persona "${source.agent}" was not found in this workspace; VS Code will use its workspace default.`);
    if (source.mode === 'review') notes.push('muxiX Review mode maps to VS Code Build mode; review the goal and permissions before running.');
    if (sourceProfile && providerId === 'default') notes.push(`muxiX relay profile "${sourceProfile}" is unavailable as a VS Code provider route; select a provider before running.`);
    if ((source.skills || []).length !== skillNames.length) notes.push('One or more muxiX skills were not found in this workspace and were omitted.');
    if ((source.tools || []).length) notes.push('muxiX tool selections are not transferred; review the VS Code run permissions and available tools.');
    if (source.sessionId) notes.push(`Source session ${String(source.sessionId).slice(0, 60)} belongs to muxiX and is not resumable here.`);
    if (source.status !== 'draft') notes.push(`Imported from muxiX status "${source.status}" as a draft; explicitly review and queue it in VS Code.`);
    const title = boundedText(source.title || source.goal.split(/\r?\n/, 1)[0] || 'Imported muxiX task', 'MuxiX task title', 160, true);
    const sourceAgentId = boundedText(source.sourceAgentId || '', 'Source agent ID', 120);
    const sourceProviderId = boundedText(source.sourceProviderId || '', 'Source provider ID', 100);
    const sourceSessionId = boundedText(source.sourceSessionId || '', 'Source session ID', 160);
    const inheritedNote = boundedText(source.importNote || '', 'Import note', 1000);
    if (inheritedNote) notes.push(inheritedNote);
    const priority = ['urgent', 'high', 'normal', 'low'].includes(source.priority) ? source.priority : 'normal';
    if (source.priority !== undefined && priority !== source.priority) notes.push(`muxiX priority "${String(source.priority).slice(0, 40)}" is unsupported; imported as Normal.`);
    if (sourceAgentId && !knownAgents.has(sourceAgentId.toLowerCase())) notes.push(`Original agent: ${sourceAgentId}.`);
    if (sourceProviderId && providerId === 'default') notes.push(`Original provider: ${sourceProviderId}.`);
    if (sourceSessionId) notes.push(`Source session ${sourceSessionId.slice(0, 60)} is not resumable here.`);
    const draft = createTask({
      id, title, goal, agentId: availablePersona, priority, labels: source.labels, dueDate: source.dueDate, providerId, skillNames,
      edits: source.mode === 'plan' ? false : source.edits === true, commands: source.mode === 'plan' ? false : source.commands === true, mode: source.mode === 'plan' ? 'plan' : 'build',
      multiAgent: source.multiAgent === true, autoApproveRun: typeof source.autoApproveRun === 'boolean' ? source.autoApproveRun : null, maxRunSeconds: source.timeoutSeconds || 0, inputSchema, outputSchema,
      dependsOn: (source.dependsOn || []).map((dependency) => 'muxix_' + dependency),
    }, id);
    tasks.push(normalizeTask({ ...draft, lastMessage: [...new Set(notes)].join(' ').slice(0, 1000) }));
    existing.add(id);
  }
  if (existingTasks.length + tasks.length > MAX_TASKS) throw Error(`Import would exceed the ${MAX_TASKS} task board limit.`);
  return { tasks, skipped };
}

function muxixBoard(tasks, name = 'VS Code Agent Multiplexer') {
  const normalized = normalizeTasks(tasks);
  return {
    kind: 'muxix-board', version: 1, name: boundedText(name, 'Board name', 160, true),
    tasks: normalized.map((task) => {
      const sourceStatus = task.status;
      const sourceAgentId = task.agentId;
      const sourceProviderId = task.providerId;
      const knownAgents = new Set(['coding', 'planner', 'reviewer', 'tester', 'researcher']);
      const agent = knownAgents.has(sourceAgentId.toLowerCase()) ? sourceAgentId.toLowerCase() : 'coding';
      const notes = [];
      if (sourceStatus !== 'draft') notes.push(`VS Code task status was "${sourceStatus}"; imported as a draft for explicit review.`);
      if (sourceStatus === 'scheduled') notes.push('The VS Code run time is not transferred; choose a new schedule explicitly in muxiX.');
      if (task.executor === 'cli') notes.push('The configured external CLI executable and arguments are host-specific and are not transferred.');
      if (sourceAgentId && agent !== sourceAgentId.toLowerCase()) notes.push(`Select VS Code agent "${sourceAgentId}" after import; muxiX uses the coding persona as a placeholder.`);
      if (sourceProviderId !== 'default') notes.push(`Select VS Code model route "${sourceProviderId}" after import; provider credentials and route settings are not transferred.`);
      if (task.skillNames.length) notes.push('VS Code skills are suggestions only; confirm exact muxiX catalog matches before queueing.');
      if (task.sessionId) notes.push('The saved VS Code session is a source reference and cannot be resumed by muxiX.');
      if (task.verificationCommands.length) notes.push('Per-task VS Code verification commands are host-specific and are not transferred.');
      if (!task.resumeOnRateLimit) notes.push('The VS Code provider-reset resume preference is not transferred.');
      if (task.commands || task.edits) notes.push('Review the imported tool and permission settings before queueing.');
      return {
        id: task.id, title: task.title, goal: task.goal, status: 'draft', agent, mode: task.mode === 'plan' ? 'plan' : 'build',
        provider: 'default', model: '', priority: task.priority, labels: task.labels, dueDate: task.dueDate,
        sourceAgentId, sourceProviderId, sourceSessionId: task.sessionId,
        multiAgent: task.multiAgent, dependsOn: task.dependsOn.map((dependency) => dependency.startsWith('muxix_') ? dependency.slice(6) : dependency), inputSchema: task.inputSchema, outputSchema: task.outputSchema, skills: task.skillNames, tools: [],
        edits: task.mode === 'plan' ? false : task.edits, commands: task.mode === 'plan' ? false : task.commands, autoApproveRun: task.autoApproveRun, timeoutSeconds: task.maxRunSeconds,
        importNote: notes.join(' ').slice(0, 1000),
      };
    }),
  };
}

function flowBoard(tasks, name = 'VS Code Agent Multiplexer flow') {
  const normalized = normalizeTasks(tasks);
  const bundle = {
    kind: 'rabbithole-multiplexer-flow', version: 1,
    name: boundedText(name, 'Flow name', 160, true),
    description: 'Task design only. Run attempts, results, verification reports, review decisions, inbox messages, sessions, worktrees, merge commits, and runtime state are not included.',
    tasks: normalized.map((task) => ({
      id: task.id, title: task.title, goal: task.goal, agentId: task.agentId, priority: task.priority, labels: task.labels, dueDate: task.dueDate,
      providerId: task.providerId, modelId: task.modelId, executor: 'builtin', mode: task.mode,
      skillNames: task.skillNames, sharedSkillRefs: task.sharedSkillRefs, toolNames: task.toolNames,
      dependsOn: task.dependsOn,
      position: task.position, inputSchema: task.inputSchema, outputSchema: task.outputSchema,
      edits: task.edits, commands: task.commands, multiAgent: task.multiAgent, multiAgentRoles: task.multiAgentRoles,
      autoApproveRun: task.autoApproveRun,
      maxRunSeconds: task.maxRunSeconds,
      ...(task.setup ? { setup: task.setup } : {}),
      ...(task.teardown ? { teardown: task.teardown } : {}),
      resumeOnRateLimit: task.executor === 'builtin' && task.resumeOnRateLimit,
      verificationCommands: task.executor === 'builtin' ? task.verificationCommands : [], reviewRequired: task.reviewRequired,
      ...(task.executor === 'cli' ? { cliConfigurationOmitted: true, ...(task.autoRestartOnHostRestart ? { cliRestartPolicyOmitted: true } : {}) } : {}),
    })),
  };
  if (Buffer.byteLength(JSON.stringify(bundle), 'utf8') > MAX_FLOW_BYTES) throw Error('Flow bundle exceeds 1 MB; reduce task goals or verification definitions before exporting.');
  return bundle;
}

function importFlowBoard(bundle, { existingTasks = [] } = {}) {
  if (!bundle || typeof bundle !== 'object' || Array.isArray(bundle) || bundle.kind !== 'rabbithole-multiplexer-flow' || bundle.version !== 1) throw Error('Choose a supported Agent Multiplexer flow (version 1).');
  let bundleBytes;
  try { bundleBytes = Buffer.byteLength(JSON.stringify(bundle), 'utf8'); } catch { throw Error('Flow bundle is not serializable JSON.'); }
  if (bundleBytes > MAX_FLOW_BYTES) throw Error('Flow bundle exceeds 1 MB.');
  if (typeof bundle.name !== 'string' || Buffer.byteLength(bundle.name, 'utf8') > 160 || !Array.isArray(bundle.tasks) || !bundle.tasks.length || bundle.tasks.length > MAX_TASKS) throw Error('Invalid flow name or task list.');
  if (existingTasks.length + bundle.tasks.length > MAX_TASKS) throw Error(`Import would exceed the ${MAX_TASKS} task board limit.`);
  const sources = bundle.tasks;
  const sourceIds = new Set();
  for (const source of sources) {
    if (!source || typeof source !== 'object' || Array.isArray(source) || typeof source.id !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(source.id) || sourceIds.has(source.id)) throw Error('Flow task IDs must be unique and contain only letters, numbers, underscores or hyphens.');
    sourceIds.add(source.id);
  }
  for (const source of sources) {
    const deps = source.dependsOn === undefined ? [] : source.dependsOn;
    if (!Array.isArray(deps) || deps.length > 32 || deps.some((id) => typeof id !== 'string' || !sourceIds.has(id) || id === source.id)) throw Error('Flow task has invalid or missing prerequisites.');
  }
  const idMap = new Map(sources.map((source) => [source.id, 'flow_' + require('node:crypto').randomBytes(12).toString('hex')]));
  const imported = sources.map((source) => {
    if (source.executor !== undefined && source.executor !== 'builtin') throw Error('Flow bundles cannot carry executable runtime configuration.');
    const inputSchema = normalizeDataSchema(source.inputSchema, 'Flow input schema');
    const outputSchema = normalizeDataSchema(source.outputSchema, 'Flow output schema');
    const remapSchema = (schema) => schema && ({
      ...schema,
      properties: Object.fromEntries(Object.entries(schema.properties).map(([key, value]) => [idMap.get(key) || key, value])),
      required: schema.required.map((key) => idMap.get(key) || key),
    });
    const task = createTask({
      title: source.title, goal: source.goal, agentId: source.agentId, priority: source.priority || 'normal', labels: source.labels, dueDate: source.dueDate, providerId: source.providerId, modelId: source.modelId,
      mode: source.mode, skillNames: source.skillNames, sharedSkillRefs: source.sharedSkillRefs, toolNames: source.toolNames,
      dependsOn: (source.dependsOn || []).map((id) => idMap.get(id)),
      position: source.position, inputSchema: remapSchema(inputSchema), outputSchema,
      edits: source.edits, commands: source.commands, multiAgent: source.multiAgent, multiAgentRoles: source.multiAgentRoles,
      maxRunSeconds: source.maxRunSeconds, resumeOnRateLimit: source.resumeOnRateLimit !== false, verificationCommands: source.verificationCommands || [], reviewRequired: source.reviewRequired === true, autoApproveRun: source.autoApproveRun, setup: source.setup, teardown: source.teardown,
    }, idMap.get(source.id));
    const importNotes = [];
    if (source.cliConfigurationOmitted === true) importNotes.push('External CLI executable and arguments were omitted; review the executor and permissions before queueing.');
    if (source.cliRestartPolicyOmitted === true) importNotes.push('Automatic restart policy was omitted because it applies only to detached CLI tasks in the VS Code host.');
    return normalizeTask({ ...task, lastMessage: importNotes.join(' ').slice(0, 1000) });
  });
  const combined = [...normalizeTasks(existingTasks), ...imported];
  validateTaskDataflow(imported.map((task) => task));
  return { name: bundle.name, tasks: normalizeTasks(combined) };
}


module.exports = { MAX_TASKS, MAX_TASK_TEMPLATES, MAX_TASK_TEMPLATE_BYTES, MAX_GOAL, MAX_SKILLS, MAX_TASK_MESSAGES, MAX_TASK_COMMENTS, MAX_TASK_COMMENT_BYTES, MAX_TASK_ATTEMPTS, MAX_TASK_OUTPUT_BYTES, MAX_FLOW_BYTES, normalizeTrackerLink, normalizeDataSchema, validateStructuredData, normalizeTaskUsage, normalizeTaskExecutionSandbox, normalizeTask, normalizeTasks, validateTaskDataflow, createTask, normalizeTaskTemplate, normalizeTaskTemplates, createTaskTemplate, createTaskFromTemplate, duplicateTaskSubgraph, patchTask, appendTaskOutput, appendTaskMessage, appendTaskComment, updateTaskMessage, deliverAcceptedMessages, setWorktree, setSessionWorkspaceRoot, queueTask, moveTaskStatus, scheduleTask, scheduleQuotaResume, unscheduleTask, transition, beginTaskAttempt, recordTaskReview, recoverInterrupted, importMuxixBoard, muxixBoard, flowBoard, importFlowBoard };
