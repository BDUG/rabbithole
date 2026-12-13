'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Fleet = require('../../javascript/agent-fleet.js');
const Store = require('../src/agent-fleet-store.cjs');
const Cli = require('../src/cli.cjs');
const HostFleet = require('../src/agent-fleet.cjs');
const HostTrails = require('../src/agent-trails.cjs');

function manifest() {
  return {
    format: Fleet.FLEET_DEFINITION_FORMAT, id: 'release-review', name: 'Release Review', maxConcurrency: 2,
    pods: [{ id: 'review', title: 'Review', agents: [
      { id: 'security', title: 'Security', instructions: 'Inspect risks.', allowEdits: false, allowCommands: false },
      { id: 'implementation', title: 'Implementation', enabled: false, allowEdits: true, allowCommands: true },
    ] }],
  };
}
async function runCli(args) {
  const stdoutWrite = process.stdout.write, stderrWrite = process.stderr.write;
  process.stdout.write = process.stderr.write = () => true;
  try { return await Cli.main(args); }
  finally { process.stdout.write = stdoutWrite; process.stderr.write = stderrWrite; }
}

test('portable fleet definitions round-trip through host role settings', async () => {
  const definition = Fleet.normalizeFleetDefinition(manifest());
  const config = Fleet.fleetDefinitionToConfig(definition);
  assert.equal(config.enabled, true);
  assert.equal(config.roles[0].podId, 'review');
  assert.equal(config.roles[0].allowCommands, false);
  assert.deepEqual(Fleet.fleetDefinitionFromConfig(config, { id: definition.id, name: definition.name }), definition);
  const callbackFleet = Fleet.instantiateFleetDefinition(definition, { security: ({ agentId }) => agentId });
  assert.equal((await Fleet.runFleet(callbackFleet)).results[0].value, 'security');
  assert.throws(() => Fleet.instantiateFleetDefinition(definition, {}), /No host callback/);
  assert.throws(() => Fleet.normalizeFleetDefinition({ ...manifest(), pods: Array.from({ length: 9 }, (_, i) => ({ id: 'p' + i, agents: [{ id: 'a' + i }] })) }), /1\.\.8 pods/);
});

test('fleet store persists validated definitions and protects replacement', async t => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-fleets-'));
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const definition = await Store.save(workspace, manifest());
  assert.equal((await Store.get(workspace, definition.id)).name, 'Release Review');
  assert.equal((await Store.list(workspace)).length, 1);
  await assert.rejects(Store.save(workspace, manifest()), /already exists/);
  await Store.save(workspace, { ...manifest(), name: 'Updated Review' }, { replace: true });
  assert.equal((await Store.get(workspace, definition.id)).name, 'Updated Review');
  assert.equal(await Store.remove(workspace, definition.id), true);
  assert.equal(await Store.get(workspace, definition.id), null);
});

test('global fleet store is shared across workspaces and isolated from workspace fleets', async t => {
  const globalStorage = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-global-fleets-'));
  const workspaceA = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-fleet-project-a-'));
  const workspaceB = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-fleet-project-b-'));
  t.after(async () => Promise.all([
    fs.rm(globalStorage, { recursive: true, force: true }),
    fs.rm(workspaceA, { recursive: true, force: true }),
    fs.rm(workspaceB, { recursive: true, force: true }),
  ]));
  await Store.save(globalStorage, manifest(), { scope: 'global' });
  await Store.save(workspaceA, { ...manifest(), id: 'project-only', name: 'Project Only' });
  assert.equal((await Store.list(workspaceB)).length, 0);
  assert.equal((await Store.list(globalStorage, { scope: 'global' }))[0].id, 'release-review');
  assert.equal((await Store.get(globalStorage, 'release-review', { scope: 'global' })).name, 'Release Review');
  assert.equal(await Store.get(globalStorage, 'release-review'), null);
});

