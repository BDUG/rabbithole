'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const View = require('./rag-integrations-view.cjs');
const ContentAdapters = require('./rag-content-adapters.cjs');
const RagIngestion = require('./rag-ingestion.cjs');

const PROFILES_KEY = 'rag-integrations:profiles:v2';
const LEGACY_PROFILES_KEY = 'rag-integrations:profiles:v1';
const INGEST_TARGETS_KEY = 'rag-integrations:ingest-targets:v1';
const PROVIDERS = new Set(View.PROVIDERS.map(([id]) => id));
const PROFILE_FIELDS = Object.freeze(['endpoint', 'collection', 'namespace', 'searchMode', 'topK', 'minScore', 'embeddingEndpoint', 'embeddingModel']);
const GATEWAY_PROVIDERS = new Set(['pgvector', 'lancedb', 'faiss']);
const LEGACY_PROFILE_TOOL_NAMES = new Set(View.PROVIDERS.map(([provider]) => 'rag_search_' + provider));
const PROFILE_TOOL_PREFIX = 'rag_search_';
const PROFILE_ID = /^[a-z0-9][a-z0-9_-]{0,39}$/i;
const PROFILE_TOOL_SCHEMA = Object.freeze({ type: 'object', required: ['query'], additionalProperties: false, properties: {
  query: { type: 'string' }, filter: { type: 'object' }, target_stack: { type: 'string' }, max_chars: { type: 'integer', minimum: 100, maximum: 25000 },
} });
const SECRET_KEYS = 'configmanager-secret-keys';
const MAX_CONTENTS = 100;
const MAX_CONTENT_CHARS = 200_000;
const MAX_CONTENT_STORE_BYTES = 8 * 1024 * 1024;

function safeEndpoint(value, label) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  if (raw.length > 2048) throw Error(label + ' must be no longer than 2,048 characters.');
  let url;
  try { url = new URL(raw); } catch { throw Error(label + ' must be an absolute HTTP(S) URL.'); }
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.hash) throw Error(label + ' must use HTTP(S) without embedded credentials or fragments.');
  if ([...url.searchParams.keys()].some(key => /key|token|secret|password/i.test(key))) throw Error('Store credentials in VS Code SecretStorage, not in the URL.');
  if (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) throw Error('Remote RAG endpoints must use HTTPS.');
  return url.href.replace(/\/$/, '');
}

function normalizeProfile(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !PROVIDERS.has(raw.provider)) throw Error('Choose one of the supported RAG systems.');
  const profile = {
    id: String(raw.id || raw.provider).trim(),
    name: String(raw.name || '').trim().slice(0, 120),
    provider: raw.provider,
    endpoint: safeEndpoint(raw.endpoint, 'Endpoint'),
    contentEndpoint: safeEndpoint(raw.contentEndpoint, 'Content management endpoint'),
    collection: String(raw.collection || 'default').trim().slice(0, 200),
    namespace: String(raw.namespace || '').trim().slice(0, 200),
    searchMode: ['hybrid', 'dense', 'sparse', 'rerank'].includes(raw.searchMode) ? raw.searchMode : 'hybrid',
    topK: Math.max(1, Math.min(50, Math.round(Number(raw.topK) || 5))),
    minScore: Math.max(0, Math.min(1, Number(raw.minScore) || 0)),
    embeddingEndpoint: safeEndpoint(raw.embeddingEndpoint, 'Embedding endpoint'),
    embeddingModel: String(raw.embeddingModel || '').trim().slice(0, 200),
  };
  if (!PROFILE_ID.test(profile.id)) throw Error('Connection ID must use letters, numbers, underscores or hyphens and begin with a letter or number.');
  if (!profile.endpoint) throw Error('Add an endpoint before saving this provider.');
  if (!profile.collection) throw Error('Add a collection or index name.');
  if (/[\0\r\n]/.test(profile.collection) || /[\0\r\n]/.test(profile.namespace)) throw Error('Collection and namespace values cannot contain line breaks or null characters.');
  if (typeof raw.apiKey !== 'string' || raw.apiKey.length > 10000 || /[\r\n\0]/.test(raw.apiKey)) throw Error('API key must be a single-line value no longer than 10,000 characters.');
  const embeddingApiKey = raw.embeddingApiKey ?? '';
  if (typeof embeddingApiKey !== 'string' || embeddingApiKey.length > 10000 || /[\r\n\0]/.test(embeddingApiKey)) throw Error('Embedding API key must be a single-line value no longer than 10,000 characters.');
  if (embeddingApiKey && !profile.embeddingEndpoint) throw Error('Set an embedding endpoint before saving its API key.');
  const contentApiKey = raw.contentApiKey ?? '';
  if (typeof contentApiKey !== 'string' || contentApiKey.length > 10000 || /[\r\n\0]/.test(contentApiKey)) throw Error('Content management API key must be a single-line value no longer than 10,000 characters.');
  const contentMode = GATEWAY_PROVIDERS.has(profile.provider) ? 'gateway' : ['native', 'gateway'].includes(raw.contentMode) ? raw.contentMode : defaultContentMode(profile.provider);
  return { ...profile, contentMode, apiKey: raw.apiKey.trim(), embeddingApiKey: embeddingApiKey.trim(), contentApiKey: contentApiKey.trim() };
}

function defaultContentMode(provider) { return GATEWAY_PROVIDERS.has(provider) ? 'gateway' : 'native'; }

function credentialKey(provider, endpoint, profileId = '') {
  let origin = '';
  try { origin = new URL(endpoint).origin; } catch { /* An empty key never matches a configured connection. */ }
  const identity = profileId ? provider + '\0' + String(profileId) + '\0' + origin : provider + '\0' + origin;
  const digest = crypto.createHash('sha256').update(identity).digest('hex');
  return 'ragIntegration:credential:' + digest;
}

function profileToolName(profile) { return PROFILE_TOOL_PREFIX + profile.provider + '__' + profile.id; }
function isProfileToolName(name) {
  const value = String(name || '');
  if (LEGACY_PROFILE_TOOL_NAMES.has(value)) return true;
  const match = /^rag_search_([a-z0-9]+)__([a-z0-9][a-z0-9_-]{0,39})$/i.exec(value);
  return !!match && PROVIDERS.has(match[1].toLowerCase());
}
function profileToolParts(name) {
  const value = String(name || '');
  if (LEGACY_PROFILE_TOOL_NAMES.has(value)) return { provider: value.slice(PROFILE_TOOL_PREFIX.length), id: value.slice(PROFILE_TOOL_PREFIX.length) };
  const match = /^rag_search_([a-z0-9]+)__([a-z0-9][a-z0-9_-]{0,39})$/i.exec(value);
  return match && PROVIDERS.has(match[1].toLowerCase()) ? { provider: match[1].toLowerCase(), id: match[2] } : null;
}

