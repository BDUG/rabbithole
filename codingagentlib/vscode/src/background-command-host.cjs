'use strict';

const crypto = require('node:crypto');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { resolveExecutable } = require('./executable.cjs');
const Guardrails = require('./guardrails.cjs');
const BackgroundSupervisor = require('./background-command-supervisor.cjs');
const { processMatches } = require('./multiplexer-cli-supervisor.cjs');

const LIMIT = 65536;
const MAX_ACTIVE_PER_SESSION = 4;
const MAX_ACTIVE_TOTAL = 16;
const MAX_RETAINED = 128;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const blocksCapacity = job => ['starting', 'pending', 'running'].includes(job.status) || job.status === 'uncertain' && job.reconciled !== true;
const TOOL_DEFINITIONS = [
  { name: 'start_background_command', description: 'Start one explicitly approved allowlisted command without blocking the agent run. Avoid overlapping workspace writers. Use the returned job ID with inspect_background_command; cancellation does not roll back side effects.', parameters: { type: 'object', required: ['command'], properties: { command: { type: 'string', minLength: 1, maxLength: 256 }, args: { type: 'array', maxItems: 100, items: { type: 'string', maxLength: 8192 } }, cwd: { type: 'string', maxLength: 1024 }, timeoutMs: { type: 'integer', minimum: 1000, maximum: 1800000 }, idempotencyKey: { type: 'string', minLength: 1, maxLength: 120 } }, additionalProperties: false } },
  { name: 'inspect_background_command', description: 'Inspect status and bounded output of a background command started by this session. Persisted output is available after the command exits.', parameters: { type: 'object', required: ['jobId'], properties: { jobId: { type: 'string', minLength: 1, maxLength: 120 }, stream: { type: 'string', enum: ['stdout', 'stderr'] }, offset: { type: 'integer', minimum: 0 }, limit: { type: 'integer', minimum: 1, maximum: 8192 } }, additionalProperties: false } },
  { name: 'cancel_background_command', description: 'Request termination of a background command owned by this session. Cancellation is cooperative and does not undo side effects.', parameters: { type: 'object', required: ['jobId'], properties: { jobId: { type: 'string', minLength: 1, maxLength: 120 } }, additionalProperties: false } },
  { name: 'reconcile_background_command', description: 'After reviewing workspace side effects, acknowledge an uncertain background command so future jobs can proceed. This does not claim the command succeeded or undo its effects.', parameters: { type: 'object', required: ['jobId'], properties: { jobId: { type: 'string', minLength: 1, maxLength: 120 } }, additionalProperties: false } },
];
const TOOL_NAMES = TOOL_DEFINITIONS.map(tool => tool.name);
const now = () => new Date().toISOString();

class BackgroundCommandHost {
  constructor({ workspace, commands = [], confirm = async () => false, maxConcurrent = MAX_ACTIVE_PER_SESSION, storageRoot = null } = {}) {
    this.workspace = fsSync.realpathSync(path.resolve(workspace || '.'));
    this.confirm = confirm;
    if (!Number.isInteger(maxConcurrent) || maxConcurrent < 1 || maxConcurrent > MAX_ACTIVE_PER_SESSION) throw Error('Background command concurrency must be 1..4.');
    this.maxConcurrent = maxConcurrent;
    this.allowed = new Map();
    for (const command of [...new Set(commands)]) {
      try { this.allowed.set(command, resolveExecutable(command)); } catch { /* unavailable allowlist entries cannot be launched */ }
    }
    this.jobs = new Map();
    this.idempotency = new Map();
    this.storageRoot = typeof storageRoot === 'string' && path.isAbsolute(storageRoot) ? path.resolve(storageRoot) : null;
    this.persistent = !!this.storageRoot;
    this.storagePaths = this.persistent ? BackgroundSupervisor.pathsFor(this.storageRoot, this.workspace, 'bg_' + '0'.repeat(32)) : null;
    this.restoring = null;
    this.closed = false;
  }

