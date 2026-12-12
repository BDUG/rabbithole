'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Evaluations = require('../src/multiplexer-evaluations.cjs');
const RemoteStore = require('../src/remote-workspace-store.cjs');

const command = { name: 'Tests pass', command: 'npm', args: ['test'], cwd: '.', timeout: 120000 };
const suite = (id = 'eval_suite') => Evaluations.normalizeSuite({
  id, name: 'Core behavior', description: 'Basic task checks', agentId: '', providerId: 'default', modelId: '',
  cases: [{ id: 'case_one', title: 'Complete the task', prompt: 'Implement the requested behavior.', verificationCommands: [command] }],
});
const taskFor = (overrides = {}) => ({
  id: 'mux_eval_task', status: 'completed', runAttemptId: 'attempt_one',
  attemptHistory: [{ id: 'attempt_one', usage: { calls: 2, elapsedMs: 1250, fields: { totalTokens: { tokens: 80 } } } }],
  verificationRunAttemptId: 'attempt_one', verificationChecks: [{ name: 'Tests pass', status: 'passed' }],
  usage: { calls: 2, elapsedMs: 1250, fields: { totalTokens: { tokens: 80 } } },
  ...overrides,
});

test('evaluation suites enforce bounded cases and export definition-only JSON with fresh imported IDs', () => {
  const definition = suite();
  assert.throws(() => Evaluations.normalizeSuite({ ...definition, cases: [{ id: 'empty', title: 'No grader', prompt: 'Do something', verificationCommands: [] }] }), /deterministic verification commands/);
  assert.throws(() => Evaluations.normalizeSuite({ ...definition, cases: [{ ...definition.cases[0], prompt: '  ' }] }), /Evaluation prompt is required/);
  const exported = Evaluations.exportSuite(definition);
  assert.equal(exported.format, Evaluations.SUITE_FORMAT);
  assert.equal(Object.hasOwn(exported, 'id'), false);
  assert.equal(Object.hasOwn(exported, 'runs'), false);
  const imported = Evaluations.normalizeSuiteExport(exported);
  assert.notEqual(imported.id, definition.id);
  assert.notEqual(imported.cases[0].id, definition.cases[0].id);
  assert.equal(imported.cases[0].verificationCommands[0].command, 'npm');
});

test('case grading requires task completion and current passing receipts for the exact attempt', () => {
  const ref = { definition: suite().cases[0], taskId: 'mux_eval_task', attemptId: 'attempt_one', result: null };
  const passed = Evaluations.gradeCase(taskFor(), ref);
  assert.equal(passed.status, 'passed');
  assert.deepEqual(passed.checks, [{ name: 'Tests pass', status: 'passed' }]);
  assert.equal(passed.usage.totalTokens, 80);
  assert.equal(Evaluations.gradeCase(taskFor({ verificationRunAttemptId: 'attempt_two' }), ref).status, 'failed');
  assert.equal(Evaluations.gradeCase(taskFor({ verificationChecks: [{ name: 'Tests pass', status: 'stale' }] }), ref).status, 'failed');
  assert.equal(Evaluations.gradeCase(taskFor({ status: 'paused' }), ref).status, 'incomplete');
  assert.equal(Evaluations.gradeCase(null, ref).status, 'missing');
});

test('run synchronization keeps active queues running and marks abandoned runs interrupted', () => {
  const run = Evaluations.createRun(suite(), ['mux_eval_task'], 'a'.repeat(40), 1000);
  const store = Evaluations.addRun(Evaluations.normalizeStore(), { ...run, status: 'running' });
  const queuedTask = taskFor({ status: 'queued', verificationChecks: [], verificationRunAttemptId: '' });
  const active = Evaluations.synchronizeRuns(store, [queuedTask], { activeRunId: run.id }).store.runs[0];
  assert.equal(active.status, 'running');
  const abandoned = Evaluations.synchronizeRuns(store, [queuedTask]).store.runs[0];
  assert.equal(abandoned.status, 'interrupted');
  const completed = Evaluations.synchronizeRuns(store, [taskFor()]).store.runs[0];
  assert.equal(completed.status, 'completed');
  assert.equal(completed.cases[0].result.status, 'passed');
  const projected = Evaluations.projectStore({ ...store, runs: [completed] }, [taskFor()]).runs[0];
  assert.equal(projected.passed, 1);
  assert.equal(projected.completionPercent, 100);
});

