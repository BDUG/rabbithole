'use strict';
// Optional Node-only store. The portable core never imports this module.
const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');

const MAX_SNAPSHOT_BYTES = 16 * 1024 * 1024;

class DirectorySessionStore {
  constructor(root) {
    this.root = path.resolve(root);
    this.owners = new Map();
  }

  key(tenant, id) {
    if (typeof tenant !== 'string' || typeof id !== 'string') throw Error('Session tenant and ID must be strings.');
    const hash = crypto.createHash('sha256');
    for (const value of [tenant, id]) {
      const bytes = Buffer.from(value, 'utf8'), length = Buffer.alloc(8);
      length.writeBigUInt64BE(BigInt(bytes.length));
      hash.update(length).update(bytes);
    }
    return hash.digest('hex');
  }

  legacyKey(tenant, id) {
    return crypto.createHash('sha256').update(JSON.stringify([tenant, id])).digest('hex');
  }

  async directory() {
    await fs.mkdir(this.root, { recursive: true, mode: 0o700 });
    const stat = await fs.lstat(this.root);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Session root must be a real private directory.');
    if (process.platform !== 'win32' && (stat.mode & 0o077)) throw Error('Session directory must have mode 0700.');
  }

  async _privateFile(file) {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Session file must be a regular, non-symlink file.');
    if (process.platform !== 'win32' && (stat.mode & 0o077)) throw Error('Session file must have mode 0600.');
    return stat;
  }

  async _readOwner(key) {
    const file = path.join(this.root, key + '.lock');
    await this._privateFile(file);
    return fs.readFile(file, 'utf8');
  }

  async acquire(tenant, id, owner) {
    await this.directory();
    const key = this.key(tenant, id), legacyKey = this.legacyKey(tenant, id);
    if (legacyKey !== key) {
      try { await this._privateFile(path.join(this.root, legacyKey + '.lock')); return false; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    const file = path.join(this.root, key + '.lock');
    let handle;
    try { handle = await fs.open(file, 'wx', 0o600); }
    catch (error) { if (error.code === 'EEXIST') return false; throw error; }
    try {
      await handle.writeFile(owner);
      await handle.sync();
    } catch (error) {
      await fs.unlink(file).catch(() => {});
      throw error;
    } finally { await handle.close(); }
    this.owners.set(key, owner);
    return true;
  }

  async release(tenant, id, owner) {
    const key = this.key(tenant, id);
    if (this.owners.get(key) !== owner) return;
    const file = path.join(this.root, key + '.lock');
    if (await this._readOwner(key) !== owner) throw Error('Session lease owner changed.');
    await fs.unlink(file);
    this.owners.delete(key);
  }

  async load(tenant, id) {
    await this.directory();
    const keys = [this.key(tenant, id), this.legacyKey(tenant, id)];
    for (const key of [...new Set(keys)]) {
      const file = path.join(this.root, key + '.json');
      try {
        const stat = await this._privateFile(file);
        if (stat.size > MAX_SNAPSHOT_BYTES) throw Error('Session snapshot exceeds the 16 MiB storage limit.');
        return JSON.parse(await fs.readFile(file, 'utf8'));
      } catch (error) {
        if (error.code !== 'ENOENT') throw error;
      }
    }
    return null;
  }

  async save(tenant, id, state, revision) {
    const key = this.key(tenant, id), owner = this.owners.get(key);
    if (!owner || await this._readOwner(key) !== owner) throw Error('Save requires the current session lease.');
    const previous = await this.load(tenant, id);
    if ((previous?.revision ?? 0) !== revision) throw Error('Session revision conflict.');
    if (!Number.isSafeInteger(revision) || revision < 0 || revision === Number.MAX_SAFE_INTEGER) throw Error('Invalid session revision.');
    const contents = Buffer.from(JSON.stringify({ ...state, revision: revision + 1 }));
    if (contents.length > MAX_SNAPSHOT_BYTES) throw Error('Session snapshot exceeds the 16 MiB storage limit.');
    const file = path.join(this.root, key + '.json'), temporary = file + '.' + crypto.randomUUID() + '.tmp';
    let handle;
    try {
      handle = await fs.open(temporary, 'wx', 0o600);
      await handle.writeFile(contents);
      await handle.sync();
      await handle.close();
      handle = null;
      await fs.rename(temporary, file);
      return revision + 1;
    } catch (error) {
      await handle?.close().catch(() => {});
      await fs.unlink(temporary).catch(() => {});
      throw error;
    }
  }
}

module.exports = { DirectorySessionStore, MAX_SNAPSHOT_BYTES };
