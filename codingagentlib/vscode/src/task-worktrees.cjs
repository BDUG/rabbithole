'use strict';

const crypto = require('node:crypto');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const { execFile, execFileSync } = require('node:child_process');
const { promisify } = require('node:util');
const { resolveExecutable } = require('./executable.cjs');
const execFileAsync = promisify(execFile);

const MAX_OUTPUT = 1024 * 1024;
const TIMEOUT = 15000;
const MAX_HUNKS = 200;
const MAX_SELECTED_PATCH = 1024 * 1024;
const MAX_TASK_FILES = 1000;
const MAX_TASK_FILE_SCAN = 5000;
const TASK_FILE_SCAN_CONCURRENCY = 64;
const MAX_TASK_FILE_BYTES = 2 * 1024 * 1024;
const MAX_TASK_SEARCH_QUERY_BYTES = 256;
const MAX_TASK_SEARCH_FILE_BYTES = 256 * 1024;
const MAX_TASK_SEARCH_BYTES = 8 * 1024 * 1024;
const MAX_TASK_SEARCH_RESULTS = 1000;
const NON_GIT_SKIP_DIRS = new Set(['.git', '.hg', '.svn', 'node_modules', 'vendor', 'dist', 'build', 'target', '.next', '.venv', 'venv', '__pycache__']);
const FACTORY_GIT_CONFIG_EXECUTABLES = '^(merge\\..*\\.driver|filter\\..*\\.(clean|smudge|process)|diff\\..*\\.(textconv|command)|diff\\.external|credential(\\..*)?\\.helper|core\\.sshcommand|core\\.askpass|remote\\..*\\.(uploadpack|receivepack|vcs)|url\\..*\\.(insteadof|pushinsteadof))$';

