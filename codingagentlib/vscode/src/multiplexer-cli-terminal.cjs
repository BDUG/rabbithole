'use strict';

const Cli = require('./multiplexer-cli.cjs');

function safeId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw Error('Invalid terminal CLI task ID.');
  return value;
}

function terminalName(task) { return `Agent · ${safeId(task.id)} · ${task.cliRunId || (Number.isSafeInteger(task.updatedAt) ? task.updatedAt : 0)}`; }
function matches(terminal, task, command) {
  const options = terminal.creationOptions || {};
  return options.name === terminalName(task) && options.cwd === command.cwd
    && options.shellPath === command.executable
    && JSON.stringify(options.shellArgs) === JSON.stringify(command.args);
}

async function prepare(vscode, task, workspaceRoot) {
  if (!vscode?.window?.createTerminal || !Array.isArray(vscode.window.terminals)) throw Error('This VS Code host does not support integrated terminals.');
  safeId(task.id);
  const command = await Cli.prepare(task.cli, { goal: task.goal, workspaceRoot });
  return { ...command, env: Cli.minimalEnvironment(command.executable) };
}

async function run(vscode, task, { workspaceRoot, signal, timeoutMs = 0 } = {}) {
  const command = await prepare(vscode, task, workspaceRoot);
  const timeout = timeoutMs || Cli.DEFAULT_TIMEOUT_MS;
  if (!Number.isInteger(timeout) || timeout < 1 || timeout > Cli.MAX_TIMEOUT_MS) throw Error('CLI task timeout must be 1 ms through 24 hours.');
  if (signal?.aborted) return { status: 'cancelled', summary: '', reason: 'CLI terminal launch was cancelled.', receipt: { executable: require('node:path').basename(command.executable), startedAt: Date.now(), finishedAt: Date.now(), exitCode: null, timedOut: false, cancelled: true, outputBytes: 0, outputTruncated: false } };
  const startedAt = Date.now();
  const terminal = vscode.window.createTerminal({ name: terminalName(task), shellPath: command.executable, shellArgs: command.args, cwd: command.cwd, env: command.env, strictEnv: true, hideFromUser: false });
  terminal.show(false);
  return new Promise((resolve) => {
    let settled = false, timedOut = false, cancelled = false, pollTimer;
    const timer = setTimeout(() => { timedOut = true; terminal.dispose(); }, timeout);
    const cleanup = () => { clearTimeout(timer); clearInterval(pollTimer); signal?.removeEventListener('abort', abort); close?.dispose?.(); };
    const finish = (event) => {
      if (settled) return;
      settled = true; cleanup();
      const code = Number.isInteger(event?.exitStatus?.code) ? event.exitStatus.code : null;
      const status = cancelled ? 'cancelled' : timedOut || code !== 0 ? 'failed' : 'complete';
      resolve({ status, summary: '', reason: cancelled ? 'CLI terminal task stopped.' : timedOut ? 'CLI terminal task timed out.' : code === 0 ? 'CLI terminal task completed.' : code === null ? 'CLI terminal closed without an exit code.' : `CLI exited ${code}.`, receipt: { executable: require('node:path').basename(command.executable), startedAt, finishedAt: Date.now(), exitCode: code, timedOut, cancelled, outputBytes: 0, outputTruncated: false } });
    };
    const abort = () => { cancelled = true; terminal.dispose(); };
    const close = vscode.window.onDidCloseTerminal((closed) => { if (closed === terminal) finish(closed); });
    // VS Code can keep an exited terminal tab open. Poll the public exitStatus
    // so completion does not depend on closeOnExit user settings. The poll stays
    // referenced because it can be the only handle that settles this promise;
    // cleanup() clears it as soon as the task finishes.
    pollTimer = setInterval(() => { if (terminal.exitStatus) finish(terminal); }, 250);
    signal?.addEventListener('abort', abort, { once: true });
    if (signal?.aborted) abort();
    if (terminal.exitStatus) finish(terminal);
  });
}

async function find(vscode, task, workspaceRoot) {
  const command = await prepare(vscode, task, workspaceRoot);
  return (vscode.window.terminals || []).find((terminal) => matches(terminal, task, command)) || null;
}

function inspect(vscode, task, workspaceRoot) {
  return prepare(vscode, task, workspaceRoot).then((command) => {
    const terminal = (vscode.window.terminals || []).find((item) => matches(item, task, command));
    if (!terminal) return { status: 'interrupted', reason: 'Interactive CLI terminal is no longer available. Review its worktree and start an explicit fresh retry.' };
    if (!terminal.exitStatus) return { status: 'running', reason: 'Interactive CLI terminal is open. Its output is visible in the terminal and is not retained in task history.' };
    const code = Number.isInteger(terminal.exitStatus.code) ? terminal.exitStatus.code : null;
    return { status: code === 0 ? 'complete' : 'failed', receipt: { executable: require('node:path').basename(command.executable), startedAt: task.updatedAt, finishedAt: Date.now(), exitCode: code, timedOut: false, cancelled: false, outputBytes: 0, outputTruncated: false }, reason: code === null ? 'CLI terminal closed without an exit code.' : code === 0 ? 'CLI terminal completed.' : `CLI exited ${code}.` };
  });
}

async function stop(vscode, task, workspaceRoot) {
  const command = await prepare(vscode, task, workspaceRoot);
  const terminal = (vscode.window.terminals || []).find((item) => matches(item, task, command));
  if (!terminal) return false;
  terminal.dispose(); return true;
}

module.exports = { prepare, run, find, inspect, stop };
