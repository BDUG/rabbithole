'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');

const FILE_CHUNK_BYTES = 768 * 1024;
const MAX_FILE_BYTES = 64 * 1024 * 1024;
const MAX_FILES = 100000;
const IGNORED_ROOTS = new Set(['.git', '.codingagentlib', '.codingagentlib-rust']);
const digest = value => crypto.createHash('sha256').update(value).digest('hex');
const canonicalJson = value => JSON.stringify(value, (key, item) => item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map(name => [name, item[name]])) : item);

function safeRelative(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes(':') || value.includes('\0')) throw Error('Invalid workspace file path.');
  const parts = value.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || IGNORED_ROOTS.has(part))) throw Error('Workspace file path is outside the shared source tree.');
  return parts.join('/');
}

function heads(records) {
  const parents = new Set(records.flatMap(record => [record.parentRevision, ...(Array.isArray(record.payload?.resolves) ? record.payload.resolves : [])]).filter(Boolean));
  return records.filter(record => !parents.has(record.revision));
}

async function mapLimit(values, concurrency, callback) {
  const results = new Array(values.length); let cursor = 0;
  await Promise.all(Array.from({ length: Math.min(concurrency, values.length) }, async () => {
    for (;;) { const index = cursor++; if (index >= values.length) return; results[index] = await callback(values[index], index); }
  }));
  return results;
}

class WorkspaceSync {
  constructor({ root, store, actorId, state, stateId = '', pathPrefix = '', ignoredPaths = [], includePaths = null, pathAliases = {}, onStatus = () => {} }) {
    this.root = path.resolve(root);
    this.store = store;
    this.actorId = actorId;
    this.pathPrefix = pathPrefix ? safeRelative(pathPrefix) : '';
    this.ignoredPaths = new Set(ignoredPaths.map(safeRelative));
    this.includePaths = includePaths ? new Set(includePaths.map(safeRelative)) : null;
    this.pathAliases = new Map(Object.entries(pathAliases).map(([local, remote]) => [safeRelative(local), safeRelative(remote)]));
    this.aliasesToLocal = new Map([...this.pathAliases].map(([local, remote]) => [remote, local]));
    if (this.aliasesToLocal.size !== this.pathAliases.size) throw Error('Workspace sync path aliases must be unique.');
    this.state = state;
    this.onStatus = onStatus;
    const storeScope = this.store?.config ? JSON.stringify([
      this.store.config.provider, this.store.config.endpoint, this.store.config.collection,
      ...(this.store.config.provider === 'surrealdb' ? [this.store.config.namespace, this.store.config.database] : []),
      this.store.config.tenantId, this.store.config.workspaceId,
    ]) : 'local';
    this.stateKey = 'codingagent.sharedStore.files:' + digest([this.root, stateId, storeScope].join('\0'));
    this.base = state?.get?.(this.stateKey) || {};
    this.queue = Promise.resolve();
    this.closed = false;
    this.ownWrites = new Map();
    this.pathCaptures = new Map();
    this.captureTimer = null;
    this.inFlightCaptures = new Set();
    this.closing = false;
    this.changeSetCache = new Map();
  }

  remotePath(relative) { const safe = safeRelative(relative), mapped = this.pathAliases.get(safe) || safe; return this.pathPrefix ? this.pathPrefix + '/' + mapped : mapped; }
  ignored(relative) { const safe = safeRelative(relative); return this.ignoredPaths.has(safe) || /(?:\.tmp|\.sharedtmp|\.lock)$/.test(path.posix.basename(safe)); }
  localRelative(remote) {
    const safe = safeRelative(remote);
    let mapped = safe;
    if (this.pathPrefix) { const prefix = this.pathPrefix + '/'; if (!safe.startsWith(prefix)) return null; mapped = safe.slice(prefix.length); }
    return this.aliasesToLocal.get(mapped) || mapped;
  }

  enqueue(work) {
    this.queue = this.queue.catch(() => {}).then(work);
    return this.queue;
  }

  async localPath(relative, { mayNotExist = false } = {}) {
    const safe = safeRelative(relative), target = path.resolve(this.root, ...safe.split('/'));
    if (!target.startsWith(this.root + path.sep)) throw Error('Workspace file path escaped its root.');
    let cursor = this.root;
    for (const part of safe.split('/')) {
      cursor = path.join(cursor, part);
      try { const stat = await fs.lstat(cursor); if (stat.isSymbolicLink()) throw Error('Shared workspace sync does not follow symbolic links.'); }
      catch (error) { if (error.code === 'ENOENT' && mayNotExist) break; throw error; }
    }
    return target;
  }

  async localSnapshot(relative) {
    const target = await this.localPath(relative, { mayNotExist: true });
    try {
      const stat = await fs.lstat(target);
      if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Only regular workspace files can be synchronized.');
      if (stat.size > MAX_FILE_BYTES) throw Error('Workspace file exceeds the 64 MB shared-store limit.');
      const bytes = await fs.readFile(target);
      return { bytes, contentHash: digest(bytes), mode: stat.mode & 0o777, deleted: false };
    } catch (error) { if (error.code === 'ENOENT') return { bytes: Buffer.alloc(0), contentHash: digest(Buffer.alloc(0)), deleted: true }; throw error; }
  }

