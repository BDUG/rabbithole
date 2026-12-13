'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const ResourceSources = require('./resource-sources.cjs');
const Ontology = require('../../javascript/ontology.js');

const FORMAT = 'rabbithole-global-resources';
const VERSION = 6;
const MAX_ENTRY_BYTES = 64 * 1024;
const MAX_FILE_BYTES = 12 * 1024 * 1024;
const LIMITS = Object.freeze({ skills: 50, agents: 30, workflows: 50 });
const ID = /^[a-z0-9][a-z0-9._-]{0,99}$/i;
const TOOL_ID = /^[a-zA-Z][a-zA-Z0-9_-]{0,119}$/;

function emptyCatalog() {
  return { format: FORMAT, version: VERSION, skills: [], agents: [], workflows: [], ontology: Ontology.normalize({ format: Ontology.FORMAT, version: 1, terms: [] }), sources: ResourceSources.normalizeSources(undefined), disabledResources: { skills: [], agents: [], workflows: [] }, disabledTools: [] };
}

function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function entryDigest(item) {
  return digest(JSON.stringify({ id: item.id, description: item.description, content: item.content, updatedAt: item.updatedAt }));
}

function validateId(value, label) {
  if (typeof value !== 'string' || !ID.test(value)) throw Error(`${label} ID must use 1–100 letters, numbers, dots, underscores or hyphens.`);
  return value;
}

function validateItem(kind, raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error(`Global ${kind} entry is invalid.`);
  const id = validateId(String(raw.id || ''), kind);
  const description = String(raw.description || '');
  const content = String(raw.content || '');
  if (description.length > 1000) throw Error(`Global ${kind} description exceeds 1000 characters.`);
  if (kind === 'skills' && !description.trim()) throw Error('Global skills require a short description.');
  if (!content.trim() || Buffer.byteLength(content, 'utf8') > MAX_ENTRY_BYTES) throw Error(`Global ${kind} content must contain text and stay within 64 KiB.`);
  if (kind === 'workflows') {
    let workflow;
    try { workflow = JSON.parse(content); } catch { throw Error('Global workflow content must be valid JSON.'); }
    if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow) || (!Array.isArray(workflow.nodes) && !Array.isArray(workflow.steps)) || workflow.id !== undefined && workflow.id !== id) {
      throw Error('Global workflow JSON must contain a nodes or steps array.');
    }
  }
  const updatedAt = raw.updatedAt || new Date(0).toISOString();
  if (typeof updatedAt !== 'string' || !Number.isFinite(Date.parse(updatedAt))) throw Error(`Global ${kind} timestamp is invalid.`);
  return { id, description, content, updatedAt };
}

function normalizeContent(kind, draft, id) {
  const content = String(draft?.content || '');
  if (kind !== 'workflows') return content;
  let workflow;
  try { workflow = JSON.parse(content); }
  catch { throw Error('Global workflow content must be valid JSON.'); }
  if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow) || (!Array.isArray(workflow.nodes) && !Array.isArray(workflow.steps))) {
    throw Error('Global workflow JSON must contain a nodes or steps array.');
  }
  return JSON.stringify({
    ...workflow,
    id,
    name: String(workflow.name || id),
    description: String(draft.description || workflow.description || ''),
  }, null, 2) + '\n';
}

