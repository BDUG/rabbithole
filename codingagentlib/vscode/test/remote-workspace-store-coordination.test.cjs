'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { test } = require('node:test');
const RemoteStore = require('../src/remote-workspace-store.cjs');

const config = {
  provider: 'qdrant', endpoint: 'https://db.example.invalid', collection: 'rabbithole_workspace',
  tenantId: 'tenant-test', workspaceId: 'workspace-test',
};
const hash = value => crypto.createHash('sha256').update(value).digest('hex');
const identity = ['workspace-coordination-head', config.tenantId, config.workspaceId, config.collection].join('\0');

function storedHead(payload, { parentRevision = null, actorId = 'actor-a' } = {}) {
  const timestamp = new Date().toISOString();
  return {
    schemaVersion: 2, tenantId: config.tenantId, workspaceId: config.workspaceId,
    recordType: 'workspace_coordination_head', recordId: 'coordination-head', revision: 'head-v1',
    parentRevision, createdAt: timestamp, updatedAt: timestamp, actorId,
    contentHash: hash(JSON.stringify(payload)), payload,
  };
}

function storedBoard(tasks, revision) {
  const timestamp = new Date().toISOString(), payload = { tasks };
  return {
    schemaVersion: 1, tenantId: config.tenantId, workspaceId: config.workspaceId,
    recordType: 'multiplexer_board', recordId: 'board', revision,
    parentRevision: null, createdAt: timestamp, updatedAt: timestamp, actorId: 'actor-a',
    contentHash: hash(JSON.stringify(payload)), payload,
  };
}

function idleHead(overrides = {}) {
  return {
    format: 'rabbithole/workspace-coordination-head/v1', boardRevisionHash: null,
    completedRunsRootHash: null, fencingNumber: 0, activeRun: null, ...overrides,
  };
}

function snapshot(head, provider = 'qdrant', seqNo = 5, primaryTerm = 1) {
  return {
    head,
    providerRevision: { contentHash: head.contentHash, ...(provider === 'qdrant' ? {} : { seqNo, primaryTerm }) },
    identity,
  };
}

function nextIdleRaw(current, changes = {}) {
  const payload = { ...current.head.payload, ...changes };
  return {
    recordType: 'workspace_coordination_head', recordId: 'coordination-head', revision: 'head-v1',
    parentRevision: current.head.contentHash, actorId: 'actor-a', payload,
  };
}

test('workspace record schema remains additive across v1, v2 and v3 manifests', () => {
  const legacyTypes = RemoteStore.SCHEMA_MANIFEST.recordTypes.filter(type => !type.startsWith('factory_run_') && type !== 'workspace_coordination_head' && type !== 'multiplexer_evaluations');
  const v1 = { format: 'rabbithole-workspace/v1', tenantId: config.tenantId, workspaceId: config.workspaceId, provider: 'qdrant', collection: config.collection, schemaVersion: 1, recordTypes: [...legacyTypes].sort() };
  const v2Types = RemoteStore.SCHEMA_MANIFEST.recordTypes.filter(type => type !== 'multiplexer_evaluations');
  const v2 = { format: 'rabbithole-workspace/v2', tenantId: config.tenantId, workspaceId: config.workspaceId, provider: 'qdrant', collection: config.collection, schemaVersion: 2, recordTypes: [...v2Types].sort() };
  const v3 = { format: 'rabbithole-workspace/v3', tenantId: config.tenantId, workspaceId: config.workspaceId, provider: 'qdrant', collection: config.collection, schemaVersion: 3, recordTypes: [...RemoteStore.SCHEMA_MANIFEST.recordTypes].sort() };
  assert.doesNotThrow(() => RemoteStore.validatePayload('workspace_manifest', v1));
  assert.doesNotThrow(() => RemoteStore.validatePayload('workspace_manifest', v2));
  assert.doesNotThrow(() => RemoteStore.validatePayload('workspace_manifest', v3));
  assert.equal(RemoteStore.SCHEMA_MANIFEST.version, 3);
  assert.ok(RemoteStore.SCHEMA_MANIFEST.supportedVersions.includes(1));
  assert.ok(RemoteStore.SCHEMA_MANIFEST.supportedVersions.includes(2));
});

