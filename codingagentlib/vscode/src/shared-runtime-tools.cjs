'use strict';

const crypto = require('node:crypto');
const SharedFiles = require('./shared-file-tools.cjs');
const WorkspaceSync = require('./workspace-sync.cjs');

const NAMES = ['write_script', 'delete_script', 'skill_save', 'workflow_save', 'tool_save', 'memory_store', 'memory_delete', 'scratchpad'];
const definitions = [
  { name: 'write_script', permission: 'edits', description: 'Save a session managed script through the shared database before updating the RabbitHole runtime mirror. Requires edits.', inputSchema: { type: 'object', required: ['path', 'content', 'expectedHash'], properties: { path: { type: 'string' }, content: { type: 'string' }, expectedHash: { type: 'string' } }, additionalProperties: false } },
  { name: 'delete_script', permission: 'edits', description: 'Delete a session managed script through the shared database before updating the RabbitHole runtime mirror. Requires edits.', inputSchema: { type: 'object', required: ['path'], properties: { path: { type: 'string' }, expectedHash: { type: 'string' } }, additionalProperties: false } },
  { name: 'skill_save', permission: 'edits', description: 'Save a revisioned workspace skill through the shared database before updating the RabbitHole runtime mirror. Requires edits.', inputSchema: { type: 'object', required: ['id', 'expectedRevision', 'content'], properties: { id: { type: 'string' }, expectedRevision: { type: 'integer', minimum: 0 }, content: { type: 'string' }, name: { type: 'string' } }, additionalProperties: false } },
  { name: 'workflow_save', permission: 'edits', description: 'Save a revisioned workspace workflow through the shared database before updating the RabbitHole runtime mirror. Requires edits.', inputSchema: { type: 'object', required: ['id', 'expectedRevision', 'definition'], properties: { id: { type: 'string' }, expectedRevision: { type: 'integer', minimum: 0 }, definition: { type: 'object' }, name: { type: 'string' } }, additionalProperties: false } },
  { name: 'tool_save', permission: 'edits', description: 'Save a revisioned reusable script tool through the shared database before updating the RabbitHole runtime mirror. Requires edits.', inputSchema: { type: 'object', required: ['id', 'interpreter', 'source', 'expectedRevision'], properties: { id: { type: 'string' }, name: { type: 'string' }, description: { type: 'string' }, interpreter: { type: 'string' }, source: { type: 'string' }, parameters: { type: 'object' }, expectedRevision: { type: 'integer', minimum: 0 } }, additionalProperties: false } },
  { name: 'memory_store', permission: 'edits', description: 'Store a session finding in shared database storage. Requires edits.', inputSchema: { type: 'object', required: ['text'], properties: { title: { type: 'string' }, text: { type: 'string' } }, additionalProperties: false } },
  { name: 'memory_delete', permission: 'edits', description: 'Delete a session finding from shared database storage. Requires edits.', inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string', pattern: '^[a-fA-F0-9]{64}$' } }, additionalProperties: false } },
  { name: 'scratchpad', permission: 'edits', description: 'Read or update the session scratchpad in shared database storage. Mutations require edits.', inputSchema: { type: 'object', properties: { action: { type: 'string', enum: ['set', 'get', 'delete', 'list'] }, key: { type: 'string' }, value: {}, append: { type: 'boolean' } }, additionalProperties: false } },
];

function validId(id) { if (typeof id !== 'string' || !id || id.length > 100 || !/^[A-Za-z0-9_-]+$/.test(id)) throw Error('Use an alphanumeric identifier with hyphens/underscores.'); return id; }
function digest(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }
function validateArgs(name, args) {
  if (!args || typeof args !== 'object' || Array.isArray(args)) throw Error('Shared runtime tool arguments must be an object.');
  if (name === 'write_script' || name === 'delete_script') {
    if (typeof args.path !== 'string' || (args.expectedHash !== undefined && typeof args.expectedHash !== 'string')) throw Error('Script path and expectedHash must be strings.');
    if (name === 'write_script' && typeof args.content !== 'string') throw Error('Script content must be text.');
    return;
  }
  if (!Number.isSafeInteger(args.expectedRevision) || args.expectedRevision < 0) throw Error('expectedRevision must be a nonnegative integer.');
  if (typeof args.name !== 'undefined' && typeof args.name !== 'string') throw Error('Record name must be text.');
  if (name === 'skill_save' && typeof args.content !== 'string') throw Error('Skill content must be text.');
  if (name === 'workflow_save' && (!args.definition || typeof args.definition !== 'object' || Array.isArray(args.definition))) throw Error('Workflow definition must be an object.');
  if (name === 'tool_save' && (typeof args.interpreter !== 'string' || typeof args.source !== 'string' || typeof args.description !== 'undefined' && typeof args.description !== 'string' || typeof args.parameters !== 'undefined' && (!args.parameters || typeof args.parameters !== 'object' || Array.isArray(args.parameters)))) throw Error('Reusable tool fields have invalid types.');
}
async function jsonRecord(sync, relative) {
  const snapshot = await sync.localSnapshot(relative);
  if (snapshot.deleted) return { snapshot, value: { revision: 0, history: [] } };
  let value;
  try { value = JSON.parse(snapshot.bytes.toString('utf8')); } catch { throw Error('The current shared runtime record is invalid JSON; inspect it before saving.'); }
  if (!value || !Number.isSafeInteger(value.revision) || value.revision < 0 || !Array.isArray(value.history)) throw Error('The current shared runtime revision record is malformed.');
  return { snapshot, value };
}
function validateDefinition(args) {
  if (typeof args.content === 'string') {
    if (Buffer.byteLength(args.content) > 2_000_000) throw Error('Skill exceeds 2 MB.');
  }
  if (args.definition) {
    const steps = args.definition.steps;
    const supported = new Set(['read_file', 'write_file', 'replace_text', 'apply_edits', 'apply_patch', 'delete_file', 'restore_file', 'write_script', 'read_script', 'delete_script', 'run_script', 'nodejs', 'python3', 'run_command', 'search_text', 'grep_search', 'list_files', 'find_files', 'changes']);
    if (!Array.isArray(steps) || steps.length < 1 || steps.length > 16) throw Error('Use 1–16 workflow steps.');
    for (const step of steps) if (!step || !supported.has(step.tool) || !step.args || typeof step.args !== 'object' || Array.isArray(step.args)) throw Error('Unsupported workflow step; use literal file/script/program tools.');
  }
  if (args.source !== undefined && Buffer.byteLength(args.source) > 2_000_000) throw Error('Tool source exceeds 2 MB.');
}

async function execute(sync, name, args, sessionId) {
  if (!NAMES.includes(name)) throw Error('Unsupported shared runtime operation.');
  validateArgs(name, args);
  if (typeof sessionId !== 'string' || !/^[a-f0-9]{32}$/i.test(sessionId)) throw Error('A valid RabbitHole session is required for shared runtime writes.');
  if (name === 'memory_store') {
    if (typeof args.text !== 'string' || !args.text.trim() || Buffer.byteLength(args.text) > 2_000_000 || typeof args.title !== 'undefined' && typeof args.title !== 'string') throw Error('A finding needs nonempty text and may be up to 2 MB.');
    const id = crypto.randomBytes(32).toString('hex'), value = { id, title: args.title || 'Finding', text: args.text }, relative = `${sessionId}-memory/${id}.json`;
    await sync.writeContent(relative, Buffer.from(JSON.stringify(value)), { expectedHash: 'missing' });
    return value;
  }
  if (name === 'memory_delete') {
    if (typeof args.id !== 'string' || !/^[a-f0-9]{64}$/i.test(args.id)) throw Error('Invalid memory identifier.');
    const relative = `${sessionId}-memory/${args.id}.json`, prior = await sync.localSnapshot(relative);
    if (prior.deleted) return { deleted: false, id: args.id };
    await sync.writeContent(relative, Buffer.alloc(0), { expectedHash: prior.contentHash, deleted: true });
    return { deleted: true, id: args.id };
  }
  if (name === 'scratchpad') {
    const action = args.action || 'list', relative = `${sessionId}-scratchpad/pad.json`, prior = await sync.localSnapshot(relative);
    let pad = {};
    if (!prior.deleted) { try { pad = JSON.parse(prior.bytes.toString('utf8')); } catch { throw Error('The shared scratchpad is invalid JSON.'); } }
    if (!pad || typeof pad !== 'object' || Array.isArray(pad)) throw Error('The shared scratchpad must be a JSON object.');
    if (action === 'list') return { keys: Object.keys(pad).sort() };
    if (typeof args.key !== 'string' || !/^[A-Za-z0-9_.-]{1,100}$/.test(args.key)) throw Error('Use a valid scratchpad key.');
    if (action === 'get') return Object.hasOwn(pad, args.key) ? { key: args.key, value: pad[args.key] } : null;
    if (action !== 'set' && action !== 'delete') throw Error('Unsupported scratchpad action.');
    if (action === 'delete') delete pad[args.key];
    else {
      let value = args.value;
      if (args.append === true) value = (typeof pad[args.key] === 'string' ? pad[args.key] : '') + (typeof value === 'string' ? value : '');
      pad[args.key] = value;
    }
    const bytes = Buffer.from(JSON.stringify(pad)); if (bytes.length > 2_000_000) throw Error('Scratchpad exceeds 2 MB.');
    await sync.writeContent(relative, bytes, { expectedHash: prior.deleted ? 'missing' : digest(prior.bytes) });
    return action === 'set' ? { key: args.key, stored: true } : { key: args.key, deleted: true };
  }
  let relative, value, expectedHash;
  if (name === 'write_script' || name === 'delete_script') {
    const script = WorkspaceSync.safeRelative(args.path);
    relative = `${sessionId}-scripts/${script}`;
    const prior = await sync.localSnapshot(relative); expectedHash = prior.deleted ? 'missing' : prior.contentHash;
    if (args.expectedHash !== undefined && args.expectedHash !== expectedHash) throw Error('Script changed after it was read; reread it before editing.');
    const content = name === 'write_script' ? args.content : '';
    if (typeof content !== 'string' || Buffer.byteLength(content) > 2_000_000 || content.includes('\0')) throw Error('Managed scripts must be UTF-8 text up to 2 MB without NUL.');
    const result = await sync.writeContent(relative, Buffer.from(content), { expectedHash, deleted: name === 'delete_script' });
    return name === 'delete_script' ? { deleted: args.path, sharedRevision: result.revision } : { path: args.path, bytes: result.bytes, hash: result.hash, sharedRevision: result.revision };
  }
  const id = validId(args.id);
  const kind = name === 'skill_save' ? 'skills' : name === 'workflow_save' ? 'workflows' : 'tools';
  relative = `${kind}/${id}.json`;
  const prior = await jsonRecord(sync, relative);
  if (args.expectedRevision !== prior.value.revision) throw Error('Stale revision; read the current record before saving.');
  validateDefinition(args);
  const revision = prior.value.revision + 1;
  value = { id, revision, name: typeof args.name === 'string' ? args.name : id };
  if (kind === 'skills') value.content = args.content;
  else if (kind === 'workflows') value.definition = args.definition;
  else Object.assign(value, { description: args.description || '', interpreter: args.interpreter, parameters: args.parameters || { type: 'object', properties: {} }, source: args.source });
  const history = prior.value.history.slice(); history.push(value); value.history = history;
  const body = Buffer.from(JSON.stringify(value));
  if (body.length > 2_000_000) throw Error('This revision would exceed the 2 MB shared runtime-record limit; export or archive older history before saving.');
  const result = await sync.writeContent(relative, body, { expectedHash: prior.snapshot.deleted ? 'missing' : digest(prior.snapshot.bytes) });
  return { id, revision, sharedRevision: result.revision };
}

module.exports = { NAMES, definitions, execute };