  async recordsFor(relative) {
    const remote = this.remotePath(relative), recordId = digest(remote);
    const records = (await this.store.list('workspace_file', { pageSize: 50, recordId })).filter(item => item.payload?.path === remote), visible = [];
    for (const item of records) if (!item.payload?.changeSetId || await this.isChangeSetCommitted(item.payload.changeSetId, item)) visible.push(item);
    return visible;
  }

  async visibleFileRecords() {
    const files = await this.store.list('workspace_file', { pageSize: 5 }), seen = new Set(files.map(item => item.recordId + '\0' + item.revision));
    const changeSetIds = [...new Set(files.map(item => item.payload?.changeSetId).filter(Boolean))];
    for (const id of changeSetIds) {
      if (!await this.isChangeSetCommitted(id)) continue;
      const markers = await this.store.get('workspace_change_set', id, id);
      if (markers.length !== 1) continue;
      for (const file of markers[0].payload.files) {
        const key = digest(file.path) + '\0' + file.revision;
        if (seen.has(key)) continue;
        const docs = await this.store.get('workspace_file', digest(file.path), file.revision);
        if (docs.length === 1) { files.push(docs[0]); seen.add(key); }
      }
    }
    return files.filter(item => !item.payload?.changeSetId || this.changeSetCache.has(item.payload.changeSetId));
  }

  async isChangeSetCommitted(id, file = null) {
    if (this.changeSetCache.has(id)) return true;
    const marker = await this.store.get('workspace_change_set', id, id);
    if (marker.length !== 1 || marker[0].payload?.format !== 'workspace-change-set/v1') return false;
    const references = marker[0].payload.files;
    const fileVisible = !file || references.some(item => item.path === file.payload.path && item.revision === file.revision);
    if (!fileVisible) return false;
    const checked = await mapLimit(references, 4, async reference => {
      const docs = await this.store.get('workspace_file', digest(reference.path), reference.revision);
      if (docs.length !== 1) return false;
      const doc = docs[0];
      if (doc.payload?.path !== reference.path || doc.payload?.changeSetId !== id || doc.payload.contentHash !== reference.contentHash || doc.payload.deleted !== reference.deleted || reference.mode !== undefined && (doc.payload.mode ?? 0o600) !== reference.mode) return false;
      if (reference.deleted) return doc.payload.byteLength === 0 && doc.payload.chunks.length === 0 && reference.contentHash === digest(Buffer.alloc(0));
      return digest(await this.readContent({ ...doc.payload, revision: doc.revision })) === reference.contentHash;
    });
    if (checked.some(value => !value)) return false;
    this.changeSetCache.set(id, true);
    return true;
  }

  async writeChunks(relative, revision, bytes) {
    const recordId = digest(relative), chunks = [];
    for (let offset = 0, index = 0; offset < bytes.length; offset += FILE_CHUNK_BYTES, index++) {
      const chunk = bytes.subarray(offset, Math.min(bytes.length, offset + FILE_CHUNK_BYTES));
      const chunkId = digest(recordId + '\0' + revision + '\0' + index), chunkRevision = revision + '.' + index;
      await this.store.append({ recordType: 'workspace_revision', recordId: chunkId, revision: chunkRevision, parentRevision: null, actorId: this.actorId, payload: { pathHash: recordId, revision, index, count: Math.ceil(bytes.length / FILE_CHUNK_BYTES), data: chunk.toString('base64') } });
      chunks.push({ recordId: chunkId, revision: chunkRevision, bytes: chunk.length });
    }
    return chunks;
  }

  async commit(relative, { resolves = [], sourceSnapshot = null } = {}) {
    if (this.closed) return;
    const safe = safeRelative(relative); if (this.ignored(safe)) return;
    const remote = this.remotePath(safe), local = sourceSnapshot || await this.localSnapshot(safe), versions = await this.recordsFor(safe), currentHeads = heads(versions);
    if (currentHeads.length > 1 && (resolves.length !== currentHeads.length || currentHeads.some(item => !resolves.includes(item.revision)))) throw Error('Concurrent remote revisions exist for ' + safe + '. Both versions are retained; resolve the file conflict.');
    const current = currentHeads[0] || null, base = this.base[safe] || null;
    if (current && !resolves.length && current.payload.contentHash === local.contentHash && current.payload.deleted === local.deleted && (local.deleted || (current.payload.mode ?? 0o600) === (local.mode ?? 0o600))) {
      this.base[safe] = { revision: current.revision, contentHash: local.contentHash, deleted: local.deleted, ...(!local.deleted ? { mode: local.mode ?? 0o600 } : {}) };
      await this.saveState();
      return;
    }
    if (current && current.revision !== base?.revision) this.onStatus({ kind: 'conflict', path: safe, message: 'A remote edit landed while this local file was being changed. Both revisions will be retained.' });
    const revision = crypto.randomUUID(), chunks = local.deleted ? [] : await this.writeChunks(remote, revision, local.bytes);
    const payload = { path: remote, deleted: local.deleted, contentHash: local.contentHash, byteLength: local.bytes.length, encoding: 'base64', chunks, ...(!local.deleted ? { mode: local.mode ?? 0o600 } : {}), ...(resolves.length ? { resolves } : {}) };
    await this.store.append({ recordType: 'workspace_file', recordId: digest(remote), revision, parentRevision: base?.revision || null, actorId: this.actorId, payload });
    const committedHeads = heads(await this.recordsFor(safe));
    if (committedHeads.length !== 1 || committedHeads[0].revision !== revision) throw Error('A concurrent install committed a sibling workspace revision for ' + safe + '. Both database revisions were retained; resolve the conflict before retrying.');
    this.base[safe] = { revision, contentHash: local.contentHash, deleted: local.deleted, ...(!local.deleted ? { mode: local.mode ?? 0o600 } : {}) };
    await this.saveState();
    this.onStatus({ kind: 'synced', path: safe, revision });
  }

