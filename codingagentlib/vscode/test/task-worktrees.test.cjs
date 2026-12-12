'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const Worktrees = require('../src/task-worktrees.cjs');

function git(root, ...args) { return execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim(); }

test('task worktree paths use one canonical identity for symlinked repository roots', async t => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-worktrees-alias-'));
  const repo = path.join(parent, 'repo'), alias = path.join(parent, 'repo-alias'); await fs.mkdir(repo);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'alias-test@example.invalid');
  git(repo, 'config', 'user.name', 'Alias Test');
  await fs.writeFile(path.join(repo, 'README.md'), 'base\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  await fs.symlink(repo, alias, process.platform === 'win32' ? 'junction' : 'dir');

  const task = await Worktrees.prepare(alias, 'mux_symlinked_repo');
  const canonicalRepo = await fs.realpath(repo);
  assert.equal(task.repo, canonicalRepo);
  assert.equal(task.path, Worktrees.worktreePath(repo, 'mux_symlinked_repo'));
  assert.equal(task.path, Worktrees.worktreePath(alias, 'mux_symlinked_repo'));
  await Worktrees.close(alias, 'mux_symlinked_repo', task);
});

test('worktree lifecycle prepares, inspects, diffs, merges, and safely closes', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-worktrees-'));
  const repo = path.join(parent, 'repo'); await fs.mkdir(repo);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main'); git(repo, 'config', 'user.email', 'test@example.invalid'); git(repo, 'config', 'user.name', 'Test');
  await fs.writeFile(path.join(repo, 'README.md'), 'base\n'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');

  const task = await Worktrees.prepare(repo, 'mux_task_1');
  assert.equal(task.status, 'ready'); assert.equal(task.branch, 'rabbithole/mux_task_1');
  assert.equal(path.dirname(task.path), path.dirname(Worktrees.worktreePath(repo, 'mux_task_1')));
  await fs.writeFile(path.join(task.path, 'README.md'), 'task\n');
  const dirty = await Worktrees.inspect(repo, 'mux_task_1', task);
  assert.equal(dirty.dirty, true); assert.deepEqual(dirty.changedPaths, ['README.md']);
  const changed = await Worktrees.diff(repo, 'mux_task_1', task);
  assert.match(changed.patch, /\+task/);
  await assert.rejects(Worktrees.merge(repo, 'mux_task_1', task), /worktree changes/);
  await assert.rejects(Worktrees.close(repo, 'mux_task_1', task), /uncommitted changes/);

  git(task.path, 'add', 'README.md'); git(task.path, 'commit', '-m', 'task edit');
  const merged = await Worktrees.merge(repo, 'mux_task_1', task);
  assert.equal(merged.status, 'merged'); assert.equal(await fs.readFile(path.join(repo, 'README.md'), 'utf8'), 'task\n');
  const closed = await Worktrees.close(repo, 'mux_task_1', task);
  assert.equal(closed.status, 'closed');
  await assert.rejects(fs.access(task.path));
  assert.equal(git(repo, 'branch', '--list', task.branch), task.branch);
});

test('task worktrees can use an exact pinned commit after the base branch advances', async t => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-worktrees-pinned-'));
  const repo = path.join(parent, 'repo'); await fs.mkdir(repo);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'pinned-test@example.invalid');
  git(repo, 'config', 'user.name', 'Pinned Test');
  await fs.writeFile(path.join(repo, 'README.md'), 'base\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  const pinnedCommit = git(repo, 'rev-parse', 'HEAD');
  await fs.writeFile(path.join(repo, 'README.md'), 'advanced\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'advance base');
  const task = await Worktrees.prepare(repo, 'mux_pinned_eval', { baseCommit: pinnedCommit });
  assert.equal(task.baseCommit, pinnedCommit);
  assert.equal(await fs.readFile(path.join(task.path, 'README.md'), 'utf8'), 'base\n');
  await assert.rejects(Worktrees.prepare(repo, 'mux_bad_pinned_eval', { baseCommit: 'not-a-commit' }), /Git commit SHA/);
  await Worktrees.close(repo, 'mux_pinned_eval', task);
});

