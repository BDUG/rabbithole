'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const Fleet = require('../../javascript/agent-fleet.js');

const MAX_FILE_BYTES = 256 * 1024;
const ACTIVE_FILE = '_active.json';
const ACTIVE_FORMAT = 'rabbithole/active-agent-fleet/v1';
function directory(workspace) { return path.join(path.resolve(workspace), '.rabbithole', 'agent-fleets'); }
function globalDirectory(storageRoot) { return path.join(path.resolve(storageRoot), 'agent-fleets'); }
function fileName(id) { return encodeURIComponent(id) + '.json'; }
function normalizeScope(scope) {
  if (scope !== undefined && scope !== 'workspace' && scope !== 'global') throw Error('Fleet scope must be workspace or global.');
  return scope || 'workspace';
}
async function safeDirectory(base, create = false, scope = 'workspace') {
  scope = normalizeScope(scope);
  if (create) await fs.mkdir(base, { recursive: true, mode: 0o700 });
  const root = await fs.realpath(base);
  const target = scope === 'global' ? path.join(root, 'agent-fleets') : path.join(root, '.rabbithole', 'agent-fleets');
  if (create) await fs.mkdir(target, { recursive: true, mode: 0o700 });
  const real = await fs.realpath(target);
  if (real !== target && !real.startsWith(root + path.sep)) throw Error('Fleet storage resolves outside the workspace.');
  const stat = await fs.stat(real);
  if (!stat.isDirectory()) throw Error('Fleet storage is not a directory.');
  return real;
}
async function list(workspace, options = {}) {
  const scope = normalizeScope(options.scope);
  let root;
  try { root = await safeDirectory(workspace, false, scope); } catch (error) { if (error.code === 'ENOENT') return []; throw error; }
  const entries = await fs.readdir(root, { withFileTypes: true });
  const definitions = [];
  for (const entry of entries) {
    if (!entry.isFile() || !entry.name.endsWith('.json') || entry.name === ACTIVE_FILE) continue;
    const target = path.join(root, entry.name);
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES) continue;
    const definition = Fleet.normalizeFleetDefinition(JSON.parse(await fs.readFile(target, 'utf8')));
    if (entry.name !== fileName(definition.id)) throw Error('Fleet definition filename does not match its id.');
    definitions.push(definition);
  }
  return definitions.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}
async function get(workspace, id, options = {}) {
  const scope = normalizeScope(options.scope);
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(id)) throw Error('Invalid fleet id.');
  let root;
  try { root = await safeDirectory(workspace, false, scope); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const target = path.join(root, fileName(id));
  let stat;
  try { stat = await fs.lstat(target); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_FILE_BYTES) throw Error('Fleet definition is not a safe bounded regular file.');
  const definition = Fleet.normalizeFleetDefinition(JSON.parse(await fs.readFile(target, 'utf8')));
  if (definition.id !== id) throw Error('Fleet file id does not match its requested id.');
  return definition;
}
async function save(workspace, input, { replace = false, scope: rawScope } = {}) {
  const scope = normalizeScope(rawScope);
  const definition = Fleet.normalizeFleetDefinition(input);
  const entries = await list(workspace, { scope });
  if (entries.length >= 32 && !entries.some(item => item.id === definition.id)) throw Error(`A ${scope} can store at most 32 fleet definitions.`);
  const root = await safeDirectory(workspace, true, scope);
  const target = path.join(root, fileName(definition.id));
  try {
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Refusing to overwrite an unsafe fleet path.');
    if (!replace) throw Error(`Fleet ${definition.id} already exists; choose replace explicitly.`);
  } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temporary = path.join(root, `.${fileName(definition.id)}.${process.pid}.${Date.now()}.tmp`);
  await fs.writeFile(temporary, JSON.stringify(definition, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  try { await fs.rename(temporary, target); } catch (error) { await fs.unlink(temporary).catch(() => {}); throw error; }
  return definition;
}
async function remove(workspace, id, options = {}) {
  const scope = normalizeScope(options.scope);
  const definition = await get(workspace, id, { scope });
  if (!definition) return false;
  const active = scope === 'workspace' ? await getActive(workspace) : null;
  await fs.unlink(path.join(await safeDirectory(workspace, false, scope), fileName(id)));
  if (active === id) await clearActive(workspace);
  return true;
}

async function getActive(workspace) {
  let root;
  try { root = await safeDirectory(workspace, false, 'workspace'); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  const target = path.join(root, ACTIVE_FILE);
  let stat;
  try { stat = await fs.lstat(target); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 4096) throw Error('Active fleet pointer is not a safe bounded regular file.');
  const value = JSON.parse(await fs.readFile(target, 'utf8'));
  if (!value || value.format !== ACTIVE_FORMAT || typeof value.id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(value.id)) throw Error('Active fleet pointer is invalid.');
  return value.id;
}

async function setActive(workspace, id) {
  if (typeof id !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/.test(id)) throw Error('Invalid active fleet id.');
  if (!await get(workspace, id, { scope: 'workspace' })) throw Error('Workspace fleet not found: ' + id);
  const root = await safeDirectory(workspace, true, 'workspace');
  const target = path.join(root, ACTIVE_FILE);
  try { const stat = await fs.lstat(target); if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Refusing to overwrite an unsafe active fleet pointer.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  const temporary = path.join(root, `.${ACTIVE_FILE}.${process.pid}.${Date.now()}.tmp`);
  await fs.writeFile(temporary, JSON.stringify({ format: ACTIVE_FORMAT, id }) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  try { await fs.rename(temporary, target); } catch (error) { await fs.unlink(temporary).catch(() => {}); throw error; }
  return id;
}

async function clearActive(workspace) {
  let root;
  try { root = await safeDirectory(workspace, false, 'workspace'); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
  const target = path.join(root, ACTIVE_FILE);
  try {
    const stat = await fs.lstat(target);
    if (!stat.isFile() || stat.isSymbolicLink()) throw Error('Refusing to remove an unsafe active fleet pointer.');
    await fs.unlink(target);
    return true;
  } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
}

module.exports = { MAX_FILE_BYTES, ACTIVE_FILE, directory, globalDirectory, fileName, list, get, save, remove, getActive, setActive, clearActive };
