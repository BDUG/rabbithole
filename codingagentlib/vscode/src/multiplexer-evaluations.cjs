'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const Verification = require('./verification.cjs');

const STORE_FORMAT = 'rabbithole-multiplexer-evaluations/v1';
const SUITE_FORMAT = 'rabbithole-agent-eval-suite/v1';
const MAX_SUITES = 20;
const MAX_CASES_PER_SUITE = 40;
const MAX_RUNS = 40;
const MAX_STORE_BYTES = 4 * 1024 * 1024;
const MAX_TEXT_BYTES = 20_000;
const MAX_DESCRIPTION_BYTES = 2_000;
const MAX_TITLE_BYTES = 160;
const MAX_NAME_BYTES = 100;
const ID_RE = /^[a-zA-Z0-9_-]{1,100}$/;
const RUN_STATES = new Set(['preparing', 'running', 'paused', 'interrupted', 'completed', 'failed', 'cancelled']);
const CASE_STATES = new Set(['pending', 'running', 'passed', 'failed', 'incomplete', 'missing']);

function boundedText(value, label, maxBytes, required = false) {
  if (typeof value !== 'string') throw Error(`${label} must be text.`);
  const text = value.trim();
  if (required && !text) throw Error(`${label} is required.`);
  if (Buffer.byteLength(text, 'utf8') > maxBytes || /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text)) throw Error(`${label} exceeds its supported size or contains control characters.`);
  return text;
}

function boundedId(value, label) {
  const id = boundedText(value, label, 100, true);
  if (!ID_RE.test(id)) throw Error(`${label} is invalid.`);
  return id;
}

function normalizeCase(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Evaluation case must be an object.');
  if (Object.keys(raw).some(key => !['id', 'title', 'prompt', 'verificationCommands'].includes(key))) throw Error('Evaluation case has unsupported fields.');
  const id = boundedId(raw.id, 'Evaluation case ID');
  const title = boundedText(raw.title, 'Evaluation case title', MAX_TITLE_BYTES, true);
  const prompt = boundedText(raw.prompt, 'Evaluation prompt', MAX_TEXT_BYTES, true);
  if (!Array.isArray(raw.verificationCommands) || !raw.verificationCommands.length || raw.verificationCommands.length > 20) throw Error('Each evaluation case needs 1–20 deterministic verification commands.');
  const verificationCommands = Verification.normalize(raw.verificationCommands);
  return { id, title, prompt, verificationCommands };
}

