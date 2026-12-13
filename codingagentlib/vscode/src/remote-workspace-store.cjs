'use strict';

// Small, dependency-free document adapter for the shared RabbitHole workspace
// store. Most records are immutable revisions: concurrent writers create
// siblings instead of overwriting one another. The coordination head is the
// only mutable record and uses provider conditional writes.
const crypto = require('node:crypto');
const FactoryArtifacts = require('./software-factory-artifacts.cjs');
const MultiplexerEvaluations = require('./multiplexer-evaluations.cjs');

const SCHEMA_VERSION = 1;
const SCHEMA_VERSION_V2 = 2;
const SCHEMA_VERSION_V3 = 3;
const MAX_RECORD_BYTES = 2 * 1024 * 1024;
const MAX_FACTORY_ARTIFACT_BYTES = 64 * 1024 * 1024;
const MAX_FACTORY_ARTIFACT_CHUNK_BYTES = 768 * 1024;
const MAX_FACTORY_RUN_ARTIFACT_BYTES = 512 * 1024 * 1024;
const MAX_FACTORY_RUN_BUNDLE_UNCOMPRESSED_BYTES = FactoryArtifacts.MAX_UNCOMPRESSED_OBJECT_BYTES;
const MAX_FACTORY_RUN_BUNDLE_OBJECTS = FactoryArtifacts.MAX_BUNDLE_OBJECTS;
const PROVIDERS = new Set(['qdrant', 'weaviate', 'opensearch', 'elasticsearch', 'surrealdb']);
const LEGACY_RECORD_TYPES = Object.freeze(['workspace_manifest', 'workspace_file', 'workspace_revision', 'workspace_change_set', 'agent_session', 'session_page', 'multiplexer_board', 'multiplexer_followups', 'migration_journal', 'migration_lock']);
const FACTORY_RECORD_TYPES = Object.freeze(['workspace_coordination_head', 'factory_run_transition', 'factory_run_registry', 'factory_run_artifact_chunk']);
const RECORD_TYPES = new Set([...LEGACY_RECORD_TYPES, ...FACTORY_RECORD_TYPES, 'multiplexer_evaluations']);
const V2_RECORD_TYPES = new Set(FACTORY_RECORD_TYPES);
const V3_RECORD_TYPES = new Set(['multiplexer_evaluations']);
const V2_MANIFEST_RECORD_TYPES = Object.freeze([...LEGACY_RECORD_TYPES, ...FACTORY_RECORD_TYPES].sort());
const SCHEMA_MANIFEST = Object.freeze({ version: SCHEMA_VERSION_V3, supportedVersions: Object.freeze([SCHEMA_VERSION, SCHEMA_VERSION_V2, SCHEMA_VERSION_V3]), recordTypes: Object.freeze([...RECORD_TYPES]), fields: Object.freeze({ schemaVersion: 'integer', tenantId: 'keyword', workspaceId: 'keyword', recordType: 'keyword', recordId: 'keyword', revision: 'keyword', parentRevision: 'keyword', createdAt: 'date', updatedAt: 'date', actorId: 'keyword', contentHash: 'keyword', payload: 'bounded-json' }) });
const SAFE_NAME = /^[a-zA-Z][a-zA-Z0-9_-]{0,62}$/;
const SAFE_ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/;
const safeId = value => typeof value === 'string' && SAFE_ID.test(value);
function canonicalJson(value) {
  return JSON.stringify(value, (key, item) => item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.keys(item).sort().map(name => [name, item[name]])) : item);
}
function payloadHash(payload, provider) {
  return crypto.createHash('sha256').update(provider === 'surrealdb' ? canonicalJson(payload) : JSON.stringify(payload)).digest('hex');
}

function exactFields(value, allowed, label) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || Object.keys(value).some(key => !allowed.includes(key))) throw Error(label + ' has an invalid shape.');
}

function validFactoryArtifactDescriptor(item, payload, expectedHash) {
  try {
    exactFields(item, ['artifactHash', 'artifactKind', 'taskId', 'byteLength', 'bundleDescriptor'], 'Factory transition artifact descriptor');
    if (item.artifactHash !== expectedHash || !['manifest', 'task_bundle', 'candidate_bundle'].includes(item.artifactKind)
      || (item.artifactKind === 'task_bundle' ? !/^[A-Za-z0-9_-]{1,100}$/.test(item.taskId || '') : item.taskId !== null)
      || !Number.isSafeInteger(item.byteLength) || item.byteLength < 1 || item.byteLength > MAX_FACTORY_ARTIFACT_BYTES) return false;
    if (item.artifactKind === 'manifest') return item.bundleDescriptor === null;
    FactoryArtifacts.validateDescriptor(item.bundleDescriptor);
    return item.bundleDescriptor.runId === payload.runId && item.bundleDescriptor.artifactKind === item.artifactKind
      && item.bundleDescriptor.taskId === item.taskId && item.bundleDescriptor.fencingNumber === payload.fencingNumber
      && item.bundleDescriptor.byteLength === item.byteLength && item.bundleDescriptor.sha256 === item.artifactHash;
  } catch { return false; }
}

