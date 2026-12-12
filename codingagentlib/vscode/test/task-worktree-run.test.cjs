'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const Model = require('../src/multiplexer-model.cjs');
const Worktrees = require('../src/task-worktrees.cjs');
const Runtime = require('../src/multiplexer-runtime.cjs');
const { MultiplexerViewProvider } = require('../src/multiplexer-view.cjs');

function git(root, ...args) { return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim(); }

test('multiplexer task persists a worktree-bound native session and reopens it from that root', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-worktree-run-'));
  const repo = path.join(parent, 'repo'); await fs.mkdir(repo);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main'); git(repo, 'config', 'user.email', 'test@example.invalid'); git(repo, 'config', 'user.name', 'Test');
  await fs.writeFile(path.join(repo, 'README.md'), 'base\n'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  const workspaceAlias = path.join(parent, 'repo-alias');
  await fs.symlink(repo, workspaceAlias, process.platform === 'win32' ? 'junction' : 'dir');

  const storage = new Map(), opens = [], runRoots = [];
  const vscode = { Uri: { file: (fsPath) => ({ fsPath }), joinPath: (base, ...parts) => ({ fsPath: path.join(base.fsPath, ...parts) }) }, window: { showWarningMessage: async (_message, _options, label) => label } };
  const context = { extensionUri: { fsPath: path.resolve(__dirname, '..') }, workspaceState: { get: (key, fallback) => storage.has(key) ? storage.get(key) : fallback, update: async (key, value) => storage.set(key, value) } };
  const provider = new MultiplexerViewProvider({
    vscode, context, getWorkspaceRoot: () => workspaceAlias, getWorkspaceChoices: () => [{ root: workspaceAlias, name: 'repo' }], getModelChoices: () => [],
    runTask: async (task, options) => Runtime.runTaskInWorkspace(task, {
      workspaceRoot: options.workspaceRoot, resume: options.resume, vscode,
      run: async ({ workspaceRoot: root, workspaceUri }) => {
        runRoots.push(root); assert.equal(workspaceUri.fsPath, root); assert.ok((await fs.stat(root)).isDirectory());
        return { status: 'complete', sessionId: 'native-worktree-session' };
      },
    }),
    openSession: async (sessionId, task) => opens.push({ sessionId, root: task.sessionWorkspaceRoot }),
  });
  await provider.load();
  const draft = Model.createTask({ goal: 'Inspect isolated task' }, 'mux_isolated_task');
  const prepared = await Worktrees.prepare(workspaceAlias, draft.id);
  const withWorktree = Model.setWorktree(Model.queueTask(draft), {
    branch: prepared.branch, baseCommit: prepared.baseCommit, baseBranch: prepared.baseBranch, status: 'ready', createdAt: prepared.createdAt,
  });
  provider.tasks = [withWorktree]; await provider.save();
  await provider.startTask(draft.id);
  const completed = provider.task(draft.id);
  assert.equal(completed.status, 'completed');
  assert.equal(completed.sessionId, 'native-worktree-session');
  assert.equal(runRoots[0], prepared.path);
  assert.equal(completed.sessionWorkspaceRoot, prepared.path);
  const persisted = JSON.parse(await fs.readFile(provider.storageKey(workspaceAlias), 'utf8'));
  assert.equal(persisted[0].sessionWorkspaceRoot, prepared.path);
  await provider.receive({ command: 'inspectTask', id: draft.id });
  assert.deepEqual(opens, [{ sessionId: 'native-worktree-session', root: prepared.path }]);
  const restored = new MultiplexerViewProvider({ vscode, context, getWorkspaceRoot: () => workspaceAlias, runTask: async () => { throw Error('must not launch on reopen'); } });
  await restored.load(); assert.equal(restored.task(draft.id).sessionWorkspaceRoot, prepared.path);
  for (const status of ['merged', 'closed']) {
    const invalid = Model.setWorktree(Model.createTask({ goal: 'Must not fall back' }, 'mux_' + status), {
      branch: 'rabbithole/mux_' + status, baseCommit: prepared.baseCommit, baseBranch: 'main', status, createdAt: Date.now(),
    });
    restored.tasks = [Model.queueTask(invalid)];
    await assert.rejects(restored.startTask(invalid.id), new RegExp('worktree is ' + status));
  }
  await Promise.all([provider.shutdown(), restored.shutdown()]);
});
