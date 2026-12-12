'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const net = require('node:net');
const { spawn } = require('node:child_process');
const Cli = require('./multiplexer-cli.cjs');

const KIND = 'rabbithole-multiplexer-cli-runtime';
const VERSION = 1;
const MAX_STATE_BYTES = 384 * 1024;
const MAX_EVENTS = 16;
const MAX_EVENT_BYTES = 2000;
const MAX_RUNTIME_RECORDS = 500;
const RUNTIME_RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const POLL_MS = 250;
const STARTUP_TIMEOUT_MS = 15_000;
const TERMINAL = new Set(['complete', 'failed', 'cancelled', 'interrupted']);

function safeId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw Error('Invalid detached CLI task ID.');
  return value;
}

function pathsFor(storageRoot, workspaceRoot, taskId) {
  const key = crypto.createHash('sha256').update(path.resolve(storageRoot) + '\0' + path.resolve(workspaceRoot) + '\0' + safeId(taskId)).digest('hex').slice(0, 40);
  const directory = path.join(storageRoot, 'multiplexer-cli-runtime');
  const socketPath = process.platform === 'win32' ? `\\\\.\\pipe\\rabbithole-mux-${key}` : path.join('/tmp', `rhm-${key}.sock`);
  return { key, directory, statePath: path.join(directory, key + '.json'), requestPath: path.join(directory, key + '.request.json'), mcpConfigPath: path.join(directory, key + '.mcp.json'), socketPath };
}

function tailUtf8(previous, text, limit) {
  let buffer = Buffer.concat([Buffer.from(previous || '', 'utf8'), Buffer.from(text, 'utf8')]);
  if (buffer.length > limit) buffer = buffer.subarray(buffer.length - limit);
  while (buffer.length && (buffer[0] & 0xc0) === 0x80) buffer = buffer.subarray(1);
  return buffer.toString('utf8');
}

async function writeAtomic(filePath, value) {
  const temp = filePath + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
  await fs.writeFile(temp, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  await fs.rename(temp, filePath);
}

async function ensurePrivateDirectory(directory) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Detached CLI runtime storage must be a real directory.');
  if (process.platform !== 'win32') await fs.chmod(directory, 0o700);
}

async function readState(statePath) {
  try {
    const stat = await fs.stat(statePath);
    if (!stat.isFile() || stat.size > MAX_STATE_BYTES) return null;
    const raw = JSON.parse(await fs.readFile(statePath, 'utf8'));
    if (!raw || raw.kind !== KIND || raw.version !== VERSION || typeof raw.taskId !== 'string'
      || (raw.workerPid !== null && raw.workerPid !== undefined && (!Number.isSafeInteger(raw.workerPid) || raw.workerPid < 1))
      || (raw.cliPid !== null && raw.cliPid !== undefined && (!Number.isSafeInteger(raw.cliPid) || raw.cliPid < 1))
      || !['starting', 'running', ...TERMINAL].includes(raw.status)) return null;
    return raw;
  } catch (error) { if (error.code === 'ENOENT') return null; throw Error('Detached CLI runtime state is unreadable.'); }
}

function processIsAlive(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return null;
  try { process.kill(pid, 0); return true; }
  catch (error) { return error.code === 'EPERM' ? true : error.code === 'ESRCH' ? false : null; }
}