  // Database-first mutation path for native agent file tools. The immutable
  // file record is committed and read back before its local editor mirror is
  // changed. A concurrent sibling remains stored and prevents either writer
  // from silently becoming the sole local winner.
  writeContent(relative, bytes, { expectedHash, deleted = false, mode } = {}) {
    return this.enqueue(async () => {
      const safe = safeRelative(relative);
      if (this.closed || this.ignored(safe) || (this.includePaths && !this.includePaths.has(safe))) throw Error('This path is not writable through shared workspace storage.');
      if (!Buffer.isBuffer(bytes)) throw Error('Shared workspace content must be bytes.');
      if (bytes.length > MAX_FILE_BYTES) throw Error('Workspace file exceeds the 64 MB shared-store limit.');
      const before = await this.localSnapshot(safe), beforeHash = before.deleted ? 'missing' : before.contentHash;
      const fileMode = deleted ? undefined : mode ?? (before.deleted ? 0o600 : before.mode);
      if (!deleted && (!Number.isInteger(fileMode) || fileMode < 0 || fileMode > 0o777)) throw Error('Shared workspace file mode is invalid.');
      if (expectedHash !== beforeHash) throw Error('Local file changed after it was read; reread it before editing.');
      const target = await this.localPath(safe, { mayNotExist: true });
      const versions = await this.recordsFor(safe), branches = heads(versions);
      if (branches.length > 1) throw Error('Concurrent remote revisions exist for ' + safe + '. Resolve the shared file conflict before editing.');
      const current = branches[0] || null, base = this.base[safe] || null;
      if (current && current.revision !== base?.revision && (current.payload.contentHash !== before.contentHash || current.payload.deleted !== before.deleted || !before.deleted && (current.payload.mode ?? 0o600) !== before.mode)) throw Error('A newer shared file revision exists for ' + safe + '. Pull and resolve it before editing.');
      const revision = crypto.randomUUID(), contentHash = deleted ? digest(Buffer.alloc(0)) : digest(bytes), chunks = deleted ? [] : await this.writeChunks(this.remotePath(safe), revision, bytes);
      await this.store.append({ recordType: 'workspace_file', recordId: digest(this.remotePath(safe)), revision, parentRevision: current?.revision || null, actorId: this.actorId, payload: { path: this.remotePath(safe), deleted, contentHash, byteLength: deleted ? 0 : bytes.length, encoding: 'base64', chunks, ...(!deleted ? { mode: fileMode } : {}) } });
      const after = heads(await this.recordsFor(safe));
      if (after.length !== 1 || after[0].revision !== revision) throw Error('Another install committed a concurrent edit. Both database revisions were retained; resolve the conflict before retrying.');
      const immediatelyBeforeMaterialize = await this.localSnapshot(safe);
      if ((immediatelyBeforeMaterialize.deleted ? 'missing' : immediatelyBeforeMaterialize.contentHash) !== beforeHash || !before.deleted && !deleted && immediatelyBeforeMaterialize.mode !== before.mode) throw Error('The local file changed while the database revision was committing. The remote revision is retained; inspect and resolve the local/database conflict before retrying.');
      if (deleted) {
        if (!before.deleted) await fs.unlink(target);
      } else {
        await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        const temporary = target + '.' + crypto.randomBytes(8).toString('hex') + '.sharedtmp';
        try { await fs.writeFile(temporary, bytes, { flag: 'wx', mode: fileMode }); await fs.chmod(temporary, fileMode); await fs.rename(temporary, target); }
        finally { await fs.rm(temporary, { force: true }).catch(() => {}); }
      }
      this.ownWrites.set(safe, { contentHash, mode: deleted ? undefined : fileMode });
      this.base[safe] = { revision, contentHash, deleted, ...(!deleted ? { mode: fileMode } : {}) };
      await this.saveState();
      this.onStatus({ kind: 'synced', path: safe, revision });
      return { path: safe, revision, bytes: deleted ? 0 : bytes.length, hash: contentHash, deleted };
    });
  }