test('CLI imports, lists and exports a saved fleet definition', async t => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-fleet-cli-'));
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  const source = path.join(workspace, 'portable.json');
  await fs.writeFile(source, JSON.stringify(manifest()));
  assert.equal(await runCli(['--workspace', workspace, 'fleet', 'import', 'portable.json']), 0);
  const saved = (await Store.list(workspace))[0];
  assert.equal(saved.id, 'release-review');
  assert.equal(Fleet.fleetDefinitionToConfig(saved).roles[0].podId, 'review');
  const output = path.join(workspace, 'exported.json');
  assert.equal(await runCli(['--workspace', workspace, 'fleet', 'export', 'release-review', '--output', output]), 0);
  assert.equal(JSON.parse(await fs.readFile(output, 'utf8')).format, Fleet.FLEET_DEFINITION_FORMAT);
  await assert.rejects(runCli(['--workspace', workspace, '--fleet', 'release-review', 'fleet', 'list']), /accepts only/);
});

test('CLI resolves --fleet into host roles for a new run', async t => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-fleet-run-'));
  t.after(() => fs.rm(workspace, { recursive: true, force: true }));
  await Store.save(workspace, manifest());
  const hostPath = require.resolve('../src/headless-host.cjs');
  const priorHost = require.cache[hostPath];
  const priorConvert = HostFleet.fleetDefinitionToConfig;
  const conversions = [];
  let runOptions = null;
  class HostStub {
    async open() {}
    async close() {}
    async prepareContext() { return { selectedAgent: { name: 'default' }, selectedSkills: [], disabledTools: [] }; }
    async run(options) { runOptions = options; return { status: 'complete', sessionId: 'fixture-session' }; }
  }
  require.cache[hostPath] = { id: hostPath, filename: hostPath, loaded: true, exports: { HeadlessHost: HostStub } };
  HostFleet.fleetDefinitionToConfig = definition => { const config = priorConvert(definition); conversions.push(config); return config; };
  try {
    assert.equal(await runCli([
      '--workspace', workspace, '--fleet', 'release-review', '--transport', 'openai',
      '--endpoint', 'http://127.0.0.1:8000/v1/chat/completions', '--model', 'test',
      'run', '--goal', 'review this change', '--yes',
    ]), 0);
  } finally {
    HostFleet.fleetDefinitionToConfig = priorConvert;
    if (priorHost) require.cache[hostPath] = priorHost;
    else delete require.cache[hostPath];
  }
  assert.equal(conversions.length, 1);
  assert.equal(conversions[0].enabled, true);
  assert.equal(conversions[0].roles[0].podId, 'review');
  assert.equal(runOptions.multiAgent, true);
  assert.equal(runOptions.multiAgentConfig.roles[0].id, 'security');
  assert.equal(runOptions.multiAgentConfig.maxConcurrency, 2);
});

test('CLI resolves a global fleet across workspace roots', async t => {
  const workspace = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-global-fleet-run-'));
  const globalStorage = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-global-fleet-catalog-'));
  t.after(async () => Promise.all([
    fs.rm(workspace, { recursive: true, force: true }),
    fs.rm(globalStorage, { recursive: true, force: true }),
  ]));
  await Store.save(globalStorage, manifest(), { scope: 'global' });
  const hostPath = require.resolve('../src/headless-host.cjs');
  const priorHost = require.cache[hostPath];
  let runOptions = null;
  class HostStub {
    async open() {}
    async close() {}
    async prepareContext() { return { selectedAgent: { name: 'default' }, selectedSkills: [], disabledTools: [] }; }
    async run(options) { runOptions = options; return { status: 'complete', sessionId: 'global-fixture-session' }; }
  }
  require.cache[hostPath] = { id: hostPath, filename: hostPath, loaded: true, exports: { HeadlessHost: HostStub } };
  try {
    assert.equal(await runCli([
      '--workspace', workspace, '--global-storage', globalStorage, '--fleet', 'release-review', '--fleet-scope', 'global',
      '--transport', 'openai', '--endpoint', 'http://127.0.0.1:8000/v1/chat/completions', '--model', 'test',
      'run', '--goal', 'review this change', '--yes',
    ]), 0);
  } finally {
    if (priorHost) require.cache[hostPath] = priorHost;
    else delete require.cache[hostPath];
  }
  assert.equal(runOptions.multiAgent, true);
  assert.equal(runOptions.multiAgentConfig.roles[0].id, 'security');
  assert.equal(runOptions.multiAgentConfig.roles[0].podId, 'review');
});

