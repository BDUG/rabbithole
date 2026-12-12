'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn, execFileSync, spawnSync } = require('node:child_process');
const { test } = require('node:test');
const MultiplexerCli = require('../src/cli-multiplexer.cjs');
const Factory = require('../src/software-factory.cjs');
const FactoryPlanning = require('../src/software-factory-planning.cjs');
const FactoryRun = require('../src/software-factory-run.cjs');
const FactorySandbox = require('../src/software-factory-sandbox.cjs');
const Model = require('../src/multiplexer-model.cjs');
const TaskWorktrees = require('../src/task-worktrees.cjs');
const Provenance = require('../scripts/release-provenance.cjs');

const cli = path.resolve(__dirname, '../src/cli.cjs');

function runCli(args, env) {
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

test('factory task execution enters the headless host before validating its authorization', async t => {
  if (process.platform === 'win32') return t.skip('The fake worker uses a POSIX executable script.');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-factory-cli-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const trace = path.join(root, 'worker-trace.txt');
  const worker = path.join(root, 'fake-worker');
  await fs.writeFile(path.join(root, 'FEATURE.md'), '# Fixture\n\n## Acceptance criteria\n- The CLI reaches the factory run stage.\n');
  await fs.writeFile(path.join(root, 'policy.json'), JSON.stringify({
    format: 'rabbithole/software-factory-policy/v1',
    name: 'CLI dispatch fixture',
    baseBranch: 'main',
    requiredChecks: [{ name: 'Fixture check', command: 'node', args: ['--version'], cwd: '.', timeout: 5000 }],
    protectedPaths: [],
    deniedPaths: [],
    limits: { maxTasks: 1, maxRunSeconds: 60, maxModelCalls: 1 },
    permissions: { edits: false, commands: false, nativeTools: [] },
    independentReviewRequired: true,
  }));
  await fs.writeFile(worker, [
    '#!/usr/bin/env node',
    "'use strict';",
    "const fs = require('node:fs');",
    "const readline = require('node:readline');",
    "readline.createInterface({ input: process.stdin }).on('line', line => {",
    '  const request = JSON.parse(line);',
    "  const op = request.method === 'dispatch' ? request.params?.op || '' : '';",
    "  fs.appendFileSync(process.env.FACTORY_TEST_WORKER_TRACE, request.method + ':' + op + '\\n');",
    "  process.stdout.write(JSON.stringify({ protocol: 'codingagentlib/1', id: request.id, ok: true, result: {} }) + '\\n');",
    '});',
    '',
  ].join('\n'), { mode: 0o700 });
  await fs.chmod(worker, 0o700);

  const revision = MultiplexerCli.revision(await MultiplexerCli.readBoard(root));
  const result = await runCli([
    '--workspace', root, '--worker', worker, '--yes',
    'multiplexer', 'factory', 'run', 'missing_authorization',
    '--spec', 'FEATURE.md', '--policy-file', 'policy.json', '--expected-revision', revision,
  ], { ...process.env, FACTORY_TEST_WORKER_TRACE: trace });

  assert.equal(result.code, 1, result.stdout + result.stderr);
  assert.match(result.stderr, /Factory task execution requires an active authorized run\./);
  assert.doesNotMatch(result.stderr, /Factory task execution requires the headless Coding Agent host\./);
  const calls = await fs.readFile(trace, 'utf8');
  assert.match(calls, /dispatch:health/);
  assert.match(calls, /interrupt:/);
  assert.match(calls, /close:/);
});

test('command-enabled per-task publication reaches the independent-review policy guard', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-factory-publish-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const git = (cwd, args) => execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, GIT_TERMINAL_PROMPT: '0' },
  }).trim();
  const policyPath = 'policy.json';
  const policy = {
    format: 'rabbithole/software-factory-policy/v1', name: 'Per-task publish regression', baseBranch: 'main',
    requiredChecks: [{ name: 'Node runtime identity', command: 'node', args: ['--version'], cwd: '.', timeout: 5000 }],
    protectedPaths: [], deniedPaths: [], limits: { maxTasks: 1, maxRunSeconds: 60, maxModelCalls: 1 },
    permissions: { edits: true, commands: true, nativeTools: ['read_file', 'write_file'], executables: ['node'] },
    independentReviewRequired: true,
  };
  await fs.writeFile(path.join(root, 'FEATURE.md'), '# Feature\n\n## Acceptance criteria\n- Keep per-task publication disabled.\n');
  await fs.writeFile(path.join(root, policyPath), JSON.stringify(policy, null, 2) + '\n');
  git(root, ['init', '-q', '--initial-branch=main']);
  git(root, ['config', 'user.name', 'Factory Publish Fixture']);
  git(root, ['config', 'user.email', 'factory-publish@example.invalid']);
  git(root, ['add', 'FEATURE.md', policyPath]);
  git(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Create publication regression fixture']);

  const taskId = 'factory_publish_tdz';
  const worktree = await TaskWorktrees.prepare(root, taskId);
  await fs.writeFile(path.join(worktree.path, 'implementation.txt'), 'verified task result\n');
  git(worktree.path, ['add', 'implementation.txt']);
  git(worktree.path, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Complete task result']);
  const sandboxReceipt = {
    profile: FactorySandbox.PROFILE, bubblewrapPath: '/usr/bin/bwrap', bubblewrapVersion: 'bubblewrap 0.11.1',
    executables: [{ name: 'node', path: process.execPath }], writablePaths: ['/workspace', '/tmp'], network: 'unshared',
  };
  const attemptId = '0123456789abcdef01234567';
  const task = Model.normalizeTask({
    ...Model.createTask({ title: 'Command-enabled completed task', goal: 'Publish the verified task result.', commands: true, reviewRequired: true }, taskId),
    status: 'completed', runAttemptId: attemptId,
    worktree: { ...worktree, baseSource: 'origin', baseBranch: 'origin/main' },
    attemptHistory: [{ id: attemptId, status: 'completed', executionSandbox: sandboxReceipt, reviewDecision: 'approved' }],
  });
  const boardFile = MultiplexerCli.boardPath(root);
  await fs.mkdir(path.dirname(boardFile), { recursive: true });
  await fs.writeFile(boardFile, JSON.stringify([task]) + '\n', { mode: 0o600 });
  await fs.chmod(boardFile, 0o600);
  const board = await MultiplexerCli.readBoard(root);
  const originalPreflight = FactorySandbox.preflight;
  FactorySandbox.preflight = () => sandboxReceipt;
  try {
    await assert.rejects(MultiplexerCli.run(['factory', 'publish', taskId], {
      workspace: root,
      values: { softwareFactorySpec: 'FEATURE.md', softwareFactoryPolicy: policyPath, expectedRevision: MultiplexerCli.revision(board) },
    }), /policy requires independent review/);
  } finally {
    FactorySandbox.preflight = originalPreflight;
  }
});

