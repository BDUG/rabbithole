'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const net = require('node:net');
const os = require('node:os');
const path = require('node:path');
const BoardTools = require('./multiplexer-board-tools.cjs');

const MAX_FRAME_BYTES = 256 * 1024;
const MAX_JOURNAL_BYTES = 16 * 1024 * 1024;
const MAX_JOURNAL_RECORDS = 8192;
const MAX_BRIDGE_REQUEST_MS = 70_000;
const MAX_STDIO_REQUEST_MS = 60_000;
const PROTOCOL_VERSION = '2025-11-25';
// The stdio adapter keeps handshake-era clients working while also serving the
// stateless request metadata and typed results used by the 2026 protocol.
const MODERN_PROTOCOL_VERSION = '2026-07-28';
const MODERN_PROTOCOL_VERSIONS = Object.freeze([MODERN_PROTOCOL_VERSION]);
const SERVER_INFO_META_KEY = 'io.modelcontextprotocol/serverInfo';
const REQUEST_PROTOCOL_META_KEY = 'io.modelcontextprotocol/protocolVersion';
const CLIENT_CAPABILITIES_META_KEY = 'io.modelcontextprotocol/clientCapabilities';
const LEGACY_PROTOCOLS = new Set(['2024-11-05', '2025-03-26', '2025-06-18', PROTOCOL_VERSION]);

function safeClientRecord(record, socketPath) {
  if (!record || typeof record !== 'object' || !/^[a-f0-9-]{36}$/.test(record.id)
    || !/^[a-f0-9]{64}$/.test(record.token) || !/^external-mcp:[a-f0-9]{24}$/.test(record.actorKey)
    || typeof record.actorName !== 'string' || !record.actorName.trim() || record.actorName.length > 120
    || typeof record.workspaceRoot !== 'string' || !path.isAbsolute(record.workspaceRoot)) throw Error('Invalid RabbitHole MCP client record.');
  return { version: 1, id: record.id, token: record.token, actorKey: record.actorKey, actorName: record.actorName, workspaceRoot: record.workspaceRoot, socketPath };
}

function stableJson(value) {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  if (value && typeof value === 'object') return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${stableJson(value[key])}`).join(',')}}`;
  return JSON.stringify(value);
}

class MultiplexerMcpBridge {
  constructor({ storageRoot, provider }) {
    if (!storageRoot || !path.isAbsolute(storageRoot)) throw Error('Multiplexer MCP needs workspace-scoped extension storage.');
    this.directory = path.join(storageRoot, 'multiplexer-mcp');
    this.clientsDirectory = path.join(this.directory, 'clients');
    this.provider = provider;
    this.clients = new Map();
    this.auditProfiles = new Map();
    this.clientReceipts = new Map();
    this.clientQueues = new Map();
    this.revokingClients = new Set();
    this.server = null;
    this.socketPath = process.platform === 'win32'
      ? `\\\\.\\pipe\\rabbithole-muxboard-${crypto.randomBytes(12).toString('hex')}`
      : path.join(os.tmpdir(), `rhm-${process.pid}-${crypto.randomBytes(8).toString('hex')}.sock`);
    this.closed = false;
  }

