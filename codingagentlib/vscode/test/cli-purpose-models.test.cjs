'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { execFileSync } = require('node:child_process');
const { test } = require('node:test');
const MultiplexerModel = require('../src/multiplexer-model.cjs');
const MultiplexerCli = require('../src/cli-multiplexer.cjs');
const TaskWorktrees = require('../src/task-worktrees.cjs');
const BrowserTools = require('../src/multiplexer-browser.cjs');
const { HeadlessHost } = require('../src/headless-host.cjs');

const cli = path.resolve(__dirname, '../src/cli.cjs');

function runCli(args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

async function fixture(t, respond) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-purpose-models-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const requests = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const modelRequest = JSON.parse(body.messages[1].content);
    const record = { path: new URL(request.url, 'http://localhost').pathname, body, modelRequest };
    requests.push(record);
    const reply = await respond(record);
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = pathname => `http://127.0.0.1:${server.address().port}${pathname}`;
  const base = [
    '--workspace', root,
    '--transport', 'openai', '--endpoint', endpoint('/primary'), '--model', 'primary-model',
    '--api-key-env', 'RABBITHOLE_PRIMARY_TEST_KEY', '--max-retries', '0', '--request-timeout', '5',
    '--steps', '1', '--yes',
  ];
  return { root, endpoint, base, requests };
}

test('headless CLI applies the dedicated decision route before a proposed write', async t => {
  const { root, endpoint, base, requests } = await fixture(t, ({ path: routePath, modelRequest }) => {
    if (routePath === '/primary') {
      return {
        sessionId: modelRequest.sessionId, step: modelRequest.step, status: 'act',
        plan: 'Propose the requested edit.', summary: 'Proposed an edit.',
        action: { tool: 'write_file', args: { path: 'denied.txt', content: 'must not be written', expectedHash: 'missing' } },
      };
    }
    assert.equal(routePath, '/decision');
    assert.equal(modelRequest.purpose, 'decision');
    assert.equal(modelRequest.format, 'codingagentlib/decision-request-v1');
    return {
      approve: modelRequest.phase !== 'gate',
      stopRecommended: false,
      rationale: modelRequest.phase === 'gate' ? 'Reject the proposed write.' : 'The plan can be reviewed.',
    };
  });
  const env = { ...process.env, RABBITHOLE_PRIMARY_TEST_KEY: 'primary-secret', RABBITHOLE_DECISION_TEST_KEY: 'decision-secret' };
  const result = await runCli([
    ...base, '--allow-edits',
    '--decision-mode', 'gate', '--decision-transport', 'openai', '--decision-endpoint', endpoint('/decision'),
    '--decision-model', 'decision-model', '--decision-api-key-env', 'RABBITHOLE_DECISION_TEST_KEY',
    'run', '--goal', 'Propose an edit, but let the decision model gate it.',
  ], env);

  assert.equal(result.code, 2, result.stderr);
  assert.equal(JSON.parse(result.stdout).reason, 'decision_gate_rejected');
  await assert.rejects(fs.access(path.join(root, 'denied.txt')), { code: 'ENOENT' });
  const primaryCalls = requests.filter(item => item.path === '/primary');
  const decisionCalls = requests.filter(item => item.path === '/decision');
  assert.ok(primaryCalls.length >= 3);
  assert.ok(decisionCalls.some(item => item.modelRequest.phase === 'advise'));
  assert.ok(decisionCalls.filter(item => item.modelRequest.phase === 'gate').length >= 3);
  assert.ok(decisionCalls.every(item => item.body.model === 'decision-model'));
  assert.doesNotMatch(result.stdout + result.stderr, /primary-secret|decision-secret/);
});