  writeBatchContents(changes, { preserveConflicts = false } = {}) {
    return this.enqueue(async () => {
      if (this.closed || !Array.isArray(changes) || changes.length < 1 || changes.length > 1000) throw Error('A shared file change set must contain 1–1000 file operations.');
      const prepared = [], uniquePaths = new Set(); let totalBytes = 0, pathBytes = 0;
      for (const change of changes) {
        const safe = safeRelative(change?.path);
        if (uniquePaths.has(safe)) throw Error('A shared file change set cannot edit the same path more than once.');
        uniquePaths.add(safe);
        pathBytes += Buffer.byteLength(this.remotePath(safe));
        if (pathBytes > 1024 * 1024) throw Error('Shared file change-set paths exceed the 1 MiB manifest limit.');
        if (this.ignored(safe) || (this.includePaths && !this.includePaths.has(safe)) || !Buffer.isBuffer(change.bytes) || change.deleted === true && change.bytes.length !== 0) throw Error('A path or byte payload is not writable through shared workspace storage.');
        if (change.bytes.length > MAX_FILE_BYTES) throw Error('Workspace file exceeds the 64 MB shared-store limit: ' + safe);
        totalBytes += change.bytes.length;
        const before = await this.localSnapshot(safe), beforeHash = before.deleted ? 'missing' : before.contentHash;
        if (change.expectedHash !== beforeHash) throw Error('Local file changed after it was read; reread it before editing: ' + safe);
        const branches = heads(await this.recordsFor(safe));
        if (branches.length > 1) throw Error('Concurrent remote revisions exist for ' + safe + '. Resolve the shared file conflict before editing.');
        const current = branches[0] || null, base = this.base[safe] || null;
        const remoteDiffers = current && current.revision !== base?.revision && (current.payload.contentHash !== before.contentHash || current.payload.deleted !== before.deleted || !before.deleted && (current.payload.mode ?? 0o600) !== before.mode);
        if (remoteDiffers && !preserveConflicts) throw Error('A newer shared file revision exists for ' + safe + '. Pull and resolve it before editing.');
        const deleted = change.deleted === true, mode = deleted ? undefined : change.mode ?? (before.deleted ? 0o600 : before.mode);
        if (!deleted && (!Number.isInteger(mode) || mode < 0 || mode > 0o777)) throw Error('Shared workspace file mode is invalid: ' + safe);
        prepared.push({ safe, beforeHash, beforeMode: before.mode, current, parentRevision: remoteDiffers ? base?.revision || null : current?.revision || null, bytes: change.bytes, deleted, mode });
      }
      if (totalBytes > 512 * 1024 * 1024) throw Error('Shared file change set exceeds the 512 MiB aggregate byte limit.');
      const changeSetId = crypto.randomUUID();
      const revisions = prepared.map(item => {
        const revision = crypto.randomUUID(), contentHash = item.deleted ? digest(Buffer.alloc(0)) : digest(item.bytes);
        return { path: this.remotePath(item.safe), revision, contentHash, deleted: item.deleted, ...(!item.deleted ? { mode: item.mode } : {}) };
      });
      const markerPayload = { format: 'workspace-change-set/v1', files: revisions };
      if (Buffer.byteLength(JSON.stringify(markerPayload)) > 2 * 1024 * 1024) throw Error('Shared file change-set metadata exceeds the 2 MiB database record limit.');
      for (let index = 0; index < prepared.length; index++) {
        const item = prepared[index], { revision, contentHash } = revisions[index];
        const chunks = item.deleted ? [] : await this.writeChunks(this.remotePath(item.safe), revision, item.bytes);
        await this.store.append({ recordType: 'workspace_file', recordId: digest(this.remotePath(item.safe)), revision, parentRevision: item.parentRevision, actorId: this.actorId,
          payload: { path: this.remotePath(item.safe), deleted: item.deleted, contentHash, byteLength: item.deleted ? 0 : item.bytes.length, encoding: 'base64', chunks, ...(!item.deleted ? { mode: item.mode } : {}), changeSetId } });
      }
      const marker = { recordType: 'workspace_change_set', recordId: changeSetId, revision: changeSetId, parentRevision: null, actorId: this.actorId,
        payload: markerPayload };
      await this.store.append(marker);
      const readBack = await this.store.get('workspace_change_set', changeSetId, changeSetId);
      if (readBack.length !== 1 || canonicalJson(readBack[0].payload) !== canonicalJson(marker.payload)) throw Error('Shared file change-set commit did not read back exactly; no local files were changed.');
      const preparedRevisions = [];
      for (let index = 0; index < prepared.length; index++) {
        const item = prepared[index], revision = revisions[index].revision; let after = [];
        for (let attempt = 0; attempt < 6; attempt++) {
          after = heads(await this.recordsFor(item.safe));
          if (after.length > 1 || after[0]?.revision === revision) break;
          await new Promise(resolve => setTimeout(resolve, 50 * (attempt + 1)));
        }
        if (after.length > 1 && (!preserveConflicts || !after.some(item => item.revision === revision))) throw Error('A concurrent install committed a sibling revision for ' + item.safe + '. The entire change set remains stored; resolve the conflict before retrying.');
        if (after.length > 1) this.onStatus({ kind: 'conflict', path: item.safe, message: 'A local capture and another install produced sibling revisions. Both versions are retained for resolution.' });
        if (!after.some(item => item.revision === revision)) throw Error('The database change-set marker is committed, but this provider has not made every file revision visible yet. No local files were changed; retry the pull before editing.');
        const committedFile = after.find(item => item.revision === revision);
        if (item.deleted ? !committedFile.payload.deleted : digest(await this.readContent({ ...committedFile.payload, revision })) !== revisions[index].contentHash) throw Error('Shared file content failed read-back verification for ' + item.safe + '. The change set remains in the database; local files were not changed.');
        const now = await this.localSnapshot(item.safe), hash = now.deleted ? 'missing' : now.contentHash;
        if (hash !== item.beforeHash || !now.deleted && now.mode !== item.beforeMode) throw Error('The local file changed while the shared change set was committing: ' + item.safe + '. The remote change set is retained for conflict resolution.');
        preparedRevisions.push({ ...item, revision, contentHash: revisions[index].contentHash });
      }
      const staged = [];
      try {
        for (const item of preparedRevisions) {
          const target = await this.localPath(item.safe, { mayNotExist: true });
          if (item.deleted) staged.push({ ...item, target, temporary: null });
          else {
            await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
            const temporary = target + '.' + crypto.randomBytes(8).toString('hex') + '.sharedtmp';
            await fs.writeFile(temporary, item.bytes, { flag: 'wx', mode: item.mode });
            await fs.chmod(temporary, item.mode);
            staged.push({ ...item, target, temporary });
          }
        }
        for (const item of preparedRevisions) {
          const now = await this.localSnapshot(item.safe), hash = now.deleted ? 'missing' : now.contentHash;
          if (hash !== item.beforeHash || !now.deleted && now.mode !== item.beforeMode) throw Error('The local file changed before the shared change set could be materialized: ' + item.safe + '. The remote change set is retained for conflict resolution.');
        }
        for (const item of staged) {
          if (item.deleted) { if (!item.beforeHash.startsWith('missing')) await fs.unlink(item.target); }
          else await fs.rename(item.temporary, item.target);
        }
        // A filesystem failure can leave a partially materialized local
        // mirror, but it must never advance only part of the in-memory base.
        // The next pull will then either recognize matching files or surface
        // a conflict against the complete committed database change set.
        for (const item of staged) {
          this.ownWrites.set(item.safe, { contentHash: item.contentHash, mode: item.deleted ? undefined : item.mode });
          this.base[item.safe] = { revision: item.revision, contentHash: item.contentHash, deleted: item.deleted, ...(!item.deleted ? { mode: item.mode } : {}) };
        }
      } finally { for (const item of staged) if (item.temporary) await fs.rm(item.temporary, { force: true }).catch(() => {}); }
      await this.saveState();
      for (const item of preparedRevisions) this.onStatus({ kind: 'synced', path: item.safe, revision: item.revision, changeSetId });
      return { changeSetId, files: preparedRevisions.map(item => ({ path: item.safe, revision: item.revision, hash: item.contentHash, deleted: item.deleted, ...(!item.deleted ? { mode: item.mode } : {}) })) };
    });
  }

