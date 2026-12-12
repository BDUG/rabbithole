'use strict';

const { TextDecoder } = require('node:util');

const NAMES = ['write_file', 'replace_text', 'apply_edits', 'apply_patch', 'delete_file', 'restore_file'];
const definitions = [
  { name: 'write_file', permission: 'edits', description: 'Commit UTF-8 workspace source to the configured shared database, then update the local editor mirror. Requires edits.', inputSchema: { type: 'object', required: ['path', 'content', 'expectedHash'], properties: { path: { type: 'string' }, content: { type: 'string' }, expectedHash: { type: 'string' } }, additionalProperties: false } },
  { name: 'replace_text', permission: 'edits', description: 'Commit one exact replacement to shared workspace storage, then update the local editor mirror. Requires edits.', inputSchema: { type: 'object', required: ['path', 'find', 'replacement', 'expectedHash'], properties: { path: { type: 'string' }, find: { type: 'string' }, replacement: { type: 'string' }, expectedHash: { type: 'string' } }, additionalProperties: false } },
  { name: 'apply_edits', permission: 'edits', description: 'Commit 1–32 exact original-snapshot edits to shared workspace storage, then update the local mirror. Requires edits.', inputSchema: { type: 'object', required: ['path', 'expectedHash', 'edits'], properties: { path: { type: 'string' }, expectedHash: { type: 'string' }, edits: { type: 'array', minItems: 1, maxItems: 32, items: { type: 'object' } } }, additionalProperties: false } },
  { name: 'apply_patch', permission: 'edits', description: 'Commit a workspace patch to shared storage as one visible change set, then update the local mirror. Requires edits.', inputSchema: { type: 'object', required: ['patch'], properties: { patch: { type: 'string' } }, additionalProperties: false } },
  { name: 'delete_file', permission: 'edits', description: 'Record a workspace file deletion in shared storage, then delete the local mirror. Requires edits.', inputSchema: { type: 'object', required: ['path', 'expectedHash'], properties: { path: { type: 'string' }, expectedHash: { type: 'string' } }, additionalProperties: false } },
  { name: 'restore_file', permission: 'edits', description: 'Restore the previous shared workspace file revision. Requires edits.', inputSchema: { type: 'object', required: ['path', 'expectedHash'], properties: { path: { type: 'string' }, expectedHash: { type: 'string' } }, additionalProperties: false } },
];

function parsePatch(text) {
  if (typeof text !== 'string' || Buffer.byteLength(text) > 2_000_000) throw Error('Patch must be UTF-8 text up to 2 MB.');
  const lines = text.split(/\r?\n/); let i = lines[0] === '' ? 1 : 0;
  if (lines[i]?.trim() !== '*** Begin Patch') throw Error("Patch must start with '*** Begin Patch'.");
  i++; const ops = []; let ended = false;
  while (i < lines.length) {
    const line = lines[i]; if (line.trim() === '*** End Patch') { ended = true; break; }
    let m;
    if ((m = line.match(/^\*\*\* Add File: (.+)$/))) {
      const file = m[1].trim(); if (!file) throw Error('Add File requires a path.'); i++; const content = [];
      while (i < lines.length && !lines[i].startsWith('*** ')) { if (!lines[i].startsWith('+')) throw Error('Add File lines must start with +.'); content.push(lines[i++].slice(1)); }
      ops.push({ path: file, op: 'add', content: content.length ? content.join('\n') + '\n' : '' });
    } else if ((m = line.match(/^\*\*\* Delete File: (.+)$/))) { const file = m[1].trim(); if (!file) throw Error('Delete File requires a path.'); ops.push({ path: file, op: 'delete' }); i++; }
    else if ((m = line.match(/^\*\*\* Update File: (.+)$/))) {
      const file = m[1].trim(); if (!file) throw Error('Update File requires a path.'); i++; const hunks = []; let hunk = null;
      while (i < lines.length && !lines[i].startsWith('*** ')) { const row = lines[i++]; if (row.startsWith('@@')) { if (hunk) hunks.push(hunk); hunk = []; } else if (/^[ +\-]/.test(row)) { if (!hunk) throw Error('Update File hunk line appeared before @@.'); hunk.push([row[0], row.slice(1)]); } else throw Error('Invalid Update File patch line.'); }
      if (hunk) hunks.push(hunk); if (!hunks.length) throw Error('Update File requires at least one @@ hunk.'); ops.push({ path: file, op: 'update', hunks });
    } else throw Error('Unexpected patch directive: ' + line);
  }
  if (!ended || !ops.length) throw Error('Patch must end with *** End Patch and contain file operations.');
  if (ops.length > 1000 || new Set(ops.map(op => op.path)).size !== ops.length) throw Error('Patch must contain at most 1000 distinct file operations.');
  return ops;
}

