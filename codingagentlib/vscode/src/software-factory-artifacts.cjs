'use strict';

// Portable, bounded Git artifacts for shared software-factory runs. This
// module never checks out bundle content. Import writes verified objects only
// beneath the run's private refs/rabbithole namespace.
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const zlib = require('node:zlib');
const TaskWorktrees = require('./task-worktrees.cjs');

const FORMAT = 'rabbithole/factory-git-bundle/v1';
const CHUNK_BYTES = 768 * 1024;
const MAX_BUNDLE_BYTES = 64 * 1024 * 1024;
const MAX_UNCOMPRESSED_OBJECT_BYTES = 512 * 1024 * 1024;
const MAX_BUNDLE_OBJECTS = 100000;
const MAX_PREREQUISITES = 16;
const GIT_TIMEOUT = 5 * 60 * 1000;

function safeRunId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw Error('Factory bundle run ID is invalid.');
  return value;
}

function safeTaskId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw Error('Factory bundle task ID is invalid.');
  return value;
}

function normalizeCommitId(value, objectFormat) {
  const width = objectFormat === 'sha256' ? 64 : objectFormat === 'sha1' ? 40 : 0;
  if (!width || typeof value !== 'string' || !new RegExp(`^[a-f0-9]{${width}}$`).test(value)) throw Error('Factory bundle commit ID does not match the repository object format.');
  return value;
}

function artifactRef({ runId, artifactKind, taskId, commitId }) {
  safeRunId(runId);
  if (!['task_bundle', 'candidate_bundle'].includes(artifactKind)) throw Error('Factory Git artifact kind is invalid.');
  if (artifactKind === 'task_bundle') safeTaskId(taskId);
  else if (taskId !== null && taskId !== undefined) throw Error('Candidate bundle cannot name a task ID.');
  if (typeof commitId !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/.test(commitId)) throw Error('Factory bundle commit ID is invalid.');
  return artifactKind === 'task_bundle'
    ? `refs/rabbithole/factory-shared/${runId}/tasks/${taskId}/${commitId}`
    : `refs/rabbithole/factory-shared/${runId}/candidates/${commitId}`;
}

function normalizedPrerequisites(raw, objectFormat, commitId) {
  if (!Array.isArray(raw) || raw.length > MAX_PREREQUISITES) throw Error('Factory bundle prerequisite list is invalid or too large.');
  const values = raw.map(item => normalizeCommitId(item, objectFormat));
  if (new Set(values).size !== values.length || values.includes(commitId)) throw Error('Factory bundle prerequisite list contains a duplicate or the exported commit itself.');
  return values.sort();
}

async function objectFormat(repo) {
  const value = await TaskWorktrees.factoryGit(repo, ['rev-parse', '--show-object-format'], { timeout: GIT_TIMEOUT });
  if (!['sha1', 'sha256'].includes(value)) throw Error('Factory Git bundle object format is unsupported.');
  return value;
}

async function assertCommitAndPrerequisites(repo, commitId, prerequisites, format) {
  const resolved = await TaskWorktrees.factoryGit(repo, ['rev-parse', '--verify', `${commitId}^{commit}`], { timeout: GIT_TIMEOUT });
  if (resolved !== commitId) throw Error('Factory bundle commit did not resolve to the requested commit.');
  for (const prerequisite of prerequisites) {
    const prerequisiteCommit = await TaskWorktrees.factoryGit(repo, ['rev-parse', '--verify', `${prerequisite}^{commit}`], { timeout: GIT_TIMEOUT });
    if (prerequisiteCommit !== prerequisite) throw Error('Factory bundle prerequisite is not a commit in the local repository.');
    await TaskWorktrees.factoryGit(repo, ['merge-base', '--is-ancestor', prerequisite, commitId], { timeout: GIT_TIMEOUT });
  }
  return format;
}

async function assertPrerequisitesAvailable(repo, prerequisites, format) {
  for (const prerequisite of prerequisites) {
    normalizeCommitId(prerequisite, format);
    const prerequisiteCommit = await TaskWorktrees.factoryGit(repo, ['rev-parse', '--verify', `${prerequisite}^{commit}`], { timeout: GIT_TIMEOUT });
    if (prerequisiteCommit !== prerequisite) throw Error('Factory bundle prerequisite is not a commit in the local repository.');
  }
}

