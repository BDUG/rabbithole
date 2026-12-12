'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const fsConstants = require('node:fs').constants;
const path = require('node:path');

const MAX_SOURCE_CHARS = 200_000;
const MAX_SOURCE_BYTES = 800_000;
const MAX_SCAN_FILES = 5000;
const MAX_SCAN_ENTRIES = 100_000;
const MAX_SCAN_DEPTH = 24;
const ANALYSIS_BATCH_CHARS = 42_000;
const ANALYSIS_BATCH_FILES = 8;
const ANALYSIS_SAMPLE_CHARS = 18_000;
const MAX_RELAY_WORKERS = 4;

const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.mdx', '.rst', '.adoc', '.asciidoc', '.json', '.jsonc', '.jsonl',
  '.csv', '.tsv', '.html', '.htm', '.xml', '.svg', '.py', '.pyi', '.js', '.jsx', '.mjs', '.cjs',
  '.ts', '.tsx', '.vue', '.svelte', '.rs', '.go', '.java', '.kt', '.kts', '.scala', '.c', '.h',
  '.cc', '.cpp', '.cxx', '.hpp', '.hh', '.cs', '.fs', '.php', '.rb', '.ex', '.exs', '.erl', '.hrl',
  '.swift', '.m', '.mm', '.sh', '.bash', '.zsh', '.fish', '.css', '.scss', '.less', '.yaml', '.yml',
  '.toml', '.ini', '.cfg', '.conf', '.properties', '.sql', '.graphql', '.gql', '.proto', '.lua', '.pl',
  '.r', '.jl', '.dart', '.elm', '.clj', '.cljs', '.excalidraw', '.log', '.make', '.mk', '.dockerfile',
]);

const SKIP_DIRECTORIES = new Set([
  '.git', '.hg', '.svn', '.suite-agent', '.codingagentlib-rust', '.suite-wormhole', 'node_modules',
  'vendor', 'dist', 'build', 'coverage', '.next', '.nuxt', '.cache', '.venv', 'venv', 'target',
  'out', 'bin', 'obj', 'Pods', 'DerivedData', '.pytest_cache', '.mypy_cache', '.ruff_cache', '.tox', '.turbo', '.gradle', '.terraform',
]);

function trimBlankLines(value) { return String(value || '').replace(/^\n+|\n+$/g, ''); }

function displaySource(root, file, isDirectory) {
  const rootName = path.basename(root).slice(0, 100) || 'source';
  const relative = isDirectory ? path.relative(root, file) : path.basename(file);
  return [rootName, relative].filter(Boolean).join('/').split(path.sep).join('/').replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 2000);
}

async function scanSources(uris) {
  if (!Array.isArray(uris) || !uris.length) return { files: [], skipped: 0 };
  const files = new Map();
  let skipped = 0;
  let scannedEntries = 0;
  const addFile = async (filePath, root, isDirectory) => {
    const stat = await fs.lstat(filePath);
    if (stat.isSymbolicLink() || !stat.isFile()) { skipped++; return; }
    const extension = path.extname(filePath).toLowerCase();
    if (!TEXT_EXTENSIONS.has(extension) && !['Makefile', 'Dockerfile', 'Justfile', 'Procfile'].includes(path.basename(filePath))) { skipped++; return; }
    if (stat.size > MAX_SOURCE_BYTES) { skipped++; return; }
    const absolute = path.resolve(filePath);
    const originKey = crypto.createHash('sha256').update(process.platform === 'win32' ? absolute.toLowerCase() : absolute).digest('hex');
    if (!files.has(originKey)) files.set(originKey, {
      filePath: absolute,
      originKey,
      source: displaySource(root, absolute, isDirectory),
      title: path.basename(absolute).slice(0, 200),
      bytes: stat.size,
      extension: extension || path.basename(absolute).toLowerCase(),
    });
    if (files.size > MAX_SCAN_FILES) throw Error('Folder scan found more than ' + MAX_SCAN_FILES + ' supported text files. Select a smaller folder or choose files directly.');
  };
  const visit = async (directory, root, depth) => {
    if (depth > MAX_SCAN_DEPTH) { skipped++; return; }
    const directoryStat = await fs.lstat(directory);
    if (directoryStat.isSymbolicLink() || !directoryStat.isDirectory()) { skipped++; return; }
    const entries = await fs.readdir(directory, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (++scannedEntries > MAX_SCAN_ENTRIES) throw Error('Folder scan exceeded ' + MAX_SCAN_ENTRIES + ' entries. Select a smaller folder.');
      if (entry.isSymbolicLink()) { skipped++; continue; }
      if (entry.isDirectory()) {
        if (SKIP_DIRECTORIES.has(entry.name) || entry.name.startsWith('.env')) { skipped++; continue; }
        await visit(path.join(directory, entry.name), root, depth + 1);
      } else if (entry.isFile()) {
        await addFile(path.join(directory, entry.name), root, true);
      }
    }
  };

  for (const uri of uris) {
    if (uri?.scheme !== 'file' || typeof uri.fsPath !== 'string' || !uri.fsPath) throw Error('Choose local files or folders from a filesystem workspace.');
    const selected = path.resolve(uri.fsPath);
    const stat = await fs.lstat(selected);
    if (stat.isSymbolicLink()) { skipped++; continue; }
    if (stat.isDirectory()) await visit(selected, selected, 0);
    else if (stat.isFile()) await addFile(selected, path.dirname(selected), false);
    else skipped++;
  }
  return { files: [...files.values()], skipped };
}

