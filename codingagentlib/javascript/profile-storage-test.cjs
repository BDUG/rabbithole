'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const { createAgent, MemorySessionStore } = require('./core.js');
const { FORMAT, profileWorktreeBackend, selectProfileSessionStore } = require('./profile-storage.js');
const cases = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../fixtures/profile-storage-cases.json'), 'utf8'));

function recordingStore() {
  const sessions = new Map();
  return {
    saves: 0,
    async acquire() { return true; },
    async release() {},
    async load(tenant, id) { return sessions.get(`${tenant}:${id}`) ?? null; },
    async save(tenant, id, state, revision) {
      this.saves += 1;
      sessions.set(`${tenant}:${id}`, { ...state, revision: revision + 1 });
      return revision + 1;
    },
  };
}

test('JavaScript profile backend parsing matches the shared contract fixture', () => {
  assert.equal(FORMAT, cases.format);
  for (const item of cases.validCases) {
    const profile = item.profilePresent ? item.profile : undefined;
    assert.equal(profileWorktreeBackend(profile), item.backend, item.name);
  }
  for (const item of cases.invalidCases) {
    assert.throws(() => profileWorktreeBackend(item.profile), undefined, item.name);
  }
  assert.equal(profileWorktreeBackend(null), 'inherit');
});

test('profile store selection preserves inheritance and validates host adapters', () => {
  const inheritedStore = recordingStore();
  const localStore = recordingStore();
  assert.deepEqual(selectProfileSessionStore(undefined, { inheritedStore }), { backend: 'inherit', store: inheritedStore });
  const selected = selectProfileSessionStore(cases.validCases[4].profile, { stores: { local: localStore }, inheritedStore });
  assert.equal(selected.backend, 'local');
  assert.equal(selected.store, localStore);
  assert.throws(() => selectProfileSessionStore(cases.validCases[5].profile));
  assert.throws(() => selectProfileSessionStore(cases.validCases[4].profile, { stores: { local: { acquire() {}, release() {}, load() {} } } }));
});

test('generic JavaScript core writes new sessions through the profile-selected store', async () => {
  const inheritedStore = recordingStore();
  const localStore = recordingStore();
  const profile = cases.validCases.find(item => item.backend === 'local').profile;
  const agent = createAgent({
    model: request => ({ sessionId: request.sessionId, step: request.step, status: 'done', plan: 'Finish', action: null, summary: 'Stored' }),
    sessionStore: inheritedStore,
    sessionStores: { local: localStore },
    profile,
  });

  assert.equal((await agent.run('Use the selected session store')).status, 'complete');
  assert.ok(localStore.saves > 0);
  assert.equal(inheritedStore.saves, 0);
});

test('the public JavaScript API exports selection helpers without a mutable backend allowlist', () => {
  const api = require('./index.js');
  assert.equal(api.profileWorktreeBackend, profileWorktreeBackend);
  assert.equal(typeof api.selectProfileSessionStore, 'function');
  assert.equal(Object.hasOwn(api, 'BACKENDS'), false);
  assert.equal(typeof MemorySessionStore, 'function');
});
