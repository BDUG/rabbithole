'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const yazl = require('yazl');
const yauzl = require('yauzl');

const FORMAT = 'rabbithole-workspace-archive';
const VERSION = 1;
const MAX_FILES = 5000;
const MAX_FILE_BYTES = 10 * 1024 * 1024;
const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
const MAX_ARCHIVE_BYTES = 60 * 1024 * 1024;
const IGNORED = new Set(['.git', '.codingagentlib-rust', '.codingagentlib', '.suite-agent', '.ssh', '.aws', '.azure', 'node_modules', 'target', 'dist', 'build', '.venv', 'venv', '__pycache__']);
const SECRET_NAME = /^(?:\.env(?:\..*)?|id_(?:rsa|dsa|ecdsa|ed25519)(?:\.pub)?|\.npmrc|\.pypirc|.*service[-_]account.*|.*\.(?:pem|key|p12|pfx))$/i;
const SECRET_WORD = /(?:^|[._-])(?:credential|credentials|secret|secrets|token|tokens)(?:[._-]|$)/i;
const sensitivePart = value => SECRET_NAME.test(value) || SECRET_WORD.test(value);

function safePath(value) {
  if (typeof value !== 'string' || !value || value.includes('\\') || value.includes('\0') || value.startsWith('/') || /^[a-zA-Z]:/.test(value)) throw Error('Archive contains an invalid relative path.');
  const parts = value.split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || IGNORED.has(part))) throw Error('Archive contains a private or invalid path.');
  return parts.join('/');
}

async function collect(root, dir = root, prefix = '', out = []) {
  const entries = await fs.readdir(dir, { withFileTypes: true });
  entries.sort((a, b) => a.name.localeCompare(b.name));
  for (const entry of entries) {
    if (entry.isSymbolicLink() || IGNORED.has(entry.name)) continue;
    const relative = prefix ? prefix + '/' + entry.name : entry.name;
    if (entry.isDirectory() && !sensitivePart(entry.name)) await collect(root, path.join(dir, entry.name), relative, out);
    else if (entry.isFile() && !relative.split('/').some(sensitivePart)) {
      const stat = await fs.stat(path.join(root, relative));
      if (stat.size > MAX_FILE_BYTES) throw Error('Workspace file exceeds the 10 MiB archive limit: ' + relative);
      out.push(relative);
      if (out.length > MAX_FILES) throw Error('Workspace has more than 5,000 exportable files.');
    }
  }
  return out;
}

function sha(bytes) { return crypto.createHash('sha256').update(bytes).digest('hex'); }

async function exportArchive(root, destination) {
  root = path.resolve(root);
  const files = await collect(root);
  let total = 0;
  const manifest = { format: FORMAT, version: VERSION, createdAt: new Date().toISOString(), files: [] };
  const zip = new yazl.ZipFile();
  for (const relative of files) {
    const bytes = await fs.readFile(path.join(root, relative));
    total += bytes.length;
    if (total > MAX_TOTAL_BYTES) throw Error('Workspace export exceeds the 50 MiB total limit.');
    manifest.files.push({ path: relative, size: bytes.length, sha256: sha(bytes) });
    zip.addBuffer(bytes, 'files/' + relative, { mode: 0o100600 });
  }
  zip.addBuffer(Buffer.from(JSON.stringify(manifest, null, 2) + '\n'), 'manifest.json', { mode: 0o100600 });
  await new Promise((resolve, reject) => {
    const output = require('node:fs').createWriteStream(destination, { mode: 0o600, flags: 'wx' });
    output.on('error', reject);
    zip.outputStream.on('error', reject);
    output.on('close', resolve);
    zip.outputStream.pipe(output);
    zip.end();
  });
  const stat = await fs.stat(destination);
  if (stat.size > MAX_ARCHIVE_BYTES) { await fs.rm(destination, { force: true }); throw Error('Compressed workspace archive exceeds the 60 MiB limit.'); }
  return { fileCount: files.length, bytes: total };
}

function openZip(file) {
  return new Promise((resolve, reject) => yauzl.open(file, { lazyEntries: true, autoClose: false, decodeStrings: true, strictFileNames: true }, (error, zip) => error ? reject(error) : resolve(zip)));
}

function readEntry(zip, entry) {
  return new Promise((resolve, reject) => {
    zip.openReadStream(entry, (error, stream) => {
      if (error) return reject(error);
      const chunks = []; let size = 0;
      stream.on('data', chunk => { size += chunk.length; if (size > MAX_TOTAL_BYTES) stream.destroy(Error('Archive expands beyond the 50 MiB limit.')); else chunks.push(chunk); });
      stream.on('error', reject); stream.on('end', () => resolve(Buffer.concat(chunks)));
    });
  });
}