function utf8(bytes) {
  try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); }
  catch { throw Error('This file is not valid UTF-8 text and cannot be changed by a text edit.'); }
}

function applyHunks(source, hunks) {
  if (Buffer.byteLength(source) > 2_000_000 || source.includes('\0')) throw Error('apply_patch needs an existing UTF-8 file under 2 MB.');
  const trailing = source.endsWith('\n'), lines = source ? source.split(/\r?\n/) : []; if (trailing) lines.pop(); let cursor = 0;
  for (const [hi, hunk] of hunks.entries()) {
    const oldLines = hunk.filter(([op]) => op === ' ' || op === '-').map(([, line]) => line);
    const newLines = hunk.filter(([op]) => op === ' ' || op === '+').map(([, line]) => line);
    if (!oldLines.length) { lines.splice(cursor, 0, ...newLines); cursor += newLines.length; continue; }
    let pos = -1;
    for (let start = cursor; start <= lines.length - oldLines.length; start++) if (oldLines.every((line, j) => lines[start + j] === line)) { pos = start; break; }
    if (pos < 0) throw Error('Hunk ' + (hi + 1) + ' did not match source context; reread the file.');
    lines.splice(pos, oldLines.length, ...newLines); cursor = pos + newLines.length;
  }
  const result = lines.join('\n') + (trailing || lines.length ? '\n' : '');
  if (Buffer.byteLength(result) > 2_000_000) throw Error('Patched file exceeds 2 MB.');
  return result;
}

function applyEdits(source, edits) {
  if (Buffer.byteLength(source) > 2_000_000 || source.includes('\0') || !Array.isArray(edits) || !edits.length || edits.length > 32) throw Error('apply_edits needs 1–32 edits to an existing UTF-8 file under 2 MB.');
  const spans = []; let size = Buffer.byteLength(source);
  for (const [index, edit] of edits.entries()) {
    if (!edit || typeof edit !== 'object' || Object.keys(edit).some(k => !['find', 'replacement', 'count'].includes(k)) || typeof edit.find !== 'string' || typeof edit.replacement !== 'string') throw Error('Each edit needs only find, replacement and optional count.');
    const count = edit.count === undefined ? 1 : edit.count;
    if (!edit.find || edit.find.includes('\0') || edit.replacement.includes('\0') || !Number.isInteger(count) || count < 1 || count > 1000) throw Error('Each edit requires nonempty text and a match count from 1 to 1000.');
    let from = 0, positions = [];
    while (true) { const at = source.indexOf(edit.find, from); if (at < 0) break; positions.push(at); from = at + 1; if (positions.length > count) throw Error('Edit ' + (index + 1) + ' matched more than ' + count + ' times.'); }
    if (positions.length !== count) throw Error('Edit ' + (index + 1) + ' expected ' + count + ' matches, found ' + positions.length + '.');
    size += (Buffer.byteLength(edit.replacement) - Buffer.byteLength(edit.find)) * count;
    for (const start of positions) spans.push({ start, end: start + edit.find.length, index, replacement: edit.replacement });
  }
  spans.sort((a, b) => a.start - b.start || a.end - b.end);
  for (let i = 1; i < spans.length; i++) if (spans[i].start < spans[i - 1].end) throw Error('Edits overlap in the original snapshot.');
  if (size > 2_000_000) throw Error('Edited file exceeds 2 MB.');
  let out = '', cursor = 0; for (const span of spans) { out += source.slice(cursor, span.start) + span.replacement; cursor = span.end; } return out + source.slice(cursor);
}

