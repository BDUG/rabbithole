'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const SharedCli = require('../src/cli-shared.cjs');
const RemoteStore = require('../src/remote-workspace-store.cjs');
const Model = require('../src/multiplexer-model.cjs');
const MultiplexerCli = require('../src/cli-multiplexer.cjs');

const KEY_ENV = 'RABBITHOLE_TEST_SHARED_KEY';
const config = {
  provider: 'qdrant', endpoint: 'https://db.example.invalid', collection: 'rabbithole_workspace',
  tenantId: 'tenant-test', workspaceId: 'workspace-test', apiKeyEnv: KEY_ENV,
};

function installStoreStub(t) {
  const database = [];
  const prototype = RemoteStore.RemoteWorkspaceStore.prototype;
  const originals = Object.fromEntries(['ensureSchema', 'ensureWorkspaceManifest', 'verifySchema', 'list', 'get', 'append', 'supportsCoordinationHeadCas']
    .map(name => [name, prototype[name]]));
  prototype.ensureSchema = async function() {};
  prototype.ensureWorkspaceManifest = async function() {};
  prototype.verifySchema = async function() { return { schemaVersion: RemoteStore.SCHEMA_VERSION }; };
  prototype.supportsCoordinationHeadCas = function() { return false; };
  prototype.list = async function(recordType, filters = {}) {
    return database.filter(item => item.recordType === recordType && (!filters.recordId || item.recordId === filters.recordId));
  };
  prototype.get = async function(recordType, recordId, revision) {
    return database.filter(item => item.recordType === recordType && item.recordId === recordId && item.revision === revision);
  };
  const append = function(raw) {
    const payload = structuredClone(raw.payload);
    RemoteStore.validatePayload(raw.recordType, payload);
    const createdAt = new Date().toISOString();
    const doc = {
      schemaVersion: RemoteStore.SCHEMA_VERSION,
      tenantId: this.config.tenantId,
      workspaceId: this.config.workspaceId,
      recordType: raw.recordType,
      recordId: raw.recordId,
      revision: raw.revision,
      parentRevision: raw.parentRevision || null,
      createdAt,
      updatedAt: createdAt,
      actorId: raw.actorId,
      contentHash: crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex'),
      payload,
    };
    RemoteStore.validateStored(doc, this.config, raw.recordType);
    database.push(doc);
    return doc;
  };
  prototype.append = append;
  t.after(() => { for (const [name, method] of Object.entries(originals)) prototype[name] = method; });

  const seed = raw => {
    const fakeInstance = { config: RemoteStore.normalizedConfig(config) };
    return append.call(fakeInstance, raw);
  };
  return { database, seed };
}

async function fixture(t, { configured = true } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-shared-cli-'));
  const workspace = path.join(root, 'workspace'), storageRoot = path.join(root, 'storage');
  await fs.mkdir(workspace);
  await fs.mkdir(storageRoot, { mode: 0o700 });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const priorKey = process.env[KEY_ENV];
  process.env[KEY_ENV] = 'test-secret-never-saved';
  t.after(() => { if (priorKey === undefined) delete process.env[KEY_ENV]; else process.env[KEY_ENV] = priorKey; });
  if (configured) await fs.writeFile(path.join(storageRoot, 'config.json'), JSON.stringify(config));
  return { workspace, storageRoot };
}

function options(f, extra = {}) {
  return { workspace: f.workspace, storageRoot: f.storageRoot, confirm: async () => true, ...extra };
}

function boardFingerprint(revisions) {
  return crypto.createHash('sha256').update(JSON.stringify([...revisions].sort())).digest('hex');
}