test('run-level publisher reaches the GitHub fixture and preserves an ambiguous create result', async t => {
  if (process.platform !== 'linux') return t.skip('The publication fixture uses a POSIX Git shim.');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-factory-publish-run-'));
  const root = path.join(temporary, 'workspace'), bare = path.join(temporary, 'origin.git');
  const fixtureBin = path.join(temporary, 'bin'), githubState = path.join(temporary, 'github-state.json');
  await fs.mkdir(root, { recursive: true }); await fs.mkdir(fixtureBin);
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  const originalPath = process.env.PATH || '';
  const realGit = await fs.realpath(require('../src/executable.cjs').resolveExecutable('git', { ...process.env, PATH: originalPath }));
  const quote = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
  const rewrite = `url.file://${bare}.insteadOf=https://github.com/fixture/factory-publish.git`;
  await fs.writeFile(path.join(fixtureBin, 'git'), [
    '#!/bin/sh',
    `case " $* " in *" config --includes --name-only --get-regexp "*) exec ${quote(realGit)} "$@" ;; esac`,
    `case " $* " in *" remote get-url "*) exec ${quote(realGit)} "$@" ;; esac`,
    `exec ${quote(realGit)} -c ${quote(rewrite)} "$@"`,
    '',
  ].join('\n'), { mode: 0o700 });
  const ghShim = [
    '#!/usr/bin/env node',
    "const fs = require('node:fs');",
    'const args = process.argv.slice(2);',
    `const state = ${JSON.stringify(githubState)};`,
    "if (args[0] === 'auth' && args[1] === 'status') process.exit(0);",
    "if (args[0] === 'pr' && args[1] === 'list') { process.stdout.write('[]\\n'); process.exit(0); }",
    "if (args[0] === 'pr' && args[1] === 'create') { fs.writeFileSync(state, JSON.stringify({ createAttempts: 1 })); process.stderr.write('fixture ambiguous create response\\n'); process.exit(1); }",
    "process.stderr.write('unsupported fixture gh command\\n'); process.exit(2);",
    '',
  ].join('\n');
  await fs.writeFile(path.join(fixtureBin, 'gh'), ghShim, { mode: 0o700 });
  process.env.PATH = fixtureBin + path.delimiter + originalPath;
  try {
    const git = (cwd, args) => execFileSync('git', args, {
      cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
      env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, GIT_TERMINAL_PROMPT: '0' },
    }).trim();
    git(temporary, ['init', '-q', '--bare', '--initial-branch=main', bare]);
    git(root, ['init', '-q', '--initial-branch=main']);
    git(root, ['config', 'user.name', 'Factory Publish Fixture']);
    git(root, ['config', 'user.email', 'factory-publish@example.invalid']);
    await fs.writeFile(path.join(root, 'FEATURE.md'), '# Feature\n\n## Acceptance criteria\n- Publish this reviewed change as a draft.\n');
    const policyFile = 'policy.json';
    await fs.writeFile(path.join(root, policyFile), JSON.stringify({
      format: 'rabbithole/software-factory-policy/v1', name: 'Publication helper fixture', baseBranch: 'main', githubRepository: 'fixture/factory-publish',
      requiredChecks: [{ name: 'Node runtime identity', command: 'node', args: ['--version'], cwd: '.', timeout: 5000 }],
      protectedPaths: [], deniedPaths: [], limits: { maxTasks: 1, maxRunSeconds: 60, maxModelCalls: 1 },
      permissions: { edits: true, commands: false, nativeTools: ['read_file', 'write_file'] }, independentReviewRequired: false,
    }, null, 2) + '\n');
    git(root, ['remote', 'add', 'origin', 'https://github.com/fixture/factory-publish.git']);
    git(root, ['add', 'FEATURE.md', policyFile]);
    git(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Create publication helper fixture']);
    git(root, ['push', '-q', '--set-upstream', 'origin', 'main']);
    git(bare, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    const taskId = 'factory_publish_runlevel';
    const worktree = await TaskWorktrees.prepareFromOrigin(root, taskId);
    await fs.writeFile(path.join(worktree.path, 'implementation.txt'), 'reviewed candidate\n');
    git(worktree.path, ['add', 'implementation.txt']);
    git(worktree.path, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Create reviewed candidate']);
    const headSha = git(worktree.path, ['rev-parse', 'HEAD']);
    const specification = await Factory.loadSpecification(root, 'FEATURE.md');
    const policySource = await Factory.loadPolicy(root, policyFile);
    const attemptId = 'abcdef0123456789abcdef01';
    const task = Model.normalizeTask({
      ...Model.createTask({ title: 'Reviewed fixture candidate', goal: 'Publish the candidate.', reviewRequired: true }, taskId),
      status: 'completed', runAttemptId: attemptId,
      worktree,
      attemptHistory: [{ id: attemptId, status: 'completed', reviewDecision: 'approved' }],
    });
    await assert.rejects(Factory.publishDraftPR({
      root, repo: root, task, specification, policySource, policy: policySource.policy,
      checks: { passed: true, candidateSha: headSha, checks: [{ name: 'Node runtime identity', command: 'node', args: ['--version'], cwd: '.', status: 'passed', exitCode: 0, candidateSha: headSha }] },
      changedPaths: ['implementation.txt'], headSha, baseBranch: 'main', review: { status: 'approved' },
    }), /publication outcome may be uncertain/);
    assert.deepEqual(JSON.parse(await fs.readFile(githubState, 'utf8')), { createAttempts: 1 });
    assert.equal(git(bare, ['rev-parse', `refs/heads/${worktree.branch}`]), headSha);
  } finally {
    process.env.PATH = originalPath;
  }
});

test('authorized factory task executes a real native edit through a loopback model fixture', async t => {
  if (process.argv.includes('--factory-policy-check')) return t.skip('Nested Bubblewrap user namespaces are unavailable inside the outer policy-check sandbox; the isolated host integration path is qualified separately.');
  if (process.platform !== 'linux') return t.skip('Factory authorization requires the Linux Bubblewrap sandbox.');
  const bwrap = spawnSync('bwrap', ['--version'], { encoding: 'utf8' });
  if (bwrap.error || bwrap.status !== 0) return t.skip('Bubblewrap is unavailable on this host.');

  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-factory-host-'));
  const root = path.join(temporary, 'workspace');
  const bare = path.join(temporary, 'origin.git');
  await fs.mkdir(root, { recursive: true });
  t.after(() => fs.rm(temporary, { recursive: true, force: true }));
  const git = (cwd, args) => execFileSync('git', args, {
    cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, GIT_TERMINAL_PROMPT: '0' },
  }).trim();

  const specPath = 'FEATURE.md';
  const policyPath = 'policy.json';
  const planPath = 'PLAN.json';
  const policy = {
    format: 'rabbithole/software-factory-policy/v1',
    name: 'Loopback native host fixture', baseBranch: 'main', githubRepository: 'fixture/native-host',
    requiredChecks: [{ name: 'Node runtime identity', command: 'node', args: ['--version'], cwd: '.', timeout: 5000 }],
    protectedPaths: [], deniedPaths: [],
    limits: { maxTasks: 1, maxRunSeconds: 120, maxModelCalls: 4 },
    permissions: { edits: true, commands: false, nativeTools: ['read_file', 'write_file'] },
    independentReviewRequired: true,
  };
  await fs.writeFile(path.join(root, specPath), '# Feature\n\n## Acceptance criteria\n- Create the requested implementation file.\n');
  await fs.writeFile(path.join(root, policyPath), JSON.stringify(policy, null, 2) + '\n');

  git(temporary, ['init', '-q', '--bare', '--initial-branch=main', bare]);
  git(root, ['init', '-q', '--initial-branch=main']);
  git(root, ['config', 'user.name', 'Factory Host Fixture']);
  git(root, ['config', 'user.email', 'factory-host@example.invalid']);
  git(root, ['remote', 'add', 'origin', bare]);
  git(root, ['add', specPath, policyPath]);
  git(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Create factory host fixture']);
  git(root, ['push', '-q', '--set-upstream', 'origin', 'main']);
  git(bare, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
  await fs.appendFile(path.join(root, '.git', 'info', 'exclude'), '\n/.codingagentlib/\n');

  const specification = await Factory.loadSpecification(root, specPath);
  const policySource = await Factory.loadPolicy(root, policyPath);
  const proposal = {
    title: 'Create the bounded feature implementation',
    tasks: [{
      title: 'Create implementation file', goal: 'Create implementation.txt with the accepted feature result.',
      rationale: 'The file is the requested implementation artifact.', dependsOnIndexes: [],
      edits: true, commands: false, tools: ['read_file', 'write_file'],
    }],
    coverage: [{ criterion: 1, taskIndexes: [0], checks: ['Node runtime identity'], rationale: 'The task creates the requested file, while the named check confirms the pinned runtime is available.' }],
    unresolvedQuestions: [], assumptions: [],
  };
  let planningCall = 0;
  await FactoryPlanning.planFactory({
    root, specification, policySource,
    provider: { config: { transport: 'fixture', model: 'loopback-planning-fixture' } },
    completeModel: async () => {
      planningCall++;
      if (planningCall === 1 || planningCall === 3) return proposal;
      return { gaps: [], risks: [], questionsForHuman: [], coverageIssues: [] };
    },
    boardRevision: MultiplexerCli.revision(await MultiplexerCli.readBoard(root)), boardTaskCount: 0,
    confirm: async () => true,
    writeNewFile: async (destination, contents) => {
      await fs.writeFile(destination, contents, { flag: 'wx' });
      return destination;
    },
    output: planPath, requestTimeout: 5,
  });
  git(root, ['add', planPath]);
  git(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Pin reviewed factory plan']);
  git(root, ['push', '-q', 'origin', 'main']);

  const commonValues = { softwareFactorySpec: specPath, softwareFactoryPolicy: policyPath, input: planPath, softwareFactoryCoverage: planPath };
  const invoke = async (action, runId = '', overrides = {}) => {
    const board = await MultiplexerCli.readBoard(root);
    const options = {
      workspace: root,
      values: { ...commonValues, expectedRevision: MultiplexerCli.revision(board) },
      confirm: async () => true,
      signal: new AbortController().signal,
      ...overrides,
    };
    if (action !== 'authorize') return MultiplexerCli.run(['factory', action, ...(runId ? [runId] : [])], options);
    const originalParser = Factory.parseGitHubRemote;
    Factory.parseGitHubRemote = () => ({ host: 'github.com', repository: 'fixture/native-host' });
    try { return await MultiplexerCli.run(['factory', action, ...(runId ? [runId] : [])], options); }
    finally { Factory.parseGitHubRemote = originalParser; }
  };
  const imported = await invoke('import-plan');
  assert.equal(imported.executed, false);
  const runId = 'factory_native_host_fixture';
  const authorized = await invoke('authorize', runId);
  assert.equal(authorized.status, 'authorized');
  const prepared = await invoke('prepare', runId);
  assert.equal(prepared.status, 'prepared');

  const providerRequests = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const modelRequest = JSON.parse(body.messages[1].content);
    providerRequests.push({ body, modelRequest });
    const wrote = (modelRequest.events || []).some(event => event.kind === 'observation' && event.value?.tool === 'write_file');
    const reply = wrote
      ? { sessionId: modelRequest.sessionId, step: modelRequest.step, status: 'done', outcome: 'complete', plan: 'Check the created implementation.', summary: 'The implementation file was created.', action: null }
      : { sessionId: modelRequest.sessionId, step: modelRequest.step, status: 'act', plan: 'Create the requested implementation file.', summary: 'Writing in the prepared factory task worktree.', action: { tool: 'write_file', args: { path: 'implementation.txt', content: 'loopback host execution\n', expectedHash: 'missing' } } };
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}/chat`;
  const board = await MultiplexerCli.readBoard(root);
  const revision = MultiplexerCli.revision(board);
  const worker = path.resolve(__dirname, '../bin/codingagent-worker');
  const result = await runCli([
    '--workspace', root, '--worker', worker, '--yes',
    '--transport', 'openai', '--endpoint', endpoint, '--model', 'loopback-task-fixture',
    '--max-retries', '0', '--request-timeout', '5', '--steps', '2',
    'multiplexer', 'factory', 'run', runId,
    '--spec', specPath, '--policy-file', policyPath, '--expected-revision', revision,
  ], { ...process.env, RABBITHOLE_PRIMARY_TEST_KEY: 'fixture-only-key' });

  assert.equal(result.code, 0, result.stdout + result.stderr);
  assert.equal(JSON.parse(result.stdout).status, 'completed');
  assert.equal(providerRequests.length, 2, 'the local provider proposed one edit and then reported completion');
  assert.ok(providerRequests.every(item => item.body.model === 'loopback-task-fixture'));
  const finalBoard = await MultiplexerCli.readBoard(root);
  const task = finalBoard.find(item => item.id === imported.taskIds[0]);
  assert.equal(task.status, 'completed');
  const taskWorktree = await TaskWorktrees.inspect(root, task.id, task.worktree);
  assert.equal(await fs.readFile(path.join(taskWorktree.path, 'implementation.txt'), 'utf8'), 'loopback host execution\n');
  const integrated = await invoke('integrate', runId);
  assert.equal(integrated.status, 'integrated');
  let verified;
  try { verified = await invoke('verify', runId); }
  catch (error) {
    const saved = await FactoryRun.readManifest(root, runId);
    throw Error(String(error.message || error) + ' Check receipt: ' + JSON.stringify(saved?.checks));
  }
  assert.equal(verified.status, 'verified');
  assert.equal(verified.checks[0].status, 'passed');
  assert.equal((await FactoryRun.readManifest(root, runId)).checks.passed, true);
  let reviewCalls = 0;
  const reviewed = await invoke('review', runId, {
    reviewModel: async (reviewRequest, { onRequest }) => {
      reviewCalls++;
      await onRequest();
      assert.ok(reviewRequest.patch?.includes('implementation.txt'));
      return { verdict: 'approve', summary: 'The fixture candidate matches the bounded acceptance criterion.', findings: [] };
    },
    reviewModelId: 'loopback-review-fixture',
  });
  assert.equal(reviewed.status, 'reviewed');
  assert.equal(reviewCalls, 1);
  const evidencePath = process.env.RABBITHOLE_FACTORY_HOST_EVIDENCE;
  if (evidencePath) {
    const saved = await FactoryRun.readManifest(root, runId);
    const report = {
      format: 'rabbithole/software-factory-loopback-host-evidence/v1',
      recordedAt: new Date().toISOString(),
      source: await Provenance.sourceIdentity(),
      environment: { platform: process.platform, release: os.release(), node: process.version, bubblewrap: bwrap.stdout.trim() },
      repository: { origin: 'temporary local bare Git repository', githubIdentity: 'fixture/native-host' },
      planning: { route: 'deterministic injected fixture callback', importedDrafts: imported.taskIds.length, authorization: authorized.status, preparation: prepared.status },
      taskRun: { command: 'multiplexer factory run', engine: 'actual headless CLI and native worker', provider: 'OpenAI-compatible loopback HTTP fixture', modelCalls: providerRequests.length, status: JSON.parse(result.stdout).status, taskStatus: task.status, commit: taskWorktree.head, changedPaths: await TaskWorktrees.changedPaths(root, task.id, task.worktree) },
      integration: { status: integrated.status, candidateSha: integrated.candidate.head },
      verification: { status: verified.status, checks: saved.checks.checks.map(item => ({ name: item.name, status: item.status, exitCode: item.exitCode, candidateSha: item.candidateSha })), sandbox: saved.checks.sandbox },
      review: { status: reviewed.status, verdict: saved.review.verdict, calls: reviewCalls, route: 'deterministic injected no-tools fixture', acceptance: 'fixture confirmation returned true' },
      serviceBoundaries: { provider: 'loopback only', git: 'local bare origin', github: 'not contacted' },
      limitations: ['Fixture provider, plan model, independent review and confirmations are deterministic; no live model quality or human acceptance is qualified.', 'This report qualifies the current Linux host only; it does not qualify shared-board fencing, installed VS Code UI, or live GitHub publication.'],
    };
    await fs.writeFile(path.resolve(evidencePath), JSON.stringify(report, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  }
  assert.doesNotMatch(result.stdout + result.stderr, /fixture-only-key/);
});