function normalizeSuite(raw, { assignIds = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Evaluation suite must be an object.');
  if (Object.keys(raw).some(key => !['id', 'name', 'description', 'agentId', 'providerId', 'modelId', 'cases', 'createdAt', 'updatedAt'].includes(key))) throw Error('Evaluation suite has unsupported fields.');
  const id = assignIds ? `eval_${crypto.randomBytes(10).toString('hex')}` : boundedId(raw.id, 'Evaluation suite ID');
  const name = boundedText(raw.name, 'Evaluation suite name', MAX_NAME_BYTES, true);
  const description = boundedText(raw.description || '', 'Evaluation suite description', MAX_DESCRIPTION_BYTES);
  const agentId = boundedText(raw.agentId || '', 'Evaluation agent ID', 120);
  const providerId = boundedText(raw.providerId || 'default', 'Evaluation provider ID', 120, true);
  const modelId = boundedText(raw.modelId || '', 'Evaluation model ID', 200);
  if (!Array.isArray(raw.cases) || raw.cases.length < 1 || raw.cases.length > MAX_CASES_PER_SUITE) throw Error(`An evaluation suite needs 1–${MAX_CASES_PER_SUITE} cases.`);
  const cases = raw.cases.map((item, index) => normalizeCase(assignIds ? { ...item, id: `case_${crypto.randomBytes(8).toString('hex')}` } : item));
  if (new Set(cases.map(item => item.id)).size !== cases.length) throw Error('Evaluation case IDs must be unique within a suite.');
  const createdAt = Number.isSafeInteger(raw.createdAt) && raw.createdAt > 0 ? raw.createdAt : Date.now();
  const updatedAt = Number.isSafeInteger(raw.updatedAt) && raw.updatedAt >= createdAt ? raw.updatedAt : createdAt;
  return { id, name, description, agentId, providerId, modelId, cases, createdAt, updatedAt };
}

function normalizeCaseResult(raw) {
  if (raw === undefined || raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !CASE_STATES.has(raw.status)) throw Error('Invalid evaluation case result.');
  if (Object.keys(raw).some(key => !['status', 'taskStatus', 'attemptId', 'checks', 'usage', 'capturedAt'].includes(key))) throw Error('Evaluation result has unsupported fields.');
  const checks = Array.isArray(raw.checks) ? raw.checks.slice(0, 20).map(check => {
    if (!check || typeof check !== 'object' || Array.isArray(check) || !['passed', 'failed', 'stale', 'unavailable', 'missing'].includes(check.status)) throw Error('Invalid evaluation verification result.');
    return { name: boundedText(check.name, 'Evaluation check name', 120, true), status: check.status };
  }) : [];
  const usage = raw.usage === null || raw.usage === undefined ? null : (() => {
    const value = raw.usage;
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid evaluation usage receipt.');
    const count = field => Number.isSafeInteger(value[field]) && value[field] >= 0 ? value[field] : null;
    return { calls: count('calls'), elapsedMs: count('elapsedMs'), totalTokens: count('totalTokens') };
  })();
  return {
    status: raw.status,
    taskStatus: boundedText(raw.taskStatus || '', 'Evaluation task state', 32),
    attemptId: boundedText(raw.attemptId || '', 'Evaluation attempt ID', 64),
    checks,
    usage,
    capturedAt: Number.isSafeInteger(raw.capturedAt) && raw.capturedAt > 0 ? raw.capturedAt : Date.now(),
  };
}

function normalizeRunCase(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Evaluation run case must be an object.');
  if (Object.keys(raw).some(key => !['definition', 'taskId', 'attemptId', 'result'].includes(key))) throw Error('Evaluation run case has unsupported fields.');
  const definition = normalizeCase(raw.definition);
  const taskId = boundedId(raw.taskId, 'Evaluation task ID');
  const attemptId = boundedText(raw.attemptId || '', 'Evaluation attempt ID', 64);
  return { definition, taskId, attemptId, result: normalizeCaseResult(raw.result) };
}

function normalizeRun(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !RUN_STATES.has(raw.status)) throw Error('Evaluation run is invalid.');
  if (Object.keys(raw).some(key => !['id', 'suiteId', 'suiteName', 'status', 'startedAt', 'finishedAt', 'sourceCommit', 'agent', 'cases'].includes(key))) throw Error('Evaluation run has unsupported fields.');
  const id = boundedId(raw.id, 'Evaluation run ID');
  const suiteId = boundedId(raw.suiteId, 'Evaluation suite ID');
  const suiteName = boundedText(raw.suiteName, 'Evaluation suite name', MAX_NAME_BYTES, true);
  if (!Array.isArray(raw.cases) || raw.cases.length < 1 || raw.cases.length > MAX_CASES_PER_SUITE) throw Error('Evaluation run case list is invalid.');
  const cases = raw.cases.map(normalizeRunCase);
  if (new Set(cases.map(item => item.taskId)).size !== cases.length || new Set(cases.map(item => item.definition.id)).size !== cases.length) throw Error('Evaluation run tasks and case IDs must be unique.');
  const sourceCommit = boundedText(raw.sourceCommit || '', 'Evaluation source commit', 64);
  if (sourceCommit && !/^[a-f0-9]{40,64}$/i.test(sourceCommit)) throw Error('Evaluation source commit is invalid.');
  const startedAt = Number.isSafeInteger(raw.startedAt) && raw.startedAt > 0 ? raw.startedAt : Date.now();
  const finishedAt = raw.finishedAt === null || raw.finishedAt === undefined ? null : Number.isSafeInteger(raw.finishedAt) && raw.finishedAt >= startedAt ? raw.finishedAt : null;
  const agent = raw.agent && typeof raw.agent === 'object' && !Array.isArray(raw.agent)
    ? { agentId: boundedText(raw.agent.agentId || '', 'Evaluation agent ID', 120), providerId: boundedText(raw.agent.providerId || '', 'Evaluation provider ID', 120), modelId: boundedText(raw.agent.modelId || '', 'Evaluation model ID', 200) }
    : { agentId: '', providerId: '', modelId: '' };
  return { id, suiteId, suiteName, status: raw.status, startedAt, finishedAt, sourceCommit, agent, cases };
}