test('shared CLI configuration is approved, private, credential-free and reachable through the real entrypoint', async t => {
  const f = await fixture(t, { configured: false });
  const input = path.join(f.workspace, 'shared-config.json');
  await fs.writeFile(input, JSON.stringify(config));
  let confirmations = 0;
  await assert.rejects(SharedCli.run(['configure'], {
    ...options(f),
    values: { input },
    readJson: async file => JSON.parse(await fs.readFile(file, 'utf8')),
    confirm: async () => { confirmations++; return false; },
  }), /not saved/i);
  await assert.rejects(fs.access(path.join(f.storageRoot, 'config.json')));

  const saved = await SharedCli.run(['configure'], {
    ...options(f),
    values: { input },
    readJson: async file => JSON.parse(await fs.readFile(file, 'utf8')),
    confirm: async proposal => { confirmations++; assert.match(proposal.title, /private shared database configuration/i); return true; },
  });
  const storedBytes = await fs.readFile(path.join(f.storageRoot, 'config.json'));
  assert.equal((await fs.stat(path.join(f.storageRoot, 'config.json'))).mode & 0o777, 0o600);
  assert.equal((await fs.stat(f.storageRoot)).mode & 0o777, 0o700);
  assert.equal(saved.config.apiKeyEnv, KEY_ENV);
  assert.equal(Object.hasOwn(JSON.parse(storedBytes), 'apiKey'), false);
  assert.equal(storedBytes.includes(Buffer.from('test-secret-never-saved')), false);
  assert.equal(confirmations, 2);

  const cli = path.resolve(__dirname, '../src/cli.cjs');
  const output = execFileSync(process.execPath, [
    cli, '--workspace', f.workspace, '--shared-storage', f.storageRoot, 'shared', 'status',
  ], { encoding: 'utf8', env: { ...process.env, [KEY_ENV]: 'test-secret-never-saved' } });
  const status = JSON.parse(output);
  assert.equal(status.configured, true);
  assert.equal(status.credentialAvailable, true);
});

test('shared board migration preserves the local board and verifies the approved remote revision', async t => {
  const f = await fixture(t), remote = installStoreStub(t);
  const task = Model.queueTask(Model.createTask({ title: 'Keep local task', goal: 'Copy it safely.' }, 'shared_cli_task'));
  const board = MultiplexerCli.boardPath(f.workspace);
  await fs.mkdir(path.dirname(board), { recursive: true });
  await fs.writeFile(board, JSON.stringify([task]));
  const result = await SharedCli.run(['board', 'migrate'], options(f, {
    confirm: async proposal => { assert.match(proposal.title, /migrate local multiplexer board/i); return true; },
  }));
  assert.equal(result.migrated, true);
  assert.equal(result.taskCount, 1);
  assert.equal(remote.database.length, 1);
  assert.equal(remote.database[0].recordType, 'multiplexer_board');
  assert.equal(remote.database[0].payload.tasks[0].title, 'Keep local task');
  assert.deepEqual(await MultiplexerCli.readBoard(f.workspace), [task]);
  await assert.rejects(fs.access(board + '.cli-lock'));

  const status = await SharedCli.run(['board', 'status'], options(f));
  assert.equal(status.localMatchesShared, true);
  assert.equal(status.shared[0].taskCount, 1);
});

test('shared board resolution is revision-bound and retains every prior revision', async t => {
  const f = await fixture(t), remote = installStoreStub(t);
  const first = Model.queueTask(Model.createTask({ title: 'First branch', goal: 'Keep first.' }, 'shared_board_first'));
  const second = Model.queueTask(Model.createTask({ title: 'Second branch', goal: 'Keep second.' }, 'shared_board_second'));
  remote.seed({ recordType: 'multiplexer_board', recordId: 'board', revision: 'board-rev-a', parentRevision: null, actorId: 'writer-a', payload: { tasks: [first] } });
  remote.seed({ recordType: 'multiplexer_board', recordId: 'board', revision: 'board-rev-b', parentRevision: null, actorId: 'writer-b', payload: { tasks: [second] } });
  const expectedRevision = boardFingerprint(['board-rev-a', 'board-rev-b']);
  let confirmations = 0;
  await assert.rejects(SharedCli.run(['board', 'resolve'], options(f, {
    values: { choice: 'board-rev-a', expectedRevision: 'stale' },
    confirm: async () => { confirmations++; return true; },
  })), /changed after review/i);
  assert.equal(confirmations, 0);
  assert.equal(remote.database.length, 2);

  const result = await SharedCli.run(['board', 'resolve'], options(f, {
    values: { choice: 'board-rev-a', expectedRevision },
    confirm: async proposal => { confirmations++; assert.match(proposal.title, /resolve shared multiplexer board conflict/i); return true; },
  }));
  assert.equal(result.resolved, 2);
  assert.equal(result.selectedRevision, 'board-rev-a');
  assert.equal(remote.database.length, 3);
  assert.deepEqual(remote.database[2].payload.resolves, ['board-rev-a', 'board-rev-b']);
  assert.equal(remote.database[2].payload.tasks[0].title, 'First branch');
  assert.equal(confirmations, 1);
});