test('coordination CAS advances the workspace fence and sends Qdrant conditional update fields', async () => {
  const store = new RemoteStore.RemoteWorkspaceStore(config);
  const board = storedBoard([{ id: 'task-1', title: 'Reserved task' }], 'board-1');
  let head = storedHead(idleHead({ boardRevisionHash: board.contentHash }));
  store.list = async type => type === 'multiplexer_board' ? [board] : [];
  let request;
  store.readCoordinationHead = async () => snapshot(head);
  store.request = async (path, options) => {
    request = { path, options };
    head = options.body.points[0].payload;
    return { result: { status: 'completed' } };
  };
  const current = snapshot(head);
  const manifestBytes = Buffer.from('initial factory manifest');
  const manifestHash = hash(manifestBytes), transitionPayload = {
    format: 'rabbithole/factory-run-transition/v1', runId: 'run-1', sequence: 1,
    fencingNumber: 1, transitionType: 'run_authorized', manifestHash,
    artifactHashes: [manifestHash], artifactDescriptors: [{artifactHash: manifestHash, artifactKind: 'manifest', taskId: null, byteLength: manifestBytes.length, bundleDescriptor: null}],
    artifactBytes: manifestBytes.length, bundleUncompressedBytes: 0, bundleObjectCount: 0,
    status: 'authorized', publicationPhase: 'none', publicationAttemptId: null, createdAt: Date.now(),
  };
  const transitionHash = hash(JSON.stringify(transitionPayload));
  const timestamp = new Date().toISOString();
  const transition = {
    schemaVersion: 2, tenantId: config.tenantId, workspaceId: config.workspaceId,
    recordType: 'factory_run_transition', recordId: 'run-1', revision: transitionHash,
    parentRevision: null, createdAt: timestamp, updatedAt: timestamp, actorId: 'actor-a',
    contentHash: transitionHash, payload: transitionPayload,
  };
  RemoteStore.validateStored(transition, store.config, 'factory_run_transition');
  store.get = async (type, recordId, revision) => type === 'factory_run_transition' && recordId === 'run-1' && revision === transitionHash ? [transition] : [];
  store.readFactoryArtifact = async ({runId, artifactHash}) => ({
    descriptor: {runId, artifactKind: 'manifest', artifactHash, taskId: null, totalByteLength: manifestBytes.length}, bytes: manifestBytes,
  });
  const payload = idleHead({
    boardRevisionHash: board.contentHash,
    fencingNumber: 1,
    activeRun: {
      runId: 'run-1', ownerActorId: 'actor-a', leaseExpiresAt: Date.now() + 60_000,
      fencingNumber: 1, taskIds: ['task-1'], manifestHash,
      transitionHash, status: 'authorized', publicationPhase: 'none', publicationAttemptId: null,
      artifactBytes: manifestBytes.length, bundleUncompressedBytes: 0, bundleObjectCount: 0,
    },
  });
  const result = await store.compareAndSwapCoordinationHead(current, {
    recordType: 'workspace_coordination_head', recordId: 'coordination-head', revision: 'head-v1',
    parentRevision: head.contentHash, actorId: 'actor-a', payload,
  });
  assert.equal(result.status, 'committed');
  assert.match(request.path, /update_mode=update_only/);
  assert.match(request.path, /ordering=strong/);
  assert.equal(request.options.retryable, false);
  const conditions = request.options.body.update_filter.must;
  assert.deepEqual(Object.fromEntries(conditions.map(item => [item.key, item.match.value])), {
    tenantId: config.tenantId, workspaceId: config.workspaceId,
    recordType: 'workspace_coordination_head', recordId: 'coordination-head', revision: 'head-v1',
    contentHash: current.head.contentHash,
  });
});

