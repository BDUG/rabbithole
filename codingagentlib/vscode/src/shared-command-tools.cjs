'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { resolveExecutable } = require('./executable.cjs');
const { safeRelative } = require('./workspace-sync.cjs');

const MAX_FILES = 100000;
const MAX_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_OUTPUT = 8 * 1024 * 1024;
const EXCLUDED = new Set(['.git', '.codingagentlib', '.codingagentlib-rust']);
const digest = value => crypto.createHash('sha256').update(value).digest('hex');

const definitions = Object.freeze([
  { name: 'run_command', permission: 'commands', description: 'Run an allowlisted program in a temporary workspace copy. Changed regular files are committed to the shared database before they are materialized in the editor workspace. Commands are still host processes and are not an OS sandbox.', inputSchema: { type: 'object', required: ['command'], properties: { command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } }, cwd: { type: 'string' }, timeout: { type: 'integer', minimum: 1, maximum: 120000 } }, additionalProperties: false } },
  { name: 'run_script', permission: 'commands', description: 'Run an allowlisted interpreter on a managed RabbitHole script in a temporary workspace copy. Changed regular files are committed to the shared database before they are materialized locally.', inputSchema: { type: 'object', required: ['path', 'command'], properties: { path: { type: 'string' }, command: { type: 'string' }, args: { type: 'array', items: { type: 'string' } }, timeout: { type: 'integer', minimum: 1, maximum: 120000 } }, additionalProperties: false } },
  { name: 'nodejs', permission: 'commands', description: 'Run one-shot Node.js code or a workspace file in a temporary copy. Changed regular files are committed before local materialization.', inputSchema: { type: 'object', properties: { code: { type: 'string' }, path: { type: 'string' }, args: { type: 'array', items: { type: 'string' } }, cwd: { type: 'string' }, timeout: { type: 'integer', minimum: 1, maximum: 120000 } }, additionalProperties: false } },
  { name: 'python3', permission: 'commands', description: 'Run one-shot Python code or a workspace file in a temporary copy. Changed regular files are committed before local materialization.', inputSchema: { type: 'object', properties: { code: { type: 'string' }, path: { type: 'string' }, args: { type: 'array', items: { type: 'string' } }, cwd: { type: 'string' }, timeout: { type: 'integer', minimum: 1, maximum: 120000 } }, additionalProperties: false } },
]);

function safeWorkspacePath(value, { allowDot = false } = {}) {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes('\0') || path.isAbsolute(value)) throw Error('Command path must be relative to the workspace.');
  const resolved = path.posix.normalize(value);
  if ((!allowDot && resolved === '.') || resolved === '..' || resolved.startsWith('../')) throw Error('Command path escapes the workspace.');
  return resolved;
}

async function snapshotTree(root, { target = null, includeGit = true } = {}) {
  const files = new Map(); let count = 0, total = 0;
  const walk = async (directory, relative = '') => {
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (EXCLUDED.has(entry.name) || !includeGit && (entry.name === '.git' || entry.name === '.codingagentlib-rust')) continue;
      const rel = relative ? relative + '/' + entry.name : entry.name, absolute = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) { await walk(absolute, rel); continue; }
      if (!entry.isFile()) continue;
      const stat = await fs.lstat(absolute);
      total += stat.size; if (++count > MAX_FILES || total > MAX_BYTES) throw Error('The workspace is too large to stage safely (limit: 100000 files and 2 GiB).');
      if (target) {
        const destination = path.join(target, ...rel.split('/'));
        await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
        await fs.copyFile(absolute, destination); await fs.chmod(destination, stat.mode & 0o777);
      }
      const bytes = await fs.readFile(target ? path.join(target, ...rel.split('/')) : absolute);
      files.set(rel, { mode: stat.mode & 0o777, hash: digest(bytes) });
    }
  };
  await walk(root);
  return files;
}