test('shared session migration pages and verifies native sessions without deleting local history', async t => {
  const f = await fixture(t), remote = installStoreStub(t);
  const { Worker } = require('../src/worker.cjs');
  const workerBinary = path.resolve(__dirname, '../bin/codingagent-worker' + (process.platform === 'win32' ? '.exe' : ''));
  const localWorker = new Worker(workerBinary, f.workspace, []);
  let session;
  try {
    session = await localWorker.call('agent_start', { goal: 'Preserve this saved local session.' });
  } finally { await localWorker.close(); }

  const result = await SharedCli.run(['sessions', 'migrate'], options(f, {
    workerBinary,
    confirm: async proposal => { assert.match(proposal.title, /migrate saved rabbithole sessions/i); return true; },
  }));
  assert.equal(result.total, 1);
  assert.equal(result.migrated.length, 1);
  assert.equal(result.migrated[0].id, session.id);
  const manifest = remote.database.find(item => item.recordType === 'agent_session');
  assert.ok(manifest);
  assert.equal(manifest.payload.metadata.id, session.id);
  assert.equal(manifest.payload.eventCount, manifest.payload.pages.reduce((sum, page) => sum + page.count, 0));

  const checkWorker = new Worker(workerBinary, f.workspace, []);
  try {
    const local = await checkWorker.dispatch({ op: 'sessions' });
    assert.ok(local.sessions.some(item => item.id === session.id), 'the source session remains locally available');
  } finally { await checkWorker.close(); }
});

test('shared session conflict resolution checks the current fingerprint and preserves old transcripts', async t => {
  const f = await fixture(t), remote = installStoreStub(t);
  const sessionId = 'shared-session-test';
  for (const [revision, actorId, goal] of [
    ['session-rev-a', 'writer-a', 'First transcript'],
    ['session-rev-b', 'writer-b', 'Second transcript'],
  ]) {
    remote.seed({
      recordType: 'agent_session', recordId: sessionId, revision, parentRevision: null, actorId,
      payload: { format: 'codingagentlib-rust/session-v1', metadata: { id: sessionId, goal, status: 'paused' }, pages: [], eventCount: 0 },
    });
  }
  const expectedRevision = boardFingerprint(['session-rev-a', 'session-rev-b']);
  const conflicts = await SharedCli.run(['sessions', 'conflicts'], options(f));
  assert.equal(conflicts.sessions.length, 1);
  assert.equal(conflicts.sessions[0].conflictFingerprint, expectedRevision);
  await assert.rejects(SharedCli.run(['sessions', 'resolve', sessionId], options(f, {
    values: { choice: 'session-rev-a', expectedRevision: 'stale' },
  })), /changed after review/i);
  assert.equal(remote.database.length, 2);

  const result = await SharedCli.run(['sessions', 'resolve', sessionId], options(f, {
    values: { choice: 'session-rev-a', expectedRevision },
    confirm: async proposal => { assert.match(proposal.title, /resolve shared rabbithole session conflict/i); return true; },
  }));
  assert.equal(result.resolved, 2);
  assert.equal(result.selectedRevision, 'session-rev-a');
  assert.equal(remote.database.length, 3);
  assert.deepEqual(remote.database[2].payload.resolves, ['session-rev-a', 'session-rev-b']);
  assert.equal(remote.database[2].payload.metadata.goal, 'First transcript');
});