function validateCatalog(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.format !== FORMAT || ![1, 2, 3, 4, 5, VERSION].includes(raw.version)) {
    throw Error('Global resource file has an unsupported format or version. It was left unchanged.');
  }
  const allowedFields = raw.version === 1
    ? ['format', 'version', 'skills', 'agents', 'workflows', 'disabledResources', 'disabledTools']
    : raw.version < 6 ? ['format', 'version', 'skills', 'agents', 'workflows', 'sources', 'disabledResources', 'disabledTools'] : ['format', 'version', 'skills', 'agents', 'workflows', 'sources', 'disabledResources', 'disabledTools', 'ontology'];
  if (Object.keys(raw).some(key => !allowedFields.includes(key))) {
    throw Error('Global resource file contains unsupported fields. It was left unchanged.');
  }
  const catalog = emptyCatalog();
  for (const kind of Object.keys(LIMITS)) {
    const items = raw[kind] === undefined ? [] : raw[kind];
    if (!Array.isArray(items) || items.length > LIMITS[kind]) throw Error(`Global ${kind} list exceeds its supported size.`);
    const seen = new Set();
    catalog[kind] = items.map(item => {
      const clean = validateItem(kind, item);
      const key = clean.id.toLowerCase();
      if (seen.has(key)) throw Error(`Global ${kind} list contains a duplicate ID: ${clean.id}.`);
      seen.add(key);
      return clean;
    });
  }
  if (raw.version === 1) {
    catalog.sources = ResourceSources.normalizeSources(undefined);
  } else {
    const sources = ResourceSources.normalizeSources(raw.sources);
    catalog.sources = raw.version === VERSION ? sources : ResourceSources.restoreDefaults(sources);
  }
  const disabledResources = raw.disabledResources === undefined ? {} : raw.disabledResources;
  if (!disabledResources || typeof disabledResources !== 'object' || Array.isArray(disabledResources) || Object.keys(disabledResources).some(kind => !['skills', 'agents', 'workflows'].includes(kind))) {
    throw Error('Global disabled-resource list is invalid.');
  }
  for (const kind of ['skills', 'agents', 'workflows']) {
    const disabled = disabledResources[kind] === undefined ? [] : disabledResources[kind];
    if (!Array.isArray(disabled) || disabled.length > 1000 || disabled.some(id => typeof id !== 'string' || !ID.test(id))) {
      throw Error(`Global disabled ${kind} list is invalid.`);
    }
    catalog.disabledResources[kind] = [...new Map(disabled.map(id => [id.toLowerCase(), id])).values()];
  }
  const disabledTools = raw.disabledTools === undefined ? [] : raw.disabledTools;
  if (!Array.isArray(disabledTools) || disabledTools.length > 1000 || disabledTools.some(id => typeof id !== 'string' || !TOOL_ID.test(id))) {
    throw Error('Global disabled-tool list is invalid.');
  }
  catalog.disabledTools = [...new Set(disabledTools)];
  catalog.ontology = Ontology.normalize(raw.ontology || { format: Ontology.FORMAT, version: 1, terms: [] });
  return catalog;
}

function publicItem(kind, item) {
  return { ...item, source: 'global', sha256: entryDigest(item), ...(kind === 'skills' ? { name: item.id, body: item.content } : kind === 'agents' ? { name: item.id, instructions: item.content } : {}) };
}

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

class GlobalResourceLibrary {
  constructor(storageRoot) {
    if (typeof storageRoot !== 'string' || !storageRoot.trim()) throw Error('VS Code global extension storage is unavailable.');
    this.storageRoot = path.resolve(storageRoot);
    this.filePath = path.join(this.storageRoot, 'resources.json');
    this.lockPath = path.join(this.storageRoot, 'resources.lock');
    this.writeTail = Promise.resolve();
  }