  async restorePrevious(relative, expectedHash) {
    const safe = safeRelative(relative), versions = await this.recordsFor(safe), branches = heads(versions);
    if (branches.length !== 1) throw Error('Resolve any shared file conflict before restoring a previous revision.');
    const current = branches[0], parentRevision = current.parentRevision;
    if (!parentRevision) throw Error('This shared file has no previous committed revision.');
    const previous = versions.find(item => item.revision === parentRevision);
    if (!previous) throw Error('The previous shared file revision is unavailable.');
    const snapshot = previous.payload.deleted ? Buffer.alloc(0) : await this.readContent({ ...previous.payload, revision: previous.revision });
    return this.writeContent(safe, snapshot, { expectedHash, deleted: previous.payload.deleted, mode: previous.payload.mode ?? 0o600 });
  }

  async readContent(file) {
    const pieces = [];
    for (const [index, ref] of (file.chunks || []).entries()) {
      const records = await this.store.get('workspace_revision', ref.recordId, ref.revision);
      if (records.length !== 1) throw Error('Shared file chunk is missing or duplicated: ' + file.path);
      const payload = records[0].payload;
      if (payload.pathHash !== digest(file.path) || payload.revision !== file.revision || payload.index !== index || payload.count !== file.chunks.length || typeof payload.data !== 'string') throw Error('Shared file chunk failed validation: ' + file.path);
      const bytes = Buffer.from(payload.data, 'base64');
      if (bytes.length !== ref.bytes || bytes.length > FILE_CHUNK_BYTES) throw Error('Shared file chunk length does not match its manifest.');
      pieces.push(bytes);
    }
    const result = Buffer.concat(pieces);
    if (result.length !== file.byteLength || digest(result) !== file.contentHash) throw Error('Shared file content hash does not match its manifest: ' + file.path);
    return result;
  }