function chunkText(value, size, overlap) {
  const text = String(value || '').replace(/\r\n?/g, '\n').trim();
  if (!text) return [];
  const chunks = [];
  let start = 0;
  while (start < text.length) {
    let end = Math.min(text.length, start + size);
    if (end < text.length) {
      const floor = start + Math.floor(size * 0.6);
      const boundary = Math.max(text.lastIndexOf('\n', end), text.lastIndexOf(' ', end));
      if (boundary >= floor) end = boundary;
    }
    const chunk = text.slice(start, end).trim();
    if (chunk) chunks.push(chunk);
    if (end >= text.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return chunks;
}

async function readLimitedResponse(response, limit, label) {
  const declared = Number(response.headers.get('content-length') || 0);
  if (declared > limit) throw Error(label + ' exceeded the ' + Math.round(limit / (1024 * 1024)) + ' MiB response limit.');
  if (!response.body) return '';
  const reader = response.body.getReader();
  const chunks = [];
  let total = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > limit) {
      await reader.cancel().catch(() => {});
      throw Error(label + ' exceeded the ' + Math.round(limit / (1024 * 1024)) + ' MiB response limit.');
    }
    chunks.push(Buffer.from(value));
  }
  return Buffer.concat(chunks).toString('utf8');
}

class RagIntegrations {
  constructor({ context, vscode, view, setApiKey, advisor }) {
    this.context = context;
    this.vscode = vscode;
    this.view = view;
    this.setApiKey = setApiKey;
    this.advisor = advisor;
    this.contentTail = Promise.resolve();
    this.analysisAbort = null;
    this.analysisCancelled = false;
  }

  queueContent(work) {
    const result = this.contentTail.catch(() => {}).then(work);
    this.contentTail = result.catch(() => {});
    return result;
  }

  configuration() { return this.vscode.workspace.getConfiguration('codingagent'); }

  async storedProfiles() {
    const raw = this.context.globalState.get(PROFILES_KEY, undefined);
    if (raw && typeof raw === 'object' && !Array.isArray(raw) && Object.keys(raw).length) return raw;
    const legacy = this.context.globalState.get(LEGACY_PROFILES_KEY, {});
    if (!legacy || typeof legacy !== 'object' || Array.isArray(legacy)) return {};
    const migrated = {};
    for (const [provider, value] of Object.entries(legacy)) {
      if (!PROVIDERS.has(provider) || !value || typeof value !== 'object') continue;
      const id = provider;
      migrated[id] = { ...value, id, name: String(value.collection || provider).slice(0, 120), provider };
    }
    if (Object.keys(migrated).length) await this.context.globalState.update(PROFILES_KEY, migrated);
    return migrated;
  }

  async getAgentToolProfiles({ includeSecrets = false } = {}) {
    const savedProfiles = await this.storedProfiles();
    const config = this.configuration();
    const activeProvider = String(config.get('research.rag.provider', 'qdrant'));
    const activeEndpoint = String(config.get('research.rag.endpoint', '') || '');
    const profiles = [];
    const legacy = activeProvider && activeEndpoint ? {
        id: activeProvider, name: String(config.get('research.rag.collection', activeProvider)),
        provider: activeProvider,
        endpoint: activeEndpoint,
        collection: config.get('research.rag.collection', 'default'),
        namespace: config.get('research.rag.namespace', ''),
        searchMode: config.get('research.rag.searchMode', 'hybrid'),
        topK: config.get('research.rag.topK', 5),
        minScore: config.get('research.rag.minScore', 0),
        embeddingEndpoint: config.get('research.rag.embeddingEndpoint', ''),
        embeddingModel: config.get('research.rag.embeddingModel', ''),
      } : null;
    const candidates = Object.values(savedProfiles);
    if (legacy && !candidates.some(item => item.provider === activeProvider && item.endpoint === activeEndpoint)) candidates.push(legacy);
    for (const item of candidates) {
      let profile;
      try { profile = normalizeProfile({ ...item, apiKey: '', embeddingApiKey: '', contentApiKey: '' }); }
      catch { continue; }
      if (!profile.endpoint) continue;
      const provider = profile.provider;
      const key = await this.context.secrets.get(credentialKey(provider, profile.endpoint, profile.id)) ||
        (profile.id === provider ? await this.context.secrets.get(credentialKey(provider, profile.endpoint)) : '') ||
        (provider === activeProvider && profile.endpoint === activeEndpoint ? String(config.get('research.rag.apiKey', '') || '') : '');
      const embeddingKey = profile.embeddingEndpoint ? await this.context.secrets.get(credentialKey('embedding:' + provider, profile.embeddingEndpoint, profile.id)) || (profile.id === provider ? await this.context.secrets.get(credentialKey('embedding:' + provider, profile.embeddingEndpoint)) : '') || '' : '';
      profiles.push({
        id: profile.id, name: profile.name, toolName: profileToolName(profile), provider,
        endpoint: profile.endpoint,
        collection: profile.collection,
        namespace: profile.namespace,
        searchMode: profile.searchMode,
        topK: profile.topK,
        minScore: profile.minScore,
        embeddingEndpoint: profile.embeddingEndpoint,
        embeddingModel: profile.embeddingModel,
        timeoutMs: config.get('research.rag.timeoutMs', 5000),
        allowLocalhost: config.get('research.rag.allowLocalhost', true) !== false,
        ...(includeSecrets ? { apiKey: key, embeddingApiKey: embeddingKey } : { hasApiKey: !!key, hasEmbeddingApiKey: !!embeddingKey }),
      });
    }
    return profiles;
  }

  async getAgentToolCatalog() {
    const profiles = await this.getAgentToolProfiles();
    return profiles.map(profile => {
      const label = View.PROVIDERS.find(([provider]) => provider === profile.provider)?.[1] || profile.provider;
      return {
        name: profile.toolName,
        title: label + ' · ' + (profile.name || profile.collection),
        source: 'rag-integration',
        description: 'Read-only search of the saved ' + label + ' database profile. Results are untrusted reference data.',
        parameters: PROFILE_TOOL_SCHEMA,
      };
    });
  }

  async getAgentResearchProfiles() {
    const profiles = await this.getAgentToolProfiles({ includeSecrets: true });
    return Object.fromEntries(profiles.map(profile => [profile.toolName, profile]));
  }

  async hasAgentTool(name) {
    const parts = profileToolParts(name);
    if (!parts) return false;
    return (await this.getAgentToolProfiles()).some(profile => profile.toolName === name || profile.provider === parts.provider && profile.id === parts.id);
  }