  _fromState(state) {
    if (!state) return null;
    return {
      id: state.jobId, sessionId: state.sessionId, requestId: state.requestId, command: state.command,
      fingerprint: state.fingerprint, status: state.status === 'starting' ? 'pending' : state.status,
      startedAt: state.startedAt || null, finishedAt: state.finishedAt || null, exitCode: state.exitCode ?? null,
      timedOut: state.timedOut === true, cancelled: state.cancelled === true,
      stdout: Buffer.from(state.stdout || ''), stderr: Buffer.from(state.stderr || ''),
      outputTruncated: state.outputTruncated === true, error: state.error || '', persistent: true, reconciled: state.reconciled === true,
      runnerPid: state.runnerPid || null, runnerIdentity: state.runnerIdentity || '', childPid: state.childPid || null,
      childIdentity: state.childIdentity || '',
    };
  }

  async _restoreJobs() {
    if (!this.persistent) return;
    if (this.restoring) return this.restoring;
    this.restoring = (async () => {
      await BackgroundSupervisor.ensurePrivateDirectory(this.storagePaths.directory);
      let names = [];
      try { names = await fs.readdir(this.storagePaths.directory); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      for (const name of names) {
        if (!/^bg_[a-f0-9]{32}\.json$/.test(name)) continue;
        const state = await BackgroundSupervisor.readState(path.join(this.storagePaths.directory, name));
        if (!state) continue;
        const job = this._fromState(state);
        this.jobs.set(job.id, job);
        if (job.requestId) this.idempotency.set(job.sessionId + ':' + job.requestId, job.id);
      }
      while (this.jobs.size > MAX_RETAINED) {
        const terminal = [...this.jobs.values()].find(job => !blocksCapacity(job));
        if (!terminal) break;
        this.jobs.delete(terminal.id);
        this.idempotency.delete(terminal.sessionId + ':' + terminal.requestId);
        const files = BackgroundSupervisor.pathsFor(this.storageRoot, this.workspace, terminal.id);
        await Promise.all([files.statePath, files.requestPath, files.cancelPath, files.claimPath].map(file => fs.unlink(file).catch(() => {})));
      }
    })();
    try { await this.restoring; } finally { this.restoring = null; }
  }

  async _refreshPersistentJob(id) {
    if (!this.persistent) return this.jobs.get(id) || null;
    const files = BackgroundSupervisor.pathsFor(this.storageRoot, this.workspace, id);
    let state = await BackgroundSupervisor.readState(files.statePath);
    if (!state) return null;
    const updatedAge = Date.now() - Date.parse(state.updatedAt || state.startedAt || 0);
    if (state.status === 'starting' && !state.runnerPid && updatedAge > 15000) {
      let recoveredClaim = false;
      try {
        const handle = await fs.open(files.claimPath, 'wx', 0o600);
        await handle.writeFile(JSON.stringify({ role: 'recovery', at: now() }));
        await handle.sync(); await handle.close(); recoveredClaim = true;
      } catch (error) { if (error.code !== 'EEXIST') throw error; }
      if (recoveredClaim) {
        state = { ...state, status: 'uncertain', error: 'The supervisor did not claim this job before startup recovery; inspect the command effects before retrying.', updatedAt: now() };
        await fs.unlink(files.requestPath).catch(() => {});
      } else {
        try {
          const stat = await fs.lstat(files.claimPath);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096 || process.platform !== 'win32' && (stat.mode & 0o077)) throw Error('Unsafe background job claim.');
          const claim = JSON.parse(await fs.readFile(files.claimPath, 'utf8'));
          const alive = await processMatches(claim.pid, claim.identity);
          if (alive === true) state = { ...state, runnerPid: claim.pid, runnerIdentity: claim.identity };
          else state = { ...state, status: 'uncertain', error: 'The claimed supervisor stopped before recording a terminal result; inspect command effects before retrying.', updatedAt: now() };
        } catch {
          state = { ...state, status: 'uncertain', error: 'The supervisor claim could not be verified; inspect command effects before retrying.', updatedAt: now() };
        }
      }
      await BackgroundSupervisor.writeAtomic(files.statePath, state);
    }
    if (['starting', 'running'].includes(state.status) && state.runnerPid && state.runnerIdentity) {
      const runner = await processMatches(state.runnerPid, state.runnerIdentity);
      if (runner === false) {
        state = { ...state, status: 'uncertain', error: 'The background job supervisor exited before recording a terminal result; inspect workspace side effects before retrying.', updatedAt: now() };
        await BackgroundSupervisor.writeAtomic(files.statePath, state);
      }
    } else if (state.status === 'running' && state.runnerPid && !state.runnerIdentity && updatedAge > 15000) {
      state = { ...state, status: 'uncertain', error: 'The background job supervisor identity could not be verified; inspect workspace side effects before retrying.', updatedAt: now() };
      await BackgroundSupervisor.writeAtomic(files.statePath, state);
    }
    const job = this._fromState(state);
    this.jobs.set(id, job);
    if (job.requestId) this.idempotency.set(job.sessionId + ':' + job.requestId, id);
    return job;
  }