  async materialize(file) {
    const value = { ...file.payload, revision: file.revision };
    const relative = this.localRelative(value.path);
    if (!relative) return 'outside-prefix';
    const target = await this.localPath(relative, { mayNotExist: true });
    const local = await this.localSnapshot(relative), base = this.base[relative] || null;
    const remoteMode = value.mode ?? 0o600;
    if (local.contentHash === value.contentHash && local.deleted === value.deleted && (local.deleted || local.mode === remoteMode)) {
      this.base[relative] = { revision: value.revision, contentHash: value.contentHash, deleted: value.deleted, ...(!value.deleted ? { mode: remoteMode } : {}) };
      await this.saveState(); return 'same';
    }
    if (!local.deleted && !base) return 'conflict';
    if (base && (local.contentHash !== base.contentHash || local.deleted !== base.deleted || !local.deleted && local.mode !== (base.mode ?? 0o600))) return 'conflict';
    if (value.deleted) {
      if (!local.deleted) await fs.unlink(target);
    } else {
      const bytes = await this.readContent(value);
      await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
      const temporary = target + '.' + crypto.randomBytes(8).toString('hex') + '.sharedtmp';
      await fs.writeFile(temporary, bytes, { flag: 'wx', mode: remoteMode });
      await fs.chmod(temporary, remoteMode);
      await fs.rename(temporary, target);
    }
    this.ownWrites.set(relative, { contentHash: value.deleted ? digest(Buffer.alloc(0)) : value.contentHash, mode: value.deleted ? undefined : remoteMode });
    this.base[relative] = { revision: value.revision, contentHash: value.contentHash, deleted: value.deleted, ...(!value.deleted ? { mode: remoteMode } : {}) };
    await this.saveState();
    return 'pulled';
  }

  pull() { return this.enqueue(() => this.pullQueued()); }

  async pullQueued() {
    const files = await this.visibleFileRecords(), groups = new Map();
    for (const file of files) {
      if (file.payload?.changeSetId && !await this.isChangeSetCommitted(file.payload.changeSetId, file)) continue;
      if (typeof file.payload?.path !== 'string' || digest(safeRelative(file.payload.path)) !== file.recordId || !/^[a-f0-9]{64}$/.test(file.payload.contentHash || '') || typeof file.payload.deleted !== 'boolean') throw Error('Shared file manifest is malformed.');
      if (this.pathPrefix && !file.payload.path.startsWith(this.pathPrefix + '/')) continue;
      if (!groups.has(file.recordId)) groups.set(file.recordId, []);
      groups.get(file.recordId).push(file);
    }
    const conflicts = [], updated = [];
    for (const versions of groups.values()) {
      const branchHeads = heads(versions);
      if (branchHeads.length !== 1) { conflicts.push(branchHeads[0]?.payload.path || versions[0]?.payload.path || 'unknown'); continue; }
      const localPath = this.localRelative(branchHeads[0].payload.path);
      if (!localPath || this.ignored(localPath) || (this.includePaths && !this.includePaths.has(localPath))) continue;
      const result = await this.materialize(branchHeads[0]);
      if (result === 'conflict') conflicts.push(localPath); else if (result === 'pulled') updated.push(localPath);
    }
    if (conflicts.length) this.onStatus({ kind: 'conflicts', paths: conflicts });
    return { updated, conflicts };
  }

  async conflicts() {
    const files = await this.visibleFileRecords(), groups = new Map();
    for (const file of files) { if (this.pathPrefix && !file.payload?.path?.startsWith(this.pathPrefix + '/')) continue; if (!groups.has(file.recordId)) groups.set(file.recordId, []); groups.get(file.recordId).push(file); }
    return [...groups.values()].map(versions => ({ versions, branches: heads(versions) })).filter(item => item.branches.length > 1).map(item => ({ path: this.localRelative(item.branches[0].payload.path), branches: item.branches })).filter(item => item.path && (!this.includePaths || this.includePaths.has(item.path)));
  }

  async resolveConflict(relative, choiceRevision = 'local', expectedBranchRevisions = null) {
    const safe = safeRelative(relative), versions = await this.recordsFor(safe), branches = heads(versions);
    if (branches.length < 2) throw Error('This workspace file no longer has a remote conflict. Refresh and retry.');
    if (expectedBranchRevisions && (!Array.isArray(expectedBranchRevisions) || JSON.stringify(branches.map(item => item.revision).sort()) !== JSON.stringify([...expectedBranchRevisions].sort()))) throw Error('The shared conflict changed after review. Both current revisions remain stored; inspect it again before resolving.');
    if (choiceRevision !== 'local') {
      const selected = branches.find(item => item.revision === choiceRevision);
      if (!selected) throw Error('Choose a current shared revision for this file.');
      const target = await this.localPath(safe, { mayNotExist: true });
      if (selected.payload.deleted) await fs.rm(target, { force: true });
      else {
      const bytes = await this.readContent({ ...selected.payload, revision: selected.revision });
        await fs.mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        const temporary = target + '.' + crypto.randomBytes(8).toString('hex') + '.sharedtmp';
        const selectedMode = selected.payload.mode ?? 0o600;
        await fs.writeFile(temporary, bytes, { flag: 'wx', mode: selectedMode });
        await fs.chmod(temporary, selectedMode);
        await fs.rename(temporary, target);
      }
    }
    this.base[safe] = { revision: branches[0].revision, contentHash: branches[0].payload.contentHash, deleted: branches[0].payload.deleted, ...(!branches[0].payload.deleted ? { mode: branches[0].payload.mode ?? 0o600 } : {}) };
    await this.commit(safe, { resolves: branches.map(item => item.revision) });
    return { path: safe, revision: this.base[safe].revision, resolved: branches.length };
  }