async function readSourceFile(file) {
  let handle;
  let buffer;
  try {
    handle = await fs.open(file.filePath, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
    const stat = await handle.stat();
    if (!stat.isFile()) throw Error('A selected source is no longer a regular file. Select it again before importing.');
    if (stat.size > MAX_SOURCE_BYTES) throw Error(file.source + ' is larger than 800 KB. Split it before adding it.');
    buffer = await handle.readFile();
  } catch (error) {
    if (error?.code === 'ELOOP') throw Error('A selected source became a symbolic link. Select a regular file before importing.');
    throw error;
  } finally { await handle?.close().catch(() => {}); }
  let content;
  try { content = new TextDecoder('utf-8', { fatal: true }).decode(buffer); }
  catch { throw Error(file.source + ' is not valid UTF-8 text. Binary files are not ingested.'); }
  if (!content.trim() || content.length > MAX_SOURCE_CHARS || /\0/.test(content)) throw Error(file.source + ' must contain plain text under 200,000 characters.');
  return { title: file.title, source: file.source, originKey: file.originKey, content };
}

function sampleContent(content, limit = ANALYSIS_SAMPLE_CHARS) {
  const text = String(content || '');
  if (text.length <= limit) return { text, omittedCharacters: 0 };
  const headSize = Math.ceil(limit * 0.7);
  const tailSize = limit - headSize;
  return { text: text.slice(0, headSize) + '\n\n[... ' + (text.length - limit) + ' characters omitted ...]\n\n' + text.slice(-tailSize), omittedCharacters: text.length - limit };
}

function proposalBatches(documents) {
  const batches = [];
  let batch = [];
  let chars = 0;
  for (const document of documents) {
    const sample = sampleContent(document.content);
    const size = sample.text.length;
    if (batch.length && (batch.length >= ANALYSIS_BATCH_FILES || chars + size > ANALYSIS_BATCH_CHARS)) {
      batches.push(batch);
      batch = [];
      chars = 0;
    }
    batch.push({ document, sample });
    chars += size;
  }
  if (batch.length) batches.push(batch);
  return batches;
}

function normalizeProposals(raw, documents, defaults = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || !Array.isArray(raw.plans)) throw Error('The Coding Agent did not return a chunking proposal.');
  const sizeDefault = Math.max(256, Math.min(8000, Math.round(Number(defaults.chunkSize) || 1500)));
  const overlapDefault = Math.max(0, Math.min(Math.floor(sizeDefault / 2), Math.round(Number(defaults.overlap) || 0)));
  const expected = new Map(documents.map(document => [document.id, document]));
  if (raw.plans.length !== documents.length) throw Error('The Coding Agent proposal must include one plan for every selected source.');
  const seen = new Set();
  return raw.plans.map((item, index) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error('Chunk proposal ' + (index + 1) + ' is invalid.');
    const sourceId = String(item.sourceId || '');
    const document = expected.get(sourceId);
    if (!document || seen.has(sourceId)) throw Error('Chunk proposal contains an unknown or duplicate source ID.');
    seen.add(sourceId);
    const strategy = ['markdown', 'code', 'paragraph', 'fixed'].includes(item.strategy) ? item.strategy : '';
    if (!strategy) throw Error('Chunk proposal for ' + document.title + ' has an unsupported strategy.');
    const chunkSize = Math.max(256, Math.min(8000, Math.round(Number(item.chunkSize) || sizeDefault)));
    const overlap = Math.max(0, Math.min(Math.floor(chunkSize / 2), Math.round(Number(item.overlap) || 0)));
    const rationale = typeof item.rationale === 'string' ? item.rationale.trim().slice(0, 600) : '';
    if (!rationale) throw Error('Chunk proposal for ' + document.title + ' needs a short rationale.');
    return { sourceId, revision: document.revision, strategy, chunkSize, overlap, rationale };
  });
}

