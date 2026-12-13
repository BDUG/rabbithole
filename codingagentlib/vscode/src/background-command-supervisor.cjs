'use strict';

// Detached per-job process owner. Job requests are one-shot private files;
// output is persisted only after the process exits and is secret-redacted.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const Guardrails = require('./guardrails.cjs');
const { processIdentity } = require('./multiplexer-cli-supervisor.cjs');

const FORMAT = 'rabbithole-background-command/v1';
const MAX_FILE_BYTES = 192 * 1024;
const MAX_OUTPUT_BYTES = 65536;
const MAX_ARG_BYTES = 32768;

function safeId(value) {
  if (typeof value !== 'string' || !/^bg_[a-f0-9]{32}$/.test(value)) throw Error('Invalid background job ID.');
  return value;
}

function pathsFor(storageRoot, workspace, jobId) {
  const root = path.resolve(storageRoot), canonicalWorkspace = path.resolve(workspace), id = safeId(jobId);
  const workspaceKey = crypto.createHash('sha256').update(canonicalWorkspace).digest('hex').slice(0, 32);
  const directory = path.join(root, 'background-command-jobs', workspaceKey);
  return { directory, statePath: path.join(directory, id + '.json'), requestPath: path.join(directory, id + '.request.json'), cancelPath: path.join(directory, id + '.cancel'), claimPath: path.join(directory, id + '.claim') };
}

async function ensurePrivateDirectory(directory) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Background job storage must be a real directory.');
  if (process.platform !== 'win32') await fs.chmod(directory, 0o700);
}

async function writeAtomic(filePath, value) {
  const temporary = filePath + '.' + process.pid + '.' + crypto.randomBytes(6).toString('hex') + '.tmp';
  try {
    await fs.writeFile(temporary, JSON.stringify(value), { flag: 'wx', mode: 0o600 });
    if (process.platform !== 'win32') await fs.chmod(temporary, 0o600);
    await fs.rename(temporary, filePath);
  } finally { await fs.unlink(temporary).catch(() => {}); }
}

async function readState(filePath) {
  let stat;
  try { stat = await fs.lstat(filePath); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES) throw Error('Background job state is unsafe or oversized.');
  if (process.platform !== 'win32' && (stat.mode & 0o077)) throw Error('Background job state must have mode 0600.');
  const value = JSON.parse(await fs.readFile(filePath, 'utf8'));
  if (!value || value.format !== FORMAT || !/^bg_[a-f0-9]{32}$/.test(value.jobId || '')
      || typeof value.sessionId !== 'string' || !['starting', 'running', 'succeeded', 'failed', 'cancelled', 'uncertain'].includes(value.status)
      || typeof value.fingerprint !== 'string' || !/^[a-f0-9]{64}$/.test(value.fingerprint)) throw Error('Background job state has an invalid format.');
  for (const stream of ['stdout', 'stderr']) if (typeof value[stream] !== 'string' || Buffer.byteLength(value[stream]) > MAX_OUTPUT_BYTES) throw Error('Background job output is invalid or oversized.');
  return value;
}

