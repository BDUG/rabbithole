'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const Snapshots = require('./snapshots.cjs');
const { ProjectMemory } = require('./project-memory.cjs');

async function digest(file) {
  return crypto.createHash('sha256').update(await fs.readFile(file)).digest('hex');
}

async function snapshot(args, { workspace, confirm = async () => false, output = null, label = 'Snapshot' } = {}) {
  const [action, id] = args;
  const root = await fs.realpath(workspace);
  if (!(await fs.stat(root)).isDirectory()) throw Error('Workspace must be a directory.');
  if (action === 'list') return { snapshots: await Snapshots.listSnapshots(root) };
  if (action === 'create') {
    const files = await Snapshots.listWorkspaceFiles(root);
    const bytes = (await Promise.all(files.map(async file => (await fs.stat(path.join(root, file))).size))).reduce((sum, size) => sum + size, 0);
    const detail = { workspace: root, label: String(label || 'Snapshot').slice(0, 120), files: files.length, bytes, storage: path.join(root, '.codingagentlib-rust', 'snapshots') };
    if (!await confirm({ title: 'RabbitHole workspace snapshot', detail: JSON.stringify(detail, null, 2), prompt: 'Copy these workspace files into a local snapshot?' })) throw Error('Snapshot creation was not approved.');
    const manifest = await Snapshots.createSnapshot(root, { label: detail.label });
    return { id: manifest.id, label: manifest.label, fileCount: manifest.fileCount, createdAt: manifest.createdAt };
  }
  if (!id) throw Error('snapshot ' + (action || '') + ' requires a snapshot ID.');
  if (action === 'show') {
    const { manifest, totalBytes } = await Snapshots.readSnapshot(root, id);
    return { ...manifest, totalBytes };
  }
  if (action === 'delete') {
    const { manifest } = await Snapshots.readSnapshot(root, id);
    if (!await confirm({ title: 'RabbitHole snapshot deletion', detail: JSON.stringify({ workspace: root, id, label: manifest.label, files: manifest.files.length }, null, 2), prompt: 'Delete this local snapshot and its stored files?' })) throw Error('Snapshot deletion was not approved.');
    await Snapshots.deleteSnapshot(root, id);
    return { id, deleted: true };
  }
  if (action === 'restore') {
    const saved = await Snapshots.readSnapshot(root, id);
    const currentFiles = await Snapshots.listWorkspaceFiles(root);
    const savedFiles = new Map(saved.manifest.files.map(file => [file.path, file]));
    const writes = [];
    for (const item of saved.payloads) {
      const currentPath = await Snapshots.assertRegularPath(root, item.path);
      let matches = false;
      try { matches = await digest(currentPath) === item.sha256; }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (!matches) writes.push(item.path);
    }
    const deletes = currentFiles.filter(file => !savedFiles.has(file));
    const affected = [...writes.map(file => ({ path: file, action: 'restore' })), ...deletes.map(file => ({ path: file, action: 'delete' }))];
    if (Buffer.byteLength(JSON.stringify(affected), 'utf8') > 512 * 1024) throw Error('The restore review exceeds 512 KiB. Reduce the snapshot or review it through VS Code.');
    const detail = { workspace: root, id, label: saved.manifest.label, filesToRestore: writes.length, filesToDelete: deletes.length, totalBytes: saved.totalBytes, affected };
    if (!await confirm({ title: 'RabbitHole workspace restore', detail: JSON.stringify(detail, null, 2), prompt: 'Restore this snapshot, overwriting changed files and deleting later files?' })) throw Error('Snapshot restore was not approved.');
    const manifest = await Snapshots.restoreSnapshot(root, id);
    return { id, restored: true, fileCount: manifest.fileCount, filesWritten: writes.length, filesDeleted: deletes.length };
  }
  throw Error('Use snapshot list|create|show|restore|delete.');
}