async function copyGitMetadata(sourceRoot, targetRoot) {
  const source = path.join(sourceRoot, '.git'), destination = path.join(targetRoot, '.git');
  let stat;
  try { stat = await fs.lstat(source); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  if (!stat.isDirectory() || stat.isSymbolicLink()) return false;
  let bytes = 0;
  const copy = async (from, to) => {
    await fs.mkdir(to, { recursive: true, mode: 0o700 });
    for (const entry of await fs.readdir(from, { withFileTypes: true })) {
      const input = path.join(from, entry.name), output = path.join(to, entry.name), item = await fs.lstat(input);
      if (item.isSymbolicLink()) continue;
      if (item.isDirectory()) await copy(input, output);
      else if (item.isFile()) {
        bytes += item.size; if (bytes > 512 * 1024 * 1024) throw Error('Git metadata exceeds the 512 MiB command-staging limit.');
        await fs.copyFile(input, output); await fs.chmod(output, item.mode & 0o777);
      }
    }
  };
  await copy(source, destination);
  return true;
}

function checkAllowedCommand(command, allowedCommands) {
  if (!Array.isArray(allowedCommands) || !allowedCommands.length) throw Error('No commands are allowlisted for this shared workspace.');
  const resolved = resolveExecutable(command);
  const permitted = allowedCommands.some(item => {
    try { return resolveExecutable(item) === resolved; } catch { return false; }
  });
  if (!permitted) throw Error('The requested executable is not in the shared workspace command allowlist.');
  return resolved;
}

async function stageScript(workspaceRoot, temporaryRoot, sessionId, scriptPath) {
  const relative = safeWorkspacePath(scriptPath), sourceRoot = path.join(workspaceRoot, '.codingagentlib-rust', sessionId + '-scripts');
  const source = path.resolve(sourceRoot, ...relative.split('/'));
  if (!source.startsWith(sourceRoot + path.sep)) throw Error('Managed script path escaped its session directory.');
  const stat = await fs.lstat(source);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 2_000_000) throw Error('Managed script must be a regular file no larger than 2 MB.');
  const stagedRelative = '.codingagentlib-rust/' + sessionId + '-scripts/' + relative, destination = path.join(temporaryRoot, ...stagedRelative.split('/'));
  await fs.mkdir(path.dirname(destination), { recursive: true, mode: 0o700 });
  await fs.copyFile(source, destination); await fs.chmod(destination, stat.mode & 0o777);
  return destination;
}