test('headless CLI routes judged completion through the configured judge model', async t => {
  const { endpoint, base, requests } = await fixture(t, ({ path: routePath, modelRequest }) => {
    if (routePath === '/primary') {
      return {
        sessionId: modelRequest.sessionId, step: modelRequest.step, status: 'done', outcome: 'complete',
        plan: 'Inspect the finished work.', summary: 'The requested work is complete.', action: null,
      };
    }
    assert.equal(routePath, '/judge');
    assert.equal(modelRequest.purpose, 'result-judge');
    assert.equal(modelRequest.format, 'codingagentlib/result-judge-request-v1');
    return { verdict: 'pass', score: 0.98, summary: 'The evidence supports completion.', criteria: [], issues: [] };
  });
  const env = { ...process.env, RABBITHOLE_PRIMARY_TEST_KEY: 'primary-secret', RABBITHOLE_JUDGE_TEST_KEY: 'judge-secret' };
  const result = await runCli([
    ...base,
    '--judge-mode', 'complete', '--judge-transport', 'openai', '--judge-endpoint', endpoint('/judge'),
    '--judge-model', 'judge-model', '--judge-api-key-env', 'RABBITHOLE_JUDGE_TEST_KEY',
    'run', '--goal', 'Complete the requested review.',
  ], env);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).status, 'complete');
  const judgeCalls = requests.filter(item => item.path === '/judge');
  assert.equal(judgeCalls.length, 1);
  assert.equal(judgeCalls[0].body.model, 'judge-model');
  assert.ok(judgeCalls[0].body.messages[0].content.includes('Result Judging Agent'));
  assert.ok(Array.isArray(judgeCalls[0].modelRequest.instructions));
  assert.doesNotMatch(result.stdout + result.stderr, /primary-secret|judge-secret/);
});

test('headless Multiplexer task runs use their configured decision and judge routes', async t => {
  const { root, endpoint, base, requests } = await fixture(t, ({ path: routePath, modelRequest }) => {
    if (routePath === '/primary') {
      return {
        sessionId: modelRequest.sessionId, step: modelRequest.step, status: 'done', outcome: 'complete',
        plan: 'Review the task result.', summary: 'The task completed.', action: null,
      };
    }
    if (routePath === '/decision') {
      assert.equal(modelRequest.purpose, 'decision');
      return { approve: true, rationale: 'The task goal is appropriate.' };
    }
    assert.equal(routePath, '/judge');
    assert.equal(modelRequest.purpose, 'result-judge');
    return { verdict: 'pass', score: 1, summary: 'The task result satisfies its goal.' };
  });
  const task = MultiplexerModel.queueTask(MultiplexerModel.createTask({
    title: 'Review task routing', goal: 'Confirm the configured purpose models run for this task.',
  }, 'mux-purpose-routing'));
  const board = MultiplexerCli.boardPath(root);
  await fs.mkdir(path.dirname(board), { recursive: true });
  await fs.writeFile(board, JSON.stringify([task]));
  const env = {
    ...process.env,
    RABBITHOLE_PRIMARY_TEST_KEY: 'primary-secret', RABBITHOLE_DECISION_TEST_KEY: 'decision-secret', RABBITHOLE_JUDGE_TEST_KEY: 'judge-secret',
    CODINGAGENT_DECISION_MODE: 'assist', CODINGAGENT_DECISION_TRANSPORT: 'openai',
    CODINGAGENT_DECISION_ENDPOINT: endpoint('/decision'), CODINGAGENT_DECISION_MODEL: 'decision-model',
    CODINGAGENT_DECISION_API_KEY_ENV: 'RABBITHOLE_DECISION_TEST_KEY',
    CODINGAGENT_JUDGE_MODE: 'complete', CODINGAGENT_JUDGE_TRANSPORT: 'openai',
    CODINGAGENT_JUDGE_ENDPOINT: endpoint('/judge'), CODINGAGENT_JUDGE_MODEL: 'judge-model',
    CODINGAGENT_JUDGE_API_KEY_ENV: 'RABBITHOLE_JUDGE_TEST_KEY',
  };
  const result = await runCli([
    ...base,
    '--expected-revision', MultiplexerCli.revision([task]), 'multiplexer', 'run', task.id,
  ], env);

  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).status, 'completed');
  assert.ok(requests.some(item => item.path === '/decision' && item.body.model === 'decision-model'));
  assert.ok(requests.some(item => item.path === '/judge' && item.body.model === 'judge-model'));
  assert.doesNotMatch(result.stdout + result.stderr, /primary-secret|decision-secret|judge-secret/);
});