function normalizeStore(raw) {
  if (raw === undefined || raw === null) return { format: STORE_FORMAT, suites: [], runs: [] };
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.format !== STORE_FORMAT || !Array.isArray(raw.suites) || !Array.isArray(raw.runs)) throw Error('Evaluation storage has an unsupported format.');
  if (Object.keys(raw).some(key => !['format', 'suites', 'runs'].includes(key))) throw Error('Evaluation storage has unsupported fields.');
  if (raw.suites.length > MAX_SUITES || raw.runs.length > MAX_RUNS) throw Error('Evaluation storage exceeds its suite or run limit.');
  const suites = raw.suites.map(item => normalizeSuite(item));
  const runs = raw.runs.map(normalizeRun);
  if (new Set(suites.map(item => item.id)).size !== suites.length || new Set(runs.map(item => item.id)).size !== runs.length) throw Error('Evaluation suite and run IDs must be unique.');
  const value = { format: STORE_FORMAT, suites, runs };
  if (Buffer.byteLength(JSON.stringify(value), 'utf8') > MAX_STORE_BYTES) throw Error('Evaluation storage exceeds 4 MB. Remove old suites or run history before saving.');
  return value;
}

function normalizeSuiteExport(raw, { assignIds = true } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.format !== SUITE_FORMAT) throw Error('Choose a rabbithole-agent-eval-suite/v1 JSON file.');
  const { format: _format, ...definition } = raw;
  const suite = normalizeSuite({ ...definition, id: assignIds ? '' : raw.id, cases: raw.cases }, { assignIds });
  return suite;
}

function exportSuite(raw) {
  const suite = normalizeSuite(raw);
  return {
    format: SUITE_FORMAT,
    name: suite.name,
    description: suite.description,
    agentId: suite.agentId,
    providerId: suite.providerId,
    modelId: suite.modelId,
    cases: suite.cases.map(item => ({ title: item.title, prompt: item.prompt, verificationCommands: item.verificationCommands })),
  };
}

function gradeCase(task, ref) {
  if (ref.result && ['passed', 'failed', 'missing'].includes(ref.result.status)) return ref.result;
  if (!task) return { status: 'missing', taskStatus: 'missing', attemptId: ref.attemptId, checks: [], usage: null, capturedAt: Date.now() };
  const attemptId = ref.attemptId || task.runAttemptId || '';
  const attempt = task.attemptHistory?.find(item => item.id === attemptId);
  const statuses = new Map((task.verificationChecks || []).map(check => [check.name, check.status]));
  const checks = ref.definition.verificationCommands.map(command => ({ name: command.name, status: statuses.get(command.name) || 'missing' }));
  const currentAttempt = !!attemptId && task.verificationRunAttemptId === attemptId;
  const passed = task.status === 'completed' && currentAttempt && checks.length > 0 && checks.every(check => check.status === 'passed');
  const terminalFailure = ['failed', 'cancelled'].includes(task.status) || checks.some(check => ['failed', 'stale', 'unavailable'].includes(check.status)) || task.status === 'completed' && (!currentAttempt || checks.some(check => check.status !== 'passed'));
  const status = passed ? 'passed' : terminalFailure ? 'failed' : task.status === 'running' ? 'running' : 'incomplete';
  const fields = attempt?.usage?.fields || task.usage?.fields || {};
  const usage = task.usage ? {
    calls: attempt?.usage?.calls ?? task.usage.calls ?? null,
    elapsedMs: attempt?.usage?.elapsedMs ?? task.usage.elapsedMs ?? null,
    totalTokens: fields.totalTokens?.tokens ?? null,
  } : null;
  return { status, taskStatus: task.status, attemptId, checks, usage, capturedAt: Date.now() };
}