// PID liveness alone is not an identity: after a crash the OS may reuse a PID.
// Compare start identity where the host exposes it, and fail closed otherwise.
async function processIdentity(pid) {
  if (!Number.isSafeInteger(pid) || pid < 1) return null;
  if (process.platform === 'linux') {
    try {
      const stat = await fs.readFile(`/proc/${pid}/stat`, 'utf8');
      const close = stat.lastIndexOf(')');
      if (close < 0) return null;
      const startTicks = stat.slice(close + 2).trim().split(/\s+/)[19];
      return /^\d+$/.test(startTicks || '') ? `linux:${startTicks}` : null;
    } catch { return null; }
  }
  if (process.platform === 'darwin') {
    try {
      const { execFile } = require('node:child_process');
      const { promisify } = require('node:util');
      const { stdout } = await promisify(execFile)('/bin/ps', ['-o', 'lstart=', '-p', String(pid)], { timeout: 1000, windowsHide: true });
      const value = stdout.trim();
      return value ? `darwin:${value}` : null;
    } catch { return null; }
  }
  if (process.platform === 'win32') {
    try {
      const { execFile } = require('node:child_process');
      const { promisify } = require('node:util');
      const script = `$p=Get-Process -Id ${pid} -ErrorAction Stop; [Console]::Write($p.StartTime.ToUniversalTime().Ticks)`;
      const { stdout } = await promisify(execFile)('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { timeout: 1500, windowsHide: true });
      const value = stdout.trim();
      return /^\d+$/.test(value) ? `win32:${value}` : null;
    } catch { return null; }
  }
  return null;
}

async function processMatches(pid, expectedIdentity) {
  if (!Number.isSafeInteger(pid) || pid < 1 || typeof expectedIdentity !== 'string' || !expectedIdentity) return null;
  if (processIsAlive(pid) === false) return false;
  const actual = await processIdentity(pid);
  return actual ? actual === expectedIdentity : null;
}

async function pruneRuntimeRecords(directory, keepKey) {
  const files = await fs.readdir(directory, { withFileTypes: true });
  const records = [];
  for (const entry of files) {
    const match = /^([a-f0-9]{40})\.json$/.exec(entry.name);
    if (!entry.isFile() || !match || match[1] === keepKey) continue;
    const filePath = path.join(directory, entry.name);
    const state = await readState(filePath);
    if (!state || !TERMINAL.has(state.status)) continue;
    try { records.push({ key: match[1], mtime: (await fs.stat(filePath)).mtimeMs }); } catch {}
  }
  records.sort((a, b) => a.mtime - b.mtime);
  const remove = new Set(records.filter((item) => Date.now() - item.mtime > RUNTIME_RETENTION_MS).map((item) => item.key));
  const count = files.filter((entry) => entry.isFile() && /^[a-f0-9]{40}\.json$/.test(entry.name)).length;
  let excess = Math.max(0, count - MAX_RUNTIME_RECORDS);
  for (const item of records) if (excess > 0) { remove.add(item.key); excess--; }
  await Promise.all([...remove].map(async (key) => {
    await fs.unlink(path.join(directory, key + '.json')).catch(() => {});
    await fs.unlink(path.join(directory, key + '.request.json')).catch(() => {});
  }));
}

function controlRequest(socketPath, command, timeoutMs = 1000) {
  return new Promise((resolve) => {
    let settled = false, buffer = '';
    const socket = net.createConnection(socketPath);
    const finish = (value) => { if (settled) return; settled = true; clearTimeout(timer); socket.destroy(); resolve(value); };
    const timer = setTimeout(() => finish(null), timeoutMs); timer.unref?.();
    socket.once('connect', () => socket.write(JSON.stringify({ command }) + '\n'));
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (buffer.length > 4096) return finish(null);
      const newline = buffer.indexOf('\n');
      if (newline >= 0) { try { finish(JSON.parse(buffer.slice(0, newline))); } catch { finish(null); } }
    });
    socket.once('error', () => finish(null));
    socket.once('close', () => finish(null));
  });
}

function mcpConfig(paths) {
  return { mcpServers: { rabbithole_task: { command: process.execPath, args: [__filename, '--mcp', paths.socketPath], env: {} } } };
}

class MultiplexerCliSupervisor {
  constructor({ storageRoot, nodePath = process.execPath, workerPath = __filename } = {}) {
    if (typeof storageRoot !== 'string' || !path.isAbsolute(storageRoot)) throw Error('Detached CLI runtime needs an absolute extension storage path.');
    this.storageRoot = storageRoot;
    this.nodePath = nodePath;
    this.workerPath = workerPath;
    this.children = new Map();
  }

  paths(workspaceRoot, taskId) { return pathsFor(this.storageRoot, workspaceRoot, taskId); }