async function memory(args, { workspace, values = {}, confirm = async () => false, readJson } = {}) {
  const [action, id] = args;
  const globalStorage = values.globalStorage || process.env.RABBITHOLE_GLOBAL_STORAGE;
  if (!globalStorage) throw Error('Set --global-storage to RabbitHole globalStorageUri or RABBITHOLE_GLOBAL_STORAGE.');
  const root = await fs.realpath(workspace);
  const project = String(values.project || path.basename(root)).trim();
  if (!project || project.length > 200) throw Error('--project must contain 1–200 characters.');
  const store = new ProjectMemory(path.join(path.resolve(globalStorage), 'project-memory'));
  const base = { project };
  if (action === 'list') return store.dispatch(root, { ...base, action: 'list', cursor: Number(values.offset || 0), limit: Number(values.limit || 30) });
  if (action === 'search') {
    const query = values.query || args.slice(1).join(' ');
    if (!query) throw Error('memory search requires --query TEXT.');
    return store.dispatch(root, { ...base, action: 'search', query });
  }
  if (action === 'read') {
    if (!id) throw Error('memory read requires a note ID.');
    return store.dispatch(root, { ...base, action: 'read', id });
  }
  if (action === 'save') {
    if (!id && !values.input) throw Error('Usage: memory save [NOTE_ID] --input NOTE.json.');
    if (!values.input || typeof readJson !== 'function') throw Error('memory save requires --input NOTE.json.');
    const note = await readJson(values.input, 128 * 1024, 'Project memory note');
    const noteId = id || note.id;
    const expectedRevision = values.expectedRevision || note.expectedRevision || null;
    const detail = {
      project, id: noteId || '(new note)', expectedRevision,
      title: note.title, category: note.category, pinned: note.pinned === true, archived: note.archived === true,
      characters: typeof note.text === 'string' ? note.text.length : 0,
      contentSha256: crypto.createHash('sha256').update(String(note.text || '')).digest('hex'),
    };
    if (!await confirm({ title: 'RabbitHole project memory update', detail: JSON.stringify(detail, null, 2), prompt: 'Save this project-memory note locally?' })) throw Error('Project memory update was not approved.');
    return store.dispatch(root, { ...note, ...base, action: 'save', ...(noteId ? { id: noteId } : {}), expectedRevision });
  }
  if (action === 'delete') {
    if (!id) throw Error('memory delete requires a note ID.');
    const current = await store.dispatch(root, { ...base, action: 'read', id });
    const detail = { project, id, title: current.title, category: current.category, expectedRevision: values.expectedRevision || current.revision };
    if (values.expectedRevision && values.expectedRevision !== current.revision) throw Error('The note revision changed. Read it again before deleting.');
    if (!await confirm({ title: 'RabbitHole project memory deletion', detail: JSON.stringify(detail, null, 2), prompt: 'Delete this project-memory note?' })) throw Error('Project memory deletion was not approved.');
    return store.dispatch(root, { ...base, action: 'delete', id, expectedRevision: detail.expectedRevision });
  }
  throw Error('Use memory list|search|read|save|delete.');
}

async function projectMemoryForRun({ workspace, globalStorage, project, goal } = {}) {
  if (!globalStorage) throw Error('Project-memory recall requires --global-storage PATH or RABBITHOLE_GLOBAL_STORAGE.');
  const root = await fs.realpath(workspace);
  const label = String(project || path.basename(root)).trim();
  if (!label || label.length > 200) throw Error('--project must contain 1–200 characters.');
  if (typeof goal !== 'string' || !goal.trim()) throw Error('Project-memory recall requires a run goal.');
  const store = new ProjectMemory(path.join(path.resolve(globalStorage), 'project-memory'));
  const recall = await store.dispatch(root, { action: 'search', project: label, query: goal.slice(0, 4000) });
  const notes = [];
  for (const reference of recall.matches || []) {
    const note = await store.dispatch(root, { action: 'read', project: label, id: reference.id });
    if (note.revision !== reference.revision) throw Error('Project memory changed while preparing the run. Retry after inspecting it.');
    notes.push(note);
  }
  const noteIds = new Set(notes.map(note => note.id));
  return {
    project: label,
    notes,
    recall: {
      ...recall,
      matches: (recall.matches || []).filter(note => noteIds.has(note.id)),
    },
  };
}

module.exports = { snapshot, memory, projectMemoryForRun };