function synchronizeRuns(storeRaw, tasksRaw, { activeRunId = '' } = {}) {
  const store = normalizeStore(storeRaw);
  const tasks = new Map((Array.isArray(tasksRaw) ? tasksRaw : []).map(task => [task.id, task]));
  let changed = false;
  const runs = store.runs.map(run => {
    const cases = run.cases.map(ref => {
      const task = tasks.get(ref.taskId);
      if (!task) {
        if (ref.result) return ref;
        const next = { ...ref, result: gradeCase(null, ref) };
        changed = true; return next;
      }
      const attemptId = ref.attemptId || task.runAttemptId || '';
      const grade = gradeCase(task, { ...ref, attemptId });
      const stableResult = ref.result && ['passed', 'failed', 'missing'].includes(ref.result.status) ? ref.result : grade;
      const next = { ...ref, ...(attemptId ? { attemptId } : {}), result: stableResult };
      if (JSON.stringify(next) !== JSON.stringify(ref)) changed = true;
      return next;
    });
    const allFinal = cases.every(item => item.result && ['passed', 'failed'].includes(item.result.status));
    const anyRunning = cases.some(item => item.result?.status === 'running');
    const active = run.id === activeRunId;
    const status = allFinal ? 'completed' : run.status === 'preparing' && active ? 'preparing' : anyRunning || active ? 'running' : ['preparing', 'running', 'completed'].includes(run.status) ? 'interrupted' : run.status;
    const finishedAt = allFinal ? (run.finishedAt || Date.now()) : null;
    const next = { ...run, cases, status, finishedAt };
    if (JSON.stringify(next) !== JSON.stringify(run)) changed = true;
    return next;
  });
  const normalized = normalizeStore({ ...store, runs });
  return { store: normalized, changed };
}

function projectStore(storeRaw, tasksRaw) {
  const store = normalizeStore(storeRaw);
  const tasks = new Map((Array.isArray(tasksRaw) ? tasksRaw : []).map(task => [task.id, task]));
  return {
    format: store.format,
    suites: store.suites,
    runs: [...store.runs].reverse().map(run => {
      const cases = run.cases.map(ref => ({ ...ref, result: gradeCase(tasks.get(ref.taskId), ref) }));
      const passed = cases.filter(item => item.result?.status === 'passed').length;
      const failed = cases.filter(item => item.result?.status === 'failed').length;
      const missing = cases.filter(item => item.result?.status === 'missing').length;
      const complete = passed + failed;
      const status = run.status === 'preparing' ? 'preparing' : complete === cases.length ? 'completed' : missing ? 'interrupted' : cases.some(item => item.result?.status === 'running') ? 'running' : run.status;
      return { ...run, cases, passed, failed, missing, total: cases.length, completionPercent: cases.length ? Math.round((complete / cases.length) * 100) : 0, status };
    }),
  };
}

function digest(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));

function storagePath(root) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) throw Error('Evaluation storage requires an absolute workspace path.');
  return path.join(root, '.codingagentlib', 'multiplexer', 'evals-v1.json');
}