test('coordination CAS uses OpenSearch and Elasticsearch sequence-number preconditions', async t => {
  for (const provider of ['opensearch', 'elasticsearch']) await t.test(provider, async () => {
    const store = new RemoteStore.RemoteWorkspaceStore({ ...config, provider });
    const boardA = storedBoard([{ id: 'task-a', title: 'A' }], 'board-a');
    const boardB = storedBoard([{ id: 'task-b', title: 'B' }], 'board-b');
    let head = storedHead(idleHead({ boardRevisionHash: boardA.contentHash }));
    store.list = async type => type === 'multiplexer_board' ? [boardA, boardB] : [];
    let seqNo = 5, request;
    store.readCoordinationHead = async () => snapshot(head, provider, seqNo, 2);
    store.request = async (path, options) => {
      request = { path, options };
      head = options.body;
      seqNo++;
      return { result: 'updated' };
    };
    const current = snapshot(head, provider, seqNo, 2);
    const result = await store.compareAndSwapCoordinationHead(current, nextIdleRaw(current, { boardRevisionHash: boardB.contentHash }));
    assert.equal(result.status, 'committed');
    assert.match(request.path, /if_seq_no=5/);
    assert.match(request.path, /if_primary_term=2/);
    assert.match(request.path, /refresh=wait_for/);
    assert.equal(request.options.retryable, false);
  });
});

test('a provider precondition conflict is distinct from an ambiguous advanced head', async t => {
  await t.test('definitive conflict', async () => {
    const store = new RemoteStore.RemoteWorkspaceStore(config);
    const head = storedHead(idleHead());
    const board = storedBoard([{ id: 'task-1' }], 'board-next');
    store.list = async type => type === 'multiplexer_board' ? [board] : [];
    store.readCoordinationHead = async () => snapshot(head);
    let attempts = 0;
    store.request = async () => { attempts++; const error = Error('version conflict'); error.status = 409; throw error; };
    const result = await store.compareAndSwapCoordinationHead(snapshot(head), nextIdleRaw(snapshot(head), { boardRevisionHash: board.contentHash }));
    assert.equal(result.status, 'conflict');
    assert.equal(attempts, 1);
  });

  await t.test('head advanced before read-back', async () => {
    const store = new RemoteStore.RemoteWorkspaceStore(config);
    const original = storedHead(idleHead());
    const board = storedBoard([{ id: 'task-a' }], 'board-advanced');
    const proposedBoard = storedBoard([{ id: 'task-b' }], 'board-proposed');
    store.list = async type => type === 'multiplexer_board' ? [board, proposedBoard] : [];
    let latest = original, attempts = 0;
    store.readCoordinationHead = async () => snapshot(latest);
    store.request = async () => {
      attempts++;
      latest = storedHead(idleHead({ boardRevisionHash: board.contentHash }), { parentRevision: original.contentHash });
      throw new TypeError('connection reset after server write');
    };
    const result = await store.compareAndSwapCoordinationHead(snapshot(original), nextIdleRaw(snapshot(original), { boardRevisionHash: proposedBoard.contentHash }));
    assert.equal(result.status, 'uncertain');
    assert.equal(attempts, 1);
  });
});

test('coordination CAS rejects a skipped fence and a stale or misidentified snapshot before writing', async () => {
  const store = new RemoteStore.RemoteWorkspaceStore(config);
  const head = storedHead(idleHead());
  let writes = 0;
  store.request = async () => { writes++; return {}; };
  store.readCoordinationHead = async () => snapshot(head);
  const current = snapshot(head);
  const skippedFence = idleHead({ fencingNumber: 2 });
  await assert.rejects(store.compareAndSwapCoordinationHead(current, {
    recordType: 'workspace_coordination_head', recordId: 'coordination-head', revision: 'head-v1',
    parentRevision: head.contentHash, actorId: 'actor-a', payload: skippedFence,
  }), /fencing number/i);
  await assert.rejects(store.compareAndSwapCoordinationHead({ ...current, identity: 'other-workspace' }, nextIdleRaw(current, { boardRevisionHash: '1'.repeat(64) })), /snapshot is invalid/i);
  assert.equal(writes, 0);
});