test('local evaluation storage is bounded, owner-only, atomic and revision guarded', async t => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'multiplexer-evaluations-'));
  const root = path.join(parent, 'workspace'); await fs.mkdir(root);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const initial = await Evaluations.readLocal(root);
  const first = Evaluations.replaceSuite(initial.store, suite());
  const saved = await Evaluations.writeLocal(root, first, initial.revision);
  assert.equal(saved.store.suites[0].id, 'eval_suite');
  const stat = await fs.stat(Evaluations.storagePath(root));
  assert.equal(stat.mode & 0o777, 0o600);
  const reread = await Evaluations.readLocal(root);
  assert.equal(reread.store.suites[0].name, 'Core behavior');
  await assert.rejects(Evaluations.writeLocal(root, first, initial.revision), /changed in another editor/);
  const left = Evaluations.replaceSuite(reread.store, suite('eval_left'));
  const right = Evaluations.replaceSuite(reread.store, suite('eval_right'));
  const concurrent = await Promise.allSettled([
    Evaluations.writeLocal(root, left, reread.revision),
    Evaluations.writeLocal(root, right, reread.revision),
  ]);
  assert.equal(concurrent.filter(item => item.status === 'fulfilled').length, 1);
  assert.equal(concurrent.filter(item => item.status === 'rejected' && /changed in another editor/.test(item.reason.message)).length, 1);
  assert.deepEqual((await fs.readdir(path.dirname(Evaluations.storagePath(root)))).filter(name => name.endsWith('.tmp')), []);
});

test('local evaluation storage refuses symlinked data files', async t => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'multiplexer-evaluations-link-'));
  const root = path.join(parent, 'workspace'); await fs.mkdir(root);
  const outside = path.join(parent, 'outside.json'); await fs.writeFile(outside, '{}');
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const file = Evaluations.storagePath(root), directory = path.dirname(file);
  await fs.mkdir(directory, { recursive: true }); await fs.symlink(outside, file);
  await assert.rejects(Evaluations.readLocal(root), /regular file/);
  await assert.rejects(Evaluations.writeLocal(root, Evaluations.normalizeStore(), 'stale-revision'), /bounded regular file/);
  assert.equal(await fs.readFile(outside, 'utf8'), '{}');
});

test('shared evaluation persistence detects concurrent revisions without discarding either branch', async () => {
  const records = [];
  const store = {
    async list(type, options) { return records.filter(item => item.recordType === type && item.recordId === options.recordId); },
    async append(record) { records.push(record); },
  };
  const first = await Evaluations.readRemote(store);
  const updated = Evaluations.replaceSuite(first.store, suite());
  const saved = await Evaluations.writeRemote(store, { store: updated, expectedRevision: first.revision, actorId: 'test-actor' });
  assert.equal(saved.store.suites[0].id, 'eval_suite');
  const stale = await assert.rejects(Evaluations.writeRemote(store, { store: first.store, expectedRevision: first.revision, actorId: 'other-actor' }), /changed in another install/);
  assert.equal(stale, undefined);
  const latest = await Evaluations.readRemote(store);
  assert.equal(latest.store.suites[0].id, 'eval_suite');
});

test('shared evaluation records use v3 validation while existing v1 and v2 manifests remain accepted', () => {
  const payload = Evaluations.normalizeStore();
  const contentHash = require('node:crypto').createHash('sha256').update(JSON.stringify(payload)).digest('hex');
  const timestamp = new Date().toISOString();
  const stored = { schemaVersion: 3, tenantId: 'tenant-test', workspaceId: 'workspace-test', recordType: 'multiplexer_evaluations', recordId: 'evaluations', revision: 'revision-a', parentRevision: null, createdAt: timestamp, updatedAt: timestamp, actorId: 'actor-a', contentHash, payload };
  const config = { provider: 'qdrant', tenantId: 'tenant-test', workspaceId: 'workspace-test' };
  assert.doesNotThrow(() => RemoteStore.validateStored(stored, config, 'multiplexer_evaluations'));
  assert.throws(() => RemoteStore.validateStored({ ...stored, schemaVersion: 2 }, config, 'multiplexer_evaluations'), /outside the workspace schema/i);
  assert.throws(() => RemoteStore.validateStored({ ...stored, recordId: 'other' }, config, 'multiplexer_evaluations'), /record ID/i);
  const types = RemoteStore.SCHEMA_MANIFEST.recordTypes;
  const legacy = types.filter(type => !type.startsWith('factory_run_') && type !== 'workspace_coordination_head' && type !== 'multiplexer_evaluations').sort();
  const v1 = { format: 'rabbithole-workspace/v1', tenantId: 'tenant-test', workspaceId: 'workspace-test', provider: 'qdrant', collection: 'rabbithole_workspace', schemaVersion: 1, recordTypes: legacy };
  const v2Types = types.filter(type => type !== 'multiplexer_evaluations').sort();
  const v2 = { format: 'rabbithole-workspace/v2', tenantId: 'tenant-test', workspaceId: 'workspace-test', provider: 'qdrant', collection: 'rabbithole_workspace', schemaVersion: 2, recordTypes: v2Types };
  assert.doesNotThrow(() => RemoteStore.validatePayload('workspace_manifest', v1));
  assert.doesNotThrow(() => RemoteStore.validatePayload('workspace_manifest', v2));
});