async function assertRealDirectory(directory, { create = false } = {}) {
  if (create) {
    try { await fs.mkdir(directory, { recursive: true, mode: 0o700 }); }
    catch (error) { if (error.code !== 'EEXIST') throw error; }
  }
  const stat = await fs.lstat(directory);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error('Evaluation storage must use real directories.');
}

async function readLocal(root) {
  const file = storagePath(root);
  for (const directory of [path.join(root, '.codingagentlib'), path.dirname(file)]) {
    try { await assertRealDirectory(directory); }
    catch (error) { if (error.code === 'ENOENT') return { store: normalizeStore(), revision: digest('') }; throw error; }
  }
  let bytes;
  try {
    const stat = await fs.lstat(file);
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_STORE_BYTES) throw Error('Evaluation storage must be a regular file smaller than 4 MB.');
    bytes = await fs.readFile(file);
  } catch (error) {
    if (error.code === 'ENOENT') return { store: normalizeStore(), revision: digest('') };
    throw error;
  }
  if (bytes.length > MAX_STORE_BYTES) throw Error('Evaluation storage grew beyond 4 MB while it was being read.');
  const parsed = JSON.parse(bytes.toString('utf8'));
  return { store: normalizeStore(parsed), revision: digest(bytes) };
}

async function writeLocal(root, rawStore, expectedRevision) {
  const store = normalizeStore(rawStore), file = storagePath(root), directory = path.dirname(file);
  await assertRealDirectory(path.join(root, '.codingagentlib'), { create: true });
  await assertRealDirectory(directory, { create: true });
  const lock = `${file}.lock`, deadline = Date.now() + 5000;
  let lockHandle;
  while (!lockHandle) {
    try { lockHandle = await fs.open(lock, 'wx', 0o600); }
    catch (error) {
      if (error.code !== 'EEXIST') throw error;
      try {
        const stat = await fs.lstat(lock);
        if (Date.now() - stat.mtimeMs > 30_000) { await fs.unlink(lock).catch(() => {}); continue; }
      } catch (statError) { if (statError.code === 'ENOENT') continue; throw statError; }
      if (Date.now() >= deadline) throw Error('Another editor is updating evaluation suites. Retry after it finishes; the existing suite data was retained.');
      await delay(25);
    }
  }
  let handle, temporary = '';
  try {
    let current = Buffer.alloc(0);
    try {
      const stat = await fs.lstat(file);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_STORE_BYTES) throw Error('Evaluation storage is not a bounded regular file.');
      current = await fs.readFile(file);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (digest(current) !== expectedRevision) throw Error('Evaluation suites changed in another editor. Refresh before saving; existing data was retained.');
    temporary = path.join(directory, `.${path.basename(file)}.${process.pid}.${crypto.randomBytes(8).toString('hex')}.tmp`);
    const bytes = Buffer.from(JSON.stringify(store, null, 2) + '\n', 'utf8');
    if (bytes.length > MAX_STORE_BYTES) throw Error('Evaluation storage exceeds 4 MB after formatting. Remove older suite data or run history before saving.');
    handle = await fs.open(temporary, 'wx', 0o600);
    await handle.writeFile(bytes);
    await handle.sync();
    await handle.close(); handle = null;
    await fs.rename(temporary, file);
    try { const directoryHandle = await fs.open(directory, 'r'); try { await directoryHandle.sync(); } finally { await directoryHandle.close(); } } catch {}
    return { store, revision: digest(bytes) };
  } catch (error) {
    await handle?.close().catch(() => {});
    if (temporary) await fs.unlink(temporary).catch(() => {});
    throw error;
  } finally {
    await lockHandle.close().catch(() => {});
    await fs.unlink(lock).catch(() => {});
  }
}

function recordHeads(records) {
  const resolved = new Set((records || []).flatMap(item => [item.parentRevision, ...(Array.isArray(item.payload?.resolves) ? item.payload.resolves : [])]).filter(Boolean));
  return (records || []).filter(item => !resolved.has(item.revision));
}