function parseBundleHeader(bytes, expected) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 16 || bytes.length > MAX_BUNDLE_BYTES) throw Error('Factory Git bundle exceeds its compressed-byte limit or is truncated.');
  const separator = bytes.indexOf(Buffer.from('\n\n'));
  if (separator < 0 || separator > 64 * 1024) throw Error('Factory Git bundle header is missing or exceeds its size limit.');
  const header = bytes.subarray(0, separator).toString('utf8');
  if (Buffer.from(header, 'utf8').compare(bytes.subarray(0, separator)) !== 0) throw Error('Factory Git bundle header is not valid UTF-8.');
  const lines = header.split('\n');
  const version = lines.shift();
  if (version !== '# v2 git bundle' && version !== '# v3 git bundle') throw Error('Factory Git bundle version is unsupported.');
  const capabilities = [], prerequisiteIds = [], refs = [];
  for (const line of lines) {
    if (line.startsWith('@')) {
      const match = /^@([A-Za-z0-9-]+)(?:=(.*))?$/.exec(line);
      if (!match) throw Error('Factory Git bundle has an invalid capability line.');
      capabilities.push([match[1], match[2] ?? null]);
      continue;
    }
    if (line.startsWith('-')) {
      const match = /^-([a-f0-9]{40}|[a-f0-9]{64})(?: .{0,1024})?$/.exec(line);
      if (!match) throw Error('Factory Git bundle has an invalid prerequisite line.');
      prerequisiteIds.push(match[1]);
      continue;
    }
    const match = /^([a-f0-9]{40}|[a-f0-9]{64}) (refs\/[A-Za-z0-9._/-]+)$/.exec(line);
    if (!match) throw Error('Factory Git bundle has an invalid advertised ref.');
    refs.push({ commitId: match[1], ref: match[2] });
  }
  const expectedWidth = expected.objectFormat === 'sha256' ? 64 : 40;
  if ([...prerequisiteIds, ...refs.map(item => item.commitId)].some(id => id.length !== expectedWidth)) throw Error('Factory Git bundle mixes object ID formats.');
  if (version === '# v2 git bundle' && expected.objectFormat !== 'sha1') throw Error('Git bundle v2 cannot represent this repository object format.');
  if (version === '# v3 git bundle') {
    const formats = capabilities.filter(([key]) => key === 'object-format');
    if (formats.length !== 1 || formats[0][1] !== expected.objectFormat || capabilities.some(([key]) => key !== 'object-format')) throw Error('Factory Git bundle capabilities do not match the repository object format.');
  } else if (capabilities.length) throw Error('Git bundle v2 cannot contain capabilities.');
  if (new Set(prerequisiteIds).size !== prerequisiteIds.length) throw Error('Factory Git bundle repeats a prerequisite.');
  if (refs.length !== 1 || refs[0].ref !== expected.expectedRef || refs[0].commitId !== expected.commitId) throw Error('Factory Git bundle must advertise only its expected ref and commit.');
  const prerequisites = [...prerequisiteIds].sort();
  if (JSON.stringify(prerequisites) !== JSON.stringify(expected.prerequisiteCommitIds)) throw Error('Factory Git bundle prerequisites do not match the authorized descriptor.');
  const packOffset = separator + 2;
  if (bytes.subarray(packOffset, packOffset + 4).toString('ascii') !== 'PACK') throw Error('Factory Git bundle pack data is missing.');
  return { version: version.slice(2, 4), packOffset, packBytes: bytes.length - packOffset, prerequisites, refs };
}

async function privateTempDirectory(prefix) {
  const directory = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  if (process.platform !== 'win32') await fs.chmod(directory, 0o700);
  return directory;
}

function readPackSize(pack, offset, end, { delta = false } = {}) {
  let value = 0n, shift = 0n, byte, count = 0;
  do {
    if (offset >= end || count++ >= 10) throw Error('Factory Git pack contains a truncated or oversized object-size integer.');
    byte = pack[offset++];
    if (delta) {
      value |= BigInt(byte & 0x7f) << shift;
      shift += 7n;
    } else {
      value |= BigInt(byte & (count === 1 ? 0x0f : 0x7f)) << shift;
      shift += count === 1 ? 4n : 7n;
    }
  } while (byte & 0x80);
  if (value > BigInt(Number.MAX_SAFE_INTEGER)) throw Error('Factory Git pack object size exceeds the host integer limit.');
  return { value: Number(value), nextOffset: offset };
}

