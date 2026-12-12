'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const TerminalCli = require('../src/multiplexer-cli-terminal.cjs');

async function waitTerminal(vscode) {
  for (let i = 0; i < 50 && !vscode.window.terminals.length; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  assert.ok(vscode.window.terminals.length, 'terminal should be created');
  return vscode.window.terminals[0];
}

function fakeVscode() {
  const listeners = new Set(), terminals = [];
  return {
    window: {
      terminals,
      createTerminal(options) {
        const terminal = { creationOptions: options, shown: false, disposed: false, show() { this.shown = true; }, dispose() { this.disposed = true; for (const listener of listeners) listener(this); } };
        terminals.push(terminal); return terminal;
      },
      onDidCloseTerminal(listener) { listeners.add(listener); return { dispose() { listeners.delete(listener); } }; },
    },
  };
}

const makeTask = (id = 'mux_terminal') => ({ id, title: 'Interactive run', goal: 'inspect; preserve literal', cli: { executable: process.execPath, args: ['-e', 'setInterval(()=>{},1000)', '{{goal}}'] } });

test('terminal CLI launches exact argv in a strict minimal environment and reconciles close status', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-terminal-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const vscode = fakeVscode(), task = makeTask();
  const running = TerminalCli.run(vscode, task, { workspaceRoot: root, timeoutMs: 2000 });
  const terminal = await waitTerminal(vscode);
  assert.equal(terminal.creationOptions.shellPath, process.execPath);
  assert.deepEqual(terminal.creationOptions.shellArgs, ['-e', 'setInterval(()=>{},1000)', 'inspect; preserve literal']);
  assert.equal(terminal.creationOptions.cwd, await fs.realpath(root));
  assert.equal(terminal.creationOptions.strictEnv, true);
  assert.equal(terminal.creationOptions.env.PATH.includes(path.dirname(process.execPath)), true);
  assert.equal(terminal.shown, true);
  terminal.creationOptions.shellArgs = terminal.creationOptions.shellArgs;
  terminal.exitStatus = { code: 0 };
  const result = await running;
  assert.equal(result.status, 'complete');
  assert.equal(result.receipt.exitCode, 0);
  assert.equal((await TerminalCli.inspect(vscode, task, root)).status, 'complete');
});

test('terminal CLI cancellation closes the matching PTY and is not reported as success', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-terminal-stop-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const vscode = fakeVscode(), controller = new AbortController();
  const running = TerminalCli.run(vscode, makeTask(), { workspaceRoot: root, signal: controller.signal, timeoutMs: 2000 });
  await waitTerminal(vscode);
  controller.abort();
  const result = await running;
  assert.equal(vscode.window.terminals[0].disposed, true);
  assert.equal(result.status, 'cancelled');
  assert.equal(result.receipt.cancelled, true);
});

test('a fresh retry matches its own terminal instead of a prior completed terminal', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-terminal-retry-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const vscode = fakeVscode(), task = { ...makeTask(), updatedAt: 100 };
  const first = TerminalCli.run(vscode, task, { workspaceRoot: root, timeoutMs: 2000 });
  const prior = await waitTerminal(vscode);
  prior.exitStatus = { code: 0 };
  assert.equal((await first).status, 'complete');
  const retryTask = { ...task, updatedAt: 200 };
  const retry = TerminalCli.run(vscode, retryTask, { workspaceRoot: root, timeoutMs: 2000 });
  for (let i = 0; i < 50 && vscode.window.terminals.length < 2; i++) await new Promise((resolve) => setTimeout(resolve, 5));
  const current = vscode.window.terminals[1];
  assert.ok(current, 'retry should create a separate terminal');
  assert.notEqual(current.creationOptions.name, prior.creationOptions.name);
  assert.equal((await TerminalCli.inspect(vscode, retryTask, root)).status, 'running');
  current.exitStatus = { code: 0 };
  assert.equal((await retry).status, 'complete');
});