async function readRemote(sharedStore) {
  const records = await sharedStore.list('multiplexer_evaluations', { recordId: 'evaluations' });
  const heads = recordHeads(records);
  if (heads.length > 1) throw Error('Shared evaluation suites have concurrent revisions. No writer was discarded; resolve the evaluation conflict before saving.');
  const head = heads[0] || null;
  return { store: normalizeStore(head?.payload), revision: head?.revision || null, records };
}

async function writeRemote(sharedStore, { store: rawStore, expectedRevision, actorId }) {
  const store = normalizeStore(rawStore);
  const current = await readRemote(sharedStore);
  if (current.revision !== expectedRevision) throw Error('Shared evaluation suites changed in another install. Refresh before saving; both revisions were retained.');
  const revision = crypto.randomUUID();
  await sharedStore.append({ recordType: 'multiplexer_evaluations', recordId: 'evaluations', revision, parentRevision: expectedRevision, actorId, payload: store });
  const committed = await readRemote(sharedStore);
  if (committed.revision !== revision) throw Error('A concurrent install saved another evaluation revision. Both revisions were retained; reload and resolve the conflict before saving.');
  return { store, revision };
}

function createRun(suiteRaw, taskIds, sourceCommit = '', startedAt = Date.now()) {
  const suite = normalizeSuite(suiteRaw);
  if (!Array.isArray(taskIds) || taskIds.length !== suite.cases.length || taskIds.some(id => typeof id !== 'string') || new Set(taskIds).size !== taskIds.length) throw Error('Evaluation run needs one unique Multiplexer task per case.');
  return normalizeRun({
    id: `evalrun_${crypto.randomBytes(12).toString('hex')}`,
    suiteId: suite.id, suiteName: suite.name, status: 'preparing', startedAt, finishedAt: null, sourceCommit,
    agent: { agentId: suite.agentId, providerId: suite.providerId, modelId: suite.modelId },
    cases: suite.cases.map((definition, index) => ({ definition, taskId: taskIds[index], attemptId: '', result: null })),
  });
}

function replaceSuite(storeRaw, suiteRaw) {
  const store = normalizeStore(storeRaw), suite = normalizeSuite(suiteRaw);
  const index = store.suites.findIndex(item => item.id === suite.id);
  const suites = [...store.suites];
  if (index < 0 && suites.length >= MAX_SUITES) throw Error(`Evaluation suite limit is ${MAX_SUITES}.`);
  if (index >= 0) suites[index] = suite; else suites.unshift(suite);
  return normalizeStore({ ...store, suites });
}

function removeSuite(storeRaw, suiteId) {
  const store = normalizeStore(storeRaw), id = boundedId(suiteId, 'Evaluation suite ID');
  return normalizeStore({ ...store, suites: store.suites.filter(item => item.id !== id) });
}

function addRun(storeRaw, runRaw) {
  const store = normalizeStore(storeRaw), run = normalizeRun(runRaw);
  if (store.runs.length >= MAX_RUNS) throw Error(`Evaluation run history limit is ${MAX_RUNS}. Remove an older run before starting another.`);
  const runs = [run, ...store.runs];
  return normalizeStore({ ...store, runs });
}

function removeRun(storeRaw, runId) {
  const store = normalizeStore(storeRaw), id = boundedId(runId, 'Evaluation run ID');
  return normalizeStore({ ...store, runs: store.runs.filter(item => item.id !== id) });
}

module.exports = {
  STORE_FORMAT, SUITE_FORMAT, MAX_SUITES, MAX_CASES_PER_SUITE, MAX_RUNS, MAX_STORE_BYTES,
  normalizeCase, normalizeSuite, normalizeStore, normalizeSuiteExport, exportSuite, normalizeRun,
  gradeCase, synchronizeRuns, projectStore, storagePath, readLocal, writeLocal, readRemote, writeRemote,
  createRun, replaceSuite, removeSuite, addRun, removeRun,
};
