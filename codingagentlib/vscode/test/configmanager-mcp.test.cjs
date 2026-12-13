'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Mcp = require('../src/configmanager-mcp.cjs');

async function fixture(t, serverIds, { built = true } = {}) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'configmanager-mcp-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  for (const id of serverIds) {
    const server = Mcp.SERVERS[id];
    const manifest = path.join(root, server.manifest);
    const binary = path.join(root, server.binary + (process.platform === 'win32' ? '.exe' : ''));
    await fs.mkdir(path.dirname(manifest), { recursive: true });
    await fs.writeFile(manifest, `[package]\nname = "${server.packageName}"\n`);

    if (built) {
      await fs.mkdir(path.dirname(binary), { recursive: true });
      await fs.writeFile(binary, 'fixture binary');
      if (process.platform !== 'win32') await fs.chmod(binary, 0o755);
    }
  }

  return root;
}

function connectionFixture() {
  const state = new Map();
  const secrets = new Map();
  const items = [];
  const calls = [];
  const context = {
    globalState: {
      get: (key, fallback) => state.get(key) ?? fallback,
      update: async (key, value) => state.set(key, value),
    },
    secrets: { get: async key => secrets.get(key) },
  };
  const connections = {
    list: async () => items.map(item => ({ ...item.server })),
    connect: async config => {
      calls.push(config);
      const server = {
        id: `00000000-0000-4000-8000-${String(items.length + 1).padStart(12, '0')}`,
        name: config.name,
        engine: config.engine,
        transport: config.transport,
      };
      items.push({ server, config });
      secrets.set(`rabbithole.mcp.${server.id}`, JSON.stringify({
        transport: config.transport,
        command: config.command,
        args: config.args,
        env: config.env,
        cwd: config.cwd,
      }));
      return { server, tools: [{ name: 'read' }, { name: 'list' }] };
    },
    refresh: async id => ({
      server: items.find(item => item.server.id === id).server,
      tools: [{ name: 'read' }],
    }),
    remove: async id => {
      const index = items.findIndex(item => item.server.id === id);
      if (index >= 0) items.splice(index, 1);
      secrets.delete(`rabbithole.mcp.${id}`);
    },
  };
  const vscode = {
    workspace: { isTrusted: true },
    window: { showWarningMessage: async () => 'Start servers' },
  };

  return { context, connections, vscode, state, secrets, items, calls };
}

test('recipe MCP IDs resolve only to built first-party binaries and connect idempotently', async t => {
  const serverIds = ['suite-code-hosting', 'suite-task-trackers'];
  const projectRoot = await fixture(t, serverIds);
  const fixtureState = connectionFixture();

  const first = await Mcp.startRecipeMcpServers({ ...fixtureState, serverIds, projectRoot });
  assert.equal(first.status, 'ready');
  assert.equal(first.servers.length, 2);
  assert.equal(fixtureState.calls.length, 2);
  assert.ok(fixtureState.calls.every(call =>
    call.transport === 'stdio' && call.args.length === 0 && Object.keys(call.env).length === 0));

  const mapping = fixtureState.state.get(Mcp.STATE_KEY);
  assert.deepEqual(Object.keys(mapping).sort(), serverIds.slice().sort());

  const second = await Mcp.startRecipeMcpServers({ ...fixtureState, serverIds, projectRoot });
  assert.equal(second.status, 'ready');
  assert.equal(fixtureState.calls.length, 2);
});

test('recipe MCP startup returns build instructions before launching any server', async t => {
  const serverIds = ['suite-code-hosting'];
  const projectRoot = await fixture(t, serverIds, { built: false });
  const fixtureState = connectionFixture();

  const result = await Mcp.startRecipeMcpServers({ ...fixtureState, serverIds, projectRoot });
  assert.equal(result.status, 'build-required');
  assert.deepEqual(result.missing.map(item => item.id), serverIds);
  assert.equal(fixtureState.calls.length, 0);
});

test('recipe MCP startup rejects arbitrary IDs and untrusted workspaces', async t => {
  await assert.rejects(
    Mcp.startRecipeMcpServers({ serverIds: ['arbitrary-command'], projectRoot: '/tmp' }),
    /host-defined/,
  );

  const projectRoot = await fixture(t, ['suite-code-hosting']);
  const fixtureState = connectionFixture();
  fixtureState.vscode.workspace.isTrusted = false;
  await assert.rejects(
    Mcp.startRecipeMcpServers({ ...fixtureState, serverIds: ['suite-code-hosting'], projectRoot }),
    /Trust the VS Code workspace/,
  );
  assert.equal(fixtureState.calls.length, 0);
});

test('recipe MCP paths reject symlinked binary directories', async t => {
  if (process.platform === 'win32') return t.skip('Symlink fixture requires POSIX privileges.');

  const projectRoot = await fixture(t, ['suite-code-hosting'], { built: false });
  const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'configmanager-mcp-outside-'));
  t.after(() => fs.rm(outside, { recursive: true, force: true }));

  const server = Mcp.SERVERS['suite-code-hosting'];
  await fs.mkdir(path.join(outside, 'release'), { recursive: true });
  await fs.writeFile(path.join(outside, 'release', 'service-mcp-server'), 'fixture');
  await fs.chmod(path.join(outside, 'release', 'service-mcp-server'), 0o755);
  await fs.mkdir(path.join(projectRoot, 'mcp-server', 'target'), { recursive: true });
  await fs.symlink(outside, path.join(projectRoot, 'mcp-server', 'target', 'release'));

  await assert.rejects(
    Mcp.inspectBinaries(projectRoot, ['suite-code-hosting']),
    /regular directories and files/,
  );
});
