'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const BrowserFlows = require('./multiplexer-browser.cjs');

const MAX_ARCHIVE_FILE_BYTES = 9 * 1024 * 1024;

async function roots(workspace, storageRoot) {
  if (typeof storageRoot !== 'string' || !storageRoot.trim()) {
    throw Error('Browser flow archives require --global-storage PATH or RABBITHOLE_GLOBAL_STORAGE.');
  }
  const project = await fs.realpath(workspace);
  const storage = path.resolve(storageRoot);
  try {
    const stat = await fs.lstat(storage);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Browser flow storage must be a real directory.');
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const id = crypto.createHash('sha256').update(project).digest('hex');
  return { project, storage, flowDirectory: path.join(storage, 'multiplexer-browser-flows', id) };
}

async function readArchive(filename) {
  if (typeof filename !== 'string' || !filename.trim()) throw Error('Use --input ARCHIVE.json.');
  const absolute = path.resolve(filename);
  const stat = await fs.lstat(absolute);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_ARCHIVE_FILE_BYTES) {
    throw Error('Browser flow archive must be a regular file no larger than 9 MiB.');
  }
  let archive;
  try { archive = JSON.parse(await fs.readFile(absolute, 'utf8')); }
  catch (error) { throw Error('Browser flow archive is not valid JSON: ' + String(error?.message || error)); }
  BrowserFlows.validateFlowArchive(archive);
  return archive;
}

function chooseCollection(archive, workspaceName, requestedIndex) {
  if (requestedIndex !== undefined) {
    if (typeof requestedIndex !== 'string' || !/^(?:0|[1-9]\d?)$/.test(requestedIndex)) throw Error('--workspace-index must be an integer from 0 to 49.');
    const index = Number(requestedIndex);
    if (!Number.isInteger(index) || index < 0 || index >= 50) throw Error('--workspace-index must be an integer from 0 to 49.');
    const selected = archive.workspaces.find(item => item.index === index);
    if (!selected) throw Error('The archive has no workspace collection at index ' + index + '.');
    return selected;
  }
  const matches = archive.workspaces.filter(item => item.name === workspaceName);
  if (matches.length === 1) return matches[0];
  if (archive.workspaces.length === 1) return archive.workspaces[0];
  throw Error('This archive contains multiple workspaces. Choose one with --workspace-index N.');
}

async function list({ workspace, storageRoot }) {
  const target = await roots(workspace, storageRoot);
  const flows = await BrowserFlows.readSavedFlows(target.flowDirectory);
  return { workspace: path.basename(target.project), count: flows.length, flows: flows.map(flow => ({ id: flow.id, name: flow.name, steps: flow.steps.length, createdAt: flow.createdAt })) };
}

async function exportArchive({ workspace, storageRoot, output }) {
  if (typeof output !== 'string' || !output.trim()) throw Error('Use --output ARCHIVE.json.');
  const target = await roots(workspace, storageRoot);
  const flows = await BrowserFlows.readSavedFlows(target.flowDirectory);
  const archive = BrowserFlows.validateFlowArchive({ version: 1, workspaces: [{ index: 0, name: path.basename(target.project), flows }] });
  const filename = path.resolve(output);
  await fs.writeFile(filename, JSON.stringify(archive, null, 2) + '\n', { flag: 'wx', mode: 0o600 });
  return { path: filename, workspace: path.basename(target.project), count: flows.length, flowIds: flows.map(flow => flow.id) };
}