test('factory Git operations disable host hooks for worktree creation, integration and push', async t => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-worktrees-factory-hooks-'));
  const repo = path.join(parent, 'repo'), bare = path.join(parent, 'origin.git'), marker = path.join(parent, 'host-hook-ran');
  await fs.mkdir(repo);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'factory-hook-test@example.invalid');
  git(repo, 'config', 'user.name', 'Factory Hook Test');
  await fs.writeFile(path.join(repo, 'base.txt'), 'base\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  git(parent, 'init', '--bare', bare);
  git(repo, 'remote', 'add', 'origin', bare);
  const baseCommit = git(repo, 'rev-parse', 'HEAD');
  const hooks = path.join(repo, '.git', 'hooks');
  for (const name of ['post-checkout', 'pre-merge-commit', 'post-merge', 'pre-push', 'post-fetch']) {
    await fs.writeFile(path.join(hooks, name), `#!/bin/sh\nprintf '%s\\n' '${name}' >> '${marker}'\n`, { mode: 0o700 });
  }

  const candidate = await Worktrees.prepareFactoryCandidate(repo, 'factory_hook_boundary', baseCommit);
  const task = await Worktrees.prepareAtCommit(repo, 'factory_hook_task', baseCommit, 'main', { factorySafe: true });
  await fs.writeFile(path.join(task.path, 'factory-output.txt'), 'verified candidate\n');
  git(task.path, 'add', 'factory-output.txt'); git(task.path, 'commit', '-m', 'task output');
  const taskCommit = git(task.path, 'rev-parse', 'HEAD');
  await Worktrees.mergeCommitIntoFactoryCandidate(repo, 'factory_hook_boundary', candidate, taskCommit);
  await Worktrees.factoryGit(repo, ['push', 'origin', 'main']);
  await Worktrees.factoryGitRemote(repo, ['fetch', 'origin', 'main']);

  await assert.rejects(fs.access(marker));
  assert.equal(await fs.readFile(path.join(candidate.path, 'factory-output.txt'), 'utf8'), 'verified candidate\n');
  assert.equal(git(bare, 'rev-parse', 'refs/heads/main'), baseCommit);
});

test('factory remote commands pin the inspected URL if origin changes before Git runs', async t => {
  if (process.platform !== 'linux') return t.skip('The remote URL race fixture uses a POSIX Git shim.');
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-worktrees-factory-remote-pin-'));
  const repo = path.join(parent, 'repo'), intended = path.join(parent, 'intended.git'), redirected = path.join(parent, 'redirected.git');
  const redirectedSeed = path.join(parent, 'redirected-seed'), fixtureBin = path.join(parent, 'bin');
  await Promise.all([fs.mkdir(repo), fs.mkdir(fixtureBin), fs.mkdir(redirectedSeed)]);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const originalPath = process.env.PATH || '';
  const realGit = await fs.realpath(require('../src/executable.cjs').resolveExecutable('git', { ...process.env, PATH: originalPath }));
  const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'factory-remote-pin@example.invalid');
  git(repo, 'config', 'user.name', 'Factory Remote Pin Test');
  await fs.writeFile(path.join(repo, 'remote.txt'), 'intended origin\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'intended origin');
  const intendedSha = git(repo, 'rev-parse', 'HEAD');
  git(parent, 'init', '--bare', '--initial-branch=main', intended);
  git(repo, 'remote', 'add', 'origin', intended); git(repo, 'push', 'origin', 'main');

  git(redirectedSeed, 'init', '-b', 'main');
  git(redirectedSeed, 'config', 'user.email', 'factory-remote-pin@example.invalid');
  git(redirectedSeed, 'config', 'user.name', 'Factory Remote Pin Test');
  await fs.writeFile(path.join(redirectedSeed, 'remote.txt'), 'redirected origin\n');
  git(redirectedSeed, 'add', '.'); git(redirectedSeed, 'commit', '-m', 'redirected origin');
  const redirectedSha = git(redirectedSeed, 'rev-parse', 'HEAD');
  git(parent, 'init', '--bare', '--initial-branch=main', redirected);
  git(redirectedSeed, 'remote', 'add', 'origin', redirected);
  git(redirectedSeed, 'push', 'origin', 'main');
  assert.notEqual(intendedSha, redirectedSha);

  await fs.writeFile(path.join(fixtureBin, 'git'), [
    '#!/bin/sh',
    `case " $* " in *" ls-remote --heads "*) ${quote(realGit)} -C ${quote(repo)} remote set-url origin ${quote(redirected)} || exit; exec ${quote(realGit)} "$@" ;; esac`,
    `exec ${quote(realGit)} "$@"`,
    '',
  ].join('\n'), { mode: 0o700 });
  process.env.PATH = fixtureBin + path.delimiter + originalPath;
  try {
    const result = await Worktrees.factoryGitRemote(repo, ['ls-remote', '--heads', 'origin', 'refs/heads/main']);
    assert.match(result, new RegExp('^' + intendedSha + '\\s+refs/heads/main$'));
    assert.equal(git(repo, 'remote', 'get-url', 'origin'), redirected);
  } finally {
    process.env.PATH = originalPath;
  }
});

