'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { MultiplexerCliSupervisor } = require('../src/multiplexer-cli-supervisor.cjs');

function cliTask(goal, script) {
  return { id: 'mux_durable_worker', executor: 'cli', goal, cli: { executable: process.execPath, args: ['-e', script, '{{goal}}'] } };
}

function runNode(script, args = []) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['-e', script, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    child.stdout.on('data', (chunk) => { stdout += chunk; }); child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', reject);
    child.once('close', (code) => code === 0 ? resolve({ stdout, stderr }) : reject(Error(stderr || `child exited ${code}`)));
  });
}

test('detached CLI worker completes after its launching editor process exits', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-supervisor-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const storage = path.join(root, 'storage'), workspace = path.join(root, 'worktree');
  await fs.mkdir(workspace);
  const task = cliTask('survive editor', "setTimeout(()=>{process.stdout.write('survived-editor-exit')},450)");
  const supervisorPath = require.resolve('../src/multiplexer-cli-supervisor.cjs');
  const launch = `const {MultiplexerCliSupervisor}=require(${JSON.stringify(supervisorPath)});const s=new MultiplexerCliSupervisor({storageRoot:process.argv[1]});s.start(JSON.parse(process.argv[2]),{workspaceRoot:process.argv[3],timeoutMs:5000}).then(()=>process.exit(0),e=>{console.error(e);process.exit(1)});`;
  await runNode(launch, [storage, JSON.stringify(task), workspace]);
  const supervisor = new MultiplexerCliSupervisor({ storageRoot: storage });
  let state = null;
  for (let attempt = 0; attempt < 30; attempt++) {
    state = await supervisor.inspect(workspace, task.id);
    if (state?.status === 'complete') break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  assert.equal(state?.status, 'complete');
  assert.match(state.summary, /survived-editor-exit/);
  assert.equal(state.receipt.exitCode, 0);
  assert.equal(state.goal, undefined, 'runtime journal must not retain the task prompt');
  assert.equal(state.config, undefined, 'runtime journal must not retain the CLI arguments');
});

test('detached CLI supervisor cancellation stops its task process and records the result', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-supervisor-stop-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'worktree'); await fs.mkdir(workspace);
  const supervisorPath = require.resolve('../src/multiplexer-cli-supervisor.cjs');
  const delayedWorker = path.join(root, 'delayed-worker.cjs');
  await fs.writeFile(delayedWorker, `const {runWorker}=require(${JSON.stringify(supervisorPath)});setTimeout(()=>runWorker(process.argv[3],process.argv[4],process.argv[5]).catch(error=>{console.error(error);process.exitCode=1}),300);`);
  const supervisor = new MultiplexerCliSupervisor({ storageRoot: path.join(root, 'storage'), workerPath: delayedWorker });
  const task = cliTask('stop worker', 'setInterval(()=>{},1000)');
  const controller = new AbortController();
  const job = await supervisor.start(task, { workspaceRoot: workspace, timeoutMs: 10000, signal: controller.signal });
  assert.equal((await supervisor.inspect(workspace, task.id))?.status, 'running', 'start resolves only after the worker can receive cancellation');
  const waiting = supervisor.wait(job);
  await new Promise((resolve) => setTimeout(resolve, 150));
  controller.abort();
  const result = await waiting;
  assert.equal(result.status, 'cancelled');
  assert.equal(result.receipt.cancelled, true);
});

test('a reloaded supervisor stops a CLI worker through its private control socket', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-supervisor-reattach-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'worktree'); await fs.mkdir(workspace);
  const first = new MultiplexerCliSupervisor({ storageRoot: path.join(root, 'storage') });
  const task = cliTask('stop after reattach', 'setInterval(()=>{},1000)');
  const job = await first.start(task, { workspaceRoot: workspace, timeoutMs: 10000 });
  const second = new MultiplexerCliSupervisor({ storageRoot: path.join(root, 'storage') });
  let state = null;
  for (let attempt = 0; attempt < 30; attempt++) {
    state = await second.inspect(workspace, task.id);
    if (state?.status === 'running') break;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  assert.equal(state?.status, 'running');
  assert.equal(await second.stop(workspace, task.id), true);
  const result = await second.wait(job);
  assert.equal(result.status, 'cancelled');
  assert.equal(result.receipt.cancelled, true);
});