async function runWorker(statePath, requestPath, cancelPath, claimPath) {
  const stateResolved = path.resolve(statePath), requestResolved = path.resolve(requestPath), cancelResolved = path.resolve(cancelPath), claimResolved = path.resolve(claimPath);
  if (path.dirname(stateResolved) !== path.dirname(requestResolved) || path.dirname(stateResolved) !== path.dirname(cancelResolved) || path.dirname(stateResolved) !== path.dirname(claimResolved)
      || !stateResolved.endsWith('.json') || !requestResolved.endsWith('.request.json')) throw Error('Invalid background job paths.');
  const claimHandle = await fs.open(claimResolved, 'wx', 0o600);
  const ownIdentity = await processIdentity(process.pid) || '';
  await claimHandle.writeFile(JSON.stringify({ pid: process.pid, identity: ownIdentity }));
  await claimHandle.sync();
  await claimHandle.close();
  const requestStat = await fs.lstat(requestResolved);
  if (!requestStat.isFile() || requestStat.isSymbolicLink() || requestStat.size > MAX_ARG_BYTES + 16 * 1024) throw Error('Background job request is unsafe or oversized.');
  if (process.platform !== 'win32' && (requestStat.mode & 0o077)) throw Error('Background job request must have mode 0600.');
  const request = JSON.parse(await fs.readFile(requestResolved, 'utf8'));
  if (!request || request.format !== FORMAT || !safeId(request.jobId) || typeof request.sessionId !== 'string'
      || typeof request.command !== 'string' || !path.isAbsolute(request.executable) || !path.isAbsolute(request.cwd)
      || !Array.isArray(request.args) || request.args.length > 100 || request.args.some(value => typeof value !== 'string' || value.includes('\0'))
      || Buffer.byteLength(JSON.stringify(request.args)) > MAX_ARG_BYTES || !Number.isSafeInteger(request.timeoutMs) || request.timeoutMs < 1000 || request.timeoutMs > 1800000
      || !/^[a-f0-9]{64}$/.test(request.fingerprint || '')) throw Error('Background job request is invalid.');
  let state = await readState(stateResolved);
  if (!state || state.jobId !== request.jobId || state.sessionId !== request.sessionId || state.fingerprint !== request.fingerprint || state.status !== 'starting') throw Error('Background job state changed before launch.');
  await fs.unlink(requestResolved);
  let stdout = Buffer.alloc(0), stderr = Buffer.alloc(0), truncated = false, cancelled = false, timedOut = false;
  let child = null, timer = null, killTimer = null, cancelPoll = null;
  const persist = async patch => { state = { ...state, ...patch, updatedAt: new Date().toISOString() }; await writeAtomic(stateResolved, state); };
  const append = (key, chunk) => {
    const current = key === 'stdout' ? stdout : stderr, room = Math.max(0, MAX_OUTPUT_BYTES - current.length);
    if (chunk.length > room) truncated = true;
    const next = room ? Buffer.concat([current, chunk.subarray(0, room)]) : current;
    if (key === 'stdout') stdout = next; else stderr = next;
  };
  const redactOutput = value => {
    let bytes = Buffer.from(Guardrails.redactSecrets(value.toString('utf8')), 'utf8');
    if (bytes.length > MAX_OUTPUT_BYTES) { bytes = bytes.subarray(0, MAX_OUTPUT_BYTES); truncated = true; }
    let text = bytes.toString('utf8');
    while (Buffer.byteLength(text) > MAX_OUTPUT_BYTES) text = text.slice(0, -1);
    return text;
  };
  const kill = () => {
    if (!child?.pid) return;
    try { if (process.platform !== 'win32') process.kill(-child.pid, 'SIGTERM'); else child.kill(); } catch { try { child.kill(); } catch {} }
    if (!killTimer) killTimer = setTimeout(() => {
      if (!child?.pid) return;
      try { if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} }
    }, 750);
    killTimer.unref?.();
  };
  try {
    await persist({ status: 'running', runnerPid: process.pid, runnerIdentity: await processIdentity(process.pid) || '', startedAt: new Date().toISOString() });
    child = spawn(request.executable, request.args, { cwd: request.cwd, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
    await persist({ childPid: child.pid || null, childIdentity: child.pid ? await processIdentity(child.pid) || '' : '' });
    child.stdout.on('data', chunk => append('stdout', chunk));
    child.stderr.on('data', chunk => append('stderr', chunk));
    const closePromise = new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
    timer = setTimeout(() => { timedOut = true; kill(); }, request.timeoutMs);
    timer.unref?.();
    cancelPoll = setInterval(async () => {
      try { await fs.lstat(cancelResolved); cancelled = true; kill(); clearInterval(cancelPoll); }
      catch (error) { if (error.code !== 'ENOENT') { cancelled = true; kill(); clearInterval(cancelPoll); } }
    }, 250);
    cancelPoll.unref?.();
    const result = await closePromise;
    const finalState = cancelled ? 'cancelled' : timedOut || result.code !== 0 ? 'failed' : 'succeeded';
    await persist({ status: finalState, exitCode: Number.isInteger(result.code) ? result.code : null, timedOut, cancelled, finishedAt: new Date().toISOString(),
      stdout: redactOutput(stdout), stderr: redactOutput(stderr), outputTruncated: truncated,
      error: result.signal && !cancelled && !timedOut ? 'Process ended from signal ' + result.signal : '' });
  } catch (error) {
    await persist({ status: cancelled ? 'cancelled' : 'failed', timedOut, cancelled, finishedAt: new Date().toISOString(),
      stdout: redactOutput(stdout), stderr: redactOutput(stderr), outputTruncated: truncated,
      error: Guardrails.redactSecrets(String(error?.message || error)).slice(0, 2000) });
  } finally {
    clearTimeout(timer); clearTimeout(killTimer); clearInterval(cancelPoll);
    await fs.unlink(cancelResolved).catch(() => {});
  }
}

if (require.main === module && process.argv[2] === '--worker') {
  runWorker(process.argv[3], process.argv[4], process.argv[5], process.argv[6]).catch(async error => {
    try {
      const statePath = path.resolve(process.argv[3]), state = await readState(statePath);
      if (state?.status === 'starting') await writeAtomic(statePath, { ...state, status: 'failed', error: Guardrails.redactSecrets(String(error?.message || error)).slice(0, 2000), finishedAt: new Date().toISOString() });
    } catch {}
    process.exitCode = 1;
  });
}

module.exports = { FORMAT, MAX_FILE_BYTES, MAX_OUTPUT_BYTES, ensurePrivateDirectory, pathsFor, readState, runWorker, safeId, writeAtomic };