test('factory Git checkout refuses repository-configured executable filters', async t => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-worktrees-factory-filter-'));
  const repo = path.join(parent, 'repo'), marker = path.join(parent, 'filter-ran');
  await fs.mkdir(repo);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'factory-filter-test@example.invalid');
  git(repo, 'config', 'user.name', 'Factory Filter Test');
  await fs.writeFile(path.join(repo, 'base.txt'), 'base\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  git(repo, 'config', 'filter.hostile.smudge', `touch ${marker}`);

  await assert.rejects(Worktrees.prepareAtCommit(repo, 'factory_filter_boundary', git(repo, 'rev-parse', 'HEAD'), 'main', { factorySafe: true }), /refuses repository-local settings/);
  await assert.rejects(fs.access(marker));
});

test('factory Git refuses host-command diff filters and credentials before executing them', async t => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-worktrees-factory-config-'));
  const repo = path.join(parent, 'repo'), textconvMarker = path.join(parent, 'textconv-ran'), credentialMarker = path.join(parent, 'credential-ran');
  await fs.mkdir(repo);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'factory-config-test@example.invalid');
  git(repo, 'config', 'user.name', 'Factory Config Test');
  await fs.writeFile(path.join(repo, '.gitattributes'), '*.txt diff=hostile\n');
  await fs.writeFile(path.join(repo, 'data.txt'), 'base\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  git(repo, 'config', 'diff.hostile.textconv', `touch ${textconvMarker}`);
  await fs.writeFile(path.join(repo, 'data.txt'), 'updated\n');
  git(repo, 'add', 'data.txt'); git(repo, 'commit', '-m', 'update');

  await assert.rejects(Worktrees.factoryGit(repo, ['diff', 'HEAD^..HEAD']), /refuses repository-local settings/);
  await assert.rejects(fs.access(textconvMarker));

  git(repo, 'config', 'diff.hostile.textconv', '');
  git(repo, 'config', 'credential.helper', `!touch ${credentialMarker}`);
  await assert.rejects(Worktrees.factoryGitRemote(repo, ['ls-remote', 'origin']), /refuses repository-local settings/);
  await assert.rejects(fs.access(credentialMarker));
});

test('factory Git rejects executable settings from linked-worktree config', async t => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-worktrees-factory-worktree-config-'));
  const repo = path.join(parent, 'repo'), marker = path.join(parent, 'worktree-config-ran');
  await fs.mkdir(repo);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'factory-worktree-config@example.invalid');
  git(repo, 'config', 'user.name', 'Factory Worktree Config Test');
  await fs.writeFile(path.join(repo, '.gitattributes'), 'conflict.txt merge=hostile\n');
  await fs.writeFile(path.join(repo, 'conflict.txt'), 'base\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  git(repo, 'config', 'extensions.worktreeConfig', 'true');
  const baseCommit = git(repo, 'rev-parse', 'HEAD');

  const candidate = await Worktrees.prepareFactoryCandidate(repo, 'worktree_config_boundary', baseCommit);
  const task = await Worktrees.prepareAtCommit(repo, 'worktree_config_task', baseCommit, 'main', { factorySafe: true });
  await fs.writeFile(path.join(candidate.path, 'conflict.txt'), 'candidate side\n');
  git(candidate.path, 'add', 'conflict.txt'); git(candidate.path, 'commit', '-m', 'candidate edit');
  await fs.writeFile(path.join(task.path, 'conflict.txt'), 'task side\n');
  git(task.path, 'add', 'conflict.txt'); git(task.path, 'commit', '-m', 'task edit');
  const taskCommit = git(task.path, 'rev-parse', 'HEAD');

  // This driver exists only in the candidate's config.worktree. A conflict would
  // invoke the marker command if factoryGit inspected only .git/config.
  git(candidate.path, 'config', '--worktree', 'merge.hostile.driver', `touch '${marker}'`);
  await assert.rejects(Worktrees.mergeCommitIntoFactoryCandidate(repo, 'worktree_config_boundary', candidate, taskCommit), /refuses repository-local settings/);
  await assert.rejects(fs.access(marker));

  git(candidate.path, 'config', '--worktree', '--unset', 'merge.hostile.driver');
  git(candidate.path, 'config', '--worktree', 'filter.hostile.smudge', `touch '${marker}'`);
  await assert.rejects(Worktrees.factoryGit(candidate.path, ['rev-parse', 'HEAD']), /refuses repository-local settings/);
  await assert.rejects(fs.access(marker));

  git(candidate.path, 'config', '--worktree', '--unset', 'filter.hostile.smudge');
  git(candidate.path, 'config', '--worktree', 'diff.hostile.textconv', `touch '${marker}'`);
  await assert.rejects(Worktrees.factoryGit(candidate.path, ['diff', `${baseCommit}..HEAD`]), /refuses repository-local settings/);
  await assert.rejects(fs.access(marker));

  git(candidate.path, 'config', '--worktree', '--unset', 'diff.hostile.textconv');
  git(candidate.path, 'config', '--worktree', 'remote.origin.uploadpack', `touch '${marker}'`);
  await assert.rejects(Worktrees.factoryGitRemote(candidate.path, ['fetch', 'origin', 'main'], { remoteUrl: 'https://example.invalid/repo.git' }), /refuses repository-local settings/);
  await assert.rejects(fs.access(marker));
});