  async activate() {
    await this.ensurePrivateStorage();
    const entries = await fs.readdir(this.clientsDirectory, { withFileTypes: true });
    for (const entry of entries) {
      const match = /^([a-f0-9-]{36})\.audit\.json$/.exec(entry.name);
      if (!entry.isFile() || !match) continue;
      const file = path.join(this.clientsDirectory, entry.name), stat = await fs.lstat(file);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 8192
        || (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) continue;
      try {
        const profile = JSON.parse(await fs.readFile(file, 'utf8'));
        if (profile.version !== 1 || profile.id !== match[1] || !/^external-mcp:[a-f0-9]{24}$/.test(profile.actorKey)
          || typeof profile.actorName !== 'string' || !profile.actorName.trim() || profile.actorName.length > 120
          || typeof profile.workspaceRoot !== 'string' || !path.isAbsolute(profile.workspaceRoot)) continue;
        this.auditProfiles.set(profile.id, profile);
        this.clientReceipts.set(profile.id, await this.loadReceipts(profile));
      } catch { /* malformed audit profile stays unavailable */ }
    }
    for (const entry of entries) {
      if (!entry.isFile() || !/^[a-f0-9-]{36}\.json$/.test(entry.name)) continue;
      const file = path.join(this.clientsDirectory, entry.name);
      const stat = await fs.lstat(file);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 8192) continue;
      try {
        const record = safeClientRecord(JSON.parse(await fs.readFile(file, 'utf8')), this.socketPath);
        if (record.id + '.json' !== entry.name) continue;
        const profile = { version: 1, id: record.id, actorKey: record.actorKey, actorName: record.actorName, workspaceRoot: record.workspaceRoot };
        const existingProfile = this.auditProfiles.get(record.id);
        if (existingProfile && (existingProfile.actorKey !== profile.actorKey || existingProfile.actorName !== profile.actorName || existingProfile.workspaceRoot !== profile.workspaceRoot)) throw Error('RabbitHole MCP audit profile does not match the active client identity.');
        if (!existingProfile) { await this.persistAuditProfile(profile); this.auditProfiles.set(record.id, profile); }
        const receipts = this.clientReceipts.get(record.id) || await this.loadReceipts(record);
        this.clients.set(record.id, record);
        this.clientReceipts.set(record.id, receipts);
        await this.persist(record);
      } catch { /* malformed or stale client records remain unavailable */ }
    }
    if (this.clients.size) await this.startServer();
    return this.clients.size;
  }

  async ensurePrivateStorage() {
    await fs.mkdir(this.clientsDirectory, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') {
      const directoryStat = await fs.lstat(this.directory), clientsStat = await fs.lstat(this.clientsDirectory);
      if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory() || clientsStat.isSymbolicLink() || !clientsStat.isDirectory()) throw Error('RabbitHole MCP credentials must be stored in real directories.');
      await fs.chmod(this.directory, 0o700); await fs.chmod(this.clientsDirectory, 0o700);
    }
  }

  async readStoredData() {
    let directoryStat;
    try { directoryStat = await fs.lstat(this.directory); }
    catch (error) { if (error.code === 'ENOENT') return { clients: 0, receiptClients: 0 }; throw error; }
    const privateDirectory = stat => process.platform === 'win32'
      || (stat.uid === process.getuid() && (stat.mode & 0o077) === 0);
    if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory() || !privateDirectory(directoryStat)) throw Error('RabbitHole MCP storage must be a private regular directory.');
    let clientsStat;
    try { clientsStat = await fs.lstat(this.clientsDirectory); }
    catch (error) { if (error.code === 'ENOENT') return { clients: 0, receiptClients: 0 }; throw error; }
    if (clientsStat.isSymbolicLink() || !clientsStat.isDirectory() || !privateDirectory(clientsStat)) throw Error('RabbitHole MCP client storage must be a private regular directory.');
    const entries = await fs.readdir(this.clientsDirectory, { withFileTypes: true });
    for (const entry of entries) {
      const match = /^([a-f0-9-]{36})\.audit\.json$/.exec(entry.name);
      if (!match) continue;
      const file = path.join(this.clientsDirectory, entry.name), stat = await fs.lstat(file);
      if (entry.isSymbolicLink() || !entry.isFile() || stat.isSymbolicLink() || !stat.isFile() || stat.size > 8192 || !privateDirectory(stat)) throw Error('RabbitHole MCP audit profile is not a private bounded regular file.');
      const profile = JSON.parse(await fs.readFile(file, 'utf8'));
      if (profile.version !== 1 || profile.id !== match[1] || !/^external-mcp:[a-f0-9]{24}$/.test(profile.actorKey)
        || typeof profile.actorName !== 'string' || !profile.actorName.trim() || profile.actorName.length > 120
        || typeof profile.workspaceRoot !== 'string' || !path.isAbsolute(profile.workspaceRoot)) throw Error('RabbitHole MCP audit profile is invalid.');
      this.auditProfiles.set(profile.id, profile);
      this.clientReceipts.set(profile.id, await this.loadReceipts(profile));
    }
    for (const entry of entries) {
      const match = /^([a-f0-9-]{36})\.json$/.exec(entry.name);
      if (!match) continue;
      const file = path.join(this.clientsDirectory, entry.name), stat = await fs.lstat(file);
      if (entry.isSymbolicLink() || !entry.isFile() || stat.isSymbolicLink() || !stat.isFile() || stat.size > 8192 || !privateDirectory(stat)) throw Error('RabbitHole MCP client credential is not a private bounded regular file.');
      const record = safeClientRecord(JSON.parse(await fs.readFile(file, 'utf8')), this.socketPath);
      if (record.id !== match[1]) throw Error('RabbitHole MCP client identity does not match its filename.');
      const profile = { version: 1, id: record.id, actorKey: record.actorKey, actorName: record.actorName, workspaceRoot: record.workspaceRoot };
      const existing = this.auditProfiles.get(record.id);
      if (existing && (existing.actorKey !== profile.actorKey || existing.actorName !== profile.actorName || existing.workspaceRoot !== profile.workspaceRoot)) throw Error('RabbitHole MCP audit profile does not match its active client identity.');
      if (!existing) {
        this.auditProfiles.set(record.id, profile);
        this.clientReceipts.set(record.id, await this.loadReceipts(record));
      }
      this.clients.set(record.id, { id: record.id, actorName: record.actorName, workspaceRoot: record.workspaceRoot });
    }
    return { clients: this.clients.size, receiptClients: this.auditProfiles.size };
  }

  clientFile(id) { return path.join(this.clientsDirectory, `${id}.json`); }
  auditProfileFile(id) { return path.join(this.clientsDirectory, `${id}.audit.json`); }
  receiptFile(id) { return path.join(this.clientsDirectory, `${id}.receipts.jsonl`); }

  async readClientRecord(id) {
    let stat;
    try { stat = await fs.lstat(this.clientFile(id)); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 8192
      || (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) throw Error('RabbitHole MCP client credential is not a private bounded regular file.');
    const record = safeClientRecord(JSON.parse(await fs.readFile(this.clientFile(id), 'utf8')), this.socketPath);
    if (record.id !== id) throw Error('RabbitHole MCP client identity does not match its filename.');
    return record;
  }

  async loadReceipts(record) {
    const file = this.receiptFile(record.id);
    let stat;
    try { stat = await fs.lstat(file); } catch (error) { if (error.code === 'ENOENT') return new Map(); throw error; }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_JOURNAL_BYTES
      || (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0))) throw Error('RabbitHole MCP audit journal is not a private regular file.');
    const source = await fs.readFile(file, 'utf8');
    const lines = source.split('\n').filter(Boolean);
    if (lines.length > MAX_JOURNAL_RECORDS) throw Error('RabbitHole MCP audit journal reached its record limit.');
    const latest = new Map();
    for (const line of lines) {
      const event = JSON.parse(line);
      if (!event || event.version !== 1 || event.actorKey !== record.actorKey
        || event.actorName !== record.actorName || !Number.isSafeInteger(event.at) || event.at <= 0
        || typeof event.idempotencyKey !== 'string' || !/^[A-Za-z0-9._:-]{1,120}$/.test(event.idempotencyKey)
        || !['task_board_draft', 'task_board_update', 'task_board_handoff', 'task_board_comment'].includes(event.operation)
        || !['started', 'completed', 'uncertain'].includes(event.status)
        || !/^[a-f0-9]{64}$/.test(event.argumentsHash) || typeof event.receiptId !== 'string'
        || (event.status === 'completed' && (!event.response || typeof event.response !== 'object' || Array.isArray(event.response)))
        || (event.status === 'uncertain' && typeof event.error !== 'string')) throw Error('RabbitHole MCP audit journal contains an invalid entry.');
      const previous = latest.get(event.idempotencyKey);
      if ((!previous && event.status !== 'started') || (previous && (previous.status !== 'started'
        || previous.operation !== event.operation || previous.argumentsHash !== event.argumentsHash || previous.receiptId !== event.receiptId
        || !['completed', 'uncertain'].includes(event.status)))) throw Error('RabbitHole MCP audit journal has an invalid receipt sequence.');
      latest.set(event.idempotencyKey, event);
    }
    return latest;
  }

  async appendReceipt(record, event) {
    const file = this.receiptFile(record.id);
    const line = JSON.stringify({ version: 1, actorKey: record.actorKey, actorName: record.actorName, ...event }) + '\n';
    const bytes = Buffer.byteLength(line, 'utf8');
    const current = this.clientReceipts.get(record.id) || new Map();
    if (current.size >= MAX_JOURNAL_RECORDS / 2 && !current.has(event.idempotencyKey)) throw Error('This MCP identity reached its lifetime write-receipt limit. Create a new client identity before submitting more changes.');
    let stat;
    try { stat = await fs.lstat(file); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    if (stat && (stat.isSymbolicLink() || !stat.isFile() || stat.size + bytes > MAX_JOURNAL_BYTES
      || (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)))) throw Error('RabbitHole MCP audit journal cannot be safely extended.');
    if (!stat && bytes > MAX_JOURNAL_BYTES) throw Error('RabbitHole MCP audit journal entry exceeds its storage limit.');
    const handle = await fs.open(file, 'a', 0o600);
    try { await handle.writeFile(line, 'utf8'); await handle.sync(); }
    finally { await handle.close(); }
    if (process.platform !== 'win32') await fs.chmod(file, 0o600);
    current.set(event.idempotencyKey, event);
    this.clientReceipts.set(record.id, current);
  }

  async withClientQueue(client, operation) {
    const previous = this.clientQueues.get(client.id) || Promise.resolve();
    const pending = previous.catch(() => {}).then(operation);
    this.clientQueues.set(client.id, pending);
    try { return await pending; }
    finally { if (this.clientQueues.get(client.id) === pending) this.clientQueues.delete(client.id); }
  }

  async persist(record) {
    const file = this.clientFile(record.id);
    const temp = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    await fs.writeFile(temp, JSON.stringify(record), { mode: 0o600, flag: 'wx' });
    await fs.rename(temp, file);
    if (process.platform !== 'win32') await fs.chmod(file, 0o600);
  }

  async persistAuditProfile(profile) {
    const file = this.auditProfileFile(profile.id), temp = `${file}.${crypto.randomBytes(6).toString('hex')}.tmp`;
    await fs.writeFile(temp, JSON.stringify(profile), { mode: 0o600, flag: 'wx' });
    await fs.rename(temp, file);
    if (process.platform !== 'win32') await fs.chmod(file, 0o600);
  }

  listClients() {
    return [...this.clients.values()].map(({ id, actorName, workspaceRoot }) => ({ id, actorName, workspaceRoot }));
  }

  listReceiptClients() {
    return [...this.auditProfiles.values()].map((profile) => ({ id: profile.id, actorName: profile.actorName, workspaceRoot: profile.workspaceRoot, revoked: !this.clients.has(profile.id) }));
  }

  listReceipts(id) {
    const profile = this.auditProfiles.get(id);
    if (!profile) return [];
    return [...(this.clientReceipts.get(id)?.values() || [])].sort((a, b) => b.at - a.at).slice(0, 100).map((entry) => ({
      actorName: profile.actorName, workspaceRoot: profile.workspaceRoot, operation: entry.operation,
      status: entry.status, idempotencyKey: entry.idempotencyKey, receiptId: entry.receiptId,
      taskId: entry.response?.id || '', title: entry.response?.title || '',
      boardRevision: entry.response?.boardRevision || '', at: entry.at, error: entry.error || '',
    }));
  }

  async addClient({ workspaceRoot, actorName }) {
    if (this.closed) throw Error('The RabbitHole MCP bridge is shutting down.');
    await this.ensurePrivateStorage();
    if (typeof workspaceRoot !== 'string' || !path.isAbsolute(workspaceRoot)) throw Error('Choose an open filesystem workspace.');
    if (typeof actorName !== 'string' || !actorName.trim() || actorName.trim().length > 120) throw Error('Agent display name must contain 1–120 characters.');
    const record = safeClientRecord({
      id: crypto.randomUUID(), token: crypto.randomBytes(32).toString('hex'),
      actorKey: `external-mcp:${crypto.randomBytes(12).toString('hex')}`,
      actorName: actorName.trim(), workspaceRoot: path.resolve(workspaceRoot),
    }, this.socketPath);
    this.clients.set(record.id, record);
    this.clientReceipts.set(record.id, new Map());
    const profile = { version: 1, id: record.id, actorKey: record.actorKey, actorName: record.actorName, workspaceRoot: record.workspaceRoot };
    try { await this.persist(record); await this.persistAuditProfile(profile); this.auditProfiles.set(record.id, profile); await this.startServer(); }
    catch (error) { this.clients.delete(record.id); this.clientReceipts.delete(record.id); this.auditProfiles.delete(record.id); await fs.unlink(this.clientFile(record.id)).catch(() => {}); await fs.unlink(this.auditProfileFile(record.id)).catch(() => {}); throw error; }
    return { id: record.id, actorName: record.actorName, workspaceRoot: record.workspaceRoot, configPath: this.clientFile(record.id) };
  }

  async revokeClient(id) {
    if (!this.clients.has(id)) return false;
    this.revokingClients.add(id);
    try {
      await this.clientQueues.get(id)?.catch(() => {});
      await fs.unlink(this.clientFile(id)).catch((error) => { if (error.code !== 'ENOENT') throw error; });
      this.clients.delete(id);
    } finally { this.revokingClients.delete(id); }
    if (!this.clients.size) await this.stopServer();
    return true;
  }

  async startServer() {
    if (this.server) return;
    const server = net.createServer((socket) => this.handleSocket(socket));
    this.server = server;
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.socketPath, resolve);
    }).catch((error) => { this.server = null; throw error; });
    if (process.platform !== 'win32') await fs.chmod(this.socketPath, 0o600);
  }

  async stopServer() {
    const server = this.server;
    if (!server) return;
    this.server = null;
    await new Promise((resolve) => server.close(resolve));
    if (process.platform !== 'win32') await fs.unlink(this.socketPath).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  }

  handleSocket(socket) {
    let buffer = '';
    let handled = false;
    const controller = new AbortController();
    const timer = setTimeout(() => { controller.abort(); socket.destroy(); }, MAX_BRIDGE_REQUEST_MS);
    timer.unref?.();
    socket.setEncoding('utf8');
    socket.on('data', (chunk) => {
      if (handled) return;
      buffer += chunk;
      if (Buffer.byteLength(buffer, 'utf8') > MAX_FRAME_BYTES) { socket.destroy(); return; }
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      handled = true;
      const line = buffer.slice(0, newline);
      buffer = '';
      void this.handleBridgeRequest(line, controller.signal).then((result) => {
        clearTimeout(timer);
        if (!socket.destroyed) socket.end(JSON.stringify(result) + '\n');
      }).catch((error) => {
        clearTimeout(timer);
        const safe = require('./agent-library.cjs').redactSecrets(String(error?.message || 'The board operation failed.')).slice(0, 1000);
        if (!socket.destroyed) socket.end(JSON.stringify({ error: safe }) + '\n');
      });
    });
    socket.once('close', () => { clearTimeout(timer); controller.abort(); });
    socket.once('error', () => controller.abort());
  }

  async handleBridgeRequest(line, signal) {
    let request;
    try { request = JSON.parse(line); } catch { throw Error('Invalid bridge request.'); }
    if (!request || typeof request !== 'object' || Array.isArray(request) || typeof request.token !== 'string'
      || typeof request.method !== 'string') throw Error('Invalid bridge request.');
    const token = Buffer.from(request.token, 'utf8');
    const client = [...this.clients.values()].find((item) => {
      const expected = Buffer.from(item.token, 'utf8');
      return token.length === expected.length && crypto.timingSafeEqual(token, expected);
    });
    if (!client) throw Error('Invalid bearer token.');
    const persisted = await this.readClientRecord(client.id);
    if (!persisted || persisted.actorKey !== client.actorKey || persisted.actorName !== client.actorName
      || persisted.workspaceRoot !== client.workspaceRoot || !crypto.timingSafeEqual(Buffer.from(token), Buffer.from(persisted.token))) {
      this.clients.delete(client.id);
      throw Error('Invalid bearer token.');
    }
    if (this.revokingClients.has(client.id)) throw Error('This RabbitHole MCP identity is being revoked.');
    if (request.method === 'tools/list') return { tools: BoardTools.TOOL_DEFINITIONS.map((tool) => {
      const inputSchema = structuredClone(tool.parameters);
      if (['task_board_draft', 'task_board_update', 'task_board_handoff', 'task_board_comment'].includes(tool.name)) {
        inputSchema.properties.idempotencyKey = { type: 'string', minLength: 1, maxLength: 120, pattern: '^[A-Za-z0-9._:-]+$', description: 'Stable unique key for this write. Reuse it only to safely retry the same operation.' };
        inputSchema.required = [...new Set([...(inputSchema.required || []), 'idempotencyKey'])];
      }
      return { name: tool.name, description: tool.description, inputSchema };
    }) };
    if (request.method !== 'tools/call' || !request.params || typeof request.params.name !== 'string') throw Error('Unsupported MCP operation.');
    const name = request.params.name;
    if (!BoardTools.TOOL_NAMES.includes(name)) throw Error('Unsupported board tool.');
    const args = request.params.arguments || {};
    if (!['task_board_draft', 'task_board_update', 'task_board_handoff', 'task_board_comment'].includes(name)) {
      const result = await this.provider.invokeTaskBoardTool('', name, args, signal, {
        key: client.actorKey, name: client.actorName, workspaceRoot: client.workspaceRoot,
      });
      return { result };
    }
    if (!args || typeof args !== 'object' || Array.isArray(args) || typeof args.idempotencyKey !== 'string'
      || !/^[A-Za-z0-9._:-]{1,120}$/.test(args.idempotencyKey)) throw Error('Write operations require a 1–120 character idempotencyKey.');
    const idempotencyKey = args.idempotencyKey;
    const cleanArgs = { ...args }; delete cleanArgs.idempotencyKey;
    const validated = BoardTools.validate(name, cleanArgs);
    const argumentsHash = crypto.createHash('sha256').update(stableJson(validated)).digest('hex');
    const receiptId = crypto.randomUUID();
    const result = await this.withClientQueue(client, async () => {
      const journal = this.clientReceipts.get(client.id) || new Map();
      const previous = journal.get(idempotencyKey);
      if (previous) {
        if (previous.operation !== name || previous.argumentsHash !== argumentsHash) throw Error('This idempotencyKey was already used for a different operation or payload. Use a new key.');
        if (previous.status === 'completed') return previous.response;
        throw Error('A prior attempt with this idempotencyKey has no completed receipt. Inspect the workspace board before deciding whether to submit a new operation.');
      }
      const startedAt = Date.now();
      await this.appendReceipt(client, { idempotencyKey, operation: name, status: 'started', argumentsHash, receiptId, at: startedAt });
      try {
        const response = await this.provider.invokeTaskBoardTool('', name, cleanArgs, signal, {
          key: client.actorKey, name: client.actorName, workspaceRoot: client.workspaceRoot,
        });
        const durableResponse = { ...response, receiptId, idempotencyKey };
        await this.appendReceipt(client, { idempotencyKey, operation: name, status: 'completed', argumentsHash, receiptId, at: Date.now(), response: durableResponse });
        return durableResponse;
      } catch (error) {
        const safeError = require('./agent-library.cjs').redactSecrets(String(error?.message || 'The board write outcome is uncertain.')).slice(0, 1000);
        await this.appendReceipt(client, { idempotencyKey, operation: name, status: 'uncertain', argumentsHash, receiptId, at: Date.now(), error: safeError });
        throw error;
      }
    });
    return { result };
  }

  async dispose() {
    this.closed = true;
    await this.stopServer();
    this.clients.clear();
    this.clientReceipts.clear();
    this.auditProfiles.clear();
    this.clientQueues.clear();
    this.revokingClients.clear();
  }
}

