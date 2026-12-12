'use strict';

const FORMAT = 'rabbithole-agent-profile/v1';
const BACKENDS = new Set(['inherit', 'local', 'database']);

function profileWorktreeBackend(profile) {
  if (profile === undefined || profile === null) return 'inherit';
  if (!profile || typeof profile !== 'object' || Array.isArray(profile) || profile.format !== FORMAT) {
    throw Error('Agent Profile must use rabbithole-agent-profile/v1.');
  }
  const management = profile.worktreeManagement;
  if (management === undefined) return 'inherit';
  if (!management || typeof management !== 'object' || Array.isArray(management)
    || Object.keys(management).some(key => key !== 'backend')) {
    throw Error('Agent Profile worktree management settings are invalid.');
  }
  const backend = management.backend === undefined ? 'inherit' : management.backend;
  if (!BACKENDS.has(backend)) throw Error('Agent Profile worktree backend must be inherit, local or database.');
  return backend;
}

function selectProfileSessionStore(profile, { stores = {}, inheritedStore = null } = {}) {
  const backend = profileWorktreeBackend(profile);
  if (backend === 'inherit') return { backend, store: inheritedStore };
  const store = stores?.[backend];
  if (!store || ['acquire', 'release', 'load', 'save'].some(name => typeof store[name] !== 'function')) {
    throw Error(`Agent Profile selects the ${backend} worktree backend, but this host has no configured ${backend} session store.`);
  }
  return { backend, store };
}

module.exports = { FORMAT, profileWorktreeBackend, selectProfileSessionStore };