test('headless Multiplexer runs write in the ready task worktree', async t => {
  const { root, base } = await fixture(t, ({ path: routePath, modelRequest }) => {
    assert.equal(routePath, '/primary');
    const wrote = (modelRequest.events || []).some(event => event.kind === 'observation' && event.value?.tool === 'write_file');
    return wrote
      ? { sessionId: modelRequest.sessionId, step: modelRequest.step, status: 'done', outcome: 'complete', plan: 'Verify the isolated change.', summary: 'The task worktree contains the result.', action: null }
      : { sessionId: modelRequest.sessionId, step: modelRequest.step, status: 'act', plan: 'Write the isolated result.', summary: 'Writing in the task worktree.', action: { tool: 'write_file', args: { path: 'worktree-only.txt', content: 'isolated result', expectedHash: 'missing' } } };
  });
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  git('init', '-b', 'main');
  git('config', 'user.email', 'test@example.invalid');
  git('config', 'user.name', 'Test');
  await fs.writeFile(path.join(root, 'README.md'), 'base\n');
  git('add', '.');
  git('commit', '-m', 'base');
  const taskId = 'mux_cli_worktree';
  const prepared = await TaskWorktrees.prepare(root, taskId);
  const task = MultiplexerModel.setWorktree(MultiplexerModel.queueTask(MultiplexerModel.createTask({
    title: 'Write in isolated worktree', goal: 'Create a result file inside this task worktree.', edits: true,
  }, taskId)), {
    branch: prepared.branch, baseCommit: prepared.baseCommit, baseBranch: prepared.baseBranch,
    baseSource: prepared.baseSource, status: 'ready', createdAt: prepared.createdAt,
  });
  const board = MultiplexerCli.boardPath(root);
  await fs.mkdir(path.dirname(board), { recursive: true });
  await fs.writeFile(board, JSON.stringify([task]));

  try {
    const result = await runCli([
      ...base, '--steps', '2', '--expected-revision', MultiplexerCli.revision([task]), 'multiplexer', 'run', taskId,
    ], { ...process.env, RABBITHOLE_PRIMARY_TEST_KEY: 'primary-secret' });
    assert.equal(result.code, 0, result.stderr);
    assert.equal(JSON.parse(result.stdout).status, 'completed');
    assert.equal(await fs.readFile(path.join(prepared.path, 'worktree-only.txt'), 'utf8'), 'isolated result');
    await assert.rejects(fs.access(path.join(root, 'worktree-only.txt')), { code: 'ENOENT' });
    assert.equal((await TaskWorktrees.inspect(root, taskId, prepared)).dirty, true, 'the saved CLI session remains visible to worktree cleanup checks');
    await assert.rejects(TaskWorktrees.close(root, taskId, prepared), /uncommitted changes/);
    assert.equal((await fs.readdir(path.join(prepared.path, '.codingagentlib-rust', 'sessions'))).length > 0, true, 'the session survives a refused close');
  } finally {
    execFileSync('git', ['worktree', 'remove', '--force', prepared.path], { cwd: root, stdio: 'ignore' });
    await fs.rmdir(path.dirname(prepared.path)).catch(() => {});
  }
});

