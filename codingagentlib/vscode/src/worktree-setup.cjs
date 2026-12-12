'use strict';

const crypto = require('node:crypto');
const path = require('node:path');
const fs = require('node:fs/promises');
const { spawn } = require('node:child_process');

const MAX_ARGS = 32;
const MAX_ARG_BYTES = 4096;
const MAX_TIMEOUT_MS = 10 * 60 * 1000;
const MAX_OUTPUT_BYTES = 512 * 1024;
const MAX_OUTPUT_TAIL_BYTES = 4096;
const ENVIRONMENT_VERSION = 2;
const WORKSPACE_TOKEN = '{{workspace}}';
const SECRET_ARGUMENT = /^--?(?:api[-_]?key|token|password|secret|credential)(?:=|$)/i;
const WORKTREE_ENV_KEYS = new Set(['RABBITHOLE_WORKSPACE_ROOT', 'RABBITHOLE_WORKTREE_PATH', 'RABBITHOLE_TASK_ID', 'RABBITHOLE_TASK_BRANCH', 'RABBITHOLE_BASE_BRANCH', 'RABBITHOLE_BASE_COMMIT', 'RABBITHOLE_TASK_NAMESPACE', 'RABBITHOLE_PORT_REGISTRY_ROOT']);

function normalizeConfig(raw, label = 'Worktree setup') {
  const subject = String(label || 'Worktree setup');
  if (raw === undefined || raw === null) return null;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error(subject + ' must be an executable and literal argument list.');
  const executable = typeof raw.executable === 'string' ? raw.executable.trim() : '';
  if (!path.isAbsolute(executable) || Buffer.byteLength(executable) > 1024 || /[\0\r\n]/.test(executable)) throw Error(subject + ' executable must be an absolute path without control characters.');
  if (process.platform === 'win32' && /\.(?:bat|cmd)$/i.test(executable)) throw Error('Batch files require shell interpretation and are not supported for ' + subject.toLowerCase() + '.');
  if (!Array.isArray(raw.args) || raw.args.length > MAX_ARGS) throw Error(subject + ' arguments must be a JSON array with at most 32 entries.');
  const args = raw.args.map((value, index) => {
    if (typeof value !== 'string' || Buffer.byteLength(value) > MAX_ARG_BYTES || /[\0\r\n]/.test(value)) throw Error(subject + ' argument ' + (index + 1) + ' must be a single line of at most 4096 bytes.');
    if (SECRET_ARGUMENT.test(value.trim()) || /(?:api[_-]?key|access[_-]?token|password|secret|credential)\s*=/i.test(value)) throw Error('Do not put credentials in ' + subject.toLowerCase() + ' arguments; use a tool-specific credential store.');
    return value;
  });
  if (args.reduce((sum, value) => sum + Buffer.byteLength(value), 0) > 16 * 1024) throw Error('Combined ' + subject.toLowerCase() + ' arguments exceed 16 KB.');
  const timeoutMs = raw.timeoutMs === undefined ? 120_000 : raw.timeoutMs;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > MAX_TIMEOUT_MS) throw Error(subject + ' timeout must be 1 second through 10 minutes.');
  return { executable, args, timeoutMs };
}

function fingerprint(raw, label) {
  const config = normalizeConfig(raw, label);
  return config ? crypto.createHash('sha256').update(JSON.stringify(config)).digest('hex') : null;
}

function minimalEnvironment(executable) {
  const env = {};
  for (const key of ['HOME', 'USERPROFILE', 'TMPDIR', 'TMP', 'TEMP', 'SYSTEMROOT', 'WINDIR', 'LANG', 'LC_ALL', 'TERM']) if (process.env[key]) env[key] = process.env[key];
  if (process.platform === 'win32') for (const key of ['PATHEXT', 'COMSPEC']) if (process.env[key]) env[key] = process.env[key];
  env.PATH = (process.platform === 'win32'
    ? [path.dirname(executable), process.env.SYSTEMROOT && path.join(process.env.SYSTEMROOT, 'System32')].filter(Boolean)
    : [path.dirname(executable), '/usr/local/bin', '/usr/local/sbin', '/usr/bin', '/usr/sbin', '/bin', '/sbin', '/opt/homebrew/bin', '/opt/homebrew/sbin']).join(path.delimiter);
  return env;
}