function validatePayload(type, payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw Error('Database record payload must be an object.');
  if (type === 'workspace_manifest') {
    exactFields(payload, ['format', 'tenantId', 'workspaceId', 'provider', 'collection', 'schemaVersion', 'recordTypes'], 'Workspace manifest payload');
    const expectedTypes = payload.schemaVersion === SCHEMA_VERSION ? LEGACY_RECORD_TYPES : payload.schemaVersion === SCHEMA_VERSION_V2 ? V2_MANIFEST_RECORD_TYPES : payload.schemaVersion === SCHEMA_VERSION_V3 ? [...RECORD_TYPES].sort() : [];
    const expectedFormat = payload.schemaVersion === SCHEMA_VERSION ? 'rabbithole-workspace/v1' : payload.schemaVersion === SCHEMA_VERSION_V2 ? 'rabbithole-workspace/v2' : 'rabbithole-workspace/v3';
    if (payload.format !== expectedFormat || !safeId(payload.tenantId) || !safeId(payload.workspaceId) || !PROVIDERS.has(payload.provider) || !SAFE_NAME.test(payload.collection || '') || !Array.isArray(payload.recordTypes) || JSON.stringify(payload.recordTypes) !== JSON.stringify([...expectedTypes].sort())) throw Error('Workspace manifest is invalid or incompatible.');
  } else if (type === 'workspace_coordination_head') {
    exactFields(payload, ['format', 'boardRevisionHash', 'completedRunsRootHash', 'fencingNumber', 'activeRun'], 'Workspace coordination head payload');
    if (payload.format !== 'rabbithole/workspace-coordination-head/v1'
      || payload.boardRevisionHash !== null && !/^[a-f0-9]{64}$/.test(payload.boardRevisionHash || '')
      || payload.completedRunsRootHash !== null && !/^[a-f0-9]{64}$/.test(payload.completedRunsRootHash || '')
      || !Number.isSafeInteger(payload.fencingNumber) || payload.fencingNumber < 0
      || payload.activeRun !== null && (!payload.activeRun || typeof payload.activeRun !== 'object' || Array.isArray(payload.activeRun))) throw Error('Workspace coordination head metadata is invalid.');
    if (payload.activeRun !== null) {
      const active = payload.activeRun;
      exactFields(active, ['runId', 'ownerActorId', 'leaseExpiresAt', 'fencingNumber', 'taskIds', 'manifestHash', 'transitionHash', 'status', 'publicationPhase', 'publicationAttemptId', 'artifactBytes', 'bundleUncompressedBytes', 'bundleObjectCount'], 'Active factory run claim');
      if (!safeId(active.runId) || !safeId(active.ownerActorId) || !Number.isSafeInteger(active.leaseExpiresAt) || active.leaseExpiresAt < 1
        || active.fencingNumber !== payload.fencingNumber || !Array.isArray(active.taskIds) || active.taskIds.length < 1 || active.taskIds.length > 100
        || new Set(active.taskIds).size !== active.taskIds.length || active.taskIds.some(id => !/^[A-Za-z0-9_-]{1,100}$/.test(id))
        || !/^[a-f0-9]{64}$/.test(active.manifestHash || '') || !/^[a-f0-9]{64}$/.test(active.transitionHash || '')
        || !['authorized', 'integrating', 'integration_conflict', 'integrated', 'verified', 'reviewed', 'publishing'].includes(active.status)
        || !['none', 'push_pending', 'push_uncertain', 'push_verified', 'pr_create_pending', 'pr_create_uncertain', 'published'].includes(active.publicationPhase)
        || active.publicationAttemptId !== null && !safeId(active.publicationAttemptId)
        || active.publicationPhase === 'none' && (active.status === 'publishing' || active.publicationAttemptId !== null)
        || active.publicationPhase !== 'none' && (active.status !== 'publishing' || active.publicationAttemptId === null)
        || active.artifactBytes !== undefined && (!Number.isSafeInteger(active.artifactBytes) || active.artifactBytes < 0 || active.artifactBytes > MAX_FACTORY_RUN_ARTIFACT_BYTES)
        || active.bundleUncompressedBytes !== undefined && (!Number.isSafeInteger(active.bundleUncompressedBytes) || active.bundleUncompressedBytes < 0 || active.bundleUncompressedBytes > MAX_FACTORY_RUN_BUNDLE_UNCOMPRESSED_BYTES)
        || active.bundleObjectCount !== undefined && (!Number.isSafeInteger(active.bundleObjectCount) || active.bundleObjectCount < 0 || active.bundleObjectCount > MAX_FACTORY_RUN_BUNDLE_OBJECTS)) throw Error('Active factory run claim is invalid.');
    }
  } else if (type === 'factory_run_transition') {
    exactFields(payload, ['format', 'runId', 'sequence', 'fencingNumber', 'transitionType', 'manifestHash', 'artifactHashes', 'artifactDescriptors', 'createdAt', 'artifactBytes', 'bundleUncompressedBytes', 'bundleObjectCount', 'status', 'publicationPhase', 'publicationAttemptId'], 'Factory run transition payload');
    if (payload.format !== 'rabbithole/factory-run-transition/v1' || !safeId(payload.runId) || !Number.isSafeInteger(payload.sequence) || payload.sequence < 1 || payload.sequence > 10000
      || !Number.isSafeInteger(payload.fencingNumber) || payload.fencingNumber < 1 || typeof payload.transitionType !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(payload.transitionType)
      || !/^[a-f0-9]{64}$/.test(payload.manifestHash || '') || !Array.isArray(payload.artifactHashes) || payload.artifactHashes.length > 256
      || payload.artifactHashes.some(hash => !/^[a-f0-9]{64}$/.test(hash)) || new Set(payload.artifactHashes).size !== payload.artifactHashes.length
      || !Number.isSafeInteger(payload.createdAt) || payload.createdAt < 1
      || payload.artifactBytes !== undefined && (!Number.isSafeInteger(payload.artifactBytes) || payload.artifactBytes < 0 || payload.artifactBytes > MAX_FACTORY_RUN_ARTIFACT_BYTES)
      || payload.bundleUncompressedBytes !== undefined && (!Number.isSafeInteger(payload.bundleUncompressedBytes) || payload.bundleUncompressedBytes < 0 || payload.bundleUncompressedBytes > MAX_FACTORY_RUN_BUNDLE_UNCOMPRESSED_BYTES)
      || payload.bundleObjectCount !== undefined && (!Number.isSafeInteger(payload.bundleObjectCount) || payload.bundleObjectCount < 0 || payload.bundleObjectCount > MAX_FACTORY_RUN_BUNDLE_OBJECTS)
      || payload.artifactDescriptors !== undefined && (!Array.isArray(payload.artifactDescriptors) || payload.artifactDescriptors.length !== payload.artifactHashes.length || payload.artifactDescriptors.some((item, index) => {
        return !validFactoryArtifactDescriptor(item, payload, payload.artifactHashes[index]);
      }))
      || payload.status !== undefined && !['authorized', 'integrating', 'integration_conflict', 'integrated', 'verified', 'reviewed', 'publishing'].includes(payload.status)
      || payload.publicationPhase !== undefined && !['none', 'push_pending', 'push_uncertain', 'push_verified', 'pr_create_pending', 'pr_create_uncertain', 'published'].includes(payload.publicationPhase)
      || payload.publicationAttemptId !== undefined && payload.publicationAttemptId !== null && !safeId(payload.publicationAttemptId)
      || payload.publicationPhase !== undefined && payload.publicationAttemptId !== undefined
        && (payload.publicationPhase === 'none' ? payload.publicationAttemptId !== null || payload.status === 'publishing'
          : payload.status !== 'publishing' || payload.publicationAttemptId === null)) throw Error('Factory run transition metadata is invalid.');
  } else if (type === 'factory_run_registry') {
    exactFields(payload, ['format', 'runId', 'manifestHash', 'transitionHash', 'status', 'completedAt'], 'Factory run registry payload');
    if (payload.format !== 'rabbithole/factory-run-registry/v1' || !safeId(payload.runId) || !/^[a-f0-9]{64}$/.test(payload.manifestHash || '')
      || !/^[a-f0-9]{64}$/.test(payload.transitionHash || '') || !['published', 'abandoned'].includes(payload.status)
      || !Number.isSafeInteger(payload.completedAt) || payload.completedAt < 1) throw Error('Factory run registry entry is invalid.');
  } else if (type === 'factory_run_artifact_chunk') {
    exactFields(payload, ['format', 'runId', 'artifactKind', 'artifactHash', 'taskId', 'transitionHash', 'chunkIndex', 'chunkCount', 'totalByteLength', 'chunkByteLength', 'data'], 'Factory run artifact chunk payload');
    if (payload.format !== 'rabbithole/factory-run-artifact-chunk/v1' || !safeId(payload.runId) || !['manifest', 'task_bundle', 'candidate_bundle'].includes(payload.artifactKind)
      || !/^[a-f0-9]{64}$/.test(payload.artifactHash || '') || payload.taskId !== null && !/^[A-Za-z0-9_-]{1,100}$/.test(payload.taskId)
      || payload.artifactKind === 'task_bundle' && payload.taskId === null || payload.artifactKind !== 'task_bundle' && payload.taskId !== null
      || payload.transitionHash !== null && !/^[a-f0-9]{64}$/.test(payload.transitionHash || '')
      || !Number.isSafeInteger(payload.chunkIndex) || payload.chunkIndex < 0 || !Number.isSafeInteger(payload.chunkCount) || payload.chunkCount < 1 || payload.chunkCount > 86 || payload.chunkIndex >= payload.chunkCount
      || !Number.isSafeInteger(payload.totalByteLength) || payload.totalByteLength < 1 || payload.totalByteLength > MAX_FACTORY_ARTIFACT_BYTES
      || !Number.isSafeInteger(payload.chunkByteLength) || payload.chunkByteLength < 1 || payload.chunkByteLength > MAX_FACTORY_ARTIFACT_CHUNK_BYTES || payload.chunkByteLength > payload.totalByteLength
      || typeof payload.data !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload.data)) throw Error('Factory run artifact chunk metadata is invalid.');
    const bytes = Buffer.from(payload.data, 'base64');
    if (!bytes.length || bytes.length !== payload.chunkByteLength || payload.chunkCount === 1 && payload.chunkByteLength !== payload.totalByteLength || bytes.toString('base64') !== payload.data) throw Error('Factory run artifact chunk length or encoding is invalid.');
  } else if (type === 'workspace_file') {
    exactFields(payload, ['path', 'deleted', 'contentHash', 'byteLength', 'encoding', 'chunks', 'mode', 'resolves', 'changeSetId'], 'Workspace-file payload');
    if (typeof payload.path !== 'string' || !payload.path || payload.path.startsWith('/') || payload.path.includes('\\') || payload.path.includes(':') || payload.path.split('/').some(part => !part || part === '.' || part === '..' || part === '.git' || part === '.codingagentlib' || part === '.codingagentlib-rust')) throw Error('Workspace-file path is invalid.');
    if (typeof payload.deleted !== 'boolean' || !/^[a-f0-9]{64}$/.test(payload.contentHash || '') || !Number.isSafeInteger(payload.byteLength) || payload.byteLength < 0 || payload.byteLength > 64 * 1024 * 1024 || payload.encoding !== 'base64' || !Array.isArray(payload.chunks) || payload.chunks.length > 86) throw Error('Workspace-file metadata is invalid.');
    if (payload.deleted && (payload.byteLength !== 0 || payload.chunks.length)) throw Error('Deleted workspace files cannot contain bytes or chunks.');
    if (payload.deleted && payload.mode !== undefined) throw Error('Deleted workspace files cannot carry permission bits.');
    if (payload.mode !== undefined && (!Number.isInteger(payload.mode) || payload.mode < 0 || payload.mode > 0o777)) throw Error('Workspace file mode must contain only regular permission bits.');
    let bytes = 0;
    for (const chunk of payload.chunks) { exactFields(chunk, ['recordId', 'revision', 'bytes'], 'Workspace chunk reference'); if (!safeId(chunk.recordId) || !safeId(chunk.revision) || !Number.isSafeInteger(chunk.bytes) || chunk.bytes < 1 || chunk.bytes > 768 * 1024) throw Error('Workspace chunk reference is invalid.'); bytes += chunk.bytes; }
    if (bytes !== payload.byteLength) throw Error('Workspace chunk sizes do not match the file length.');
    if (payload.resolves !== undefined && (!Array.isArray(payload.resolves) || payload.resolves.length > 32 || payload.resolves.some(id => !safeId(id)))) throw Error('Workspace resolution list is invalid.');
    if (payload.changeSetId !== undefined && !safeId(payload.changeSetId)) throw Error('Workspace change-set identity is invalid.');
  } else if (type === 'workspace_revision') {
    exactFields(payload, ['pathHash', 'revision', 'index', 'count', 'data'], 'Workspace-chunk payload');
    if (!/^[a-f0-9]{64}$/.test(payload.pathHash || '') || !safeId(payload.revision) || !Number.isSafeInteger(payload.index) || payload.index < 0 || !Number.isSafeInteger(payload.count) || payload.count < 1 || payload.count > 86 || payload.index >= payload.count || typeof payload.data !== 'string' || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(payload.data)) throw Error('Workspace-chunk metadata is invalid.');
    const bytes = Buffer.from(payload.data, 'base64'); if (!bytes.length || bytes.length > 768 * 1024 || bytes.toString('base64') !== payload.data) throw Error('Workspace chunk exceeds its size limit or is not canonical base64.');
  } else if (type === 'workspace_change_set') {
    exactFields(payload, ['format', 'files'], 'Workspace change-set payload');
    if (payload.format !== 'workspace-change-set/v1' || !Array.isArray(payload.files) || payload.files.length < 1 || payload.files.length > 1000) throw Error('Workspace change-set metadata is invalid.');
    const paths = new Set(); for (const file of payload.files) {
      exactFields(file, ['path', 'revision', 'contentHash', 'deleted', 'mode'], 'Workspace change-set file');
      if (typeof file.path !== 'string' || !file.path || file.path.startsWith('/') || file.path.includes('\\') || file.path.includes(':') || file.path.split('/').some(part => !part || part === '.' || part === '..' || part === '.git' || part === '.codingagentlib' || part === '.codingagentlib-rust') || paths.has(file.path) || !safeId(file.revision) || !/^[a-f0-9]{64}$/.test(file.contentHash || '') || typeof file.deleted !== 'boolean' || !file.deleted && file.mode !== undefined && (!Number.isInteger(file.mode) || file.mode < 0 || file.mode > 0o777) || file.deleted && file.mode !== undefined) throw Error('Workspace change-set file is invalid or duplicated.');
      paths.add(file.path);
    }
  } else if (type === 'session_page') {
    exactFields(payload, ['sessionId', 'snapshotRevision', 'pageIndex', 'events', 'eventsHash'], 'Session-page payload');
    const legacyEventsHash = Array.isArray(payload.events) ? crypto.createHash('sha256').update(JSON.stringify(payload.events)).digest('hex') : null;
    const canonicalEventsHash = Array.isArray(payload.events) ? crypto.createHash('sha256').update(canonicalJson(payload.events)).digest('hex') : null;
    if (!safeId(payload.sessionId) || !safeId(payload.snapshotRevision) || !Number.isSafeInteger(payload.pageIndex) || payload.pageIndex < 0 || payload.pageIndex > 10000 || !Array.isArray(payload.events) || payload.eventsHash !== undefined && (typeof payload.eventsHash !== 'string' || !/^[a-f0-9]{64}$/.test(payload.eventsHash) || ![legacyEventsHash, canonicalEventsHash].includes(payload.eventsHash)) || Buffer.byteLength(JSON.stringify(payload.events)) > 1024 * 1024) throw Error('Session-page metadata or event hash is invalid.');
  } else if (type === 'agent_session') {
    exactFields(payload, ['format', 'metadata', 'pages', 'eventCount', 'resolves'], 'Session payload');
    if (payload.format !== 'codingagentlib-rust/session-v1' || !payload.metadata || typeof payload.metadata !== 'object' || Array.isArray(payload.metadata) || !Array.isArray(payload.pages) || payload.pages.length > 10001 || !Number.isSafeInteger(payload.eventCount) || payload.eventCount < 0 || payload.eventCount > 1000000 || payload.resolves !== undefined && (!Array.isArray(payload.resolves) || payload.resolves.length > 32 || payload.resolves.some(id => !safeId(id)))) throw Error('Session metadata is invalid.');
    if (payload.metadata.followupSuggestions !== undefined && (!Array.isArray(payload.metadata.followupSuggestions) || payload.metadata.followupSuggestions.length > 3 || payload.metadata.followupSuggestions.some(value => typeof value !== 'string' || !value.trim() || Buffer.byteLength(value) > 2000))) throw Error('Session follow-up suggestions are invalid or exceed their size limit.');
    let eventCount = 0;
    for (const page of payload.pages) { exactFields(page, ['recordId', 'revision', 'count', 'snapshotRevision', 'eventsHash'], 'Session page reference'); if (!safeId(page.recordId) || !safeId(page.revision) || !Number.isSafeInteger(page.count) || page.count < 1 || page.snapshotRevision !== undefined && !safeId(page.snapshotRevision) || page.eventsHash !== undefined && (typeof page.eventsHash !== 'string' || !/^[a-f0-9]{64}$/.test(page.eventsHash))) throw Error('Session page reference is invalid.'); eventCount += page.count; }
    if (eventCount !== payload.eventCount) throw Error('Session page counts do not match the session manifest.');
  } else if (type === 'multiplexer_board') {
    exactFields(payload, ['tasks', 'resolves'], 'Multiplexer-board payload');
    if (!Array.isArray(payload.tasks) || payload.tasks.length > 10000 || payload.resolves !== undefined && (!Array.isArray(payload.resolves) || payload.resolves.length > 32 || payload.resolves.some(id => !safeId(id)))) throw Error('Multiplexer-board metadata is invalid.');
    const ids = new Set(); for (const task of payload.tasks) { if (!task || typeof task !== 'object' || Array.isArray(task) || !safeId(task.id) || ids.has(task.id)) throw Error('Multiplexer board contains an invalid or duplicate task.'); ids.add(task.id); }
  } else if (type === 'multiplexer_followups') {
    exactFields(payload, ['format', 'tasks', 'resolves'], 'Multiplexer-followups payload');
    if (payload.format !== 'multiplexer-followups/v1' || !payload.tasks || typeof payload.tasks !== 'object' || Array.isArray(payload.tasks) || Object.keys(payload.tasks).length > 100 || Object.keys(payload.tasks).some(id => !safeId(id)) || payload.resolves !== undefined && (!Array.isArray(payload.resolves) || payload.resolves.length > 32 || payload.resolves.some(id => !safeId(id)))) throw Error('Multiplexer-followups metadata is invalid.');
  } else if (type === 'multiplexer_evaluations') {
    exactFields(payload, ['format', 'suites', 'runs'], 'Multiplexer-evaluations payload');
    MultiplexerEvaluations.normalizeStore(payload);
  } else if (type === 'migration_lock') {
    exactFields(payload, ['format', 'runId', 'ownerActorId'], 'Migration-lock payload');
    if (payload.format !== 'rabbithole-migration-lock/v1' || !safeId(payload.runId) || !safeId(payload.ownerActorId)) throw Error('Migration-lock metadata is invalid.');
  } else if (type === 'migration_journal') {
    exactFields(payload, ['format', 'runId', 'sourceFingerprint', 'status', 'startedAt', 'updatedAt', 'partitions', 'lastError'], 'Migration-journal payload');
    if (payload.format !== 'rabbithole-shared-migration/v1' || !safeId(payload.runId) || !/^[a-f0-9]{64}$/.test(payload.sourceFingerprint || '') || !['running', 'failed', 'complete'].includes(payload.status) || !Number.isFinite(Date.parse(payload.startedAt)) || !Number.isFinite(Date.parse(payload.updatedAt)) || !Array.isArray(payload.partitions) || payload.partitions.length > 10000 || payload.lastError !== null && !['provider', 'source_changed', 'verification', 'cancelled', 'unknown'].includes(payload.lastError)) throw Error('Migration-journal metadata is invalid.');
    const ids = new Set(); for (const partition of payload.partitions) { exactFields(partition, ['id', 'status', 'itemCount', 'byteCount', 'result'], 'Migration partition'); if (!safeId(partition.id) || ids.has(partition.id) || !['pending', 'running', 'complete', 'failed'].includes(partition.status) || !Number.isSafeInteger(partition.itemCount) || partition.itemCount < 0 || !Number.isSafeInteger(partition.byteCount) || partition.byteCount < 0) throw Error('Migration partition is invalid.'); if (partition.result !== undefined && (partition.status !== 'complete' || !partition.result || typeof partition.result !== 'object' || Array.isArray(partition.result) || Object.keys(partition.result).length > 16 || Object.entries(partition.result).some(([key, value]) => !/^[A-Za-z][A-Za-z0-9]{0,31}$/.test(key) || !['string', 'number', 'boolean'].includes(typeof value) || typeof value === 'string' && value.length > 256 || typeof value === 'number' && !Number.isFinite(value)))) throw Error('Migration partition result summary is invalid.'); ids.add(partition.id); }
    if (payload.status === 'complete' && payload.partitions.some(partition => partition.status !== 'complete') || payload.status === 'failed' && payload.partitions.some(partition => partition.status === 'running')) throw Error('Migration journal status does not match its partition states.');
  } else throw Error('Database record type is unsupported.');
}

function validateRecordIdentity(doc) {
  const { recordType: type, recordId, revision, payload } = doc;
  const expectedContentHash = ['factory_run_transition', 'factory_run_registry'].includes(type)
    ? doc.contentHash || crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex')
    : null;
  if (type === 'workspace_manifest' && (recordId !== payload.workspaceId || revision !== (payload.schemaVersion === SCHEMA_VERSION ? 'manifest-v1' : payload.schemaVersion === SCHEMA_VERSION_V2 ? 'manifest-v2' : 'manifest-v3'))) throw Error('Workspace manifest record identity does not match its payload.');
  if (type === 'workspace_file' && recordId !== idFor(payload.path)) throw Error('Workspace-file record ID does not match its canonical path.');
  if (type === 'workspace_revision' && (recordId !== idFor(payload.pathHash + '\0' + payload.revision + '\0' + payload.index) || revision !== payload.revision + '.' + payload.index)) throw Error('Workspace chunk record identity does not match its file revision.');
  if (type === 'workspace_change_set' && recordId !== revision) throw Error('Workspace change-set record ID must match its revision.');
  if (type === 'session_page' && (recordId !== payload.sessionId + '.' + payload.snapshotRevision + '.' + payload.pageIndex || revision !== payload.snapshotRevision + '.' + payload.pageIndex)) throw Error('Session-page record identity does not match its session snapshot.');
  if (type === 'agent_session' && payload.metadata.id !== undefined && payload.metadata.id !== recordId) throw Error('Session record ID does not match its metadata.');
  if (type === 'multiplexer_board' && recordId !== 'board') throw Error('Multiplexer board record ID is invalid.');
  if (type === 'multiplexer_followups' && recordId !== 'multiplexer-followups') throw Error('Multiplexer follow-up record ID is invalid.');
  if (type === 'multiplexer_evaluations' && recordId !== 'evaluations') throw Error('Multiplexer evaluations record ID is invalid.');
  if (type === 'migration_lock' && (recordId !== 'workspace-migration' || revision !== 'active-v1')) throw Error('Migration-lock record identity is invalid.');
  if (type === 'migration_journal' && recordId !== 'workspace-migration') throw Error('Migration-journal record ID is invalid.');
  if (type === 'workspace_coordination_head' && (recordId !== 'coordination-head' || revision !== 'head-v1')) throw Error('Workspace coordination head identity is invalid.');
  if (type === 'factory_run_transition' && (recordId !== payload.runId || revision !== expectedContentHash)) throw Error('Factory run transition identity is invalid.');
  if (type === 'factory_run_registry' && (recordId !== 'factory-runs' || revision !== expectedContentHash)) throw Error('Factory run registry identity is invalid.');
  if (type === 'factory_run_artifact_chunk' && (recordId !== idFor(payload.runId + '\0' + payload.artifactHash + '\0' + payload.chunkIndex) || revision !== payload.artifactHash + '.' + payload.chunkIndex)) throw Error('Factory run artifact chunk identity is invalid.');
}