function shellQuote(value) { return "'" + String(value).replace(/'/g, "'\\''") + "'"; }

function factoryGitEnvironment({ allowSshAgent = false } = {}) {
  const systemPath = process.platform === 'win32'
    ? [process.env.SYSTEMROOT && path.join(process.env.SYSTEMROOT, 'System32'), process.env.PATH].filter(Boolean).join(path.delimiter)
    : ['/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin'].join(path.delimiter);
  const env = {
    PATH: systemPath,
    HOME: process.env.HOME || os.homedir(),
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_ATTR_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
    LANG: 'C.UTF-8',
  };
  if (process.platform === 'win32') {
    for (const key of ['SYSTEMROOT', 'WINDIR', 'PATHEXT', 'COMSPEC']) if (process.env[key]) env[key] = process.env[key];
  }
  if (allowSshAgent && process.env.SSH_AUTH_SOCK) env.SSH_AUTH_SOCK = process.env.SSH_AUTH_SOCK;
  return env;
}

async function factoryGit(root, args, { maxBuffer = MAX_OUTPUT, timeout = TIMEOUT, githubCredentialHelper = '', sshPath = '', env: operationEnv = {} } = {}) {
  const cwd = await fs.realpath(root);
  const executable = resolveExecutable('git', process.env);
  if (!operationEnv || typeof operationEnv !== 'object' || Array.isArray(operationEnv)) throw Error('Factory Git operation environment must be a plain allowlisted object.');
  const allowedOperationEnv = new Set(['GIT_INDEX_FILE', 'GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']);
  if (Object.keys(operationEnv).some(key => !allowedOperationEnv.has(key))) throw Error('Factory Git operation environment contains an unsupported variable.');
  if (operationEnv.GIT_INDEX_FILE !== undefined && (typeof operationEnv.GIT_INDEX_FILE !== 'string' || !path.isAbsolute(operationEnv.GIT_INDEX_FILE) || operationEnv.GIT_INDEX_FILE.includes('\0'))) throw Error('Factory Git temporary index path must be absolute.');
  for (const key of ['GIT_AUTHOR_NAME', 'GIT_AUTHOR_EMAIL', 'GIT_COMMITTER_NAME', 'GIT_COMMITTER_EMAIL']) {
    if (operationEnv[key] !== undefined && (typeof operationEnv[key] !== 'string' || operationEnv[key].length > 200 || /[\r\n\0]/.test(operationEnv[key]))) throw Error('Factory Git commit identity is invalid.');
  }
  const env = { ...factoryGitEnvironment({ allowSshAgent: !!sshPath }), ...operationEnv };
  if (sshPath) env.GIT_SSH_COMMAND = `${shellQuote(sshPath)} -F ${shellQuote(os.devNull)} -o BatchMode=yes -o StrictHostKeyChecking=yes`;
  const hooksPath = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-factory-hooks-'));
  if (process.platform !== 'win32') await fs.chmod(hooksPath, 0o700);
  const prefix = ['-c', `core.hooksPath=${hooksPath}`, '-c', 'core.fsmonitor=false', '-c', 'credential.helper='];
  if (githubCredentialHelper) prefix.push('-c', `credential.helper=!${shellQuote(githubCredentialHelper)} auth git-credential`);
  try {
    let unsafeConfig = '';
    try {
      // System and global config are disabled in env; query effective repository config
      // so linked worktrees with extensions.worktreeConfig are covered as well.
      const result = await execFileAsync(executable, ['config', '--includes', '--name-only', '--get-regexp', FACTORY_GIT_CONFIG_EXECUTABLES], {
        cwd, env, timeout, maxBuffer: 64 * 1024, windowsHide: true, encoding: 'utf8',
      });
      unsafeConfig = String(result.stdout || '');
    } catch (error) {
      if (error.code !== 1) throw error;
      unsafeConfig = String(error.stdout || '');
    }
    if (unsafeConfig.trim()) {
      throw Error('Factory Git refuses repository-local settings that can execute host commands or change remote routing. Disable those Git settings before preparing or publishing factory worktrees.');
    }
    const result = await execFileAsync(executable, [...prefix, ...args], {
      cwd, env, timeout, maxBuffer, windowsHide: true, encoding: 'utf8',
    });
    return String(result.stdout || '').replace(/\r?\n$/, '');
  } catch (error) {
    if (String(error.message || '').includes('Factory Git refuses repository-local settings')) throw error;
    const detail = String(error.stderr || error.message || 'Git operation failed').trim().slice(0, 500);
    throw Error('Factory Git operation failed: ' + detail);
  } finally {
    await fs.rm(hooksPath, { recursive: true, force: true });
  }
}

async function factoryGitIndexPack(root, input, { maxBuffer = MAX_OUTPUT, timeout = TIMEOUT } = {}) {
  const cwd = await fs.realpath(root), executable = resolveExecutable('git', process.env);
  const data = Buffer.isBuffer(input) ? input : input instanceof Uint8Array ? Buffer.from(input) : null;
  if (!data || data.length > 64 * 1024 * 1024
    || !Number.isSafeInteger(maxBuffer) || maxBuffer < 1024 || maxBuffer > 32 * 1024 * 1024
    || !Number.isSafeInteger(timeout) || timeout < 1 || timeout > 10 * 60 * 1000) throw Error('Factory Git input operation exceeds its bounded argument, input or timeout policy.');
  const env = factoryGitEnvironment();
  const hooksPath = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-factory-hooks-'));
  if (process.platform !== 'win32') await fs.chmod(hooksPath, 0o700);
  const prefix = ['-c', `core.hooksPath=${hooksPath}`, '-c', 'core.fsmonitor=false', '-c', 'credential.helper='];
  try {
    let unsafeConfig = '';
    try {
      const result = await execFileAsync(executable, ['config', '--includes', '--name-only', '--get-regexp', FACTORY_GIT_CONFIG_EXECUTABLES], {
        cwd, env, timeout, maxBuffer: 64 * 1024, windowsHide: true, encoding: 'utf8',
      });
      unsafeConfig = String(result.stdout || '');
    } catch (error) {
      if (error.code !== 1) throw error;
      unsafeConfig = String(error.stdout || '');
    }
    if (unsafeConfig.trim()) throw Error('Factory Git refuses repository-local settings that can execute host commands or change remote routing.');
    const result = execFileSync(executable, [...prefix, 'index-pack', '--strict', '--stdin', '--fix-thin', '--keep'], {
      cwd, env, timeout, maxBuffer, windowsHide: true, input: data,
    });
    return Buffer.from(result);
  } catch (error) {
    if (String(error.message || '').includes('Factory Git refuses repository-local settings')) throw error;
    const detail = String(error.stderr || error.message || 'Git operation failed').trim().slice(0, 500);
    throw Error('Factory Git input operation failed: ' + detail);
  } finally {
    await fs.rm(hooksPath, { recursive: true, force: true });
  }
}

async function factoryGitRemote(root, args, options = {}) {
  const { remoteName = 'origin', push: pushRemote = false, remoteUrl: expectedRemoteUrl, ...gitOptions } = options;
  if (typeof remoteName !== 'string' || !/^[A-Za-z0-9._/-]{1,200}$/.test(remoteName)) throw Error('Factory Git remote name is invalid.');
  const configuredRemoteUrl = await factoryGit(root, ['remote', 'get-url', ...(pushRemote ? ['--push'] : []), remoteName]);
  if (expectedRemoteUrl !== undefined && expectedRemoteUrl !== configuredRemoteUrl) throw Error('Factory Git remote changed after validation; no network operation was attempted.');
  const remoteUrl = configuredRemoteUrl;
  const sshPath = options.sshPath || (/^(?:ssh:\/\/|git@)/i.test(remoteUrl) ? resolveExecutable('ssh', process.env) : '');
  const operation = args[0];
  const pinnedArgs = [...args];
  if (['fetch', 'ls-remote', 'push'].includes(operation)) {
    const remoteIndex = pinnedArgs.findIndex((value, index) => index > 0 && value === remoteName);
    if (remoteIndex < 0) throw Error(`Factory Git ${operation} must name the validated ${remoteName} remote.`);
    pinnedArgs[remoteIndex] = remoteUrl;
  }
  return factoryGit(root, pinnedArgs, { ...gitOptions, sshPath });
}

function safeId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw Error('Invalid task ID for worktree.');
  return value;
}

async function git(root, args, { maxBuffer = MAX_OUTPUT, env } = {}) {
  const cwd = await fs.realpath(root);
  try {
    const result = await execFileAsync('git', args, { cwd, timeout: TIMEOUT, maxBuffer, windowsHide: true, encoding: 'utf8', ...(env ? { env } : {}) });
    // Git's -z modes return NUL-delimited paths, where leading/trailing spaces
    // are valid filename characters. Remove only the ordinary final line
    // ending used by commands such as rev-parse; never trim path data.
    return String(result.stdout || '').replace(/\r?\n$/, '');
  } catch (error) {
    const detail = String(error.stderr || error.message || 'Git operation failed').trim().slice(0, 500);
    throw Error('Git worktree operation failed: ' + detail);
  }
}

async function repository(root) {
  if (typeof root !== 'string' || !root) throw Error('Choose a filesystem workspace first.');
  const top = await git(root, ['rev-parse', '--show-toplevel']);
  const realTop = await fs.realpath(top);
  const stat = await fs.stat(realTop);
  if (!stat.isDirectory()) throw Error('Git repository root is not a directory.');
  return realTop;
}

async function ignorePrivateRuntimeState(root) {
  const repo = await repository(root), common = await git(repo, ['rev-parse', '--git-common-dir']);
  const commonDir = await fs.realpath(path.resolve(repo, common));
  const infoDir = path.join(commonDir, 'info'), excludeFile = path.join(infoDir, 'exclude');
  const infoStat = await fs.lstat(infoDir);
  if (!infoStat.isDirectory() || infoStat.isSymbolicLink()) throw Error('Git common info directory must be a real directory.');
  let contents = '';
  try {
    const stat = await fs.lstat(excludeFile);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 1024 * 1024) throw Error('Git exclude file must be a regular file smaller than 1 MiB.');
    contents = await fs.readFile(excludeFile, 'utf8');
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const pattern = '/.codingagentlib-rust/';
  if (contents.split(/\r?\n/).some(line => line.trim() === pattern)) return { file: excludeFile, pattern, added: false };
  const handle = await fs.open(excludeFile, 'a', 0o600);
  try {
    await handle.writeFile((contents && !contents.endsWith('\n') ? '\n' : '') + pattern + '\n', 'utf8');
    if (process.platform !== 'win32') await handle.chmod(0o600);
  } finally { await handle.close(); }
  return { file: excludeFile, pattern, added: true };
}

async function privateRuntimeFiles(root) {
  const stateRoot = path.join(await fs.realpath(root), '.codingagentlib-rust');
  let state;
  try { state = await fs.lstat(stateRoot); }
  catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  if (state.isSymbolicLink() || !state.isDirectory()) throw Error('RabbitHole private runtime state must be a real directory before closing a task worktree.');
  const pending = [stateRoot], found = [];
  let inspected = 0;
  while (pending.length) {
    const directory = pending.pop();
    for (const entry of await fs.readdir(directory, { withFileTypes: true })) {
      if (++inspected > 5000) throw Error('RabbitHole private runtime state exceeds the close inspection limit; preserve it before closing this worktree.');
      const absolute = path.join(directory, entry.name), relative = path.relative(stateRoot, absolute);
      const stat = await fs.lstat(absolute);
      if (stat.isSymbolicLink()) throw Error('RabbitHole private runtime state contains a symlink; inspect it before closing this worktree.');
      if (stat.isDirectory()) pending.push(absolute);
      else if (stat.isFile() && relative !== 'lock') found.push(relative.split(path.sep).join('/'));
      else throw Error('RabbitHole private runtime state contains a non-regular file; inspect it before closing this worktree.');
    }
  }
  return found;
}

function worktreePath(repo, id) {
  const canonicalRepo = canonicalRepositoryPath(repo);
  const digest = crypto.createHash('sha256').update(canonicalRepo).digest('hex').slice(0, 16);
  return path.join(path.dirname(canonicalRepo), '.rabbithole-worktrees', digest, safeId(id));
}

function factoryCandidatePath(repo, id) {
  const canonicalRepo = canonicalRepositoryPath(repo);
  const digest = crypto.createHash('sha256').update(canonicalRepo).digest('hex').slice(0, 16);
  return path.join(path.dirname(canonicalRepo), '.rabbithole-factory', digest, safeId(id));
}

function canonicalRepositoryPath(repo) {
  const absolute = path.resolve(repo);
  try { return fsSync.realpathSync.native(absolute); }
  catch (error) {
    if (error.code === 'ENOENT') return absolute;
    throw error;
  }
}

async function prepareFactoryCandidate(root, id, baseCommit) {
  const repo = await repository(root), target = factoryCandidatePath(repo, id), branch = 'rabbithole-factory/' + safeId(id);
  if (typeof baseCommit !== 'string' || !/^[a-f0-9]{40,64}$/i.test(baseCommit)) throw Error('Factory candidate needs a pinned Git commit SHA.');
  await factoryGit(repo, ['check-ref-format', '--branch', branch]);
  const resolved = await factoryGit(repo, ['rev-parse', '--verify', `${baseCommit}^{commit}`]);
  if (resolved !== baseCommit) throw Error('Factory base commit did not resolve to the pinned commit.');
  await ensureSafeDestination(repo, target);
  await factoryGit(repo, ['worktree', 'add', '-b', branch, target, baseCommit]);
  return { repo, path: target, branch, baseCommit, status: 'ready', createdAt: Date.now() };
}

async function inspectFactoryCandidate(root, id, metadata) {
  const repo = await repository(root), target = factoryCandidatePath(repo, id);
  if (!metadata || (metadata.path && path.resolve(metadata.path) !== target)
    || (metadata.branch && metadata.branch !== 'rabbithole-factory/' + safeId(id))) throw Error('Factory candidate metadata does not match the derived run path.');
  const actual = await fs.realpath(target).catch(() => '');
  if (!actual) throw Error('Factory candidate is missing or resolves outside its expected parent: ' + target);
  const registered = (await factoryGit(repo, ['worktree', 'list', '--porcelain'])).split('\n').some(line => line === 'worktree ' + actual);
  if (!registered) throw Error('Factory candidate path is not a registered Git worktree.');
  const branch = await factoryGit(actual, ['branch', '--show-current']);
  const head = await factoryGit(actual, ['rev-parse', 'HEAD']);
  if (branch !== 'rabbithole-factory/' + safeId(id)) throw Error('Factory candidate branch changed unexpectedly.');
  const porcelain = await factoryGit(actual, ['status', '--porcelain=v1', '--untracked-files=all', '-z']);
  const paths = metadata.baseCommit ? await factoryGit(actual, ['diff', '--name-only', '--no-renames', '-z', metadata.baseCommit, head]) : '';
  return { repo, path: actual, branch, head, dirty: !!porcelain, status: porcelain.split('\0').filter(Boolean).slice(0, 200), changedPaths: paths.split('\0').filter(Boolean) };
}

async function mergeCommitIntoFactoryCandidate(root, id, metadata, commit) {
  if (typeof commit !== 'string' || !/^[a-f0-9]{40,64}$/i.test(commit)) throw Error('Factory integration needs an exact task commit SHA.');
  const info = await inspectFactoryCandidate(root, id, metadata);
  if (info.dirty) throw Error('Resolve and commit the current factory candidate before integrating another task.');
  const resolved = await factoryGit(info.repo, ['rev-parse', '--verify', `${commit}^{commit}`]);
  if (resolved !== commit) throw Error('Task candidate commit did not resolve to the pinned SHA.');
  try { await factoryGit(info.path, ['merge', '--no-edit', '--no-ff', commit]); }
  catch (error) {
    const state = await factoryGit(info.path, ['status', '--porcelain=v1', '--untracked-files=all', '-z']).catch(() => '');
    if (state) throw Error('Factory integration stopped on a merge conflict. The candidate worktree and conflict state were preserved for human resolution.');
    throw error;
  }
  return inspectFactoryCandidate(root, id, metadata);
}

function cliStagePath(repo, id) {
  const canonicalRepo = canonicalRepositoryPath(repo);
  const digest = crypto.createHash('sha256').update(canonicalRepo).digest('hex').slice(0, 16);
  return path.join(path.dirname(canonicalRepo), '.rabbithole-cli-stages', digest, safeId(id));
}

async function cliStagePathForTask(root, id) { return cliStagePath(await repository(root), id); }

async function prepareCliStage(root, id) {
  const repo = await repository(root), target = cliStagePath(repo, id), head = await git(root, ['rev-parse', 'HEAD']);
  await ensureSafeDestination(repo, target);
  await git(repo, ['worktree', 'add', '--detach', target, head]);
  try {
    // Keep the task worktree's exact file view while giving the CLI an isolated
    // Git worktree. The database mirror will commit its changed files before
    // they are pulled back into the task worktree.
    const entries = await fs.readdir(target, { withFileTypes: true });
    for (const entry of entries) if (entry.name !== '.git') await fs.rm(path.join(target, entry.name), { recursive: true, force: true });
    const privateRoots = new Set(['.git', '.codingagentlib', '.codingagentlib-rust']);
    await fs.cp(root, target, {
      recursive: true,
      force: true,
      dereference: false,
      filter: async source => {
        const relative = path.relative(root, source);
        if (!relative) return true;
        if (relative.split(path.sep).some(part => privateRoots.has(part))) return false;
        const stat = await fs.lstat(source).catch(() => null);
        return !!stat && !stat.isSymbolicLink();
      },
    });
    return { repo, path: target };
  } catch (error) {
    await git(repo, ['worktree', 'remove', '--force', target]).catch(async () => { await fs.rm(target, { recursive: true, force: true }); });
    throw error;
  }
}

async function removeCliStage(repo, stagePath) {
  const expected = cliStagePath(await repository(repo), path.basename(stagePath));
  if (path.resolve(stagePath) !== path.resolve(expected)) throw Error('Refusing to remove a CLI stage outside its derived task path.');
  await git(repo, ['worktree', 'remove', '--force', stagePath]).catch(async () => { await fs.rm(stagePath, { recursive: true, force: true }); });
}

async function ensureSafeDestination(repo, target) {
  const parent = path.dirname(target);
  await fs.mkdir(parent, { recursive: true });
  const realParent = await fs.realpath(parent);
  if (realParent !== parent) throw Error('Worktree directory parent resolves through a symlink.');
  const rel = path.relative(path.dirname(repo), target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw Error('Worktree path is outside its expected parent.');
  try { await fs.lstat(target); throw Error('A worktree destination already exists. Inspect it before retrying.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function prepare(root, id, { allowDirtyBase = false, baseCommit: requestedBaseCommit } = {}) {
  const repo = await repository(root), target = worktreePath(repo, id);
  const status = await git(repo, ['status', '--porcelain=v1', '-z']);
  const currentHead = await git(repo, ['rev-parse', 'HEAD']);
  let head = currentHead;
  if (requestedBaseCommit !== undefined) {
    if (typeof requestedBaseCommit !== 'string' || !/^[a-f0-9]{40,64}$/i.test(requestedBaseCommit)) throw Error('Pinned task base commit must be a Git commit SHA.');
    head = await git(repo, ['rev-parse', '--verify', `${requestedBaseCommit}^{commit}`]);
    if (head.toLowerCase() !== requestedBaseCommit.toLowerCase()) throw Error('Pinned task base commit did not resolve to the requested commit.');
  }
  const branch = 'rabbithole/' + safeId(id);
  await git(repo, ['check-ref-format', '--branch', branch]);
  if (status && !allowDirtyBase) { const error = Error('The base workspace has uncommitted changes. Confirm creating the task worktree from committed HEAD without those changes.'); error.code = 'dirty_base'; throw error; }
  await ensureSafeDestination(repo, target);
  await git(repo, ['worktree', 'add', '-b', branch, target, head]);
  return { repo, path: target, branch, baseCommit: head, baseBranch: await git(repo, ['branch', '--show-current']), baseSource: 'head', baseChangesExcluded: !!status, status: 'ready', createdAt: Date.now() };
}

async function prepareFromOrigin(root, id, { allowDirtyBase = false } = {}) {
  const repo = await repository(root), target = worktreePath(repo, id);
  const status = await git(repo, ['status', '--porcelain=v1', '-z']);
  if (status && !allowDirtyBase) { const error = Error('The base workspace has uncommitted changes. Confirm creating the task worktree from origin without those changes.'); error.code = 'dirty_base'; throw error; }
  const branch = 'rabbithole/' + safeId(id);
  await git(repo, ['check-ref-format', '--branch', branch]);
  const nonInteractiveEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' };
  const remoteHead = await git(repo, ['-c', 'credential.interactive=never', 'ls-remote', '--symref', '--exit-code', 'origin', 'HEAD'], { env: nonInteractiveEnv });
  const defaultBranch = remoteHead.match(/^ref: refs\/heads\/([^\t\r\n]+)\tHEAD(?:\r?\n|$)/m)?.[1];
  if (!defaultBranch) throw Error('Could not resolve origin\'s default branch. Check that origin publishes HEAD and try again.');
  await git(repo, ['check-ref-format', 'refs/heads/' + defaultBranch]);
  const remoteRef = `refs/remotes/origin/${defaultBranch}`;
  await git(repo, ['-c', 'credential.interactive=never', 'fetch', '--no-tags', '--no-recurse-submodules', 'origin', `refs/heads/${defaultBranch}:${remoteRef}`], {
    env: nonInteractiveEnv,
  });
  const baseCommit = await git(repo, ['rev-parse', '--verify', `${remoteRef}^{commit}`]);
  if (!/^[a-f0-9]{40,64}$/i.test(baseCommit)) throw Error('Origin returned an invalid starting commit.');
  await ensureSafeDestination(repo, target);
  await git(repo, ['worktree', 'add', '-b', branch, target, baseCommit]);
  return { repo, path: target, branch, baseCommit, baseBranch: `origin/${defaultBranch}`, baseSource: 'origin', baseChangesExcluded: !!status, status: 'ready', createdAt: Date.now() };
}

async function prepareAtCommit(root, id, baseCommit, baseBranch, { factorySafe = false } = {}) {
  const repo = await repository(root), target = worktreePath(repo, id), branch = 'rabbithole/' + safeId(id);
  const runGit = factorySafe ? factoryGit : git;
  if (typeof baseCommit !== 'string' || !/^[a-f0-9]{40,64}$/i.test(baseCommit)) throw Error('Task worktree needs an exact base commit SHA.');
  if (typeof baseBranch !== 'string' || !/^[A-Za-z0-9._/-]+$/.test(baseBranch) || baseBranch.startsWith('-') || baseBranch.includes('..') || baseBranch.endsWith('/') || baseBranch.includes('//')) throw Error('Task worktree needs a valid origin base branch name.');
  await runGit(repo, ['check-ref-format', '--branch', branch]);
  const resolved = await runGit(repo, ['rev-parse', '--verify', `${baseCommit}^{commit}`]);
  if (resolved !== baseCommit) throw Error('Pinned task base commit did not resolve to the requested commit.');
  await ensureSafeDestination(repo, target);
  await runGit(repo, ['worktree', 'add', '-b', branch, target, baseCommit]);
  return { repo, path: target, branch, baseCommit, baseBranch: `origin/${baseBranch}`, baseSource: 'origin', baseChangesExcluded: false, status: 'ready', createdAt: Date.now() };
}

async function prepareFromPullRequest(root, id, pullRequestNumber, { allowDirtyBase = false } = {}) {
  if (!Number.isSafeInteger(pullRequestNumber) || pullRequestNumber < 1 || pullRequestNumber > 1_000_000) throw Error('Pull request number must be an integer from 1 to 1,000,000.');
  const repo = await repository(root), target = worktreePath(repo, id);
  const status = await git(repo, ['status', '--porcelain=v1', '-z']);
  if (status && !allowDirtyBase) { const error = Error('The base workspace has uncommitted changes. Confirm creating the task worktree from the pull request without those changes.'); error.code = 'dirty_base'; throw error; }
  const branch = 'rabbithole/' + safeId(id);
  await git(repo, ['check-ref-format', '--branch', branch]);
  const nonInteractiveEnv = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never' };
  const remoteRef = `refs/rabbithole/pull/${pullRequestNumber}`;
  await git(repo, ['-c', 'credential.interactive=never', 'fetch', '--no-tags', '--no-recurse-submodules', 'origin', `+refs/pull/${pullRequestNumber}/head:${remoteRef}`], { env: nonInteractiveEnv });
  const baseCommit = await git(repo, ['rev-parse', '--verify', `${remoteRef}^{commit}`]);
  if (!/^[a-f0-9]{40,64}$/i.test(baseCommit)) throw Error('Origin returned an invalid pull request starting commit.');
  await ensureSafeDestination(repo, target);
  await git(repo, ['worktree', 'add', '-b', branch, target, baseCommit]);
  return { repo, path: target, branch, baseCommit, baseBranch: `origin/pull/${pullRequestNumber}/head`, baseSource: 'pull-request', pullRequestNumber, baseChangesExcluded: !!status, status: 'ready', createdAt: Date.now() };
}

async function inspect(root, id, metadata, { factorySafe = false } = {}) {
  const repo = await repository(root), target = worktreePath(repo, id);
  const runGit = metadata?.factoryRunId || factorySafe ? factoryGit : git;
  if (!metadata || metadata.path && path.resolve(metadata.path) !== target) throw Error('Task worktree metadata does not match the derived path.');
  const actual = await fs.realpath(target).catch(() => '');
  if (!actual) throw Error('Task worktree is missing or resolves outside its expected parent: ' + target);
  const registered = (await runGit(repo, ['worktree', 'list', '--porcelain'])).split('\n').some((line) => line === 'worktree ' + actual);
  if (!registered) throw Error('Task path is not a registered Git worktree.');
  const branch = await runGit(target, ['branch', '--show-current']);
  if (branch !== 'rabbithole/' + safeId(id) || (metadata.branch && metadata.branch !== branch)) throw Error('Task worktree branch changed unexpectedly.');
  const head = await runGit(target, ['rev-parse', 'HEAD']);
  const porcelain = await runGit(target, ['status', '--porcelain=v1', '--untracked-files=all', '-z']);
  const status = porcelain.split('\0').filter(Boolean).slice(0, 200).map((line) => line.slice(0, 500));
  const diff = await runGit(target, ['diff', '--stat', '--no-ext-diff']);
  const changes = await runGit(target, ['diff', '--name-only', '--no-renames', '--no-ext-diff', '-z']);
  const commits = Number(await runGit(repo, ['rev-list', '--count', `${metadata.baseCommit}..${branch}`]));
  return { path: actual, branch, head, dirty: status.length > 0, status, diffStat: diff.slice(0, 20000), changedPaths: changes.split('\0').filter(Boolean).slice(0, 200), commits: Number.isSafeInteger(commits) ? commits : 0 };
}

async function diff(root, id, metadata, { factorySafe = false } = {}) {
  const info = await inspect(root, id, metadata, { factorySafe });
  const target = info.path;
  const runGit = metadata?.factoryRunId || factorySafe ? factoryGit : git;
  const noTextconv = metadata?.factoryRunId || factorySafe ? ['--no-textconv'] : [];
  const patch = await runGit(target, ['diff', '--no-ext-diff', '--no-color', ...noTextconv, '--', '.'], { maxBuffer: 2 * MAX_OUTPUT });
  const committed = await runGit(target, ['diff', '--no-ext-diff', '--no-color', ...noTextconv, `${metadata.baseCommit}..HEAD`, '--', '.'], { maxBuffer: 2 * MAX_OUTPUT });
  return { ...info, patch: (committed + (patch ? '\n' + patch : '')).slice(0, MAX_OUTPUT), truncated: Buffer.byteLength(committed + patch) > MAX_OUTPUT };
}

async function changedPaths(root, id, metadata, { factorySafe = false } = {}) {
  const info = await inspect(root, id, metadata, { factorySafe });
  if (info.dirty) throw Error('Commit or preserve all worktree changes before checking candidate paths.');
  const runGit = metadata?.factoryRunId || factorySafe ? factoryGit : git;
  const output = await runGit(info.path, ['diff', '--name-only', '--no-renames', '-z', '--no-ext-diff', `${metadata.baseCommit}..HEAD`, '--']);
  return output.split('\0').filter(Boolean);
}

async function workingPaths(root, id, metadata, { factorySafe = false } = {}) {
  const info = await inspect(root, id, metadata, { factorySafe });
  const runGit = metadata?.factoryRunId || factorySafe ? factoryGit : git;
  const committed = await runGit(info.path, ['diff', '--name-only', '--no-renames', '-z', '--no-ext-diff', `${metadata.baseCommit}..HEAD`, '--']);
  const status = await runGit(info.path, ['status', '--porcelain=v1', '-z', '--untracked-files=all']);
  const paths = new Set(committed.split('\0').filter(Boolean));
  const rows = status.split('\0');
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index];
    if (row.length < 4 || row[2] !== ' ') continue;
    const code = row.slice(0, 2), relative = row.slice(3);
    if (relative) paths.add(relative);
    if (/[RC]/.test(code) && rows[index + 1]) paths.add(rows[++index]);
  }
  return [...paths];
}

function safeRelativeFile(value) {
  if (typeof value !== 'string' || !value || value.length > 1000 || value.startsWith('/') || value.includes('\\') || /[\u0000-\u001f\u007f]/.test(value)) throw Error('Invalid task file path.');
  const parts = value.split('/');
  if (parts.some((part) => !part || part === '.' || part === '..')) throw Error('Invalid task file path.');
  return parts;
}

async function regularFilePathWithoutSymlinks(root, parts) {
  let current = root;
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index]);
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink() || (index === parts.length - 1 ? !stat.isFile() : !stat.isDirectory())) return null;
    if (index === parts.length - 1) return { path: current, stat };
  }
  return null;
}

