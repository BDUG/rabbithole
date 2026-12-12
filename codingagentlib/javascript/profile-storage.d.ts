import type {SessionStore} from './core';

export type ProfileWorktreeBackend = 'inherit' | 'local' | 'database';
export type ProfileSessionStores = Partial<Record<Exclude<ProfileWorktreeBackend, 'inherit'>, SessionStore>>;
export function profileWorktreeBackend(profile?: unknown): ProfileWorktreeBackend;
export function selectProfileSessionStore(profile?: unknown, options?: {stores?:ProfileSessionStores;inheritedStore?:SessionStore|null}): {backend:ProfileWorktreeBackend;store:SessionStore|null};
