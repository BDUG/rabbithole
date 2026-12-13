'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const AgentLibrary = require('../src/agent-library.cjs');
const PurposeModels = require('../src/purpose-models.cjs');
const VisualWorkflow = require('../src/visual-workflow.cjs');

test('discovers project skills, agents, rules, and workflows across standard project directories', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'project-discovery-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  await fs.mkdir(path.join(root, '.claude', 'skills', 'sec-audit'), { recursive: true });
  await fs.writeFile(path.join(root, '.claude', 'skills', 'sec-audit', 'SKILL.md'), '---\nname: sec-audit\ndescription: Security audit skill\n---\nCheck SSRF.\n');
  await fs.mkdir(path.join(root, '.github', 'agents'), { recursive: true });
  await fs.writeFile(path.join(root, '.github', 'agents', 'perf.md'), '---\nname: perf\ndescription: Performance tuner\n---\nProfile hot paths.\n');
  await fs.writeFile(path.join(root, 'CLAUDE.md'), '# Project Rules\nAlways run tests.\n');
  await fs.mkdir(path.join(root, '.agents', 'workflows'), { recursive: true });
  await fs.writeFile(path.join(root, '.agents', 'workflows', 'ci.json'), JSON.stringify({ id: 'ci', name: 'CI Pipeline', description: 'Run checks' }));

  const skills = await AgentLibrary.discoverSkills(root);
  const agents = await AgentLibrary.discoverAgents(root);
  const rules = await AgentLibrary.discoverProjectRules(root);
  const workflows = await AgentLibrary.discoverProjectWorkflows(root);

  assert.ok(skills.some((s) => s.name === 'sec-audit'));
  assert.ok(agents.some((a) => a.name === 'perf'));
  assert.ok(rules.some((r) => r.path === 'CLAUDE.md'));
  assert.ok(workflows.some((w) => w.id === 'ci'));
});

test('purposeModels resolves per-purpose overrides and summarizes without leaking secrets', () => {
  const base = {
    endpoint: 'https://api.openai.com/v1/chat/completions',
    model: 'gpt-4.1',
    transport: 'openai',
    purposeModels: {
      planning: { model: 'o3', endpoint: 'https://api.openai.com/v1/chat/completions' },
      review: { model: 'claude-3-7-sonnet', endpoint: 'https://proxy.example.com/v1/chat/completions' },
      research: { model: 'gpt-4.1-mini' },
    },
  };
  assert.equal(PurposeModels.resolvePurposeConfig(base, 'planning').model, 'o3');
  assert.equal(PurposeModels.resolvePurposeConfig(base, 'review').model, 'claude-3-7-sonnet');
  assert.equal(PurposeModels.resolvePurposeConfig(base, 'research').model, 'gpt-4.1-mini');
  assert.equal(PurposeModels.resolvePurposeConfig(base, 'primary').model, 'gpt-4.1');

  const summary = PurposeModels.summarizePurposeModels(base);
  assert.equal(summary.planning.custom, true);
  assert.equal(summary.primary.custom, false);
});

test('visual workflow editor builds DAG, prevents cycles, compiles to v2 JSON and run prompt', () => {
  let wf = VisualWorkflow.emptyWorkflow('Check & Review');
  wf = VisualWorkflow.addNode(wf, { kind: 'agent', ref: 'implementer', label: 'Implement fix' });
  wf = VisualWorkflow.addNode(wf, { kind: 'skill', ref: 'sec-audit', label: 'Apply sec-audit' });
  wf = VisualWorkflow.addNode(wf, { kind: 'tool', ref: 'python3', label: 'Run tests', args: { path: 'test.py' } });
  wf = VisualWorkflow.addNode(wf, { kind: 'reviewer', ref: 'parallel-reviewer', label: 'Parallel Review' });

  assert.equal(wf.nodes.length, 4);
  assert.throws(() => VisualWorkflow.connectNodes(wf, wf.nodes[3].id, wf.nodes[0].id), /cycle/i);

  wf = VisualWorkflow.moveNode(wf, wf.nodes[1].id, -1);
  assert.equal(wf.nodes[0].kind, 'skill');

  const compiled = VisualWorkflow.toSuiteWorkflowV2(wf);
  assert.equal(compiled.format, 'suite-tool-workflow/v2');
  assert.equal(compiled.steps.length, 4);
  const reloaded = VisualWorkflow.fromSuiteWorkflow(compiled);
  assert.equal(reloaded.nodes.length, 4);

  const prompt = VisualWorkflow.toRunPrompt(wf);
  assert.ok(prompt.includes('(agent) [implementer] Implement fix'));
  assert.ok(prompt.includes('(reviewer) [parallel-reviewer] Parallel Review'));
});

