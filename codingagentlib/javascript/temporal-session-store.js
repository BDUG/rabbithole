'use strict';

const FORMAT = 'codingagentlib/temporal-session-store-v1';
const MAX_SNAPSHOT_BYTES = 1024 * 1024;

function jsonClone(value, label, maxBytes) {
  let encoded;
  try { encoded = JSON.stringify(value); } catch { throw Error(`${label} must be JSON serializable.`); }
  if (typeof encoded !== 'string') throw Error(`${label} must be JSON serializable.`);
  let byteLength = 0;
  for (const char of encoded) {
    const code = char.codePointAt(0);
    byteLength += code <= 0x7f ? 1 : code <= 0x7ff ? 2 : code <= 0xffff ? 3 : 4;
    if (byteLength > maxBytes) throw Error(`${label} exceeds the Temporal store's configured size limit.`);
  }
  return JSON.parse(encoded);
}

function operationId(kind, tenant, sessionId, discriminator='') {
  const value = JSON.stringify([FORMAT, kind, tenant, sessionId, discriminator]);
  if (value.length > 2048) throw Error('Temporal session operation identity exceeds 2 KiB.');
  return value;
}

function snapshotClone(value, maxBytes) {
  const snapshot = jsonClone(value, 'Temporal session snapshot', maxBytes);
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) throw Error('Temporal session snapshot must be an object.');
  return snapshot;
}

/**
 * Adapt host-proxied Temporal Activities to the portable SessionStore contract.
 * The SDK imports no Temporal package; call this in workflow code with activity
 * proxies made by `proxyActivities`.
 */
function createTemporalSessionStore(activities, {maxSnapshotBytes=MAX_SNAPSHOT_BYTES}={}) {
  if (!activities || typeof activities !== 'object' || Array.isArray(activities)
      || ['acquire','release','load','save'].some(name => typeof activities[name] !== 'function')) {
    throw Error('Temporal session store requires proxied acquire, release, load and save Activities.');
  }
  if (!Number.isSafeInteger(maxSnapshotBytes) || maxSnapshotBytes < 1024 || maxSnapshotBytes > MAX_SNAPSHOT_BYTES) throw Error('Temporal maxSnapshotBytes must be an integer from 1024 through 1048576.');
  return Object.freeze({
    format: FORMAT,
    async acquire(tenant, sessionId, owner) {
      if (![tenant, sessionId, owner].every(value => typeof value === 'string' && value.length > 0)) throw Error('Temporal lease identity must be nonempty strings.');
      const result = await activities.acquire({tenant, sessionId, owner, operationId:operationId('acquire', tenant, sessionId, owner)});
      if (typeof result !== 'boolean') throw Error('Temporal acquire Activity must return a boolean.');
      return result;
    },
    async release(tenant, sessionId, owner) {
      if (![tenant, sessionId, owner].every(value => typeof value === 'string' && value.length > 0)) throw Error('Temporal lease identity must be nonempty strings.');
      await activities.release({tenant, sessionId, owner, operationId:operationId('release', tenant, sessionId, owner)});
    },
    async load(tenant, sessionId) {
      if (typeof tenant !== 'string' || !tenant || typeof sessionId !== 'string' || !sessionId) throw Error('Temporal session identity must be nonempty strings.');
      const result = await activities.load({tenant, sessionId});
      return result == null ? null : snapshotClone(result, maxSnapshotBytes);
    },
    async save(tenant, sessionId, snapshot, expectedRevision) {
      if (typeof tenant !== 'string' || !tenant || typeof sessionId !== 'string' || !sessionId
          || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER) throw Error('Temporal save identity or expected revision is invalid.');
      const operation = operationId('save', tenant, sessionId, String(expectedRevision));
      const revision = await activities.save({tenant, sessionId, snapshot:snapshotClone(snapshot, maxSnapshotBytes), expectedRevision, operationId:operation});
      if (!Number.isSafeInteger(revision) || revision !== expectedRevision + 1) throw Error('Temporal save Activity must return the next session revision.');
      return revision;
    }
  });
}

module.exports = {FORMAT, MAX_SNAPSHOT_BYTES, createTemporalSessionStore};