function validateCoordinationHeadAdvance(current, next) {
  const before = current.payload, after = next.payload;
  if (next.parentRevision !== current.contentHash) throw Error('Coordination-head parent must match the exact head revision that was read.');
  if (after.fencingNumber < before.fencingNumber || after.fencingNumber > before.fencingNumber + 1) throw Error('Coordination-head fencing number must stay the same or advance by exactly one.');
  const oldRun = before.activeRun, newRun = after.activeRun;
  if (!oldRun && !newRun) {
    if (after.fencingNumber !== before.fencingNumber || after.completedRunsRootHash !== before.completedRunsRootHash) throw Error('An idle coordination-head update cannot change its fence or completed-run registry.');
    return;
  }
  if (!oldRun && newRun) {
    if (after.fencingNumber !== before.fencingNumber + 1 || newRun.fencingNumber !== after.fencingNumber) throw Error('A new factory run must claim the next workspace fencing number.');
    if (after.completedRunsRootHash !== before.completedRunsRootHash) throw Error('Starting a factory run cannot change the completed-run registry root.');
    if (newRun.status !== 'authorized' || newRun.publicationPhase !== 'none' || newRun.publicationAttemptId !== null) throw Error('A factory run must begin authorized with no publication attempt.');
    if (!Number.isSafeInteger(newRun.artifactBytes) || newRun.artifactBytes < 0 || newRun.artifactBytes > MAX_FACTORY_RUN_ARTIFACT_BYTES) throw Error('A new factory run must initialize valid cumulative artifact-byte accounting.');
    if (newRun.bundleUncompressedBytes !== 0 || newRun.bundleObjectCount !== 0) throw Error('A new factory run must initialize Git bundle accounting to zero.');
    return;
  }
  if (oldRun && !newRun) {
    if (after.fencingNumber !== before.fencingNumber || after.completedRunsRootHash === before.completedRunsRootHash) throw Error('Releasing a factory run must preserve its fence and advance the completed-run registry.');
    if (['push_pending', 'push_uncertain', 'pr_create_pending', 'pr_create_uncertain'].includes(oldRun.publicationPhase)) throw Error('A run with a pending or uncertain publication attempt cannot release its reservation.');
    return;
  }
  if (oldRun.runId !== newRun.runId || JSON.stringify(oldRun.taskIds) !== JSON.stringify(newRun.taskIds) || oldRun.manifestHash !== newRun.manifestHash) throw Error('A different factory run cannot replace an active run in one coordination-head update.');
  if (after.completedRunsRootHash !== before.completedRunsRootHash) throw Error('The completed-run registry can advance only when the active run is released.');
  if (!Number.isSafeInteger(newRun.artifactBytes) || newRun.artifactBytes < (oldRun.artifactBytes ?? 0) || newRun.artifactBytes > MAX_FACTORY_RUN_ARTIFACT_BYTES) throw Error('Factory run artifact-byte accounting cannot decrease or exceed its run-wide limit.');
  if (!Number.isSafeInteger(newRun.bundleUncompressedBytes) || newRun.bundleUncompressedBytes < (oldRun.bundleUncompressedBytes ?? 0) || newRun.bundleUncompressedBytes > MAX_FACTORY_RUN_BUNDLE_UNCOMPRESSED_BYTES
    || !Number.isSafeInteger(newRun.bundleObjectCount) || newRun.bundleObjectCount < (oldRun.bundleObjectCount ?? 0) || newRun.bundleObjectCount > MAX_FACTORY_RUN_BUNDLE_OBJECTS) throw Error('Factory run Git bundle accounting cannot decrease or exceed its run-wide limits.');
  if (after.fencingNumber === before.fencingNumber) {
    if (newRun.fencingNumber !== oldRun.fencingNumber || newRun.ownerActorId !== oldRun.ownerActorId) throw Error('Changing the active owner requires a new fencing number.');
  } else if (after.fencingNumber === before.fencingNumber + 1) {
    if (oldRun.leaseExpiresAt > Date.now()) throw Error('A factory run cannot be taken over before its current lease expires.');
    if (newRun.fencingNumber !== after.fencingNumber || newRun.ownerActorId === oldRun.ownerActorId) throw Error('Taking over a factory run requires a different owner and the next fencing number.');
  }
  const allowedStatus = {
    authorized: ['authorized', 'integrating'],
    integrating: ['integrating', 'integration_conflict', 'integrated'],
    integration_conflict: ['integration_conflict', 'integrating', 'integrated'],
    integrated: ['integrated', 'verified'],
    verified: ['verified', 'reviewed'],
    reviewed: ['reviewed', 'publishing'],
    publishing: ['publishing'],
  };
  if (!allowedStatus[oldRun.status]?.includes(newRun.status)) throw Error('Factory run status cannot skip or reverse a required state transition.');
  const allowedPhase = {
    none: ['none', 'push_pending'],
    push_pending: ['push_pending', 'push_uncertain', 'push_verified'],
    push_uncertain: ['push_uncertain', 'push_verified'],
    push_verified: ['push_verified', 'pr_create_pending'],
    pr_create_pending: ['pr_create_pending', 'pr_create_uncertain', 'published'],
    pr_create_uncertain: ['pr_create_uncertain', 'published'],
    published: ['published'],
  };
  if (!allowedPhase[oldRun.publicationPhase]?.includes(newRun.publicationPhase)) throw Error('Factory publication phase cannot skip, repeat or reverse a required one-shot effect state.');
  const startsNewPublicationEffect = oldRun.publicationPhase === 'none' && newRun.publicationPhase === 'push_pending'
    || oldRun.publicationPhase === 'push_verified' && newRun.publicationPhase === 'pr_create_pending';
  if (startsNewPublicationEffect) {
    if (!safeId(newRun.publicationAttemptId) || newRun.publicationAttemptId === oldRun.publicationAttemptId) throw Error('Starting a publication effect requires a new one-shot attempt ID.');
  } else if (newRun.publicationAttemptId !== oldRun.publicationAttemptId) throw Error('A publication attempt ID cannot be replaced or cleared during the same effect.');
  if ((newRun.status !== oldRun.status || newRun.publicationPhase !== oldRun.publicationPhase
    || newRun.ownerActorId !== oldRun.ownerActorId || newRun.publicationAttemptId !== oldRun.publicationAttemptId
    || newRun.leaseExpiresAt !== oldRun.leaseExpiresAt || newRun.artifactBytes !== oldRun.artifactBytes
    || newRun.bundleUncompressedBytes !== oldRun.bundleUncompressedBytes || newRun.bundleObjectCount !== oldRun.bundleObjectCount)
    && newRun.transitionHash === oldRun.transitionHash) throw Error('A factory state change must point to a new immutable transition receipt.');
}

function boardHeads(records) {
  const resolved = new Set(records.flatMap(item => [item.parentRevision, ...(Array.isArray(item.payload?.resolves) ? item.payload.resolves : [])]).filter(Boolean));
  return records.filter(item => !resolved.has(item.revision));
}

function normalizedConfig(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Shared database settings are invalid.');
  const provider = String(raw.provider || '').toLowerCase();
  if (!PROVIDERS.has(provider)) throw Error('Choose Qdrant, Weaviate, OpenSearch, Elasticsearch or SurrealDB.');
  let endpoint;
  try { endpoint = new URL(raw.endpoint); } catch { throw Error('Database endpoint must be an absolute URL.'); }
  if (!['https:', 'http:'].includes(endpoint.protocol) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) throw Error('Database endpoint must use HTTP(S) without embedded credentials, query parameters or fragments.');
  if (endpoint.pathname !== '/') throw Error('Database endpoint must be the provider origin without an API path prefix.');
  if (endpoint.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname)) throw Error('Remote database endpoints must use HTTPS.');
  const collection = String(provider === 'surrealdb' ? 'workspace_record' : (raw.collection || 'rabbithole_workspace'));
  if (!SAFE_NAME.test(collection)) throw Error('Database collection/index name is invalid.');
  if ((provider === 'opensearch' || provider === 'elasticsearch') && collection !== collection.toLowerCase()) throw Error('OpenSearch and Elasticsearch index names must be lowercase.');
  const tenantId = String(raw.tenantId || '').trim(), workspaceId = String(raw.workspaceId || '').trim();
  if (!/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(tenantId) || !/^[A-Za-z0-9][A-Za-z0-9._:-]{2,127}$/.test(workspaceId)) throw Error('Tenant and workspace IDs must be stable opaque IDs (3–128 safe characters).');
  const config = { provider, endpoint: endpoint.toString().replace(/\/$/, ''), collection, tenantId, workspaceId };
  if (provider === 'surrealdb') {
    for (const [field, fallback] of [['namespace', 'main'], ['database', 'main']]) {
      const value = String(raw[field] || fallback);
      if (!SAFE_NAME.test(value)) throw Error('SurrealDB namespace and database must be safe identifiers.');
      config[field] = value;
    }
  }
  return config;
}

function record(raw, config) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Database record must be an object.');
  const allowed = ['recordType', 'recordId', 'revision', 'parentRevision', 'actorId', 'createdAt', 'payload'];
  if (Object.keys(raw).some(key => !allowed.includes(key))) throw Error('Database record contains unknown fields.');
  if (!RECORD_TYPES.has(raw.recordType)) throw Error('Database record type is unsupported.');
  for (const [name, value] of [['recordId', raw.recordId], ['revision', raw.revision], ['actorId', raw.actorId]]) if (!safeId(value)) throw Error('Database record ' + name + ' is invalid.');
  if (raw.parentRevision !== null && raw.parentRevision !== undefined && !safeId(raw.parentRevision)) throw Error('Database parent revision is invalid.');
  const createdAt = raw.createdAt || new Date().toISOString();
  if (typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt))) throw Error('Database record timestamp is invalid.');
  const payload = JSON.parse(JSON.stringify(raw.payload));
  validatePayload(raw.recordType, payload);
  validateRecordIdentity({ recordType: raw.recordType, recordId: raw.recordId, revision: raw.revision, payload });
  if (raw.recordType === 'migration_lock' && payload.ownerActorId !== raw.actorId) throw Error('Migration-lock owner must match the record actor.');
  const payloadBytes = Buffer.byteLength(JSON.stringify(payload));
  if (payloadBytes > MAX_RECORD_BYTES) throw Error('Database record exceeds the 2 MB limit; split it into immutable chunks.');
  const schemaVersion = V3_RECORD_TYPES.has(raw.recordType) || raw.recordType === 'workspace_manifest' && raw.revision === 'manifest-v3' ? SCHEMA_VERSION_V3
    : V2_RECORD_TYPES.has(raw.recordType) || raw.recordType === 'workspace_manifest' && raw.revision === 'manifest-v2' ? SCHEMA_VERSION_V2 : SCHEMA_VERSION;
  const canonical = { schemaVersion, tenantId: config.tenantId, workspaceId: config.workspaceId, recordType: raw.recordType, recordId: raw.recordId, revision: raw.revision, parentRevision: raw.parentRevision || null, createdAt, updatedAt: createdAt, actorId: raw.actorId, contentHash: payloadHash(payload, config.provider), payload };
  validateRecordIdentity(canonical);
  return canonical;
}

function validateStored(doc, config, recordType) {
  exactFields(doc, ['schemaVersion', 'tenantId', 'workspaceId', 'recordType', 'recordId', 'revision', 'parentRevision', 'createdAt', 'updatedAt', 'actorId', 'contentHash', 'payload', ...(config.provider === 'weaviate' ? ['payloadJson'] : [])], 'Stored database record');
  const expectedSchemaVersion = V3_RECORD_TYPES.has(recordType) || recordType === 'workspace_manifest' && doc?.revision === 'manifest-v3' ? SCHEMA_VERSION_V3
    : V2_RECORD_TYPES.has(recordType) || recordType === 'workspace_manifest' && doc?.revision === 'manifest-v2' ? SCHEMA_VERSION_V2 : SCHEMA_VERSION;
  if (!doc || doc.schemaVersion !== expectedSchemaVersion || doc.tenantId !== config.tenantId || doc.workspaceId !== config.workspaceId || doc.recordType !== recordType || !RECORD_TYPES.has(doc.recordType) || !safeId(doc.recordId) || !safeId(doc.revision) || (doc.parentRevision !== null && doc.parentRevision !== undefined && !safeId(doc.parentRevision)) || !safeId(doc.actorId) || typeof doc.contentHash !== 'string' || !/^[a-f0-9]{64}$/.test(doc.contentHash) || !Number.isFinite(Date.parse(doc.createdAt)) || !Number.isFinite(Date.parse(doc.updatedAt))) throw Error('Database returned a record outside the workspace schema or isolation boundary.');
  if (config.provider === 'weaviate' && doc.payloadJson !== JSON.stringify(doc.payload)) throw Error('Weaviate payload representations do not match.');
  validatePayload(doc.recordType, doc.payload);
  validateRecordIdentity(doc);
  if (Buffer.byteLength(JSON.stringify(doc.payload)) > MAX_RECORD_BYTES) throw Error('Database record exceeds the configured record size bound.');
  if (payloadHash(doc.payload, config.provider) !== doc.contentHash) throw Error('Database record content hash does not match its payload.');
  return doc;
}