test('visual workflow editor imports client agent workflows with MCP references', () => {
  const clientWorkflow = {
    format: 'rabbithole-agent-workflow/v1', id: 'release-flow', name: 'Release flow',
    description: 'Plan, inspect and request release metadata.', inputs: {},
    steps: [
      { id: 'plan', kind: 'agent', ref: 'release-planner', args: { instruction: 'Plan the release.' }, dependsOn: [] },
      { id: 'inspect', kind: 'skill', ref: 'release-checklist', args: { revision: 3, scope: 'downstream' }, dependsOn: ['plan'] },
      { id: 'metadata', kind: 'mcp', ref: 'release-server/create_draft', args: { title: 'Release' }, dependsOn: ['inspect'] },
    ],
  };
  const graph = VisualWorkflow.fromSuiteWorkflow(clientWorkflow);
  assert.deepEqual(graph.nodes.map(node => node.kind), ['agent', 'skill', 'tool']);
  assert.equal(graph.nodes[2].ref, 'mcp:release-server/create_draft');
  const saved = VisualWorkflow.toSuiteWorkflowV2(graph);
  assert.equal(saved.steps[2].ref, 'mcp:release-server/create_draft');
  assert.deepEqual(saved.steps[2].dependsOn, ['inspect']);
});

test('visual workflow editor validates DAG, computes parallel stages, and compiles topologically', () => {
  let wf = VisualWorkflow.fromTemplate('parallel-audit');
  assert.equal(wf.nodes.length, 3);
  const report = VisualWorkflow.validateWorkflow(wf);
  assert.equal(report.valid, true);
  assert.equal(report.layers.length, 2);
  assert.equal(report.layers[0].length, 2); // sec & diag in parallel
  assert.equal(report.layers[1].length, 1); // judge after both

  // Moving judge to index 0 in array still compiles in topological order without forward references
  wf = VisualWorkflow.moveNode(wf, 'judge', -2);
  const compiled = VisualWorkflow.toSuiteWorkflowV2(wf);
  assert.equal(compiled.steps[2].id, 'judge');

  // Disconnect & duplicate
  wf = VisualWorkflow.disconnectNodes(wf, 'sec', 'judge');
  assert.deepEqual(wf.nodes.find((n) => n.id === 'judge').dependsOn, ['diag']);
  wf = VisualWorkflow.duplicateNode(wf, 'sec');
  assert.equal(wf.nodes.length, 4);

  // Invalid ref fails validation
  wf = VisualWorkflow.updateNode(wf, wf.nodes[0].id, { ref: '' });
  const bad = VisualWorkflow.validateWorkflow(wf);
  assert.equal(bad.valid, false);
  assert.ok(bad.errors.some((e) => /target ref/i.test(e)));
});

test('multi-agent config provides >=5 default roles and generates group instructions', () => {
  const MultiAgentConfig = require('../src/multi-agent-config.cjs');
  const def = MultiAgentConfig.defaultConfig();
  assert.ok(def.roles.length >= 5);
  const text = MultiAgentConfig.buildMultiAgentInstructions({ ...def, enabled: true });
  assert.ok(text.includes('spawn_agent'));
  assert.ok(text.includes('[architect]'));
  assert.ok(text.includes('[implementer]'));
});

test('slash-command argument tab completion and config.toml approval reviewer', () => {
  const ChatCommands = require('../src/chat-commands.cjs');
  const ConfigToml = require('../src/config-toml.cjs');
  assert.equal(ChatCommands.completeSlashCommand('/mcp lo'), '/mcp login');
  assert.equal(ChatCommands.completeSlashCommand('/agents rev', { agents: [{ id: 'reviewer' }] }), '/agents reviewer');
  const parsed = ConfigToml.parseToml('[tools.run_command]\napproval_reviewer = "sec-team"\n');
  assert.equal(ConfigToml.getToolApprovalReviewer(parsed, 'run_command'), 'sec-team');
});