  async inspect(workspaceRoot, taskId) {
    const paths = this.paths(workspaceRoot, taskId);
    let state = await readState(paths.statePath);
    if (!state) return null;
    const control = ['starting', 'running'].includes(state.status) ? await controlRequest(paths.socketPath, 'status', 400) : null;
    const stale = ['starting', 'running'].includes(state.status) && !control?.ok && Date.now() - state.updatedAt > 15_000;
    if (stale) {
      state = { ...state, status: 'interrupted', updatedAt: Date.now() };
      if (!state.cliPid) await fs.unlink(paths.requestPath).catch(() => {});
    }
    if (state.status === 'interrupted') {
      const supervisorMatches = await processMatches(state.workerPid, state.workerIdentity);
      const cliKnown = Number.isSafeInteger(state.cliPid) && state.cliPid > 0;
      const cliMatches = await processMatches(state.cliPid, state.cliIdentity);
      const safeToRestart = cliKnown && supervisorMatches === false && cliMatches === false;
      const reason = safeToRestart
        ? 'Detached supervisor and CLI process are gone; inspect the worktree before retrying.'
        : cliMatches === true
          ? 'Detached supervisor was lost, but its CLI process may still be running; inspect it before retrying.'
          : supervisorMatches === true
            ? 'The detached supervisor may still be active; automatic restart is unsafe until it exits.'
          : !cliKnown
            ? 'The CLI process ID was not recorded, so automatic restart is unsafe; inspect the worktree before retrying.'
            : 'Could not confirm that the recorded process identities exited; inspect before retrying.';
      if (state.safeToRestart !== safeToRestart || state.reason !== reason || stale) {
        state = { ...state, safeToRestart, reason };
        await writeAtomic(paths.statePath, state);
      } else state.safeToRestart = safeToRestart;
    }
    return state;
  }