function idFor(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function weaviateUuid(value) { const hex = idFor(value); return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20, 32)}`; }
function weaviateTenant(config) { return 'w' + idFor(config.tenantId + '\0' + config.workspaceId); }
function coordinationIdentity(config) {
  return ['workspace-coordination-head', config.tenantId, config.workspaceId, config.collection,
    ...(config.provider === 'surrealdb' ? [config.namespace, config.database] : [])].join('\0');
}

class RemoteWorkspaceStore {
  constructor(rawConfig, { apiKey = '', fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {
    this.config = normalizedConfig(rawConfig);
    if (typeof fetchImpl !== 'function') throw Error('HTTP fetch is unavailable in this VS Code host.');
    if (!Number.isInteger(timeoutMs) || timeoutMs < 500 || timeoutMs > 30000) throw Error('Database timeout must be between 500 and 30000 ms.');
    this.fetch = fetchImpl; this.apiKey = String(apiKey || ''); this.timeoutMs = timeoutMs;
    this.className = this.config.collection.replace(/-([a-z0-9])/g, (_, char) => char.toUpperCase()).replace(/^([a-z])/, (_, char) => char.toUpperCase());
  }

  async request(path, { method = 'GET', body, rawBody, contentType, allowNotFound = false, headers = {}, retryable = ['GET', 'HEAD'].includes(method) } = {}) {
    const url = new URL(path, this.config.endpoint + '/');
    if (url.origin !== new URL(this.config.endpoint).origin) throw Error('Database adapter rejected a cross-origin request.');
    const auth = this.config.provider === 'qdrant' ? (this.apiKey ? { 'api-key': this.apiKey } : {}) : this.config.provider === 'elasticsearch' ? (this.apiKey ? { Authorization: 'ApiKey ' + this.apiKey } : {}) : (this.apiKey ? { Authorization: 'Bearer ' + this.apiKey } : {});
    const surrealScope = this.config.provider === 'surrealdb' ? { 'Surreal-NS': this.config.namespace, 'Surreal-DB': this.config.database } : {};
    for (let attempt = 0; attempt < (retryable ? 3 : 1); attempt++) {
      const controller = new AbortController(), timer = setTimeout(() => controller.abort(), this.timeoutMs);
      try {
        const requestBody = rawBody === undefined ? (body === undefined ? undefined : JSON.stringify(body)) : rawBody;
        const response = await this.fetch(url, { method, redirect: 'error', signal: controller.signal, headers: { Accept: 'application/json', ...(requestBody === undefined ? {} : { 'Content-Type': contentType || 'application/json' }), ...auth, ...surrealScope, ...headers }, ...(requestBody === undefined ? {} : { body: requestBody }) });
        if (allowNotFound && response.status === 404) return null;
        const text = await response.text();
        if (Buffer.byteLength(text) > 8 * 1024 * 1024) throw Error('Database response exceeds 8 MB.');
        let value = null; if (text) { try { value = JSON.parse(text); } catch { if (response.ok) throw Error('Database returned invalid JSON.'); value = { message: text.slice(0, 300) }; } }
        if (!response.ok) {
          const error = Error(`Database ${response.status}: ${String(value?.error?.reason || value?.error || value?.message || response.statusText || 'request failed').slice(0, 300)}`);
          error.status = response.status;
          error.retryableStatus = [429, 502, 503, 504].includes(response.status);
          const header = response.headers?.get?.('retry-after');
          const seconds = Number(header);
          const dateDelay = header && !Number.isFinite(seconds) ? Date.parse(header) - Date.now() : 0;
          error.retryDelayMs = Number.isFinite(seconds) && seconds >= 0 ? Math.min(2000, seconds * 1000) : Number.isFinite(dateDelay) && dateDelay > 0 ? Math.min(2000, dateDelay) : 0;
          throw error;
        }
        return value;
      } catch (error) {
        const transient = error.name === 'AbortError' || error.retryableStatus || error instanceof TypeError || ['ECONNRESET', 'ETIMEDOUT', 'EAI_AGAIN'].includes(error.code);
        if (!retryable || !transient || attempt === 2) {
          if (error.name === 'AbortError') throw Error('Database request timed out after ' + (attempt + 1) + ' attempt(s).');
          throw error;
        }
        const backoff = error.retryDelayMs || 200 * (2 ** attempt) + Math.floor(Math.random() * 100);
        await new Promise(resolve => setTimeout(resolve, backoff));
      } finally { clearTimeout(timer); }
    }
    throw Error('Database request failed after retries.');
  }

  async health() {
    const p = this.config.provider;
    if (p === 'surrealdb') return this.request('/health');
    if (p === 'qdrant') return this.request('/collections/' + encodeURIComponent(this.config.collection));
    if (p === 'weaviate') return this.request('/v1/schema/' + encodeURIComponent(this.className));
    return this.request('/' + encodeURIComponent(this.config.collection) + '/_mapping');
  }

  async createSchemaIfMissing(create, read) {
    try { await create(); }
    catch (error) {
      // Another install may have won the same first-setup race. Recover only
      // when the resource now exists; verifySchema still rejects incompatibility.
      const current = await read().catch(() => null);
      if (!current) throw error;
    }
  }

  async surrealQuery(sql, { retryable = false } = {}) {
    if (typeof sql !== 'string' || !sql.trim() || Buffer.byteLength(sql) > 1024 * 1024) throw Error('SurrealDB query is empty or exceeds 1 MiB.');
    const response = await this.request('/sql', { method: 'POST', rawBody: sql, contentType: 'application/surrealql', headers: { Accept: 'application/json' }, retryable });
    if (!Array.isArray(response)) throw Error('SurrealDB returned an invalid SQL response.');
    const failed = response.find(item => item?.status === 'ERR');
    if (failed) {
      const error = Error('SurrealDB query failed: ' + String(failed?.result?.detail || failed?.result?.message || JSON.stringify(failed?.result) || 'unknown query error').slice(0, 300));
      error.surrealQueryFailed = true;
      throw error;
    }
    return response.map(item => item?.result);
  }

  async ensureSchema() {
    const p = this.config.provider, collection = encodeURIComponent(this.config.collection);
    if (p === 'surrealdb') {
      await this.surrealQuery([
        'DEFINE TABLE IF NOT EXISTS workspace_record SCHEMAFULL PERMISSIONS NONE;',
        'DEFINE FIELD IF NOT EXISTS schemaVersion ON TABLE workspace_record TYPE int;',
        'DEFINE FIELD IF NOT EXISTS tenantId ON TABLE workspace_record TYPE string;',
        'DEFINE FIELD IF NOT EXISTS workspaceId ON TABLE workspace_record TYPE string;',
        'DEFINE FIELD IF NOT EXISTS recordType ON TABLE workspace_record TYPE string;',
        'DEFINE FIELD IF NOT EXISTS recordId ON TABLE workspace_record TYPE string;',
        'DEFINE FIELD IF NOT EXISTS revision ON TABLE workspace_record TYPE string;',
        'DEFINE FIELD OVERWRITE parentRevision ON TABLE workspace_record TYPE option<string | null>;',
        'DEFINE FIELD IF NOT EXISTS createdAt ON TABLE workspace_record TYPE string;',
        'DEFINE FIELD IF NOT EXISTS updatedAt ON TABLE workspace_record TYPE string;',
        'DEFINE FIELD IF NOT EXISTS actorId ON TABLE workspace_record TYPE string;',
        'DEFINE FIELD IF NOT EXISTS contentHash ON TABLE workspace_record TYPE string;',
        'DEFINE FIELD IF NOT EXISTS payload ON TABLE workspace_record TYPE object FLEXIBLE;',
        'DEFINE INDEX IF NOT EXISTS workspace_record_identity ON TABLE workspace_record FIELDS tenantId, workspaceId, recordType, recordId, revision UNIQUE;',
      ].join('\n'));
      return this.verifySchema();
    }
    if (p === 'qdrant') {
      const instance = await this.request('/');
      const version = typeof instance?.version === 'string' ? instance.version.match(/^(\d+)\.(\d+)\.(\d+)/) : null;
      if (!version) throw Error('Could not verify the Qdrant server version; shared storage requires Qdrant 1.17 or newer.');
      const [, major, minor] = version.map(Number);
      if (major < 1 || major === 1 && minor < 17) throw Error(`Qdrant ${instance.version} is too old for insert-only immutable revisions; upgrade to Qdrant 1.17 or newer.`);
      const current = await this.request('/collections/' + collection, { allowNotFound: true });
      if (!current) await this.createSchemaIfMissing(
        () => this.request('/collections/' + collection, { method: 'PUT', body: { vectors: {} } }),
        () => this.request('/collections/' + collection),
      );
      // Qdrant recommends payload indexes for fields used by filters. Create
      // these before ingestion so concurrent team installs avoid table scans.
      const info = current || await this.request('/collections/' + collection);
      const vectors = info?.result?.config?.params?.vectors;
      if (!vectors || typeof vectors !== 'object' || Array.isArray(vectors) || Object.keys(vectors).length) throw Error('This Qdrant collection is not payload-only. Create a dedicated payload-only collection; shared revisions do not write embedding vectors.');
      const indexedFields = info?.result?.payload_schema || {};
      for (const field of ['tenantId', 'workspaceId', 'recordType', 'recordId', 'revision', 'contentHash']) {
        const existing = indexedFields[field];
        if (!existing) {
          try { await this.request('/collections/' + collection + '/index?wait=true', { method: 'PUT', body: { field_name: field, field_schema: 'keyword' } }); }
          catch (error) {
            const refreshed = await this.request('/collections/' + collection).catch(() => null), actual = refreshed?.result?.payload_schema?.[field];
            if (actual?.data_type !== 'keyword') throw error;
          }
        }
        else if (existing.data_type && existing.data_type !== 'keyword') throw Error('Qdrant payload index ' + field + ' has an incompatible type; create a new versioned collection and migrate before enabling shared writes.');
      }
      return this.verifySchema();
    }
    if (p === 'weaviate') {
      const meta = await this.request('/v1/meta');
      const version = typeof meta?.version === 'string' ? meta.version.match(/^(\d+)\.(\d+)\.(\d+)/) : null;
      if (!version) throw Error('Could not verify the Weaviate server version; shared storage requires Weaviate 1.20 or newer for native multi-tenant collections.');
      const [, major, minor] = version.map(Number);
      if (major < 1 || major === 1 && minor < 20) throw Error(`Weaviate ${meta.version} is too old for native multi-tenant collections; upgrade to Weaviate 1.20 or newer.`);
      const current = await this.request('/v1/schema/' + encodeURIComponent(this.className), { allowNotFound: true });
      if (!current) await this.createSchemaIfMissing(
        () => this.request('/v1/schema', { method: 'POST', body: { class: this.className, vectorizer: 'none', multiTenancyConfig: { enabled: true, autoTenantCreation: false }, properties: [
        ['schemaVersion', 'int'], ['tenantId', 'text'], ['workspaceId', 'text'], ['recordType', 'text'], ['recordId', 'text'], ['revision', 'text'], ['parentRevision', 'text'], ['createdAt', 'date'], ['updatedAt', 'date'], ['actorId', 'text'], ['contentHash', 'text'], ['payloadJson', 'text'],
        ].map(([name, dataType]) => ({ name, dataType: [dataType], indexFilterable: ['tenantId', 'workspaceId', 'recordType', 'recordId', 'revision', 'contentHash'].includes(name), indexSearchable: false })) } }),
        () => this.request('/v1/schema/' + encodeURIComponent(this.className), { allowNotFound: true }),
      );
      const verified = await this.verifySchema();
      await this.ensureWeaviateTenant();
      return verified;
    }
    const properties = Object.fromEntries(Object.entries(SCHEMA_MANIFEST.fields).map(([field, type]) => [field, type === 'bounded-json' ? { type: 'object', enabled: false } : { type }]));
    const mapping = { dynamic: 'strict', properties };
    const current = await this.request('/' + collection + '/_mapping', { allowNotFound: true });
    if (!current) await this.createSchemaIfMissing(
      () => this.request('/' + collection, { method: 'PUT', body: { mappings: mapping, settings: { number_of_shards: 1, number_of_replicas: 1, 'index.mapping.total_fields.limit': 64 } } }),
      () => this.request('/' + collection + '/_mapping', { allowNotFound: true }),
    );
    else await this.request('/' + collection + '/_mapping', { method: 'PUT', body: mapping });
    return this.verifySchema();
  }

  async ensureWorkspaceManifest() {
    const { tenantId, workspaceId } = this.config;
    const identity = { tenantId, workspaceId, provider: this.config.provider, collection: this.config.collection };
    const manifests = [
      { revision: 'manifest-v1', payload: { format: 'rabbithole-workspace/v1', ...identity, schemaVersion: SCHEMA_VERSION, recordTypes: [...LEGACY_RECORD_TYPES].sort() } },
      { revision: 'manifest-v2', payload: { format: 'rabbithole-workspace/v2', ...identity, schemaVersion: SCHEMA_VERSION_V2, recordTypes: [...V2_MANIFEST_RECORD_TYPES] } },
      { revision: 'manifest-v3', payload: { format: 'rabbithole-workspace/v3', ...identity, schemaVersion: SCHEMA_VERSION_V3, recordTypes: [...RECORD_TYPES].sort() } },
    ];
    let current = null;
    for (const manifest of manifests) {
      const existing = await this.get('workspace_manifest', workspaceId, manifest.revision);
      if (!existing.length) await this.append({ recordType: 'workspace_manifest', recordId: workspaceId, revision: manifest.revision, parentRevision: null, actorId: 'shared-schema', payload: manifest.payload });
      const verified = await this.get('workspace_manifest', workspaceId, manifest.revision);
      if (verified.length !== 1 || canonicalJson(verified[0].payload) !== canonicalJson(manifest.payload)) throw Error('The shared database workspace manifest does not match this tenant, workspace or schema. Verify the IDs or migrate the database before connecting.');
      current = verified[0];
    }
    return current;
  }

  async verifySchema() {
    const p = this.config.provider, schema = await this.health();
    if (p === 'surrealdb') {
      if (!schema || typeof schema !== 'object') throw Error('SurrealDB health check returned an invalid response.');
      const info = await this.surrealQuery('INFO FOR TABLE workspace_record;');
      const definition = info?.[0];
      const fields = definition?.fields || {};
      const indexes = definition?.indexes || {};
      const expectedFields = {
        schemaVersion: /TYPE int\b/i, tenantId: /TYPE string\b/i, workspaceId: /TYPE string\b/i,
        recordType: /TYPE string\b/i, recordId: /TYPE string\b/i, revision: /TYPE string\b/i,
        parentRevision: /TYPE option<\s*string\s*\|\s*null\s*>/i, createdAt: /TYPE string\b/i, updatedAt: /TYPE string\b/i,
        actorId: /TYPE string\b/i, contentHash: /TYPE string\b/i, payload: /TYPE object\b.*FLEXIBLE/i,
      };
      for (const [name, type] of Object.entries(expectedFields)) {
        if (typeof fields[name] !== 'string' || !type.test(fields[name])) throw Error('SurrealDB schema has a missing or incompatible field: ' + name);
      }
      const identityIndex = indexes.workspace_record_identity;
      if (typeof identityIndex !== 'string' || !/FIELDS tenantId,\s*workspaceId,\s*recordType,\s*recordId,\s*revision\s+UNIQUE/i.test(identityIndex)) throw Error('SurrealDB schema is missing the unique workspace-record identity index.');
      return { provider: p, schemaVersion: SCHEMA_VERSION_V3, supportedVersions: [SCHEMA_VERSION, SCHEMA_VERSION_V2, SCHEMA_VERSION_V3], recordTypes: [...RECORD_TYPES] };
    }
    if (p === 'qdrant') {
      const vectors = schema?.result?.config?.params?.vectors;
      if (!vectors || typeof vectors !== 'object' || Array.isArray(vectors) || Object.keys(vectors).length) throw Error('This Qdrant collection must be payload-only; shared revisions do not write embedding vectors.');
      const payload = schema?.result?.payload_schema || {};
      for (const field of ['tenantId', 'workspaceId', 'recordType', 'recordId', 'revision', 'contentHash']) if (payload[field]?.data_type !== 'keyword') throw Error('Qdrant schema is missing the required keyword payload index: ' + field);
      return { provider: p, schemaVersion: SCHEMA_VERSION_V3, supportedVersions: [SCHEMA_VERSION, SCHEMA_VERSION_V2, SCHEMA_VERSION_V3], recordTypes: [...RECORD_TYPES] };
    }
    if (p === 'weaviate') {
      if (schema?.multiTenancyConfig?.enabled !== true) throw Error('Weaviate shared-store collection must enable server-side tenant isolation. Create a versioned multi-tenant collection and migrate before enabling shared writes.');
      const expected = { schemaVersion: 'int', tenantId: 'text', workspaceId: 'text', recordType: 'text', recordId: 'text', revision: 'text', parentRevision: 'text', createdAt: 'date', updatedAt: 'date', actorId: 'text', contentHash: 'text', payloadJson: 'text' };
      const properties = new Map((schema?.properties || []).map(item => [item.name, item]));
      for (const [name, type] of Object.entries(expected)) if (!properties.get(name)?.dataType?.includes(type)) throw Error('Weaviate schema has a missing or incompatible property: ' + name);
      for (const name of Object.keys(expected)) {
        const property = properties.get(name), shouldFilter = ['tenantId', 'workspaceId', 'recordType', 'recordId', 'revision', 'contentHash'].includes(name);
        if (property.indexFilterable !== shouldFilter || property.indexSearchable !== false) throw Error('Weaviate schema has an unsafe or inefficient index configuration for property: ' + name + '. Create a versioned collection with the declared schema before enabling shared writes.');
      }
      if (schema?.vectorizer !== 'none') throw Error('Weaviate shared-store collection must not generate vectors from workspace payloads.');
      return { provider: p, schemaVersion: SCHEMA_VERSION_V3, supportedVersions: [SCHEMA_VERSION, SCHEMA_VERSION_V2, SCHEMA_VERSION_V3], recordTypes: [...RECORD_TYPES] };
    }
    const indexName = this.config.collection, mapping = schema?.[indexName]?.mappings || Object.values(schema || {})[0]?.mappings;
    if (!mapping || mapping.dynamic !== 'strict') throw Error('Search index must use strict dynamic mapping before shared writes are enabled.');
    for (const [field, type] of Object.entries(SCHEMA_MANIFEST.fields)) {
      const property = mapping.properties?.[field], expected = type === 'bounded-json' ? 'object' : type;
      if (!property || property.type !== expected || (type === 'bounded-json' && property.enabled !== false)) throw Error('Search index has a missing or incompatible schema field: ' + field);
    }
    return { provider: p, schemaVersion: SCHEMA_VERSION_V3, supportedVersions: [SCHEMA_VERSION, SCHEMA_VERSION_V2, SCHEMA_VERSION_V3], recordTypes: [...RECORD_TYPES] };
  }

  async ensureWeaviateTenant() {
    const tenant = weaviateTenant(this.config), endpoint = '/v1/schema/' + encodeURIComponent(this.className) + '/tenants';
    try { await this.request(endpoint, { method: 'POST', body: [{ name: tenant }] }); }
    catch (error) {
      const existing = await this.request(endpoint + '/' + encodeURIComponent(tenant), { allowNotFound: true }).catch(() => null);
      if (!existing || existing.name !== tenant) throw error;
    }
  }

  async append(raw) {
    const doc = record(raw, this.config), natural = [doc.tenantId, doc.workspaceId, doc.recordType, doc.recordId, doc.revision].join('\0');
    const provider = this.config.provider, id = idFor(natural);
    let result;
    try {
      if (provider === 'qdrant') {
        const pointId = weaviateUuid(natural);
        result = await this.request('/collections/' + encodeURIComponent(this.config.collection) + '/points?wait=true&ordering=strong&update_mode=insert_only', { method: 'PUT', body: { points: [{ id: pointId, vector: {}, payload: doc }] }, retryable: true });
      } else if (provider === 'weaviate') {
        const uuid = weaviateUuid(natural);
        const { payload, ...metadata } = doc;
        result = await this.request('/v1/objects?consistency_level=ALL', { method: 'POST', body: { class: this.className, id: uuid, tenant: weaviateTenant(this.config), properties: { ...metadata, payloadJson: JSON.stringify(payload) } }, retryable: true });
      } else if (provider === 'surrealdb') {
        result = await this.surrealQuery('CREATE ONLY workspace_record:' + id + ' CONTENT ' + JSON.stringify(doc) + ';');
      } else result = await this.request('/' + encodeURIComponent(this.config.collection) + '/_create/' + id + '?refresh=wait_for', { method: 'PUT', body: doc, retryable: true });
    } catch (error) {
      // Deterministic IDs make a retry safe only when the existing immutable
      // revision has exactly the same digest.
      const existing = await this.get(doc.recordType, doc.recordId, doc.revision).catch(() => []);
      if (!existing.length) throw error;
      if (existing.some(item => item.contentHash !== doc.contentHash)) throw Error('Immutable database revision ID already exists with different content. Resolve the writer conflict before retrying.');
      return { id, revision: doc.revision, idempotent: true };
    }
    const stored = await this.get(doc.recordType, doc.recordId, doc.revision);
    if (!stored.some(item => item.contentHash === doc.contentHash)) throw Error('Database acknowledged the write but read-back verification did not find the matching revision.');
    return { id, revision: doc.revision, result };
  }

  async get(recordType, recordId, revision) {
    const c = this.config, filter = { tenantId: c.tenantId, workspaceId: c.workspaceId, recordType, recordId, revision };
    if (c.provider === 'qdrant') {
      const result = await this.request('/collections/' + encodeURIComponent(c.collection) + '/points/scroll?consistency=all', { method: 'POST', body: { limit: 2, with_payload: true, with_vector: false, filter: { must: Object.entries(filter).map(([key, value]) => ({ key, match: { value } })) } }, retryable: true });
      return (result?.result?.points || []).map(point => validateStored(point.payload, c, recordType));
    }
    if (c.provider === 'elasticsearch' || c.provider === 'opensearch') {
      const result = await this.request('/' + encodeURIComponent(c.collection) + '/_search', { method: 'POST', body: { size: 2, query: { bool: { filter: Object.entries(filter).map(([key, value]) => ({ term: { [key]: value } })) } } }, retryable: true });
      return (result?.hits?.hits || []).map(hit => validateStored(hit._source, c, recordType));
    }
    if (c.provider === 'surrealdb') {
      const where = Object.entries(filter).map(([key, value]) => key + ' = ' + JSON.stringify(value)).join(' AND ');
      const result = await this.surrealQuery('SELECT * FROM workspace_record WHERE ' + where + ' LIMIT 2;');
      return (Array.isArray(result?.[0]) ? result[0] : []).map(({ id: _id, ...doc }) => validateStored(doc, c, recordType));
    }
    const uuid = weaviateUuid([c.tenantId, c.workspaceId, recordType, recordId, revision].join('\0'));
    const item = await this.request('/v1/objects/' + encodeURIComponent(this.className) + '/' + uuid + '?tenant=' + encodeURIComponent(weaviateTenant(c)) + '&consistency_level=ALL', { allowNotFound: true });
    if (!item) return [];
    const properties = item.properties || {};
    let payload;
    try { payload = JSON.parse(properties.payloadJson || 'null'); } catch { throw Error('Weaviate record payload is invalid JSON.'); }
    return [validateStored({ ...properties, payload }, c, recordType)];
  }

  supportsCoordinationHeadCas() { return this.config.provider !== 'weaviate'; }

  async readCoordinationHead() {
    if (!this.supportsCoordinationHeadCas()) throw Error('This provider does not support shared Multiplexer coordination-head compare-and-set.');
    const identity = coordinationIdentity(this.config);
    const id = idFor([this.config.tenantId, this.config.workspaceId, 'workspace_coordination_head', 'coordination-head', 'head-v1'].join('\0'));
    if (this.config.provider === 'qdrant') {
      const docs = await this.get('workspace_coordination_head', 'coordination-head', 'head-v1');
      if (!docs.length) return null;
      if (docs.length !== 1) throw Error('Shared workspace has duplicate coordination heads; preserve the records and resolve this state before writing.');
      return { head: docs[0], providerRevision: { contentHash: docs[0].contentHash }, identity };
    }
    if (this.config.provider === 'surrealdb') {
      const docs = await this.get('workspace_coordination_head', 'coordination-head', 'head-v1');
      if (!docs.length) return null;
      if (docs.length !== 1) throw Error('Shared workspace has duplicate coordination heads; preserve the records and resolve this state before writing.');
      return { head: docs[0], providerRevision: { contentHash: docs[0].contentHash }, identity };
    }
    const result = await this.request('/' + encodeURIComponent(this.config.collection) + '/_doc/' + id + '?seq_no_primary_term=true', { allowNotFound: true, retryable: true });
    if (!result || result.found === false || !result._source) return null;
    const head = validateStored(result._source, this.config, 'workspace_coordination_head');
    if (!Number.isSafeInteger(result._seq_no) || !Number.isSafeInteger(result._primary_term)) throw Error('Database did not return coordination-head OCC metadata; no shared-board write is safe.');
    return { head, providerRevision: { seqNo: result._seq_no, primaryTerm: result._primary_term, contentHash: head.contentHash }, identity };
  }

  async createCoordinationHead(raw) {
    if (!this.supportsCoordinationHeadCas()) throw Error('This provider does not support shared Multiplexer coordination-head compare-and-set.');
    if (raw?.recordType !== 'workspace_coordination_head' || raw.recordId !== 'coordination-head' || raw.revision !== 'head-v1' || raw.parentRevision !== null) throw Error('Initial coordination-head record identity is invalid.');
    await this.append(raw);
    const current = await this.readCoordinationHead();
    const expected = record(raw, this.config);
    if (!current || current.head.contentHash !== expected.contentHash) throw Error('Initial coordination head did not verify after create-only insertion.');
    return current;
  }

  async readCoordinationBoard({ createIfMissing = false, initialRevision, allowConflictResolution = false } = {}) {
    const records = await this.list('multiplexer_board', { recordId: 'board' });
    let head = await this.readCoordinationHead();
    if (!head && createIfMissing) {
      const branches = boardHeads(records);
      let selected = null;
      if (initialRevision !== undefined && initialRevision !== null) {
        selected = records.find(item => item.revision === initialRevision) || null;
        if (!selected) throw Error('The requested initial coordination-board revision is missing.');
        if (branches.length > 1 && !allowConflictResolution) throw Error('The shared board has concurrent revisions. Resolve them before creating its coordination head.');
      } else {
        if (branches.length > 1) throw Error('The shared board has concurrent revisions. Resolve them before creating its coordination head.');
        selected = branches[0] || null;
      }
      const payload = { format: 'rabbithole/workspace-coordination-head/v1', boardRevisionHash: selected?.contentHash || null, completedRunsRootHash: null, fencingNumber: 0, activeRun: null };
      const raw = { recordType: 'workspace_coordination_head', recordId: 'coordination-head', revision: 'head-v1', parentRevision: null, actorId: 'shared-board-setup', payload };
      try { head = await this.createCoordinationHead(raw); }
      catch (error) {
        head = await this.readCoordinationHead().catch(() => null);
        if (!head || head.head.payload.boardRevisionHash !== payload.boardRevisionHash) throw error;
      }
    }
    const board = head?.head.payload.boardRevisionHash === null ? null : records.find(item => item.contentHash === head?.head.payload.boardRevisionHash) || null;
    if (head && head.head.payload.boardRevisionHash !== null && !board) throw Error('The authoritative shared-board revision is missing; preserve the coordination head and inspect the database.');
    return { head, board, records, branches: boardHeads(records) };
  }

  async commitBoardRevision({ expectedRevision = null, actorId, tasks, resolves, revision = crypto.randomUUID() }) {
    if (!safeId(actorId) || !Array.isArray(tasks) || !safeId(revision)) throw Error('Coordinated board revision metadata is invalid.');
    const selected = await this.readCoordinationBoard({ createIfMissing: true, initialRevision: expectedRevision, allowConflictResolution: Array.isArray(resolves) && resolves.length > 0 });
    const currentRevision = selected.board?.revision || null;
    if (currentRevision !== expectedRevision) throw Error('The authoritative shared board changed after review. Reload it and retry with its current revision.');
    const payload = { tasks, ...(Array.isArray(resolves) && resolves.length ? { resolves } : {}) };
    const parentRevision = selected.board?.revision || null;
    await this.append({ recordType: 'multiplexer_board', recordId: 'board', revision, parentRevision, actorId, payload });
    const written = await this.get('multiplexer_board', 'board', revision);
    if (written.length !== 1 || canonicalJson(written[0].payload) !== canonicalJson(payload)) throw Error('The immutable board revision did not verify after append. It remains unreferenced; inspect before retrying.');
    const headPayload = { ...selected.head.head.payload, boardRevisionHash: written[0].contentHash };
    const result = await this.compareAndSwapCoordinationHead(selected.head, {
      recordType: 'workspace_coordination_head', recordId: 'coordination-head', revision: 'head-v1',
      parentRevision: selected.head.head.contentHash, actorId, payload: headPayload,
    });
    if (result.status !== 'committed') throw Error(result.status === 'conflict'
      ? 'Another install advanced the coordination head. The board revision was retained but is unreferenced; reload before retrying.'
      : 'The coordination-head result is uncertain. Do not retry this board write; inspect the current head and reconcile its board revision.');
    return { revision: written[0].revision, contentHash: written[0].contentHash, parentRevision, head: result };
  }

  async compareAndSwapCoordinationHead(expectedRead, raw) {
    if (!this.supportsCoordinationHeadCas()) throw Error('This provider does not support shared Multiplexer coordination-head compare-and-set.');
    const identity = coordinationIdentity(this.config);
    if (!expectedRead || typeof expectedRead !== 'object' || expectedRead.identity !== identity
      || !expectedRead.head || !expectedRead.providerRevision || !/^[a-f0-9]{64}$/.test(expectedRead.providerRevision.contentHash || '')
      || expectedRead.providerRevision.contentHash !== expectedRead.head.contentHash) throw Error('Expected coordination-head snapshot is invalid. Read the current head before writing.');
    if (raw?.recordType !== 'workspace_coordination_head' || raw.recordId !== 'coordination-head' || raw.revision !== 'head-v1') throw Error('Replacement coordination-head record identity is invalid.');
    const current = validateStored(expectedRead.head, this.config, 'workspace_coordination_head');
    const next = record(raw, this.config), provider = this.config.provider;
    validateCoordinationHeadAdvance(current, next);
    const oldRun = current.payload.activeRun, newRun = next.payload.activeRun;
    const boardRecords = await this.list('multiplexer_board', { recordId: 'board' });
    const resolveBoard = revisionHash => {
      if (revisionHash === null) return null;
      const board = boardRecords.find(item => item.contentHash === revisionHash);
      if (!board) throw Error('Coordination head references a missing immutable board revision.');
      return board;
    };
    const currentBoard = resolveBoard(current.payload.boardRevisionHash), nextBoard = resolveBoard(next.payload.boardRevisionHash);
    const boardTasks = board => new Map((board?.payload.tasks || []).map(task => [task.id, task]));
    const currentTasks = boardTasks(currentBoard), nextTasks = boardTasks(nextBoard);
    if (newRun && newRun.taskIds.some(taskId => !nextTasks.has(taskId))) throw Error('Every reserved factory task must exist in the authoritative board revision.');
    const reservedTaskIds = new Set([...(oldRun?.taskIds || []), ...(newRun?.taskIds || [])]);
    const reservedTaskChanged = next.payload.boardRevisionHash !== current.payload.boardRevisionHash
      && [...reservedTaskIds].some(taskId => canonicalJson(currentTasks.get(taskId) ?? null) !== canonicalJson(nextTasks.get(taskId) ?? null));
    if (reservedTaskChanged && (!newRun || raw.actorId !== newRun.ownerActorId || newRun.transitionHash === oldRun?.transitionHash)) throw Error('A reserved task board change requires its active run owner, current fence and a new transition receipt.');
    let previousTransition = null;
    if (oldRun) {
      const previous = await this.get('factory_run_transition', oldRun.runId, oldRun.transitionHash);
      if (previous.length !== 1) throw Error('Current factory transition is missing or duplicated; no coordination-head write is safe.');
      previousTransition = previous[0];
      if (previousTransition.payload.runId !== oldRun.runId || previousTransition.payload.fencingNumber !== oldRun.fencingNumber
        || previousTransition.payload.manifestHash !== oldRun.manifestHash || previousTransition.actorId !== oldRun.ownerActorId
        || previousTransition.payload.status !== undefined && previousTransition.payload.status !== oldRun.status
        || previousTransition.payload.publicationPhase !== undefined && previousTransition.payload.publicationPhase !== oldRun.publicationPhase
        || previousTransition.payload.publicationAttemptId !== undefined && previousTransition.payload.publicationAttemptId !== oldRun.publicationAttemptId) throw Error('Current factory transition does not match the active run, owner, status, publication state, manifest and fence.');
      if (newRun && (!Number.isSafeInteger(oldRun.artifactBytes) || previousTransition.payload.artifactBytes !== oldRun.artifactBytes)) throw Error('Active factory run artifact-byte accounting does not match its current transition.');
      if (newRun && (previousTransition.payload.bundleUncompressedBytes !== oldRun.bundleUncompressedBytes
        || previousTransition.payload.bundleObjectCount !== oldRun.bundleObjectCount)) throw Error('Active factory run Git bundle accounting does not match its current transition.');
    }
    if (!oldRun && newRun) {
      const registry = await this._readFactoryRunRegistry({ limit: 1, runId: newRun.runId, observed: { head: current } });
      if (registry.target) throw Error('Factory run ID has already been completed in this shared workspace. Choose a new run ID.');
    }
    if (newRun && (!oldRun || newRun.transitionHash !== oldRun.transitionHash)) {
      if (oldRun && oldRun.artifactBytes === undefined) throw Error('This active run predates artifact-byte accounting. Preserve it for inspection and create a fresh run before continuing.');
      const transitions = await this.get('factory_run_transition', newRun.runId, newRun.transitionHash);
      if (transitions.length !== 1) throw Error('Coordination head references a missing or duplicated immutable factory transition.');
      const transition = transitions[0], expectedParent = oldRun?.transitionHash || null;
      const expectedSequence = previousTransition ? previousTransition.payload.sequence + 1 : 1;
      if (transition.parentRevision !== expectedParent || transition.payload.sequence !== expectedSequence
        || transition.payload.runId !== newRun.runId || transition.payload.fencingNumber !== newRun.fencingNumber
        || transition.payload.manifestHash !== newRun.manifestHash || transition.actorId !== newRun.ownerActorId
        || !Number.isSafeInteger(transition.payload.artifactBytes) || transition.payload.artifactBytes !== newRun.artifactBytes
        || !Array.isArray(transition.payload.artifactDescriptors) || !Number.isSafeInteger(transition.payload.bundleUncompressedBytes) || transition.payload.bundleUncompressedBytes !== newRun.bundleUncompressedBytes
        || !Number.isSafeInteger(transition.payload.bundleObjectCount) || transition.payload.bundleObjectCount !== newRun.bundleObjectCount
        || transition.payload.status !== newRun.status || transition.payload.publicationPhase !== newRun.publicationPhase
        || transition.payload.publicationAttemptId !== newRun.publicationAttemptId) throw Error('Factory transition receipt does not extend the current run, actor, manifest, fence, status, publication phase and artifact-byte total.');
      const previousArtifactBytes = previousTransition?.payload.artifactBytes || 0;
      const previousBundleBytes = previousTransition?.payload.bundleUncompressedBytes || 0;
      const previousBundleObjects = previousTransition?.payload.bundleObjectCount || 0;
      let referencedArtifactBytes = 0, referencedBundleBytes = 0, referencedBundleObjects = 0;
      let initialManifestFound = false;
      for (let index = 0; index < transition.payload.artifactHashes.length; index++) {
        const artifactHash = transition.payload.artifactHashes[index], declared = transition.payload.artifactDescriptors[index];
        const artifact = await this.readFactoryArtifact({ runId: newRun.runId, artifactHash });
        if (!declared || declared.artifactHash !== artifactHash || declared.artifactKind !== artifact.descriptor.artifactKind
          || declared.taskId !== artifact.descriptor.taskId || declared.byteLength !== artifact.bytes.length) throw Error('Factory transition artifact descriptor does not match its content-addressed chunks.');
        referencedArtifactBytes += artifact.descriptor.totalByteLength;
        if (!oldRun && artifactHash === newRun.manifestHash && artifact.descriptor.artifactKind === 'manifest') initialManifestFound = true;
        if (previousArtifactBytes + referencedArtifactBytes > MAX_FACTORY_RUN_ARTIFACT_BYTES) throw Error('Factory artifacts exceed the 512 MiB run-wide transfer limit.');
        if (artifact.descriptor.artifactKind !== 'manifest') {
          const bundle = declared.bundleDescriptor;
          FactoryArtifacts.validateDescriptor(bundle);
          if (bundle.runId !== newRun.runId || bundle.artifactKind !== declared.artifactKind || bundle.taskId !== declared.taskId
            || bundle.fencingNumber !== newRun.fencingNumber || bundle.sha256 !== artifactHash || bundle.byteLength !== artifact.bytes.length) throw Error('Factory Git bundle descriptor does not match the active run fence or artifact chunks.');
          const parsed = FactoryArtifacts.parseBundleHeader(artifact.bytes, bundle);
          if (parsed.packBytes !== bundle.packBytes) throw Error('Factory Git bundle compressed pack length does not match its immutable descriptor.');
          referencedBundleBytes += bundle.uncompressedObjectBytes;
          referencedBundleObjects += bundle.objectCount;
        } else if (declared.bundleDescriptor !== null) throw Error('Factory manifest artifact cannot declare Git bundle metadata.');
      }
      if (!oldRun && !initialManifestFound) throw Error('Initial factory authorization must reference its verified manifest artifact.');
      if (newRun.artifactBytes !== previousArtifactBytes + referencedArtifactBytes) throw Error('Factory transition artifact-byte total does not match its verified artifact chunks.');
      if (newRun.bundleUncompressedBytes !== previousBundleBytes + referencedBundleBytes
        || newRun.bundleObjectCount !== previousBundleObjects + referencedBundleObjects) throw Error('Factory transition Git bundle totals do not match its verified artifact descriptors.');
    }
    if (oldRun && !newRun) {
      const entries = await this.get('factory_run_registry', 'factory-runs', next.payload.completedRunsRootHash);
      if (entries.length !== 1) throw Error('Run release requires one verified immutable completed-run registry entry.');
      const entry = entries[0], expectedStatus = oldRun.publicationPhase === 'published' ? 'published' : 'abandoned';
      if (entry.parentRevision !== current.payload.completedRunsRootHash || entry.payload.runId !== oldRun.runId
        || entry.payload.manifestHash !== oldRun.manifestHash || entry.payload.transitionHash !== oldRun.transitionHash
        || entry.payload.status !== expectedStatus || entry.actorId !== raw.actorId || raw.actorId !== oldRun.ownerActorId) throw Error('Completed-run registry entry does not extend the current registry and terminal run state.');
    }
    if (provider === 'qdrant') {
      const natural = [this.config.tenantId, this.config.workspaceId, 'workspace_coordination_head', 'coordination-head', 'head-v1'].join('\0');
      const pointId = weaviateUuid(natural);
      const filter = { must: Object.entries({ tenantId: this.config.tenantId, workspaceId: this.config.workspaceId, recordType: 'workspace_coordination_head', recordId: 'coordination-head', revision: 'head-v1', contentHash: expectedRead.providerRevision.contentHash }).map(([key, value]) => ({ key, match: { value } })) };
      try {
        await this.request('/collections/' + encodeURIComponent(this.config.collection) + '/points?wait=true&ordering=strong&update_mode=update_only', {
          method: 'PUT', body: { points: [{ id: pointId, vector: {}, payload: next }], update_filter: filter }, retryable: false,
        });
      } catch (error) {
        const observed = await this.readCoordinationHead().catch(() => null);
        if (observed?.head.contentHash === next.contentHash) return { status: 'committed', ...observed };
        if (error.status === 409) return { status: 'conflict', current: observed };
        return { status: 'uncertain', current: observed, error: String(error.message || error).slice(0, 300) };
      }
    } else if (provider === 'surrealdb') {
      const natural = [this.config.tenantId, this.config.workspaceId, 'workspace_coordination_head', 'coordination-head', 'head-v1'].join('\0');
      const id = idFor(natural);
      const query = 'UPDATE ONLY workspace_record:' + id + ' CONTENT ' + JSON.stringify(next)
        + ' WHERE contentHash = ' + JSON.stringify(expectedRead.providerRevision.contentHash) + ' RETURN AFTER;';
      try {
        await this.surrealQuery(query);
      } catch (error) {
        const observed = await this.readCoordinationHead().catch(() => null);
        if (observed?.head.contentHash === next.contentHash) return { status: 'committed', ...observed };
        if (error.surrealQueryFailed && observed?.head.contentHash === expectedRead.providerRevision.contentHash) return { status: 'conflict', current: observed };
        return { status: 'uncertain', current: observed, error: String(error.message || error).slice(0, 300) };
      }
      const observed = await this.readCoordinationHead().catch(error => ({ readError: String(error.message || error) }));
      if (observed?.head?.contentHash === next.contentHash) return { status: 'committed', ...observed };
      if (observed?.head?.contentHash === expectedRead.providerRevision.contentHash) return { status: 'conflict', current: observed };
      if (observed?.readError) return { status: 'uncertain', error: observed.readError };
      return { status: 'uncertain', current: observed, error: 'The SurrealDB coordination head advanced before read-back; reconcile its transition chain before deciding whether this write committed.' };
    } else {
      if (!Number.isSafeInteger(expectedRead.providerRevision.seqNo) || !Number.isSafeInteger(expectedRead.providerRevision.primaryTerm)) throw Error('Expected OpenSearch/Elasticsearch coordination-head OCC metadata is missing.');
      const id = idFor([this.config.tenantId, this.config.workspaceId, 'workspace_coordination_head', 'coordination-head', 'head-v1'].join('\0'));
      const path = '/' + encodeURIComponent(this.config.collection) + '/_doc/' + id
        + '?if_seq_no=' + expectedRead.providerRevision.seqNo + '&if_primary_term=' + expectedRead.providerRevision.primaryTerm + '&refresh=wait_for';
      try { await this.request(path, { method: 'PUT', body: next, retryable: false }); }
      catch (error) {
        const observed = await this.readCoordinationHead().catch(() => null);
        if (observed?.head.contentHash === next.contentHash) return { status: 'committed', ...observed };
        if (error.status === 409) return { status: 'conflict', current: observed };
        return { status: 'uncertain', current: observed, error: String(error.message || error).slice(0, 300) };
      }
    }
    const observed = await this.readCoordinationHead().catch(error => ({ readError: String(error.message || error) }));
    if (observed?.head?.contentHash === next.contentHash) return { status: 'committed', ...observed };
    if (observed?.readError) return { status: 'uncertain', error: observed.readError };
    return { status: 'uncertain', current: observed, error: 'The coordination head advanced before read-back; reconcile its transition chain before deciding whether this write committed.' };
  }

  async writeFactoryArtifact(options) {
    return this._writeFactoryArtifact(options, true);
  }

  async _writeFactoryArtifact(options, verifyAfterWrite) {
    const { runId, artifactKind, taskId = null, transitionHash = null, actorId, bytes } = options || {};
    if (!safeId(runId) || !safeId(actorId) || !['manifest', 'task_bundle', 'candidate_bundle'].includes(artifactKind)
      || artifactKind === 'task_bundle' && !/^[A-Za-z0-9_-]{1,100}$/.test(taskId || '')
      || artifactKind !== 'task_bundle' && taskId !== null || typeof verifyAfterWrite !== 'boolean'
      || transitionHash !== null && !/^[a-f0-9]{64}$/.test(transitionHash || '')) throw Error('Factory artifact identity is invalid.');
    const data = Buffer.isBuffer(bytes) ? Buffer.from(bytes) : bytes instanceof Uint8Array ? Buffer.from(bytes) : null;
    if (!data || !data.length || data.length > MAX_FACTORY_ARTIFACT_BYTES) throw Error('Factory artifact must contain 1 byte to 64 MiB.');
    const artifactHash = crypto.createHash('sha256').update(data).digest('hex');
    const chunkCount = Math.ceil(data.length / MAX_FACTORY_ARTIFACT_CHUNK_BYTES);
    if (chunkCount > 86) throw Error('Factory artifact exceeds the supported chunk count.');
    for (let chunkIndex = 0; chunkIndex < chunkCount; chunkIndex++) {
      const chunk = data.subarray(chunkIndex * MAX_FACTORY_ARTIFACT_CHUNK_BYTES, Math.min(data.length, (chunkIndex + 1) * MAX_FACTORY_ARTIFACT_CHUNK_BYTES));
      const payload = {
        format: 'rabbithole/factory-run-artifact-chunk/v1', runId, artifactKind, artifactHash, taskId, transitionHash,
        chunkIndex, chunkCount, totalByteLength: data.length, chunkByteLength: chunk.length, data: chunk.toString('base64'),
      };
      const recordId = idFor(runId + '\0' + artifactHash + '\0' + chunkIndex), revision = artifactHash + '.' + chunkIndex;
      const existing = await this.get('factory_run_artifact_chunk', recordId, revision);
      if (existing.length) {
        if (existing.length !== 1) throw Error('Factory artifact chunk is duplicated; preserve the records and inspect the shared run.');
        const old = existing[0].payload;
        if (old.runId !== runId || old.artifactHash !== artifactHash || old.artifactKind !== artifactKind
          || old.taskId !== taskId || old.chunkIndex !== chunkIndex || old.chunkCount !== chunkCount
          || old.totalByteLength !== data.length || old.chunkByteLength !== chunk.length
          || Buffer.from(old.data, 'base64').compare(chunk) !== 0) throw Error('An existing content-addressed factory artifact chunk conflicts with the requested bytes or metadata.');
        continue;
      }
      await this.append({
        recordType: 'factory_run_artifact_chunk',
        recordId, revision, parentRevision: null, actorId, payload,
      });
    }
    const descriptor = { runId, artifactKind, artifactHash, taskId, transitionHash, actorId, chunkCount, totalByteLength: data.length };
    if (!verifyAfterWrite) return descriptor;
    const verified = await this.readFactoryArtifact({ runId, artifactHash, expectedKind: artifactKind, expectedTaskId: taskId });
    if (!verified || !verified.bytes.equals(data)) throw Error('Factory artifact chunks did not verify after upload. They remain unreferenced until a transition receipt and coordination-head update reference them.');
    return verified.descriptor;
  }

  async readFactoryArtifact({ runId, artifactHash, expectedKind, expectedTaskId } = {}) {
    if (!safeId(runId) || !/^[a-f0-9]{64}$/.test(artifactHash || '')) throw Error('Factory artifact lookup identity is invalid.');
    if (expectedKind !== undefined && !['manifest', 'task_bundle', 'candidate_bundle'].includes(expectedKind)) throw Error('Factory artifact kind is invalid.');
    if (expectedTaskId !== undefined && expectedTaskId !== null && !/^[A-Za-z0-9_-]{1,100}$/.test(expectedTaskId)) throw Error('Factory artifact task ID is invalid.');
    const readChunk = async index => {
      const recordId = idFor(runId + '\0' + artifactHash + '\0' + index), revision = artifactHash + '.' + index;
      const docs = await this.get('factory_run_artifact_chunk', recordId, revision);
      if (docs.length !== 1) throw Error(docs.length ? 'Factory artifact chunk is duplicated; preserve the records and inspect the shared run.' : 'Factory artifact chunk set is incomplete; the run remains inspectable but this artifact cannot be used.');
      const doc = docs[0], payload = doc.payload;
      if (payload.runId !== runId || payload.artifactHash !== artifactHash || payload.chunkIndex !== index
        || expectedKind !== undefined && payload.artifactKind !== expectedKind
        || expectedTaskId !== undefined && payload.taskId !== expectedTaskId) throw Error('Factory artifact chunk does not match the requested run or artifact.');
      return doc;
    };
    const first = await readChunk(0), metadata = first.payload;
    const chunks = [Buffer.from(metadata.data, 'base64')];
    for (let index = 1; index < metadata.chunkCount; index++) {
      const doc = await readChunk(index), payload = doc.payload;
      for (const key of ['artifactKind', 'artifactHash', 'taskId', 'transitionHash', 'chunkCount', 'totalByteLength']) {
        if (payload[key] !== metadata[key]) throw Error('Factory artifact chunks disagree about their shared metadata.');
      }
      chunks.push(Buffer.from(payload.data, 'base64'));
    }
    const bytes = Buffer.concat(chunks);
    if (bytes.length !== metadata.totalByteLength || crypto.createHash('sha256').update(bytes).digest('hex') !== artifactHash) throw Error('Factory artifact byte length or digest does not match its immutable chunk set.');
    return {
      descriptor: {
        runId, artifactKind: metadata.artifactKind, artifactHash, taskId: metadata.taskId, actorId: first.actorId,
        transitionHash: metadata.transitionHash, chunkCount: metadata.chunkCount, totalByteLength: metadata.totalByteLength,
      },
      bytes,
    };
  }

  async advanceFactoryRun({ expectedRead, actorId, transitionType, nextActiveRun, artifacts = [], boardRevisionHash } = {}) {
    if (!this.supportsCoordinationHeadCas()) throw Error('This provider does not support shared Multiplexer coordination-head compare-and-set.');
    let current = expectedRead?.head;
    if (!current || !safeId(actorId) || !nextActiveRun || typeof nextActiveRun !== 'object' || Array.isArray(nextActiveRun)
      || !safeId(nextActiveRun.runId) || nextActiveRun.ownerActorId !== actorId || !Array.isArray(artifacts) || artifacts.length > 256
      || typeof transitionType !== 'string' || !/^[a-z][a-z0-9_]{0,63}$/.test(transitionType)) throw Error('Factory run transition request is invalid.');
    const identity = coordinationIdentity(this.config);
    if (expectedRead.identity !== identity || expectedRead.providerRevision?.contentHash !== current.contentHash) throw Error('Expected coordination-head snapshot is invalid. Read the current head before writing.');
    current = validateStored(current, this.config, 'workspace_coordination_head');
    if (!['qdrant', 'surrealdb'].includes(this.config.provider) && (!Number.isSafeInteger(expectedRead.providerRevision.seqNo) || !Number.isSafeInteger(expectedRead.providerRevision.primaryTerm))) throw Error('Database coordination-head OCC metadata is missing.');
    if (boardRevisionHash !== undefined && boardRevisionHash !== null && !/^[a-f0-9]{64}$/.test(boardRevisionHash)) throw Error('Factory board revision hash is invalid.');
    const oldRun = current.payload?.activeRun || null;
    let parentTransitionHash = null, sequence = 1;
    if (oldRun) {
      if (oldRun.artifactBytes === undefined || oldRun.bundleUncompressedBytes === undefined || oldRun.bundleObjectCount === undefined) throw Error('This active run predates Git artifact accounting. Preserve it for inspection and create a fresh run before continuing.');
      if (oldRun.runId !== nextActiveRun.runId || oldRun.manifestHash !== nextActiveRun.manifestHash) throw Error('An active factory run cannot be replaced by another run or manifest.');
      const previous = await this.get('factory_run_transition', oldRun.runId, oldRun.transitionHash);
      if (previous.length !== 1) throw Error('Current factory transition is missing or duplicated; no new transition is safe.');
      parentTransitionHash = oldRun.transitionHash;
      sequence = previous[0].payload.sequence + 1;
      if (sequence > 10000) throw Error('Factory run exceeded its 10,000-transition limit.');
    }
    const normalizedArtifacts = artifacts.map(item => {
      if (!item || typeof item !== 'object' || Array.isArray(item)) throw Error('Factory artifact input is invalid.');
      const bytes = Buffer.isBuffer(item.bytes) ? Buffer.from(item.bytes) : item.bytes instanceof Uint8Array ? Buffer.from(item.bytes) : null;
      if (!bytes || !bytes.length || bytes.length > MAX_FACTORY_ARTIFACT_BYTES) throw Error('Factory artifact must contain 1 byte to 64 MiB.');
      const artifactKind = item.artifactKind, taskId = item.taskId ?? null;
      if (!['manifest', 'task_bundle', 'candidate_bundle'].includes(artifactKind)
        || artifactKind === 'task_bundle' && !/^[A-Za-z0-9_-]{1,100}$/.test(taskId || '')
        || artifactKind !== 'task_bundle' && taskId !== null) throw Error('Factory artifact kind or task ID is invalid.');
      const artifactHash = crypto.createHash('sha256').update(bytes).digest('hex');
      let bundleDescriptor = item.bundleDescriptor ?? null;
      if (artifactKind === 'manifest') {
        if (bundleDescriptor !== null) throw Error('Factory manifest artifact cannot declare Git bundle metadata.');
      } else {
        FactoryArtifacts.validateDescriptor(bundleDescriptor);
        if (bundleDescriptor.runId !== nextActiveRun.runId || bundleDescriptor.artifactKind !== artifactKind
          || bundleDescriptor.taskId !== taskId || bundleDescriptor.fencingNumber !== nextActiveRun.fencingNumber
          || bundleDescriptor.sha256 !== artifactHash || bundleDescriptor.byteLength !== bytes.length) throw Error('Factory Git bundle descriptor does not match the run, fence or artifact bytes.');
        const parsed = FactoryArtifacts.parseBundleHeader(bytes, bundleDescriptor);
        if (parsed.packBytes !== bundleDescriptor.packBytes) throw Error('Factory Git bundle compressed pack length does not match its descriptor.');
        bundleDescriptor = JSON.parse(JSON.stringify(bundleDescriptor));
      }
      return { bytes, artifactKind, taskId, artifactHash, bundleDescriptor };
    });
    const artifactHashes = normalizedArtifacts.map(item => item.artifactHash);
    if (new Set(artifactHashes).size !== artifactHashes.length) throw Error('Factory transition cannot list duplicate artifact hashes.');
    if (!oldRun && !normalizedArtifacts.some(item => item.artifactKind === 'manifest' && item.artifactHash === nextActiveRun.manifestHash)) throw Error('Initial factory authorization must include its content-addressed manifest artifact.');
    const artifactBytes = (oldRun?.artifactBytes || 0) + normalizedArtifacts.reduce((sum, item) => sum + item.bytes.length, 0);
    if (artifactBytes > MAX_FACTORY_RUN_ARTIFACT_BYTES) throw Error('Factory artifacts exceed the 512 MiB run-wide transfer limit.');
    const bundleUncompressedBytes = (oldRun?.bundleUncompressedBytes || 0) + normalizedArtifacts.reduce((sum, item) => sum + (item.bundleDescriptor?.uncompressedObjectBytes || 0), 0);
    const bundleObjectCount = (oldRun?.bundleObjectCount || 0) + normalizedArtifacts.reduce((sum, item) => sum + (item.bundleDescriptor?.objectCount || 0), 0);
    if (bundleUncompressedBytes > MAX_FACTORY_RUN_BUNDLE_UNCOMPRESSED_BYTES || bundleObjectCount > MAX_FACTORY_RUN_BUNDLE_OBJECTS) throw Error('Factory Git bundles exceed the run-wide uncompressed-object-byte or object-count limit.');
    const artifactDescriptors = normalizedArtifacts.map(item => ({
      artifactHash: item.artifactHash, artifactKind: item.artifactKind, taskId: item.taskId,
      byteLength: item.bytes.length, bundleDescriptor: item.bundleDescriptor,
    }));
    const activeRunDraft = { ...nextActiveRun, artifactBytes, bundleUncompressedBytes, bundleObjectCount, transitionHash: '0'.repeat(64) };
    const draftHead = record({
      recordType: 'workspace_coordination_head', recordId: 'coordination-head', revision: 'head-v1',
      parentRevision: current.contentHash, actorId,
      payload: { ...current.payload, ...(boardRevisionHash === undefined ? {} : { boardRevisionHash }), fencingNumber: activeRunDraft.fencingNumber, activeRun: activeRunDraft },
    }, this.config);
    validateCoordinationHeadAdvance(current, draftHead);
    const payload = {
      format: 'rabbithole/factory-run-transition/v1', runId: nextActiveRun.runId, sequence,
      fencingNumber: nextActiveRun.fencingNumber, transitionType, manifestHash: nextActiveRun.manifestHash,
      artifactHashes, artifactDescriptors, createdAt: Date.now(), artifactBytes,
      bundleUncompressedBytes, bundleObjectCount, status: nextActiveRun.status,
      publicationPhase: nextActiveRun.publicationPhase, publicationAttemptId: nextActiveRun.publicationAttemptId,
    };
    const transitionHash = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    record({
      recordType: 'factory_run_transition', recordId: nextActiveRun.runId, revision: transitionHash,
      parentRevision: parentTransitionHash, actorId, payload,
    }, this.config);
    for (const artifact of normalizedArtifacts) {
      await this._writeFactoryArtifact({
        runId: nextActiveRun.runId, artifactKind: artifact.artifactKind, taskId: artifact.taskId,
        transitionHash, actorId, bytes: artifact.bytes,
      }, false);
    }
    await this.append({
      recordType: 'factory_run_transition', recordId: nextActiveRun.runId, revision: transitionHash,
      parentRevision: parentTransitionHash, actorId, payload,
    });
    const activeRun = { ...nextActiveRun, artifactBytes, bundleUncompressedBytes, bundleObjectCount, transitionHash };
    const nextPayload = {
      ...current.payload,
      ...(boardRevisionHash === undefined ? {} : { boardRevisionHash }),
      fencingNumber: activeRun.fencingNumber,
      activeRun,
    };
    const result = await this.compareAndSwapCoordinationHead(expectedRead, {
      recordType: 'workspace_coordination_head', recordId: 'coordination-head', revision: 'head-v1',
      parentRevision: current.contentHash, actorId, payload: nextPayload,
    });
    return { ...result, runId: activeRun.runId, transitionHash, artifactHashes, artifactBytes, bundleUncompressedBytes, bundleObjectCount, sequence, fencingNumber: activeRun.fencingNumber };
  }

  async releaseFactoryRun({ expectedRead, actorId, status } = {}) {
    if (!this.supportsCoordinationHeadCas()) throw Error('This provider does not support shared Multiplexer coordination-head compare-and-set.');
    let current = expectedRead?.head;
    if (!current) throw Error('Expected coordination-head snapshot is invalid. Read the current head before writing.');
    const identity = coordinationIdentity(this.config);
    if (expectedRead.identity !== identity || expectedRead.providerRevision?.contentHash !== current.contentHash) throw Error('Expected coordination-head snapshot is invalid. Read the current head before writing.');
    current = validateStored(current, this.config, 'workspace_coordination_head');
    if (!['qdrant', 'surrealdb'].includes(this.config.provider) && (!Number.isSafeInteger(expectedRead.providerRevision.seqNo) || !Number.isSafeInteger(expectedRead.providerRevision.primaryTerm))) throw Error('Database coordination-head OCC metadata is missing.');
    const active = current.payload.activeRun;
    if (!current || !active || !safeId(actorId) || active.ownerActorId !== actorId) throw Error('Only the current factory run owner can release its shared reservation.');
    const expectedStatus = active.publicationPhase === 'published' ? 'published' : 'abandoned';
    if (status !== expectedStatus) throw Error('Factory run release status does not match its verified publication phase.');
    const payload = {
      format: 'rabbithole/factory-run-registry/v1', runId: active.runId, manifestHash: active.manifestHash,
      transitionHash: active.transitionHash, status, completedAt: Date.now(),
    };
    const revision = crypto.createHash('sha256').update(JSON.stringify(payload)).digest('hex');
    const registryEntry = record({
      recordType: 'factory_run_registry', recordId: 'factory-runs', revision,
      parentRevision: current.payload.completedRunsRootHash, actorId, payload,
    }, this.config);
    const draftHead = record({
      recordType: 'workspace_coordination_head', recordId: 'coordination-head', revision: 'head-v1',
      parentRevision: current.contentHash, actorId,
      payload: { ...current.payload, completedRunsRootHash: registryEntry.contentHash, activeRun: null },
    }, this.config);
    validateCoordinationHeadAdvance(current, draftHead);
    const existing = await this._readFactoryRunRegistry({ limit: 1, runId: active.runId, observed: { head: current } });
    if (existing.target) throw Error('Active factory run already appears in the completed-run registry. Preserve and inspect this state.');
    if (existing.totalCompleted >= 10000) throw Error('Completed factory run registry reached its 10,000-entry limit. An archive operation is required before another run can be released.');
    await this.append({
      recordType: 'factory_run_registry', recordId: 'factory-runs', revision,
      parentRevision: current.payload.completedRunsRootHash, actorId, payload,
    });
    const result = await this.compareAndSwapCoordinationHead(expectedRead, {
      recordType: 'workspace_coordination_head', recordId: 'coordination-head', revision: 'head-v1',
      parentRevision: current.contentHash, actorId,
      payload: { ...current.payload, completedRunsRootHash: revision, activeRun: null },
    });
    return { ...result, runId: active.runId, registryHash: revision, status };
  }

  async _readFactoryRunRegistry({ limit = 100, runId = null, observed: suppliedRead = null } = {}) {
    if (!Number.isInteger(limit) || limit < 1 || limit > 1000 || runId !== null && !safeId(runId)) throw Error('Factory run registry lookup is invalid.');
    const observed = suppliedRead || await this.readCoordinationHead();
    if (!observed) return { observed: null, target: null, completedRuns: [], totalCompleted: 0, runIds: new Set() };
    const records = await this.list('factory_run_registry', { recordId: 'factory-runs', maxRecords: 10000, maxBytes: 64 * 1024 * 1024 });
    const byHash = new Map();
    for (const entry of records) {
      if (byHash.has(entry.contentHash)) throw Error('Completed factory run registry contains duplicate immutable revisions.');
      byHash.set(entry.contentHash, entry);
    }
    const rootHash = observed.head.payload.completedRunsRootHash;
    const completedRuns = [], revisions = new Set(), runIds = new Set();
    let target = null, hash = rootHash, count = 0;
    while (hash) {
      if (revisions.has(hash) || count >= 10000) throw Error('Completed factory run registry has a cycle or exceeds its 10,000-entry limit.');
      revisions.add(hash);
      const entry = byHash.get(hash);
      if (!entry) throw Error('Coordination head references a missing completed factory run registry entry.');
      if (entry.contentHash !== hash || runIds.has(entry.payload.runId)) throw Error('Completed factory run registry chain has an invalid hash or duplicate run ID.');
      runIds.add(entry.payload.runId);
      const summary = {
        runId: entry.payload.runId, manifestHash: entry.payload.manifestHash, transitionHash: entry.payload.transitionHash,
        status: entry.payload.status, completedAt: entry.payload.completedAt, revision: entry.revision, actorId: entry.actorId,
      };
      if (runId === entry.payload.runId) target = summary;
      if (completedRuns.length < limit) completedRuns.push(summary);
      hash = entry.parentRevision;
      count++;
    }
    return { observed, target, completedRuns, totalCompleted: count, runIds };
  }

  async listFactoryRuns({ limit = 100 } = {}) {
    const registry = await this._readFactoryRunRegistry({ limit });
    if (!registry.observed) return { head: null, activeRun: null, completedRuns: [], totalCompleted: 0 };
    const { head } = registry.observed;
    if (head.payload.activeRun && registry.runIds.has(head.payload.activeRun.runId)) throw Error('A factory run ID appears as both active and completed in the authoritative workspace state.');
    const activeRun = head.payload.activeRun ? {
      runId: head.payload.activeRun.runId, manifestHash: head.payload.activeRun.manifestHash,
      transitionHash: head.payload.activeRun.transitionHash, status: head.payload.activeRun.status,
      publicationPhase: head.payload.activeRun.publicationPhase, ownerActorId: head.payload.activeRun.ownerActorId,
      fencingNumber: head.payload.activeRun.fencingNumber, leaseExpiresAt: head.payload.activeRun.leaseExpiresAt,
      artifactBytes: head.payload.activeRun.artifactBytes ?? null,
      bundleUncompressedBytes: head.payload.activeRun.bundleUncompressedBytes ?? null,
      bundleObjectCount: head.payload.activeRun.bundleObjectCount ?? null,
      publicationAttemptId: head.payload.activeRun.publicationAttemptId,
      taskIds: [...head.payload.activeRun.taskIds],
    } : null;
    return {
      head: { contentHash: head.contentHash, boardRevisionHash: head.payload.boardRevisionHash, fencingNumber: head.payload.fencingNumber },
      activeRun, completedRuns: registry.completedRuns, totalCompleted: registry.totalCompleted,
    };
  }

  async inspectFactoryRun(runId) {
    if (!safeId(runId)) throw Error('Factory run ID is invalid.');
    const registry = await this._readFactoryRunRegistry({ limit: 1, runId });
    const active = registry.observed?.head.payload.activeRun;
    if (active?.runId === runId && registry.target) throw Error('A factory run ID appears as both active and completed in the authoritative workspace state.');
    const selected = active?.runId === runId
      ? { runId, manifestHash: active.manifestHash, transitionHash: active.transitionHash, status: active.status, active: true, ownerActorId: active.ownerActorId, fencingNumber: active.fencingNumber, leaseExpiresAt: active.leaseExpiresAt, publicationPhase: active.publicationPhase, publicationAttemptId: active.publicationAttemptId, artifactBytes: active.artifactBytes ?? null, bundleUncompressedBytes: active.bundleUncompressedBytes ?? null, bundleObjectCount: active.bundleObjectCount ?? null, taskIds: [...active.taskIds] }
      : registry.target ? { ...registry.target, active: false } : null;
    if (!selected) return { status: 'not_found', runId, headHash: registry.observed?.head.contentHash || null };
    const records = await this.list('factory_run_transition', { recordId: runId, maxRecords: 10000, maxBytes: 64 * 1024 * 1024 });
    const byHash = new Map();
    for (const transition of records) {
      if (byHash.has(transition.contentHash)) throw Error('Factory run contains duplicate immutable transition revisions.');
      byHash.set(transition.contentHash, transition);
    }
    const newestFirst = [], seen = new Set();
    const allowedStatus = {
      authorized: ['authorized', 'integrating'],
      integrating: ['integrating', 'integration_conflict', 'integrated'],
      integration_conflict: ['integration_conflict', 'integrating', 'integrated'],
      integrated: ['integrated', 'verified'],
      verified: ['verified', 'reviewed'],
      reviewed: ['reviewed', 'publishing'],
      publishing: ['publishing'],
    };
    const allowedPhase = {
      none: ['none', 'push_pending'], push_pending: ['push_pending', 'push_uncertain', 'push_verified'],
      push_uncertain: ['push_uncertain', 'push_verified'], push_verified: ['push_verified', 'pr_create_pending'],
      pr_create_pending: ['pr_create_pending', 'pr_create_uncertain', 'published'],
      pr_create_uncertain: ['pr_create_uncertain', 'published'], published: ['published'],
    };
    let hash = selected.transitionHash, expectedSequence = null, newestFence = null, newestActor = null;
    while (hash) {
      if (seen.has(hash) || newestFirst.length >= 10000) throw Error('Factory transition chain has a cycle or exceeds its 10,000-transition limit.');
      seen.add(hash);
      const transition = byHash.get(hash);
      if (!transition) throw Error('Factory run points to a missing transition receipt.');
      const payload = transition.payload;
      if (transition.contentHash !== hash || payload.runId !== runId || payload.manifestHash !== selected.manifestHash
        || expectedSequence !== null && payload.sequence !== expectedSequence
        || newestFence !== null && payload.fencingNumber > newestFence
        || newestFence !== null && newestFence - payload.fencingNumber > 1
        || newestFence !== null && newestFence > payload.fencingNumber && newestActor === transition.actorId
        || newestFirst.length > 0 && (payload.artifactBytes ?? 0) > (newestFirst.at(-1).artifactBytes ?? 0)
        || newestFirst.length > 0 && (payload.bundleUncompressedBytes ?? 0) > (newestFirst.at(-1).bundleUncompressedBytes ?? 0)
        || newestFirst.length > 0 && (payload.bundleObjectCount ?? 0) > (newestFirst.at(-1).bundleObjectCount ?? 0)
        || newestFence === payload.fencingNumber && newestActor !== transition.actorId) throw Error('Factory transition chain does not match its run, manifest, sequence, fence or actor.');
      const immediateNewer = newestFirst.at(-1);
      if (immediateNewer?.stateBound && payload.status !== undefined && payload.publicationPhase !== undefined) {
        const startsNewEffect = payload.publicationPhase === 'none' && immediateNewer.publicationPhase === 'push_pending'
          || payload.publicationPhase === 'push_verified' && immediateNewer.publicationPhase === 'pr_create_pending';
        if (!allowedStatus[payload.status]?.includes(immediateNewer.status)
          || !allowedPhase[payload.publicationPhase]?.includes(immediateNewer.publicationPhase)
          || startsNewEffect && (!safeId(immediateNewer.publicationAttemptId) || immediateNewer.publicationAttemptId === payload.publicationAttemptId)
          || !startsNewEffect && immediateNewer.publicationAttemptId !== payload.publicationAttemptId) throw Error('Factory transition chain violates run status or one-shot publication sequencing.');
      }
      newestFirst.push({
        revision: transition.revision, parentRevision: transition.parentRevision, actorId: transition.actorId,
        sequence: payload.sequence, fencingNumber: payload.fencingNumber, transitionType: payload.transitionType,
        createdAt: payload.createdAt, artifactHashes: [...payload.artifactHashes], artifactDescriptors: payload.artifactDescriptors || [],
        artifactBytes: payload.artifactBytes ?? 0, bundleUncompressedBytes: payload.bundleUncompressedBytes ?? 0,
        bundleObjectCount: payload.bundleObjectCount ?? 0,
        status: payload.status ?? null, publicationPhase: payload.publicationPhase ?? null,
        publicationAttemptId: payload.publicationAttemptId ?? null,
        stateBound: payload.status !== undefined && payload.publicationPhase !== undefined && payload.publicationAttemptId !== undefined,
      });
      expectedSequence = payload.sequence - 1;
      newestFence = payload.fencingNumber;
      newestActor = transition.actorId;
      hash = transition.parentRevision;
    }
    if (!newestFirst.length || newestFirst.at(-1).sequence !== 1 || newestFirst.at(-1).parentRevision !== null) throw Error('Factory transition chain does not terminate at sequence 1.');
    if (newestFirst.at(-1).stateBound && (newestFirst.at(-1).status !== 'authorized'
      || newestFirst.at(-1).publicationPhase !== 'none' || newestFirst.at(-1).publicationAttemptId !== null)) throw Error('Factory transition chain does not start in the authorized, unpublished state.');
    if (selected.active && (newestFirst[0].fencingNumber !== selected.fencingNumber || newestFirst[0].actorId !== selected.ownerActorId
      || selected.artifactBytes !== null && newestFirst[0].artifactBytes !== selected.artifactBytes
      || selected.bundleUncompressedBytes !== null && newestFirst[0].bundleUncompressedBytes !== selected.bundleUncompressedBytes
      || selected.bundleObjectCount !== null && newestFirst[0].bundleObjectCount !== selected.bundleObjectCount
      || newestFirst[0].stateBound && (newestFirst[0].status !== selected.status
        || newestFirst[0].publicationPhase !== selected.publicationPhase
        || newestFirst[0].publicationAttemptId !== selected.publicationAttemptId))) throw Error('Active factory run owner, state, fence or artifact-byte total does not match its latest transition.');
    if (!selected.active && newestFirst[0].actorId !== selected.actorId) throw Error('Completed factory registry actor does not match the terminal transition owner.');
    selected.artifactBytes = newestFirst[0].artifactBytes;
    selected.bundleUncompressedBytes = newestFirst[0].bundleUncompressedBytes;
    selected.bundleObjectCount = newestFirst[0].bundleObjectCount;
    return {
      status: 'found', run: selected, totalTransitions: newestFirst.length,
      transitions: newestFirst.slice(0, 100), transitionsTruncated: newestFirst.length > 100,
      headHash: registry.observed?.head.contentHash || null,
    };
  }

  async remove(recordType, recordId, revision, expectedContentHash) {
    if (recordType !== 'migration_lock' || recordId !== 'workspace-migration' || revision !== 'active-v1' || !/^[a-f0-9]{64}$/.test(expectedContentHash || '')) throw Error('Only the active shared migration lock can be removed.');
    const docs = await this.get(recordType, recordId, revision);
    if (!docs.length) return false;
    if (docs.length !== 1 || docs[0].contentHash !== expectedContentHash) throw Error('Database record changed before removal; no record was deleted.');
    const natural = [this.config.tenantId, this.config.workspaceId, recordType, recordId, revision].join('\0'), id = idFor(natural);
    if (this.config.provider === 'qdrant') {
      // Qdrant evaluates the payload filter as part of the delete operation.
      // A stale releaser therefore cannot delete a lock recreated with a new
      // content hash between the read above and this request.
      const filter = { must: Object.entries({ tenantId: this.config.tenantId, workspaceId: this.config.workspaceId, recordType, recordId, revision, contentHash: expectedContentHash }).map(([key, value]) => ({ key, match: { value } })) };
      await this.request('/collections/' + encodeURIComponent(this.config.collection) + '/points/delete?wait=true&ordering=strong', { method: 'POST', body: { filter }, retryable: false });
    } else if (this.config.provider === 'weaviate') {
      // The schema verifier requires contentHash to have a filterable index.
      // Match the exact lock identity and digest in the delete operation so a
      // stale releaser cannot remove a replacement created after its read.
      const where = { operator: 'And', operands: Object.entries({ tenantId: this.config.tenantId, workspaceId: this.config.workspaceId, recordType, recordId, revision, contentHash: expectedContentHash }).map(([path, value]) => ({ path: [path], operator: 'Equal', valueText: value })) };
      const result = await this.request('/v1/batch/objects?tenant=' + encodeURIComponent(weaviateTenant(this.config)) + '&consistency_level=ALL', { method: 'DELETE', body: { match: { class: this.className, where }, output: 'minimal', dryRun: false }, retryable: false });
      const batch = result?.results;
      if (!batch || !Number.isSafeInteger(batch.matches) || !Number.isSafeInteger(batch.successful) || batch.failed !== 0 || batch.matches !== batch.successful || batch.successful > 1) throw Error('Weaviate did not confirm a unique conditional migration-lock deletion; inspect the lock before recovery.');
    } else if (this.config.provider === 'surrealdb') {
      const query = 'DELETE workspace_record:' + id + ' WHERE contentHash = ' + JSON.stringify(expectedContentHash) + ' RETURN BEFORE;';
      await this.surrealQuery(query);
    } else {
      const path = '/' + encodeURIComponent(this.config.collection) + '/_doc/' + id, current = await this.request(path, { allowNotFound: true, retryable: true });
      if (current?._source) {
        const doc = validateStored(current._source, this.config, recordType);
        if (doc.contentHash !== expectedContentHash) throw Error('Database record changed before removal; no record was deleted.');
        if (!Number.isSafeInteger(current._seq_no) || !Number.isSafeInteger(current._primary_term)) throw Error('Database did not return conditional-delete metadata; no record was removed.');
        await this.request(path + '?if_seq_no=' + current._seq_no + '&if_primary_term=' + current._primary_term + '&refresh=wait_for', { method: 'DELETE', retryable: false });
      }
    }
    const after = await this.get(recordType, recordId, revision);
    if (after.some(doc => doc.contentHash === expectedContentHash)) throw Error('Database record removal was not visible after provider acknowledgement.');
    if (after.length) throw Error('A replacement database record appeared during removal; it was retained.');
    return true;
  }

  async acquireMigrationLock(runId, actorId) {
    const recordId = 'workspace-migration', revision = 'active-v1', payload = { format: 'rabbithole-migration-lock/v1', runId, ownerActorId: actorId };
    try { await this.append({ recordType: 'migration_lock', recordId, revision, parentRevision: null, actorId, payload }); }
    catch (error) {
      const current = await this.get('migration_lock', recordId, revision).catch(() => []);
      if (current.length === 1 && current[0].payload.runId === runId && current[0].payload.ownerActorId === actorId) return current[0];
      if (!current.length) throw error;
      throw Error('Another VS Code install owns the shared migration lock. Wait for it to finish, or confirm the previous migration is stopped before resuming. ' + String(error.message || error));
    }
    const current = await this.get('migration_lock', recordId, revision);
    if (current.length !== 1 || current[0].payload.runId !== runId || current[0].payload.ownerActorId !== actorId) throw Error('Shared migration lock could not be verified. No migration work was started.');
    return current[0];
  }

  async releaseMigrationLock(runId, actorId, { staleRecovery = false } = {}) {
    const docs = await this.get('migration_lock', 'workspace-migration', 'active-v1');
    if (!docs.length) return false;
    if (docs.length !== 1 || docs[0].payload.runId !== runId || docs[0].payload.ownerActorId !== actorId) throw Error('This install does not own the active migration lock; it was retained.');
    return this.remove('migration_lock', 'workspace-migration', 'active-v1', docs[0].contentHash);
  }

  async list(recordType, { pageSize = 500, recordId, maxRecords = 500000, maxBytes = Number.MAX_SAFE_INTEGER } = {}) {
    if (!RECORD_TYPES.has(recordType)) throw Error('Database record type is unsupported.');
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 500) throw Error('Database page size must be between 1 and 500.');
    if (recordId !== undefined && (typeof recordId !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(recordId))) throw Error('Database record ID is invalid.');
    if (!Number.isInteger(maxRecords) || maxRecords < 1 || maxRecords > 500000 || !Number.isSafeInteger(maxBytes) || maxBytes < 1) throw Error('Database listing bounds are invalid.');
    const c = this.config, where = { tenantId: c.tenantId, workspaceId: c.workspaceId, recordType, ...(recordId ? { recordId } : {}) };
    const output = []; let cursor = null, offset = 0, outputBytes = 0;
    for (let page = 0; page < 1000; page++) {
      let docs = [], next = null;
      if (c.provider === 'qdrant') {
        const body = { limit: pageSize, with_payload: true, with_vector: false, filter: { must: Object.entries(where).map(([key, value]) => ({ key, match: { value } })) }, ...(cursor !== null ? { offset: cursor } : {}) };
      const result = await this.request('/collections/' + encodeURIComponent(c.collection) + '/points/scroll?consistency=all', { method: 'POST', body, retryable: true });
        const points = result?.result?.points || []; docs = points.map(point => point.payload); next = result?.result?.next_page_offset ?? null;
      } else if (c.provider === 'opensearch' || c.provider === 'elasticsearch') {
        const body = { size: pageSize, sort: [{ recordId: 'asc' }, { revision: 'asc' }], query: { bool: { filter: Object.entries(where).map(([key, value]) => ({ term: { [key]: value } })) } }, ...(cursor ? { search_after: cursor } : {}) };
        const result = await this.request('/' + encodeURIComponent(c.collection) + '/_search', { method: 'POST', body, retryable: true });
        const hits = result?.hits?.hits || []; docs = hits.map(hit => hit._source); next = hits.length === pageSize ? hits[hits.length - 1].sort : null;
      } else if (c.provider === 'surrealdb') {
        const predicates = Object.entries(where).map(([key, value]) => key + ' = ' + JSON.stringify(value)).join(' AND ');
        const result = await this.surrealQuery('SELECT * FROM workspace_record WHERE ' + predicates
          + ' ORDER BY recordId ASC, revision ASC LIMIT ' + pageSize + ' START ' + offset + ';');
        const rows = Array.isArray(result?.[0]) ? result[0] : [];
        docs = rows.map(({ id: _id, ...doc }) => doc);
        offset += docs.length;
        next = docs.length === pageSize ? offset : null;
      } else {
        // The REST cursor is class-wide, so filter the returned page locally.
        // This keeps the adapter usable where GraphQL is disabled.
        const query = new URLSearchParams({ class: this.className, limit: String(pageSize), tenant: weaviateTenant(c), consistency_level: 'ALL' });
        if (cursor) query.set('after', cursor);
        const result = await this.request('/v1/objects?' + query.toString());
        const items = result?.objects || [];
        docs = items.map(item => {
          const properties = item.properties || {};
          let payload;
          try { payload = JSON.parse(properties.payloadJson || 'null'); } catch { throw Error('Weaviate record payload is invalid JSON.'); }
          return { ...properties, payload, _objectId: item.id };
        }).filter(doc => Object.entries(where).every(([key, value]) => doc[key] === value));
        cursor = items.length ? items[items.length - 1].id : null;
        next = items.length === pageSize ? cursor : null;
      }
      for (const doc of docs) {
        validateStored(doc, c, recordType);
        const docBytes = Buffer.byteLength(JSON.stringify(doc));
        if (docBytes > MAX_RECORD_BYTES + 4096) throw Error('Database record exceeds the configured record size bound.');
        if (output.length >= maxRecords || outputBytes + docBytes > maxBytes) throw Error('Database listing exceeded its configured record or byte bound.');
        output.push(doc);
        outputBytes += docBytes;
      }
      if (next === null || next === undefined || next === '') return output;
      if (c.provider !== 'weaviate') cursor = next;
    }
    throw Error('Database listing exceeded the 500000-record safety bound.');
  }
}

module.exports = { RemoteWorkspaceStore, normalizedConfig, SCHEMA_VERSION, SCHEMA_VERSION_V2, SCHEMA_VERSION_V3, MAX_RECORD_BYTES, RECORD_TYPES, SCHEMA_MANIFEST, validatePayload, validateStored };