test('factory Git operation environment rejects Git config overrides', async t => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-worktrees-factory-env-'));
  const repo = path.join(parent, 'repo');
  await fs.mkdir(repo);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main');
  git(repo, 'config', 'user.email', 'factory-env-test@example.invalid');
  git(repo, 'config', 'user.name', 'Factory Env Test');
  await fs.writeFile(path.join(repo, 'base.txt'), 'base\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');

  await assert.rejects(Worktrees.factoryGit(repo, ['rev-parse', 'HEAD'], { env: { GIT_CONFIG_COUNT: '1' } }), /unsupported variable/);
});

test('task runtime state keeps a worktree open so its saved sessions are not deleted', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-worktrees-runtime-'));
  const repo = path.join(parent, 'repo'); await fs.mkdir(repo);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main'); git(repo, 'config', 'user.email', 'test@example.invalid'); git(repo, 'config', 'user.name', 'Test');
  await fs.writeFile(path.join(repo, 'README.md'), 'base\n'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');

  const task = await Worktrees.prepare(repo, 'mux_runtime_state');
  await Worktrees.ignorePrivateRuntimeState(task.path);
  const runtimeFile = path.join(task.path, '.codingagentlib-rust', 'sessions', 'session.json');
  await fs.mkdir(path.dirname(runtimeFile), { recursive: true });
  await fs.writeFile(runtimeFile, '{"private":"runtime state"}');
  const inspected = await Worktrees.inspect(repo, 'mux_runtime_state', task);
  assert.equal(inspected.dirty, false, 'private runtime data stays out of the task source diff');
  await assert.rejects(Worktrees.close(repo, 'mux_runtime_state', task), /private RabbitHole runtime data/);
  assert.equal(await fs.readFile(runtimeFile, 'utf8'), '{"private":"runtime state"}');
});

test('worktree preparation refuses dirty bases and path traversal identifiers', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-worktrees-guard-'));
  const repo = path.join(parent, 'repo'); await fs.mkdir(repo); t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(repo, 'init'); git(repo, 'config', 'user.email', 'test@example.invalid'); git(repo, 'config', 'user.name', 'Test');
  await fs.writeFile(path.join(repo, 'file'), 'base'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  await fs.writeFile(path.join(repo, 'file'), 'dirty');
  await assert.rejects(Worktrees.prepare(repo, 'mux_dirty'), /uncommitted changes/);
  const head = git(repo, 'rev-parse', 'HEAD');
  const isolated = await Worktrees.prepare(repo, 'mux_dirty', { allowDirtyBase: true });
  assert.equal(isolated.baseCommit, head);
  assert.equal(isolated.baseChangesExcluded, true);
  assert.equal(await fs.readFile(path.join(repo, 'file'), 'utf8'), 'dirty', 'preparing a task branch leaves uncommitted base content untouched');
  assert.equal(await fs.readFile(path.join(isolated.path, 'file'), 'utf8'), 'base', 'the explicit dirty-base option starts from committed HEAD');
  await Worktrees.close(repo, 'mux_dirty', isolated);
  await assert.rejects(Worktrees.prepare(repo, '../outside'), /Invalid task ID/);
});