  async start(task, { workspaceRoot, processWorkspaceRoot = workspaceRoot, timeoutMs = 0, signal } = {}) {
    if (!task || task.executor !== 'cli' || !task.cli) throw Error('Detached CLI runtime requires a configured CLI task.');
    if (typeof workspaceRoot !== 'string' || !path.isAbsolute(workspaceRoot)) throw Error('Detached CLI runtime requires an absolute worktree path.');
    if (typeof processWorkspaceRoot !== 'string' || !path.isAbsolute(processWorkspaceRoot)) throw Error('Detached CLI runtime requires an absolute execution worktree path.');
    if (signal?.aborted) throw Error('CLI task was cancelled before launch.');
    const config = Cli.normalizeConfig(task.cli);
    const paths = this.paths(workspaceRoot, task.id);
    await ensurePrivateDirectory(paths.directory);
    await pruneRuntimeRecords(paths.directory, paths.key);
    const previous = await this.inspect(workspaceRoot, task.id);
    if (previous?.status === 'running' || previous?.status === 'starting') throw Error('A detached CLI process is already active for this task.');
    if (previous?.status === 'interrupted'
      && ((await processMatches(previous.workerPid, previous.workerIdentity)) !== false
        || (await processMatches(previous.cliPid, previous.cliIdentity)) !== false)) throw Error('A previous detached supervisor or CLI process may still be active, or its identity is unknown. Inspect it before retrying this task.');
    if (process.platform !== 'win32') {
      const live = await controlRequest(paths.socketPath, 'status', 250);
      if (live?.ok) throw Error('A detached CLI supervisor is already active for this task.');
      try {
        const socketStat = await fs.lstat(paths.socketPath);
        if (!socketStat.isSocket()) throw Error('Detached CLI control path exists and is not a socket.');
        await fs.unlink(paths.socketPath);
      } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const request = { kind: KIND, version: VERSION, taskId: task.id, config, goal: String(task.goal || ''), workspaceRoot: processWorkspaceRoot, timeoutMs, mcpConfigPath: paths.mcpConfigPath };
    if (Buffer.byteLength(JSON.stringify(request), 'utf8') > 64 * 1024) throw Error('Detached CLI launch request exceeds 64 KB.');
    await fs.unlink(paths.requestPath).catch(() => {});
    await fs.writeFile(paths.requestPath, JSON.stringify(request), { mode: 0o600, flag: 'wx' });
    const initial = { kind: KIND, version: VERSION, taskId: task.id, status: 'starting', workerPid: null, workerIdentity: '', cliPid: null, cliIdentity: '', safeToRestart: false, startedAt: Date.now(), updatedAt: Date.now(), outputTail: '', outputBytes: 0, outputTruncated: false, events: [], nextEvent: 1, summary: '', reason: '', receipt: null };
    await writeAtomic(paths.statePath, initial);
    const childEnv = {};
    for (const key of ['PATH', 'HOME', 'USERPROFILE', 'TMPDIR', 'TMP', 'TEMP', 'SYSTEMROOT', 'WINDIR', 'LANG', 'LC_ALL', 'TERM']) if (process.env[key]) childEnv[key] = process.env[key];
    childEnv.ELECTRON_RUN_AS_NODE = '1';
    const child = spawn(this.nodePath, [this.workerPath, '--worker', paths.statePath, paths.requestPath, paths.socketPath], {
      detached: true, stdio: 'ignore', windowsHide: true, env: childEnv,
    });
    child.unref();
    this.children.set(paths.key, child);
    child.once('error', (error) => {
      void fs.unlink(paths.requestPath).catch(() => {});
      void readState(paths.statePath).then((state) => state && writeAtomic(paths.statePath, { ...state, status: 'failed', reason: String(error.message || 'Could not start detached CLI supervisor').slice(0, 240), updatedAt: Date.now() })).catch(() => {});
    });
    child.once('close', () => { if (this.children.get(paths.key) === child) this.children.delete(paths.key); });
    let ready = false, abortRequested = !!signal?.aborted;
    const abort = () => {
      abortRequested = true;
      if (ready) void this.stop(workspaceRoot, task.id);
    };
    signal?.addEventListener('abort', abort, { once: true });
    const deadline = Date.now() + STARTUP_TIMEOUT_MS;
    try {
      for (;;) {
        const state = await readState(paths.statePath);
        if (state?.status === 'running') break;
        if (state && state.status !== 'starting') throw Error(state.reason || `Detached CLI supervisor failed during startup (${state.status}).`);
        if (child.exitCode !== null || child.signalCode !== null) {
          await new Promise(resolve => setTimeout(resolve, 25));
          const exited = await readState(paths.statePath);
          if (exited?.status === 'running') break;
          if (exited?.status !== 'starting') throw Error(exited?.reason || 'Detached CLI supervisor exited during startup.');
          throw Error('Detached CLI supervisor exited before becoming ready.');
        }
        if (Date.now() >= deadline) {
          child.kill('SIGTERM');
          const failed = { ...state, status: 'failed', reason: 'Detached CLI supervisor did not become ready before the startup deadline.', updatedAt: Date.now() };
          await writeAtomic(paths.statePath, failed);
          await fs.unlink(paths.requestPath).catch(() => {});
          throw Error(failed.reason);
        }
        await new Promise(resolve => setTimeout(resolve, 25));
      }
      ready = true;
      if (abortRequested || signal?.aborted) abort();
      return { key: paths.key, taskId: task.id, workspaceRoot, statePath: paths.statePath };
    } catch (error) {
      signal?.removeEventListener('abort', abort);
      throw error;
    }
  }

  async stop(workspaceRoot, taskId) {
    const paths = this.paths(workspaceRoot, taskId);
    const child = this.children.get(paths.key);
    if (child) { try { child.kill('SIGTERM'); return true; } catch {} }
    const state = await readState(paths.statePath);
    if (!state || !['running', 'starting'].includes(state.status)) return false;
    const response = await controlRequest(paths.socketPath, 'stop');
    return response?.ok === true;
  }

  async wait(job, { signal, onOutput = () => {} } = {}) {
    let cursor = 0;
    for (;;) {
      if (signal?.aborted) { await this.stop(job.workspaceRoot, job.taskId); }
      let state = await readState(job.statePath);
      if (!state) throw Error('Detached CLI task state disappeared.');
      for (const event of state.events || []) {
        if (event.sequence <= cursor) continue;
        cursor = event.sequence;
        try { onOutput({ stream: event.stream, text: event.text }); } catch {}
      }
      if (TERMINAL.has(state.status)) return state;
      // Keep the poll referenced: it is the only handle that can resume this
      // await, so unreferencing it lets the loop drain before the next check.
      await new Promise((resolve) => { setTimeout(resolve, POLL_MS); });
    }
  }

  async run(task, options = {}) {
    const job = await this.start(task, options);
    return this.wait(job, options);
  }
}

async function runWorker(statePath, requestPath, socketPath) {
  const stateResolved = path.resolve(statePath), requestResolved = path.resolve(requestPath);
  if (path.dirname(stateResolved) !== path.dirname(requestResolved) || !stateResolved.endsWith('.json') || !requestResolved.endsWith('.request.json')) throw Error('Invalid detached CLI worker paths.');
  const requestStat = await fs.stat(requestResolved);
  if (!requestStat.isFile() || requestStat.size > 64 * 1024) throw Error('Detached CLI request is invalid or too large.');
  const request = JSON.parse(await fs.readFile(requestResolved, 'utf8'));
  if (!request || request.kind !== KIND || request.version !== VERSION || typeof request.taskId !== 'string') throw Error('Detached CLI request has an unsupported format.');
  if (!request.config || !Array.isArray(request.config.args) || typeof request.goal !== 'string' || typeof request.workspaceRoot !== 'string') throw Error('Detached CLI request is incomplete.');
  await fs.unlink(requestResolved).catch(() => {});
  const prior = await readState(stateResolved);
  if (!prior || prior.taskId !== request.taskId || prior.status !== 'starting') throw Error('Detached CLI task state changed before launch.');
  let state = { ...prior, status: 'starting', workerPid: process.pid, workerIdentity: await processIdentity(process.pid) || '', updatedAt: Date.now() };
  let stateWrite = Promise.resolve();
  const persist = () => { state.updatedAt = Date.now(); stateWrite = stateWrite.catch(() => {}).then(() => writeAtomic(stateResolved, state)); return stateWrite; };
  const controller = new AbortController();
  const stop = () => controller.abort();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  const controlServer = net.createServer((socket) => {
    let input = '';
    socket.on('data', (chunk) => {
      input += chunk.toString('utf8');
      if (input.length > 4096) { socket.destroy(); return; }
      const newline = input.indexOf('\n');
      if (newline < 0) return;
      let requestMessage;
      try { requestMessage = JSON.parse(input.slice(0, newline)); } catch { socket.end('{"ok":false}\n'); return; }
      if (requestMessage.command === 'stop') { controller.abort(); socket.end('{"ok":true}\n'); }
      else if (requestMessage.command === 'status') socket.end(JSON.stringify({ ok: true, taskId: state.taskId, status: state.status, updatedAt: state.updatedAt, summary: state.summary, reason: state.reason, receipt: state.receipt }) + '\n');
      else if (requestMessage.command === 'read_output') { void stateWrite.then(() => socket.end(JSON.stringify({ ok: true, status: state.status, outputTail: state.outputTail, outputBytes: state.outputBytes, outputTruncated: state.outputTruncated }) + '\n')); }
      else socket.end('{"ok":false}\n');
    });
  });
  await new Promise((resolve, reject) => { controlServer.once('error', reject); controlServer.listen(socketPath, resolve); });
  if (process.platform !== 'win32') await fs.chmod(socketPath, 0o600);
  state.status = 'running';
  await persist();
  const redact = (value) => require('./agent-library.cjs').redactSecrets(String(value));
  let outputWriteTimer = null;
  const appendEvent = (event) => {
    const text = redact(event.text).slice(0, MAX_EVENT_BYTES);
    state.outputTail = tailUtf8(state.outputTail, `[${event.stream}] ${text}\n`, require('./multiplexer-model.cjs').MAX_TASK_OUTPUT_BYTES);
    state.events.push({ sequence: state.nextEvent++, stream: event.stream, text });
    if (state.events.length > MAX_EVENTS) state.events.splice(0, state.events.length - MAX_EVENTS);
    if (!outputWriteTimer) outputWriteTimer = setTimeout(() => { outputWriteTimer = null; void persist(); }, 250);
    outputWriteTimer.unref?.();
  };
  try {
    const configWithMcp = request.config.args.some((arg) => arg.includes(Cli.MCP_CONFIG_TOKEN));
    let mcpConfigPath = '';
    if (configWithMcp) {
      mcpConfigPath = request.mcpConfigPath;
      await fs.writeFile(mcpConfigPath, JSON.stringify(mcpConfig({ socketPath })), { mode: 0o600 });
    }
    const cliConfig = configWithMcp ? { ...request.config, args: request.config.args.map((arg) => arg.split(Cli.MCP_CONFIG_TOKEN).join(mcpConfigPath)) } : request.config;
    const result = await Cli.run(cliConfig, { goal: request.goal, workspaceRoot: request.workspaceRoot, timeoutMs: request.timeoutMs, signal: controller.signal, redact, onOutput: appendEvent, onSpawn: async (pid) => {
      if (!Number.isSafeInteger(pid) || pid < 1) throw Error('Could not record the detached CLI process identity.');
      state.cliPid = pid; state.cliIdentity = await processIdentity(pid) || ''; await persist();
    } });
    if (outputWriteTimer) { clearTimeout(outputWriteTimer); outputWriteTimer = null; }
    state = { ...state, status: result.status === 'complete' ? 'complete' : result.status === 'cancelled' ? 'cancelled' : 'failed', outputTail: tailUtf8(state.outputTail, '', require('./multiplexer-model.cjs').MAX_TASK_OUTPUT_BYTES), outputBytes: result.receipt.outputBytes, outputTruncated: result.receipt.outputTruncated, summary: redact(result.summary || '').slice(-4000), receipt: result.receipt,
      reason: result.status === 'complete' ? 'CLI task completed' : result.receipt.cancelled ? 'CLI task stopped' : result.receipt.timedOut ? 'CLI task timed out' : result.receipt.outputTruncated ? 'CLI output exceeded the 1 MiB limit' : `CLI exited ${result.receipt.exitCode ?? 'without an exit code'}`, updatedAt: Date.now() };
    await persist();
  } catch (error) {
    if (outputWriteTimer) { clearTimeout(outputWriteTimer); outputWriteTimer = null; }
    state = { ...state, status: controller.signal.aborted ? 'cancelled' : 'failed', reason: redact(error.message || 'Detached CLI task failed').slice(0, 240), updatedAt: Date.now() };
    await persist();
  } finally {
    process.removeListener('SIGTERM', stop); process.removeListener('SIGINT', stop);
    await new Promise((resolve) => controlServer.close(resolve));
    if (request.mcpConfigPath) await fs.unlink(request.mcpConfigPath).catch(() => {});
    if (process.platform !== 'win32') await fs.unlink(socketPath).catch(() => {});
  }
}

if (require.main === module && process.argv[2] === '--worker') {
  runWorker(process.argv[3], process.argv[4], process.argv[5]).catch(async (error) => {
    try {
      const statePath = path.resolve(process.argv[3]);
      const state = await readState(statePath);
      if (state) await writeAtomic(statePath, { ...state, status: 'failed', reason: String(error.message || 'Detached CLI worker failed').slice(0, 240), updatedAt: Date.now() });
    } catch {}
    process.exitCode = 1;
  });
}

async function runMcpServer(socketPath) {
  const readline = require('node:readline');
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
  const call = (command) => new Promise((resolve) => {
    let buffer = '';
    const socket = net.createConnection(socketPath);
    const timer = setTimeout(() => { socket.destroy(); resolve(null); }, 1500);
    socket.once('connect', () => socket.write(JSON.stringify({ command }) + '\n'));
    socket.on('data', (chunk) => { buffer += chunk.toString('utf8'); if (buffer.length > 128 * 1024) { clearTimeout(timer); socket.destroy(); resolve(null); return; } const at = buffer.indexOf('\n'); if (at >= 0) { clearTimeout(timer); socket.destroy(); try { resolve(JSON.parse(buffer.slice(0, at))); } catch { resolve(null); } } });
    socket.once('error', () => { clearTimeout(timer); resolve(null); });
  });
  const tools = [{ name: 'task_status', description: 'Read status and completion receipt for this task.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }, { name: 'terminal_read', description: 'Read the bounded, redacted output tail for this task.', inputSchema: { type: 'object', properties: {}, additionalProperties: false } }];
  input.on('line', async (line) => {
    let message; try { message = JSON.parse(line); } catch { return; }
    if (message.method === 'initialize') send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: message.params?.protocolVersion || '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'rabbithole-task', version: '1.0.0' } } });
    else if (message.method === 'notifications/initialized' || message.method === 'notifications/cancelled') {}
    else if (message.method === 'tools/list') send({ jsonrpc: '2.0', id: message.id, result: { tools } });
    else if (message.method === 'tools/call') {
      const name = message.params?.name;
      const result = name === 'task_status' ? await call('status') : name === 'terminal_read' ? await call('read_output') : null;
      const ok = result?.ok === true && (name === 'task_status' || name === 'terminal_read');
      send({ jsonrpc: '2.0', id: message.id, result: ok ? { content: [{ type: 'text', text: JSON.stringify(result) }], isError: false } : { content: [{ type: 'text', text: 'Task control service is unavailable or the tool name is invalid.' }], isError: true } });
    } else if (message.id !== undefined) send({ jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Method not found' } });
  });
}
if (require.main === module && process.argv[2] === '--mcp') runMcpServer(process.argv[3]).catch(() => { process.exitCode = 1; });

module.exports = { MultiplexerCliSupervisor, KIND, VERSION, MAX_STATE_BYTES, MAX_EVENTS, MAX_EVENT_BYTES, pathsFor, readState, runWorker, processIdentity, processMatches, mcpConfig };
