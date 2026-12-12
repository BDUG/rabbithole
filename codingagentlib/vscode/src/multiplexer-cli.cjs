'use strict';

const path = require('node:path');
const fs = require('node:fs/promises');
const fsSync = require('node:fs');
const { spawn } = require('node:child_process');
const { StringDecoder } = require('node:string_decoder');

const MAX_ARGS = 32;
const MAX_ARG_BYTES = 4096;
const MAX_OUTPUT_BYTES = 1024 * 1024;
const MAX_RESULT_SUMMARY_BYTES = 4000;
const MAX_TIMEOUT_MS = 24 * 60 * 60 * 1000;
const DEFAULT_TIMEOUT_MS = 30 * 60 * 1000;
const PROMPT_TOKEN = '{{goal}}';
const WORKSPACE_TOKEN = '{{workspace}}';
const MCP_CONFIG_TOKEN = '{{mcp-config}}';

function appendUtf8Tail(current, value, maxBytes) {
  const combined = Buffer.concat([Buffer.from(current, 'utf8'), Buffer.from(value, 'utf8')]);
  let start = Math.max(0, combined.length - maxBytes);
  while (start < combined.length && (combined[start] & 0xc0) === 0x80) start++;
  return combined.subarray(start).toString('utf8');
}

function createOutputStream(stream, onOutput, redact, onCapture = () => {}) {
  const decoder = new StringDecoder('utf8');
  let pending = '';
  const emit = (text) => {
    if (!text) return;
    const safeText = String(redact(text));
    try { onOutput({ stream, text: safeText.slice(0, 16_000) }); } catch {}
    try { onCapture(stream, safeText); } catch {}
  };
  return {
    write(chunk) {
      pending += decoder.write(chunk);
      // Keep the last two words intact so credentials cannot escape when a
      // provider CLI divides a token across OS pipe chunks. Keep a short
      // suffix as well to recognize a private-key header split at any byte.
      const boundaries = [...pending.matchAll(/\s+/g)].map((match) => match.index + match[0].length);
      let safe = boundaries.length >= 3 ? boundaries[boundaries.length - 3] : 0;
      safe = Math.min(safe, Math.max(0, pending.length - 128));
      const keyStart = pending.search(/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/);
      if (keyStart >= 0) {
        const keyEnd = pending.indexOf('-----END ', keyStart);
        if (keyEnd < 0 || keyEnd >= safe) safe = Math.min(safe, keyStart);
      }
      if (safe > 0) { emit(pending.slice(0, safe)); pending = pending.slice(safe); }
    },
    end() {
      pending += decoder.end();
      emit(pending);
      pending = '';
    },
  };
}

function normalizeConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Configure a CLI executable and argument list.');
  const executable = typeof raw.executable === 'string' ? raw.executable.trim() : '';
  if (!path.isAbsolute(executable) || Buffer.byteLength(executable) > 1024 || /[\0\r\n]/.test(executable)) throw Error('CLI executable must be an absolute executable path without control characters.');
  if (process.platform === 'win32' && /\.(?:bat|cmd)$/i.test(executable)) throw Error('Batch files require shell interpretation and are not supported as CLI agents.');
  if (!Array.isArray(raw.args) || raw.args.length > MAX_ARGS) throw Error('CLI arguments must be a JSON array with at most 32 entries.');
  const args = raw.args.map((value, index) => {
    if (typeof value !== 'string' || Buffer.byteLength(value) > MAX_ARG_BYTES || /[\0\r\n]/.test(value)) throw Error('CLI argument ' + (index + 1) + ' must be a single line of at most 4096 bytes.');
    if (/^--?(?:api[-_]?key|token|password|secret)(?:=|$)/i.test(value)) throw Error('Do not put credentials in CLI arguments; use the CLI credential store or environment.');
    return value;
  });
  if (!args.some((value) => value.includes(PROMPT_TOKEN))) throw Error('Include {{goal}} in one CLI argument so the task prompt is passed explicitly.');
  if (args.reduce((sum, value) => sum + Buffer.byteLength(value), 0) > 16 * 1024) throw Error('Combined CLI arguments exceed 16 KB.');
  return { executable, args };
}

function expandArgs(config, { goal, workspaceRoot, mcpConfigPath = '' }) {
  const normalized = normalizeConfig(config);
  if (typeof goal !== 'string' || !goal.trim() || Buffer.byteLength(goal) > 20_000) throw Error('CLI task goal is missing or exceeds 20 KB.');
  if (typeof workspaceRoot !== 'string' || !path.isAbsolute(workspaceRoot)) throw Error('CLI task requires an absolute worktree path.');
  return normalized.args.map((value) => value.split(PROMPT_TOKEN).join(goal).split(WORKSPACE_TOKEN).join(workspaceRoot).split(MCP_CONFIG_TOKEN).join(mcpConfigPath));
}