function fixedChunks(value, size, overlap) {
  const text = trimBlankLines(String(value || '').replace(/\r\n?/g, '\n'));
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
    const chunk = trimBlankLines(text.slice(start, end));
    if (chunk) chunks.push(chunk);
    if (end >= text.length) break;
    start = Math.max(start + 1, end - overlap);
  }
  return chunks;
}

function splitUnits(text, strategy) {
  if (strategy === 'paragraph') return text.split(/\n\s*\n+/).map(trimBlankLines).filter(Boolean);
  if (strategy === 'markdown') {
    const lines = text.split('\n');
    const starts = [];
    for (let index = 0; index < lines.length; index++) {
      if (/^\s{0,3}#{1,6}\s+\S/.test(lines[index]) || (index + 1 < lines.length && /^\s{0,3}(?:=+|-{3,}|~{3,}|\^{3,})\s*$/.test(lines[index + 1]) && lines[index].trim())) starts.push(index);
    }
    if (!starts.length) return splitUnits(text, 'paragraph');
    if (starts[0] > 0) starts.unshift(0);
    starts.push(lines.length);
    return starts.slice(0, -1).map((start, index) => trimBlankLines(lines.slice(start, starts[index + 1]).join('\n'))).filter(Boolean);
  }
  if (strategy === 'code') {
    const lines = text.split('\n');
    const boundary = /^\s{0,4}(?:(?:export|pub(?:\([^)]*\))?|async|static|default|final|abstract|sealed|open|inline|virtual|const|constexpr|extern|unsafe|suspend)\s+)*(?:function|class|interface|type|const|let|var|def|async\s+def|fn|struct|enum|trait|impl|func|module|namespace|record|object|fun|val|var)\b|^\s{0,4}(?:func\s*\([^)]*\)\s*\w+|(?:public|private|protected)\s+(?:static\s+)?[\w<>,?\[\].]+\s+\w+\s*\()/;
    const starts = [];
    for (let index = 0; index < lines.length; index++) if (boundary.test(lines[index])) starts.push(index);
    if (starts.length < 2) return splitUnits(text, 'paragraph');
    if (starts[0] > 0) starts.unshift(0);
    starts.push(lines.length);
    return starts.slice(0, -1).map((start, index) => trimBlankLines(lines.slice(start, starts[index + 1]).join('\n'))).filter(Boolean);
  }
  return [text];
}

function packUnits(units, bodyLimit, size, overlap) {
  const groups = [];
  let current = '';
  const append = unit => {
    if (!unit) return;
    if (unit.length > bodyLimit) {
      if (current) { groups.push(current); current = ''; }
      groups.push(...fixedChunks(unit, bodyLimit, 0));
      return;
    }
    if (current && current.length + unit.length + 2 > bodyLimit) { groups.push(current); current = ''; }
    current = current ? current + '\n\n' + unit : unit;
  };
  for (const unit of units) append(unit);
  if (current) groups.push(current);
  if (!overlap) return groups;
  return groups.map((group, index) => {
    if (!index) return group;
    const previous = groups[index - 1];
    const tailLength = Math.min(overlap, Math.max(0, size - group.length - 1));
    if (!tailLength) return group;
    const tail = previous.slice(-tailLength).trim();
    return tail ? tail + '\n' + group : group;
  });
}

function chunkDocument(document, plan = {}, defaults = {}) {
  const chunkSize = Math.max(256, Math.min(8000, Math.round(Number(plan.chunkSize ?? defaults.chunkSize) || 1500)));
  const overlap = Math.max(0, Math.min(Math.floor(chunkSize / 2), Math.round(Number(plan.overlap ?? defaults.overlap) || 0)));
  const strategy = ['markdown', 'code', 'paragraph', 'fixed'].includes(plan.strategy) ? plan.strategy : 'fixed';
  const content = trimBlankLines(String(document?.content || '').replace(/\r\n?/g, '\n'));
  const chunks = strategy === 'fixed' ? fixedChunks(content, chunkSize, overlap) : packUnits(splitUnits(content, strategy), Math.max(256, chunkSize - overlap), chunkSize, overlap);
  return { strategy, chunkSize, overlap, chunks };
}

module.exports = {
  MAX_SOURCE_CHARS,
  MAX_SOURCE_BYTES,
  MAX_SCAN_FILES,
  MAX_SCAN_ENTRIES,
  ANALYSIS_BATCH_CHARS,
  ANALYSIS_SAMPLE_CHARS,
  MAX_RELAY_WORKERS,
  TEXT_EXTENSIONS,
  SKIP_DIRECTORIES,
  scanSources,
  readSourceFile,
  sampleContent,
  proposalBatches,
  normalizeProposals,
  fixedChunks,
  chunkDocument,
};