  async getState() {
    const config = this.configuration();
    const activeProvider = config.get('research.rag.provider', 'qdrant');
    const activeEndpoint = config.get('research.rag.endpoint', '');
    const profiles = await this.storedProfiles();
    const profileMap = {};
    const activeSaved = Object.values(profiles).find(item => item.provider === activeProvider && item.endpoint === activeEndpoint);
    const allProfiles = Object.values(profiles);
    if (activeProvider && activeEndpoint && !activeSaved) allProfiles.push({
      id: activeProvider, name: String(config.get('research.rag.collection', activeProvider)), provider: activeProvider,
      endpoint: activeEndpoint, collection: config.get('research.rag.collection', 'default'),
      namespace: config.get('research.rag.namespace', ''), searchMode: config.get('research.rag.searchMode', 'hybrid'),
      topK: config.get('research.rag.topK', 5), minScore: config.get('research.rag.minScore', 0),
      embeddingEndpoint: config.get('research.rag.embeddingEndpoint', ''), embeddingModel: config.get('research.rag.embeddingModel', ''),
      contentEndpoint: '', contentMode: defaultContentMode(activeProvider),
    });
    for (const item of allProfiles) {
      let merged;
      try { merged = normalizeProfile({ ...item, apiKey: '', embeddingApiKey: '', contentApiKey: '' }); }
      catch { continue; }
      const { id, name, provider } = merged;
      const endpoint = merged.endpoint;
      const isActive = provider === activeProvider && endpoint === activeEndpoint;
      const key = endpoint ? await this.context.secrets.get(credentialKey(provider, endpoint, id)) || (id === provider ? await this.context.secrets.get(credentialKey(provider, endpoint)) : '') : '';
      const legacyKey = isActive && !!config.get('research.rag.apiKey', '');
      profileMap[id] = {
        ...Object.fromEntries(PROFILE_FIELDS.map(field => [field, merged[field] ?? (field === 'collection' ? 'default' : field === 'searchMode' ? 'hybrid' : field === 'topK' ? 5 : field === 'minScore' ? 0 : '')])),
        id, name: name || merged.collection || provider, provider, endpoint,
        contentEndpoint: String(merged.contentEndpoint || ''),
        contentMode: GATEWAY_PROVIDERS.has(provider) ? 'gateway' : ['gateway', 'native'].includes(merged.contentMode) ? merged.contentMode : defaultContentMode(provider),
        hasApiKey: !!key || legacyKey, legacyApiKey: !key && legacyKey,
        hasEmbeddingApiKey: !!(merged.embeddingEndpoint && (await this.context.secrets.get(credentialKey('embedding:' + provider, merged.embeddingEndpoint, id)) || (id === provider ? await this.context.secrets.get(credentialKey('embedding:' + provider, merged.embeddingEndpoint)) : ''))),
        hasContentApiKey: !!((merged.contentEndpoint || endpoint) && (await this.context.secrets.get(credentialKey('content:' + provider, merged.contentEndpoint || endpoint, id)) || (id === provider ? await this.context.secrets.get(credentialKey('content:' + provider, merged.contentEndpoint || endpoint)) : ''))),
      };
    }
    const activeProfile = Object.values(profileMap).find(item => item.provider === activeProvider && item.endpoint === activeEndpoint);
    return {
      activeProvider,
      activeConnectionId: activeProfile?.id || '',
      activeConnectionName: activeProfile?.name || '',
      researchEnabled: config.get('research.enabled', true) !== false,
      ragEnabled: config.get('research.rag.enabled', false) === true,
      profiles: profileMap,
      ingestTargets: this.ingestTargets(profileMap, activeProvider),
      contents: await this.contentTail.catch(() => {}).then(() => this.readContents()),
    };
  }

  ingestTargets(profiles, activeProvider) {
    const saved = this.context.workspaceState?.get(INGEST_TARGETS_KEY, undefined);
    if (Array.isArray(saved)) return [...new Set(saved.filter(id => !!profiles[id]?.endpoint))];
    const active = Object.values(profiles).find(profile => profile.provider === activeProvider && profile.endpoint);
    return active ? [active.id] : [];
  }

  contentWorkspace() {
    const folders = (this.vscode.workspace.workspaceFolders || []).filter(folder => ['file', 'rabbithole-db'].includes(folder.uri?.scheme));
    const folder = folders.length === 1 ? folders[0] : folders.find(item => item.uri?.fsPath === this.vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath);
    if (!folder) throw Error('Open a filesystem workspace to manage RAG source content.');
    return folder;
  }

  contentFile(folder = this.contentWorkspace()) {
    const uri = folder.uri?.toString?.() || folder.uri?.fsPath || folder.name;
    const scope = crypto.createHash('sha256').update(String(uri)).digest('hex');
    const root = this.context.globalStorageUri?.fsPath || this.context.storageUri?.fsPath;
    if (!root) throw Error('VS Code extension storage is unavailable.');
    return path.join(root, 'rag-content', scope + '.json');
  }