function quoteDiffPath(value) {
  const bytes = Buffer.from(value, 'utf8');
  if ([...bytes].every((byte) => byte > 0x20 && byte < 0x7f && byte !== 0x22 && byte !== 0x5c)) return value;
  let encoded = '"';
  for (const byte of bytes) {
    if (byte === 0x22 || byte === 0x5c) encoded += '\\' + String.fromCharCode(byte);
    else if (byte === 0x09) encoded += '\\t';
    else if (byte === 0x0a) encoded += '\\n';
    else if (byte === 0x0d) encoded += '\\r';
    else if (byte < 0x20 || byte >= 0x7f) encoded += '\\' + byte.toString(8).padStart(3, '0');
    else encoded += String.fromCharCode(byte);
  }
  return encoded + '"';
}

async function listFilesFromInfo(info) {
  const output = await git(info.path, ['ls-files', '--cached', '--others', '--exclude-standard', '-z'], { maxBuffer: MAX_OUTPUT });
  const candidates = output.split('\0').filter(Boolean);
  const files = [], scanCount = Math.min(candidates.length, MAX_TASK_FILE_SCAN);
  let scanned = 0, truncated = candidates.length > scanCount;
  for (let start = 0; start < scanCount && files.length < MAX_TASK_FILES; start += TASK_FILE_SCAN_CONCURRENCY) {
    const batch = candidates.slice(start, Math.min(start + TASK_FILE_SCAN_CONCURRENCY, scanCount));
    const rows = await Promise.all(batch.map(async (value) => {
      let parts;
      try { parts = safeRelativeFile(value); } catch { return null; }
      const absolute = path.resolve(info.path, ...parts);
      if (!absolute.startsWith(info.path + path.sep)) return null;
      try {
        const stat = await fs.lstat(absolute);
        return stat.isFile() && !stat.isSymbolicLink() ? { path: value, size: stat.size } : null;
      } catch { return null; /* Deleted files can remain in the index until Git updates it. */ }
    }));
    scanned += batch.length;
    for (let index = 0; index < rows.length; index++) {
      if (rows[index]) files.push(rows[index]);
      if (files.length >= MAX_TASK_FILES) {
        if (index + 1 < rows.length || scanned < candidates.length) truncated = true;
        break;
      }
    }
  }
  if (scanned < candidates.length) truncated = true;
  return { files, truncated };
}

