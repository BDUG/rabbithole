'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { safeRelative } = require('./workspace-sync.cjs');

// VS Code virtual-workspace adapter. The URI path is the local editor mirror;
// source bytes are always read from and committed to the shared store.
class SharedWorkspaceFileSystem {
  constructor(vscode, getSync) {
    this.vscode = vscode;
    this.getSync = getSync;
    this.emitter = new vscode.EventEmitter();
    this.onDidChangeFile = this.emitter.event;
    this.roots = new Map();
    this.directories = new Map();
    this.watchers = new Map();
    this.watchTimer = null;
    this.polling = false;
  }

  register(context) {
    context.subscriptions.push(this.emitter, this.vscode.workspace.registerFileSystemProvider('rabbithole-db', this, { isCaseSensitive: true, isReadonly: false }));
  }

  uriFor(root) {
    const absolute = path.resolve(root);
    return this.vscode.Uri.from({ scheme: 'rabbithole-db', authority: 'workspace', path: absolute.split(path.sep).join('/') });
  }

  rootFor(uri) {
    if (uri.scheme !== 'rabbithole-db' || uri.authority !== 'workspace') throw this.vscode.FileSystemError.Unavailable(uri);
    const absolute = path.resolve(uri.fsPath), roots = [...this.roots.keys()].sort((a, b) => b.length - a.length);
    const root = roots.find(candidate => absolute === candidate || absolute.startsWith(candidate + path.sep));
    if (!root) throw this.vscode.FileSystemError.Unavailable(uri);
    const relative = path.relative(root, absolute).split(path.sep).join('/');
    if (!relative) return { root, relative: '' };
    try { safeRelative(relative); } catch { throw this.vscode.FileSystemError.NoPermissions(uri); }
    return { root, relative };
  }

  async syncFor(root) {
    const resolve = this.roots.get(path.resolve(root)), sync = await (typeof resolve === 'function' ? resolve(root) : this.getSync(root));
    if (!sync) throw Error('Shared database is not configured for this workspace.');
    return sync;
  }

  assertNoConflict(pulled, relative, uri) {
    if ((pulled?.conflicts || []).includes(relative)) throw this.vscode.FileSystemError.Unavailable('A local mirror edit conflicts with the shared revision. Resolve it before reading or writing this path: ' + relative);
  }

  async fileState(sync, relative) {
    const records = await sync.recordsFor(relative), parents = new Set(records.flatMap(item => [item.parentRevision, ...(Array.isArray(item.payload?.resolves) ? item.payload.resolves : [])]).filter(Boolean));
    const heads = records.filter(item => !parents.has(item.revision));
    if (heads.length > 1) throw this.vscode.FileSystemError.Unavailable('Shared file has concurrent revisions. Resolve the conflict before opening or editing it.');
    const item = heads[0] || null;
    if (!item || item.payload.deleted) return null;
    return { item, bytes: await sync.readContent({ ...item.payload, revision: item.revision }) };
  }

  async currentFiles(sync) {
    const records = await sync.visibleFileRecords(), groups = new Map();
    for (const item of records) {
      const local = sync.localRelative(item.payload?.path);
      if (!local) continue;
      if (!groups.has(local)) groups.set(local, []);
      groups.get(local).push(item);
    }
    const output = [];
    for (const [relative, versions] of groups) {
      const parents = new Set(versions.flatMap(item => [item.parentRevision, ...(Array.isArray(item.payload?.resolves) ? item.payload.resolves : [])]).filter(Boolean));
      const heads = versions.filter(item => !parents.has(item.revision));
      if (heads.length > 1) output.push({ relative, conflict: true });
      else if (heads[0] && !heads[0].payload.deleted) output.push({ relative, item: heads[0] });
    }
    return output;
  }

  async readDirectory(uri, context = {}) {
    const { root, relative } = this.rootFor(uri);
    const sync = context.sync || await this.syncFor(root);
    const pulled = context.pulled || await sync.pull();
    if (relative && (pulled.conflicts || []).some(item => item === relative || item.startsWith(relative + '/'))) this.assertNoConflict(pulled, (pulled.conflicts || []).find(item => item === relative || item.startsWith(relative + '/')), uri);
    const files = await this.currentFiles(sync), prefix = relative ? relative + '/' : '', names = new Map();
    for (const file of files) {
      const local = file.relative;
      if (!local.startsWith(prefix) || sync.ignored(local)) continue;
      const tail = local.slice(prefix.length), parts = tail.split('/');
      if (!tail || parts[0] === '..' || !parts[0]) continue;
      names.set(parts[0], parts.length > 1 ? this.vscode.FileType.Directory : this.vscode.FileType.File);
    }
    for (const directory of this.directories.get(root) || []) {
      if (!directory.startsWith(prefix) || directory === relative) continue;
      const tail = directory.slice(prefix.length), parts = tail.split('/');
      if (tail && parts[0] && parts[0] !== '..') names.set(parts[0], this.vscode.FileType.Directory);
    }
    if (relative) {
      const state = await this.fileState(sync, relative);
      if (state) throw this.vscode.FileSystemError.NotADirectory(uri);
      if (!names.size && !(this.directories.get(root) || new Set()).has(relative)) throw this.vscode.FileSystemError.FileNotFound(uri);
    }
    return [...names.entries()];
  }

