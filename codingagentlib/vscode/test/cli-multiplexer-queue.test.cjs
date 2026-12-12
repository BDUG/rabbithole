'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const Model = require('../src/multiplexer-model.cjs');
const MultiplexerCli = require('../src/cli-multiplexer.cjs');
const TaskWorktrees = require('../src/task-worktrees.cjs');
const CliEntrypoint = require('../src/cli.cjs');

function git(root, ...args) { return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim(); }

async function workspace(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-queue-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

async function saveBoard(root, tasks) {
  const file = MultiplexerCli.boardPath(root);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(tasks));
}

test('run-queue respects dependencies, snapshots the initial queue and leaves schedules alone', async t => {
  const root = await workspace(t);
  const prerequisite = Model.queueTask(Model.createTask({ title: 'Prerequisite', goal: 'Run first.' }, 'queue_first'));
  const dependent = Model.queueTask(Model.createTask({ title: 'Dependent', goal: 'Run after the prerequisite.', dependsOn: [prerequisite.id] }, 'queue_second'));
  const scheduled = Model.normalizeTask({ ...Model.createTask({ title: 'Later', goal: 'Keep scheduled.' }, 'queue_later'), status: 'scheduled', scheduledAt: Date.now() + 60 * 60_000 });
  const tasks = [dependent, scheduled, prerequisite];
  await saveBoard(root, tasks);
  const executions = [], approvals = [];

  const result = await MultiplexerCli.run(['run-queue'], {
    workspace: root,
    values: { expectedRevision: MultiplexerCli.revision(tasks) },
    confirm: async proposal => { approvals.push(proposal.title); return true; },
    runTask: async (task, options) => {
      executions.push({ id: task.id, status: task.status, contextText: options.contextText });
      return { status: 'completed', summary: `Finished ${task.id}` };
    },
  });

  assert.deepEqual(executions.map(item => item.id), [prerequisite.id, dependent.id]);
  assert.ok(executions.every(item => item.status === 'running'));
  assert.match(executions[1].contextText, /Prerequisite/);
  assert.deepEqual(approvals, ['RabbitHole Multiplexer task run', 'RabbitHole Multiplexer task run']);
  assert.equal(result.ran.length, 2);
  assert.deepEqual(result.remainingQueued, []);
  assert.deepEqual((await MultiplexerCli.readBoard(root)).map(item => item.status), ['completed', 'scheduled', 'completed']);
});

test('run-queue stops after the first noncompleted result and leaves queued work for review', async t => {
  const root = await workspace(t);
  const first = Model.queueTask(Model.createTask({ title: 'Stop here', goal: 'Fail safely.' }, 'queue_failure'));
  const second = Model.queueTask(Model.createTask({ title: 'Keep queued', goal: 'Wait for review.' }, 'queue_waiting'));
  const tasks = [first, second];
  await saveBoard(root, tasks);
  const executions = [];

  const result = await MultiplexerCli.run(['run-queue'], {
    workspace: root,
    values: { expectedRevision: MultiplexerCli.revision(tasks) },
    confirm: async () => true,
    runTask: async task => { executions.push(task.id); return { status: 'failed', reason: 'needs review' }; },
  });

  assert.deepEqual(executions, [first.id]);
  assert.equal(result.stoppedAfter, first.id);
  assert.deepEqual(result.remainingQueued, [second.id]);
  assert.deepEqual((await MultiplexerCli.readBoard(root)).map(item => item.status), ['failed', 'queued']);
});

test('database task storage approval discloses .env and untracked file synchronization before execution', async t => {
  const root = await workspace(t), id = 'queue_database_storage';
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'Test');
  await fs.writeFile(path.join(root, 'README.md'), 'base\n');
  await fs.writeFile(path.join(root, '.env'), 'FIXTURE_SECRET=not-a-real-secret\n');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'base');

  const prepared = await TaskWorktrees.prepare(root, id);
  const task = Model.queueTask(Model.setWorktree(Model.createTask({
    title: 'Share task storage', goal: 'Keep task files and session state together.',
  }, id), { ...prepared, status: 'ready' }));
  await saveBoard(root, [task]);

  const proposals = [];
  let executions = 0;
  await assert.rejects(MultiplexerCli.run(['run-queue'], {
    workspace: root,
    values: { expectedRevision: MultiplexerCli.revision([task]), taskStorageBackend: 'database' },
    confirm: async proposal => { proposals.push(proposal); return false; },
    runTask: async () => { executions++; return { status: 'completed' }; },
  }), /not approved/i);

  assert.equal(executions, 0);
  assert.equal(proposals.length, 1);
  const detail = JSON.parse(proposals[0].detail);
  assert.equal(detail.worktreeStorage.profileBackend, 'database');
  assert.match(detail.worktreeStorage.behavior, /\.env and untracked files/);
  assert.match(detail.worktreeStorage.behavior, /Git internals remain local/);
});