for (const field of ['bundleUncompressedBytes', 'bundleObjectCount']) {
  test(`coordination CAS requires a new receipt when ${field} changes`, async () => {
    const store = new RemoteStore.RemoteWorkspaceStore(config);
    const head = storedHead(idleHead({
      fencingNumber: 1,
      activeRun: {
        runId: 'run-accounting', ownerActorId: 'actor-a', leaseExpiresAt: Date.now() + 60_000,
        fencingNumber: 1, taskIds: ['task-1'], manifestHash: 'a'.repeat(64),
        transitionHash: 'b'.repeat(64), status: 'integrating', publicationPhase: 'none',
        publicationAttemptId: null, artifactBytes: 0, bundleUncompressedBytes: 0, bundleObjectCount: 0,
      },
    }));
    let writes = 0;
    store.list = async () => [];
    store.request = async () => { writes++; return {}; };
    store.readCoordinationHead = async () => snapshot(head);
    const current = snapshot(head);
    const activeRun = { ...head.payload.activeRun, [field]: 1 };
    await assert.rejects(store.compareAndSwapCoordinationHead(current, {
      recordType: 'workspace_coordination_head', recordId: 'coordination-head', revision: 'head-v1',
      parentRevision: head.contentHash, actorId: 'actor-a',
      payload: { ...head.payload, activeRun },
    }), /new immutable transition receipt/i);
    assert.equal(writes, 0);
  });
}

test('coordination CAS blocks edits to reserved tasks without a current run transition', async () => {
  const store = new RemoteStore.RemoteWorkspaceStore(config);
  const boardA = storedBoard([{ id: 'task-1', title: 'Pinned goal' }], 'board-a');
  const boardB = storedBoard([{ id: 'task-1', title: 'Changed goal' }], 'board-b');
  const transitionPayload = {
    format: 'rabbithole/factory-run-transition/v1', runId: 'run-1', sequence: 1,
    fencingNumber: 1, transitionType: 'run_authorized', manifestHash: 'a'.repeat(64), artifactHashes: [], artifactDescriptors: [],
    artifactBytes: 0, bundleUncompressedBytes: 0, bundleObjectCount: 0,
    status: 'integrating', publicationPhase: 'none', publicationAttemptId: null, createdAt: Date.now(),
  };
  const transitionHash = hash(JSON.stringify(transitionPayload)), timestamp = new Date().toISOString();
  const transition = {
    schemaVersion: 2, tenantId: config.tenantId, workspaceId: config.workspaceId,
    recordType: 'factory_run_transition', recordId: 'run-1', revision: transitionHash,
    parentRevision: null, createdAt: timestamp, updatedAt: timestamp, actorId: 'actor-a',
    contentHash: transitionHash, payload: transitionPayload,
  };
  let writes = 0;
  store.list = async type => type === 'multiplexer_board' ? [boardA, boardB] : [];
  store.get = async type => type === 'factory_run_transition' ? [transition] : [];
  store.request = async () => { writes++; return {}; };
  const currentHead = storedHead(idleHead({
    boardRevisionHash: boardA.contentHash,
    fencingNumber: 1,
    activeRun: {
      runId: 'run-1', ownerActorId: 'actor-a', leaseExpiresAt: Date.now() + 60_000,
      fencingNumber: 1, taskIds: ['task-1'], manifestHash: transitionPayload.manifestHash,
      transitionHash, status: 'integrating', publicationPhase: 'none', publicationAttemptId: null,
      artifactBytes: 0, bundleUncompressedBytes: 0, bundleObjectCount: 0,
    },
  }));
  const current = snapshot(currentHead);
  const nextPayload = { ...currentHead.payload, boardRevisionHash: boardB.contentHash };
  await assert.rejects(store.compareAndSwapCoordinationHead(current, {
    recordType: 'workspace_coordination_head', recordId: 'coordination-head', revision: 'head-v1',
    parentRevision: currentHead.contentHash, actorId: 'actor-a', payload: nextPayload,
  }), /reserved task.*new transition/i);
  assert.equal(writes, 0);
});