  async isDirectory(uri, context = {}) {
    try {
      await this.readDirectory(uri, context);
      return true;
    } catch (error) {
      if (error.code === 'FileNotFound') return false;
      throw error;
    }
  }

  async stat(uri) {
    const { root, relative } = this.rootFor(uri);
    if (!relative) { const stat = await fs.stat(root); return { type: this.vscode.FileType.Directory, ctime: stat.ctimeMs, mtime: stat.mtimeMs, size: 0 }; }
    const sync = await this.syncFor(root), pulled = await sync.pull(); this.assertNoConflict(pulled, relative, uri);
    const file = await this.fileState(sync, relative);
    if (file) return { type: this.vscode.FileType.File, ctime: Date.parse(file.item.createdAt) || 0, mtime: Date.parse(file.item.updatedAt) || 0, size: file.bytes.length };
    const entries = await this.readDirectory(uri, { sync, pulled })
      .catch(error => { if (error.code === 'FileNotFound') return null; throw error; });
    if (entries) return { type: this.vscode.FileType.Directory, ctime: 0, mtime: 0, size: 0 };
    throw this.vscode.FileSystemError.FileNotFound(uri);
  }

  async readFile(uri) {
    const { root, relative } = this.rootFor(uri);
    if (!relative) throw this.vscode.FileSystemError.FileIsADirectory(uri);
    const sync = await this.syncFor(root), pulled = await sync.pull(); this.assertNoConflict(pulled, relative, uri);
    const file = await this.fileState(sync, relative);
    if (!file) throw this.vscode.FileSystemError.FileNotFound(uri);
    return Uint8Array.from(file.bytes);
  }

  async writeFile(uri, content, options) {
    const { root, relative } = this.rootFor(uri);
    if (!relative) throw this.vscode.FileSystemError.FileIsADirectory(uri);
    const sync = await this.syncFor(root), pulled = await sync.pull(); this.assertNoConflict(pulled, relative, uri);
    const current = await this.fileState(sync, relative);
    if (current && !options.overwrite) throw this.vscode.FileSystemError.FileExists(uri);
    if (!current && !options.create) throw this.vscode.FileSystemError.FileNotFound(uri);
    const local = await sync.localSnapshot(relative), expectedHash = local.deleted ? 'missing' : local.contentHash;
    try {
      await sync.writeContent(relative, Buffer.from(content), { expectedHash, mode: current?.item.payload.mode ?? local.mode });
    } catch (error) { throw this.vscode.FileSystemError.Unavailable(String(error.message || error)); }
    this.emitter.fire([{
      type: current ? this.vscode.FileChangeType.Changed : this.vscode.FileChangeType.Created,
      uri,
    }]);
  }

  async delete(uri, options) {
    const { root, relative } = this.rootFor(uri), sync = await this.syncFor(root), pulled = await sync.pull(); this.assertNoConflict(pulled, relative, uri);
    if (!relative) throw this.vscode.FileSystemError.NoPermissions(uri);
    const file = await this.fileState(sync, relative);
    if (file) {
      try { await sync.writeContent(relative, Buffer.alloc(0), { expectedHash: file.item.payload.contentHash, deleted: true }); }
      catch (error) { throw this.vscode.FileSystemError.Unavailable(String(error.message || error)); }
      this.emitter.fire([{ type: this.vscode.FileChangeType.Deleted, uri }]); return;
    }
    const entries = await this.readDirectory(uri, { sync, pulled });
    if (!options.recursive && entries.length) throw this.vscode.FileSystemError.DirectoryNotEmpty(uri);
    const changes = [], pending = entries.map(([name, type]) => ({ path: path.posix.join(relative, name), type }));
    while (pending.length) {
      const item = pending.pop();
      if (item.type === this.vscode.FileType.Directory) {
        for (const [name, type] of await this.readDirectory(this.uriForPath(root, item.path), { sync, pulled })) pending.push({ path: path.posix.join(item.path, name), type });
      } else {
        const state = await this.fileState(sync, item.path);
        if (state) changes.push({ path: item.path, bytes: Buffer.alloc(0), deleted: true, expectedHash: state.item.payload.contentHash });
      }
    }
    if (changes.length) {
      try { await sync.writeBatchContents(changes); }
      catch (error) { throw this.vscode.FileSystemError.Unavailable(String(error.message || error)); }
    }
    try { await fs.rm(path.resolve(root, ...relative.split('/')), { recursive: true, force: true }); }
    catch (error) {
      const context = changes.length
        ? 'Shared files were deleted, but the local mirror could not be updated: '
        : 'The local directory could not be removed: ';
      throw this.vscode.FileSystemError.Unavailable(
        context + String(error.message || error),
      );
    }
    for (const directory of this.directories.get(root) || []) if (directory === relative || directory.startsWith(relative + '/')) this.directories.get(root).delete(directory);
    this.emitter.fire([{ type: this.vscode.FileChangeType.Deleted, uri }]);
  }

