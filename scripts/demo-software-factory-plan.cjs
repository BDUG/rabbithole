#!/usr/bin/env node
'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);
const Factory = require('../codingagentlib/vscode/src/software-factory.cjs');
const Planning = require('../codingagentlib/vscode/src/software-factory-planning.cjs');
const MultiplexerCli = require('../codingagentlib/vscode/src/cli-multiplexer.cjs');

async function git(root, args) {
  return execFileAsync('git', args, {
    cwd: root,
    env: { ...process.env, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, GIT_TERMINAL_PROMPT: '0' },
    shell: false,
    windowsHide: true,
    timeout: 10000,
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

function fixturePlan(title = 'Fixture plan') {
  return {
    title,
    tasks: [{
      title: 'Prepare a reviewable fixture change',
      goal: 'Create a bounded implementation task for the approved acceptance criterion.',
      rationale: 'This task models the implementation step; it is a proposal only.',
      dependsOnIndexes: [],
      edits: true,
      commands: false,
      tools: ['read_file', 'write_file'],
    }],
    coverage: [{
      criterion: 1,
      taskIndexes: [0],
      checks: ['Fixture runtime identity (not executed)'],
      rationale: 'The proposed task addresses the criterion; the named check is a fixture label and is not run by this demo.',
    }],
    unresolvedQuestions: [],
    assumptions: ['The demo uses a temporary local repository and deterministic fixture responses.'],
  };
}

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'software-factory-plan-demo-'));
  try {
    await fs.mkdir(path.join(root, 'docs'), { recursive: true });
    await fs.writeFile(path.join(root, 'README.md'), '# Local factory fixture\n', 'utf8');
    await fs.writeFile(path.join(root, 'docs', 'FEATURE.md'), [
      '# Offline planning fixture',
      '',
      '## Acceptance criteria',
      '- The plan maps the criterion to a reviewable implementation task.',
      '',
    ].join('\n'), 'utf8');
    const policy = {
      format: Factory.POLICY_FORMAT,
      name: 'Offline planning fixture policy',
      baseBranch: 'main',
      requiredChecks: [{ name: 'Fixture runtime identity (not executed)', command: 'node', args: ['--version'], cwd: '.', timeout: 10000 }],
      protectedPaths: [],
      deniedPaths: [],
      limits: { maxTasks: 5, maxRunSeconds: 300, maxModelCalls: 10 },
      permissions: { edits: true, commands: false, nativeTools: ['read_file', 'write_file'] },
      independentReviewRequired: true,
    };
    await fs.writeFile(path.join(root, '.factory-policy.json'), JSON.stringify(policy, null, 2) + '\n', 'utf8');
    await git(root, ['init', '-q', '--initial-branch=main']);
    await git(root, ['config', 'user.name', 'Factory Fixture']);
    await git(root, ['config', 'user.email', 'factory-fixture@example.invalid']);
    await git(root, ['add', 'README.md', 'docs/FEATURE.md', '.factory-policy.json']);
    await git(root, ['commit', '-q', '--no-verify', '-m', 'Create offline factory fixture']);

    const [specification, policySource] = await Promise.all([
      Factory.loadSpecification(root, 'docs/FEATURE.md'),
      Factory.loadPolicy(root, '.factory-policy.json'),
    ]);
    const responses = [
      fixturePlan('Offline fixture plan'),
      { gaps: [], risks: [], questionsForHuman: [], coverageIssues: [] },
      fixturePlan('Offline fixture plan'),
    ];
    let providerCalls = 0;
    const result = await Planning.planFactory({
      root,
      specification,
      policySource,
      provider: { config: { transport: 'fixture', model: 'deterministic-planner-fixture' } },
      completeModel: async () => {
        if (providerCalls >= responses.length) throw Error('Offline planner fixture received an unexpected extra request.');
        return responses[providerCalls++];
      },
      boardRevision: 'a'.repeat(64),
      boardTaskCount: 0,
      confirm: async () => true,
      writeNewFile: (destination, contents) => writeNewFile(root, path.relative(root, destination), contents),
      output: 'docs/FEATURE-PLAN.json',
      requestTimeout: 5,
    });
    const saved = await Planning.loadFactoryPlan(root, 'docs/FEATURE-PLAN.json', { specification, policySource });
    const emptyBoard = await MultiplexerCli.readBoard(root);
    const imported = await MultiplexerCli.run(['factory', 'import-plan'], {
      workspace: root,
      values: {
        softwareFactorySpec: 'docs/FEATURE.md',
        softwareFactoryPolicy: '.factory-policy.json',
        input: 'docs/FEATURE-PLAN.json',
        expectedRevision: MultiplexerCli.revision(emptyBoard),
      },
      confirm: async () => true,
    });
    const board = await MultiplexerCli.readBoard(root);
    const importedTasks = board.filter(task => imported.taskIds.includes(task.id));
    if (providerCalls !== 3 || imported.status !== 'drafts_imported' || importedTasks.length !== 1 || importedTasks.some(task => task.status !== 'draft')) {
      throw Error('Offline plan demo did not produce the expected draft-only board import.');
    }

    process.stdout.write(JSON.stringify({
      format: 'rabbithole/software-factory-offline-plan-demo/v1',
      mode: 'deterministic local fixture',
      externalProviderRequests: 0,
      fixturePlannerCalls: providerCalls,
      plan: { status: result.status, path: 'docs/FEATURE-PLAN.json', sha256: saved.sha256, taskCount: importedTasks.length },
      import: { status: imported.status, executed: imported.executed, boardRevision: imported.revision },
      importedTasks: importedTasks.map(task => ({ id: task.id, title: task.title, status: task.status })),
      stages: { execution: 'not-run', policyChecks: 'not-run', independentReview: 'not-run', publication: 'not-run', reconciliation: 'not-run' },
      qualification: 'This demonstrates deterministic planning, saved-plan validation, and draft-only task import. It does not qualify execution, the full factory pipeline, or any live integration.',
    }, null, 2) + '\n');
  } finally {
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch(error => {
  process.stderr.write('software-factory plan demo: ' + String(error.message || error) + '\n');
  process.exitCode = 1;
});
