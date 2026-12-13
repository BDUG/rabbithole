'use strict';

const fs = require('node:fs/promises');
const crypto = require('node:crypto');
const path = require('node:path');
const Module = require('node:module');

const FORMAT = 'rabbithole-host-tool-binding/v1';
const MAX_MODULE_FILES = 256;
const MAX_MODULE_BYTES = 32 * 1024 * 1024;
const sha256 = value => crypto.createHash('sha256').update(value).digest('hex');
const canonical = value => Array.isArray(value)
  ? value.map(canonical)
  : value && typeof value === 'object'
    ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]))
    : value;

async function dependencyGraphSha256(rootPath) {
  const rootId = require.resolve(rootPath), rootModule = require.cache[rootId];
  if (!rootModule) throw Error('Host tool adapter entry module was not loaded.');
  const files = new Set(), contents = new Map(), pending = [rootModule.filename];
  const builtin = new Set(Module.builtinModules.flatMap(name => [name, `node:${name}`]));
  let totalBytes = 0;
  while (pending.length) {
    const filename = await fs.realpath(pending.pop());
    if (files.has(filename)) continue;
    files.add(filename);
    if (files.size > MAX_MODULE_FILES) throw Error('Host tool adapter dependency graph exceeds 256 files. Bundle or simplify the trusted adapter.');
    const stat = await fs.stat(filename);
    if (!stat.isFile() || stat.size > MAX_MODULE_BYTES - totalBytes) throw Error('Host tool adapter dependency graph exceeds the 32 MiB loaded-code limit.');
    totalBytes += stat.size;
    const bytes = await fs.readFile(filename);
    if (bytes.length !== stat.size) throw Error('Host tool adapter dependency changed while its graph was being read. Retry after the files are stable.');
    contents.set(filename, bytes);
    const source = bytes.toString('utf8');
    // Computed loads cannot be fingerprinted before they execute. Reject them
    // instead of persisting an incomplete identity for executable capabilities.
    if (/\b(?:require|import)\s*\(\s*(?!['"])/.test(source)) {
      throw Error('Host tool adapter uses a computed require/import that cannot be fingerprinted. Use literal local dependencies or bundle the adapter.');
    }
    const literals = new Set();
    const patterns = [
      /\brequire\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g,
      /\bimport\s*\(\s*(['"])([^'"\n]+)\1\s*\)/g,
      /\bimport\s+(?:[^'";]*?\s+from\s*)?(['"])([^'"\n]+)\1/g,
      /\bexport\s+[^'";]*?\s+from\s*(['"])([^'"\n]+)\1/g
    ];
    for (const pattern of patterns) for (const match of source.matchAll(pattern)) literals.add(match[2]);
    const localRequire = Module.createRequire(filename);
    for (const specifier of literals) {
      if (builtin.has(specifier)) continue;
      let dependency;
      try { dependency = localRequire.resolve(specifier); }
      catch { throw Error(`Host tool adapter dependency cannot be resolved: ${specifier}`); }
      if (!dependency.startsWith('node:')) pending.push(dependency);
    }
  }
  if (!files.size) throw Error('Host tool adapter dependency graph is empty.');
  const rows = [];
  for (const resolved of files) {
    const bytes = contents.get(resolved);
    if (bytes.length > MAX_MODULE_BYTES) throw Error('Host tool adapter dependency graph exceeds the 32 MiB loaded-code limit.');
    rows.push({ path: path.relative(path.dirname(rootId), resolved).split(path.sep).join('/'), bytes: bytes.length, sha256: sha256(bytes) });
  }
  for (const [filename, original] of contents) {
    const current = await fs.readFile(filename);
    if (!current.equals(original)) throw Error('Host tool adapter dependency changed while its graph was fingerprinted. Retry after the files are stable.');
  }
  rows.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  return sha256(Buffer.from(JSON.stringify(rows)));
}

async function loadHostToolAdapter(entryPath, workspace) {
  const resolved = await fs.realpath(path.resolve(entryPath));
  const before = sha256(await fs.readFile(resolved));
  delete require.cache[require.resolve(resolved)];
  const adapterModule = require(resolved);
  const after = sha256(await fs.readFile(resolved));
  if (before !== after) throw Error('Host tool adapter entry file changed while loading. Retry after the file is stable.');
  if (typeof adapterModule?.createHostToolAdapter !== 'function') {
    throw Error('Host tool adapter must export createHostToolAdapter({workspace}). The module is trusted executable code.');
  }
  let adapter;
  try {
    adapter = await adapterModule.createHostToolAdapter({ workspace });
    if (adapter?.format !== 'codingagentlib/host-tool-adapter-v1'
        || typeof adapter.id !== 'string' || !/^[a-z][a-z0-9_-]{0,31}$/.test(adapter.id)
        || !Array.isArray(adapter.definitions) || adapter.definitions.length < 1 || adapter.definitions.length > 16
        || typeof adapter.execute !== 'function'
        || (adapter.close !== undefined && typeof adapter.close !== 'function')) {
      throw Error('Host tool adapter returned an invalid codingagentlib/host-tool-adapter-v1 object.');
    }
    const catalog = Buffer.from(JSON.stringify(canonical(adapter.definitions)));
    if (catalog.length > 64 * 1024) throw Error('Host tool adapter catalog exceeds 64 KiB.');
    const moduleGraphSha256 = await dependencyGraphSha256(resolved);
    if (sha256(await fs.readFile(resolved)) !== after) throw Error('Host tool adapter entry file changed while its dependency graph was fingerprinted. Retry after the file is stable.');
    const catalogSha256 = sha256(catalog);
    const digest = sha256(Buffer.from(JSON.stringify({ format: FORMAT, adapterId: adapter.id, moduleGraphSha256, catalogSha256 })));
    const binding = Object.freeze({ format: FORMAT, adapterId: adapter.id, moduleGraphSha256, catalogSha256, digest });
    return { adapter, binding };
  } catch (error) {
    try { if (typeof adapter?.close === 'function') await adapter.close(); } catch {}
    throw error;
  }
}

function matchesBinding(saved, current) {
  return !!saved && saved.format === FORMAT && !!current && current.format === FORMAT
    && typeof saved.digest === 'string' && saved.digest === current.digest;
}

module.exports = { FORMAT, loadHostToolAdapter, matchesBinding };
