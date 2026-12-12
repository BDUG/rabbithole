'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const MultiplexerCli = require('../src/cli-multiplexer.cjs');

async function workspace(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'multiplexer-run-lease-'));
  await fs.mkdir(path.dirname(MultiplexerCli.boardPath(root)), { recursive: true });
  await fs.writeFile(MultiplexerCli.boardPath(root), '[]\n', { mode: 0o600 });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('concurrent factory lease recovery attempts preserve a stale lease for manual inspection', async t => {
  const root = await workspace(t), runId = 'factory-stale-run';
  const lock = MultiplexerCli.boardPath(root) + '.factory-' + runId + '.run-lock';
  const staleLease = { pid: 2147483647, runId, startedAt: 1, leaseId: 'stale-lease' };
  await fs.writeFile(lock, JSON.stringify(staleLease) + '\n', { mode: 0o600 });

  const results = await Promise.allSettled([
    MultiplexerCli.acquireFactoryRunLease(root, runId),
    MultiplexerCli.acquireFactoryRunLease(root, runId),
  ]);

  assert.ok(results.every(result => result.status === 'rejected'));
  assert.ok(results.every(result => /remove this stale lease manually/.test(result.reason.message)));
  assert.deepEqual(JSON.parse(await fs.readFile(lock, 'utf8')), staleLease);
});

test('task lease recovery does not unlink or replace a stale lease automatically', async t => {
  const root = await workspace(t), taskId = 'task-stale-run';
  const lock = MultiplexerCli.boardPath(root) + '.' + taskId + '.run-lock';
  const staleLease = { pid: 2147483647, taskId, startedAt: 1, leaseId: 'stale-task-lease' };
  await fs.writeFile(lock, JSON.stringify(staleLease) + '\n', { mode: 0o600 });

  const results = await Promise.allSettled([
    MultiplexerCli.acquireTaskRunLease(root, taskId),
    MultiplexerCli.acquireTaskRunLease(root, taskId),
  ]);

  assert.ok(results.every(result => result.status === 'rejected'));
  assert.ok(results.every(result => /remove this stale lease manually/.test(result.reason.message)));
  assert.deepEqual(JSON.parse(await fs.readFile(lock, 'utf8')), staleLease);
});

test('concurrent setup lease recovery attempts preserve a stale setup lease for manual inspection', async t => {
  const root = await workspace(t), taskId = 'task-stale-setup';
  const lock = MultiplexerCli.boardPath(root) + '.' + taskId + '.setup-lock';
  const staleLease = { pid: 2147483647, taskId, startedAt: 1 };
  await fs.writeFile(lock, JSON.stringify(staleLease) + '\n', { mode: 0o600 });

  const results = await Promise.allSettled([
    MultiplexerCli.clearStaleTaskSetupLease(root, taskId),
    MultiplexerCli.clearStaleTaskSetupLease(root, taskId),
  ]);

  assert.ok(results.every(result => result.status === 'rejected'));
  assert.ok(results.every(result => /remove this stale lease manually/.test(result.reason.message)));
  assert.deepEqual(JSON.parse(await fs.readFile(lock, 'utf8')), staleLease);
});

test('a task setup lease release preserves a replacement lease with another owner token', async t => {
  const root = await workspace(t), taskId = 'setup-owner';
  const release = await MultiplexerCli.acquireTaskSetupLease(root, taskId);
  const lock = MultiplexerCli.boardPath(root) + '.' + taskId + '.setup-lock';
  const lease = JSON.parse(await fs.readFile(lock, 'utf8'));
  const replacement = { ...lease, pid: 2147483647, leaseId: 'replacement-setup-lease' };
  await fs.writeFile(lock, JSON.stringify(replacement) + '\n', { mode: 0o600 });

  await assert.rejects(release(), /current lease was preserved/);
  assert.deepEqual(JSON.parse(await fs.readFile(lock, 'utf8')), replacement);
});

test('a factory lease release preserves a replacement lease with another owner token', async t => {
  const root = await workspace(t), lease = await MultiplexerCli.acquireFactoryRunLease(root, 'factory-owner');
  const replacement = { ...lease.lease, pid: 2147483647, leaseId: 'replacement-lease' };
  await fs.writeFile(lease.lock, JSON.stringify(replacement) + '\n', { mode: 0o600 });

  await assert.rejects(lease.release(), /current lease was preserved/);
  assert.deepEqual(JSON.parse(await fs.readFile(lease.lock, 'utf8')), replacement);
});
