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
const Supervisor = require('../src/multiplexer-cli-supervisor.cjs');

function git(root, ...args) { return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim(); }

async function gitRepository(t) {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-worktree-'));
  const root = path.join(parent, 'repo'); await fs.mkdir(root);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(root, 'init', '-b', 'main'); git(root, 'config', 'user.email', 'test@example.invalid'); git(root, 'config', 'user.name', 'Test');
  await fs.writeFile(path.join(root, 'README.md'), 'base\n'); git(root, 'add', '.'); git(root, 'commit', '-m', 'base');
  return root;
}

function taskWithWorktree(root, id, fields = {}) {
  return TaskWorktrees.prepare(root, id).then(prepared => ({
    prepared,
    task: Model.setWorktree(Model.createTask({ title: 'CLI worktree task', goal: 'Test worktree command behavior.', ...fields }, id), {
      branch: prepared.branch, baseCommit: prepared.baseCommit, baseBranch: prepared.baseBranch,
      baseSource: prepared.baseSource, status: 'ready', createdAt: prepared.createdAt,
    }),
  }));
}

async function saveBoard(root, tasks) {
  const file = MultiplexerCli.boardPath(root);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(tasks));
}

test('headless Multiplexer approval requires the current board revision and explicit confirmation', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-multiplexer-approve-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const task = Model.createTask({
    title: 'Review completed work',
    goal: 'Confirm the proposed work before dependents start.',
    reviewRequired: true,
  }, 'task-review-1');
  const queued = Model.queueTask(task);
  const attempted = Model.beginTaskAttempt(queued, 'a'.repeat(24));
  const running = Model.transition(attempted, 'running');
  const review = Model.transition(running, 'review', { resultSummary: 'Implementation and checks are complete.' });
  const boardPath = MultiplexerCli.boardPath(root);
  await fs.mkdir(path.dirname(boardPath), { recursive: true });
  await fs.writeFile(boardPath, JSON.stringify([review]));
  const expectedRevision = MultiplexerCli.revision([review]);

  let confirmations = 0;
  await assert.rejects(MultiplexerCli.run(['approve', task.id], {
    workspace: root,
    values: { expectedRevision: 'stale-revision' },
    confirm: async () => { confirmations += 1; return true; },
  }), /board changed/i);
  assert.equal(confirmations, 0, 'a stale revision must fail before asking for approval');

  await assert.rejects(MultiplexerCli.run(['approve', task.id], {
    workspace: root,
    values: { expectedRevision },
    confirm: async proposal => {
      confirmations += 1;
      assert.match(proposal.title, /result approval/i);
      assert.match(proposal.detail, /Implementation and checks are complete/);
      return false;
    },
  }), /not approved/i);
  const unchanged = Model.normalizeTasks(JSON.parse(await fs.readFile(boardPath, 'utf8')));
  assert.equal(unchanged[0].status, 'review');
  assert.equal(unchanged[0].attemptHistory[0].reviewDecision, undefined);

  const result = await MultiplexerCli.run(['approve', task.id], {
    workspace: root,
    values: { expectedRevision },
    confirm: async () => { confirmations += 1; return true; },
  });
  assert.equal(result.status, 'completed');
  const saved = Model.normalizeTasks(JSON.parse(await fs.readFile(boardPath, 'utf8')));
  assert.equal(saved[0].status, 'completed');
  assert.equal(saved[0].attemptHistory[0].reviewDecision, 'approved');
  assert.equal(confirmations, 2);
});