async function prepareImport({ workspace, storageRoot, input, workspaceIndex }) {
  const target = await roots(workspace, storageRoot);
  const archive = await readArchive(input);
  const source = chooseCollection(archive, path.basename(target.project), workspaceIndex);
  const current = await BrowserFlows.readSavedFlows(target.flowDirectory);
  const byId = new Map(current.map(flow => [flow.id, flow]));
  const additions = [];
  const unchanged = [];
  for (const rawFlow of source.flows) {
    const flow = BrowserFlows.normalizeFlow(rawFlow);
    const existing = byId.get(flow.id);
    if (!existing) {
      additions.push(flow);
      byId.set(flow.id, flow);
    } else if (JSON.stringify(existing) === JSON.stringify(flow)) {
      unchanged.push(flow.id);
    } else {
      throw Error('Browser flow ID ' + flow.id + ' already exists with different content. Resolve the collision before importing.');
    }
  }
  if (byId.size > 100) throw Error('Import would exceed the 100-flow workspace limit.');
  return {
    target,
    additions,
    total: byId.size,
    currentFingerprint: crypto.createHash('sha256').update(JSON.stringify(current)).digest('hex'),
    summary: {
      sourceWorkspace: source.name,
      sourceIndex: source.index,
      targetWorkspace: path.basename(target.project),
      existing: current.length,
      importCount: additions.length,
      unchangedCount: unchanged.length,
      flows: additions.map(flow => ({ id: flow.id, name: flow.name, steps: flow.steps.length })),
      deletes: 0,
    },
  };
}

async function applyImport(plan) {
  if (!plan || !plan.target?.flowDirectory || !Array.isArray(plan.additions) || !Array.isArray(plan.summary?.flows)) throw Error('Invalid prepared browser flow import.');
  const current = await BrowserFlows.readSavedFlows(plan.target.flowDirectory);
  const fingerprint = crypto.createHash('sha256').update(JSON.stringify(current)).digest('hex');
  if (fingerprint !== plan.currentFingerprint) throw Error('Saved browser flows changed after import review. Prepare the import again.');
  await fs.mkdir(plan.target.storage, { recursive: true, mode: 0o700 });
  const storageStat = await fs.lstat(plan.target.storage);
  if (!storageStat.isDirectory() || storageStat.isSymbolicLink()) throw Error('Browser flow storage must be a real directory.');
  const parent = path.dirname(plan.target.flowDirectory);
  await fs.mkdir(parent, { recursive: true, mode: 0o700 });
  const parentStat = await fs.lstat(parent);
  if (!parentStat.isDirectory() || parentStat.isSymbolicLink()) throw Error('Browser flow storage parent must be a real directory.');
  await fs.mkdir(plan.target.flowDirectory, { recursive: true, mode: 0o700 });
  const directoryStat = await fs.lstat(plan.target.flowDirectory);
  if (!directoryStat.isDirectory() || directoryStat.isSymbolicLink()) throw Error('Browser flow storage must be a real directory.');
  const created = [];
  try {
    for (const rawFlow of plan.additions) {
      const flow = BrowserFlows.normalizeFlow(rawFlow);
      const filename = path.join(plan.target.flowDirectory, flow.id + '.json');
      const bytes = Buffer.from(JSON.stringify(flow));
      const handle = await fs.open(filename, 'wx', 0o600);
      created.push({ filename, bytes, identity: await handle.stat() });
      try { await handle.writeFile(bytes); await handle.sync(); }
      finally { await handle.close(); }
    }
    const finalFlows = await BrowserFlows.readSavedFlows(plan.target.flowDirectory);
    return { ...plan.summary, total: finalFlows.length };
  } catch (error) {
    for (const item of created.reverse()) {
      try {
        const stat = await fs.lstat(item.filename);
        const currentBytes = await fs.readFile(item.filename);
        const sameFile = Number.isSafeInteger(item.identity.ino) && item.identity.ino > 0
          && stat.isFile() && !stat.isSymbolicLink() && stat.dev === item.identity.dev && stat.ino === item.identity.ino;
        if (sameFile || currentBytes.equals(item.bytes)) await fs.unlink(item.filename);
      } catch { /* Keep any flow that changed after this import wrote it. */ }
    }
    throw error;
  }
}

module.exports = { list, exportArchive, prepareImport, applyImport };