  async _read() {
    let stat;
    try { stat = await fs.lstat(this.filePath); } catch (error) {
      if (error.code === 'ENOENT') return emptyCatalog();
      throw error;
    }
    if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_FILE_BYTES) throw Error('Global resource file is not a bounded regular file. It was left unchanged.');
    const raw = await fs.readFile(this.filePath, 'utf8');
    let parsed;
    try { parsed = JSON.parse(raw); } catch { throw Error('Global resource file is not valid JSON. It was left unchanged.'); }
    const catalog = validateCatalog(parsed);
    Object.defineProperty(catalog, 'needsMigration', { value: parsed.version !== VERSION, enumerable: false });
    return catalog;
  }

  async read() {
    const catalog = await this._withLock(async () => {
      const current = await this._read();
      if (!current.needsMigration) return current;
      await this._write(current);
      return this._read();
    });
    return {
      ...catalog,
      skills: catalog.skills.map(item => publicItem('skills', item)),
      agents: catalog.agents.map(item => publicItem('agents', item)),
      workflows: catalog.workflows.map(item => {
        const workflow = JSON.parse(item.content);
        return {
          ...publicItem('workflows', item),
          name: String(workflow.name || item.id),
          ...(Array.isArray(workflow.nodes) ? { nodes: workflow.nodes } : {}),
          ...(Array.isArray(workflow.steps) ? { steps: workflow.steps } : {}),
          ...(workflow.inputs && typeof workflow.inputs === 'object' && !Array.isArray(workflow.inputs) ? { inputs: workflow.inputs } : {}),
        };
      }),
    };
  }

  async ensureFile() {
    return this._withLock(async () => {
      const catalog = await this._read();
      try { await fs.access(this.filePath); }
      catch (error) { if (error.code !== 'ENOENT') throw error; await this._write(catalog); }
      if (catalog.needsMigration) await this._write(catalog);
      return this.filePath;
    });
  }

  async _withLock(operation) {
    const next = this.writeTail.catch(() => {}).then(async () => {
      await fs.mkdir(this.storageRoot, { recursive: true, mode: 0o700 });
      const deadline = Date.now() + 5000;
      let handle;
      while (!handle) {
        try { handle = await fs.open(this.lockPath, 'wx', 0o600); }
        catch (error) {
          if (error.code !== 'EEXIST') throw error;
          try {
            const stat = await fs.stat(this.lockPath);
            if (Date.now() - stat.mtimeMs > 30000) {
              await fs.rm(this.lockPath, { force: true });
              continue;
            }
          } catch (statError) { if (statError.code === 'ENOENT') continue; throw statError; }
          if (Date.now() >= deadline) throw Error('Another VS Code window is updating the global resource file. Try again shortly.');
          await delay(25);
        }
      }
      try { return await operation(); }
      finally {
        await handle.close().catch(() => {});
        await fs.rm(this.lockPath, { force: true }).catch(() => {});
      }
    });
    this.writeTail = next;
    return next;
  }

  async _write(catalog) {
    const normalized = validateCatalog(catalog);
    const content = JSON.stringify(normalized, null, 2) + '\n';
    if (Buffer.byteLength(content, 'utf8') > MAX_FILE_BYTES) throw Error('Global resource file exceeds its 12 MiB limit.');
    const temp = path.join(this.storageRoot, `.resources-${crypto.randomBytes(8).toString('hex')}.tmp`);
    try {
      await fs.writeFile(temp, content, { encoding: 'utf8', flag: 'wx', mode: 0o600 });
      await fs.rename(temp, this.filePath);
    } finally { await fs.rm(temp, { force: true }).catch(() => {}); }
  }

  async save(kind, draft, { expectedHash = null } = {}) {
    if (!Object.hasOwn(LIMITS, kind)) throw Error('Unsupported global resource category.');
    return this._withLock(async () => {
      const catalog = await this._read();
      const id = validateId(String(draft?.id || ''), kind);
      const content = normalizeContent(kind, draft, id);
      const entry = validateItem(kind, { id, description: String(draft.description || ''), content, updatedAt: new Date().toISOString() });
      const index = catalog[kind].findIndex(item => item.id.toLowerCase() === id.toLowerCase());
      if (index >= 0) {
        if (!expectedHash) throw Error(`A global ${kind.slice(0, -1)} named "${id}" already exists.`);
        if (entryDigest(catalog[kind][index]) !== expectedHash) throw Error(`Global ${kind.slice(0, -1)} "${id}" changed. Refresh it before saving.`);
        catalog[kind][index] = entry;
      } else {
        if (expectedHash) throw Error(`Global ${kind.slice(0, -1)} "${id}" is no longer available. Refresh the library.`);
        if (catalog[kind].length >= LIMITS[kind]) throw Error(`The global ${kind} limit (${LIMITS[kind]}) has been reached.`);
        catalog[kind].push(entry);
      }
      await this._write(catalog);
      return publicItem(kind, entry);
    });
  }

  async importResources(resources) {
    const ontology = resources && Object.hasOwn(resources, 'ontology')
      ? Ontology.normalize(resources.ontology)
      : null;
    return this._withLock(async () => {
      const catalog = await this._read();
      const added = { skills: 0, agents: 0, workflows: 0 };
      const skipped = { skills: 0, agents: 0, workflows: 0 };
      const pending = { skills: [], agents: [], workflows: [] };

      for (const kind of Object.keys(LIMITS)) {
        const items = resources?.[kind];
        if (!Array.isArray(items)) throw Error(`Imported ${kind} list is invalid.`);
        const seen = new Set(catalog[kind].map(item => item.id.toLowerCase()));

        for (const draft of items) {
          const id = validateId(String(draft?.id || ''), kind);
          const key = id.toLowerCase();
          if (seen.has(key)) {
            skipped[kind]++;
            continue;
          }
          seen.add(key);

          const description = String(draft.description || '');
          const content = normalizeContent(kind, draft, id);
          pending[kind].push(validateItem(kind, { id, description, content, updatedAt: new Date().toISOString() }));
        }

        if (catalog[kind].length + pending[kind].length > LIMITS[kind]) {
          throw Error(`Loading this profile would exceed the global ${kind} limit.`);
        }
        added[kind] = pending[kind].length;
      }

      for (const kind of Object.keys(LIMITS)) catalog[kind].push(...pending[kind]);
      if (ontology) catalog.ontology = ontology;
      if (ontology || Object.values(added).some(count => count > 0)) await this._write(catalog);
      return { added, skipped };
    });
  }

  async remove(kind, id, expectedHash) {
    if (!Object.hasOwn(LIMITS, kind)) throw Error('Unsupported global resource category.');
    return this._withLock(async () => {
      const catalog = await this._read();
      const index = catalog[kind].findIndex(item => item.id === id);
      if (index < 0) throw Error(`Global ${kind.slice(0, -1)} "${id}" is no longer available.`);
      if (entryDigest(catalog[kind][index]) !== expectedHash) throw Error(`Global ${kind.slice(0, -1)} "${id}" changed. Refresh it before deleting.`);
      catalog[kind].splice(index, 1);
      catalog.disabledResources[kind] = catalog.disabledResources[kind].filter(disabledId => disabledId.toLowerCase() !== id.toLowerCase());
      await this._write(catalog);
      return id;
    });
  }

  async setResourceEnabled(kind, id, enabled) {
    if (!['skills', 'agents', 'workflows'].includes(kind)) throw Error('Unsupported global resource category.');
    validateId(id, kind);
    return this._withLock(async () => {
      const catalog = await this._read();
      const item = catalog[kind].find(entry => entry.id.toLowerCase() === id.toLowerCase());
      if (!item) throw Error(`Global ${kind.slice(0, -1)} "${id}" is no longer available.`);
      const disabled = new Map(catalog.disabledResources[kind].map(value => [value.toLowerCase(), value]));
      if (enabled === true) disabled.delete(item.id.toLowerCase()); else disabled.set(item.id.toLowerCase(), item.id);
      if (disabled.size > 1000) throw Error(`Global disabled ${kind} list exceeds its supported size.`);
      catalog.disabledResources[kind] = [...disabled.values()].sort();
      await this._write(catalog);
      return catalog.disabledResources[kind];
    });
  }

  async setToolEnabled(id, enabled) {
    if (typeof id !== 'string' || !TOOL_ID.test(id)) throw Error('Invalid native tool ID.');
    return this._withLock(async () => {
      const catalog = await this._read();
      const disabled = new Set(catalog.disabledTools);
      if (enabled === true) disabled.delete(id); else disabled.add(id);
      catalog.disabledTools = [...disabled].sort();
      await this._write(catalog);
      return catalog.disabledTools;
    });
  }

  async setOntology(ontology) {
    const normalized = Ontology.normalize(ontology);
    return this._withLock(async () => {
      const catalog = await this._read();
      catalog.ontology = normalized;
      await this._write(catalog);
      return catalog.ontology;
    });
  }

  async addSource(draft) {
    return this._withLock(async () => {
      const catalog = await this._read();
      catalog.sources = ResourceSources.addSource(catalog.sources, draft);
      await this._write(catalog);
      return catalog.sources;
    });
  }

  async removeSource(id) {
    if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9._-]{0,99}$/i.test(id)) throw Error('Invalid resource source ID.');
    return this._withLock(async () => {
      const catalog = await this._read();
      const sources = catalog.sources.filter(source => source.id !== id);
      if (sources.length === catalog.sources.length) throw Error('The selected resource source is no longer available.');
      catalog.sources = sources;
      await this._write(catalog);
      return catalog.sources;
    });
  }

  async restoreDefaultSources() {
    return this._withLock(async () => {
      const catalog = await this._read();
      catalog.sources = ResourceSources.restoreDefaults(catalog.sources);
      await this._write(catalog);
      return catalog.sources;
    });
  }
}

module.exports = { FORMAT, VERSION, LIMITS, GlobalResourceLibrary, validateCatalog, entryDigest };