function preflightBundlePack(pack, objectFormat) {
  const hashBytes = objectFormat === 'sha256' ? 32 : 20;
  if (!Buffer.isBuffer(pack) || pack.length < 12 + hashBytes || pack.subarray(0, 4).toString('ascii') !== 'PACK') throw Error('Factory Git bundle pack header is invalid.');
  const version = pack.readUInt32BE(4), objectCount = pack.readUInt32BE(8);
  if (![2, 3].includes(version) || objectCount < 1 || objectCount > MAX_BUNDLE_OBJECTS) throw Error('Factory Git pack version or object count is unsupported or exceeds its limit.');
  const packEnd = pack.length - hashBytes;
  let offset = 12, declaredBytes = 0, uncompressedObjectBytes = 0;
  for (let index = 0; index < objectCount; index++) {
    const entryOffset = offset;
    if (offset >= packEnd) throw Error('Factory Git pack ended before its declared object count.');
    let byte = pack[offset++], type = (byte >>> 4) & 7;
    let objectSize = byte & 0x0f, shift = 4, extraBytes = 0;
    while (byte & 0x80) {
      if (offset >= packEnd || extraBytes++ >= 8) throw Error('Factory Git pack contains an invalid object-size header.');
      byte = pack[offset++];
      objectSize += (byte & 0x7f) * (2 ** shift);
      shift += 7;
      if (!Number.isSafeInteger(objectSize)) throw Error('Factory Git pack object size exceeds the host integer limit.');
    }
    if (![1, 2, 3, 4, 6, 7].includes(type) || objectSize > MAX_UNCOMPRESSED_OBJECT_BYTES) throw Error('Factory Git pack contains an unsupported type or an oversized object.');
    if (type === 6) {
      if (offset >= packEnd) throw Error('Factory Git pack contains a truncated offset-delta base.');
      byte = pack[offset++];
      let distance = byte & 0x7f, groups = 0;
      while (byte & 0x80) {
        if (offset >= packEnd || groups++ >= 8) throw Error('Factory Git pack contains an invalid offset-delta base.');
        byte = pack[offset++];
        distance = (distance + 1) * 128 + (byte & 0x7f);
        if (!Number.isSafeInteger(distance)) throw Error('Factory Git pack offset-delta base exceeds the host integer limit.');
      }
      if (distance < 1 || distance > entryOffset - 12) throw Error('Factory Git pack offset-delta base is outside the preceding pack data.');
    } else if (type === 7) {
      if (offset + hashBytes > packEnd) throw Error('Factory Git pack contains a truncated reference-delta base.');
      offset += hashBytes;
    }
    if (declaredBytes + objectSize > MAX_UNCOMPRESSED_OBJECT_BYTES) throw Error('Factory Git pack exceeds its preflight expanded-byte limit.');
    declaredBytes += objectSize;
    let inflated;
    try {
      inflated = zlib.inflateRawSync(pack.subarray(offset, packEnd), { info: true, maxOutputLength: objectSize + 1 });
    } catch (error) {
      throw Error('Factory Git pack entry failed bounded decompression: ' + String(error.message || error).slice(0, 200));
    }
    const body = inflated?.buffer, consumed = inflated?.engine?.bytesWritten;
    if (!Buffer.isBuffer(body) || body.length !== objectSize || !Number.isSafeInteger(consumed) || consumed < 1 || consumed > packEnd - offset) throw Error('Factory Git pack entry has an invalid compressed length or expanded size.');
    offset += consumed;
    if (type === 6 || type === 7) {
      const base = readPackSize(body, 0, body.length, { delta: true });
      const target = readPackSize(body, base.nextOffset, body.length, { delta: true });
      if (base.value > MAX_UNCOMPRESSED_OBJECT_BYTES || target.value > MAX_UNCOMPRESSED_OBJECT_BYTES
        || uncompressedObjectBytes + target.value > MAX_UNCOMPRESSED_OBJECT_BYTES) throw Error('Factory Git pack delta target exceeds its preflight expanded-byte limit.');
      uncompressedObjectBytes += target.value;
    } else {
      if (uncompressedObjectBytes + objectSize > MAX_UNCOMPRESSED_OBJECT_BYTES) throw Error('Factory Git pack exceeds its preflight expanded-byte limit.');
      uncompressedObjectBytes += objectSize;
    }
  }
  if (offset !== packEnd) throw Error('Factory Git pack object count does not consume the exact pack data.');
  return { objectCount, uncompressedObjectBytes };
}