  uriForPath(root, relative) { return this.vscode.Uri.from({ scheme: 'rabbithole-db', authority: 'workspace', path: path.join(root, ...relative.split('/')).split(path.sep).join('/') }); }

  async rename(oldUri, newUri, options) {
    const from = this.rootFor(oldUri), to = this.rootFor(newUri);
    if (from.root !== to.root || !from.relative || !to.relative) throw this.vscode.FileSystemError.NoPermissions(newUri);
    const sync = await this.syncFor(from.root), pulled = await sync.pull(); this.assertNoConflict(pulled, from.relative, oldUri); this.assertNoConflict(pulled, to.relative, newUri);
    const source = await this.fileState(sync, from.relative), target = await this.fileState(sync, to.relative);
    if (!source) {
      if (await this.isDirectory(oldUri, { sync, pulled })) {
        throw this.vscode.FileSystemError.Unavailable(
          'Folder rename is not supported in a database-backed workspace. Open the local workspace to rename folders.',
        );
      }
      throw this.vscode.FileSystemError.FileNotFound(oldUri);
    }
    if (!target && await this.isDirectory(newUri, { sync, pulled })) throw this.vscode.FileSystemError.FileIsADirectory(newUri);
    if (target && !options.overwrite) throw this.vscode.FileSystemError.FileExists(newUri);
    const fromLocal = await sync.localSnapshot(from.relative), toLocal = await sync.localSnapshot(to.relative), changes = [
      { path: to.relative, bytes: source.bytes, mode: source.item.payload.mode ?? 0o600, expectedHash: toLocal.deleted ? 'missing' : toLocal.contentHash },
      { path: from.relative, bytes: Buffer.alloc(0), deleted: true, expectedHash: fromLocal.deleted ? 'missing' : fromLocal.contentHash },
    ];
    try { await sync.writeBatchContents(changes); } catch (error) { throw this.vscode.FileSystemError.Unavailable(String(error.message || error)); }
    this.emitter.fire([{ type: this.vscode.FileChangeType.Deleted, uri: oldUri }, { type: this.vscode.FileChangeType.Created, uri: newUri }]);
  }

  async createDirectory(uri) {
    const { root, relative } = this.rootFor(uri);
    if (relative) {
      await fs.mkdir(path.resolve(root, ...relative.split('/')), { recursive: true, mode: 0o700 });
      if (!this.directories.has(root)) this.directories.set(root, new Set());
      this.directories.get(root).add(relative);
    }
    this.emitter.fire([{ type: this.vscode.FileChangeType.Created, uri }]);
  }

  watch(uri) {
    const key = uri.toString(), entry = { uri, signature: null, initialized: false };
    this.watchers.set(key, entry);
    if (!this.watchTimer) { this.watchTimer = setInterval(() => { void this.refreshWatches(); }, 5000); this.watchTimer.unref?.(); }
    void this.refreshWatches();
    return { dispose: () => { this.watchers.delete(key); if (!this.watchers.size && this.watchTimer) { clearInterval(this.watchTimer); this.watchTimer = null; } } };
  }

  async refreshWatches() {
    if (this.polling || !this.watchers.size) return;
    this.polling = true;
    try {
      for (const entry of this.watchers.values()) {
        try {
          const { root, relative } = this.rootFor(entry.uri), sync = await this.syncFor(root); await sync.pull();
          let signature;
          if (!relative) signature = JSON.stringify(await this.readDirectory(entry.uri));
          else {
            const file = await this.fileState(sync, relative);
            if (file) signature = file.item.revision + '\0' + file.item.payload.contentHash;
            else { try { signature = 'dir\0' + JSON.stringify(await this.readDirectory(entry.uri)); } catch (error) { if (error.code !== 'FileNotFound') throw error; signature = null; } }
          }
          if (entry.initialized && entry.signature !== signature) this.emitter.fire([{ type: signature === null ? this.vscode.FileChangeType.Deleted : entry.signature === null ? this.vscode.FileChangeType.Created : this.vscode.FileChangeType.Changed, uri: entry.uri }]);
          entry.signature = signature; entry.initialized = true;
        } catch { /* The next poll retries; database failures do not fall back to local bytes. */ }
      }
    } finally { this.polling = false; }
  }

  dispose() { if (this.watchTimer) clearInterval(this.watchTimer); this.watchTimer = null; this.watchers.clear(); this.emitter.dispose(); }
  uriForLocalRoot(uri) { const { root } = this.rootFor(uri); return this.vscode.Uri.file(root); }
  disposeRoot(root) { const key = path.resolve(root); this.roots.delete(key); this.directories.delete(key); }
  addRoot(root, getSync = null) { this.roots.set(path.resolve(root), getSync); }
}

module.exports = { SharedWorkspaceFileSystem };