test('task file browser lists bounded regular files and rejects path traversal and symlinks', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-worktree-files-'));
  const repo = path.join(parent, 'repo'), outside = path.join(parent, 'outside.txt'); await fs.mkdir(repo); t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main'); git(repo, 'config', 'user.email', 'test@example.invalid'); git(repo, 'config', 'user.name', 'Test');
  await fs.writeFile(path.join(repo, 'README.md'), 'base\n'); await fs.writeFile(outside, 'outside\n'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  const task = await Worktrees.prepare(repo, 'mux_file_browser');
  await fs.writeFile(path.join(task.path, 'notes.txt'), 'task notes\n'); await fs.symlink(outside, path.join(task.path, 'escape.txt'));
  const result = await Worktrees.listFiles(repo, 'mux_file_browser', task);
  assert.deepEqual(result.files.map((file) => file.path).sort(), ['README.md', 'notes.txt']);
  const opened = await Worktrees.resolveTaskFile(repo, 'mux_file_browser', task, 'notes.txt');
  assert.equal(opened.relativePath, 'notes.txt'); assert.equal(await fs.readFile(opened.path, 'utf8'), 'task notes\n');
  await assert.rejects(Worktrees.resolveTaskFile(repo, 'mux_file_browser', task, '../outside.txt'), /Invalid task file path/);
  await assert.rejects(Worktrees.resolveTaskFile(repo, 'mux_file_browser', task, 'escape.txt'), /missing or resolves outside|Only regular task files/);
});

test('task file browser caps results and reports truncation for large worktrees', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-worktree-file-cap-'));
  const repo = path.join(parent, 'repo'); await fs.mkdir(repo); t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main'); git(repo, 'config', 'user.email', 'test@example.invalid'); git(repo, 'config', 'user.name', 'Test');
  await fs.writeFile(path.join(repo, 'README.md'), 'base\n'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  const task = await Worktrees.prepare(repo, 'mux_file_cap');
  for (let start = 0; start < 1100; start += 100) {
    await Promise.all(Array.from({ length: 100 }, (_, offset) => fs.writeFile(path.join(task.path, `file-${start + offset}.txt`), 'task\n')));
  }
  const result = await Worktrees.listFiles(repo, 'mux_file_cap', task);
  assert.equal(result.files.length, Worktrees.MAX_TASK_FILES);
  assert.equal(result.truncated, true);
});

test('worktree path readers preserve leading and trailing spaces in filenames', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-worktree-space-paths-'));
  const repo = path.join(parent, 'repo'); await fs.mkdir(repo); t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main'); git(repo, 'config', 'user.email', 'test@example.invalid'); git(repo, 'config', 'user.name', 'Test');
  const names = [' leading.txt'];
  if (process.platform !== 'win32') names.push('trailing.txt ');
  for (const name of names) await fs.writeFile(path.join(repo, name), 'base\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  const task = await Worktrees.prepare(repo, 'mux_space_paths');
  for (const name of names) await fs.writeFile(path.join(task.path, name), 'changed\n');

  const inspected = await Worktrees.inspect(repo, 'mux_space_paths', task);
  assert.deepEqual(inspected.changedPaths.sort(), [...names].sort());
  const listed = await Worktrees.listFiles(repo, 'mux_space_paths', task);
  assert.deepEqual(listed.files.map((file) => file.path).sort(), [...names].sort());
});

test('merge refuses if base HEAD advanced after preparation', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-worktrees-base-'));
  const repo = path.join(parent, 'repo'); await fs.mkdir(repo); t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main'); git(repo, 'config', 'user.email', 'test@example.invalid'); git(repo, 'config', 'user.name', 'Test');
  await fs.writeFile(path.join(repo, 'file'), 'base'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  const task = await Worktrees.prepare(repo, 'mux_stale_base');
  await fs.writeFile(path.join(task.path, 'task-file'), 'task'); git(task.path, 'add', '.'); git(task.path, 'commit', '-m', 'task');
  await fs.writeFile(path.join(repo, 'base-file'), 'new base'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'advance base');
  await assert.rejects(Worktrees.merge(repo, 'mux_stale_base', task), /Base branch changed/);
});