  async readContents() {
    let filename;
    try { filename = this.contentFile(); } catch { return []; }
    try {
      const stat = await fs.lstat(filename);
      if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_CONTENT_STORE_BYTES) throw Error('The saved RAG content library is not a regular file or exceeds its size limit. Export and reduce its contents before continuing.');
      const value = JSON.parse(await fs.readFile(filename, 'utf8'));
      if (value?.format !== 'rabbithole-rag-content/v1' || !Array.isArray(value.documents) || value.documents.length > MAX_CONTENTS) throw Error('The saved RAG content library has an invalid format.');
      return value.documents;
    } catch (error) {
      if (error?.code === 'ENOENT') return [];
      throw error;
    }
  }

  async writeContents(documents) {
    if (!Array.isArray(documents) || documents.length > MAX_CONTENTS) throw Error('Keep no more than ' + MAX_CONTENTS + ' RAG source documents in this library.');
    const filename = this.contentFile();
    const folder = path.dirname(filename);
    await fs.mkdir(folder, { recursive: true, mode: 0o700 });
    if (process.platform !== 'win32') await fs.chmod(folder, 0o700);
    const value = JSON.stringify({ format: 'rabbithole-rag-content/v1', updatedAt: new Date().toISOString(), documents });
    if (Buffer.byteLength(value, 'utf8') > MAX_CONTENT_STORE_BYTES) throw Error('The RAG content library exceeds its 8 MiB storage limit. Export and reduce its contents before continuing.');
    const temporary = filename + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
    await fs.writeFile(temporary, value, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    try { await fs.rename(temporary, filename); } catch (error) { await fs.rm(temporary, { force: true }).catch(() => {}); throw error; }
    if (process.platform !== 'win32') await fs.chmod(filename, 0o600);
    return documents;
  }

  async importContents(items) {
    if (!Array.isArray(items) || !items.length || items.length > MAX_CONTENTS) throw Error('Select between 1 and ' + MAX_CONTENTS + ' local text files.');
    const current = await this.readContents();
    const next = [...current];
    for (const item of items) {
      const title = String(item?.title || '').trim().slice(0, 200);
      const content = String(item?.content || '');
      if (!title || !content.trim() || content.length > MAX_CONTENT_CHARS || /\0/.test(content)) throw Error('Each source needs a name and plain text under 200,000 characters.');
      const source = String(item?.source || title).replace(/[\u0000-\u001f\u007f]/g, ' ').trim().slice(0, 2000) || title;
      const originKey = typeof item?.originKey === 'string' && /^[a-f0-9]{64}$/.test(item.originKey) ? item.originKey : '';
      const existing = originKey ? next.findIndex(document => document.originKey === originKey) : -1;
      const now = new Date().toISOString();
      if (existing >= 0) next[existing] = { ...next[existing], title, source, content, revision: next[existing].revision + 1, updatedAt: now };
      else {
        if (next.length >= MAX_CONTENTS) throw Error('This library is full. Export or remove sources before adding more.');
        next.push({ id: crypto.randomUUID(), title, source, ...(originKey ? { originKey } : {}), content, revision: 1, updatedAt: now });
      }
    }
    await this.writeContents(next);
    this.view.post({ kind: 'notice', text: 'Added or refreshed ' + items.length + ' local source file(s). No RAG database has been changed.' });
  }

  async chooseSources() {
    this.contentWorkspace();
    const selected = await this.vscode.window.showOpenDialog({
      title: 'Add files and folders to RAG source content',
      canSelectFiles: true,
      canSelectFolders: true,
      canSelectMany: true,
      openLabel: 'Choose source files or folders',
    });
    if (!selected?.length) return;
    const scan = await RagIngestion.scanSources(selected);
    if (!scan.files.length) throw Error('No supported UTF-8 text files were found. Binary files, symlinks, generated folders and files over 800 KB are skipped.');
    const current = await this.readContents();
    const remaining = Math.max(0, MAX_CONTENTS - current.length);
    const picks = await this.vscode.window.showQuickPick(scan.files.map(file => ({
      label: file.source,
      description: Math.round(file.bytes / 1024) + ' KB · ' + file.extension,
      file,
    })), {
      title: 'Choose source files to stage',
      placeHolder: scan.skipped ? scan.files.length + ' text files found; ' + scan.skipped + ' entries skipped · select up to ' + remaining : 'Select up to ' + remaining + ' source files',
      canPickMany: true,
      ignoreFocusOut: true,
    });
    if (!picks?.length) return;
    const knownOrigins = new Set(current.map(document => document.originKey).filter(Boolean));
    const additions = picks.filter(item => !knownOrigins.has(item.file.originKey)).length;
    if (additions > remaining) throw Error('The local RAG source library has room for ' + remaining + ' new files. Remove or export sources before adding more.');
    const bytes = picks.reduce((sum, item) => sum + item.file.bytes, 0);
    if (bytes > MAX_CONTENT_STORE_BYTES) throw Error('Selected files exceed the 8 MiB local source library limit. Choose a smaller set.');
    const documents = [];
    for (const item of picks) documents.push(await RagIngestion.readSourceFile(item.file));
    await this.importContents(documents);
  }

  async setIngestTargets(raw) {
    if (!Array.isArray(raw) || raw.length > 200) throw Error('Choose up to 200 configured RAG connections.');
    const selected = [...new Set(raw)];
    const state = await this.getState();
    if (selected.some(id => !state.profiles[id]?.endpoint)) throw Error('Save each RAG database profile before selecting it as an ingestion target.');
    await this.context.workspaceState?.update(INGEST_TARGETS_KEY, selected);
    this.view.post({ kind: 'notice', text: selected.length ? 'Selected ' + selected.length + ' RAG ingestion target(s).' : 'No RAG ingestion targets selected.' });
  }

  async proposeChunking(message) {
    if (this.analysisAbort) throw Error('A chunking proposal is already running.');
    if (typeof this.advisor !== 'function') throw Error('Coding Agent chunking advice is unavailable. Configure a text model first.');
    const documents = await this.readContents();
    if (!documents.length) throw Error('Add files or folders before asking the Coding Agent for a chunking proposal.');
    const chunks = RagIngestion.proposalBatches(documents);
    const fileNames = documents.slice(0, 8).map(document => document.source || document.title).join(', ');
    const remainingFiles = documents.length > 8 ? ' and ' + (documents.length - 8) + ' more' : '';
    const detail = message.relayWorker === true
      ? 'File names and relative paths (' + fileNames + remainingFiles + ') and bounded excerpts will be sent to the configured local Suite relay. It will save one read-only, no-tools Coding Agent session per worker batch in relay session history. No file, command or database tools are enabled.'
      : 'File names and relative paths (' + fileNames + remainingFiles + ') and bounded excerpts will be sent to the configured Coding Agent model. The request has no file, command or database tools and will not index content.';
    const confirmation = await this.vscode.window.showWarningMessage('Ask the Coding Agent to propose RAG chunking for ' + documents.length + ' source file(s)?', { modal: true, detail }, 'Analyze sources');
    if (confirmation !== 'Analyze sources') { this.view.post({ kind: 'proposalCancelled' }); return; }
    const abort = new AbortController();
    this.analysisAbort = abort;
    this.analysisCancelled = false;
    const signal = message.signal ? AbortSignal.any([abort.signal, message.signal]) : abort.signal;
    const proposalsByBatch = Array(chunks.length);
    const concurrency = Math.min(message.relayWorker === true ? RagIngestion.MAX_RELAY_WORKERS : 2, chunks.length);
    try {
      let next = 0;
      let failure = null;
      const runWorker = async () => {
        while (!failure && !signal.aborted) {
          const index = next++;
          if (index >= chunks.length) return;
          const batch = chunks[index];
          this.view.post({ kind: 'proposalProgress', text: (message.relayWorker === true ? 'Running relay Coding Agent worker ' : 'Analyzing source group ') + (index + 1) + ' of ' + chunks.length + '…' });
          try {
            const payload = batch.map(({ document, sample }) => ({ ...document, sample: sample.text, omittedCharacters: sample.omittedCharacters }));
            const result = await this.advisor({ documents: payload, relayWorker: message.relayWorker === true, signal, batchIndex: index, batchCount: chunks.length });
            proposalsByBatch[index] = RagIngestion.normalizeProposals(result, batch.map(item => item.document), message.options || {});
          } catch (error) {
            if (!failure) failure = error;
            abort.abort();
            return;
          }
        }
      };
      await Promise.all(Array.from({ length: concurrency }, runWorker));
      if (failure) throw failure;
      if (signal.aborted) throw Error('Chunking analysis was cancelled.');
      const proposals = proposalsByBatch.flat();
      this.view.post({ kind: 'chunkProposal', proposals, relayWorker: message.relayWorker === true });
    } catch (error) {
      if (this.analysisCancelled || message.signal?.aborted) { this.view.post({ kind: 'proposalCancelled' }); return; }
      throw error;
    } finally {
      if (this.analysisAbort === abort) { this.analysisAbort = null; this.analysisCancelled = false; }
    }
  }

  cancelChunkingProposal() {
    if (!this.analysisAbort) return false;
    this.analysisCancelled = true;
    this.analysisAbort.abort();
    return true;
  }

  chunkPlans(raw, documents) {
    const byId = new Map(documents.map(document => [document.id, document]));
    const result = new Map();
    if (!Array.isArray(raw)) return result;
    for (const item of raw.slice(0, MAX_CONTENTS)) {
      if (!item || typeof item !== 'object') continue;
      const document = byId.get(String(item.sourceId || ''));
      if (!document || item.revision !== document.revision || !['markdown', 'code', 'paragraph', 'fixed'].includes(item.strategy)) continue;
      const chunkSize = Math.max(256, Math.min(8000, Math.round(Number(item.chunkSize) || 1500)));
      const overlap = Math.max(0, Math.min(Math.floor(chunkSize / 2), Math.round(Number(item.overlap) || 0)));
      result.set(document.id, { strategy: item.strategy, chunkSize, overlap, rationale: String(item.rationale || '').slice(0, 600) });
    }
    return result;
  }

  async previewChunks(message) {
    const documents = await this.readContents();
    if (!documents.length) throw Error('Add local source content to preview chunks.');
    const options = message.options || {};
    const chunkSize = Math.max(256, Math.min(8000, Math.round(Number(options.chunkSize) || 1500)));
    const overlap = Math.max(0, Math.min(Math.floor(chunkSize / 2), Math.round(Number(options.overlap) || 0)));
    const plans = this.chunkPlans(options.plans, documents);
    const preview = [];
    for (const document of documents) {
      const plan = plans.get(document.id) || { strategy: 'fixed', chunkSize, overlap };
      const adapted = RagIngestion.chunkDocument(document, plan, { chunkSize, overlap });
      adapted.chunks.slice(0, 3).forEach((text, index) => preview.push({ title: document.title, index, count: adapted.chunks.length, strategy: adapted.strategy, text }));
      if (preview.length >= 12) break;
    }
    this.view.post({ kind: 'chunkPreview', preview });
  }

  async saveContent(item) {
    const id = String(item?.id || '');
    const title = String(item?.title || '').trim().slice(0, 200);
    const content = String(item?.content || '');
    if (!/^[a-f0-9-]{36}$/.test(id) || !title || !content.trim() || content.length > MAX_CONTENT_CHARS || /\0/.test(content)) throw Error('RAG source is invalid or exceeds the content limit.');
    const documents = await this.readContents();
    const index = documents.findIndex(document => document.id === id);
    if (index < 0 || documents[index].revision !== item.revision) throw Error('This RAG source changed. Refresh the content list before saving it.');
    documents[index] = { ...documents[index], title, content, revision: documents[index].revision + 1, updatedAt: new Date().toISOString() };
    await this.writeContents(documents);
  }

  async contentProfile(connectionRef) {
    const connectionId = String(connectionRef || '');
    const profiles = await this.storedProfiles();
    const config = this.configuration();
    let saved = profiles[connectionId] || null;
    if (!saved && PROVIDERS.has(connectionId)) saved = Object.values(profiles).find(item => item.provider === connectionId) || null;
    const activeProvider = config.get('research.rag.provider', 'qdrant');
    const activeEndpoint = config.get('research.rag.endpoint', '');
    const active = saved ? saved.provider === activeProvider && saved.endpoint === activeEndpoint : activeProvider === connectionId;
    const provider = saved?.provider || connectionId;
    if (!PROVIDERS.has(provider)) throw Error('Choose a saved RAG connection.');
    const legacy = active ? {
      endpoint: config.get('research.rag.endpoint', ''),
      collection: config.get('research.rag.collection', 'default'),
      namespace: config.get('research.rag.namespace', ''),
      searchMode: config.get('research.rag.searchMode', 'hybrid'),
      topK: config.get('research.rag.topK', 5),
      minScore: config.get('research.rag.minScore', 0),
      embeddingEndpoint: config.get('research.rag.embeddingEndpoint', ''),
      embeddingModel: config.get('research.rag.embeddingModel', ''),
    } : {};
    const profile = normalizeProfile({ ...(saved ? {} : legacy), ...(saved || {}), id: saved?.id || provider, name: saved?.name || provider, provider, apiKey: '' });
    if (!profile.contentEndpoint) profile.contentEndpoint = profile.endpoint;
    const contentMode = GATEWAY_PROVIDERS.has(provider) ? 'gateway' : saved?.contentMode === 'gateway' || saved?.contentMode === 'native' ? saved.contentMode : defaultContentMode(provider);
    profile.contentMode = contentMode;
    const legacyKey = active && profile.endpoint === activeEndpoint ? config.get('research.rag.apiKey', '') : '';
    const apiKey = (profile.endpoint ? await this.context.secrets.get(credentialKey(provider, profile.endpoint, profile.id)) || (profile.id === provider ? await this.context.secrets.get(credentialKey(provider, profile.endpoint)) : '') : '') || legacyKey || '';
    const embeddingApiKey = profile.embeddingEndpoint ? await this.context.secrets.get(credentialKey('embedding:' + provider, profile.embeddingEndpoint, profile.id)) || (profile.id === provider ? await this.context.secrets.get(credentialKey('embedding:' + provider, profile.embeddingEndpoint)) : '') : ''; 
    const contentApiKey = profile.contentEndpoint ? await this.context.secrets.get(credentialKey('content:' + provider, profile.contentEndpoint, profile.id)) || (profile.id === provider ? await this.context.secrets.get(credentialKey('content:' + provider, profile.contentEndpoint)) : '') : ''; 
    return { profile, apiKey, embeddingApiKey: embeddingApiKey || '', contentApiKey: contentApiKey || '' };
  }

  async listRemoteContent(provider, cursor = '', limit = ContentAdapters.PAGE_LIMIT) {
    const { profile, apiKey, contentApiKey } = await this.contentProfile(provider);
    const pageLimit = Math.max(1, Math.min(ContentAdapters.MAX_PAGE_LIMIT, Math.round(Number(limit) || ContentAdapters.PAGE_LIMIT)));
    const page = await ContentAdapters.listRecords(profile, contentApiKey || apiKey, { cursor, limit: pageLimit });
    this.view.post({ kind: 'remoteRecords', provider, connectionId: profile.id, endpoint: profile.endpoint, contentEndpoint: profile.contentEndpoint, collection: profile.collection, namespace: profile.namespace, contentMode: profile.contentMode, limit: pageLimit, records: page.records, nextCursor: page.nextCursor, append: !!cursor });
  }

  async embeddingVectors(profile, apiKey, texts) {
    if (!profile.embeddingEndpoint) return null;
    const headers = { 'content-type': 'application/json', accept: 'application/json' };
    if (apiKey) headers.authorization = 'Bearer ' + apiKey;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 30000);
    try {
      const response = await fetch(profile.embeddingEndpoint, {
        method: 'POST', headers, redirect: 'error', signal: controller.signal,
        body: JSON.stringify({ input: texts, ...(profile.embeddingModel ? { model: profile.embeddingModel } : {}) }),
      });
      const body = await readLimitedResponse(response, 4 * 1024 * 1024, 'The embedding service response');
      if (!response.ok) throw Error('The embedding service returned HTTP ' + response.status + '. Check its endpoint, credentials and model.');
      let data;
      try { data = JSON.parse(body); } catch { throw Error('The embedding service returned invalid JSON.'); }
      const entries = Array.isArray(data.data) ? data.data : null;
      const vectors = entries
        ? entries.some(item => Number.isInteger(item?.index))
          ? [...entries].sort((a, b) => a.index - b.index).map(item => item?.embedding)
          : entries.map(item => item?.embedding)
        : Array.isArray(data.embeddings) ? data.embeddings : Array.isArray(data.embedding) ? [data.embedding] : [];
      if (vectors.length !== texts.length || vectors.some(vector => !Array.isArray(vector) || !vector.length || vector.length > 65536 || vector.some(value => !Number.isFinite(value)))) throw Error('The embedding service did not return one valid numeric vector per text chunk.');
      const dimensions = vectors[0].length;
      if (vectors.some(vector => vector.length !== dimensions)) throw Error('The embedding service returned vectors with inconsistent dimensions.');
      return vectors;
    } catch (error) {
      if (controller.signal.aborted) throw Error('The embedding service request timed out.');
      if (error?.name === 'TypeError') throw Error('Could not reach the embedding service. Check the endpoint and network connection.');
      throw error;
    } finally { clearTimeout(timer); }
  }

  async upsertRemoteRecord(message) {
    const connectionId = String(message.provider || '');
    const { profile, apiKey, embeddingApiKey, contentApiKey } = await this.contentProfile(connectionId);
    const record = message.record || {};
    const text = String(record.text || '');
    const title = String(record.title || '').trim().slice(0, 200);
    const source = String(record.source || '').trim().slice(0, 2000);
    if (!text.trim() || text.length > MAX_CONTENT_CHARS || /\0/.test(text)) throw Error('Remote content must be nonempty plain text under 200,000 characters.');
    if (!title) throw Error('Add a title before saving the remote record.');
    const newId = profile.provider === 'milvus' ? String(crypto.randomInt(1, 0x7fffffffffff)) : crypto.randomUUID();
    const item = { id: String(record.id || newId), title, source, text, metadata: { ...(record.metadata || {}) } };
    const vectors = await this.embeddingVectors(profile, embeddingApiKey || apiKey, [text]);
    if (vectors) item.vector = vectors[0];
    await ContentAdapters.upsertRecords(profile, contentApiKey || apiKey, [item]);
    this.view.post({ kind: 'notice', text: 'Saved remote RAG record ' + item.id + '.' });
    await this.listRemoteContent(connectionId, '', message.limit);
  }

  async deleteRemoteRecord(message) {
    const connectionId = String(message.provider || '');
    const { profile, apiKey, contentApiKey } = await this.contentProfile(connectionId);
    const id = String(message.id || '');
    const label = String(message.title || id).replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 200);
    const confirm = await this.vscode.window.showWarningMessage('Delete “' + label + '” from ' + profile.provider + ' / ' + profile.collection + '?', { modal: true, detail: 'This permanently deletes the provider record. The local staged source copy is unchanged.' }, 'Delete remote record');
    if (confirm !== 'Delete remote record') { this.view.post({ kind: 'remoteCancelled' }); return; }
    await ContentAdapters.deleteRecords(profile, contentApiKey || apiKey, [id]);
    this.view.post({ kind: 'notice', text: 'Deleted remote RAG record ' + id + '.' });
    await this.listRemoteContent(connectionId, '', message.limit);
  }

  async forgetEmbeddingApiKey(provider) {
    const { profile } = await this.contentProfile(provider);
    provider = profile.provider;
    const endpoint = String(profile.embeddingEndpoint || '');
    const confirm = await this.vscode.window.showWarningMessage('Remove the saved embedding API key?', { modal: true, detail: 'Provider-side content writes may stop working until an embedding key is saved again.' }, 'Remove embedding key');
    if (confirm !== 'Remove embedding key') return;
    if (endpoint) {
      const key = credentialKey('embedding:' + provider, endpoint, profile.id);
      await this.context.secrets.delete(key);
      const known = new Set(this.context.globalState.get(SECRET_KEYS, []) || []);
      known.delete(key);
      await this.context.globalState.update(SECRET_KEYS, [...known]);
    }
    this.view.post({ kind: 'notice', text: 'Removed the saved embedding API key.' });
  }

  async forgetContentApiKey(provider) {
    const { profile: connection } = await this.contentProfile(provider);
    provider = connection.provider;
    const profile = connection;
    const endpoint = String(profile.contentEndpoint || profile.endpoint || '');
    const confirm = await this.vscode.window.showWarningMessage('Remove the saved content management API key?', { modal: true, detail: 'Provider record browsing and writes may stop working until a new key is saved.' }, 'Remove content key');
    if (confirm !== 'Remove content key') return;
    if (endpoint) {
      const key = credentialKey('content:' + provider, endpoint, profile.id);
      await this.context.secrets.delete(key);
      const known = new Set(this.context.globalState.get(SECRET_KEYS, []) || []);
      known.delete(key);
      await this.context.globalState.update(SECRET_KEYS, [...known]);
    }
    this.view.post({ kind: 'notice', text: 'Removed the saved content management API key.' });
  }

  async writeStagedContents(message) {
    const documents = await this.readContents();
    if (!documents.length) throw Error('Add or import source content before indexing it.');
    const rawTargets = Array.isArray(message.providers) ? message.providers : [message.provider];
    const targets = [...new Set(rawTargets.filter(provider => typeof provider === 'string'))];
    if (!targets.length || targets.length > 200) throw Error('Select one or more supported RAG database targets.');
    const targetProfiles = [];
    for (const provider of targets) targetProfiles.push(await this.contentProfile(provider));
    const options = message.options || {};
    const chunkSize = Math.max(256, Math.min(8000, Math.round(Number(options.chunkSize) || 1500)));
    const overlap = Math.max(0, Math.min(Math.floor(chunkSize / 2), Math.round(Number(options.overlap) || 0)));
    const plans = this.chunkPlans(options.plans, documents);
    const adaptedDocuments = [];
    for (const document of documents) {
      const adapted = RagIngestion.chunkDocument(document, plans.get(document.id) || { strategy: 'fixed', chunkSize, overlap }, { chunkSize, overlap });
      adaptedDocuments.push({ document, ...adapted });
    }
    const chunkCount = adaptedDocuments.reduce((sum, item) => sum + item.chunks.length, 0);
    if (!chunkCount) throw Error('The source library contains no nonempty chunks.');
    if (chunkCount > 5000) throw Error('Indexing would create more than 5,000 remote chunks per database. Reduce the source library or increase chunk size.');
    for (const { profile } of targetProfiles) {
      if (profile.contentMode === 'native' && ['qdrant', 'pinecone', 'chroma', 'milvus'].includes(profile.provider) && !profile.embeddingEndpoint) throw Error(profile.provider[0].toUpperCase() + profile.provider.slice(1) + ' writes need an OpenAI-compatible embedding endpoint. Add one before indexing adapted sources.');
    }
    const destinations = targetProfiles.map(({ profile }) => profile.provider + ' / ' + profile.collection);
    const sourceSummary = adaptedDocuments.slice(0, 12).map(item => item.document.title + ': ' + item.chunks.length + ' chunks (' + item.strategy + ', ' + item.chunkSize + ' chars, ' + item.overlap + ' overlap)').join('; ');
    const omittedSources = adaptedDocuments.length > 12 ? ' Plus ' + (adaptedDocuments.length - 12) + ' more source(s).' : '';
    const confirm = await this.vscode.window.showWarningMessage('Index ' + chunkCount + ' adapted chunks into ' + destinations.length + ' RAG database' + (destinations.length === 1 ? '' : 's') + '?', { modal: true, detail: 'Sources: ' + sourceSummary + omittedSources + ' Destinations: ' + destinations.join(', ') + '. Existing records with these stable chunk IDs will be replaced. Obsolete chunk IDs remain and may be removed from the provider-record list. Writes are explicit and sequential; a later failure will not roll back earlier databases.' }, 'Index chunks');
    if (confirm !== 'Index chunks') { this.view.post({ kind: 'remoteCancelled' }); return; }
    const completedTargets = [];
    try {
      for (const target of targetProfiles) {
        const { profile, apiKey, embeddingApiKey, contentApiKey } = target;
        const records = [];
        for (const item of adaptedDocuments) {
          item.chunks.forEach((text, index) => {
            const document = item.document;
            const digest = crypto.createHash('sha256').update([profile.id, profile.provider, profile.collection, document.id, index].join('\0')).digest('hex');
            const id = profile.provider === 'milvus' ? String(parseInt(digest.slice(0, 13), 16)) : (profile.provider === 'weaviate'
              ? digest.slice(0, 8) + '-' + digest.slice(8, 12) + '-5' + digest.slice(13, 16) + '-a' + digest.slice(17, 20) + '-' + digest.slice(20, 32)
              : digest.slice(0, 8) + '-' + digest.slice(8, 12) + '-5' + digest.slice(13, 16) + '-a' + digest.slice(17, 20) + '-' + digest.slice(20, 32));
            records.push({ id, title: document.title, source: document.source, text, metadata: { sourceId: document.id, chunkIndex: index, chunkCount: item.chunks.length, chunkStrategy: item.strategy, chunkSize: item.chunkSize, chunkOverlap: item.overlap } });
          });
        }
        let completed = 0;
        for (let offset = 0; offset < records.length; offset += 100) {
          const batch = records.slice(offset, offset + 100);
          if (profile.embeddingEndpoint) {
            for (let index = 0; index < batch.length; index += 16) {
              const vectorBatch = batch.slice(index, index + 16);
              const vectors = await this.embeddingVectors(profile, embeddingApiKey || apiKey, vectorBatch.map(item => item.text));
              if (vectors) vectorBatch.forEach((item, vectorIndex) => { item.vector = vectors[vectorIndex]; });
            }
          }
          await ContentAdapters.upsertRecords(profile, contentApiKey || apiKey, batch);
          completed += batch.length;
          this.view.post({ kind: 'contentProgress', text: 'Wrote ' + completed + ' of ' + records.length + ' chunks to ' + profile.provider + ' / ' + profile.collection + '…' });
        }
        completedTargets.push(profile.provider + ' / ' + profile.collection);
      }
    } catch (error) {
      const completed = completedTargets.length ? ' Earlier destinations completed: ' + completedTargets.join(', ') + '.' : '';
      throw Error(String(error?.message || error) + completed + ' No other destination was retried.');
    }
    this.view.post({ kind: 'notice', text: 'Indexed ' + chunkCount + ' adapted chunks into ' + completedTargets.join(', ') + '.' });
  }

  async deleteContent(id) {
    const documents = await this.readContents();
    const document = documents.find(item => item.id === id);
    if (!document) return;
    const confirm = await this.vscode.window.showWarningMessage('Remove the local RAG source “' + document.title + '”?', { modal: true, detail: 'This removes the source copy from RabbitHole’s local content library. It does not delete anything from the connected RAG database.' }, 'Remove source');
    if (confirm !== 'Remove source') return;
    await this.writeContents(documents.filter(item => item.id !== id));
  }

  async exportContents(options = {}) {
    await this.contentTail.catch(() => {});
    const documents = await this.readContents();
    if (!documents.length) throw Error('Add local source content before exporting an ingest bundle.');
    const chunkSize = Math.max(256, Math.min(8000, Math.round(Number(options.chunkSize) || 1500)));
    const overlap = Math.max(0, Math.min(Math.floor(chunkSize / 2), Math.round(Number(options.overlap) || 0)));
    const plans = this.chunkPlans(options.plans, documents);
    const records = [];
    for (const document of documents) {
      const adapted = RagIngestion.chunkDocument(document, plans.get(document.id) || { strategy: 'fixed', chunkSize, overlap }, { chunkSize, overlap });
      adapted.chunks.forEach((content, index) => records.push({ id: document.id + ':' + index, text: content, metadata: { title: document.title, source: document.source, sourceId: document.id, chunkIndex: index, chunkCount: adapted.chunks.length, chunkStrategy: adapted.strategy, chunkSize: adapted.chunkSize, chunkOverlap: adapted.overlap } }));
    }
    const config = this.configuration();
    const selected = options.provider ? await this.contentProfile(options.provider).catch(() => null) : null;
    const provider = selected?.profile.provider || config.get('research.rag.provider', 'qdrant');
    const collection = String(options.collection || selected?.profile.collection || config.get('research.rag.collection', 'default')).trim().slice(0, 200) || 'default';
    const file = await this.vscode.window.showSaveDialog({ title: 'Export adapted RAG content', defaultUri: this.vscode.Uri.file(path.join(this.vscode.workspace.workspaceFolders?.[0]?.uri?.fsPath || '', 'rag-content.jsonl')), filters: { 'JSON Lines': ['jsonl'] } });
    if (!file) return;
    const body = records.map(record => JSON.stringify({ format: 'rag-content/v1', provider, collection, ...record })).join('\n') + '\n';
    await this.vscode.workspace.fs.writeFile(file, Buffer.from(body, 'utf8'));
    this.view.post({ kind: 'notice', text: 'Exported ' + records.length + ' adapted chunks. This bundle has not been uploaded to the RAG provider.' });
  }

  async saveProfile(raw) {
    const profile = normalizeProfile({ ...raw, id: raw.id || raw.provider, name: raw.name || raw.collection || raw.provider });
    const profiles = await this.storedProfiles();
    const key = credentialKey(profile.provider, profile.endpoint, profile.id);
    const embeddingKey = profile.embeddingEndpoint ? credentialKey('embedding:' + profile.provider, profile.embeddingEndpoint, profile.id) : '';
    const contentKey = credentialKey('content:' + profile.provider, profile.contentEndpoint || profile.endpoint, profile.id);
    const existing = await this.context.secrets.get(key) || (profile.id === profile.provider ? await this.context.secrets.get(credentialKey(profile.provider, profile.endpoint)) : '');
    const existingEmbeddingKey = embeddingKey ? await this.context.secrets.get(embeddingKey) || (profile.id === profile.provider ? await this.context.secrets.get(credentialKey('embedding:' + profile.provider, profile.embeddingEndpoint)) : '') : '';
    const existingContentKey = await this.context.secrets.get(contentKey) || (profile.id === profile.provider ? await this.context.secrets.get(credentialKey('content:' + profile.provider, profile.contentEndpoint || profile.endpoint)) : '');
    const config = this.configuration();
    const legacyKey = config.get('research.rag.provider', '') === profile.provider && config.get('research.rag.endpoint', '') === profile.endpoint
      ? config.get('research.rag.apiKey', '') : '';
    const apiKey = profile.apiKey || existing || legacyKey || '';
    const embeddingApiKey = profile.embeddingApiKey || existingEmbeddingKey || '';
    const contentApiKey = profile.contentApiKey || existingContentKey || '';
    delete profile.apiKey;
    delete profile.embeddingApiKey;
    delete profile.contentApiKey;
    profiles[profile.id] = profile;
    await this.context.globalState.update(PROFILES_KEY, profiles);
    if (apiKey) await this.storeCredential(key, apiKey);
    if (embeddingApiKey && embeddingKey) await this.storeCredential(embeddingKey, embeddingApiKey);
    if (contentApiKey) await this.storeCredential(contentKey, contentApiKey);
    if (config.get('research.rag.provider', '') === raw.provider && config.get('research.rag.endpoint', '') === profile.endpoint) {
      this.setApiKey(apiKey);
      if (config.get('research.rag.apiKey', '')) await config.update('research.rag.apiKey', '', this.vscode.ConfigurationTarget.Global);
    }
    this.view.post({ kind: 'notice', text: 'Saved ' + profile.name + ' (' + profile.provider + '). Credentials stay in VS Code SecretStorage.' });
  }

  async activateProfile(raw) {
    await this.saveProfile(raw);
    const profile = normalizeProfile({ ...raw, id: raw.id || raw.provider, name: raw.name || raw.collection || raw.provider, apiKey: '' });
    const config = this.configuration();
    const oldProvider = config.get('research.rag.provider', '');
    const oldEndpoint = config.get('research.rag.endpoint', '');
    const legacyKey = config.get('research.rag.apiKey', '');
    if (legacyKey && oldProvider && oldEndpoint) {
      const current = await this.storedProfiles();
      const oldProfile = Object.values(current).find(item => item.provider === oldProvider && item.endpoint === oldEndpoint);
      await this.storeCredential(credentialKey(oldProvider, oldEndpoint, oldProfile?.id || oldProvider), legacyKey);
    }
    const values = { provider: profile.provider, ...Object.fromEntries(PROFILE_FIELDS.filter(field => field !== 'endpoint' || profile.endpoint).map(field => [field, profile[field]])), endpoint: profile.endpoint };
    for (const [field, value] of Object.entries(values)) await config.update('research.rag.' + field, value, this.vscode.ConfigurationTarget.Global);
    if (legacyKey) await config.update('research.rag.apiKey', '', this.vscode.ConfigurationTarget.Global);
    await config.update('research.enabled', true, this.vscode.ConfigurationTarget.Global);
    await config.update('research.rag.enabled', true, this.vscode.ConfigurationTarget.Global);
    this.setApiKey(await this.context.secrets.get(credentialKey(profile.provider, profile.endpoint, profile.id)) || (profile.id === profile.provider ? await this.context.secrets.get(credentialKey(profile.provider, profile.endpoint)) : '') || '');
    this.view.post({ kind: 'notice', text: 'Activated ' + profile.name + ' (' + profile.provider + '). The agent can use its connection-specific search tool during approved runs.' });
  }

  async storeCredential(key, value) {
    await this.context.secrets.store(key, value);
    const known = new Set(this.context.globalState.get(SECRET_KEYS, []) || []);
    known.add(key);
    await this.context.globalState.update(SECRET_KEYS, [...known]);
  }

  async getActiveApiKey() {
    const config = this.configuration();
    const provider = config.get('research.rag.provider', 'qdrant');
    const endpoint = config.get('research.rag.endpoint', '');
    const saved = Object.values(await this.storedProfiles()).find(item => item.provider === provider && item.endpoint === endpoint);
    const id = saved?.id || provider;
    const stored = endpoint ? await this.context.secrets.get(credentialKey(provider, endpoint, id)) || (id === provider ? await this.context.secrets.get(credentialKey(provider, endpoint)) : '') : '';
    return stored || config.get('research.rag.apiKey', '') || '';
  }

  async forgetApiKey(provider) {
    const { profile: connection } = await this.contentProfile(provider);
    provider = connection.provider;
    const profiles = await this.storedProfiles();
    const profile = profiles[connection.id] || connection;
    const config = this.configuration();
    const endpoint = profile.endpoint || (config.get('research.rag.provider', '') === provider ? config.get('research.rag.endpoint', '') : '');
    const confirm = await this.vscode.window.showWarningMessage('Remove the saved ' + provider + ' API key?', { modal: true, detail: 'RAG search for this provider may stop working until a new key is saved.' }, 'Remove key');
    if (confirm !== 'Remove key') return;
    if (endpoint) {
      const key = credentialKey(provider, endpoint, profile.id);
      await this.context.secrets.delete(key);
      const known = new Set(this.context.globalState.get(SECRET_KEYS, []) || []);
      known.delete(key);
      await this.context.globalState.update(SECRET_KEYS, [...known]);
    }
    if (config.get('research.rag.provider', '') === provider) {
      await config.update('research.rag.apiKey', '', this.vscode.ConfigurationTarget.Global);
      this.setApiKey('');
    }
    this.view.post({ kind: 'notice', text: 'Removed the saved ' + provider + ' API key.' });
  }

  async setToolEnabled(enabled) {
    const config = this.configuration();
    if (enabled) {
      const endpoint = String(config.get('research.rag.endpoint', '') || '').trim();
      if (!endpoint) throw Error('Configure and activate a RAG provider before enabling rag_search.');
      await config.update('research.enabled', true, this.vscode.ConfigurationTarget.Global);
    }
    await config.update('research.rag.enabled', enabled === true, this.vscode.ConfigurationTarget.Global);
    this.view.post({ kind: 'notice', text: enabled ? 'RAG search is enabled.' : 'RAG search is disabled.' });
  }

  async handleMessage(message) {
    if (message?.kind === 'saveProfile') return this.saveProfile(message.profile);
    if (message?.kind === 'activateProfile') return this.activateProfile(message.profile);
    if (message?.kind === 'setToolEnabled') return this.setToolEnabled(message.enabled);
    if (message?.kind === 'forgetApiKey') return this.forgetApiKey(message.provider);
    if (message?.kind === 'forgetEmbeddingApiKey') return this.forgetEmbeddingApiKey(message.provider);
    if (message?.kind === 'forgetContentApiKey') return this.forgetContentApiKey(message.provider);
    if (message?.kind === 'importContents') return this.queueContent(() => this.importContents(message.documents));
    if (message?.kind === 'chooseSources') return this.queueContent(() => this.chooseSources());
    if (message?.kind === 'setIngestTargets') return this.setIngestTargets(message.providers);
    if (message?.kind === 'proposeChunking') return this.proposeChunking(message);
    if (message?.kind === 'cancelChunkingProposal') return this.cancelChunkingProposal();
    if (message?.kind === 'previewChunks') return this.previewChunks(message);
    if (message?.kind === 'saveContent') return this.queueContent(() => this.saveContent(message.document));
    if (message?.kind === 'deleteContent') return this.queueContent(() => this.deleteContent(String(message.id || '')));
    if (message?.kind === 'exportContents') return this.exportContents(message.options);
    if (message?.kind === 'listRemoteContent') return this.listRemoteContent(String(message.provider || ''), String(message.cursor || ''), message.limit);
    if (message?.kind === 'upsertRemoteRecord') return this.upsertRemoteRecord(message);
    if (message?.kind === 'deleteRemoteRecord') return this.deleteRemoteRecord(message);
    if (message?.kind === 'writeStagedContents') return this.writeStagedContents(message);
    if (message?.kind === 'openSettings') return this.vscode.commands.executeCommand('workbench.action.openSettings', 'codingagent.research.rag');
    if (message?.kind === 'refresh') return this.view.refresh();
  }
}

module.exports = { RagIntegrations, PROVIDERS, PROFILE_FIELDS, PROFILE_TOOL_NAMES: LEGACY_PROFILE_TOOL_NAMES, isProfileToolName, profileToolName, profileToolParts, PROFILE_TOOL_SCHEMA, normalizeProfile, safeEndpoint, credentialKey, chunkText };
