'use strict';

const FORMAT = 'codingagentlib/prefect-session-store-v1';
const MAX_SNAPSHOT_BYTES = 1024 * 1024;

function identity(values) {
  if (!values.every(value => typeof value === 'string' && value.length > 0)) throw Error('Prefect session and lease identities must be nonempty strings.');
}

function operationId(kind, tenant, sessionId, discriminator='') {
  const value = JSON.stringify([FORMAT, kind, tenant, sessionId, discriminator]);
  if (Buffer.byteLength(value, 'utf8') > 2048) throw Error('Prefect session operation identity exceeds 2 KiB.');
  return value;
}

function cloneSnapshot(value, maxBytes) {
  let encoded;
  try {
    encoded = JSON.stringify(value, (_key, item) => {
      if (typeof item === 'number' && !Number.isFinite(item)) throw Error('non-finite number');
      return item;
    });
  } catch { throw Error('Prefect session snapshot must be finite JSON data.'); }
  if (typeof encoded !== 'string' || Buffer.byteLength(encoded, 'utf8') > maxBytes) throw Error('Prefect session snapshot exceeds the configured size limit or is not JSON data.');
  const snapshot = JSON.parse(encoded);
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw Error('Prefect session snapshot must be an object.');
  return snapshot;
}

/** Adapt host-owned Prefect task callables to the async SessionStore contract. */
function createPrefectSessionStore(tasks, {maxSnapshotBytes=MAX_SNAPSHOT_BYTES}={}) {
  if (!tasks || typeof tasks !== 'object' || Array.isArray(tasks) || ['acquire','release','load','save'].some(name => typeof tasks[name] !== 'function')) {
    throw Error('Prefect session store requires host task callables for acquire, release, load and save.');
  }
  if (!Number.isSafeInteger(maxSnapshotBytes) || maxSnapshotBytes < 1024 || maxSnapshotBytes > MAX_SNAPSHOT_BYTES) throw Error('Prefect maxSnapshotBytes must be an integer from 1024 through 1048576.');
  const invoke = async (name, request) => await tasks[name](request);
  return Object.freeze({
    format: FORMAT,
    async acquire(tenant, sessionId, owner) {
      identity([tenant, sessionId, owner]);
      const result = await invoke('acquire', {tenant, sessionId, owner, operationId:operationId('acquire', tenant, sessionId, owner)});
      if (typeof result !== 'boolean') throw Error('Prefect acquire task must return a boolean.');
      return result;
    },
    async release(tenant, sessionId, owner) {
      identity([tenant, sessionId, owner]);
      await invoke('release', {tenant, sessionId, owner, operationId:operationId('release', tenant, sessionId, owner)});
    },
    async load(tenant, sessionId) {
      identity([tenant, sessionId]);
      const result = await invoke('load', {tenant, sessionId});
      return result == null ? null : cloneSnapshot(result, maxSnapshotBytes);
    },
    async save(tenant, sessionId, snapshot, expectedRevision) {
      identity([tenant, sessionId]);
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER) throw Error('Prefect expected revision is invalid.');
      const copied = cloneSnapshot(snapshot, maxSnapshotBytes);
      const operation = operationId('save', tenant, sessionId, String(expectedRevision));
      const revision = await invoke('save', {tenant, sessionId, snapshot:copied, expectedRevision, operationId:operation});
      if (!Number.isSafeInteger(revision) || revision !== expectedRevision + 1) throw Error('Prefect save task must return the next session revision.');
      return revision;
    },
  });
}

module.exports = {FORMAT, MAX_SNAPSHOT_BYTES, createPrefectSessionStore};
