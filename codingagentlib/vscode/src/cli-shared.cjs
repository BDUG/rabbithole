'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { RemoteWorkspaceStore, normalizedConfig } = require('./remote-workspace-store.cjs');
const { WorkspaceSync } = require('./workspace-sync.cjs');
const { processIdentity, processMatches } = require('./multiplexer-cli-supervisor.cjs');
const MultiplexerModel = require('./multiplexer-model.cjs');
const MultiplexerCli = require('./cli-multiplexer.cjs');

function defaultStorageRoot() {
  if (process.env.RABBITHOLE_SHARED_STORAGE) return path.resolve(process.env.RABBITHOLE_SHARED_STORAGE);
  if (process.platform === 'win32') return path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'RabbitHole', 'shared');
  return path.join(process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config'), 'rabbithole-cli', 'shared');
}

function scopeId(workspace, config) {
  const identity = { workspace, provider: config.provider, endpoint: config.endpoint, collection: config.collection, tenantId: config.tenantId, workspaceId: config.workspaceId };
  if (config.provider === 'surrealdb') Object.assign(identity, { namespace: config.namespace, database: config.database });
  return crypto.createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}

async function privateDirectory(directory) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Shared CLI storage must be a real directory: ' + directory);
  if (process.platform !== 'win32') await fs.chmod(directory, 0o700);
}