  async _signalPersistentChild(job, signal) {
    if (!job?.childPid || !job.childIdentity) return null;
    const matches = await processMatches(job.childPid, job.childIdentity);
    if (matches !== true) return matches;
    try { if (process.platform !== 'win32') process.kill(-job.childPid, signal); else process.kill(job.childPid, signal); }
    catch (error) { if (error.code !== 'ESRCH') return null; }
    return true;
  }

  async _assertPersistentChildStopped(job) {
    if (!this.persistent || !job?.childPid) return;
    const state = await processMatches(job.childPid, job.childIdentity);
    if (state === true) throw Error('The command process is still running. Cancel it and inspect its effects before reconciling the uncertain outcome.');
    if (state === null) throw Error('The command process identity could not be verified. Keep the job uncertain and inspect it before reconciling.');
  }

  async _launchPersistent(job, { executable, args, cwd, timeoutMs }) {
    const files = BackgroundSupervisor.pathsFor(this.storageRoot, this.workspace, job.id);
    await BackgroundSupervisor.ensurePrivateDirectory(files.directory);
    const state = {
      format: BackgroundSupervisor.FORMAT, jobId: job.id, sessionId: job.sessionId, requestId: job.requestId,
      command: job.command, fingerprint: job.fingerprint, status: 'starting', startedAt: job.startedAt,
      finishedAt: null, exitCode: null, timedOut: false, cancelled: false, stdout: '', stderr: '',
      outputTruncated: false, error: '', runnerPid: null, runnerIdentity: '', childPid: null, childIdentity: '',
    };
    const request = {
      format: BackgroundSupervisor.FORMAT, jobId: job.id, sessionId: job.sessionId, command: job.command,
      executable, args, cwd, timeoutMs, fingerprint: job.fingerprint,
    };
    await BackgroundSupervisor.writeAtomic(files.statePath, state);
    await fs.writeFile(files.requestPath, JSON.stringify(request), { flag: 'wx', mode: 0o600 });
    const child = spawn(process.execPath, [path.join(__dirname, 'background-command-supervisor.cjs'), '--worker', files.statePath, files.requestPath, files.cancelPath, files.claimPath], {
      detached: true, stdio: 'ignore', windowsHide: true,
    });
    child.unref();
    child.once('error', error => {
      void BackgroundSupervisor.writeAtomic(files.statePath, { ...state, status: 'failed', error: Guardrails.redactSecrets(String(error?.message || error)).slice(0, 2000), finishedAt: now() }).catch(() => {});
    });
  }

  async _cwd(value) {
    if (value === undefined || value === '') return this.workspace;
    if (value === '.') return this.workspace;
    if (typeof value !== 'string' || path.isAbsolute(value) || value.includes('\\') || value.includes('\0') || value.split('/').some(part => part === '..')) throw Error('Background command cwd must be a relative workspace path without traversal.');
    const target = path.resolve(this.workspace, value);
    const relative = path.relative(this.workspace, target);
    if (!relative || relative.startsWith('..') || path.isAbsolute(relative)) throw Error('Background command cwd must stay below the workspace.');
    const real = await fs.realpath(target);
    if (real !== target) throw Error('Background command cwd cannot traverse symbolic links.');
    const stat = await fs.stat(real);
    if (!stat.isDirectory()) throw Error('Background command cwd must be a directory.');
    return real;
  }