test('headless host isolates selected browser tools and requires per-action approval', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-headless-browser-'));
  const storage = path.join(root, 'global-storage');
  const workspace = path.join(root, 'workspace');
  await fs.mkdir(workspace);
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const pageServer = http.createServer((_request, response) => {
    response.setHeader('content-type', 'text/html');
    response.end('<!doctype html><title>Local browser fixture</title><body>Safe local page</body>');
  });
  await new Promise(resolve => pageServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => pageServer.close(resolve)));

  const providerServer = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const modelRequest = JSON.parse(body.messages[1].content);
    const observed = (modelRequest.events || []).some(event => event.kind === 'observation' && event.value?.tool === 'browser_navigate');
    const reply = observed
      ? { sessionId: modelRequest.sessionId, step: modelRequest.step, status: 'done', outcome: 'complete', plan: 'Finish after inspection.', summary: 'The approved page was inspected.', action: null }
      : { sessionId: modelRequest.sessionId, step: modelRequest.step, status: 'act', plan: 'Open the local fixture.', summary: 'Navigating to the local page.', action: { tool: 'browser_navigate', args: { url: `http://127.0.0.1:${pageServer.address().port}/` } } };
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }] }));
  });
  await new Promise(resolve => providerServer.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => providerServer.close(resolve)));

  const originalBrowser = BrowserTools.MultiplexerBrowser;
  let browserOptions = null, browserAction = null, closedTask = null, approval = null;
  BrowserTools.MultiplexerBrowser = class FakeMultiplexerBrowser {
    constructor(options) { browserOptions = options; }
    async run(taskId, name, args) { browserAction = { taskId, name, args }; return { url: args.url, title: 'Local browser fixture', status: 200 }; }
    async closeTask(taskId) { closedTask = taskId; }
  };
  t.after(() => { BrowserTools.MultiplexerBrowser = originalBrowser; });

  const workerBinary = path.resolve(__dirname, '../bin/codingagent-worker' + (process.platform === 'win32' ? '.exe' : ''));
  const host = new HeadlessHost({
    workspace, workerBinary, provider: {
      config: { transport: 'openai', endpoint: `http://127.0.0.1:${providerServer.address().port}/v1/chat/completions`, model: 'test-model', maxModelRetries: 0 },
      apiKey: '',
    },
    globalStorage: storage, requestTimeoutMs: 5000,
    confirmAction: async proposal => { approval = proposal; return true; },
  });
  t.after(() => host.close());
  await host.open();
  const outcome = await host.run({
    goal: 'Open the local fixture with an approved browser action.', steps: 2,
    toolNames: ['browser_navigate'], browserTaskId: 'mux_browser_fixture',
  });
  await host.close();

  assert.equal(outcome.status, 'complete');
  assert.equal(approval.kind, 'browser');
  assert.equal(approval.tool, 'browser_navigate');
  assert.equal(approval.workspace, workspace);
  assert.equal(browserAction.name, 'browser_navigate');
  assert.equal(browserOptions.retainArtifacts, true);
  assert.equal(browserAction.taskId, outcome.browserArtifacts.contextId);
  assert.equal(closedTask, outcome.browserArtifacts.contextId);
  assert.ok(outcome.browserArtifacts.artifactDirectory.startsWith(path.join(storage, 'multiplexer-browser-artifacts')));
  assert.ok(outcome.browserArtifacts.flowDirectory.startsWith(path.join(storage, 'multiplexer-browser-flows')));
  assert.equal((await fs.stat(outcome.browserArtifacts.flowDirectory)).isDirectory(), true);
});

test('empty purpose-model and history options fail validation instead of falling back to defaults', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-purpose-options-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const decision = await runCli(['--workspace', root, '--decision-mode', '', 'run', '--goal', 'Validate options']);
  assert.equal(decision.code, 1);
  assert.match(decision.stderr, /decision-mode must be auto, off, assist or gate/i);
  const history = await runCli(['--workspace', root, '--history-budget', '', 'context', 'session-id']);
  assert.equal(history.code, 1);
  assert.match(history.stderr, /history budget must be an integer/i);
});
