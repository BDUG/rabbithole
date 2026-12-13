'use strict';

const FORMAT = 'codingagentlib/dbos-session-store-v1';
const MAX_SNAPSHOT_BYTES = 1024 * 1024;

function cloneSnapshot(value, maxBytes) {
  let encoded;
  try { encoded = JSON.stringify(value); } catch { throw Error('DBOS session snapshot must be JSON serializable.'); }
  if (typeof encoded !== 'string') throw Error('DBOS session snapshot must be JSON serializable.');
  if (Buffer.byteLength(encoded, 'utf8') > maxBytes) throw Error('DBOS session snapshot exceeds the configured size limit.');
  return JSON.parse(encoded);
}

function createDBOSSessionStore(dbos, {maxSnapshotBytes=MAX_SNAPSHOT_BYTES, stepPrefix='codingagent.session-store'}={}) {
  if (!dbos || typeof dbos !== 'object' || typeof dbos.runStep !== 'function') throw Error('DBOS session store requires DBOS.runStep.');
  if (!Number.isSafeInteger(maxSnapshotBytes) || maxSnapshotBytes < 1024 || maxSnapshotBytes > MAX_SNAPSHOT_BYTES) throw Error('DBOS maxSnapshotBytes must be an integer from 1024 through 1048576.');
  if (typeof stepPrefix !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(stepPrefix)) throw Error('DBOS stepPrefix must be 1..80 safe ASCII characters.');
  let sequence = 0;
  const step = (kind, action) => {
    const name = `${stepPrefix}.${String(sequence++).padStart(8, '0')}.${kind}`;
    return dbos.runStep(action, {name});
  };
  return Object.freeze({
    format: FORMAT,
    async acquire(tenant, sessionId, owner) {
      return step('acquire', async () => {
        const acquired = await dbos.acquire(tenant, sessionId, owner);
        if (typeof acquired !== 'boolean') throw Error('DBOS acquire callback must return a boolean.');
        return acquired;
      });
    },
    async release(tenant, sessionId, owner) {
      return step('release', async () => { await dbos.release(tenant, sessionId, owner); return null; });
    },
    async load(tenant, sessionId) {
      return step('load', async () => {
        const snapshot = await dbos.load(tenant, sessionId);
        return snapshot == null ? null : cloneSnapshot(snapshot, maxSnapshotBytes);
      });
    },
    async save(tenant, sessionId, snapshot, expectedRevision) {
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER) throw Error('DBOS expectedRevision must be a nonnegative safe integer.');
      const stableSnapshot = cloneSnapshot(snapshot, maxSnapshotBytes);
      return step('save', async () => {
        const revision = await dbos.save(tenant, sessionId, stableSnapshot, expectedRevision);
        if (!Number.isSafeInteger(revision) || revision !== expectedRevision + 1) throw Error('DBOS save callback must return the next session revision.');
        return revision;
      });
    }
  });
}

module.exports = {FORMAT, MAX_SNAPSHOT_BYTES, createDBOSSessionStore};