test('worktree setup and teardown are approved, captured, revision-checked, and receipt-gated', async t => {
  const root = await gitRepository(t), storage = path.join(root, 'private-storage');
  const executable = process.execPath;
  const setup = { executable, args: ['-e', "process.stdout.write('setup completed')"], timeoutMs: 10000 };
  const teardown = { executable, args: ['-e', "process.stdout.write('teardown completed')"], timeoutMs: 10000 };
  const { task: worktreeTask } = await taskWithWorktree(root, 'mux_cli_setup', { setup, teardown });
  const task = Model.transition(Model.transition(Model.queueTask(worktreeTask), 'running', { sessionId: 'session_cli_setup' }), 'completed', { resultSummary: 'Task completed.' });
  await saveBoard(root, [task]);
  let current = [task], approved = 0;
  const output = [];
  const options = () => ({
    workspace: root, values: { expectedRevision: MultiplexerCli.revision(current), globalStorage: storage },
    confirm: async proposal => {
      approved++;
      if (/setup|teardown/i.test(proposal.title)) {
        const detail = JSON.parse(proposal.detail);
        assert.equal(detail.networkAccess, true);
        assert.equal(detail.osSandbox, false);
      }
      return true;
    },
    onOutput: event => output.push(event),
  });

  await assert.rejects(MultiplexerCli.run(['worktree', 'close', task.id], options()), /successful current receipt/i);
  await assert.rejects(MultiplexerCli.run(['worktree', 'merge', task.id], options()), /before merging or closing/i);
  assert.equal(approved, 0, 'worktree deletion is blocked before approval until teardown succeeds');

  const setupResult = await MultiplexerCli.run(['worktree', 'setup', task.id], options());
  assert.equal(setupResult.ok, true);
  assert.equal(setupResult.receipt.exitCode, 0);
  assert.match(output.map(event => event.text).join(''), /setup completed/);
  current = await MultiplexerCli.readBoard(root);
  assert.equal(current[0].worktree.setupReceipt.fingerprint, require('../src/worktree-setup.cjs').fingerprint(setup));

  const teardownResult = await MultiplexerCli.run(['worktree', 'teardown', task.id], options());
  assert.equal(teardownResult.ok, true);
  assert.equal(teardownResult.receipt.exitCode, 0);
  current = await MultiplexerCli.readBoard(root);
  const closeResult = await MultiplexerCli.run(['worktree', 'close', task.id], options());
  assert.equal(closeResult.worktree.status, 'closed');
  assert.equal(approved, 3);
  await assert.rejects(fs.access(task.worktree.path || TaskWorktrees.worktreePath(root, task.id)), { code: 'ENOENT' });
});

test('CLI worktree preparation declares its private runtime exclude and close preserves saved state', async t => {
  const root = await gitRepository(t), id = 'mux_cli_private_runtime';
  const task = Model.createTask({ title: 'Prepare a task worktree', goal: 'Keep task runtime state outside source diffs.' }, id);
  await saveBoard(root, [task]);
  let confirmation = null;
  const result = await MultiplexerCli.run(['worktree', 'prepare', id], {
    workspace: root,
    values: { expectedRevision: MultiplexerCli.revision([task]), allowDirtyBase: true },
    confirm: async proposal => { confirmation = proposal; return true; },
  });
  assert.equal(result.privateRuntimeExclude.pattern, '/.codingagentlib-rust/');
  assert.equal(result.privateRuntimeExclude.added, true);
  assert.match(confirmation.detail, /addsPrivateRuntimeGitExclude/);
  assert.match(confirmation.detail, /excludesUncommittedBaseChanges": true/);
  const saved = await MultiplexerCli.readBoard(root), metadata = saved[0].worktree;
  const runtimeFile = path.join(TaskWorktrees.worktreePath(root, id), '.codingagentlib-rust', 'sessions', 'session.json');
  await fs.mkdir(path.dirname(runtimeFile), { recursive: true });
  await fs.writeFile(runtimeFile, '{"private":"saved session"}');
  assert.equal((await TaskWorktrees.inspect(root, id, metadata)).dirty, false);
  await assert.rejects(TaskWorktrees.close(root, id, metadata), /private RabbitHole runtime data/);
  assert.equal(await fs.readFile(runtimeFile, 'utf8'), '{"private":"saved session"}');
});

test('headless Multiplexer stop rechecks the board and runtime after approval', async t => {
  const root = await gitRepository(t), storage = path.join(root, 'private-storage'), id = 'mux_cli_stop';
  const { task: draft } = await taskWithWorktree(root, id, { executor: 'cli', cli: { executable: process.execPath, args: ['-e', 'process.exit(0)', '{{goal}}'] } });
  const running = Model.transition(Model.beginTaskAttempt(Model.queueTask(draft)), 'running');
  await saveBoard(root, [running]);
  const expectedRevision = MultiplexerCli.revision([running]);
  const original = Supervisor.MultiplexerCliSupervisor;
  let inspections = 0, stopped = 0, confirmation = null;
  Supervisor.MultiplexerCliSupervisor = class FakeSupervisor {
    async inspect() { inspections++; return { status: 'running', cliPid: 2468 }; }
    async stop() { stopped++; return true; }
  };
  t.after(() => { Supervisor.MultiplexerCliSupervisor = original; });

  const result = await MultiplexerCli.run(['stop', id], {
    workspace: root,
    values: { expectedRevision, globalStorage: storage },
    confirm: async proposal => { confirmation = proposal; return true; },
  });
  assert.equal(result.stopping, true);
  assert.equal(inspections, 2, 'runtime state is rechecked after the approval dialog');
  assert.equal(stopped, 1);
  assert.match(confirmation.title, /detached CLI task stop/i);
  assert.equal((await MultiplexerCli.readBoard(root))[0].status, 'running', 'the supervisor reports stop before the run owner records its final state');
});