async function readPrivateJson(file, label, maxBytes = 256 * 1024) {
  let stat;
  try { stat = await fs.lstat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink()) throw Error(label + ' must be a regular file.');
  if (stat.size > maxBytes) throw Error(label + ' exceeds its size limit.');
  if (process.platform !== 'win32') await fs.chmod(file, 0o600);
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

async function writePrivateJson(file, value) {
  const directory = path.dirname(file);
  await privateDirectory(directory);
  const temporary = file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  try {
    await fs.writeFile(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
    if (process.platform !== 'win32') await fs.chmod(temporary, 0o600);
    await fs.rename(temporary, file);
  } finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
}

async function acquireStateLock(file, workspace, config) {
  const pid = process.pid, identity = await processIdentity(pid);
  if (!identity) throw Error('This platform cannot verify a process identity for shared synchronization state; refusing to run without the local state lock.');
  const lock = file + '.lock', record = { format: 'rabbithole-shared-cli-lock/v1', pid, identity, workspace, scope: scopeId(workspace, config), startedAt: new Date().toISOString() };
  let handle;
  try { handle = await fs.open(lock, 'wx', 0o600); }
  catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let fingerprint = 'unavailable';
    try { const bytes = await fs.readFile(lock); if (bytes.length <= 16 * 1024) fingerprint = crypto.createHash('sha256').update(bytes).digest('hex'); } catch {}
    throw Error('A shared CLI state lock already exists at ' + lock + ' (fingerprint ' + fingerprint + '). Run `rabbithole shared recover-lock --expected-revision ' + fingerprint + '` only after confirming its owner process has stopped.');
  }
  try { await handle.writeFile(JSON.stringify(record) + '\n'); await handle.sync(); }
  catch (error) { await handle.close().catch(() => {}); await fs.rm(lock, { force: true }).catch(() => {}); throw error; }
  await handle.close();
  return async () => {
    const current = await readPrivateJson(lock, 'Shared CLI state lock', 16 * 1024);
    if (JSON.stringify(current) !== JSON.stringify(record)) throw Error('Shared CLI state lock changed while this command was running; it was retained for inspection.');
    await fs.rm(lock, { force: true });
  };
}

function normalizeConfigInput(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Shared database configuration must be a JSON object.');
  const allowed = ['provider', 'endpoint', 'collection', 'namespace', 'database', 'tenantId', 'workspaceId', 'apiKeyEnv'];
  if (Object.keys(value).some(key => !allowed.includes(key)) || Object.hasOwn(value, 'apiKey')) throw Error('Shared database config accepts provider, endpoint, collection, namespace, database, tenantId, workspaceId and apiKeyEnv; credentials must come from the named environment variable.');
  const config = normalizedConfig(value);
  const apiKeyEnv = value.apiKeyEnv || 'RABBITHOLE_SHARED_API_KEY';
  if (typeof apiKeyEnv !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(apiKeyEnv)) throw Error('Shared database API-key environment variable name is invalid.');
  return { ...config, apiKeyEnv };
}

class JsonState {
  constructor(file, data) { this.file = file; this.data = data; this.tail = Promise.resolve(); }
  get(key) { return this.data[key]; }
  update(key, value) {
    this.data[key] = value;
    const snapshot = JSON.parse(JSON.stringify(this.data));
    const operation = this.tail.catch(() => {}).then(async () => {
      await writePrivateJson(this.file, snapshot);
    });
    this.tail = operation;
    return operation;
  }
}

async function loadConfiguration(storageRoot) {
  const file = path.join(storageRoot, 'config.json');
  const saved = await readPrivateJson(file, 'Shared database config');
  if (!saved) throw Error('No shared database is configured. Run `rabbithole shared configure --input CONFIG.json` first.');
  const config = normalizeConfigInput(saved);
  const apiKey = process.env[config.apiKeyEnv] || '';
  return { file, config, apiKey, store: new RemoteWorkspaceStore(config, { apiKey }) };
}

async function openTaskWorkspaceMirror({ workspace, taskId, storageRoot = defaultStorageRoot(), runtime = false } = {}) {
  const root = await fs.realpath(workspace);
  if (typeof taskId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(taskId)) throw Error('A valid Multiplexer task ID is required for task storage.');
  const connection = await loadConfiguration(storageRoot), { config, apiKey } = connection;
  const taskWorkspaceId = 'task-' + crypto.createHash('sha256').update(config.workspaceId + '\0' + taskId).digest('hex');
  const scopedConfig = runtime
    ? { ...config, workspaceId: 'runtime-' + crypto.createHash('sha256').update(taskWorkspaceId).digest('hex') }
    : { ...config, workspaceId: taskWorkspaceId };
  const store = new RemoteWorkspaceStore(scopedConfig, { apiKey });
  await store.ensureSchema();
  await store.ensureWorkspaceManifest();
  const syncRoot = runtime ? path.join(root, '.codingagentlib-rust') : root;
  if (runtime) {
    await privateDirectory(syncRoot);
    const stat = await fs.lstat(syncRoot);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('RabbitHole runtime state must be a real directory before database synchronization.');
  }
  const stateDirectory = path.join(storageRoot, 'state');
  await privateDirectory(stateDirectory);
  const stateFile = path.join(stateDirectory, scopeId(syncRoot, scopedConfig) + '.json');
  const release = await acquireStateLock(stateFile, syncRoot, scopedConfig);
  let state, sync;
  try {
    const data = await readPrivateJson(stateFile, 'Task shared synchronization state', 16 * 1024 * 1024) || {};
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw Error('Task shared synchronization state has an invalid shape.');
    state = new JsonState(stateFile, data);
    const actorId = 'cli-task-' + crypto.createHash('sha256').update(storageRoot + '\0' + config.tenantId).digest('hex').slice(0, 32);
    sync = new WorkspaceSync({ root: syncRoot, store, actorId, state, ignoredPaths: runtime ? ['lock'] : [] });
    const pulled = await sync.pull();
    if (pulled.conflicts.length) throw Error('Shared task worktree has unresolved file conflicts: ' + pulled.conflicts.slice(0, 8).join(', ') + '. Resolve them before running the task.');
    return {
      sync,
      async close() { try { await sync.close(); await state.tail; } finally { await release(); } },
    };
  } catch (error) {
    try { await sync?.close(); await state?.tail; } finally { await release(); }
    throw error;
  }
}

async function openTaskWorkspaceMirrors({ workspace, taskId, storageRoot = defaultStorageRoot(), backend = 'inherit' } = {}) {
  if (!['inherit', 'local', 'database'].includes(backend)) throw Error('Task storage backend must be inherit, local or database.');
  if (backend === 'local') return null;
  try { await loadConfiguration(storageRoot); }
  catch (error) {
    if (backend === 'inherit' && String(error.message || '').startsWith('No shared database is configured.')) return null;
    throw error;
  }
  const files = await openTaskWorkspaceMirror({ workspace, taskId, storageRoot });
  try {
    const runtime = await openTaskWorkspaceMirror({ workspace, taskId, storageRoot, runtime: true });
    return {
      files, runtime,
      async close() { try { await runtime.close(); } finally { await files.close(); } },
    };
  } catch (error) {
    await files.close().catch(() => {});
    throw error;
  }
}

function targetSummary(config) {
  return [
    'Provider: ' + config.provider,
    'Endpoint: ' + config.endpoint,
    'Collection/index: ' + config.collection,
    ...(config.provider === 'surrealdb' ? ['Namespace: ' + config.namespace, 'Database: ' + config.database] : []),
    'Tenant ID: ' + config.tenantId,
    'Workspace ID: ' + config.workspaceId,
    'API key variable: ' + config.apiKeyEnv + (process.env[config.apiKeyEnv] ? ' (set)' : ' (not set)'),
  ].join('\n');
}

async function withSync({ workspace, storageRoot, config, store, actorId }, callback) {
  const id = scopeId(workspace, config), stateDirectory = path.join(storageRoot, 'state');
  await privateDirectory(stateDirectory);
  const stateFile = path.join(stateDirectory, id + '.json'), release = await acquireStateLock(stateFile, workspace, config);
  let data;
  try { data = await readPrivateJson(stateFile, 'Shared synchronization state', 16 * 1024 * 1024) || {}; }
  catch (error) { await release(); throw error; }
  if (!data || typeof data !== 'object' || Array.isArray(data)) { await release(); throw Error('Shared synchronization state has an invalid shape.'); }
  const state = new JsonState(stateFile, data);
  let sync;
  try { sync = new WorkspaceSync({ root: workspace, store, actorId, state }); }
  catch (error) { await release(); throw error; }
  try { return await callback(sync); }
  finally { try { await sync.close(); await state.tail; } finally { await release(); } }
}

function currentHeads(records) {
  const parents = new Set(records.flatMap(item => [item.parentRevision, ...(Array.isArray(item.payload?.resolves) ? item.payload.resolves : [])]).filter(Boolean));
  return records.filter(item => !parents.has(item.revision));
}

async function sharedBoardState(store) {
  if (store.supportsCoordinationHeadCas?.() && store.readCoordinationBoard) return store.readCoordinationBoard();
  const records = await store.list('multiplexer_board', { recordId: 'board' });
  return { head: null, board: null, records, branches: currentHeads(records) };
}

function visibleBoardHeads(state) {
  return state.head ? (state.board ? [state.board] : []) : state.branches;
}

async function commitSharedBoard(store, { expectedRevision, revision, actorId, tasks, resolves }) {
  if (store.supportsCoordinationHeadCas?.() && store.commitBoardRevision) {
    return store.commitBoardRevision({ expectedRevision, revision, actorId, tasks, resolves });
  }
  const payload = { tasks, ...(Array.isArray(resolves) && resolves.length ? { resolves } : {}) };
  await store.append({ recordType: 'multiplexer_board', recordId: 'board', revision, parentRevision: expectedRevision, actorId, payload });
  return { revision, parentRevision: expectedRevision };
}

function conflictFingerprint(conflict) {
  const branches = conflict.branches.map(item => item.revision).sort();
  return crypto.createHash('sha256').update(JSON.stringify({ path: conflict.path, branches })).digest('hex');
}

function boardFingerprint(branches) {
  return crypto.createHash('sha256').update(JSON.stringify(branches.map(item => item.revision).sort())).digest('hex');
}

function taskBoardRevision(tasks) {
  return crypto.createHash('sha256').update(JSON.stringify(tasks.filter(task => !task.archived).map(({ outputTail, ...task }) => task))).digest('hex');
}

async function acquireLocalBoardLock(root) {
  const boardFile = MultiplexerCli.boardPath(root), boardDirectory = path.dirname(boardFile);
  for (const directory of [path.dirname(boardDirectory), boardDirectory]) {
    let stat;
    try { stat = await fs.lstat(directory); }
    catch (error) { if (error.code !== 'ENOENT') throw error; await fs.mkdir(directory, { mode: 0o700 }); stat = await fs.lstat(directory); }
    if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error('Project Multiplexer storage must use real directories.');
    if (process.platform !== 'win32') await fs.chmod(directory, 0o700);
  }
  await MultiplexerCli.readBoard(root);
  const lock = boardFile + '.cli-lock';
  let handle;
  try { handle = await fs.open(lock, 'wx', 0o600); }
  catch (error) { if (error.code === 'EEXIST') throw Error('A local Multiplexer board update is active. Retry after it finishes.'); throw error; }
  return async () => { await handle.close(); await fs.rm(lock, { force: true }); };
}

function canonicalJson(value) {
  return JSON.stringify(value, (key, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(name => [name, item[name]])) : item);
}

async function readSharedSession(store, sessionId) {
  const manifests = await store.list('agent_session', { recordId: sessionId }), branches = currentHeads(manifests);
  if (branches.length > 1) throw Error('Shared session ' + sessionId + ' has concurrent revisions. Resolve them before migration.');
  const head = branches[0];
  if (!head) return null;
  const events = [];
  for (const [pageIndex, page] of (head.payload.pages || []).entries()) {
    const records = await store.get('session_page', page.recordId, page.revision);
    if (records.length !== 1) throw Error('A shared session event page is missing or duplicated.');
    const body = records[0].payload;
    if (!Array.isArray(body.events)) throw Error('A shared session event page does not contain an event array.');
    const legacyHash = crypto.createHash('sha256').update(JSON.stringify(body.events)).digest('hex');
    const canonicalHash = crypto.createHash('sha256').update(canonicalJson(body.events)).digest('hex');
    if (body.sessionId !== sessionId || body.snapshotRevision !== (page.snapshotRevision || head.revision) || body.pageIndex !== pageIndex || body.events.length !== page.count || body.eventsHash !== page.eventsHash || (body.eventsHash !== undefined || page.eventsHash !== undefined) && ![legacyHash, canonicalHash].includes(page.eventsHash)) throw Error('A shared session event page failed validation.');
    events.push(...body.events);
  }
  if (events.length !== head.payload.eventCount) throw Error('Shared session event count does not match its manifest.');
  return { ...head.payload.metadata, id: sessionId, format: head.payload.format, events };
}

async function appendSharedSessionRevision(store, actorId, session, parentRevision = null) {
  if (!session || !/^[a-f0-9]{32}$/i.test(session.id || '') || !Array.isArray(session.events)) throw Error('Session data is incomplete or has an invalid ID.');
  if (session.events.length > 1_000_000 || Buffer.byteLength(JSON.stringify(session), 'utf8') > 12_000_000) throw Error('Session exceeds the native worker import size limit.');
  const revision = crypto.randomUUID(), metadata = { ...session };
  delete metadata.events;
  if (Buffer.byteLength(JSON.stringify(metadata), 'utf8') > 1_500_000) throw Error('Session metadata exceeds the shared manifest size limit.');
  const pages = [], pageWrites = [];
  let pageEvents = [], pageBytes = 2;
  const flush = () => {
    if (!pageEvents.length) return;
    const pageIndex = pages.length, recordId = session.id + '.' + revision + '.' + pageIndex, pageRevision = revision + '.' + pageIndex;
    const eventsJson = store.config.provider === 'surrealdb' ? canonicalJson(pageEvents) : JSON.stringify(pageEvents);
    const eventsHash = crypto.createHash('sha256').update(eventsJson).digest('hex');
    pageWrites.push({ recordType: 'session_page', recordId, revision: pageRevision, parentRevision: null, actorId, payload: { sessionId: session.id, snapshotRevision: revision, pageIndex, events: pageEvents, eventsHash } });
    pages.push({ recordId, revision: pageRevision, count: pageEvents.length, snapshotRevision: revision, eventsHash });
    pageEvents = []; pageBytes = 2;
  };
  for (const event of session.events) {
    const bytes = Buffer.byteLength(JSON.stringify(event)) + 1;
    if (bytes > 1024 * 1024) throw Error('A local session event exceeds the shared-store page limit.');
    if (pageBytes + bytes > 1024 * 1024) flush();
    pageEvents.push(event); pageBytes += bytes;
  }
  flush();
  if (pages.length > 10001) throw Error('Session requires too many shared pages.');
  const manifest = { format: 'codingagentlib-rust/session-v1', metadata, pages, eventCount: session.events.length };
  if (Buffer.byteLength(JSON.stringify(manifest), 'utf8') > 1_800_000) throw Error('Shared session manifest exceeds the database record size limit.');
  for (const page of pageWrites) await store.append(page);
  await store.append({ recordType: 'agent_session', recordId: session.id, revision, parentRevision, actorId, payload: manifest });
  return revision;
}

async function writeSharedSession(store, actorId, session) {
  if (!session || typeof session.id !== 'string' || !session.id || !Array.isArray(session.events)) throw Error('Local session data is incomplete.');
  const existing = await readSharedSession(store, session.id);
  if (existing) {
    if (canonicalJson(existing) !== canonicalJson(session)) throw Error('Local session ' + session.id + ' differs from its shared revision. Both versions were retained; resolve the session conflict first.');
    return { id: session.id, migrated: false, alreadyPresent: true };
  }
  const appeared = await store.list('agent_session', { recordId: session.id });
  if (appeared.length) throw Error('A shared revision appeared for local session ' + session.id + ' during migration. No session revision was written; inspect and retry.');
  const revision = await appendSharedSessionRevision(store, actorId, session);
  const verified = await readSharedSession(store, session.id);
  if (!verified || canonicalJson(verified) !== canonicalJson(session)) throw Error('Shared session migration failed read-back verification or found a concurrent writer. The local session and all remote pages remain available.');
  return { id: session.id, migrated: true, revision };
}

async function sharedSessions(action, rest, { root, storage, config, store, values, confirm, workerBinary }) {
  const actorId = 'cli-' + crypto.createHash('sha256').update(storage + '\0' + config.tenantId).digest('hex').slice(0, 32);
  if (action === 'status' || action === 'conflicts') {
    if (rest.length) throw Error('Usage: rabbithole shared sessions status|conflicts.');
    const proposal = { title: 'Inspect shared RabbitHole sessions', detail: targetSummary(config) + '\nWorkspace: ' + root + '\nThis reads session manifests and pages; it does not change local sessions or shared records.', prompt: 'Contact the shared database and inspect saved sessions?' };
    if (!await confirm(proposal)) throw Error('Shared session inspection was not approved.');
    const manifests = await store.list('agent_session'), groups = new Map();
    for (const manifest of manifests) { if (!groups.has(manifest.recordId)) groups.set(manifest.recordId, []); groups.get(manifest.recordId).push(manifest); }
    return { sessions: [...groups.entries()].map(([id, records]) => {
      const branches = currentHeads(records);
      return { id, conflictFingerprint: branches.length > 1 ? boardFingerprint(branches) : null, branches: branches.map(branch => ({ revision: branch.revision, actorId: branch.actorId, createdAt: branch.createdAt, status: branch.payload.metadata?.status, goal: String(branch.payload.metadata?.goal || '').slice(0, 200) })) };
    }) };
  }
  if (action === 'import') {
    if (rest.length !== 1) throw Error('Usage: rabbithole shared sessions import SESSION_ID.');
    const sessionId = rest[0];
    const proposal = { title: 'Import shared RabbitHole session', detail: targetSummary(config) + '\nWorkspace: ' + root + '\nSession: ' + sessionId + '\nThe immutable shared snapshot will be validated and copied into the local native session store as a paused session. Existing local sessions are retained and cannot be overwritten.', prompt: 'Read this shared session and import it locally?' };
    if (!await confirm(proposal)) throw Error('Shared session import was not approved.');
    const session = await readSharedSession(store, sessionId);
    if (!session) throw Error('Shared session was not found: ' + sessionId);
    try { await fs.access(workerBinary); } catch { throw Error('Native worker is missing: ' + workerBinary + '\nBuild it with npm run build:native from codingagentlib/vscode, or pass --worker PATH.'); }
    const { Worker } = require('./worker.cjs'), worker = new Worker(workerBinary, root, []);
    try {
      await worker.dispatch({ op: 'health' });
      const imported = await worker.dispatch({ op: 'import_session', value: session });
      const current = currentHeads(await store.list('agent_session', { recordId: sessionId }));
      return { sessionId, imported: true, status: imported.status, localStatus: imported.status, sharedRevision: current.length === 1 ? current[0].revision : null, sharedChangedDuringImport: current.length !== 1 };
    } finally { await worker.close(); }
  }
  if (action === 'publish') {
    if (rest.length !== 1 || !values.expectedRevision) throw Error('Usage: rabbithole shared sessions publish SESSION_ID --expected-revision SHARED_REVISION.');
    const sessionId = rest[0];
    const proposal = { title: 'Publish resumed RabbitHole session', detail: targetSummary(config) + '\nWorkspace: ' + root + '\nSession: ' + sessionId + '\nExpected shared revision: ' + values.expectedRevision + '\nOnly a local event history that extends this exact shared snapshot will be written as a child revision. Concurrent writers remain separate branches.', prompt: 'Publish this local session revision to the shared database?' };
    if (!await confirm(proposal)) throw Error('Shared session publish was not approved.');
    try { await fs.access(workerBinary); } catch { throw Error('Native worker is missing: ' + workerBinary + '\nBuild it with npm run build:native from codingagentlib/vscode, or pass --worker PATH.'); }
    const { Worker } = require('./worker.cjs'), worker = new Worker(workerBinary, root, []);
    try {
      await worker.dispatch({ op: 'health' });
      const local = await worker.dispatch({ op: 'session', session: sessionId });
      const records = await store.list('agent_session', { recordId: sessionId }), branches = currentHeads(records);
      if (branches.length !== 1 || branches[0].revision !== values.expectedRevision) throw Error('The shared session no longer has the reviewed revision as its single current head. Inspect shared sessions status/conflicts and retry.');
      const base = await readSharedSession(store, sessionId);
      if (!base) throw Error('Shared session was not found. Use shared sessions migrate for a new session.');
      if (local.events.length < base.events.length || base.events.some((event, index) => canonicalJson(local.events[index]) !== canonicalJson(event))) throw Error('The local session does not extend the selected shared transcript. No shared revision was written.');
      if (canonicalJson(local) === canonicalJson(base)) return { sessionId, published: false, alreadyCurrent: true, revision: branches[0].revision };
      const latest = currentHeads(await store.list('agent_session', { recordId: sessionId }));
      if (latest.length !== 1 || latest[0].revision !== values.expectedRevision) throw Error('The shared session changed after review. No revision was written; inspect and retry.');
      const revision = await appendSharedSessionRevision(store, actorId, local, values.expectedRevision);
      const after = currentHeads(await store.list('agent_session', { recordId: sessionId }));
      if (after.length !== 1 || after[0].revision !== revision) throw Error('The session publish created a concurrent branch. All revisions were retained; inspect shared sessions conflicts before resolving.');
      const verified = await readSharedSession(store, sessionId);
      if (canonicalJson(verified) !== canonicalJson(local)) throw Error('Published shared session failed read-back verification. The local session and all shared revisions remain available.');
      return { sessionId, published: true, revision, parentRevision: values.expectedRevision, events: local.events.length };
    } finally { await worker.close(); }
  }
  if (action === 'resolve') {
    if (rest.length !== 1 || !values.choice || !values.expectedRevision) throw Error('Usage: rabbithole shared sessions resolve SESSION_ID --choice REVISION --expected-revision CONFLICT_HASH.');
    const sessionId = rest[0], records = (await store.list('agent_session', { recordId: sessionId })), branches = currentHeads(records);
    if (branches.length < 2 || boardFingerprint(branches) !== values.expectedRevision) throw Error('The shared session conflict changed after review. Run shared sessions conflicts and retry.');
    const selected = branches.find(item => item.revision === values.choice);
    if (!selected) throw Error('Choose a current session revision from shared sessions conflicts.');
    const proposal = { title: 'Resolve shared RabbitHole session conflict', detail: targetSummary(config) + '\nWorkspace: ' + root + '\nSession: ' + sessionId + '\nChoose revision: ' + selected.revision + '\nAll prior transcripts remain archived.', prompt: 'Make this saved session revision current?' };
    if (!await confirm(proposal)) throw Error('Shared session resolution was not approved.');
    const latest = currentHeads(await store.list('agent_session', { recordId: sessionId }));
    if (boardFingerprint(latest) !== values.expectedRevision) throw Error('The shared session conflict changed after confirmation. No revision was written; inspect and retry.');
    const latestSelected = latest.find(item => item.revision === selected.revision);
    const revision = crypto.randomUUID();
    await store.append({ recordType: 'agent_session', recordId: sessionId, revision, parentRevision: latestSelected.revision, actorId, payload: { ...latestSelected.payload, resolves: latest.map(item => item.revision) } });
    const after = currentHeads((await store.list('agent_session', { recordId: sessionId })));
    if (after.length !== 1 || after[0].revision !== revision) throw Error('The shared session changed while resolving its conflict. All revisions were retained; inspect and retry.');
    const verified = await readSharedSession(store, sessionId);
    if (!verified) throw Error('Resolved shared session could not be read back.');
    return { sessionId, resolved: latest.length, revision, selectedRevision: latestSelected.revision };
  }
  if (action === 'migrate') {
    if (rest.length) throw Error('Usage: rabbithole shared sessions migrate.');
    try { await fs.access(workerBinary); } catch { throw Error('Native worker is missing: ' + workerBinary + '\nBuild it with npm run build:native from codingagentlib/vscode, or pass --worker PATH.'); }
    const { Worker } = require('./worker.cjs'), worker = new Worker(workerBinary, root, []);
    try {
      await worker.dispatch({ op: 'health' });
      const result = await worker.dispatch({ op: 'sessions' }), summaries = result.sessions || [];
      const proposal = { title: 'Migrate saved RabbitHole sessions', detail: targetSummary(config) + '\nWorkspace: ' + root + '\nLocal saved sessions: ' + summaries.length + '\nFull session transcripts, tool events and metadata will be copied as immutable pages. Local sessions remain available. Existing differing shared sessions are retained and reported as conflicts.', prompt: 'Copy these saved sessions to the shared database?' };
      if (!await confirm(proposal)) throw Error('Shared session migration was not approved.');
      await store.ensureSchema(); await store.ensureWorkspaceManifest();
      const migrated = [], alreadyPresent = [], savedIds = new Set(summaries.map(item => item.id));
      for (const summary of summaries) {
        const session = await worker.dispatch({ op: 'session', session: summary.id });
        const outcome = await writeSharedSession(store, actorId, session);
        (outcome.migrated ? migrated : alreadyPresent).push(outcome);
      }
      const final = await worker.dispatch({ op: 'sessions' }), finalIds = new Set((final.sessions || []).map(item => item.id));
      if (savedIds.size !== finalIds.size || [...savedIds].some(id => !finalIds.has(id))) throw Error('Local session inventory changed during migration. Copied records and local sessions were retained; rerun migration to reconcile.');
      return { migrated, alreadyPresent, total: summaries.length };
    } finally { await worker.close(); }
  }
  throw Error('Unknown shared sessions command: ' + (action || '(missing)') + '. Use shared sessions status|migrate|conflicts|resolve.');
}

async function sharedBoard(action, rest, { root, storage, config, store, values, confirm }) {
  const actorId = 'cli-' + crypto.createHash('sha256').update(storage + '\0' + config.tenantId).digest('hex').slice(0, 32);
  if (action === 'status' || action === 'conflicts') {
    if (rest.length) throw Error('Usage: rabbithole shared board status|conflicts.');
    const proposal = { title: 'Inspect shared Multiplexer board', detail: targetSummary(config) + '\nWorkspace: ' + root + '\nThis reads saved board revisions and does not change the local or shared board.', prompt: 'Contact the shared database and inspect the task board?' };
    if (!await confirm(proposal)) throw Error('Shared board inspection was not approved.');
    const local = MultiplexerModel.normalizeTasks(await MultiplexerCli.readBoard(root));
    const boardState = await sharedBoardState(store), branches = visibleBoardHeads(boardState);
    return {
      workspace: root,
      local: { taskCount: local.length, revision: taskBoardRevision(local) },
      shared: branches.map(branch => ({ revision: branch.revision, actorId: branch.actorId, createdAt: branch.createdAt, taskCount: branch.payload.tasks.length })),
      conflictFingerprint: branches.length > 1 ? boardFingerprint(branches) : null,
      localMatchesShared: branches.length === 1 && canonicalJson(MultiplexerModel.normalizeTasks(branches[0].payload.tasks)) === canonicalJson(local),
    };
  }
  if (action === 'migrate') {
    if (rest.length) throw Error('Usage: rabbithole shared board migrate.');
    const local = MultiplexerModel.normalizeTasks(await MultiplexerCli.readBoard(root));
    if (local.some(task => task.status === 'running')) throw Error('A local board task is marked running. Stop or recover it before migrating the board.');
    const sourceRevision = taskBoardRevision(local);
    const proposal = { title: 'Migrate local Multiplexer board', detail: targetSummary(config) + '\nWorkspace: ' + root + '\nTasks: ' + local.length + '\nLocal board revision: ' + taskBoardRevision(local) + '\nThe local board remains unchanged. Migration refuses to overwrite a different shared board.', prompt: 'Copy this local board into shared storage?' };
    if (!await confirm(proposal)) throw Error('Shared board migration was not approved.');
    const release = await acquireLocalBoardLock(root);
    try {
      const currentLocal = MultiplexerModel.normalizeTasks(await MultiplexerCli.readBoard(root));
      if (taskBoardRevision(currentLocal) !== sourceRevision || JSON.stringify(currentLocal) !== JSON.stringify(local)) throw Error('The local board changed after review. Run shared board status and confirm the current revision before retrying.');
      await store.ensureSchema(); await store.ensureWorkspaceManifest();
      let boardState = await sharedBoardState(store), branches = visibleBoardHeads(boardState);
      if (branches.length > 1) throw Error('The shared task board already has conflicting revisions; resolve it before migration.');
      if (branches.length === 1) {
        const current = MultiplexerModel.normalizeTasks(branches[0].payload.tasks);
        if (canonicalJson(current) !== canonicalJson(local)) throw Error('The shared task board contains different data. Local and remote boards were both retained; resolve the difference before migrating.');
        if (store.supportsCoordinationHeadCas?.() && !boardState.head) boardState = await store.readCoordinationBoard({ createIfMissing: true, initialRevision: branches[0].revision });
        return { migrated: false, alreadyPresent: true, taskCount: local.length, revision: branches[0].revision };
      }
      const revision = crypto.randomUUID();
      await commitSharedBoard(store, { expectedRevision: null, revision, actorId, tasks: local });
      const verifiedState = await sharedBoardState(store), verified = visibleBoardHeads(verifiedState);
      if (verified.length !== 1 || verified[0].revision !== revision || canonicalJson(MultiplexerModel.normalizeTasks(verified[0].payload.tasks)) !== canonicalJson(local)) throw Error('Board migration verification found a concurrent writer or mismatched data. The local board and all remote revisions remain available.');
      return { migrated: true, taskCount: local.length, revision };
    } finally { await release(); }
  }
  if (action === 'import') {
    if (rest.length || !values.expectedRevision || !values.expectedLocalRevision) throw Error('Usage: rabbithole shared board import --expected-revision SHARED_REVISION --expected-local-revision LOCAL_REVISION.');
    const local = MultiplexerModel.normalizeTasks(await MultiplexerCli.readBoard(root)), localRevision = taskBoardRevision(local);
    if (localRevision !== values.expectedLocalRevision) throw Error('The local board changed after review. Run shared board status and use its current local revision.');
    if (local.length) throw Error('Shared board import only writes into an empty local board. Preserve or migrate local tasks before importing.');
    const boardState = await sharedBoardState(store), branches = visibleBoardHeads(boardState);
    if (branches.length !== 1 || branches[0].revision !== values.expectedRevision) throw Error('The shared board is not at the reviewed single revision. Run shared board status/conflicts and retry with its current revision.');
    const tasks = MultiplexerModel.normalizeTasks(branches[0].payload.tasks);
    if (tasks.some(task => task.status === 'running')) throw Error('The shared board contains running tasks. Wait for them to finish or recover them before importing.');
    const proposal = { title: 'Import shared Multiplexer board', detail: targetSummary(config) + '\nWorkspace: ' + root + '\nShared revision: ' + branches[0].revision + '\nTasks: ' + tasks.length + '\nLocal board revision: ' + localRevision + '\nImport writes only into an empty local board. It copies task definitions and history, but does not import remote runtime files or worktrees.', prompt: 'Copy this reviewed shared board into the empty local board?' };
    if (!await confirm(proposal)) throw Error('Shared board import was not approved.');
    const currentLocal = MultiplexerModel.normalizeTasks(await MultiplexerCli.readBoard(root));
    if (taskBoardRevision(currentLocal) !== localRevision || JSON.stringify(currentLocal) !== JSON.stringify(local)) throw Error('The local board changed after confirmation. No import was written; inspect and retry.');
    const latestBoardState = await sharedBoardState(store), currentBranches = visibleBoardHeads(latestBoardState);
    if (currentBranches.length !== 1 || currentBranches[0].revision !== branches[0].revision) throw Error('The shared board changed after confirmation. No import was written; inspect and retry.');
    const saved = await MultiplexerCli.writeBoard(root, tasks, localRevision);
    const imported = MultiplexerModel.normalizeTasks(await MultiplexerCli.readBoard(root));
    const verifiedBoardState = await sharedBoardState(store), verifiedBranches = visibleBoardHeads(verifiedBoardState);
    return { imported: true, taskCount: imported.length, sharedRevision: branches[0].revision, localRevision: saved.revision, sharedChangedDuringImport: verifiedBranches.length !== 1 || verifiedBranches[0].revision !== branches[0].revision };
  }
  if (action === 'publish') {
    if (rest.length || !values.expectedRevision || !values.expectedLocalRevision) throw Error('Usage: rabbithole shared board publish --expected-revision BASE_SHARED_REVISION --expected-local-revision LOCAL_REVISION.');
    const local = MultiplexerModel.normalizeTasks(await MultiplexerCli.readBoard(root)), localRevision = taskBoardRevision(local);
    if (localRevision !== values.expectedLocalRevision) throw Error('The local board changed after review. Run shared board status and use its current local revision.');
    if (local.some(task => task.status === 'running')) throw Error('A local task is marked running. Stop or recover it before publishing the board.');
    const boardState = await sharedBoardState(store), branches = visibleBoardHeads(boardState);
    if (branches.length !== 1 || branches[0].revision !== values.expectedRevision) throw Error('The shared board is not at the reviewed base revision. Run shared board status/conflicts and retry with the current revision.');
    const sharedTasks = MultiplexerModel.normalizeTasks(branches[0].payload.tasks);
    if (canonicalJson(sharedTasks) === canonicalJson(local)) return { published: false, alreadyPresent: true, taskCount: local.length, revision: branches[0].revision };
    const proposal = { title: 'Publish local Multiplexer board changes', detail: targetSummary(config) + '\nWorkspace: ' + root + '\nLocal revision: ' + localRevision + ' (' + local.length + ' tasks)\nReviewed shared base: ' + branches[0].revision + ' (' + sharedTasks.length + ' tasks)\nA new immutable shared child revision will contain the complete local board. Task goals, history, receipts and external CLI configuration are project data; review the target and board contents before publishing.', prompt: 'Publish this local board as a child of the reviewed shared revision?' };
    if (!await confirm(proposal)) throw Error('Shared board publish was not approved.');
    const release = await acquireLocalBoardLock(root);
    try {
      const currentLocal = MultiplexerModel.normalizeTasks(await MultiplexerCli.readBoard(root));
      if (taskBoardRevision(currentLocal) !== localRevision || JSON.stringify(currentLocal) !== JSON.stringify(local)) throw Error('The local board changed after review. No shared revision was written; inspect and retry.');
      const currentBoardState = await sharedBoardState(store), currentBranches = visibleBoardHeads(currentBoardState);
      if (currentBranches.length !== 1 || currentBranches[0].revision !== branches[0].revision) throw Error('The shared board changed after confirmation. No revision was written; inspect and retry.');
      await store.ensureSchema(); await store.ensureWorkspaceManifest();
      const revision = crypto.randomUUID();
      await commitSharedBoard(store, { expectedRevision: branches[0].revision, revision, actorId, tasks: local });
      const verifiedState = await sharedBoardState(store), verified = visibleBoardHeads(verifiedState);
      if (verified.length !== 1 || verified[0].revision !== revision || canonicalJson(MultiplexerModel.normalizeTasks(verified[0].payload.tasks)) !== canonicalJson(local)) throw Error('Board publish verification found a concurrent writer or mismatched data. All shared revisions were retained; inspect and resolve the board before retrying.');
      return { published: true, taskCount: local.length, parentRevision: branches[0].revision, revision, localRevision };
    } finally { await release(); }
  }
  if (action === 'resolve') {
    if (rest.length || !values.choice || !values.expectedRevision) throw Error('Usage: rabbithole shared board resolve --choice REVISION --expected-revision CONFLICT_HASH.');
    const boardState = await sharedBoardState(store), branches = visibleBoardHeads(boardState);
    if (branches.length < 2 || boardFingerprint(branches) !== values.expectedRevision) throw Error('The shared board conflict changed after review. Run shared board conflicts and retry with its current fingerprint.');
    const selected = branches.find(item => item.revision === values.choice);
    if (!selected) throw Error('Choose a current shared board revision shown by shared board conflicts.');
    const proposal = { title: 'Resolve shared Multiplexer board conflict', detail: targetSummary(config) + '\nWorkspace: ' + root + '\nChoose revision: ' + selected.revision + '\nTasks in selected board: ' + selected.payload.tasks.length + '\nAll prior board revisions remain archived.', prompt: 'Make this saved board revision current?' };
    if (!await confirm(proposal)) throw Error('Shared board conflict resolution was not approved.');
    const latestBoardState = await sharedBoardState(store), latestBranches = visibleBoardHeads(latestBoardState);
    if (boardFingerprint(latestBranches) !== values.expectedRevision) throw Error('The shared board conflict changed after confirmation. No revision was written; inspect and retry.');
    const latestSelected = latestBranches.find(item => item.revision === selected.revision);
    if (!latestSelected) throw Error('The selected shared board revision is no longer current. Inspect and retry.');
    const nextRevision = crypto.randomUUID();
    const expectedBoardRevision = latestBoardState.head ? latestBoardState.board?.revision || null : latestSelected.revision;
    await commitSharedBoard(store, { expectedRevision: expectedBoardRevision, revision: nextRevision, actorId, tasks: MultiplexerModel.normalizeTasks(latestSelected.payload.tasks), resolves: latestBranches.map(item => item.revision) });
    const afterState = await sharedBoardState(store), after = visibleBoardHeads(afterState);
    if (after.length !== 1 || after[0].revision !== nextRevision) throw Error('The shared board changed while resolving its conflict. All revisions were retained; inspect and retry.');
    return { resolved: branches.length, revision: nextRevision, selectedRevision: selected.revision, taskCount: after[0].payload.tasks.length };
  }
  throw Error('Unknown shared board command: ' + (action || '(missing)') + '. Use shared board status|migrate|import|publish|conflicts|resolve.');
}

async function configCommand(args, { storageRoot, values, readJson, confirm }) {
  const [action] = args;
  if (action !== 'configure' || args.length !== 1) throw Error('Usage: rabbithole shared configure --input CONFIG.json.');
  if (!values.input) throw Error('shared configure requires --input CONFIG.json.');
  const inputStat = await fs.lstat(values.input);
  if (!inputStat.isFile() || inputStat.isSymbolicLink()) throw Error('Shared database config input must be a regular file.');
  if (inputStat.size > 64 * 1024) throw Error('Shared database config input exceeds 64 KiB.');
  const config = normalizeConfigInput(await readJson(values.input, 64 * 1024, 'Shared database config input'));
  const file = path.join(storageRoot, 'config.json');
  const previous = await readPrivateJson(file, 'Shared database config');
  const prompt = {
    title: 'Save private shared database configuration',
    detail: targetSummary(config) + '\nAPI key variable: ' + config.apiKeyEnv + '\nCredentials are read from the environment and are never saved in this config. Logical IDs partition records; provider-side permissions define access.',
    prompt: 'Save this local connection config?',
  };
  if (!await confirm(prompt)) throw Error('Shared database configuration was not saved.');
  await writePrivateJson(file, config);
  return { configured: true, replaced: !!previous, config: { ...config, apiKeyEnv: config.apiKeyEnv }, storage: storageRoot };
}

async function run(args, { workspace, storageRoot = defaultStorageRoot(), values = {}, readJson, confirm, workerBinary }) {
  const root = await fs.realpath(workspace);
  const storage = path.resolve(storageRoot);
  await privateDirectory(storage);
  const [action, ...rest] = args;
  if (action === 'configure') return configCommand(args, { storageRoot: storage, values, readJson, confirm });
  if (action === 'status') {
    if (rest.length) throw Error('Usage: rabbithole shared status.');
    const saved = await readPrivateJson(path.join(storage, 'config.json'), 'Shared database config');
    if (!saved) return { configured: false, storage };
    const config = normalizeConfigInput(saved);
    return { configured: true, storage, workspace: root, target: { ...config }, credentialAvailable: !!process.env[config.apiKeyEnv], stateFile: path.join(storage, 'state', scopeId(root, config) + '.json') };
  }

  const connection = await loadConfiguration(storage);
  const { config, store, apiKey } = connection;
  if (action === 'factory') {
    const [factoryAction, runId] = rest;
    if (factoryAction === 'list') {
      if (rest.length !== 1) throw Error('Usage: rabbithole shared factory list.');
      if (!await confirm({ title: 'Inspect shared software-factory runs', detail: targetSummary(config) + '\nThis reads the coordination head and the completed-run registry chain. It does not change remote records or execute a run.', prompt: 'Contact the shared database and list authoritative factory runs?' })) throw Error('Shared factory-run inspection was not approved.');
      return store.listFactoryRuns();
    }
    if (factoryAction === 'inspect') {
      if (rest.length !== 2 || !runId) throw Error('Usage: rabbithole shared factory inspect RUN_ID.');
      if (!await confirm({ title: 'Inspect a shared software-factory run', detail: targetSummary(config) + '\nRun ID: ' + runId + '\nThis reads the authoritative active-run pointer or completed-run registry entry and verifies its immutable transition chain. It does not download artifact bytes, execute tasks, or change remote records.', prompt: 'Contact the shared database and inspect this run?' })) throw Error('Shared factory-run inspection was not approved.');
      return store.inspectFactoryRun(runId);
    }
    throw Error('Use shared factory list|inspect RUN_ID.');
  }
  if (action === 'board') {
    const [boardAction, ...boardArgs] = rest;
    return sharedBoard(boardAction, boardArgs, { root, storage, config, store, values, confirm });
  }
  if (action === 'sessions') {
    const [sessionAction, ...sessionArgs] = rest;
    return sharedSessions(sessionAction, sessionArgs, { root, storage, config, store, values, confirm, workerBinary });
  }
  if (action === 'recover-lock') {
    if (rest.length || !values.expectedRevision) throw Error('Usage: rabbithole shared recover-lock --expected-revision LOCK_HASH.');
    const lockFile = path.join(storage, 'state', scopeId(root, config) + '.json.lock');
    await privateDirectory(path.dirname(lockFile));
    const readLock = async () => {
      const stat = await fs.lstat(lockFile);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 16 * 1024) throw Error('Shared CLI state lock is not a bounded regular file.');
      const bytes = await fs.readFile(lockFile);
      let record;
      try { record = JSON.parse(bytes.toString('utf8')); } catch { throw Error('Shared CLI state lock is malformed; inspect it manually and preserve a copy before recovery.'); }
      if (record?.format !== 'rabbithole-shared-cli-lock/v1' || record.workspace !== root || record.scope !== scopeId(root, config) || !Number.isSafeInteger(record.pid) || typeof record.identity !== 'string') throw Error('Shared CLI lock does not match this workspace and database.');
      return { bytes, record, fingerprint: crypto.createHash('sha256').update(bytes).digest('hex') };
    };
    const first = await readLock();
    if (first.fingerprint !== values.expectedRevision) throw Error('The shared CLI lock changed after review. Read its current fingerprint and retry.');
    if (await processMatches(first.record.pid, first.record.identity) !== false) throw Error('The shared CLI lock owner may still be running or its identity cannot be verified; refusing to remove it.');
    const proposal = { title: 'Recover a stale shared CLI state lock', detail: 'Workspace: ' + root + '\nPID: ' + first.record.pid + '\nLock fingerprint: ' + first.fingerprint + '\nOwner process identity no longer matches. The lock will be removed; synchronization state and remote data stay unchanged.', prompt: 'Remove this stale lock?' };
    if (!await confirm(proposal)) throw Error('Stale shared CLI lock was not removed.');
    const second = await readLock();
    if (second.fingerprint !== first.fingerprint || await processMatches(second.record.pid, second.record.identity) !== false) throw Error('The shared CLI lock changed or its owner may be active; refusing recovery.');
    await fs.rm(lockFile);
    return { recovered: true, lockFingerprint: first.fingerprint, workspace: root };
  }
  if (action === 'connect' || action === 'verify') {
    if (rest.length) throw Error('Usage: rabbithole shared connect.');
    const setup = action === 'connect';
    const proposal = {
      title: setup ? 'Connect shared database and verify schema' : 'Verify shared database connection',
      detail: targetSummary(config) + (setup ? '\nThis may create the provider collection/index and an immutable workspace manifest.' : '\nThis sends read-only health and schema requests.'),
      prompt: setup ? 'Connect and apply the required schema checks?' : 'Contact and verify this database?',
    };
    if (!await confirm(proposal)) throw Error('Shared database operation was not approved.');
    if (setup) { await store.ensureSchema(); await store.ensureWorkspaceManifest(); }
    const schema = await store.verifySchema();
    return { connected: true, verified: true, schemaSetupRequested: setup, schema, target: { ...config, hasApiKey: !!apiKey } };
  }

  if (action === 'sync' || action === 'migrate-files') {
    if (rest.length) throw Error(action === 'sync' ? 'Usage: rabbithole shared sync.' : 'Usage: rabbithole shared migrate-files.');
    const sync = await withSync({ workspace: root, storageRoot: storage, config, store, actorId: 'cli-' + crypto.createHash('sha256').update(storage + '\0' + config.tenantId).digest('hex').slice(0, 32) }, async current => {
      const preview = await current.previewLocal();
      const migrating = action === 'migrate-files';
      const proposal = {
        title: migrating ? 'Migrate workspace files to shared database' : 'Synchronize workspace files with shared database',
        detail: targetSummary(config) + '\nWorkspace: ' + root + '\nLocal files: ' + preview.paths.length + ' · ' + preview.bytes + ' bytes\nThe CLI will verify or create the provider schema/manifest before syncing. Files outside Git and RabbitHole runtime exclusions are included, including .env files. Local files are retained. The provider does not offer multi-install writer fencing; concurrent revisions remain conflicts.',
        prompt: migrating ? 'Copy these local workspace files as shared revisions?' : 'Upload local changes and pull shared files into this workspace?',
      };
      if (!await confirm(proposal)) throw Error('Shared file operation was not approved.');
      await store.ensureSchema(); await store.ensureWorkspaceManifest();
      const initialPull = await current.pull();
      const pushed = migrating ? await current.migrateLocal() : await current.syncChangedLocal({ boundedBatches: true });
      const finalPull = await current.pull();
      const remoteConflicts = await current.conflicts();
      return {
        operation: action,
        localFilesInspected: migrating ? pushed.inspected : preview.paths.length,
        localBytesInspected: migrating ? pushed.bytes : preview.bytes,
        pushedFiles: migrating ? pushed.count : pushed.files.length,
        updatedFiles: initialPull.updated.length + finalPull.updated.length,
        localConflicts: [...new Set([...initialPull.conflicts, ...finalPull.conflicts])],
        sharedConflicts: remoteConflicts.map(item => ({ path: item.path, branches: item.branches.map(branch => ({ revision: branch.revision, actorId: branch.actorId, createdAt: branch.createdAt })) })),
        target: { ...config },
      };
    });
    return sync;
  }

  if (action === 'conflicts') {
    if (rest.length) throw Error('Usage: rabbithole shared conflicts.');
    const proposal = { title: 'Inspect shared workspace conflicts', detail: targetSummary(config) + '\nWorkspace: ' + root + '\nThis reads shared file revisions and the local checkout; it does not change files or database records.', prompt: 'Contact the shared database and inspect conflicts?' };
    if (!await confirm(proposal)) throw Error('Shared conflict inspection was not approved.');
    return withSync({ workspace: root, storageRoot: storage, config, store, actorId: 'cli-inspect' }, async current => {
      const files = await current.visibleFileRecords(), groups = new Map();
      for (const file of files) { if (!groups.has(file.recordId)) groups.set(file.recordId, []); groups.get(file.recordId).push(file); }
      const remote = [];
      for (const versions of groups.values()) {
        const branches = currentHeads(versions);
        if (branches.length > 1) remote.push({ path: current.localRelative(branches[0].payload.path), fingerprint: conflictFingerprint({ path: current.localRelative(branches[0].payload.path), branches }), branches: branches.map(branch => ({ revision: branch.revision, actorId: branch.actorId, createdAt: branch.createdAt, deleted: branch.payload.deleted, contentHash: branch.payload.contentHash })) });
      }
      return { workspace: root, remoteConflicts: remote };
    });
  }

  if (action === 'resolve') {
    if (rest.length !== 1) throw Error('Usage: rabbithole shared resolve PATH --choice local|REVISION --expected-revision CONFLICT_HASH.');
    const relative = rest[0], choice = values.choice;
    if (!choice || !values.expectedRevision) throw Error('shared resolve requires --choice local|REVISION and --expected-revision CONFLICT_HASH.');
    const proposal = { title: 'Resolve shared workspace file conflict', detail: targetSummary(config) + '\nWorkspace: ' + root + '\nPath: ' + relative + '\nChoice: ' + choice + '\nThe selected bytes become the single visible resolved revision; earlier revisions remain archived.', prompt: 'Resolve this file conflict?' };
    if (!await confirm(proposal)) throw Error('Shared conflict resolution was not approved.');
    return withSync({ workspace: root, storageRoot: storage, config, store, actorId: 'cli-resolve' }, async current => {
      const conflicts = await current.conflicts(), conflict = conflicts.find(item => item.path === relative);
      if (!conflict) throw Error('This path has no current shared revision conflict. Refresh the conflict list.');
      if (conflictFingerprint(conflict) !== values.expectedRevision) throw Error('The shared conflict changed after review. Inspect it again and retry with its current fingerprint.');
      const branchRevisions = conflict.branches.map(branch => branch.revision).sort();
      if (choice !== 'local' && !branchRevisions.includes(choice)) throw Error('Choose `local` or a current revision shown by `shared conflicts`.');
      const result = await current.resolveConflict(relative, choice, branchRevisions);
      return { ...result, path: relative, selected: choice, resolvedRevisions: branchRevisions };
    });
  }

  throw Error('Unknown shared command: ' + (action || '(missing)') + '. Use shared configure|status|connect|verify|sync|migrate-files|conflicts|resolve|factory list|factory inspect|recover-lock.');
}

module.exports = { run, normalizeConfigInput, defaultStorageRoot, scopeId, loadConfiguration, openTaskWorkspaceMirror, openTaskWorkspaceMirrors };