async function inspectArchive(file) {
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > MAX_ARCHIVE_BYTES) throw Error('Select a regular ZIP file no larger than 60 MiB.');
  const zip = await openZip(file);
  try {
    const entries = new Map(); let count = 0;
    const raw = await new Promise((resolve, reject) => {
      zip.on('error', reject);
      zip.on('entry', async entry => {
        try {
          if (++count > MAX_FILES + 1) throw Error('Archive has too many entries.');
          const name = entry.fileName;
          if (name.includes('\\') || name.startsWith('/') || /^[a-zA-Z]:/.test(name) || name.endsWith('/')) throw Error('Archive contains an unsupported path or directory entry.');
          const mode = (entry.externalFileAttributes >>> 16) & 0xffff;
          if ((mode & 0o170000) === 0o120000) throw Error('Archive contains a symbolic link.');
          if (entries.has(name)) throw Error('Archive contains duplicate entries.');
          if (entry.uncompressedSize > MAX_FILE_BYTES && name !== 'manifest.json') throw Error('Archive contains a file larger than 10 MiB.');
          if (name === 'manifest.json' && entry.uncompressedSize > 2 * 1024 * 1024) throw Error('Archive manifest exceeds 2 MiB.');
          entries.set(name, entry);
          zip.readEntry();
        } catch (error) { reject(error); }
      });
      zip.on('end', async () => {
        try { const manifestEntry = entries.get('manifest.json'); if (!manifestEntry) throw Error('Archive manifest is missing.'); resolve(await readEntry(zip, manifestEntry)); }
        catch (error) { reject(error); }
      });
      zip.readEntry();
    });
    const manifest = JSON.parse(raw.toString('utf8'));
    if (manifest?.format !== FORMAT || manifest.version !== VERSION || !Array.isArray(manifest.files) || manifest.files.length > MAX_FILES) throw Error('Unsupported or invalid workspace archive manifest.');
    let total = 0; const payloads = [], expected = new Set();
    for (const item of manifest.files) {
      const relative = safePath(item.path), archiveName = 'files/' + relative;
      if (expected.has(relative)) throw Error('Archive manifest contains duplicate paths.');
      expected.add(relative);
      const entry = entries.get(archiveName);
      if (!entry || entry.uncompressedSize !== item.size || !Number.isSafeInteger(item.size) || item.size < 0 || item.size > MAX_FILE_BYTES || !/^[a-f0-9]{64}$/.test(item.sha256 || '')) throw Error('Archive file metadata does not match: ' + relative);
      const bytes = await readEntry(zip, entry);
      if (bytes.length !== item.size || sha(bytes) !== item.sha256) throw Error('Archive integrity check failed: ' + relative);
      total += bytes.length;
      if (total > MAX_TOTAL_BYTES) throw Error('Archive expands beyond the 50 MiB total limit.');
      payloads.push({ path: relative, bytes });
    }
    if (entries.size !== payloads.length + 1) throw Error('Archive contains undeclared files.');
    return { manifest, payloads, totalBytes: total };
  } finally { zip.close(); }
}

async function applyArchive(root, payloads) {
  root = path.resolve(root);
  for (const item of payloads) {
    const relative = safePath(item.path), destination = path.resolve(root, ...relative.split('/'));
    const check = path.relative(root, destination);
    if (!check || check.startsWith('..' + path.sep) || path.isAbsolute(check)) throw Error('Archive path escapes the workspace.');
    let parent = root;
    const parts = relative.split('/');
    for (const part of parts.slice(0, -1)) {
      parent = path.join(parent, part);
      try { const st = await fs.lstat(parent); if (st.isSymbolicLink() || !st.isDirectory()) throw Error('Archive destination crosses a symlink or non-directory.'); }
      catch (error) { if (error.code !== 'ENOENT') throw error; await fs.mkdir(parent, { mode: 0o700 }); }
    }
    try { const st = await fs.lstat(destination); if (st.isSymbolicLink() || !st.isFile()) throw Error('Archive destination is not a regular file.'); }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    const temporary = destination + '.' + crypto.randomBytes(8).toString('hex') + '.import';
    try { await fs.writeFile(temporary, item.bytes, { mode: 0o600, flag: 'wx' }); await fs.rename(temporary, destination); }
    catch (error) { await fs.rm(temporary, { force: true }).catch(() => {}); throw error; }
  }
}

module.exports = { FORMAT, MAX_FILES, MAX_FILE_BYTES, MAX_TOTAL_BYTES, MAX_ARCHIVE_BYTES, exportArchive, inspectArchive, applyArchive, safePath };
