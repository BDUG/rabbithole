'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');

const STATE_KEY = 'codingagent.configmanagerMcpServers.v1';
const ID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const SERVERS = Object.freeze({
  'suite-code-hosting': Object.freeze({
    name: 'Suite Code Hosting (read-only)',
    engine: 'suite-code-hosting',
    manifest: 'mcp-server/code-hosting/Cargo.toml',
    packageName: 'service-mcp-server',
    binary: 'mcp-server/target/release/service-mcp-server',
  }),
  'suite-task-trackers': Object.freeze({
    name: 'Suite Task Trackers',
    engine: 'suite-task-trackers',
    manifest: 'mcp-server/tracker/Cargo.toml',
    packageName: 'tracker-mcp-server',
    binary: 'mcp-server/target/release/tracker-mcp-server',
  }),
});

function parseServerIds(value) {
  if (!Array.isArray(value) || !value.length || value.length > Object.keys(SERVERS).length || value.some(id => typeof id !== 'string' || !Object.hasOwn(SERVERS, id)) || new Set(value).size !== value.length) {
    throw Error('Recipe MCP servers must be unique host-defined server IDs.');
  }
  return value;
}

async function regularFile(root, relative) {
  const filename = path.resolve(root, relative);
  if (!filename.startsWith(root + path.sep)) throw Error('Recipe MCP server path escaped its repository.');
  const parts = path.relative(root, filename).split(path.sep);
  let current = root;
  for (let index = 0; index < parts.length; index++) {
    current = path.join(current, parts[index]);
    let stat;
    try { stat = await fs.lstat(current); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    const last = index === parts.length - 1;
    if (stat.isSymbolicLink() || last && !stat.isFile() || !last && !stat.isDirectory()) throw Error('Recipe MCP server paths must contain only regular directories and files.');
  }
  return filename;
}

async function inspectBinaries(projectRoot, serverIds) {
  if (typeof projectRoot !== 'string' || !path.isAbsolute(projectRoot)) throw Error('The Configurator repository path is unavailable.');
  const root = path.resolve(projectRoot);
  const rootStat = await fs.lstat(root);
  if (rootStat.isSymbolicLink() || !rootStat.isDirectory() || await fs.realpath(root) !== root) throw Error('The Configurator repository must be a regular directory.');
  const missing = [];
  const found = {};
  for (const id of serverIds) {
    const definition = SERVERS[id];
    const manifest = await regularFile(root, definition.manifest);
    if (!manifest || !new RegExp(`^name\\s*=\\s*["']${definition.packageName}["']\\s*$`, 'm').test(await fs.readFile(manifest, 'utf8'))) {
      throw Error('A recipe MCP server does not match its host-defined package.');
    }
    const binaryName = process.platform === 'win32' ? definition.binary + '.exe' : definition.binary;
    const binary = await regularFile(root, binaryName);
    if (!binary) { missing.push({ id, manifest: definition.manifest }); continue; }
    if (process.platform !== 'win32' && ((await fs.stat(binary)).mode & 0o111) === 0) throw Error('A built MCP server is not executable.');
    found[id] = binary;
  }
  return { root, binaries: found, missing };
}

function expectedConfig(binary, root) {
  return { transport: 'stdio', command: binary, args: [], env: {}, cwd: root };
}

function sameConfig(actual, expected) {
  return JSON.stringify(actual) === JSON.stringify(expected);
}

async function startRecipeMcpServers({ vscode, context, connections, serverIds, projectRoot } = {}) {
  serverIds = parseServerIds(serverIds);
  if (!vscode || !context?.globalState || !context?.secrets || !connections) throw Error('The RabbitHole MCP connection store is unavailable.');
  if (!vscode.workspace.isTrusted) throw Error('Trust the VS Code workspace before starting local recipe MCP servers.');
  const inspected = await inspectBinaries(projectRoot, serverIds);
  if (inspected.missing.length) return { status: 'build-required', missing: inspected.missing };

  const names = serverIds.map(id => SERVERS[id].name);
  const choice = await vscode.window.showWarningMessage(
    'Start recipe MCP servers?',
    { modal: true, detail: names.join('\n') + '\n\nLocal stdio programs run as your operating-system user with normal file and network access. The recipes contain only fixed server IDs. Credentials for these servers are entered per tool call and are not saved.' },
    'Start servers',
  );
  if (choice !== 'Start servers') return { status: 'cancelled' };

  const stored = context.globalState.get(STATE_KEY, {});
  if (!stored || typeof stored !== 'object' || Array.isArray(stored) || Object.entries(stored).some(([key, id]) => !Object.hasOwn(SERVERS, key) || typeof id !== 'string' || !ID.test(id))) {
    throw Error('Saved Configurator MCP connection references are invalid.');
  }
  const next = { ...stored }, created = [], ready = [];
  try {
    for (const id of serverIds) {
      const definition = SERVERS[id], binary = inspected.binaries[id], expected = expectedConfig(binary, inspected.root);
      const connectionId = next[id];
      const server = connectionId ? (await connections.list()).find(item => item.id === connectionId) : null;
      if (server) {
        if (server.engine !== definition.engine || server.name !== definition.name || server.transport !== 'stdio') throw Error('A saved recipe MCP reference points to a different connection. Remove it in Agent Resources and retry.');
        let config;
        try { config = JSON.parse(await context.secrets.get(`rabbithole.mcp.${connectionId}`)); } catch { throw Error('A saved recipe MCP server configuration is unavailable.'); }
        if (!sameConfig(config, expected)) throw Error('A saved recipe MCP connection points to a different local server. Remove it in Agent Resources and retry.');
        const result = await connections.refresh(connectionId);
        ready.push({ id, name: definition.name, connectionId, toolCount: result.tools.length });
        continue;
      }
      delete next[id];
      const result = await connections.connect({ name: definition.name, engine: definition.engine, ...expected });
      created.push(result.server.id);
      next[id] = result.server.id;
      ready.push({ id, name: definition.name, connectionId: result.server.id, toolCount: result.tools.length });
    }
    await context.globalState.update(STATE_KEY, next);
  } catch (error) {
    for (const connectionId of created.reverse()) await connections.remove(connectionId).catch(() => {});
    throw error;
  }
  return { status: 'ready', servers: ready, message: 'Recipe MCP servers connected and their tools discovered. Stdio processes are launched by the extension for discovery and tool calls.' };
}

module.exports = { SERVERS, STATE_KEY, inspectBinaries, parseServerIds, startRecipeMcpServers };