test('selected hunks from multiple task worktrees apply together without committing', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-hunk-adopt-'));
  const repo = path.join(parent, 'repo'); await fs.mkdir(repo); t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main'); git(repo, 'config', 'user.email', 'test@example.invalid'); git(repo, 'config', 'user.name', 'Test');
  await fs.writeFile(path.join(repo, 'one.txt'), 'one base\n'); await fs.writeFile(path.join(repo, 'two.txt'), 'two base\n');
  git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  const first = await Worktrees.prepare(repo, 'mux_hunk_one');
  const second = await Worktrees.prepare(repo, 'mux_hunk_two');
  await fs.writeFile(path.join(first.path, 'one.txt'), 'one proposal\n');
  await fs.writeFile(path.join(second.path, 'two.txt'), 'two proposal\n');
  const firstDiff = await Worktrees.diff(repo, 'mux_hunk_one', first);
  const secondDiff = await Worktrees.diff(repo, 'mux_hunk_two', second);
  const entries = [{ taskId: 'mux_hunk_one', patch: firstDiff.patch }, { taskId: 'mux_hunk_two', patch: secondDiff.patch }];
  const selection = entries.flatMap((entry) => Worktrees.parseHunks(entry.patch, entry.taskId).flatMap((file) => file.hunks.map((hunk) => hunk.id)));
  assert.equal(selection.length, 2);
  const adopted = await Worktrees.applySelected(repo, entries, selection);
  assert.equal(adopted.selectedHunks, 2); assert.deepEqual(adopted.files.sort(), ['one.txt', 'two.txt']);
  assert.equal(await fs.readFile(path.join(repo, 'one.txt'), 'utf8'), 'one proposal\n');
  assert.equal(await fs.readFile(path.join(repo, 'two.txt'), 'utf8'), 'two proposal\n');
  assert.match(git(repo, 'status', '--porcelain'), /^M  one.txt/m);
  assert.equal(git(repo, 'rev-parse', 'HEAD'), first.baseCommit);
});

test('selected hunk adoption preserves Git paths containing spaces and Unicode', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-hunk-space-path-'));
  const repo = path.join(parent, 'repo'); await fs.mkdir(repo); t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const name = ' leading task file ä.txt';
  git(repo, 'init', '-b', 'main'); git(repo, 'config', 'user.email', 'test@example.invalid'); git(repo, 'config', 'user.name', 'Test');
  await fs.writeFile(path.join(repo, name), 'base\n'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  const task = await Worktrees.prepare(repo, 'mux_hunk_space_path');
  await fs.writeFile(path.join(task.path, name), 'proposal\n');
  const proposal = await Worktrees.diff(repo, 'mux_hunk_space_path', task);
  const parsed = Worktrees.parseHunks(proposal.patch, 'mux_hunk_space_path');
  assert.equal(parsed[0].path, name);
  const selection = [parsed[0].hunks[0].id];
  const adopted = await Worktrees.applySelected(repo, [{ taskId: 'mux_hunk_space_path', patch: proposal.patch }], selection);
  assert.deepEqual(adopted.files, [name]);
  assert.equal(await fs.readFile(path.join(repo, name), 'utf8'), 'proposal\n');
});

test('hunk adoption rejects stale selections and dirty base workspaces', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'task-hunk-guard-'));
  const repo = path.join(parent, 'repo'); await fs.mkdir(repo); t.after(() => fs.rm(parent, { recursive: true, force: true }));
  git(repo, 'init', '-b', 'main'); git(repo, 'config', 'user.email', 'test@example.invalid'); git(repo, 'config', 'user.name', 'Test');
  await fs.writeFile(path.join(repo, 'file.txt'), 'base\n'); git(repo, 'add', '.'); git(repo, 'commit', '-m', 'base');
  const task = await Worktrees.prepare(repo, 'mux_hunk_guard');
  await fs.writeFile(path.join(task.path, 'file.txt'), 'proposal\n');
  const proposal = await Worktrees.diff(repo, 'mux_hunk_guard', task);
  const entries = [{ taskId: 'mux_hunk_guard', patch: proposal.patch }];
  await assert.rejects(Worktrees.applySelected(repo, entries, ['stale:0:0']), /stale or no longer available/);
  const originalHunk = Worktrees.parseHunks(proposal.patch, 'mux_hunk_guard')[0].hunks[0].id;
  const changedAtSamePosition = proposal.patch.replace('+proposal', '+different proposal');
  await assert.rejects(Worktrees.applySelected(repo, [{ taskId: 'mux_hunk_guard', patch: changedAtSamePosition }], [originalHunk]), /stale or no longer available/);
  await fs.writeFile(path.join(repo, 'file.txt'), 'local edit\n');
  const hunk = originalHunk;
  await assert.rejects(Worktrees.applySelected(repo, entries, [hunk]), /must be clean/);
});
