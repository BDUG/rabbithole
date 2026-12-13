'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const { promisify } = require('node:util');
const { execFile } = require('node:child_process');
const execFileAsync = promisify(execFile);
const { createWorkspaceBackend } = require('./workspace-backend.js');

const DEFAULTS = Object.freeze({
  template: 'base',
  timeoutMs: 60 * 60 * 1000,
  maxFiles: 2000,
  maxFileBytes: 2 * 1024 * 1024,
  maxWorkspaceBytes: 20 * 1024 * 1024,
  maxSyncBytes: 10 * 1024 * 1024,
  remoteRoot: '/workspace',
  nodeCommand: 'node',
});
const SKIP_PARTS = new Set(['.git', 'node_modules', '.venv', 'venv', 'target', 'dist', '.next', '.cache', '.turbo']);
const SECRET_NAME = /^(?:\.env(?:\..*)?|\.npmrc|\.pypirc|credentials(?:\..*)?|id_(?:rsa|ed25519)|.*\.(?:pem|p12|pfx|key))$/i;
const shellQuote = value => "'" + value.replace(/'/g, "'\\''") + "'";
const digest = value => crypto.createHash('sha256').update(value).digest('hex');

function safeRelative(value) {
  if (typeof value !== 'string' || !value || value.includes('\0')) return false;
  const normalized = value.replace(/\\/g, '/');
  return !normalized.startsWith('/') && !/^[A-Za-z]:/.test(normalized)
    && normalized.split('/').every(part => part && part !== '.' && part !== '..');
}

function excludedPath(relative) {
  const parts = relative.split('/');
  return parts.some(part => SKIP_PARTS.has(part)) || SECRET_NAME.test(parts[parts.length - 1]);
}

async function gitPaths(workspace) {
  try {
    const result = await execFileAsync('git', ['-C', workspace, 'ls-files', '--cached', '--others', '--exclude-standard', '-z'], { maxBuffer: 8 * 1024 * 1024, timeout: 5000, windowsHide: true });
    return result.stdout.split('\0').filter(Boolean);
  } catch (error) {
    if (error?.code !== 128 && error?.code !== 'ENOENT') throw error;
    return null;
  }
}

async function walkPaths(workspace) {
  const output = [];
  const visit = async (directory, relative) => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    for (const entry of entries) {
      const rel = relative ? `${relative}/${entry.name}` : entry.name;
      if (SKIP_PARTS.has(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) await visit(path.join(directory, entry.name), rel);
      else if (entry.isFile()) output.push(rel);
    }
  };
  await visit(workspace, '');
  return output;
}

async function snapshotWorkspace(workspace, options) {
  const paths = await gitPaths(workspace) ?? await walkPaths(workspace);
  if (paths.length > options.maxFiles * 4) throw Error('E2B workspace contains too many candidate files.');
  const files = new Map();
  let total = 0;
  for (const raw of paths) {
    const relative = raw.replace(/\\/g, '/');
    if (!safeRelative(relative) || excludedPath(relative)) continue;
    if (relative.split('/').length > 96) throw Error(`E2B workspace path is too deeply nested: ${relative}`);
    const absolute = path.resolve(workspace, relative);
    if (absolute !== workspace && !absolute.startsWith(workspace + path.sep)) throw Error('E2B workspace file escapes its root.');
    const stat = await fs.lstat(absolute);
    if (!stat.isFile() || stat.isSymbolicLink()) continue;
    if (stat.size > options.maxFileBytes) throw Error(`E2B workspace file exceeds the per-file transfer cap: ${relative}`);
    total += stat.size;
    if (total > options.maxWorkspaceBytes) throw Error('E2B workspace exceeds the configured transfer cap.');
    const data = await fs.readFile(absolute);
    if (data.length > options.maxFileBytes) throw Error(`E2B workspace file grew beyond the per-file transfer cap: ${relative}`);
    total += data.length - stat.size;
    if (total > options.maxWorkspaceBytes) throw Error('E2B workspace exceeds the configured transfer cap.');
    files.set(relative, { data, hash: digest(data), mode: stat.mode & 0o777 });
    if (files.size > options.maxFiles) throw Error('E2B workspace exceeds the configured file-count cap.');
  }
  return { files, totalBytes: total, candidateCount: paths.length };
}

function validateOptions(options) {
  if (typeof options.template !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(options.template)) throw Error('E2B template must be a short template ID.');
  if (!Number.isSafeInteger(options.timeoutMs) || options.timeoutMs < 60_000 || options.timeoutMs > 3_600_000) throw Error('E2B timeoutMs must be from 60000 through 3600000.');
  for (const key of ['maxFiles', 'maxFileBytes', 'maxWorkspaceBytes', 'maxSyncBytes']) if (!Number.isSafeInteger(options[key]) || options[key] < 1) throw Error(`Invalid E2B ${key} limit.`);
  if (options.maxFiles > 10000 || options.maxFileBytes > 16 * 1024 * 1024 || options.maxWorkspaceBytes > 64 * 1024 * 1024 || options.maxSyncBytes > 32 * 1024 * 1024) throw Error('E2B transfer limits exceed supported maxima.');
  if (typeof options.remoteRoot !== 'string' || !options.remoteRoot.startsWith('/') || options.remoteRoot === '/' || options.remoteRoot.endsWith('/') || path.posix.normalize(options.remoteRoot) !== options.remoteRoot || options.remoteRoot.includes('\0')) throw Error('E2B remoteRoot must be a dedicated absolute non-traversing path.');
  if (typeof options.nodeCommand !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(options.nodeCommand)) throw Error('E2B nodeCommand must be a simple executable name.');
}

function createE2BWorkspaceBackend({ workspace, sessionId, command }, options = {}) {
  const resolvedWorkspace = path.resolve(workspace || '.');
  const settings = { ...DEFAULTS, ...options };
  validateOptions(settings);
  if (typeof sessionId !== 'string' || !sessionId || typeof command !== 'string' || path.basename(command).replace(/\.exe$/i, '') !== 'node' && path.basename(command).replace(/\.exe$/i, '') !== 'nodejs') throw Error('E2B Code Mode requires a host-allowlisted Node.js command.');

  return createWorkspaceBackend({
    backendId: 'e2b',
    prepare: async ({ workspaceId }, { signal } = {}) => {
      if (path.resolve(workspaceId) !== resolvedWorkspace) throw Error('E2B adapter cannot attach to a different workspace.');
      if (signal?.aborted) throw signal.reason || Error('E2B preparation cancelled.');
      const snapshot = await snapshotWorkspace(resolvedWorkspace, settings);
      const { Sandbox } = require('e2b');
      const sandbox = await Sandbox.create(settings.template, {
        timeoutMs: settings.timeoutMs,
        allowInternetAccess: false,
        metadata: { product: 'codingagentlib', session: sessionId.slice(0, 100) },
        signal,
      });
      try {
        await sandbox.files.makeDir(settings.remoteRoot, { signal });
        if (snapshot.files.size) {
          const entries = [...snapshot.files].map(([relative, file]) => ({ path: path.posix.join(settings.remoteRoot, relative), data: file.data }));
          for (let offset = 0; offset < entries.length; offset += 32) {
            if (signal?.aborted) throw signal.reason || Error('E2B workspace upload cancelled.');
            await sandbox.files.write(entries.slice(offset, offset + 32), { signal });
          }
        }
      } catch (error) {
        await sandbox.kill().catch(() => {});
        throw error;
      }
      return { sandbox, files: snapshot.files, remoteRoot: settings.remoteRoot, workspace: resolvedWorkspace, sessionId, candidateCount: snapshot.candidateCount, transferredBytes: snapshot.totalBytes, activeCommand: null };
    },
    execute: async ({ request }, { handle, signal }) => {
      if (request.stdin) throw Error('E2B Code Mode does not accept command stdin.');
      if (path.basename(request.argv[0]).replace(/\.exe$/i, '') !== 'node' && path.basename(request.argv[0]).replace(/\.exe$/i, '') !== 'nodejs') throw Error('E2B Code Mode accepts only the approved Node.js command.');
      const cwd = path.posix.resolve(handle.remoteRoot, request.cwd || '.');
      if (cwd !== handle.remoteRoot && !cwd.startsWith(handle.remoteRoot + '/')) throw Error('E2B command cwd escapes the remote workspace.');
      const args = [settings.nodeCommand, ...request.argv.slice(1)].map(shellQuote).join(' ');
      const started = Date.now();
      let commandHandle = null, retained = 0, truncated = false;
      const stdout = [], stderr = [];
      const append = (target, text) => {
        const bytes = Buffer.from(String(text), 'utf8');
        const remaining = request.maxOutputBytes - retained;
        if (remaining > 0) {
          const keep = bytes.subarray(0, remaining);
          target.push(keep);
          retained += keep.length;
        }
        if (bytes.length > remaining) {
          truncated = true;
          void commandHandle?.kill().catch(() => {});
        }
      };
      const abortCommand = () => { void commandHandle?.kill().catch(() => {}); };
      signal?.addEventListener('abort', abortCommand, { once: true });
      let commandStartError;
      try {
        commandHandle = await handle.sandbox.commands.run(args, {
          background: true, cwd, envs: request.env, timeoutMs: request.timeoutMs,
          onStdout: text => append(stdout, text), onStderr: text => append(stderr, text),
        });
        if (truncated || signal?.aborted) abortCommand();
      } catch (error) { commandStartError = error; }
      if (commandStartError) {
        signal?.removeEventListener('abort', abortCommand);
        throw commandStartError;
      }
      handle.activeCommand = commandHandle;
      let result;
      try { result = await commandHandle.wait(); }
      catch (error) {
        if (Number.isInteger(error?.exitCode)) result = { exitCode: error.exitCode, stdout: error.stdout || '', stderr: error.stderr || error.message || '' };
        else throw error;
      } finally { handle.activeCommand = null; signal?.removeEventListener('abort', abortCommand); }
      if (signal?.aborted) return { requestId: request.requestId, status: 'cancelled', exitCode: -1, stdout: '', stderr: '', durationMs: Date.now() - started };

      const entries = await handle.sandbox.files.list(handle.remoteRoot, { depth: 100, signal });
      const remote = new Map();
      if (entries.length > settings.maxFiles * 2) throw Error('E2B sandbox contains too many files to synchronize.');
      let changedBytes = 0;
      for (const entry of entries) {
        if (entry.type === 'symlink' && typeof entry.path === 'string' && entry.path.startsWith(handle.remoteRoot + '/')) {
          const relative = path.posix.relative(handle.remoteRoot, entry.path);
          if (handle.files.has(relative)) throw Error(`E2B output replaced a workspace file with a symlink: ${relative}`);
          continue;
        }
        if (entry.type !== 'file' || typeof entry.path !== 'string' || !entry.path.startsWith(handle.remoteRoot + '/')) continue;
        const relative = path.posix.relative(handle.remoteRoot, entry.path);
        if (!safeRelative(relative) || excludedPath(relative)) continue;
        if (relative.split('/').length > 96) throw Error(`E2B output path is too deeply nested: ${relative}`);
        if (entry.size > settings.maxFileBytes) throw Error(`E2B output file exceeds the per-file transfer cap: ${relative}`);
        const prior = handle.files.get(relative);
        if (!Number.isSafeInteger(entry.size) || entry.size < 0) throw Error('E2B returned invalid file metadata.');
        const raw = await handle.sandbox.files.read(entry.path, { format: 'bytes', signal });
        const data = Buffer.from(raw);
        if (data.length !== entry.size) throw Error('E2B returned a truncated workspace file.');
        const hash = digest(data);
        if (!prior || prior.hash !== hash) {
          changedBytes += data.length;
          if (changedBytes > settings.maxSyncBytes) throw Error('E2B workspace changes exceed the configured download cap.');
          remote.set(relative, { data, hash, mode: entry.mode & 0o777 });
        } else remote.set(relative, prior);
      }
      const deletions = [...handle.files.keys()].filter(relative => !remote.has(relative));
      const changes = [...remote].filter(([relative, file]) => handle.files.get(relative)?.hash !== file.hash);
      await applyWorkspaceChanges(handle, changes, deletions);
      handle.files = remote;
      const warning = entries.some(entry => entry.type === 'symlink' || (typeof entry.path === 'string' && excludedPath(path.posix.relative(handle.remoteRoot, entry.path))))
        ? '\n[Some remote files were withheld by workspace transfer policy.]' : '';
      const outputWarning = truncated ? '\n[Remote command output was cut off at the configured cap; the process was terminated.]' : '';
      return { requestId: request.requestId, status: 'completed', exitCode: Number.isInteger(result?.exitCode) ? result.exitCode : -1,
        stdout: Buffer.concat(stdout).toString('utf8'), stderr: Buffer.concat(stderr).toString('utf8') + warning + outputWarning, durationMs: Date.now() - started };
    },
    cancel: async (_request, { handle }) => {
      const active = handle.activeCommand;
      if (active) await active.kill().catch(() => {});
    },
    dispose: async (_request, { handle }) => { await handle.sandbox.kill(); },
    onEvent: async event => {
      if (event.kind === 'prepared') {
        // The host stores this bounded summary in the native Code Mode audit.
        event.summary = 'E2B sandbox prepared with outbound internet disabled; workspace transfer was bounded and excludes common secret filenames.';
      }
    },
  });
}

async function applyWorkspaceChanges(handle, changes, deletions) {
  const root = handle.workspace;
  const plans = [];
  for (const [relative, file] of changes) {
    const absolute = path.resolve(root, relative);
    if (absolute !== root && !absolute.startsWith(root + path.sep)) throw Error('E2B output path escapes the workspace.');
    await ensureSafeParents(root, path.dirname(absolute));
    const prior = handle.files.get(relative);
    try {
      const current = await fs.lstat(absolute);
      if (!current.isFile() || current.isSymbolicLink() || !prior || digest(await fs.readFile(absolute)) !== prior.hash) throw Error(`Workspace changed during E2B execution; refusing to overwrite ${relative}.`);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (prior) throw Error(`Workspace file disappeared during E2B execution; refusing to overwrite ${relative}.`);
    }
    plans.push({ relative, absolute, file, mode: prior?.mode || file.mode || 0o644 });
  }
  const deletePlans = [];
  for (const relative of deletions) {
    const absolute = path.resolve(root, relative), prior = handle.files.get(relative);
    await ensureSafeParents(root, path.dirname(absolute), false);
    try {
      const current = await fs.lstat(absolute);
      if (!current.isFile() || current.isSymbolicLink() || digest(await fs.readFile(absolute)) !== prior.hash) throw Error(`Workspace changed during E2B execution; refusing to delete ${relative}.`);
      deletePlans.push({ absolute, relative });
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      throw Error(`Workspace file disappeared during E2B execution; refusing to delete ${relative}.`);
    }
  }
  for (const plan of plans) {
    const temporary = plan.absolute + `.rabbithole-${crypto.randomBytes(8).toString('hex')}.tmp`;
    await fs.writeFile(temporary, plan.file.data, { mode: plan.mode, flag: 'wx' });
    await fs.rename(temporary, plan.absolute);
  }
  for (const plan of deletePlans) await fs.unlink(plan.absolute);
}

async function ensureSafeParents(root, directory, create = true) {
  const relative = path.relative(root, directory);
  if (relative.startsWith('..') || path.isAbsolute(relative)) throw Error('E2B output parent escapes the workspace.');
  let current = root;
  for (const segment of relative.split(path.sep).filter(Boolean)) {
    current = path.join(current, segment);
    try {
      const stat = await fs.lstat(current);
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('E2B output parent contains a non-directory or symlink.');
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (!create) return false;
      await fs.mkdir(current);
    }
  }
  return true;
}

module.exports = { DEFAULTS, createE2BWorkspaceBackend };