function mcpError(id, code, message) { return { jsonrpc: '2.0', id: id ?? null, error: { code, message } }; }

async function bridgeCall(config, method, params = {}, signal) {
  return new Promise((resolve, reject) => {
    const socket = net.createConnection(config.socketPath);
    let buffer = '';
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true; clearTimeout(timer); signal?.removeEventListener('abort', abort); socket.destroy();
      if (error) reject(error); else resolve(value);
    };
    const abort = () => finish(Error('MCP request cancelled.'));
    const timer = setTimeout(() => finish(Error('RabbitHole MCP bridge timed out.')), MAX_STDIO_REQUEST_MS);
    timer.unref?.();
    if (signal?.aborted) { abort(); return; }
    signal?.addEventListener('abort', abort, { once: true });
    socket.once('connect', () => { if (!signal?.aborted) socket.write(JSON.stringify({ token: config.token, method, params }) + '\n'); });
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      if (Buffer.byteLength(buffer, 'utf8') > MAX_FRAME_BYTES) { finish(Error('RabbitHole MCP response exceeded its limit.')); return; }
      const newline = buffer.indexOf('\n');
      if (newline < 0) return;
      try {
        const result = JSON.parse(buffer.slice(0, newline));
        if (result.error) finish(Error(result.error)); else finish(null, result.result ?? result);
      } catch (error) { finish(error); }
    });
    socket.once('error', (error) => finish(error));
    socket.once('close', () => { if (!settled) finish(Error('RabbitHole MCP bridge closed before replying.')); });
  });
}