  async migrateLocal() {
    const preview = await this.previewLocal();
    let batch = [], batchBytes = 0, migrated = 0;
    const commitBatch = async () => {
      if (!batch.length) return;
      await this.writeBatchContents(batch);
      migrated += batch.length;
      batch = []; batchBytes = 0;
    };
    for (const relative of preview.paths) {
      const local = await this.localSnapshot(relative), base = this.base[relative];
      const branches = heads(await this.recordsFor(relative));
      if (branches.length > 1) throw Error('Concurrent remote revisions exist for ' + relative + '. Both versions are retained; resolve the file conflict before migrating.');
      const current = branches[0] || null;
      if (current && !current.payload.deleted && current.payload.contentHash === local.contentHash && (current.payload.mode ?? 0o600) === local.mode) {
        this.base[relative] = { revision: current.revision, contentHash: local.contentHash, deleted: false, mode: local.mode };
        await this.saveState();
        continue;
      }
      if (current && current.revision !== base?.revision) {
        await commitBatch();
        // Preserve the local version as a sibling revision before surfacing
        // the conflict; this is the migration behavior of commit().
        await this.enqueue(() => this.commit(relative));
        migrated++;
        continue;
      }
      if (batch.length >= 1000 || batchBytes + local.bytes.length > 512 * 1024 * 1024) await commitBatch();
      batch.push({ path: relative, bytes: local.bytes, mode: local.mode, expectedHash: local.contentHash });
      batchBytes += local.bytes.length;
    }
    await commitBatch();
    return { count: migrated, inspected: preview.paths.length, bytes: preview.bytes };
  }

  async syncChangedLocal({ boundedBatches = false } = {}) {
    const preview = await this.previewLocal({ skipOversized: boundedBatches }), present = new Set(preview.paths);
    const candidates = [];
    for (const relative of preview.paths) {
      const base = this.base[relative];
      const local = await this.localSnapshot(relative);
      if (base && !base.deleted && local.contentHash === base.contentHash && local.mode === (base.mode ?? 0o600)) continue;
      candidates.push({ path: relative, bytes: local.bytes, mode: local.mode, expectedHash: local.contentHash });
    }
    for (const [relative, base] of Object.entries(this.base)) if (!present.has(relative) && !base.deleted) candidates.push({ path: relative, bytes: Buffer.alloc(0), deleted: true, expectedHash: 'missing' });
    if (!candidates.length) return { files: [] };
    if (!boundedBatches) {
      if (candidates.length > 1000) throw Error('Local synchronization exceeds the 1000-file atomic change-set limit; no new revisions were committed.');
      const totalBytes = candidates.reduce((sum, item) => sum + item.bytes.length, 0);
      if (totalBytes > 512 * 1024 * 1024) throw Error('Local synchronization exceeds the 512 MiB atomic change-set limit; no new revisions were committed.');
      return this.writeBatchContents(candidates, { preserveConflicts: true });
    }
    const committed = [];
    let batch = [], batchBytes = 0;
    const flush = async () => {
      if (!batch.length) return;
      const result = await this.writeBatchContents(batch, { preserveConflicts: true });
      committed.push(...result.files);
      batch = []; batchBytes = 0;
    };
    for (const candidate of candidates) {
      if (batch.length >= 1000 || batchBytes + candidate.bytes.length > 512 * 1024 * 1024) await flush();
      batch.push(candidate); batchBytes += candidate.bytes.length;
    }
    await flush();
    return { files: committed, boundedBatches: true };
  }

  async previewLocal({ skipOversized = false } = {}) {
    const paths = [], root = this.root; let bytes = 0;
    const walk = async directory => {
      const entries = await fs.readdir(directory, { withFileTypes: true });
      for (const entry of entries) {
        if (IGNORED_ROOTS.has(entry.name)) continue;
        const absolute = path.join(directory, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) await walk(absolute);
        else if (entry.isFile()) {
          const relative = path.relative(root, absolute).split(path.sep).join('/');
          if (safeRelative(relative) && !this.ignored(relative) && (!this.includePaths || this.includePaths.has(relative))) {
            const stat = await fs.lstat(absolute);
            if (stat.size > MAX_FILE_BYTES) {
              if (!skipOversized) throw Error('Workspace file exceeds the 64 MB shared-store limit: ' + relative);
              this.onStatus({ kind: 'oversized', path: relative, message: 'File exceeds the 64 MB shared-store limit and was skipped.' });
              continue;
            }
            paths.push(relative); bytes += stat.size;
            if (paths.length > MAX_FILES) throw Error('Workspace exceeds the 100000-file migration limit.');
          }
        }
      }
    };
    await walk(root);
    return { paths, bytes };
  }

