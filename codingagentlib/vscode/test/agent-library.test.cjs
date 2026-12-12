'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const AgentLibrary = require('../src/agent-library.cjs');

async function workspace(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-skills-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

test('workspace skills can be created and edited durably with optimistic file revisions', async (t) => {
  const root = await workspace(t);
  const created = await AgentLibrary.saveWorkspaceSkill(root, {
    id: 'python-workflows', description: 'Build repeatable Python scripts',
    body: '## Procedure\n\nWrite a managed script and verify it.',
  });
  assert.equal(created.path, '.agents/skills/python-workflows/SKILL.md');
  let [skill] = await AgentLibrary.discoverSkills(root);
  assert.equal(skill.name, 'python-workflows');
  assert.match(skill.body, /managed script/);
  const source = await fs.readFile(path.join(root, skill.path), 'utf8');
  await fs.writeFile(path.join(root, skill.path), source + '\nExternal edit\n');
  await assert.rejects(AgentLibrary.saveWorkspaceSkill(root, {
    id: skill.name, path: skill.path, expectedHash: skill.sha256,
    description: 'Updated', body: skill.body,
  }), /changed on disk/);
});

test('skill updates preserve unrelated frontmatter and reject symlinked workspace roots', async (t) => {
  const root = await workspace(t);
  const dir = path.join(root, '.agents', 'skills', 'audit');
  await fs.mkdir(dir, { recursive: true });
  const file = path.join(dir, 'SKILL.md');
  await fs.writeFile(file, '---\nname: audit\ndescription: Old\nlicense: MIT\n---\n\nOld body\n');
  const [skill] = await AgentLibrary.discoverSkills(root);
  await AgentLibrary.saveWorkspaceSkill(root, {
    id: skill.name, path: skill.path, expectedHash: skill.sha256,
    description: 'Updated description', body: 'Updated body',
  });
  const updated = await fs.readFile(file, 'utf8');
  assert.match(updated, /license: MIT/);
  assert.match(updated, /description: "Updated description"/);
  assert.match(updated, /Updated body/);

  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-outside-'));
  t.after(() => fs.rm(outside, { recursive: true, force: true }));
  await fs.rm(path.join(root, '.agents'), { recursive: true, force: true });
  await fs.symlink(outside, path.join(root, '.agents'));
  await assert.rejects(AgentLibrary.saveWorkspaceSkill(root, {
    id: 'escape', description: 'No escape', body: 'Must not write outside.',
  }), /symlink/);
  assert.deepEqual(await fs.readdir(outside), []);
});

test('workspace skill deletion requires the current file hash', async (t) => {
  const root = await workspace(t);
  await AgentLibrary.saveWorkspaceSkill(root, { id: 'cleanup', description: 'Cleanup', body: 'Review before deleting.' });
  const [skill] = await AgentLibrary.discoverSkills(root);
  await assert.rejects(AgentLibrary.deleteWorkspaceSkill(root, skill.path, 'stale'), /changed on disk/);
  assert.equal(await AgentLibrary.deleteWorkspaceSkill(root, skill.path, skill.sha256), skill.name);
  assert.deepEqual(await AgentLibrary.discoverSkills(root), []);
});

test('project workflows load, update and delete by selected path with revision checks', async (t) => {
  const root = await workspace(t);
  const workflow = { format: 'suite-tool-workflow/v2', id: 'verify-review', name: 'Verify and Review', description: 'Run checks then review', inputs: { paths: [] }, steps: [{ id: 'check', kind: 'tool', tool: 'run_command', ref: 'run_command', label: 'Run checks', args: { command: 'node', args: ['--test'] }, dependsOn: [] }] };
  const saved = await AgentLibrary.saveProjectWorkflow(root, workflow);
  assert.equal(saved.path, '.agents/workflows/verify-review.json');
  const [found] = await AgentLibrary.discoverProjectWorkflows(root);
  assert.equal(found.sha256, saved.sha256);
  assert.deepEqual(await AgentLibrary.readProjectWorkflow(root, found.path, found.sha256), workflow);
  const updated = { ...workflow, description: 'Run focused checks, then peer review' };
  const next = await AgentLibrary.saveProjectWorkflow(root, updated, { sourcePath: found.path, expectedHash: found.sha256 });
  assert.notEqual(next.sha256, found.sha256);
  await assert.rejects(AgentLibrary.saveProjectWorkflow(root, workflow, { sourcePath: found.path, expectedHash: found.sha256 }), /changed on disk/);
  await assert.rejects(AgentLibrary.deleteProjectWorkflow(root, found.path, found.sha256), /changed on disk/);
  assert.equal(await AgentLibrary.deleteProjectWorkflow(root, found.path, next.sha256), 'verify-review');
  assert.deepEqual(await AgentLibrary.discoverProjectWorkflows(root), []);
});