async function run(config, { goal, workspaceRoot, timeoutMs = 0, signal, onOutput = () => {}, onSpawn = () => {}, redact = (value) => value } = {}) {
  const prepared = await prepare(config, { goal, workspaceRoot });
  const { args, cwd, executable } = prepared;
  const timeout = timeoutMs || DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT_MS) throw Error('CLI task timeout must be 1 ms through 24 hours.');
  if (signal?.aborted) return { status: 'cancelled', receipt: { executable: path.basename(executable), startedAt: Date.now(), finishedAt: Date.now(), exitCode: null, timedOut: false, cancelled: true, outputBytes: 0, outputTruncated: false } };

  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    let child, timer, killTimer, outputBytes = 0, outputSummary = '', outputTruncated = false, timedOut = false, cancelled = false, settled = false;
    const capture = (stream, text) => { outputSummary = appendUtf8Tail(outputSummary, `[${stream}] ${text}\n`, MAX_RESULT_SUMMARY_BYTES); };
    const outputStreams = {
      stdout: createOutputStream('stdout', onOutput, redact, capture),
      stderr: createOutputStream('stderr', onOutput, redact, capture),
    };
    const finish = (error, code = null, exitSignal = null) => {
      if (settled) return;
      settled = true; clearTimeout(timer); clearTimeout(killTimer); signal?.removeEventListener('abort', abort);
      if (error) return reject(error);
      const status = cancelled ? 'cancelled' : timedOut || outputTruncated || code !== 0 ? 'failed' : 'complete';
      resolve({ status, summary: outputSummary, receipt: { executable: path.basename(executable), startedAt, finishedAt: Date.now(), exitCode: Number.isInteger(code) ? code : null,
        signal: typeof exitSignal === 'string' ? exitSignal.slice(0, 20) : '', timedOut, cancelled, outputBytes, outputTruncated } });
    };
    const terminate = () => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGTERM'); else child.kill('SIGTERM'); }
      catch { try { child.kill('SIGTERM'); } catch {} }
      killTimer = setTimeout(() => {
        try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); }
        catch { try { child.kill('SIGKILL'); } catch {} }
      }, 1500);
      killTimer.unref?.();
    };
    const abort = () => { cancelled = true; terminate(); };
    try {
      const env = {};
      for (const key of ['HOME', 'USERPROFILE', 'TMPDIR', 'TMP', 'TEMP', 'SYSTEMROOT', 'WINDIR', 'LANG', 'LC_ALL', 'TERM']) if (process.env[key]) env[key] = process.env[key];
      if (process.platform === 'win32') for (const key of ['PATHEXT', 'COMSPEC']) if (process.env[key]) env[key] = process.env[key];
      const pathEntries = process.platform === 'win32'
        ? [path.dirname(executable), process.env.SYSTEMROOT && path.join(process.env.SYSTEMROOT, 'System32')].filter(Boolean)
        : [path.dirname(executable), '/usr/local/bin', '/usr/local/sbin', '/usr/bin', '/usr/sbin', '/bin', '/sbin', '/opt/homebrew/bin', '/opt/homebrew/sbin'];
      env.PATH = [...new Set(pathEntries)].join(path.delimiter);
      child = spawn(executable, args, { cwd, env, shell: false, detached: process.platform !== 'win32', windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'] });
    } catch (error) { finish(error); return; }
    let onSpawnError = null;
    const spawnReady = Promise.resolve().then(() => onSpawn(Number.isSafeInteger(child.pid) ? child.pid : null)).catch((error) => {
      onSpawnError = error;
      cancelled = true;
      terminate();
    });
    const receive = (kind) => (chunk) => {
      if (settled) return;
      const buffer = Buffer.from(chunk), remaining = MAX_OUTPUT_BYTES - outputBytes;
      const accepted = buffer.subarray(0, Math.max(0, remaining));
      outputBytes += accepted.length;
      if (accepted.length) outputStreams[kind].write(accepted);
      if (accepted.length < buffer.length) { outputTruncated = true; terminate(); }
    };
    child.stdout.on('data', receive('stdout'));
    child.stderr.on('data', receive('stderr'));
    child.once('error', (error) => finish(Error('Could not launch the configured CLI agent: ' + String(error.message || error).slice(0, 300))));
    child.once('close', async (code, exitSignal) => {
      await spawnReady;
      outputStreams.stdout.end(); outputStreams.stderr.end();
      finish(onSpawnError, code, exitSignal);
    });
    timer = setTimeout(() => { timedOut = true; terminate(); }, timeout); timer.unref?.();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}

async function runInteractive(config, { goal, workspaceRoot, timeoutMs = 0, signal, onSpawn = () => {} } = {}) {
  const prepared = await prepare(config, { goal, workspaceRoot });
  const timeout = timeoutMs || DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > MAX_TIMEOUT_MS) throw Error('CLI task timeout must be 1 ms through 24 hours.');
  const receipt = (startedAt, finishedAt, exitCode, timedOut, cancelled) => ({
    executable: path.basename(prepared.executable), startedAt, finishedAt, exitCode,
    timedOut, cancelled, outputBytes: 0, outputTruncated: false,
  });
  if (signal?.aborted) {
    const now = Date.now();
    return { status: 'cancelled', summary: 'Interactive terminal output was not captured.', reason: 'Interactive CLI task was stopped before launch.', receipt: receipt(now, now, null, false, true) };
  }
  const detached = !(process.stdin.isTTY && process.stdout.isTTY);
  return new Promise((resolve, reject) => {
    const startedAt = Date.now();
    let child, timer, killTimer, timedOut = false, cancelled = false, settled = false, spawnError = null;
    const terminate = () => {
      if (!child || child.exitCode !== null || child.signalCode !== null) return;
      try { if (detached && process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGTERM'); else child.kill('SIGTERM'); } catch {}
      killTimer = setTimeout(() => {
        try { if (detached && process.platform !== 'win32' && child.pid) process.kill(-child.pid, 'SIGKILL'); else child.kill('SIGKILL'); } catch {}
      }, 1500);
      killTimer.unref?.();
    };
    const abort = () => { cancelled = true; terminate(); };
    const finish = (error, code = null) => {
      if (settled) return;
      settled = true; clearTimeout(timer); clearTimeout(killTimer); signal?.removeEventListener('abort', abort);
      if (error) return reject(error);
      const status = cancelled ? 'cancelled' : timedOut || code !== 0 ? 'failed' : 'complete';
      const reason = cancelled ? 'Interactive CLI task stopped.' : timedOut ? 'Interactive CLI task timed out.' : code === 0 ? 'Interactive CLI task completed; terminal output was not captured.' : code === null ? 'Interactive CLI exited without an exit code.' : `Interactive CLI exited ${code}.`;
      resolve({ status, summary: 'Interactive terminal output was not captured.', reason, receipt: receipt(startedAt, Date.now(), Number.isInteger(code) ? code : null, timedOut, cancelled) });
    };
    try {
      child = spawn(prepared.executable, prepared.args, {
        cwd: prepared.cwd, env: minimalEnvironment(prepared.executable), shell: false,
        detached, windowsHide: true, stdio: 'inherit',
      });
    } catch (error) { finish(Error('Could not launch the configured interactive CLI: ' + String(error.message || error).slice(0, 300))); return; }
    child.once('error', error => finish(Error('Could not launch the configured interactive CLI: ' + String(error.message || error).slice(0, 300))));
    child.once('close', (code, exitSignal) => {
      if (['SIGTERM', 'SIGKILL'].includes(exitSignal) && !timedOut) cancelled = true;
      finish(spawnError, code);
    });
    child.once('spawn', () => {
      Promise.resolve().then(() => onSpawn(Number.isSafeInteger(child.pid) ? child.pid : null, { processGroup: detached && process.platform !== 'win32' })).catch(error => {
        spawnError = error;
        cancelled = true;
        terminate();
        if (child.exitCode !== null || child.signalCode !== null) finish(error);
      });
    });
    timer = setTimeout(() => { timedOut = true; terminate(); }, timeout); timer.unref?.();
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
  });
}

async function prepare(config, { goal, workspaceRoot } = {}) {
  const args = expandArgs(config, { goal, workspaceRoot });
  const cwd = await fs.realpath(workspaceRoot);
  if (!(await fs.stat(cwd)).isDirectory()) throw Error('CLI worktree is not a directory.');
  const executable = path.resolve(config.executable);
  const executableStat = await fs.stat(executable);
  if (!executableStat.isFile()) throw Error('Configured CLI path must point to a file.');
  if (process.platform !== 'win32' && !(executableStat.mode & 0o111)) throw Error('Configured CLI file is not executable.');
  if (process.platform === 'win32' && !/\.(?:exe|com)$/i.test(executable)) throw Error('On Windows, configure a direct .exe or .com CLI executable.');
  return { executable, args, cwd };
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

module.exports = { MAX_ARGS, MAX_ARG_BYTES, MAX_OUTPUT_BYTES, MAX_RESULT_SUMMARY_BYTES, MAX_TIMEOUT_MS, DEFAULT_TIMEOUT_MS, PROMPT_TOKEN, WORKSPACE_TOKEN, MCP_CONFIG_TOKEN, normalizeConfig, expandArgs, prepare, minimalEnvironment, run, runInteractive };