test('fleet trail verifies lifecycle events and detects event tampering', async () => {
  const fixture = JSON.parse(await fs.readFile(path.resolve(__dirname, '../../testdata/agent-trail-v1.json'), 'utf8'));
  assert.equal(Fleet.verifyAgentTrail(fixture), true);
  const result = await Fleet.runFleet({ id: 'smoke', pods: [{ id: 'pod-a', agents: [{ id: 'agent-a', run: () => 'ok' }] }] });
  assert.equal(result.status, 'completed');
  assert.equal(Fleet.verifyAgentTrail(result.trail), true);
  result.trail.events[0].data.agents = 9;
  assert.equal(Fleet.verifyAgentTrail(result.trail), false);
});

test('native session exports produce portable metadata-only Agent Trails', async () => {
  const expected = JSON.parse(await fs.readFile(path.resolve(__dirname, '../../testdata/agent-trail-session-export-v1.json'), 'utf8'));
  const actual = HostTrails.fromSession({ id: 'host-session', events: [
    { kind: 'modelAttempt', timestamp: '2026-01-02T03:04:05.000Z', value: { step: 2, attempt: 1.5, role: 'reviewer' }, prompt: 'must not be copied' },
    { kind: 'tool.completed', value: { tool: 'read_file', status: 'ok', output: 'must not be copied' } },
  ] }, { clock: () => '2026-01-02T03:04:06.000Z' });
  assert.deepEqual(actual, expected);
  assert.equal(HostTrails.verify(actual), true);
  assert.equal(Fleet.verifyAgentTrail(actual), true);
});

test('Docker adapter rejects floating images and network access before launch', async () => {
  await assert.rejects(Fleet.dockerCommand({ workspace: process.cwd(), image: 'agent:latest', command: '/agent' }), /digest-pinned/);
  await assert.rejects(Fleet.dockerCommand({ workspace: process.cwd(), image: 'agent@sha256:' + 'a'.repeat(64), command: '/agent', network: 'bridge' }), /network=none/);
  await assert.rejects(Fleet.dockerCommand({ workspace: process.cwd(), image: 'agent@sha256:' + 'a'.repeat(64), command: '/agent\0bad' }), /Invalid container command/);
});

test('Docker adapter bounds output and explicitly removes a timed out named container', async t => {
  if (process.platform === 'win32') return t.skip('Uses a POSIX fake Docker executable.');
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-fake-docker-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const executable = path.join(root, 'docker');
  const log = path.join(root, 'docker.log');
  await fs.writeFile(executable, '#!/bin/sh\nprintf "%s\\n" "$*" >> "$FAKE_DOCKER_LOG"\nif [ "$1" = run ]; then i=0; while [ "$i" -lt 6000 ]; do printf x; i=$((i+1)); done; exec sleep 10; fi\n', { mode: 0o700 });
  const oldPath = process.env.PATH, oldLog = process.env.FAKE_DOCKER_LOG;
  process.env.PATH = root + path.delimiter + (oldPath || '');
  process.env.FAKE_DOCKER_LOG = log;
  try {
    const result = await Fleet.dockerCommand({ workspace: process.cwd(), image: 'agent@sha256:' + 'a'.repeat(64), command: '/agent', timeoutMs: 1000, maxOutputBytes: 1024 });
    assert.equal(result.timedOut, true);
    assert.ok(Buffer.byteLength(result.stdout) <= 1024);
    const calls = await fs.readFile(log, 'utf8');
    const name = calls.match(/--name (rabbithole-agent-[A-Za-z0-9-]+)/)?.[1];
    assert.ok(name, 'run used an explicit container name');
    assert.match(calls, new RegExp(`stop --time 2 ${name}`));
    assert.match(calls, new RegExp(`rm --force ${name}`));
  } finally {
    if (oldPath === undefined) delete process.env.PATH; else process.env.PATH = oldPath;
    if (oldLog === undefined) delete process.env.FAKE_DOCKER_LOG; else process.env.FAKE_DOCKER_LOG = oldLog;
  }
});