async function listFilesFromDirectory(root) {
  const files = [];
  const queue = [''];
  let scanned = 0, truncated = false;
  while (queue.length && scanned < MAX_TASK_FILE_SCAN && files.length < MAX_TASK_FILES) {
    const relativeDir = queue.shift();
    let entries;
    try { entries = await fs.readdir(path.join(root, relativeDir), { withFileTypes: true }); }
    catch { truncated = true; continue; }
    entries.sort((a, b) => a.name.localeCompare(b.name, 'en'));
    for (const entry of entries) {
      if (scanned >= MAX_TASK_FILE_SCAN || files.length >= MAX_TASK_FILES) { truncated = true; break; }
      scanned++;
      if (!entry.name || entry.name === '.' || entry.name === '..' || /[\\\u0000-\u001f\u007f]/.test(entry.name)) continue;
      const relative = relativeDir ? relativeDir + '/' + entry.name : entry.name;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        if (!NON_GIT_SKIP_DIRS.has(entry.name.toLowerCase())) queue.push(relative);
      } else if (entry.isFile()) {
        try { const stat = await fs.lstat(path.join(root, ...relative.split('/'))); if (stat.isFile() && !stat.isSymbolicLink()) files.push({ path: relative, size: stat.size }); }
        catch { truncated = true; }
      }
    }
  }
  if (queue.length || scanned >= MAX_TASK_FILE_SCAN) truncated = true;
  return { files, truncated };
}