function worktreeEnvironment({ workspaceRoot, worktreePath, taskId, branch, baseBranch, baseCommit, portRegistryRoot } = {}) {
  const absolute = (value, label) => {
    if (typeof value !== 'string' || !path.isAbsolute(value) || /[\0\r\n]/.test(value)) throw Error('Worktree setup ' + label + ' must be an absolute path.');
    return path.resolve(value);
  };
  if (typeof taskId !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(taskId)) throw Error('Worktree setup task ID is invalid.');
  const branchName = (value, label, optional = false) => {
    if (typeof value !== 'string' || (!optional && !value) || Buffer.byteLength(value) > 240 || /[\0\r\n]/.test(value)) throw Error('Worktree setup ' + label + ' is invalid.');
    return value;
  };
  if (typeof baseCommit !== 'string' || !/^[a-f0-9]{40,64}$/i.test(baseCommit)) throw Error('Worktree setup base commit is invalid.');
  const workspace = absolute(workspaceRoot, 'workspace root');
  const registry = absolute(portRegistryRoot, 'shared port registry root');
  const namespace = 'rh_' + crypto.createHash('sha256').update(workspace).update('\0').update(taskId).digest('hex').slice(0, 20);
  return {
    RABBITHOLE_WORKSPACE_ROOT: workspace,
    RABBITHOLE_WORKTREE_PATH: absolute(worktreePath, 'worktree path'),
    RABBITHOLE_TASK_ID: taskId,
    RABBITHOLE_TASK_BRANCH: branchName(branch, 'branch'),
    RABBITHOLE_BASE_BRANCH: branchName(baseBranch || '', 'base branch', true),
    RABBITHOLE_BASE_COMMIT: baseCommit.toLowerCase(),
    RABBITHOLE_TASK_NAMESPACE: namespace,
    RABBITHOLE_PORT_REGISTRY_ROOT: registry,
  };
}

function utf8Tail(buffer, maxBytes = MAX_OUTPUT_TAIL_BYTES) {
  let start = Math.max(0, buffer.length - maxBytes);
  while (start < buffer.length && (buffer[start] & 0xc0) === 0x80) start++;
  return buffer.subarray(start).toString('utf8');
}