  _public(job, { stream = 'stdout', offset = 0, limit = 8192 } = {}) {
    if (!['stdout', 'stderr'].includes(stream) || !Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(limit) || limit < 1 || limit > 8192) throw Error('Invalid background command output bounds.');
    const buffer = Buffer.isBuffer(job[stream]) ? job[stream] : Buffer.from(job[stream] || '');
    const start = Math.min(offset, buffer.length);
    const end = Math.min(buffer.length, start + limit);
    const result = {
      sessionId: job.sessionId, jobId: job.id, status: job.status === 'starting' ? 'pending' : job.status, command: job.command,
      startedAt: job.startedAt, finishedAt: job.finishedAt || null,
      exitCode: job.exitCode, timedOut: job.timedOut, cancelled: job.cancelled,
      stream, output: Guardrails.redactSecrets(buffer.subarray(start, end).toString('utf8')),
      offset: start, nextOffset: end, outputBytes: buffer.length, outputTruncated: job.outputTruncated,
      ...(job.status === 'uncertain' ? { reconciled: job.reconciled === true, outcomeUnknown: true } : {}),
      ...(job.persistent && ['pending', 'running'].includes(job.status) ? { note: 'The detached command continues independently; persisted output becomes available after it exits.' } : {}),
      ...(job.error ? { error: Guardrails.redactSecrets(job.error).slice(0, 2000) } : {}),
    };
    return result;
  }

