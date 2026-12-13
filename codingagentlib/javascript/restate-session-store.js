'use strict';

const FORMAT = 'codingagentlib/restate-session-store-v1';
const MAX_SNAPSHOT_BYTES = 1024 * 1024;

function identity(values) {
  if (!values.every(value => typeof value === 'string' && value.length > 0)) throw Error('Restate session and lease identities must be nonempty strings.');
}

function operationId(kind, tenant, sessionId, discriminator='') {
  const json = JSON.stringify([FORMAT, kind, tenant, sessionId, discriminator]);
  const value = json.replace(/[\u0080-\uffff]/g, character => '\\u' + character.charCodeAt(0).toString(16).padStart(4, '0'));
  if (Buffer.byteLength(value, 'utf8') > 2048) throw Error('Restate session operation identity exceeds 2 KiB.');
  return value;
}

function assertJson(value, seen=new WeakSet(), depth=0) {
  if (depth > 100) throw Error('Restate session snapshot exceeds the supported nesting depth.');
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return;
  if (typeof value === 'number' && Number.isFinite(value)) return;
  if (!value || typeof value !== 'object' || seen.has(value)) throw Error('Restate session snapshot must be finite JSON data.');
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) assertJson(item, seen, depth + 1);
  } else {
    const prototype = Object.getPrototypeOf(value);
    if ((prototype !== Object.prototype && prototype !== null) || Object.getOwnPropertySymbols(value).length) throw Error('Restate session snapshot must contain plain JSON objects.');
    for (const key of Object.keys(value)) {
      const descriptor = Object.getOwnPropertyDescriptor(value, key);
      if (!descriptor || !Object.hasOwn(descriptor, 'value')) throw Error('Restate session snapshot cannot contain accessors.');
      assertJson(descriptor.value, seen, depth + 1);
    }
  }
  seen.delete(value);
}

function cloneSnapshot(value, maxBytes) {
  let encoded;
  try {
    assertJson(value);
    encoded = JSON.stringify(value, (_key, item) => {
      if (typeof item === 'number' && !Number.isFinite(item)) throw Error('non-finite number');
      return item;
    });
  } catch { throw Error('Restate session snapshot must be finite JSON data.'); }
  if (typeof encoded !== 'string') throw Error('Restate session snapshot must be finite JSON data.');
  if (Buffer.byteLength(encoded, 'utf8') > maxBytes) throw Error('Restate session snapshot exceeds the configured size limit.');
  const copied = JSON.parse(encoded);
  if (!copied || typeof copied !== 'object' || Array.isArray(copied)) throw Error('Restate session snapshot must be an object.');
  return copied;
}

/** Adapt Restate Context/ObjectContext named run steps to the async SessionStore contract. */
function createRestateSessionStore(context, callbacks, {maxSnapshotBytes=MAX_SNAPSHOT_BYTES, stepPrefix='codingagent.session-store'}={}) {
  if (!context || typeof context !== 'object' || typeof context.run !== 'function') throw Error('Restate session store requires a Context with run.');
  const names = ['acquire', 'release', 'load', 'save'];
  if (!callbacks || typeof callbacks !== 'object' || Array.isArray(callbacks) || names.some(name => typeof callbacks[name] !== 'function')) {
    throw Error('Restate session store requires host callbacks for acquire, release, load and save.');
  }
  if (!Number.isSafeInteger(maxSnapshotBytes) || maxSnapshotBytes < 1024 || maxSnapshotBytes > MAX_SNAPSHOT_BYTES) throw Error('Restate maxSnapshotBytes must be an integer from 1024 through 1048576.');
  if (typeof stepPrefix !== 'string' || !/^[A-Za-z0-9._-]{1,80}$/.test(stepPrefix)) throw Error('Restate stepPrefix must be 1..80 safe ASCII characters.');

  let sequence = 0;
  const invoke = (kind, request) => {
    const name = `${stepPrefix}.${String(sequence++).padStart(8, '0')}.${kind}`;
    return context.run(name, () => callbacks[kind](request));
  };

  return Object.freeze({
    format: FORMAT,
    async acquire(tenant, sessionId, owner) {
      identity([tenant, sessionId, owner]);
      const result = await invoke('acquire', {tenant, sessionId, owner, operationId:operationId('acquire', tenant, sessionId, owner)});
      if (typeof result !== 'boolean') throw Error('Restate acquire step must return a boolean.');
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
      if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0 || expectedRevision >= Number.MAX_SAFE_INTEGER) throw Error('Restate expected revision is invalid.');
      const copied = cloneSnapshot(snapshot, maxSnapshotBytes);
      const operation = operationId('save', tenant, sessionId, String(expectedRevision));
      const revision = await invoke('save', {tenant, sessionId, snapshot:copied, expectedRevision, operationId:operation});
      if (!Number.isSafeInteger(revision) || revision !== expectedRevision + 1) throw Error('Restate save step must return the next session revision.');
      return revision;
    },
  });
}

module.exports = {FORMAT, MAX_SNAPSHOT_BYTES, createRestateSessionStore};