async function run(rawConfig, { workspaceRoot, taskEnvironment = {}, signal, redact = (value) => value, onOutput = () => {}, label = 'Worktree setup' } = {}) {
  const subject = String(label || 'Worktree setup');
  const config = normalizeConfig(rawConfig, subject);
  if (!config) throw Error('No ' + subject.toLowerCase() + ' command is configured.');
  if (typeof workspaceRoot !== 'string' || !path.isAbsolute(workspaceRoot)) throw Error(subject + ' requires an absolute prepared worktree path.');
  const cwd = await fs.realpath(workspaceRoot);
  const stat = await fs.stat(cwd);
  if (!stat.isDirectory()) throw Error('Worktree setup path is not a directory.');
  const metadata = { ...taskEnvironment };
  for (const [key, value] of Object.entries(metadata)) {
    if (!WORKTREE_ENV_KEYS.has(key) || typeof value !== 'string' || /[\0\r\n]/.test(value)) throw Error('Invalid worktree setup environment metadata.');
  }
  if (Object.keys(metadata).length) {
    if (Object.keys(metadata).length !== WORKTREE_ENV_KEYS.size) throw Error('Worktree setup environment metadata is incomplete.');
    const taskWorktree = await fs.realpath(metadata.RABBITHOLE_WORKTREE_PATH);
    if (taskWorktree !== cwd) throw Error('Worktree setup metadata does not match the selected task worktree.');
    metadata.RABBITHOLE_WORKTREE_PATH = cwd;
    metadata.RABBITHOLE_WORKSPACE_ROOT = await fs.realpath(metadata.RABBITHOLE_WORKSPACE_ROOT);
    if (typeof metadata.RABBITHOLE_PORT_REGISTRY_ROOT !== 'string'
      || !path.isAbsolute(metadata.RABBITHOLE_PORT_REGISTRY_ROOT)
      || /[\0\r\n]/.test(metadata.RABBITHOLE_PORT_REGISTRY_ROOT)) throw Error('RABBITHOLE_PORT_REGISTRY_ROOT must be an absolute path.');
    metadata.RABBITHOLE_PORT_REGISTRY_ROOT = path.resolve(metadata.RABBITHOLE_PORT_REGISTRY_ROOT);
    if (metadata.RABBITHOLE_PORT_REGISTRY_ROOT === cwd || metadata.RABBITHOLE_PORT_REGISTRY_ROOT.startsWith(cwd + path.sep)) throw Error('Worktree port registry must be outside the selected task worktree.');
    const expectedNamespace = 'rh_' + crypto.createHash('sha256').update(metadata.RABBITHOLE_WORKSPACE_ROOT).update('\0').update(metadata.RABBITHOLE_TASK_ID).digest('hex').slice(0, 20);
    if (metadata.RABBITHOLE_TASK_NAMESPACE !== expectedNamespace) throw Error('Worktree setup task namespace does not match its canonical workspace and task identity.');
  }
  const executableStat = await fs.stat(config.executable);
  if (!executableStat.isFile()) throw Error('Worktree setup executable must point to a regular file.');
  if (process.platform !== 'win32' && !(executableStat.mode & 0o111)) throw Error('Worktree setup executable does not have execute permission.');
  if (process.platform === 'win32' && !/\.(?:exe|com)$/i.test(config.executable)) throw Error('On Windows, worktree setup must use a direct .exe or .com executable.');
  const args = config.args.map(value => value.split(WORKSPACE_TOKEN).join(cwd));
  const startedAt = Date.now(), ac = new AbortController();
  if (signal?.aborted) ac.abort();
  const abort = () => ac.abort(); signal?.addEventListener('abort', abort, { once: true });
  const started = Date.now();
  const result = await new Promise((resolve) => {
    let child, timer, killTimer, timedOut = false, outputBytes = 0, capturedBytes = 0, truncated = false, settled = false;
    const chunks = [];
    const finish = (error, code, exitSignal) => {
      if (settled) return; settled = true;
      clearTimeout(timer); clearTimeout(killTimer); ac.signal.removeEventListener('abort', terminate);
      const output = Buffer.concat(chunks);
      const redactedOutput = Buffer.from(String(redact(utf8Tail(output))), 'utf8');
      const tail = utf8Tail(redactedOutput, MAX_OUTPUT_TAIL_BYTES);
      resolve({ ok: !error && !timedOut && !ac.signal.aborted && code === 0, exitCode: Number.isInteger(code) ? code : null,
        timedOut, cancelled: ac.signal.aborted, outputBytes, outputTruncated: truncated, outputTail: tail,
        durationMs: Math.max(0, Date.now() - started), startedAt, finishedAt: Date.now(), signal: exitSignal || null });
    };
    const terminate = () => {
      if (!child || settled) return;
      try { child.kill('SIGTERM'); } catch {}
      killTimer = setTimeout(() => { try { child?.kill('SIGKILL'); } catch {} }, 1000); killTimer.unref?.();
    };
    try {
      const env = minimalEnvironment(config.executable);
      for (const [key, value] of Object.entries(metadata)) {
        env[key] = value;
      }
      child = spawn(config.executable, args, { cwd, env, shell: false, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      child.stdout.on('data', chunk => capture('stdout', chunk));
      child.stderr.on('data', chunk => capture('stderr', chunk));
      child.once('error', error => finish(error, null, null));
      child.once('close', (code, exitSignal) => finish(null, code, exitSignal));
      timer = setTimeout(() => { timedOut = true; terminate(); }, config.timeoutMs); timer.unref?.();
      ac.signal.addEventListener('abort', terminate, { once: true });
      if (ac.signal.aborted) terminate();
    } catch (error) { finish(error, null, null); }
    function capture(stream, chunk) {
      const bytes = Buffer.from(chunk); outputBytes += bytes.length;
      if (outputBytes > MAX_OUTPUT_BYTES) { truncated = true; terminate(); }
      const remaining = Math.max(0, MAX_OUTPUT_BYTES - capturedBytes);
      if (remaining) { const kept = bytes.subarray(0, remaining); chunks.push(kept); capturedBytes += kept.length; }
      try { onOutput({ stream, text: String(redact(bytes.toString('utf8'))).slice(-4096), outputBytes, truncated }); } catch {}
    }
  });
  ac.signal.removeEventListener('abort', abort); signal?.removeEventListener('abort', abort);
  return result;
}

module.exports = { MAX_ARGS, MAX_ARG_BYTES, MAX_TIMEOUT_MS, MAX_OUTPUT_BYTES, MAX_OUTPUT_TAIL_BYTES, ENVIRONMENT_VERSION, WORKSPACE_TOKEN, normalizeConfig, fingerprint, minimalEnvironment, worktreeEnvironment, run };
