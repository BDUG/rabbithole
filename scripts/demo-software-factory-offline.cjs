#!/usr/bin/env node
'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');
const execFileAsync = promisify(execFile);

const Factory = require('../codingagentlib/vscode/src/software-factory.cjs');
const FactoryRun = require('../codingagentlib/vscode/src/software-factory-run.cjs');
const FactorySandbox = require('../codingagentlib/vscode/src/software-factory-sandbox.cjs');
const Planning = require('../codingagentlib/vscode/src/software-factory-planning.cjs');
const MultiplexerCli = require('../codingagentlib/vscode/src/cli-multiplexer.cjs');
const Usage = require('../codingagentlib/vscode/src/usage.cjs');
const Provenance = require('../codingagentlib/vscode/scripts/release-provenance.cjs');

async function git(root, args) {
  return execFileAsync('git', args, {
    cwd: root,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, GIT_TERMINAL_PROMPT: '0' },
    shell: false,
    windowsHide: true,
    timeout: 15000,
  });
}

async function writeNewFile(root, relativePath, contents) {
  const destination = path.resolve(root, relativePath);
  const relative = path.relative(root, destination);
  if (!relative || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw Error('Fixture output escaped its temporary workspace.');
  await fs.mkdir(path.dirname(destination), { recursive: true });
  const handle = await fs.open(destination, 'wx', 0o600);
  try { await handle.writeFile(contents, 'utf8'); }
  finally { await handle.close(); }
  return destination;
}

function fixturePlan() {
  return {
    title: 'Offline factory fixture plan',
    tasks: [{
      title: 'Create a bounded fixture implementation',
      goal: 'Create the fixture output file for the single approved acceptance criterion.',
      rationale: 'This bounded task maps the criterion to a reviewable change; its implementation is simulated by the demo runner.',
      dependsOnIndexes: [],
      edits: true,
      commands: false,
      tools: ['read_file', 'write_file'],
    }],
    coverage: [{
      criterion: 1,
      taskIndexes: [0],
      checks: ['Fixture candidate identity'],
      rationale: 'The task creates the requested candidate file; the named check is a fixture receipt and is not executed by this demo.',
    }],
    unresolvedQuestions: [],
    assumptions: ['All model, execution, check, review and GitHub behavior is deterministic fixture behavior.'],
  };
}

function fixturePolicy() {
  return {
    format: Factory.POLICY_FORMAT,
    name: 'Offline deterministic factory fixture',
    baseBranch: 'main',
    githubRepository: 'fixture/factory',
    requiredChecks: [{ name: 'Fixture candidate identity', command: 'node', args: ['--version'], cwd: '.', timeout: 10000 }],
    protectedPaths: [],
    deniedPaths: [],
    limits: { maxTasks: 5, maxRunSeconds: 300, maxModelCalls: 10 },
    permissions: { edits: true, commands: false, nativeTools: ['read_file', 'write_file'] },
    independentReviewRequired: true,
  };
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.length && (argv.length !== 2 || argv[0] !== '--evidence' || !argv[1])) throw Error('Use node scripts/demo-software-factory-offline.cjs [--evidence OUTPUT.json].');
  const evidenceFile = argv[1] ? path.resolve(argv[1]) : '';
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'software-factory-offline-demo-'));
  const root = path.join(temporary, 'workspace');
  const bare = path.join(temporary, 'origin.git');
  const calls = { planner: 0, taskExecutor: 0, policyCheck: 0, reviewer: 0, githubFixtures: 0, confirmations: 0 };
  const external = { networkRequestAttempts: 0 };
  const stages = {};
  const runId = 'factory_fixture_demo';
  const networkOriginals = { httpRequest: http.request, httpGet: http.get, httpsRequest: https.request, httpsGet: https.get, netConnect: net.connect, netCreateConnection: net.createConnection, fetch: globalThis.fetch };
  const prior = {
    preflight: FactorySandbox.preflight,
    parseGitHubRemote: Factory.parseGitHubRemote,
    runRequiredChecks: Factory.runRequiredChecks,
    publishDraftPR: Factory.publishDraftPR,
    inspectDraftPR: Factory.inspectDraftPR,
  };
  let inspectCalls = 0;

  try {
    const denyNetwork = () => {
      external.networkRequestAttempts++;
      throw Error('Offline factory demo blocked an unexpected network request.');
    };
    http.request = http.get = https.request = https.get = net.connect = net.createConnection = denyNetwork;
    globalThis.fetch = async () => denyNetwork();
    await fs.mkdir(path.join(root, 'docs'), { recursive: true });
    await fs.writeFile(path.join(root, 'README.md'), '# Offline factory fixture\n', 'utf8');
    await fs.writeFile(path.join(root, 'docs', 'FEATURE.md'), [
      '# Offline factory fixture feature',
      '',
      '## Acceptance criteria',
      '- The candidate contains a fixture implementation file.',
      '',
    ].join('\n'), 'utf8');
    await fs.writeFile(path.join(root, '.factory-policy.json'), JSON.stringify(fixturePolicy(), null, 2) + '\n', 'utf8');

    await git(temporary, ['init', '-q', '--bare', '--initial-branch=main', bare]);
    await git(root, ['init', '-q', '--initial-branch=main']);
    await git(root, ['config', 'user.name', 'Factory Fixture']);
    await git(root, ['config', 'user.email', 'factory-fixture@example.invalid']);
    await git(root, ['remote', 'add', 'origin', bare]);
    await git(root, ['add', 'README.md', 'docs/FEATURE.md', '.factory-policy.json']);
    await git(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Create offline factory fixture']);
    await git(root, ['push', '-q', '--set-upstream', 'origin', 'main']);
    await git(bare, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
    await fs.appendFile(path.join(root, '.git', 'info', 'exclude'), '\n/.codingagentlib/\n');

    FactorySandbox.preflight = ({ commands = [] } = {}) => ({
      profile: FactorySandbox.PROFILE,
      bubblewrapPath: '/fixture/bin/bwrap',
      bubblewrapVersion: 'bubblewrap 0.8.0',
      executables: [...new Set(commands)].sort().map(name => ({ name, path: process.execPath })),
      writablePaths: ['/workspace', '/tmp'],
      network: 'unshared',
    });
    Factory.parseGitHubRemote = () => ({ host: 'github.com', repository: 'fixture/factory' });
    Factory.runRequiredChecks = async (worktreeRoot, policy, { inspectHead, inspectClean } = {}) => {
      calls.policyCheck++;
      const candidateSha = await inspectHead(worktreeRoot);
      if (!await inspectClean(worktreeRoot)) throw Error('Fixture candidate was not clean before its simulated check.');
      const now = Date.now();
      const checks = policy.requiredChecks.map(check => ({
        name: check.name, command: check.command, args: [...check.args], cwd: check.cwd,
        resolvedExecutable: process.execPath, status: 'passed', exitCode: 0, timedOut: false,
        startedAt: now, finishedAt: now, candidateSha,
        output: 'SIMULATED FIXTURE RECEIPT — command was not run.',
        reason: 'Fixture-only evidence; not a real policy check.',
      }));
      return {
        format: 'rabbithole/software-factory-checks/v1', candidateSha, checks,
        sandbox: FactorySandbox.preflight({ workspace: worktreeRoot, commands: [...new Set(policy.requiredChecks.map(check => check.command))].sort() }),
        passed: checks.length === policy.requiredChecks.length,
      };
    };
    Factory.publishDraftPR = async () => {
      calls.githubFixtures++;
      throw Error('Fixture timeout after a simulated GitHub create attempt; no GitHub request or remote write occurred.');
    };
    Factory.inspectDraftPR = async ({ branch, baseBranch, headSha }) => {
      calls.githubFixtures++;
      inspectCalls++;
      if (inspectCalls === 1) return {
        status: 'not_found', repository: 'fixture/factory', branch, baseBranch,
        remoteSha: '', expectedSha: headSha,
      };
      return {
        status: 'found', repository: 'fixture/factory', branch, baseBranch, headSha,
        pullRequest: {
          provider: 'github', number: 42, url: 'https://github.com/fixture/factory/pull/42',
          baseBranch, headSha, isDraft: true, createdAt: Date.now(), existing: true,
        },
      };
    };

    const [specification, policySource] = await Promise.all([
      Factory.loadSpecification(root, 'docs/FEATURE.md'),
      Factory.loadPolicy(root, '.factory-policy.json'),
    ]);
    const fixtureResponses = [fixturePlan(), { gaps: [], risks: [], questionsForHuman: [], coverageIssues: [] }, fixturePlan()];
    const planResult = await Planning.planFactory({
      root, specification, policySource,
      provider: { config: { transport: 'fixture', model: 'deterministic-planner-fixture' } },
      completeModel: async () => {
        if (calls.planner >= fixtureResponses.length) throw Error('Planner fixture received an unexpected request.');
        return fixtureResponses[calls.planner++];
      },
      boardRevision: MultiplexerCli.revision(await MultiplexerCli.readBoard(root)),
      boardTaskCount: 0,
      confirm: async () => { calls.confirmations++; return true; },
      writeNewFile: (destination, contents) => writeNewFile(root, path.relative(root, destination), contents),
      output: 'docs/FEATURE-PLAN.json',
      requestTimeout: 5,
    });
    const savedPlan = await Planning.loadFactoryPlan(root, 'docs/FEATURE-PLAN.json', { specification, policySource });
    await git(root, ['add', 'docs/FEATURE-PLAN.json']);
    await git(root, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Save fixture factory plan']);
    await git(root, ['push', '-q', 'origin', 'main']);
    stages.plan = { status: planResult.status, fixturePlannerCalls: calls.planner, taskCount: savedPlan.plan.tasks.length };

    const commonValues = {
      softwareFactorySpec: 'docs/FEATURE.md',
      softwareFactoryPolicy: '.factory-policy.json',
      softwareFactoryCoverage: 'docs/FEATURE-PLAN.json',
      input: 'docs/FEATURE-PLAN.json',
    };
    const taskIds = savedPlan.plan.tasks.map(task => task.id);
    const invoke = async (action, selectedRunId = '', extraValues = {}) => {
      const board = await MultiplexerCli.readBoard(root);
      return MultiplexerCli.run(['factory', action, ...(selectedRunId ? [selectedRunId] : [])], {
        workspace: root,
        values: { ...commonValues, softwareFactoryTaskIds: taskIds.join(','), expectedRevision: MultiplexerCli.revision(board), ...extraValues },
        confirm: async () => { calls.confirmations++; return true; },
        runTask: async (task, context) => {
          calls.taskExecutor++;
          const outputPath = await writeNewFile(context.workspaceRoot, 'src/fixture-result.txt', 'fixture implementation; simulated, not production code\n');
          await git(context.workspaceRoot, ['add', '--', path.relative(context.workspaceRoot, outputPath)]);
          await git(context.workspaceRoot, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Simulate ' + task.title]);
          return {
            status: 'complete', summary: 'Fixture runner created a simulated candidate file.',
            sessionId: 'offline-fixture-session', modelMetrics: Usage.empty(),
          };
        },
        reviewModel: async (_request, options) => {
          calls.reviewer++;
          await options.onRequest();
          return { verdict: 'approve', summary: 'Deterministic fixture reviewer approval; not a real review.', findings: [] };
        },
        reviewModelId: 'deterministic-review-fixture',
      });
    };

    const imported = await invoke('import-plan');
    stages.import = { status: imported.status, executed: imported.executed, draftCount: imported.taskIds.length };
    if (imported.status !== 'drafts_imported' || imported.executed !== false) throw Error('Plan import did not remain draft-only.');

    const authorized = await invoke('authorize', runId);
    stages.authorize = { status: authorized.status, runId: authorized.runId };
    const prepared = await invoke('prepare', runId);
    stages.prepare = { status: prepared.status, taskWorktrees: prepared.worktrees.length };
    const executed = await invoke('run', runId);
    stages.execution = { engineStatus: executed.status, evidence: 'fixture-simulated; not a real agent execution receipt' };
    const integrated = await invoke('integrate', runId);
    stages.integration = { status: integrated.status, candidateSha: integrated.candidate.head };
    const verified = await invoke('verify', runId);
    stages.policyChecks = { engineStatus: verified.status, evidence: 'fixture-simulated; the configured command was not run' };
    const reviewed = await invoke('review', runId);
    stages.independentReview = { engineStatus: reviewed.status, evidence: 'fixture-simulated; not a real independent review' };

    let publicationError = '';
    try { await invoke('publish-run', runId); }
    catch (error) { publicationError = String(error.message || error); }
    const reserved = await FactoryRun.readManifest(root, runId);
    if (!publicationError || reserved?.status !== 'publishing') throw Error('Fixture publication did not preserve the uncertain publishing state.');
    stages.publication = { engineStatus: 'uncertain', fixtureCreateAttempts: 1, evidence: 'fixture-simulated; no GitHub request or remote write occurred' };
    const missing = await invoke('reconcile-publication', runId);
    stages.reconciliationNotFound = { engineStatus: missing.status, automaticRetry: false, publicationRetries: 0, evidence: 'fixture GitHub inspection' };
    const reconciled = await invoke('reconcile-publication', runId);
    stages.reconciliationFound = { engineStatus: reconciled.status, reconciled: reconciled.reconciled, readOnlyInspections: inspectCalls, publicationRetries: 0, evidence: 'fixture GitHub inspection; no real PR exists' };
    if (missing.status !== 'not_found' || reconciled.status !== 'published' || reconciled.reconciled !== true) throw Error('Fixture publication reconciliation did not exercise both safe outcomes.');

    const manifest = await FactoryRun.readManifest(root, runId);
    const board = await MultiplexerCli.readBoard(root);
    const importedTasks = board.filter(task => taskIds.includes(task.id));
    if (manifest.status !== 'published' || importedTasks.length !== taskIds.length || importedTasks.some(task => task.status !== 'completed')) {
      throw Error('Offline fixture did not finish in the expected local state.');
    }
    const report = {
      format: 'rabbithole/software-factory-offline-demo/v1',
      observedAt: new Date().toISOString(),
      command: `node ${path.relative(process.cwd(), __filename).split(path.sep).join('/')}${evidenceFile ? ' --evidence ' + path.relative(process.cwd(), evidenceFile).split(path.sep).join('/') : ''}`,
      source: {
        extension: await Provenance.sourceIdentity(),
        demoScript: { path: path.relative(process.cwd(), __filename).split(path.sep).join('/'), sha256: crypto.createHash('sha256').update(await fs.readFile(__filename)).digest('hex') },
      },
      environment: { node: process.version, platform: process.platform, arch: process.arch, git: String((await git(root, ['--version'])).stdout || '').trim() },
      mode: 'deterministic fixture orchestration over a temporary local Git repository and bare origin',
      externalServices: external,
      localGit: { origin: 'temporary local bare repository; no external remote', externalNetworkRequests: external.networkRequestAttempts },
      fixtureCalls: calls,
      stages,
      finalState: { localManifestStatus: manifest.status, draftPR: 'fixture identity only; no real PR was created', taskCount: importedTasks.length },
      qualification: 'This exercises local factory orchestration, real local Git/worktree operations, input/manifest validation and uncertain-publication reconciliation. Planning, task execution, policy checks, review and GitHub behavior are fixture-simulated. HTTP, HTTPS, TCP and fetch network calls are blocked. No simulated receipt is real verification, review approval, provider evidence or publication evidence; live integrations and sandbox boundaries remain unqualified.',
    };
    if (evidenceFile) {
      const relative = path.relative(temporary, evidenceFile);
      if (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative)) throw Error('Evidence output must be outside the temporary demo workspace so it survives cleanup.');
      await fs.mkdir(path.dirname(evidenceFile), { recursive: true });
      await fs.writeFile(evidenceFile, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    }
    process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  } finally {
    http.request = networkOriginals.httpRequest;
    http.get = networkOriginals.httpGet;
    https.request = networkOriginals.httpsRequest;
    https.get = networkOriginals.httpsGet;
    net.connect = networkOriginals.netConnect;
    net.createConnection = networkOriginals.netCreateConnection;
    globalThis.fetch = networkOriginals.fetch;
    FactorySandbox.preflight = prior.preflight;
    Factory.parseGitHubRemote = prior.parseGitHubRemote;
    Factory.runRequiredChecks = prior.runRequiredChecks;
    Factory.publishDraftPR = prior.publishDraftPR;
    Factory.inspectDraftPR = prior.inspectDraftPR;
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

main().catch(error => {
  process.stderr.write('software-factory offline demo: ' + String(error.message || error) + '\n');
  process.exitCode = 1;
});