function execute(executable, args, cwd, timeout, signal) {
  return new Promise((resolve, reject) => {
    const child = spawn(executable, args, { cwd, shell: false, detached: process.platform !== 'win32', windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const out = [], err = []; let outBytes = 0, errBytes = 0, timedOut = false, cancelled = false, outputLimited = false, settled = false, killTimer;
    const stop = () => {
      try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGTERM'); else child.kill('SIGTERM'); } catch {}
      killTimer = setTimeout(() => { try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch {} }, 250); killTimer.unref?.();
    };
    const finish = (error, code = null) => { if (settled) return; settled = true; clearTimeout(timer); clearTimeout(killTimer); signal?.removeEventListener('abort', abort); error ? reject(error) : resolve({ code, timedOut, cancelled, outputLimited, stdout: Buffer.concat(out), stderr: Buffer.concat(err) }); };
    const abort = () => { cancelled = true; stop(); };
    const timer = setTimeout(() => { timedOut = true; stop(); }, timeout); timer.unref?.();
    if (signal?.aborted) abort(); else signal?.addEventListener('abort', abort, { once: true });
    const collect = (target, which) => chunk => {
      if (which === 'stdout') { outBytes += chunk.length; out.push(chunk); } else { errBytes += chunk.length; err.push(chunk); }
      if (outBytes + errBytes > MAX_OUTPUT && !outputLimited) { outputLimited = true; stop(); }
    };
    child.stdout.on('data', collect(out, 'stdout')); child.stderr.on('data', collect(err, 'stderr'));
    child.once('error', error => finish(error));
    child.once('close', code => finish(null, code));
  });
}

async function executeSharedCommand({ name, args, sessionId, workspaceRoot, workspaceSync, runtimeSync, allowedCommands, signal }) {
  if (!['run_command', 'run_script', 'nodejs', 'python3'].includes(name) || !workspaceSync || !runtimeSync) throw Error('Shared command execution requires connected workspace and RabbitHole database mirrors.');
  if (typeof sessionId !== 'string' || !/^[a-f0-9]{32}$/i.test(sessionId)) throw Error('Invalid RabbitHole session ID.');
  const extraArgs = args.args ?? [];
  if (!Array.isArray(extraArgs) || extraArgs.length > 100 || extraArgs.some(item => typeof item !== 'string' || item.includes('\0') || item.length > 20000)) throw Error('Use up to 100 literal text arguments without NUL.');
  let command = args?.command, executable, argv = extraArgs;
  if (name === 'nodejs' || name === 'python3') {
    const candidates = name === 'nodejs' ? ['node', 'nodejs'] : ['python3', 'python'];
    if ((typeof args.code === 'string') === (typeof args.path === 'string')) throw Error(name + ' requires exactly one of code or path.');
    if (typeof args.code === 'string' && !args.code.trim()) throw Error('code must be nonempty.');
    for (const candidate of candidates) { try { executable = checkAllowedCommand(candidate, allowedCommands); command = candidate; break; } catch {} }
    if (!command) throw Error('No approved ' + (name === 'nodejs' ? 'Node.js' : 'Python') + ' interpreter is available.');
    if (typeof args.code === 'string') argv = [name === 'nodejs' ? '-e' : '-c', args.code, ...extraArgs];
  } else executable = checkAllowedCommand(command, allowedCommands);
  const timeout = args.timeout ?? 30000;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > 120000) throw Error('Command timeout must be 1–120000 milliseconds.');
  const relativeCwd = args.cwd === undefined ? '' : safeWorkspacePath(args.cwd, { allowDot: true }), temporaryRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-shared-command-'));
  try {
    const pulled = await workspaceSync.pull();
    if (pulled.conflicts?.length || (await workspaceSync.conflicts()).length) throw Error('Shared workspace has unresolved conflicts; resolve them before running a shared command.');
    const localDrift = await workspaceSync.syncChangedLocal();
    if (localDrift.files?.length) throw Error('Local workspace changes were committed to shared storage. Review the refreshed workspace and retry the command.');
    if (pulled.updated?.length) throw Error('Shared workspace files were refreshed. Review the updated workspace and retry the command.');
    const before = await snapshotTree(workspaceSync.root, { target: temporaryRoot, includeGit: false });
    const gitMetadataAvailable = await copyGitMetadata(workspaceRoot, temporaryRoot);
    const cwd = path.join(temporaryRoot, ...relativeCwd.split('/').filter(Boolean));
    if (!cwd.startsWith(temporaryRoot + path.sep) && cwd !== temporaryRoot) throw Error('Command working directory escaped the staged workspace.');
    const cwdStat = await fs.stat(cwd); if (!cwdStat.isDirectory()) throw Error('Command cwd must be a workspace directory.');
    const commandArgs = [...argv];
    if (name === 'run_script') commandArgs.unshift(await stageScript(workspaceRoot, temporaryRoot, sessionId, args.path));
    if ((name === 'nodejs' || name === 'python3') && args.path !== undefined) commandArgs.unshift(path.join(temporaryRoot, ...safeWorkspacePath(args.path).split('/')));
    const outcome = await execute(executable, commandArgs, cwd, timeout, signal);
    const after = await snapshotTree(temporaryRoot, { includeGit: false }), changes = [];
    for (const [relative, value] of after) {
      const prior = before.get(relative);
      if (!prior || prior.hash !== value.hash || prior.mode !== value.mode) {
        const bytes = await fs.readFile(path.join(temporaryRoot, ...relative.split('/')));
        changes.push({ path: relative, bytes, mode: value.mode, expectedHash: prior?.hash || 'missing' });
      }
    }
    for (const [relative, prior] of before) if (!after.has(relative)) changes.push({ path: relative, bytes: Buffer.alloc(0), deleted: true, expectedHash: prior.hash });
    let workspaceSyncError = null;
    if (changes.length > 1000 || changes.reduce((sum, item) => sum + item.bytes.length, 0) > 512 * 1024 * 1024) workspaceSyncError = 'Staged command changes exceed the shared database change-set limits; no workspace files were materialized.';
    else if (changes.length) {
      try { await workspaceSync.writeBatchContents(changes); }
      catch (error) { workspaceSyncError = String(error.message || error); }
    }
    const jobId = crypto.randomBytes(16).toString('hex'), stdout = outcome.stdout, stderr = outcome.stderr;
    let outputPaging = 'Use read_command_output with jobId, stream, offset and limit; offsets count Unicode characters.';
    try { await runtimeSync.writeBatchContents([{ path: sessionId + '-commands/' + jobId + '.stdout', bytes: stdout, expectedHash: 'missing' }, { path: sessionId + '-commands/' + jobId + '.stderr', bytes: stderr, expectedHash: 'missing' }]); }
    catch (error) { outputPaging = 'Full command output could not be retained in shared storage: ' + String(error.message || error).slice(0, 300); }
    const preview = value => value.subarray(0, 12000).toString('utf8');
    return { jobId, command, resolvedExecutable: executable, exitCode: outcome.code, timedOut: outcome.timedOut, cancelled: outcome.cancelled, outputLimited: outcome.outputLimited, stdout: preview(stdout), stderr: preview(stderr), stdoutSha256: digest(stdout), stderrSha256: digest(stderr), stdoutBytes: stdout.length, stderrBytes: stderr.length, outputPaging, gitMetadataAvailable, ...(workspaceSyncError ? { workspaceSyncError } : {}) };
  } finally { await fs.rm(temporaryRoot, { recursive: true, force: true }).catch(() => {}); }
}

module.exports = { definitions, executeSharedCommand, checkAllowedCommand, snapshotTree, copyGitMetadata };
