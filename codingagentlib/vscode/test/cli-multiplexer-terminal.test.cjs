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
const Cli = require('../src/multiplexer-cli.cjs');

function git(root, ...args) { return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim(); }

async function setup(t, id, args = ['-e', 'setInterval(() => {}, 1000)', '{{goal}}']) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-terminal-'));
  const root = path.join(parent, 'repo');
  await fs.mkdir(root);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(root, 'init', '-b', 'main');
  git(root, 'config', 'user.email', 'test@example.invalid');
  git(root, 'config', 'user.name', 'Test');
  await fs.writeFile(path.join(root, 'README.md'), 'base\n');
  git(root, 'add', '.');
  git(root, 'commit', '-m', 'base');
  const worktree = await TaskWorktrees.prepare(root, id);
  const task = Model.setWorktree(Model.createTask({
    title: 'Interactive CLI task', goal: 'Run this external tool in the prepared task worktree.',
    executor: 'cli', cliMode: 'terminal', maxRunSeconds: 30,
    cli: { executable: process.execPath, args },
  }, id), {
    branch: worktree.branch, baseCommit: worktree.baseCommit, baseBranch: worktree.baseBranch,
    baseSource: worktree.baseSource, status: 'ready', createdAt: worktree.createdAt,
  });
  const queued = Model.queueTask(task);
  const boardPath = MultiplexerCli.boardPath(root);
  await fs.mkdir(path.dirname(boardPath), { recursive: true });
  await fs.writeFile(boardPath, JSON.stringify([queued]));
  return { root, queued };
}

async function waitForChildPid(root, id) {
  const leasePath = MultiplexerCli.boardPath(root) + '.' + id + '.run-lock';
  const deadline = Date.now() + 5000;
  while (Date.now() < deadline) {
    try {
      const lease = JSON.parse(await fs.readFile(leasePath, 'utf8'));
      if (Number.isSafeInteger(lease.childPid) && lease.childPid > 0) return lease;
    } catch {}
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  throw Error('Interactive CLI child process was not recorded in its task run lease.');
}

test('headless interactive CLI runs without global storage and stop marks its process group cancelled', async t => {
  const id = 'cli_terminal_stop', { root, queued } = await setup(t, id);
  let runPromise;
  t.after(async () => {
    try {
      const lease = JSON.parse(await fs.readFile(MultiplexerCli.boardPath(root) + '.' + id + '.run-lock', 'utf8'));
      if (Number.isSafeInteger(lease.childPid)) process.kill(process.platform === 'win32' ? lease.childPid : -lease.childPid, 'SIGKILL');
    } catch {}
    await runPromise?.catch(() => {});
  });

  runPromise = MultiplexerCli.run(['run', id], {
    workspace: root,
    values: { expectedRevision: MultiplexerCli.revision([queued]) },
    confirm: async proposal => {
      const detail = JSON.parse(proposal.detail);
      assert.equal(detail.externalCli.mode, 'interactive foreground terminal');
      assert.equal(detail.externalCli.outputCaptured, false);
      assert.equal(detail.externalCli.runtimeStorage, undefined);
      return true;
    },
    runTask: async (task, options) => {
      const runtime = await Cli.runInteractive(task.cli, {
        goal: task.goal, workspaceRoot: options.workspaceRoot,
        timeoutMs: task.maxRunSeconds * 1000, onSpawn: options.registerCliProcess,
      });
      return { ...runtime, cliReceipt: runtime.receipt };
    },
  });

  const lease = await waitForChildPid(root, id);
  assert.equal(lease.taskId, id);
  const runningBoard = await MultiplexerCli.readBoard(root);
  assert.equal(runningBoard[0].status, 'running');
  const stopped = await MultiplexerCli.run(['stop', id], {
    workspace: root,
    values: { expectedRevision: MultiplexerCli.revision(runningBoard) },
    confirm: async proposal => {
      assert.match(proposal.title, /interactive CLI task stop/i);
      assert.match(proposal.prompt, /process group/i);
      return true;
    },
  });
  assert.equal(stopped.stopping, true);
  const result = await runPromise;
  assert.equal(result.status, 'cancelled');
  assert.equal(result.executorReceipt.cancelled, true);
  assert.equal((await MultiplexerCli.readBoard(root))[0].status, 'cancelled');
});

test('headless terminal mode rejects JSONL output before task approval', async t => {
  const id = 'cli_terminal_jsonl', { root, queued } = await setup(t, id);
  let approvals = 0, executions = 0;
  await assert.rejects(MultiplexerCli.run(['run', id], {
    workspace: root,
    values: { expectedRevision: MultiplexerCli.revision([queued]), jsonl: true },
    confirm: async () => { approvals++; return true; },
    runTask: async () => { executions++; return { status: 'completed' }; },
  }), /cannot be combined with --jsonl/i);
  assert.equal(approvals, 0);
  assert.equal(executions, 0);
});

test('headless interactive CLI stop escalates when the child ignores SIGTERM', async t => {
  const id = 'cli_terminal_escalate';
  const args = ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)", '{{goal}}'];
  const { root, queued } = await setup(t, id, args);
  let runPromise;
  t.after(async () => {
    try {
      const lease = JSON.parse(await fs.readFile(MultiplexerCli.boardPath(root) + '.' + id + '.run-lock', 'utf8'));
      if (Number.isSafeInteger(lease.childPid)) process.kill(lease.childProcessGroup && process.platform !== 'win32' ? -lease.childPid : lease.childPid, 'SIGKILL');
    } catch {}
    await runPromise?.catch(() => {});
  });

  runPromise = MultiplexerCli.run(['run', id], {
    workspace: root,
    values: { expectedRevision: MultiplexerCli.revision([queued]) },
    confirm: async () => true,
    runTask: async (task, options) => {
      const runtime = await Cli.runInteractive(task.cli, {
        goal: task.goal, workspaceRoot: options.workspaceRoot,
        timeoutMs: task.maxRunSeconds * 1000, onSpawn: options.registerCliProcess,
      });
      return { ...runtime, cliReceipt: runtime.receipt };
    },
  });

  await waitForChildPid(root, id);
  const runningBoard = await MultiplexerCli.readBoard(root);
  const start = Date.now();
  const stopped = await MultiplexerCli.run(['stop', id], {
    workspace: root,
    values: { expectedRevision: MultiplexerCli.revision(runningBoard) },
    confirm: async () => true,
  });
  assert.equal(stopped.stopping, true);
  assert.ok(Date.now() - start < 5000, 'the CLI should not wait for the full task timeout');
  const result = await runPromise;
  assert.equal(result.status, 'cancelled');
  assert.equal(result.executorReceipt.cancelled, true);
  assert.equal((await MultiplexerCli.readBoard(root))[0].status, 'cancelled');
});
