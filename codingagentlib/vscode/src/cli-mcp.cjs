'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { WorkflowMcpConnections } = require('./workflow-mcp.cjs');

const STATE_KEY = 'codingagent.mcpConnections.v1';
const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function storageRoot(values = {}) {
  const defaultConfig = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.resolve(values.mcpStorage || process.env.RABBITHOLE_MCP_STORAGE || path.join(defaultConfig, 'rabbithole', 'mcp'));
}

async function ensurePrivateDirectory(directory) {
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('MCP storage must be a regular directory, not a symlink.');
  if (process.platform !== 'win32') await fs.chmod(directory, 0o700);
}

async function atomicWrite(file, content, mode = 0o600) {
  const temporary = file + '.tmp-' + crypto.randomUUID();
  try {
    const handle = await fs.open(temporary, 'wx', mode);
    try {
      await handle.writeFile(content, 'utf8');
      await handle.sync();
    } finally { await handle.close(); }
    await fs.rename(temporary, file);
    if (process.platform !== 'win32') await fs.chmod(file, mode);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

class FileGlobalState {
  constructor(root) { this.root = root; this.file = path.join(root, 'connections.json'); this.values = new Map(); }
  async load() {
    try {
      const stat = await fs.lstat(this.file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 256 * 1024) throw Error('MCP connection metadata must be a bounded regular file.');
      if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) throw Error('MCP connection metadata permissions must be private.');
      const value = JSON.parse(await fs.readFile(this.file, 'utf8'));
      if (!Array.isArray(value)) throw Error('MCP connection metadata must contain a JSON array.');
      this.values.set(STATE_KEY, value);
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
    }
    return this;
  }
  get(key, fallback) { return this.values.has(key) ? this.values.get(key) : fallback; }
  async update(key, value) {
    if (key !== STATE_KEY || !Array.isArray(value)) throw Error('Unsupported CLI MCP state update.');
    await atomicWrite(this.file, JSON.stringify(value, null, 2) + '\n');
    this.values.set(key, value);
  }
}

class FileSecrets {
  constructor(root) { this.root = path.join(root, 'secrets'); }
  file(key) {
    const id = String(key).replace(/^rabbithole\.mcp\./, '');
    if (!UUID.test(id)) throw Error('Invalid MCP secret key.');
    return path.join(this.root, id + '.json');
  }
  async get(key) {
    const file = this.file(key);
    try {
      const stat = await fs.lstat(file);
      if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) throw Error('Stored MCP configuration is not a bounded regular file.');
      if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) throw Error('Stored MCP configuration permissions must be private.');
      return await fs.readFile(file, 'utf8');
    } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  }
  async store(key, value) {
    await ensurePrivateDirectory(this.root);
    const file = this.file(key);
    await atomicWrite(file, String(value), 0o600);
  }
  async delete(key) { await fs.rm(this.file(key), { force: true }); }
}

async function manager(values = {}) {
  const root = storageRoot(values);
  await ensurePrivateDirectory(root);
  await ensurePrivateDirectory(path.join(root, 'secrets'));
  const globalState = await new FileGlobalState(root).load();
  const secrets = new FileSecrets(root);
  const connections = new WorkflowMcpConnections({ globalState, secrets });
  return { root, connections, describe: async id => configSummary(await connections._config(id)) };
}

async function readConfig(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 128 * 1024) throw Error('MCP config must be a regular file no larger than 128 KiB.');
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) throw Error('MCP config file must be private (chmod 600).');
  const value = JSON.parse(await fs.readFile(file, 'utf8'));
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('MCP config must contain a JSON object.');
  return value;
}

function configSummary(config) {
  if (config.transport === 'stdio') return {
    name: config.name, engine: config.engine || '', transport: config.transport,
    command: require('./agent-library.cjs').redactSecrets(config.command),
    args: (config.args || []).map(value => require('./agent-library.cjs').redactSecrets(value)), cwd: config.cwd || null,
    environmentNames: Object.keys(config.env || {}),
  };
  return {
    name: config.name, engine: config.engine || '', transport: config.transport,
    endpoint: config.endpoint, headerNames: Object.keys(config.headers || {}),
  };
}

function sameNames(left, right) {
  return JSON.stringify([...left].sort()) === JSON.stringify([...right].sort());
}