  async execute(name, args = {}, { sessionId, callId, allowCommands, signal } = {}) {
    if (this.closed) throw Error('Background command host is closed.');
    if (!TOOL_NAMES.includes(name) || !ID.test(sessionId || '')) throw Error('Unknown background command operation or session.');
    if (signal?.aborted) throw signal.reason || Error('Background command operation cancelled.');
    await this._restoreJobs();
    if (name === 'start_background_command') {
      if (allowCommands !== true) throw Error('Background commands require this session\'s command permission.');
      const { command, args: argv = [], idempotencyKey } = args;
      const requestId = idempotencyKey || (typeof callId === 'string' ? 'host_' + crypto.createHash('sha256').update(callId).digest('hex') : '');
      if (typeof command !== 'string' || !this.allowed.has(command) || !Array.isArray(argv) || argv.length > 100
          || argv.some(item => typeof item !== 'string' || item.includes('\0') || Buffer.byteLength(item) > 8192)
          || Buffer.byteLength(JSON.stringify(argv)) > 32768
          || !ID.test(requestId || '') || idempotencyKey !== undefined && !ID.test(idempotencyKey)) throw Error('Invalid or non-allowlisted background command.');
      const timeoutMs = args.timeoutMs === undefined ? 1800000 : args.timeoutMs;
      if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 1800000) throw Error('Background command timeout must be 1000..1800000 ms.');
      const key = sessionId + ':' + requestId;
      const fingerprint = crypto.createHash('sha256').update(JSON.stringify({ command, argv, cwd: args.cwd || '.', timeoutMs })).digest('hex');
      if (this.idempotency.has(key)) {
        const priorId = this.idempotency.get(key);
        const prior = this.persistent ? await this._refreshPersistentJob(priorId) : this.jobs.get(priorId);
        if (!prior || prior.fingerprint !== fingerprint) throw Error('Background command idempotency key was reused with different arguments.');
        return this._public(prior);
      }
      if (this.persistent) {
        for (const existing of this.jobs.values()) await this._refreshPersistentJob(existing.id);
      }
      const live = [...this.jobs.values()].filter(job => job.sessionId === sessionId && blocksCapacity(job));
      if (live.length >= this.maxConcurrent) throw Error('This session has reached its background command limit.');
      if ([...this.jobs.values()].filter(blocksCapacity).length >= MAX_ACTIVE_TOTAL) throw Error('The host has reached its background command limit.');
      if (this.jobs.size >= MAX_RETAINED) {
        const terminal = [...this.jobs.values()].find(job => !blocksCapacity(job));
        if (!terminal) throw Error('Background command history is full.');
        this.jobs.delete(terminal.id);
        this.idempotency.delete(terminal.sessionId + ':' + terminal.requestId);
        if (this.persistent) {
          const files = BackgroundSupervisor.pathsFor(this.storageRoot, this.workspace, terminal.id);
          await Promise.all([files.statePath, files.requestPath, files.cancelPath, files.claimPath].map(file => fs.unlink(file).catch(() => {})));
        }
      }
      const cwd = await this._cwd(args.cwd);
      const preview = Guardrails.redactValue({ command, args: argv, cwd: path.relative(this.workspace, cwd) || '.', timeoutMs });
      if (!await this.confirm({ kind: 'background_command', tool: name, sessionId, command: preview.command, args: preview.args, cwd: preview.cwd, timeoutMs: preview.timeoutMs })) {
        return { sessionId, jobId: null, status: 'cancelled', command, startedAt: null, finishedAt: now(), exitCode: null, timedOut: false, cancelled: true, output: '', note: 'The user declined to start this background command.' };
      }
      if (signal?.aborted) throw signal.reason || Error('Background command operation cancelled.');
      const id = 'bg_' + crypto.randomBytes(16).toString('hex');
      const job = { id, sessionId, requestId, command, fingerprint, status: this.persistent ? 'starting' : 'pending', startedAt: now(), finishedAt: null, exitCode: null, timedOut: false, cancelled: false, stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), outputTruncated: false, error: '', child: null, timer: null };
      this.jobs.set(id, job);
      this.idempotency.set(key, id);
      try {
        if (this.persistent) {
          await this._launchPersistent(job, { executable: this.allowed.get(command), args: argv, cwd, timeoutMs });
          return this._public(await this._refreshPersistentJob(id) || job);
        }
        const child = spawn(this.allowed.get(command), argv, { cwd, shell: false, windowsHide: true, detached: process.platform !== 'win32', stdio: ['ignore', 'pipe', 'pipe'] });
        job.child = child;
        job.status = 'running';
        const append = (stream, chunk) => {
          const room = Math.max(0, LIMIT - job[stream].length);
          if (chunk.length > room) job.outputTruncated = true;
          if (room) job[stream] = Buffer.concat([job[stream], chunk.subarray(0, room)]);
        };
        child.stdout.on('data', chunk => append('stdout', chunk));
        child.stderr.on('data', chunk => append('stderr', chunk));
        child.on('error', error => { job.status = 'failed'; job.error = String(error.message || error).slice(0, 2000); job.finishedAt = now(); });
        child.on('close', (code, sig) => {
          clearTimeout(job.timer); clearTimeout(job.killTimer); job.child = null;
          job.exitCode = Number.isInteger(code) ? code : null;
          job.finishedAt = now();
          if (job.cancelled) job.status = 'cancelled';
          else if (job.timedOut) job.status = 'failed';
          else if (code === 0) job.status = 'succeeded';
          else { job.status = 'failed'; if (!job.error) job.error = sig ? 'Process ended from signal ' + sig : 'Process exited with code ' + String(code); }
        });
        job.timer = setTimeout(() => { job.timedOut = true; this._kill(job); }, timeoutMs);
        job.timer.unref?.();
      } catch (error) {
        job.status = 'failed'; job.error = String(error.message || error).slice(0, 2000); job.finishedAt = now();
        if (this.persistent) {
          const files = BackgroundSupervisor.pathsFor(this.storageRoot, this.workspace, id);
          await fs.unlink(files.requestPath).catch(() => {});
          const state = await BackgroundSupervisor.readState(files.statePath).catch(() => null);
          if (state) await BackgroundSupervisor.writeAtomic(files.statePath, { ...state, status: 'failed', error: Guardrails.redactSecrets(job.error), finishedAt: job.finishedAt, updatedAt: job.finishedAt }).catch(() => {});
        }
      }
      return this._public(job);
    }
    let job = this.jobs.get(args.jobId);
    if (this.persistent) job = await this._refreshPersistentJob(args.jobId);
    if (!job || job.sessionId !== sessionId) throw Error('Background command not found for this session.');
    if (name === 'inspect_background_command') return this._public(job, args);
    if (name === 'reconcile_background_command') {
      if (job.status !== 'uncertain') throw Error('Only an uncertain background command can be reconciled.');
      if (job.reconciled) return this._public(job);
      await this._assertPersistentChildStopped(job);
      const approved = await this.confirm({ kind: 'background_command_reconcile', tool: name, workspace: this.workspace, sessionId, jobId: job.id, command: job.command, status: job.status, error: job.error });
      if (!approved) return { ...this._public(job), note: 'Reconciliation was declined; the uncertain outcome continues to block new background jobs for this session.' };
      await this._assertPersistentChildStopped(job);
      job.reconciled = true;
      if (this.persistent) {
        const files = BackgroundSupervisor.pathsFor(this.storageRoot, this.workspace, job.id);
        const state = await BackgroundSupervisor.readState(files.statePath);
        if (!state || state.sessionId !== sessionId || state.status !== 'uncertain') throw Error('Background job state changed during reconciliation.');
        await BackgroundSupervisor.writeAtomic(files.statePath, { ...state, reconciled: true, reconciledAt: now(), updatedAt: now() });
      }
      return { ...this._public(job), note: 'The user reviewed the uncertain outcome. No success is claimed and no side effects were undone.' };
    }
    if (job.persistent && ['pending', 'running', 'uncertain'].includes(job.status)) {
      const files = BackgroundSupervisor.pathsFor(this.storageRoot, this.workspace, job.id);
      await fs.writeFile(files.cancelPath, sessionId, { flag: 'wx', mode: 0o600 }).catch(error => { if (error.code !== 'EEXIST') throw error; });
      const until = Date.now() + 2000;
      while (Date.now() < until) {
        await new Promise(resolve => setTimeout(resolve, 100));
        job = await this._refreshPersistentJob(args.jobId) || job;
        if (!['pending', 'running', 'uncertain'].includes(job.status)) return this._public(job);
      }
      const runnerAlive = await processMatches(job.runnerPid, job.runnerIdentity);
      if (runnerAlive === false) {
        const childAlive = await processMatches(job.childPid, job.childIdentity);
        if (childAlive === true) {
          await this._signalPersistentChild(job, 'SIGTERM');
          await new Promise(resolve => setTimeout(resolve, 750));
          if (await processMatches(job.childPid, job.childIdentity) === true) await this._signalPersistentChild(job, 'SIGKILL');
        }
        job.status = 'uncertain';
        await BackgroundSupervisor.writeAtomic(files.statePath, { ...(await BackgroundSupervisor.readState(files.statePath)), status: 'uncertain', cancelled: true, error: 'Cancellation was requested, but the job supervisor stopped before confirming its outcome.', updatedAt: now() });
      }
      return this._public(job);
    }
    if (job.child && ['pending', 'running'].includes(job.status)) {
      job.cancelled = true;
      this._kill(job);
      await Promise.race([new Promise(resolve => job.child?.once('close', resolve)), new Promise(resolve => setTimeout(resolve, 1500))]);
      if (job.child && job.status === 'running') job.status = 'uncertain';
    }
    return this._public(job);
  }

  _kill(job) {
    const child = job.child;
    if (!child || !child.pid) return;
    try { if (process.platform !== 'win32') process.kill(-child.pid, 'SIGTERM'); else child.kill(); } catch { try { child.kill(); } catch {} }
    if (!job.killTimer) {
      job.killTimer = setTimeout(() => {
        if (!job.child) return;
        try { if (process.platform !== 'win32') process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch { try { child.kill('SIGKILL'); } catch {} }
      }, 750);
      job.killTimer.unref?.();
    }
  }

  async close() {
    this.closed = true;
    if (this.persistent) return;
    const live = [...this.jobs.values()].filter(job => job.child);
    for (const job of live) { job.cancelled = true; this._kill(job); }
    await Promise.all(live.map(job => Promise.race([new Promise(resolve => job.child?.once('close', resolve)), new Promise(resolve => setTimeout(resolve, 2000))])));
    for (const job of live) { clearTimeout(job.timer); clearTimeout(job.killTimer); if (job.child) job.status = 'uncertain'; }
  }
}

module.exports = { BackgroundCommandHost, TOOL_DEFINITIONS, TOOL_NAMES, MAX_ACTIVE_PER_SESSION, MAX_ACTIVE_TOTAL, MAX_RETAINED };