async function execute(sync, name, args) {
  if (!NAMES.includes(name)) throw Error('Unsupported shared file operation.');
  if (name === 'restore_file') {
    const restored = await sync.restorePrevious(args.path, args.expectedHash);
    return { restored: true, path: restored.path, existed: !restored.deleted, sha256: restored.deleted ? null : restored.hash, sharedRevision: restored.revision };
  }
  let file = null, content = null, deleted = name === 'delete_file', expectedHash = args.expectedHash, patchAction = null;
  if (name === 'apply_patch') {
    const operations = parsePatch(args.patch), changes = [];
    for (const op of operations) {
      const current = await sync.localSnapshot(op.path), currentHash = current.deleted ? 'missing' : current.contentHash;
      if (op.op === 'delete') { if (current.deleted) throw Error('Delete File target does not exist: ' + op.path); changes.push({ path: op.path, bytes: Buffer.alloc(0), deleted: true, expectedHash: currentHash }); }
      else if (op.op === 'add') { if (!current.deleted) throw Error('Add File target already exists: ' + op.path); changes.push({ path: op.path, bytes: Buffer.from(op.content, 'utf8'), expectedHash: 'missing' }); }
      else { if (current.deleted) throw Error('Update File target does not exist: ' + op.path); changes.push({ path: op.path, bytes: Buffer.from(applyHunks(utf8(current.bytes), op.hunks), 'utf8'), expectedHash: currentHash }); }
    }
    if (changes.some(change => change.bytes.includes(0) || change.bytes.length > 2_000_000)) throw Error('Shared native patches accept UTF-8 files up to 2 MB without NUL.');
    if (changes.length > 1) {
      const committed = await sync.writeBatchContents(changes);
      return { applied: true, files: committed.files.map(item => ({ path: item.path, action: item.deleted ? 'deleted' : operations.find(op => op.path === item.path)?.op === 'add' ? 'added' : 'updated', bytes: item.deleted ? 0 : changes.find(change => change.path === item.path).bytes.length, hash: item.deleted ? null : item.hash })), changeSetId: committed.changeSetId };
    }
    const op = operations[0]; patchAction = op.op; file = op.path;
    const change = changes[0]; content = change.bytes.toString('utf8'); expectedHash = change.expectedHash; deleted = change.deleted === true;
  } else {
    file = args.path;
    if (name === 'write_file') content = args.content;
    else if (name === 'delete_file') { if ((await sync.localSnapshot(file)).deleted) throw Error('Delete File target does not exist.'); content = ''; }
    else if (name === 'replace_text' || name === 'apply_edits') {
      const current = await sync.localSnapshot(file); if (current.deleted) throw Error('File does not exist.');
      const source = utf8(current.bytes);
      if (name === 'replace_text') { if (typeof args.find !== 'string' || !args.find || typeof args.replacement !== 'string' || source.split(args.find).length !== 2) throw Error('find and replacement must be strings and find must match exactly one nonempty occurrence.'); content = source.replace(args.find, args.replacement); }
      else content = applyEdits(source, args.edits);
    }
  }
  if (typeof file !== 'string' || typeof content !== 'string') throw Error('Shared file operation arguments are invalid.');
  if (content.includes('\0') || Buffer.byteLength(content) > 2_000_000) throw Error('Shared native file tools accept UTF-8 content up to 2 MB without NUL.');
  const committed = await sync.writeContent(file, Buffer.from(content, 'utf8'), { expectedHash, deleted });
  if (name === 'delete_file') return { deleted: true, path: file, sharedRevision: committed.revision };
  if (name === 'apply_patch') return { applied: true, files: [{ path: file, action: patchAction === 'delete' ? 'deleted' : patchAction === 'add' ? 'added' : 'updated', bytes: committed.bytes, hash: committed.hash }], sharedRevision: committed.revision };
  if (name === 'apply_edits') return { path: file, bytes: committed.bytes, hash: committed.hash, edits: args.edits.length, replacements: args.edits.reduce((sum, edit) => sum + (edit.count === undefined ? 1 : edit.count), 0), sharedRevision: committed.revision };
  return { path: file, bytes: committed.bytes, hash: committed.hash, sharedRevision: committed.revision };
}

module.exports = { NAMES, definitions, execute };