test('coordination CAS rejects run-owner takeover while the active lease is live', async () => {
  const store = new RemoteStore.RemoteWorkspaceStore(config);
  const manifestHash = 'f'.repeat(64), transitionHash = 'a'.repeat(64);
  const head = storedHead(idleHead({
    fencingNumber: 1,
    activeRun: {
      runId: 'run-live', ownerActorId: 'owner-a', leaseExpiresAt: Date.now() + 60_000,
      fencingNumber: 1, taskIds: ['task-1'], manifestHash, transitionHash,
      status: 'authorized', publicationPhase: 'none', publicationAttemptId: null,
      artifactBytes: 0, bundleUncompressedBytes: 0, bundleObjectCount: 0,
    },
  }));
  let writes = 0;
  store.list = async () => [];
  store.request = async () => { writes++; return {}; };
  store.readCoordinationHead = async () => snapshot(head);
  const current = snapshot(head);
  await assert.rejects(store.compareAndSwapCoordinationHead(current, {
    recordType: 'workspace_coordination_head', recordId: 'coordination-head', revision: 'head-v1',
    parentRevision: head.contentHash, actorId: 'owner-b',
    payload: idleHead({
      fencingNumber: 2,
      activeRun: {
        runId: 'run-live', ownerActorId: 'owner-b', leaseExpiresAt: Date.now() + 60_000,
        fencingNumber: 2, taskIds: ['task-1'], manifestHash, transitionHash: 'b'.repeat(64),
        status: 'authorized', publicationPhase: 'none', publicationAttemptId: null,
        artifactBytes: 0, bundleUncompressedBytes: 0, bundleObjectCount: 0,
      },
    }),
  }), /before its current lease expires/i);
  assert.equal(writes, 0);
});

test('coordinated board commits append immutable data before advancing the shared pointer', async () => {
  const store = new RemoteStore.RemoteWorkspaceStore(config);
  let head = storedHead(idleHead());
  const initialHeadHash = head.contentHash;
  const boards = [];
  store.readCoordinationHead = async () => snapshot(head);
  store.list = async type => type === 'multiplexer_board' ? boards : [];
  store.append = async raw => {
    boards.push(storedBoard(raw.payload.tasks, raw.revision));
    return { revision: raw.revision };
  };
  store.get = async (type, recordId, revision) => type === 'multiplexer_board' ? boards.filter(board => board.recordId === recordId && board.revision === revision) : [];
  store.compareAndSwapCoordinationHead = async (expected, raw) => {
    assert.equal(expected.head.contentHash, head.contentHash);
    head = storedHead(raw.payload, { parentRevision: raw.parentRevision, actorId: raw.actorId });
    return { status: 'committed', ...snapshot(head) };
  };
  const saved = await store.commitBoardRevision({ expectedRevision: null, revision: 'board-1', actorId: 'actor-a', tasks: [{ id: 'task-1', title: 'First task' }] });
  assert.equal(saved.revision, 'board-1');
  assert.equal(saved.parentRevision, null);
  assert.equal(boards.length, 1, 'the immutable board revision is written first');
  assert.equal(head.parentRevision, initialHeadHash);
  assert.equal(head.payload.boardRevisionHash, boards[0].contentHash);
});

test('an uncertain coordinated board commit retains its orphan revision and never retries the head write', async () => {
  const store = new RemoteStore.RemoteWorkspaceStore(config);
  let head = storedHead(idleHead()), attempts = 0;
  const boards = [];
  store.readCoordinationHead = async () => snapshot(head);
  store.list = async type => type === 'multiplexer_board' ? boards : [];
  store.append = async raw => { boards.push(storedBoard(raw.payload.tasks, raw.revision)); return {}; };
  store.get = async (type, recordId, revision) => type === 'multiplexer_board' ? boards.filter(board => board.recordId === recordId && board.revision === revision) : [];
  store.compareAndSwapCoordinationHead = async () => { attempts++; return { status: 'uncertain', error: 'lost response' }; };
  await assert.rejects(store.commitBoardRevision({ expectedRevision: null, revision: 'board-uncertain', actorId: 'actor-a', tasks: [{ id: 'task-1' }] }), /uncertain.*Do not retry/i);
  assert.equal(boards.length, 1);
  assert.equal(attempts, 1);
  assert.equal(head.payload.boardRevisionHash, null);
});