async function prepare(args, values = {}) {
  const [action, ...rest] = args;
  if (action === 'presets') {
    if (rest.length) throw Error('Usage: mcp presets.');
    const presets = require('./workflow-mcp.cjs').WORKFLOW_MCP_ENGINES;
    return { confirmation: null, execute: async () => ({ presets }) };
  }
  if (action === 'connect-preset') {
    if (rest.length !== 1) throw Error('Usage: mcp connect-preset PRESET_ID.');
    const preset = require('./workflow-mcp.cjs').WORKFLOW_MCP_ENGINES.find(item => item.id === rest[0]);
    if (!preset || preset.transport !== 'stdio' || !preset.command || !Array.isArray(preset.args)) throw Error('This preset has no supported local command configuration. Use `mcp connect CONFIG.json`.');
    const env = {};
    for (const key of preset.requiredEnv || []) {
      if (typeof process.env[key] !== 'string' || !process.env[key]) throw Error(`Set ${key} in the environment before connecting this preset.`);
      env[key] = process.env[key];
    }
    const config = { name: preset.title, engine: preset.id, transport: 'stdio', command: preset.command, args: preset.args, env };
    const store = await manager(values);
    return {
      confirmation: { title: 'RabbitHole MCP preset connection', detail: JSON.stringify({ ...configSummary(config), documentation: preset.url, note: preset.note }, null, 2), prompt: 'Launch this local MCP server and discover its tools?' },
      execute: async () => store.connections.connect(config),
    };
  }
  const store = await manager(values);
  const connections = store.connections;
  if (action === 'list') {
    return { confirmation: null, execute: async () => ({
      storage: store.root,
      connections: await Promise.all((await connections.list()).map(async item => ({ ...item, target: await store.describe(item.id) }))),
    }) };
  }
  if (action === 'connect') {
    if (!rest[0]) throw Error('Usage: mcp connect CONFIG.json. Store headers and environment values in a private chmod 600 file.');
    const config = await readConfig(rest[0]);
    return {
      confirmation: { title: 'RabbitHole MCP connection', detail: JSON.stringify(configSummary(config), null, 2), prompt: 'Connect and discover this MCP server?' },
      execute: async () => connections.connect(config),
    };
  }
  if (action === 'enable' || action === 'remove' || action === 'refresh' || action === 'tools' || action === 'call') {
    const id = rest[0];
    if (!id) throw Error('mcp ' + action + ' requires a connection ID.');
    const listed = (await connections.list()).find(item => item.id === id);
    if (!listed) throw Error('MCP connection not found: ' + id);
    if (action === 'enable') {
      const enabled = rest[1];
      if (!['on', 'off'].includes(enabled)) throw Error('Usage: mcp enable CONNECTION_ID on|off.');
      return {
        confirmation: { title: 'RabbitHole MCP connection update', detail: JSON.stringify({ server: listed.name, target: await store.describe(id), enabled: enabled === 'on' }, null, 2), prompt: 'Update this local MCP setting?' },
        execute: async () => connections.setEnabled(id, enabled === 'on'),
      };
    }
    if (action === 'remove') return {
      confirmation: { title: 'RabbitHole MCP connection removal', detail: JSON.stringify({ server: listed.name, target: await store.describe(id), credentials: 'Stored private MCP configuration will be deleted.' }, null, 2), prompt: 'Remove this MCP connection and its local credentials?' },
      execute: async () => ({ removed: await connections.remove(id) }),
    };
    if (action === 'refresh' || action === 'tools') return {
      confirmation: { title: 'RabbitHole MCP discovery', detail: JSON.stringify({ server: listed.name, target: await store.describe(id), knownTools: listed.toolNames }, null, 2), prompt: 'Connect to this server and refresh its tool list?' },
      execute: async () => connections.refresh(id),
    };
    if (rest.length < 2) throw Error('Usage: mcp call CONNECTION_ID TOOL_NAME [JSON_ARGUMENTS].');
    if (rest.length > 3) throw Error('Pass MCP tool arguments as one JSON object.');
    const toolName = rest[1];
    let toolArgs = {};
    if (rest[2]) {
      try { toolArgs = JSON.parse(rest[2]); } catch { throw Error('MCP arguments must be valid JSON.'); }
    }
    if (!toolArgs || typeof toolArgs !== 'object' || Array.isArray(toolArgs) || Buffer.byteLength(JSON.stringify(toolArgs), 'utf8') > 256 * 1024) throw Error('MCP tool arguments must be a JSON object no larger than 256 KiB.');
    return {
      confirmation: { title: 'RabbitHole MCP tool call', detail: JSON.stringify({ server: listed.name, target: await store.describe(id), tool: toolName, args: require('./guardrails.cjs').redactValue(toolArgs) }, null, 2), prompt: 'Connect to the server and call this MCP tool?' },
      execute: async () => {
        const refreshed = await connections.refresh(id);
        const selected = refreshed.tools.find(item => item.name === toolName);
        if (!selected) throw Error('MCP tool not found after schema refresh: ' + toolName);
        return { server: refreshed.server, tool: selected.name, result: await connections.call(selected.alias, toolArgs) };
      },
    };
  }
  throw Error('Use mcp presets|connect-preset|list|connect|refresh|tools|enable|remove|call.');
}

async function prepareRun(values = {}, ids = []) {
  const store = await manager(values);
  const available = await store.connections.list();
  const selected = await Promise.all([...new Set(ids)].map(async id => {
    const item = available.find(connection => connection.id === id);
    if (!item) throw Error('MCP connection not found: ' + id);
    if (!item.enabled) throw Error('MCP connection is disabled: ' + item.name);
    return { ...item, target: await store.describe(id) };
  }));
  return {
    ...store,
    selected,
    async refresh() {
      for (const prior of selected) {
        const current = await store.connections.refresh(prior.id);
        const names = current.tools.map(item => item.name);
        if (prior.toolNames.length && !sameNames(prior.toolNames, names)) {
          throw Error('MCP tool list changed for ' + prior.name + '. Review it with `mcp tools ' + prior.id + '` before starting the run.');
        }
      }
      const result = await store.connections.toolDefinitions();
      const allowed = new Set(selected.map(item => item.id));
      const definitions = result.definitions.filter(item => allowed.has(store.connections.toolDetails(item.name)?.serverId));
      return { connections: selected, definitions };
    },
  };
}

module.exports = { prepare, prepareRun, storageRoot };