async function measureBundlePack(repo, bytes, packOffset) {
  const TaskWorktrees = require('./task-worktrees.cjs');
  const format = await objectFormat(repo);
  const preflight = preflightBundlePack(bytes.subarray(packOffset), format);
  const scratch = await privateTempDirectory('rabbithole-factory-bundle-measure-');
  const scratchRepo = path.join(scratch, 'repo');
  try {
    await fs.mkdir(scratchRepo, { mode: 0o700 });
    await TaskWorktrees.factoryGit(scratchRepo, ['init', '--bare', ...(format === 'sha256' ? ['--object-format=sha256'] : [])], { timeout: GIT_TIMEOUT });
    const commonDir = await TaskWorktrees.factoryGit(repo, ['rev-parse', '--git-common-dir'], { timeout: GIT_TIMEOUT });
    const commonPath = await fs.realpath(path.resolve(repo, commonDir));
    const objectDirectory = path.join(commonPath, 'objects');
    const objectStat = await fs.lstat(objectDirectory);
    if (!objectStat.isDirectory() || objectStat.isSymbolicLink()) throw Error('Factory bundle verification needs a real local Git object directory.');
    if (objectDirectory.includes('\n') || objectDirectory.includes('\r')) throw Error('Factory bundle verification cannot use a Git object path containing line breaks.');
    const scratchObjects = path.join(scratchRepo, 'objects');
    const infoDirectory = path.join(scratchObjects, 'info');
    await fs.mkdir(infoDirectory, { recursive: true, mode: 0o700 });
    await fs.writeFile(path.join(infoDirectory, 'alternates'), objectDirectory + '\n', { mode: 0o600, flag: 'wx' });
    const indexed = await TaskWorktrees.factoryGitIndexPack(scratchRepo, bytes.subarray(packOffset), {
      timeout: GIT_TIMEOUT, maxBuffer: 1024 * 1024,
    });
    const packId = indexed.toString('utf8').trim();
    if (!/^[a-f0-9]{40,64}$/.test(packId)) throw Error('Factory bundle pack indexer returned an invalid object-pack ID.');
    const packDirectory = path.join(scratchObjects, 'pack');
    const entries = await fs.readdir(packDirectory, { withFileTypes: true });
    const indexFiles = entries.filter(entry => /^pack-[a-f0-9]{40,64}\.idx$/.test(entry.name));
    if (indexFiles.length !== 1 || entries.some(entry => entry.isSymbolicLink() || !entry.isFile() && !entry.isDirectory())) throw Error('Factory bundle import did not produce exactly one regular Git pack index.');
    if (indexFiles[0].name !== `pack-${packId}.idx`) throw Error('Factory bundle index does not match the indexed pack ID.');
    const indexPath = path.join(packDirectory, indexFiles[0].name);
    const verifyOutput = await TaskWorktrees.factoryGit(scratchRepo, ['verify-pack', '-v', indexPath], {
      timeout: GIT_TIMEOUT, maxBuffer: 24 * 1024 * 1024,
    });
    let objectCount = 0, uncompressedObjectBytes = 0;
    for (const line of verifyOutput.split(/\r?\n/)) {
      const match = /^([a-f0-9]{40}|[a-f0-9]{64}) (commit|tree|blob|tag) ([0-9]+) ([0-9]+) ([0-9]+)(?: .*)?$/.exec(line);
      if (!match) continue;
      objectCount++;
      uncompressedObjectBytes += Number(match[3]);
      if (!Number.isSafeInteger(uncompressedObjectBytes) || objectCount > MAX_BUNDLE_OBJECTS || uncompressedObjectBytes > MAX_UNCOMPRESSED_OBJECT_BYTES) {
        throw Error('Factory Git bundle exceeds its verified object-count or uncompressed-object-byte limit.');
      }
    }
    if (!objectCount) throw Error('Factory Git bundle contained no indexed Git objects.');
    if (objectCount !== preflight.objectCount || uncompressedObjectBytes !== preflight.uncompressedObjectBytes) throw Error('Git indexed object accounting does not match the bounded bundle preflight.');
    return { objectCount, uncompressedObjectBytes };
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

function validateDescriptor(descriptor) {
  const allowed = ['format', 'runId', 'artifactKind', 'taskId', 'fencingNumber', 'expectedRef', 'commitId', 'objectFormat', 'prerequisiteCommitIds', 'byteLength', 'chunkCount', 'sha256', 'packBytes', 'objectCount', 'uncompressedObjectBytes'];
  if (!descriptor || typeof descriptor !== 'object' || Array.isArray(descriptor) || Object.keys(descriptor).some(key => !allowed.includes(key))
    || descriptor.format !== FORMAT || !Number.isSafeInteger(descriptor.fencingNumber) || descriptor.fencingNumber < 1
    || !Number.isSafeInteger(descriptor.byteLength) || descriptor.byteLength < 1 || descriptor.byteLength > MAX_BUNDLE_BYTES
    || !Number.isSafeInteger(descriptor.chunkCount) || descriptor.chunkCount !== Math.ceil(descriptor.byteLength / CHUNK_BYTES)
    || !/^[a-f0-9]{64}$/.test(descriptor.sha256 || '') || !Number.isSafeInteger(descriptor.packBytes) || descriptor.packBytes < 1 || descriptor.packBytes > descriptor.byteLength
    || !Number.isSafeInteger(descriptor.objectCount) || descriptor.objectCount < 1 || descriptor.objectCount > MAX_BUNDLE_OBJECTS
    || !Number.isSafeInteger(descriptor.uncompressedObjectBytes) || descriptor.uncompressedObjectBytes < 1 || descriptor.uncompressedObjectBytes > MAX_UNCOMPRESSED_OBJECT_BYTES) throw Error('Factory Git bundle descriptor is invalid or exceeds its limits.');
  safeRunId(descriptor.runId);
  const commitId = normalizeCommitId(descriptor.commitId, descriptor.objectFormat);
  const prerequisites = normalizedPrerequisites(descriptor.prerequisiteCommitIds, descriptor.objectFormat, commitId);
  if (JSON.stringify(prerequisites) !== JSON.stringify(descriptor.prerequisiteCommitIds)) throw Error('Factory Git bundle prerequisites must use canonical sorted order.');
  const expectedRef = artifactRef({ runId: descriptor.runId, artifactKind: descriptor.artifactKind, taskId: descriptor.taskId, commitId });
  if (descriptor.expectedRef !== expectedRef) throw Error('Factory Git bundle ref is outside its isolated run namespace.');
  return descriptor;
}

async function verifyBundle({ repo, bytes, descriptor } = {}) {
  const data = Buffer.isBuffer(bytes) ? Buffer.from(bytes) : bytes instanceof Uint8Array ? Buffer.from(bytes) : null;
  validateDescriptor(descriptor);
  if (!data || data.length !== descriptor.byteLength || data.length > MAX_BUNDLE_BYTES
    || crypto.createHash('sha256').update(data).digest('hex') !== descriptor.sha256) throw Error('Factory Git bundle bytes do not match their content-addressed descriptor.');
  const format = await objectFormat(repo);
  if (format !== descriptor.objectFormat) throw Error('Factory Git bundle object format differs from the target repository.');
  normalizeCommitId(descriptor.commitId, format);
  const parsed = parseBundleHeader(data, descriptor);
  if (parsed.packBytes !== descriptor.packBytes) throw Error('Factory Git bundle compressed pack length does not match its descriptor.');
  await assertPrerequisitesAvailable(repo, descriptor.prerequisiteCommitIds, format);
  const directory = await privateTempDirectory('rabbithole-factory-bundle-verify-');
  const bundlePath = path.join(directory, 'artifact.bundle');
  try {
    await fs.writeFile(bundlePath, data, { mode: 0o600, flag: 'wx' });
    await TaskWorktrees.factoryGit(repo, ['bundle', 'verify', bundlePath], { timeout: GIT_TIMEOUT, maxBuffer: 2 * 1024 * 1024 });
    const listed = await TaskWorktrees.factoryGit(repo, ['bundle', 'list-heads', bundlePath], { timeout: GIT_TIMEOUT, maxBuffer: 64 * 1024 });
    if (listed.trim() !== `${descriptor.commitId} ${descriptor.expectedRef}`) throw Error('Git bundle list-heads does not match its exact authorized ref and commit.');
    const measured = await measureBundlePack(repo, data, parsed.packOffset);
    if (measured.objectCount !== descriptor.objectCount || measured.uncompressedObjectBytes !== descriptor.uncompressedObjectBytes) throw Error('Factory Git bundle object counts do not match their descriptor.');
    return { ...descriptor, ...measured };
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function createBundle({ repo, runId, artifactKind, taskId = null, fencingNumber, commitId, prerequisiteCommitIds = [] } = {}) {
  if (!Number.isSafeInteger(fencingNumber) || fencingNumber < 1) throw Error('Factory bundle fencing number is invalid.');
  const format = await objectFormat(repo);
  normalizeCommitId(commitId, format);
  const prerequisites = normalizedPrerequisites(prerequisiteCommitIds, format, commitId);
  await assertCommitAndPrerequisites(repo, commitId, prerequisites, format);
  const expectedRef = artifactRef({ runId, artifactKind, taskId, commitId });
  await TaskWorktrees.factoryGit(repo, ['check-ref-format', expectedRef], { timeout: GIT_TIMEOUT });
  const existing = await TaskWorktrees.factoryGit(repo, ['for-each-ref', '--format=%(objectname)', expectedRef], { timeout: GIT_TIMEOUT });
  if (existing && existing !== commitId) throw Error('An isolated factory bundle ref already points to another commit.');
  if (!existing) await TaskWorktrees.factoryGit(repo, ['update-ref', expectedRef, commitId], { timeout: GIT_TIMEOUT });
  const directory = await privateTempDirectory('rabbithole-factory-bundle-create-');
  const bundlePath = path.join(directory, 'artifact.bundle');
  try {
    const version = format === 'sha256' ? '--version=3' : '--version=2';
    await TaskWorktrees.factoryGit(repo, ['bundle', 'create', version, bundlePath, expectedRef, ...prerequisites.map(id => '^' + id)], {
      timeout: GIT_TIMEOUT, maxBuffer: 2 * 1024 * 1024,
    });
    const bytes = await fs.readFile(bundlePath);
    if (bytes.length > MAX_BUNDLE_BYTES) throw Error('Factory Git bundle exceeds its 64 MiB compressed-artifact limit.');
    const parsed = parseBundleHeader(bytes, { objectFormat: format, expectedRef, commitId, prerequisiteCommitIds: prerequisites });
    const measured = await measureBundlePack(repo, bytes, parsed.packOffset);
    const descriptor = {
      format: FORMAT, runId, artifactKind, taskId: artifactKind === 'task_bundle' ? taskId : null,
      fencingNumber, expectedRef, commitId, objectFormat: format, prerequisiteCommitIds: prerequisites,
      byteLength: bytes.length, chunkCount: Math.ceil(bytes.length / CHUNK_BYTES),
      sha256: crypto.createHash('sha256').update(bytes).digest('hex'), packBytes: parsed.packBytes,
      objectCount: measured.objectCount, uncompressedObjectBytes: measured.uncompressedObjectBytes,
    };
    validateDescriptor(descriptor);
    await verifyBundle({ repo, bytes, descriptor });
    return { descriptor, bytes };
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

async function importBundle({ repo, bytes, descriptor } = {}) {
  const data = Buffer.isBuffer(bytes) ? Buffer.from(bytes) : bytes instanceof Uint8Array ? Buffer.from(bytes) : null;
  await verifyBundle({ repo, bytes: data, descriptor });
  const existing = await TaskWorktrees.factoryGit(repo, ['for-each-ref', '--format=%(objectname)', descriptor.expectedRef], { timeout: GIT_TIMEOUT });
  if (existing) {
    if (existing !== descriptor.commitId) throw Error('The isolated factory import ref already points to a different commit.');
    return { status: 'already_imported', ref: descriptor.expectedRef, commitId: existing, descriptor };
  }
  const directory = await privateTempDirectory('rabbithole-factory-bundle-import-');
  const bundlePath = path.join(directory, 'artifact.bundle');
  try {
    await fs.writeFile(bundlePath, data, { mode: 0o600, flag: 'wx' });
    await TaskWorktrees.factoryGit(repo, ['fetch', '--no-tags', '--no-recurse-submodules', bundlePath, `${descriptor.expectedRef}:${descriptor.expectedRef}`], {
      timeout: GIT_TIMEOUT, maxBuffer: 2 * 1024 * 1024,
    });
    const imported = await TaskWorktrees.factoryGit(repo, ['rev-parse', '--verify', `${descriptor.expectedRef}^{commit}`], { timeout: GIT_TIMEOUT });
    if (imported !== descriptor.commitId) throw Error('Imported factory ref does not resolve to the authorized commit. No checkout was performed.');
    return { status: 'imported', ref: descriptor.expectedRef, commitId: imported, descriptor };
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

module.exports = {
  FORMAT, CHUNK_BYTES, MAX_BUNDLE_BYTES, MAX_UNCOMPRESSED_OBJECT_BYTES, MAX_BUNDLE_OBJECTS,
  artifactRef, parseBundleHeader, validateDescriptor, preflightBundlePack, createBundle, verifyBundle, importBundle,
};