async function workspaceRoot(root) {
  if (typeof root !== 'string' || !root) throw Error('Choose a filesystem workspace first.');
  const actual = await fs.realpath(root);
  if (!(await fs.stat(actual)).isDirectory()) throw Error('Workspace root is not a directory.');
  try { return await repository(actual); }
  catch (error) {
    if (!String(error.message).includes('Git worktree operation failed')) throw error;
    return actual;
  }
}

async function listFiles(root, id, metadata) {
  return listFilesFromInfo(await inspect(root, id, metadata));
}

async function listWorkspaceFiles(root) {
  const actual = await workspaceRoot(root);
  try { return await listFilesFromInfo({ path: await repository(actual) }); }
  catch (error) {
    if (!String(error.message).includes('Git worktree operation failed')) throw error;
    return listFilesFromDirectory(actual);
  }
}

async function resolveTaskFile(root, id, metadata, relativePath) {
  const parts = safeRelativeFile(relativePath);
  const info = await inspect(root, id, metadata);
  const absolute = path.resolve(info.path, ...parts);
  const resolved = await fs.realpath(absolute).catch(() => '');
  const rel = resolved ? path.relative(info.path, resolved) : '';
  if (!resolved || !rel || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw Error('Task file is missing or resolves outside its worktree.');
  const linkStat = await fs.lstat(absolute);
  const stat = await fs.stat(resolved);
  if (linkStat.isSymbolicLink() || !stat.isFile()) throw Error('Only regular task files can be opened.');
  if (stat.size > MAX_TASK_FILE_BYTES) throw Error('Task file exceeds the 2 MiB editor preview limit.');
  return { path: resolved, relativePath: rel.split(path.sep).join('/'), size: stat.size };
}

async function resolveWorkspaceFile(root, relativePath) {
  const parts = safeRelativeFile(relativePath);
  const repo = await workspaceRoot(root);
  const safeFile = await regularFilePathWithoutSymlinks(repo, parts);
  if (!safeFile) throw Error('Workspace file is missing, not regular, or resolves through a symlink.');
  const resolved = await fs.realpath(safeFile.path).catch(() => '');
  const relative = resolved ? path.relative(repo, resolved) : '';
  if (!resolved || !relative || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw Error('Workspace file is missing or resolves outside the repository.');
  const linkStat = await fs.lstat(safeFile.path);
  const stat = await fs.stat(resolved);
  if (linkStat.isSymbolicLink() || !stat.isFile()) throw Error('Only regular workspace files can be opened.');
  if (stat.size > MAX_TASK_FILE_BYTES) throw Error('Workspace file exceeds the 2 MiB editor preview limit.');
  return { path: resolved, relativePath: relative.split(path.sep).join('/'), size: stat.size };
}

async function searchTaskFilesFromInfo(info, rawQuery) {
  if (typeof rawQuery !== 'string' || Buffer.byteLength(rawQuery, 'utf8') > MAX_TASK_SEARCH_QUERY_BYTES || /[\u0000-\u001f\u007f]/.test(rawQuery)) throw Error('Search text must be 1–256 UTF-8 bytes without control characters.');
  const query = rawQuery.trim();
  if (!query) throw Error('Enter text to search for.');
  const queryFolded = query.toLocaleLowerCase('en-US');
  const listed = info.prelisted || await listFilesFromInfo(info);
  const matches = [];
  let bytesScanned = 0, filesScanned = 0, skippedFiles = 0;
  let truncated = listed.truncated, resultLimitReached = false;
  const noFollow = require('node:fs').constants.O_NOFOLLOW || 0;
  for (const file of listed.files) {
    if (matches.length >= MAX_TASK_SEARCH_RESULTS) { truncated = true; resultLimitReached = true; break; }
    if (file.size > MAX_TASK_SEARCH_FILE_BYTES || bytesScanned + file.size > MAX_TASK_SEARCH_BYTES) {
      skippedFiles++;
      truncated = true;
      continue;
    }
    const parts = safeRelativeFile(file.path);
    const absolute = path.resolve(info.path, ...parts);
    if (!absolute.startsWith(info.path + path.sep)) { skippedFiles++; truncated = true; continue; }
    let handle;
    try {
      const safeFile = await regularFilePathWithoutSymlinks(info.path, parts);
      const before = safeFile?.stat;
      if (!safeFile || safeFile.path !== absolute || before.size !== file.size) { skippedFiles++; truncated = true; continue; }
      handle = await fs.open(absolute, require('node:fs').constants.O_RDONLY | noFollow);
      const opened = await handle.stat();
      if (!opened.isFile() || opened.size !== before.size || (before.ino && opened.ino && before.ino !== opened.ino)) { skippedFiles++; truncated = true; continue; }
      if (opened.size > MAX_TASK_SEARCH_FILE_BYTES) { skippedFiles++; truncated = true; continue; }
      const real = await fs.realpath(absolute);
      const relative = path.relative(info.path, real);
      if (!relative || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) { skippedFiles++; truncated = true; continue; }
      const remaining = MAX_TASK_SEARCH_BYTES - bytesScanned;
      if (remaining <= 0) { truncated = true; break; }
      const buffer = Buffer.alloc(Math.min(opened.size, MAX_TASK_SEARCH_FILE_BYTES, remaining));
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, 0);
      bytesScanned += bytesRead;
      filesScanned++;
      const contents = buffer.subarray(0, bytesRead);
      const after = await handle.stat();
      if (buffer.length < opened.size || bytesRead < opened.size || after.size !== opened.size || after.mtimeMs !== opened.mtimeMs || after.ctimeMs !== opened.ctimeMs) { skippedFiles++; truncated = true; continue; }
      if (contents.includes(0)) { skippedFiles++; truncated = true; continue; }
      const text = contents.toString('utf8');
      if (!Buffer.from(text, 'utf8').equals(contents)) { skippedFiles++; truncated = true; continue; }
      const lines = text.split('\n');
      for (let index = 0; index < lines.length; index++) {
        const line = lines[index].replace(/\r$/, ''), folded = line.toLocaleLowerCase('en-US');
        const offset = folded.indexOf(queryFolded);
        if (offset < 0) continue;
        const center = Math.max(0, offset - 120);
        const snippet = line.slice(center, center + 360);
        matches.push({ path: file.path, line: index + 1, snippet: (center ? '…' : '') + snippet + (center + 360 < line.length ? '…' : '') });
        if (matches.length >= MAX_TASK_SEARCH_RESULTS) { truncated = true; resultLimitReached = true; break; }
      }
    } catch { skippedFiles++; truncated = true; }
    finally { await handle?.close().catch(() => {}); }
  }
  return { query, matches, filesScanned, bytesScanned, skippedFiles, truncated, resultLimitReached, limits: { files: Math.min(listed.files.length, MAX_TASK_FILES), bytes: MAX_TASK_SEARCH_BYTES, results: MAX_TASK_SEARCH_RESULTS } };
}

async function searchTaskFiles(root, id, metadata, rawQuery) {
  return searchTaskFilesFromInfo(await inspect(root, id, metadata), rawQuery);
}

async function searchWorkspaceFiles(root, rawQuery) {
  const actual = await workspaceRoot(root);
  let listed;
  try { await repository(actual); listed = { path: actual }; }
  catch (error) {
    if (!String(error.message).includes('Git worktree operation failed')) throw error;
    listed = { path: actual, prelisted: await listFilesFromDirectory(actual) };
  }
  return searchTaskFilesFromInfo(listed, rawQuery);
}

function parseHunks(patch, taskId) {
  if (typeof patch !== 'string' || Buffer.byteLength(patch, 'utf8') > MAX_OUTPUT) throw Error('Task diff exceeds the review limit.');
  const files = [];
  let current = null, hunk = null;
  const flushHunk = () => {
    if (hunk && current) {
      const digest = crypto.createHash('sha256').update(current.path + '\0' + hunk.lines.join('\n')).digest('hex').slice(0, 20);
      hunk.id = taskId + ':' + files.length + ':' + current.hunks.length + ':' + digest;
      current.hunks.push(hunk); hunk = null;
    }
  };
  const flushFile = () => { flushHunk(); if (current) { files.push(current); current = null; } };
  const parseDiffPaths = (line) => {
    const body = line.slice('diff --git '.length).replace(/\n$/, '');
    // Git leaves spaces unquoted in diff --git headers, so parse the separator
    // by matching the identical a/ and b/ paths instead of splitting on spaces.
    if (body.startsWith('a/')) {
      const candidates = [];
      let at = body.indexOf(' b/');
      while (at >= 0) {
        const oldPath = body.slice(0, at), newPath = body.slice(at + 1);
        if (oldPath.slice(2) === newPath.slice(2)) candidates.push([oldPath, newPath]);
        at = body.indexOf(' b/', at + 1);
      }
      if (candidates.length === 1) return candidates[0];
      throw Error('Task diff contains an ambiguous or unsupported path.');
    }
    const tokens = [];
    let index = 0;
    while (index < body.length && tokens.length < 2) {
      while (body[index] === ' ') index++;
      if (index >= body.length) break;
      let token = '';
      if (body[index] === '"') {
        index++;
        let closed = false;
        const bytes = [];
        while (index < body.length) {
          const char = body[index++];
          if (char === '"') { closed = true; break; }
          if (char === '\\') {
            const escaped = body[index++];
            if (escaped === 't') bytes.push(Buffer.from([9]));
            else if (escaped === 'n') bytes.push(Buffer.from([10]));
            else if (escaped === 'r') bytes.push(Buffer.from([13]));
            else if (escaped === 'b') bytes.push(Buffer.from([8]));
            else if (escaped === 'f') bytes.push(Buffer.from([12]));
            else if (escaped === 'v') bytes.push(Buffer.from([11]));
            else if (escaped === '"' || escaped === '\\') bytes.push(Buffer.from(escaped));
            else if (/[0-7]/.test(escaped || '')) {
              let octal = escaped;
              for (let count = 0; count < 2 && /[0-7]/.test(body[index] || ''); count++) octal += body[index++];
              bytes.push(Buffer.from([parseInt(octal, 8)]));
            } else throw Error('Task diff contains an unsupported quoted path escape.');
          } else {
            let raw = char;
            if (char >= '\ud800' && char <= '\udbff' && body[index] >= '\udc00' && body[index] <= '\udfff') raw += body[index++];
            bytes.push(Buffer.from(raw, 'utf8'));
          }
        }
        if (!closed) throw Error('Task diff contains an unterminated quoted path.');
        const decoded = Buffer.concat(bytes).toString('utf8');
        if (!Buffer.from(decoded, 'utf8').equals(Buffer.concat(bytes))) throw Error('Task diff path is not valid UTF-8.');
        token = decoded;
      } else {
        const start = index;
        while (index < body.length && body[index] !== ' ') index++;
        token = body.slice(start, index);
      }
      tokens.push(token);
    }
    if (tokens.length !== 2 || body.slice(index).trim()) throw Error('Task diff contains an unsafe or unsupported path.');
    return tokens;
  };
  for (const line of patch.split(/(?<=\n)/)) {
    if (line.startsWith('diff --git ')) {
      flushFile();
      const [oldPath, newPath] = parseDiffPaths(line);
      if (!oldPath.startsWith('a/') || !newPath.startsWith('b/')) throw Error('Task diff contains an unsafe or unsupported path.');
      const relativePath = oldPath.slice(2);
      if (relativePath !== newPath.slice(2) || !relativePath || relativePath.startsWith('/') || /[\\\u0000-\u001f\u007f]/.test(relativePath) || relativePath.split('/').includes('..')) throw Error('Task diff contains an unsafe or unsupported path.');
      current = { path: relativePath, hunks: [] };
    } else if (line.startsWith('@@ ')) {
      if (!current) throw Error('Malformed task diff hunk.');
      flushHunk();
      const header = line.trimEnd();
      hunk = { id: '', header, lines: [header] };
    } else if (hunk) hunk.lines.push(line.replace(/\n$/, ''));
    else if (current && (line.startsWith('--- ') || line.startsWith('+++ ') || line.startsWith('index ') || line.startsWith('new file mode ') || line.startsWith('deleted file mode ') || line.startsWith('old mode ') || line.startsWith('new mode ') || line.startsWith('rename '))) {
      current.metadata ||= []; current.metadata.push(line.replace(/\n$/, ''));
    }
  }
  flushFile();
  const total = files.reduce((count, file) => count + file.hunks.length, 0);
  if (total > MAX_HUNKS) throw Error('Task diff exceeds the ' + MAX_HUNKS + ' hunk review limit.');
  return files;
}

function selectPatch(entries, selection) {
  if (!Array.isArray(selection) || !selection.length || selection.length > MAX_HUNKS) throw Error('Select between 1 and ' + MAX_HUNKS + ' diff hunks.');
  const wanted = new Set(selection);
  if (wanted.size !== selection.length || [...wanted].some((id) => typeof id !== 'string')) throw Error('Invalid diff hunk selection.');
  const patch = [];
  for (const entry of entries) {
    const files = parseHunks(entry.patch, entry.taskId);
    for (const file of files) {
      const hunks = file.hunks.filter((item) => wanted.delete(item.id));
      if (!hunks.length) continue;
      if (file.metadata?.some((line) => /^(?:new file mode|deleted file mode|old mode|new mode|rename )/.test(line))) throw Error('Selected hunks include a file operation that cannot be safely adopted as a partial patch.');
      patch.push(['diff --git ' + quoteDiffPath('a/' + file.path) + ' ' + quoteDiffPath('b/' + file.path), ...(file.metadata || []), ...hunks.flatMap((item) => item.lines)].join('\n'));
    }
  }
  if (wanted.size) throw Error('A selected diff hunk is stale or no longer available. Refresh the task diffs and select again.');
  const result = patch.join('\n') + '\n';
  if (Buffer.byteLength(result, 'utf8') > MAX_SELECTED_PATCH) throw Error('Selected patch exceeds the 1 MiB adoption limit.');
  return result;
}

async function applySelected(root, entries, selection, { beforeApply } = {}) {
  const repo = await repository(root);
  if (await git(repo, ['status', '--porcelain=v1', '-z'])) throw Error('Base workspace must be clean before adopting selected task hunks.');
  const baseHead = await git(repo, ['rev-parse', 'HEAD']);
  const patch = selectPatch(entries, selection);
  const temp = path.join(os.tmpdir(), 'rabbithole-mux-' + crypto.randomBytes(12).toString('hex') + '.patch');
  await fs.writeFile(temp, patch, { flag: 'wx', mode: 0o600 });
  let sharedCommitted = false;
  try {
    await git(repo, ['apply', '--check', '--index', temp]);
    if (await git(repo, ['rev-parse', 'HEAD']) !== baseHead || await git(repo, ['status', '--porcelain=v1', '-z'])) throw Error('Base workspace changed during hunk adoption.');
    if (typeof beforeApply === 'function') {
      const previewRoot = path.join(path.dirname(repo), '.rabbithole-preview-' + crypto.randomBytes(12).toString('hex'));
      try {
        await git(repo, ['worktree', 'add', '--detach', previewRoot, baseHead]);
        const files = [...new Set(entries.flatMap((entry) => parseHunks(entry.patch, entry.taskId).flatMap((file) => file.hunks.filter((hunk) => selection.includes(hunk.id)).map(() => file.path))))];
        const baseHashes = new Map();
        for (const relativePath of files) {
          const target = path.join(previewRoot, ...relativePath.split('/')), stat = await fs.lstat(target);
          if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Selected hunks include a base path that is not a regular file.');
          baseHashes.set(relativePath, crypto.createHash('sha256').update(await fs.readFile(target)).digest('hex'));
        }
        await git(previewRoot, ['apply', '--index', temp]);
        const changes = [];
        for (const relativePath of files) {
          const target = path.join(previewRoot, ...relativePath.split('/'));
          const stat = await fs.lstat(target);
          if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Selected hunks include a path that is not a regular file.');
          const realTarget = await fs.realpath(target), relTarget = path.relative(previewRoot, realTarget);
          if (relTarget.startsWith('..') || path.isAbsolute(relTarget)) throw Error('Selected hunks resolve outside the task preview workspace.');
          changes.push({ path: relativePath, bytes: await fs.readFile(target), deleted: false, expectedBaseHash: baseHashes.get(relativePath) });
        }
        if (await git(repo, ['rev-parse', 'HEAD']) !== baseHead || await git(repo, ['status', '--porcelain=v1', '-z'])) throw Error('Base workspace changed during hunk adoption.');
        sharedCommitted = !!(await beforeApply(changes));
      } finally {
        await git(repo, ['worktree', 'remove', '--force', previewRoot]).catch(async () => { await fs.rm(previewRoot, { recursive: true, force: true }); });
      }
    }
    if (await git(repo, ['rev-parse', 'HEAD']) !== baseHead) throw Error('Base branch changed during hunk adoption.');
    await git(repo, sharedCommitted ? ['apply', '--cached', temp] : ['apply', '--index', temp]);
    return { files: [...new Set(entries.flatMap((entry) => parseHunks(entry.patch, entry.taskId).flatMap((file) => file.hunks.filter((hunk) => selection.includes(hunk.id)).map(() => file.path))))], selectedHunks: selection.length };
  } finally { await fs.rm(temp, { force: true }); }
}

async function merge(root, id, metadata, { beforeMerge } = {}) {
  const repo = await repository(root), info = await inspect(repo, id, metadata);
  if (info.dirty) throw Error('Save or commit worktree changes before merging.');
  const baseHead = await git(repo, ['rev-parse', 'HEAD']);
  if (baseHead !== metadata.baseCommit) throw Error('Base branch changed since worktree preparation. Review and rebase manually before merging.');
  const baseStatus = await git(repo, ['status', '--porcelain=v1', '-z']);
  if (baseStatus) throw Error('Base workspace has uncommitted changes. Commit or stash them before merging.');
  if (info.commits < 1) throw Error('There are no committed task changes to merge.');
  if (typeof beforeMerge === 'function') {
    const previewRoot = path.join(path.dirname(repo), '.rabbithole-merge-preview-' + crypto.randomBytes(12).toString('hex'));
    try {
      await git(repo, ['worktree', 'add', '--detach', previewRoot, baseHead]);
      await git(previewRoot, ['merge', '--no-edit', '--no-ff', info.branch]);
      const mergeHead = await git(previewRoot, ['rev-parse', 'HEAD']);
      const status = await git(previewRoot, ['diff', '--name-status', '-z', '--no-renames', baseHead, mergeHead]);
      const fields = status.split('\0'); if (fields.at(-1) === '') fields.pop();
      if (fields.length % 2 !== 0) throw Error('Git returned an incomplete merged path list.');
      const changes = [], expected = [];
      for (let index = 0; index < fields.length; index += 2) {
        const operation = fields[index], relativePath = fields[index + 1];
        if (!['A', 'M', 'D'].includes(operation) || !relativePath || relativePath.startsWith('/') || relativePath.includes('\\') || relativePath.split('/').some(part => !part || part === '.' || part === '..' || part === '.git' || part === '.codingagentlib' || part === '.codingagentlib-rust')) throw Error('Task merge includes a file operation or path that shared workspace storage cannot safely materialize.');
        let expectedBaseHash = 'missing';
        if (operation === 'A') {
          try { await fs.lstat(path.join(repo, ...relativePath.split('/'))); throw Error('Task merge would overwrite an untracked or ignored base-workspace path: ' + relativePath); }
          catch (error) { if (error.code !== 'ENOENT') throw error; }
        } else {
          const baseTarget = path.join(repo, ...relativePath.split('/')), baseStat = await fs.lstat(baseTarget);
          if (!baseStat.isFile() || baseStat.isSymbolicLink()) throw Error('Task merge base path is not a regular file: ' + relativePath);
          expectedBaseHash = crypto.createHash('sha256').update(await fs.readFile(baseTarget)).digest('hex');
        }
        if (operation === 'D') { changes.push({ path: relativePath, bytes: Buffer.alloc(0), deleted: true, expectedBaseHash }); expected.push({ path: relativePath, deleted: true, hash: crypto.createHash('sha256').update(Buffer.alloc(0)).digest('hex') }); continue; }
        const target = path.join(previewRoot, ...relativePath.split('/')), stat = await fs.lstat(target);
        if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Task merge includes a path that is not a regular file: ' + relativePath);
        const realTarget = await fs.realpath(target), relTarget = path.relative(previewRoot, realTarget);
        if (relTarget.startsWith('..') || path.isAbsolute(relTarget)) throw Error('Task merge path resolves outside the preview workspace: ' + relativePath);
        const bytes = await fs.readFile(target), hash = crypto.createHash('sha256').update(bytes).digest('hex');
        changes.push({ path: relativePath, bytes, deleted: false, expectedBaseHash }); expected.push({ path: relativePath, deleted: false, hash });
      }
      if (await git(repo, ['rev-parse', 'HEAD']) !== baseHead) throw Error('Base branch changed during task merge preparation.');
      const committed = await beforeMerge(changes);
      if (committed) {
        if (await git(repo, ['rev-parse', 'HEAD']) !== baseHead) throw Error('Base branch changed while the shared task merge was committing. The database revisions are retained.');
        for (const item of expected) {
          const target = path.join(repo, ...item.path.split('/'));
          if (item.deleted) {
            try { await fs.lstat(target); throw Error('Merged path changed after its shared database commit: ' + item.path); }
            catch (error) { if (error.code !== 'ENOENT') throw error; }
          } else {
            const stat = await fs.lstat(target), realTarget = await fs.realpath(target), relTarget = path.relative(repo, realTarget);
            if (!stat.isFile() || stat.isSymbolicLink() || relTarget.startsWith('..') || path.isAbsolute(relTarget) || crypto.createHash('sha256').update(await fs.readFile(target)).digest('hex') !== item.hash) throw Error('Merged path changed after its shared database commit: ' + item.path);
          }
        }
        try { await git(repo, ['update-ref', '-m', 'RabbitHole shared task merge', 'HEAD', mergeHead, baseHead]); }
        catch (error) { throw Error('Shared workspace files were committed, but the local Git base ref changed before merge finalization. After reviewing the current branch, run `git reset --mixed ' + mergeHead + '` if you want to finish this prepared merge. The shared revisions are retained. ' + String(error.message || error)); }
        try { await git(repo, ['read-tree', mergeHead]); }
        catch (error) { throw Error('The local base ref now points to the prepared merge, but its Git index could not be updated. After resolving the reported Git condition, run `git reset --mixed ' + mergeHead + '` to finish the index update. The shared revisions are retained. ' + String(error.message || error)); }
        return { ...info, status: 'merged', mergedAt: Date.now(), mergeCommit: mergeHead, sharedChangeSet: true };
      }
    } finally {
      await git(repo, ['worktree', 'remove', '--force', previewRoot]).catch(async () => { await fs.rm(previewRoot, { recursive: true, force: true }); });
    }
  }
  await git(repo, ['merge', '--no-edit', '--no-ff', info.branch]);
  return { ...info, status: 'merged', mergedAt: Date.now(), mergeCommit: await git(repo, ['rev-parse', 'HEAD']) };
}

async function close(root, id, metadata) {
  const repo = await repository(root), info = await inspect(repo, id, metadata);
  if (info.dirty) throw Error('Worktree has uncommitted changes. Commit or preserve them before closing; forced removal is disabled.');
  const runtimeFiles = await privateRuntimeFiles(info.path);
  if (runtimeFiles.length) throw Error('Worktree contains private RabbitHole runtime data (' + runtimeFiles.slice(0, 5).join(', ') + (runtimeFiles.length > 5 ? ', …' : '') + '). Preserve or remove it explicitly before closing; the worktree and saved sessions remain intact.');
  await git(repo, ['worktree', 'remove', info.path]);
  // Keep the prepared-base contract on closed records: callers still normalize
  // the lifecycle metadata after the worktree directory has been removed.
  return { ...metadata, ...info, status: 'closed', closedAt: Date.now() };
}

module.exports = { prepare, prepareFromOrigin, prepareAtCommit, prepareFromPullRequest, inspect, inspectFactoryCandidate, prepareFactoryCandidate, mergeCommitIntoFactoryCandidate, diff, changedPaths, workingPaths, git, factoryGit, factoryGitIndexPack, factoryGitRemote, listFiles, listWorkspaceFiles, resolveTaskFile, resolveWorkspaceFile, searchTaskFiles, searchWorkspaceFiles, parseHunks, selectPatch, applySelected, merge, close, repository, worktreePath, factoryCandidatePath, ignorePrivateRuntimeState, cliStagePathForTask, prepareCliStage, removeCliStage, MAX_TASK_FILES, MAX_TASK_FILE_SCAN, MAX_TASK_FILE_BYTES, MAX_TASK_SEARCH_QUERY_BYTES, MAX_TASK_SEARCH_FILE_BYTES, MAX_TASK_SEARCH_BYTES, MAX_TASK_SEARCH_RESULTS };