  capturePaths(paths) {
    if (!Array.isArray(paths)) return Promise.resolve();
    const relatives = [...new Set(paths.filter(item => typeof item?.path === 'string').map(item => item.path))];
    return relatives.length ? this.capturePathsStable(relatives) : Promise.resolve();
  }

  onPath(relative) {
    const safe = safeRelative(relative); if (this.ignored(safe) || (this.includePaths && !this.includePaths.has(safe))) return Promise.resolve();
    if (this.closing || this.closed) return Promise.resolve();
    let pending = this.pathCaptures.get(safe);
    if (!pending) {
      let resolve, reject;
      const promise = new Promise((ok, fail) => { resolve = ok; reject = fail; });
      pending = { path: safe, promise, resolve, reject };
      this.pathCaptures.set(safe, pending);
    }
    clearTimeout(this.captureTimer);
    this.captureTimer = setTimeout(() => { void this.flushPathCaptures(); }, 120);
    this.captureTimer.unref?.();
    return pending.promise;
  }

  async flushPathCaptures() {
    clearTimeout(this.captureTimer); this.captureTimer = null;
    const pending = [...this.pathCaptures.values()]; this.pathCaptures.clear();
    if (!pending.length) return;
    const capture = this.capturePathsStable(pending.map(item => item.path));
    this.inFlightCaptures.add(capture);
    try { await capture; for (const item of pending) item.resolve(); }
    catch (error) { for (const item of pending) item.reject(error); }
    finally { this.inFlightCaptures.delete(capture); }
  }

  async capturePathsStable(paths) {
    if (this.closed) return;
    const expanded = new Set(paths);
    for (const safe of paths) {
      const target = await this.localPath(safe, { mayNotExist: true });
      try { if ((await fs.lstat(target)).isDirectory()) { expanded.delete(safe); continue; } }
      catch (error) {
        if (error.code !== 'ENOENT') throw error;
        const exact = await this.recordsFor(safe);
        if (!exact.length) {
          // A deleted directory has no manifest of its own. Tombstone every
          // previously shared descendant so other installs do not retain stale files.
          expanded.delete(safe);
          const remote = this.remotePath(safe), descendants = await this.store.list('workspace_file', { pageSize: 500 });
          for (const item of descendants) { const remotePath = item.payload?.path; if (typeof remotePath !== 'string' || !remotePath.startsWith(remote + '/')) continue; const relative = this.localRelative(remotePath); if (relative) expanded.add(relative); }
        }
      }
    }
    const changes = [];
    for (const safe of expanded) {
      const ownHash = this.ownWrites.get(safe);
      if (ownHash) {
        const local = await this.localSnapshot(safe);
        if (local.contentHash === (typeof ownHash === 'string' ? ownHash : ownHash.contentHash) && (local.deleted || local.mode === ownHash.mode)) { this.ownWrites.delete(safe); continue; }
      }
      let stable = null;
      for (let attempt = 0; attempt < 20; attempt++) {
        const first = await this.localSnapshot(safe);
        await new Promise(resolve => setTimeout(resolve, 50));
        const second = await this.localSnapshot(safe);
        if (first.deleted === second.deleted && first.contentHash === second.contentHash && first.mode === second.mode) { stable = second; break; }
      }
      if (!stable) throw Error('Workspace file kept changing while shared storage was capturing it: ' + safe + '. The watcher will retry after the next filesystem event.');
      const stableOwnHash = this.ownWrites.get(safe);
      if (stableOwnHash && stable.contentHash === (typeof stableOwnHash === 'string' ? stableOwnHash : stableOwnHash.contentHash) && (stable.deleted || stable.mode === stableOwnHash.mode)) { this.ownWrites.delete(safe); continue; }
      changes.push({ path: safe, bytes: stable.bytes, deleted: stable.deleted, ...(stable.deleted ? {} : { mode: stable.mode }), expectedHash: stable.deleted ? 'missing' : stable.contentHash });
    }
    if (changes.length) {
      // Filesystem watcher batches are best-effort local captures, not a
      // user-authored atomic patch. Bound each commit so a large editor save
      // or generated tree can make durable progress instead of failing as one
      // oversized change set forever.
      const batch = []; let batchBytes = 0;
      for (const change of changes) {
        if (batch.length && (batch.length >= 1000 || batchBytes + change.bytes.length > 512 * 1024 * 1024)) {
          await this.writeBatchContents(batch, { preserveConflicts: true });
          batch.length = 0; batchBytes = 0;
        }
        batch.push(change); batchBytes += change.bytes.length;
      }
      if (batch.length) await this.writeBatchContents(batch, { preserveConflicts: true });
    }
  }

  capturePath(safe) { return this.capturePathsStable([safe]); }

  async saveState() {
    await this.state?.update?.(this.stateKey, this.base);
  }

  async close() {
    this.closing = true;
    await this.flushPathCaptures();
    await Promise.all([...this.inFlightCaptures].map(capture => capture.catch(() => {})));
    this.closed = true;
    return this.queue;
  }
}

module.exports = { WorkspaceSync, safeRelative, MAX_FILE_BYTES };