test('headless CLI run-queue launches an approved terminal task without provider or global storage', async t => {
  const root = await workspace(t), id = 'cli_queue_entrypoint';
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'Test');
  await fs.writeFile(path.join(root, 'README.md'), 'base\n');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'base');
  const prepared = await TaskWorktrees.prepare(root, id);
  const task = Model.queueTask(Model.setWorktree(Model.createTask({
    title: 'Run an interactive CLI', goal: 'Execute the terminal CLI in its isolated worktree.',
    executor: 'cli', cliMode: 'terminal', maxRunSeconds: 30,
    cli: { executable: process.execPath, args: ['-e', 'process.exit(0)', '{{goal}}'] },
  }, id), {
    branch: prepared.branch, baseCommit: prepared.baseCommit, baseBranch: prepared.baseBranch,
    baseSource: prepared.baseSource, status: 'ready', createdAt: prepared.createdAt,
  }));
  await saveBoard(root, [task]);

  const stdout = process.stdout, stderr = process.stderr;
  const originalOut = stdout.write, originalErr = stderr.write, originalRun = MultiplexerCli.run;
  const out = [], err = [];
  let runTaskType = null, exitCode;
  stdout.write = function(chunk) { out.push(String(chunk)); return true; };
  stderr.write = function(chunk) { err.push(String(chunk)); return true; };
  MultiplexerCli.run = async (...args) => {
    runTaskType = typeof args[1]?.runTask;
    return originalRun(...args);
  };
  try {
    exitCode = await CliEntrypoint.main([
      '--workspace', root, 'multiplexer', 'run-queue',
      '--expected-revision', MultiplexerCli.revision([task]), '--yes',
    ]);
  } finally {
    stdout.write = originalOut;
    stderr.write = originalErr;
    MultiplexerCli.run = originalRun;
  }
  assert.equal(exitCode, 0, err.join(''));
  assert.equal(runTaskType, 'function', 'the actual CLI entrypoint must supply its external CLI executor');
  const result = JSON.parse(out.join(''));
  assert.equal(result.ran.length, 1);
  assert.equal(result.ran[0].status, 'completed');
  assert.equal(result.remainingQueued.length, 0);
  const saved = (await MultiplexerCli.readBoard(root))[0];
  assert.equal(saved.status, 'completed');
  assert.equal(saved.executorReceipt.outputBytes, 0, 'interactive output is inherited rather than captured');
});

test('retry reviews an interrupted external CLI worktree and queues without launching it', async t => {
  const root = await workspace(t), id = 'queue_retry';
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'Test');
  await fs.writeFile(path.join(root, 'README.md'), 'base\n');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'base');

  const prepared = await TaskWorktrees.prepare(root, id);
  const worktreePath = TaskWorktrees.worktreePath(root, id);
  await fs.writeFile(path.join(worktreePath, 'README.md'), 'preserve this interrupted work\n');
  const task = Model.setWorktree(Model.createTask({
    title: 'Retry external CLI', goal: 'Continue only after reviewing the interrupted worktree.',
    executor: 'cli', cli: { executable: process.execPath, args: ['-e', 'process.exit(0)', '{{goal}}'] },
  }, id), {
    branch: prepared.branch, baseCommit: prepared.baseCommit, baseBranch: prepared.baseBranch,
    baseSource: prepared.baseSource, status: 'ready', createdAt: prepared.createdAt,
  });
  const running = Model.transition(Model.beginTaskAttempt(Model.queueTask(task), 'c'.repeat(24)), 'running');
  const interrupted = Model.transition(running, 'interrupted', { lastMessage: 'The prior CLI process ended unexpectedly.' });
  await saveBoard(root, [interrupted]);
  const expectedRevision = MultiplexerCli.revision([interrupted]);
  let confirmations = 0, executions = 0;

  await assert.rejects(MultiplexerCli.run(['retry', id], {
    workspace: root, values: { expectedRevision: 'stale' },
    confirm: async () => { confirmations++; return true; },
  }), /board changed/i);
  assert.equal(confirmations, 0);

  await assert.rejects(MultiplexerCli.run(['retry', id], {
    workspace: root, values: { expectedRevision },
    confirm: async proposal => {
      confirmations++;
      assert.match(proposal.title, /interrupted CLI retry review/i);
      const review = JSON.parse(proposal.detail);
      assert.equal(review.queuesOnly, true);
      assert.equal(review.launchRequiresSeparateApproval, true);
      assert.equal(review.dirty, true);
      assert.ok(review.changedPaths.includes('README.md'));
      return false;
    },
    runTask: async () => { executions++; return { status: 'completed' }; },
  }), /not approved/i);
  assert.equal((await MultiplexerCli.readBoard(root))[0].status, 'interrupted');

  const result = await MultiplexerCli.run(['retry', id], {
    workspace: root, values: { expectedRevision },
    confirm: async () => { confirmations++; return true; },
    runTask: async () => { executions++; return { status: 'completed' }; },
  });
  assert.equal(result.status, 'queued');
  assert.equal(result.started, false);
  assert.equal(executions, 0, 'retry only queues; it must not start a new external process');
  assert.equal((await MultiplexerCli.readBoard(root))[0].status, 'queued');
  assert.equal(confirmations, 2);
});