async function runStdioServer(configPath, directMode = false) {
  const stat = await fs.lstat(configPath);
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > 8192) throw Error('RabbitHole MCP client config is not a regular file.');
  if (process.platform !== 'win32' && (stat.uid !== process.getuid() || (stat.mode & 0o077) !== 0)) throw Error('RabbitHole MCP client config must be owned by this user with private permissions.');
  const config = JSON.parse(await fs.readFile(configPath, 'utf8'));
  if (config?.version !== 1 || typeof config.socketPath !== 'string' || typeof config.token !== 'string' || !/^[a-f0-9]{64}$/.test(config.token)) throw Error('RabbitHole MCP client config is invalid.');
  let directBridge = null;
  let dispatchBridge = bridgeCall;
  if (directMode) {
    if (!/^[a-f0-9-]{36}$/.test(config.id || '') || path.basename(path.dirname(configPath)) !== 'clients'
      || path.basename(path.dirname(path.dirname(configPath))) !== 'multiplexer-mcp' || path.basename(configPath) !== `${config.id}.json`) throw Error('Direct RabbitHole MCP client config path is invalid.');
    const storageRoot = path.resolve(path.dirname(path.dirname(path.dirname(configPath))));
    const { CliMultiplexerMcpProvider } = require('./cli-multiplexer-mcp-provider.cjs');
    directBridge = new MultiplexerMcpBridge({ storageRoot, provider: new CliMultiplexerMcpProvider() });
    await directBridge.readStoredData();
    const stored = await directBridge.readClientRecord(config.id);
    if (!stored || stored.actorKey !== config.actorKey || stored.actorName !== config.actorName
      || stored.workspaceRoot !== config.workspaceRoot || !crypto.timingSafeEqual(Buffer.from(stored.token), Buffer.from(config.token))) throw Error('Direct RabbitHole MCP client identity is unavailable or revoked.');
    directBridge.clients.set(config.id, stored);
    dispatchBridge = async (_ignored, method, params, signal) => {
      const result = await directBridge.handleBridgeRequest(JSON.stringify({ token: config.token, method, params }), signal);
      if (result?.error) throw Error(result.error);
      return result?.result ?? result;
    };
  }
  const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
  const sendModernResult = (id, result) => send({ jsonrpc: '2.0', id, result: { ...result, resultType: 'complete', _meta: { ...(result?._meta || {}), [SERVER_INFO_META_KEY]: { name: 'RabbitHole Agent Multiplexer', version: '0.2.0' } } } });
  const sendUnsupportedModernVersion = (id, requested) => send({ jsonrpc: '2.0', id, error: { code: -32022, message: 'Unsupported protocol version', data: { supported: MODERN_PROTOCOL_VERSIONS, requested } } });
  const modernRequestVersion = (params) => {
    const meta = params?._meta;
    if (!meta || typeof meta !== 'object' || Array.isArray(meta)) return { error: 'Modern MCP requests require a valid _meta object.' };
    const version = meta[REQUEST_PROTOCOL_META_KEY];
    if (typeof version !== 'string' || !version) return { error: `Modern MCP requests require _meta.${REQUEST_PROTOCOL_META_KEY}.` };
    if (!Object.hasOwn(meta, CLIENT_CAPABILITIES_META_KEY) || !meta[CLIENT_CAPABILITIES_META_KEY]
      || typeof meta[CLIENT_CAPABILITIES_META_KEY] !== 'object' || Array.isArray(meta[CLIENT_CAPABILITIES_META_KEY])) return { error: `Modern MCP requests require _meta.${CLIENT_CAPABILITIES_META_KEY}.` };
    if (!MODERN_PROTOCOL_VERSIONS.includes(version)) return { unsupported: version };
    return { version };
  };
  const active = new Map();
  const pending = new Set();
  let legacyProtocolVersion = PROTOCOL_VERSION;
  let frame = Buffer.alloc(0);
  let droppingOversizedFrame = false;
  let inputEnded = false;
  const requestKey = (id) => `${typeof id}:${String(id)}`;
  const handleLine = (line) => {
    let message;
    try { message = JSON.parse(line); } catch { send(mcpError(null, -32700, 'Parse error')); return; }
    if (!message || message.jsonrpc !== '2.0' || typeof message.method !== 'string') { send(mcpError(message?.id, -32600, 'Invalid request')); return; }
    if (message.method === 'notifications/initialized') return;
    if (message.method === 'notifications/cancelled') {
      const id = message.params?.requestId;
      if (typeof id === 'string' || typeof id === 'number') active.get(requestKey(id))?.abort();
      return;
    }
    const hasId = Object.hasOwn(message, 'id');
    const id = message.id;
    const usesModernMetadata = !!message.params && typeof message.params === 'object' && Object.hasOwn(message.params, '_meta');
    if (message.method === 'server/discover') {
      if (!hasId) return;
      const meta = modernRequestVersion(message.params);
      if (meta.error) { send(mcpError(id, -32602, meta.error)); return; }
      if (meta.unsupported) { sendUnsupportedModernVersion(id, meta.unsupported); return; }
      sendModernResult(id, { supportedVersions: MODERN_PROTOCOL_VERSIONS, capabilities: { tools: { listChanged: false } }, instructions: 'Scoped task-board reads, draft proposals, draft updates and attributed handoffs. Human approval is required before work runs.', ttlMs: 300_000, cacheScope: 'public' });
      return;
    }
    if (message.method === 'initialize') {
      if (!hasId) return;
      const requested = message.params?.protocolVersion;
      const selected = LEGACY_PROTOCOLS.has(requested) ? requested : PROTOCOL_VERSION;
      legacyProtocolVersion = selected;
      send({ jsonrpc: '2.0', id, result: { protocolVersion: selected, capabilities: { tools: { listChanged: false } }, serverInfo: { name: 'rabbithole-agent-multiplexer', version: '0.1.0' } } });
      return;
    }
    if (message.method === 'ping') {
      if (!hasId) return;
      if (usesModernMetadata) {
        const meta = modernRequestVersion(message.params);
        if (meta.error) { send(mcpError(id, -32602, meta.error)); return; }
        if (meta.unsupported) { sendUnsupportedModernVersion(id, meta.unsupported); return; }
        sendModernResult(id, {});
      } else send({ jsonrpc: '2.0', id, result: {} });
      return;
    }
    if (!hasId) return;
    if (!(typeof id === 'string' || (typeof id === 'number' && Number.isFinite(id)))) { send(mcpError(null, -32600, 'Invalid request id')); return; }
    const key = requestKey(id);
    if (active.has(key)) { send(mcpError(id, -32600, 'Request id is already active')); return; }
    const controller = new AbortController();
    active.set(key, controller);
    let modern = false;
    if (usesModernMetadata) {
      const meta = modernRequestVersion(message.params);
      if (meta.error) { active.delete(key); send(mcpError(id, -32602, meta.error)); return; }
      if (meta.unsupported) { active.delete(key); sendUnsupportedModernVersion(id, meta.unsupported); return; }
      modern = true;
    }
    const toolParams = message.params && typeof message.params === 'object' && !Array.isArray(message.params)
      ? Object.fromEntries(Object.entries(message.params).filter(([name]) => name !== '_meta')) : {};
    const task = (async () => {
      try {
        if (message.method === 'tools/list') {
          const result = await dispatchBridge(config, 'tools/list', {}, controller.signal);
          if (modern) sendModernResult(id, { ...result, ttlMs: 300_000, cacheScope: 'public' }); else send({ jsonrpc: '2.0', id, result });
        } else if (message.method === 'tools/call') {
          const response = await dispatchBridge(config, 'tools/call', toolParams, controller.signal);
          const result = { content: [{ type: 'text', text: JSON.stringify(response) }], isError: false };
          if (modern || legacyProtocolVersion === '2025-06-18' || legacyProtocolVersion === PROTOCOL_VERSION) result.structuredContent = response;
          if (modern) sendModernResult(id, result); else send({ jsonrpc: '2.0', id, result });
        } else send(mcpError(id, -32601, 'Method not found'));
      } catch (error) {
        if (controller.signal.aborted) send(mcpError(id, -32800, 'Request cancelled'));
        else if (message.method === 'tools/list') send(mcpError(id, -32000, 'RabbitHole board bridge is unavailable.'));
        else {
          const result = { content: [{ type: 'text', text: String(error.message || 'Board tool failed.').slice(0, 1000) }], isError: true };
          if (modern) sendModernResult(id, result); else send({ jsonrpc: '2.0', id, result });
        }
      } finally { active.delete(key); }
    })();
    pending.add(task);
    task.finally(() => pending.delete(task));
  };
  const processChunk = (chunk) => {
    let offset = 0;
    while (offset < chunk.length) {
      const newline = chunk.indexOf(0x0a, offset);
      const end = newline < 0 ? chunk.length : newline;
      const fragment = chunk.subarray(offset, end);
      if (!droppingOversizedFrame) {
        if (frame.length + fragment.length > MAX_FRAME_BYTES) { droppingOversizedFrame = true; frame = Buffer.alloc(0); }
        else frame = Buffer.concat([frame, fragment]);
      }
      if (newline < 0) break;
      if (droppingOversizedFrame) send(mcpError(null, -32600, 'Request exceeds the MCP frame limit'));
      else handleLine(frame.toString('utf8').replace(/\r$/, ''));
      frame = Buffer.alloc(0);
      droppingOversizedFrame = false;
      offset = newline + 1;
    }
  };
  process.stdin.on('data', processChunk);
  process.stdin.once('end', () => {
    inputEnded = true;
    for (const controller of active.values()) controller.abort();
  });
  await new Promise((resolve) => {
    if (inputEnded) resolve();
    else process.stdin.once('end', resolve);
  });
  await Promise.allSettled([...pending]);
  await directBridge?.dispose();
}

if (require.main === module && process.argv[2] === '--stdio') runStdioServer(process.argv[3], process.argv[4] === '--direct').catch((error) => { process.stderr.write(String(error.message || error) + '\n'); process.exitCode = 1; });

module.exports = { MultiplexerMcpBridge, runStdioServer, MAX_FRAME_BYTES, PROTOCOL_VERSION, MODERN_PROTOCOL_VERSION };
