'use strict';

const crypto = require('node:crypto');

const RECORD_ID = 'workspace-migration';
const clone = value => JSON.parse(JSON.stringify(value));
const currentHeads = records => {
  const resolved = new Set(records.map(item => item.parentRevision).filter(Boolean));
  return records.filter(item => !resolved.has(item.revision));
};

class SharedMigrationJournal {
  constructor(store, actorId) {
    this.store = store;
    this.actorId = actorId;
    this.state = null;
  }

  async head() {
    const records = await this.store.list('migration_journal', { recordId: RECORD_ID });
    const heads = currentHeads(records);
    if (heads.length > 1) throw Error('Shared migration journal has concurrent revisions. Stop migration and resolve the journal before retrying.');
    return heads[0] || null;
  }

  async begin(sourceFingerprint, partitions, { resumeRunId = '' } = {}) {
    const previous = await this.head();
    if (previous?.payload.status === 'complete') {
      const locks = await this.store.get('migration_lock', RECORD_ID, 'active-v1');
      if (locks.length && (locks.length !== 1 || locks[0].payload.runId !== previous.payload.runId || locks[0].payload.ownerActorId !== previous.actorId)) throw Error('A migration lock does not match the completed journal. Inspect the shared journal and lock before retrying.');
      if (locks.length === 1) await this.store.releaseMigrationLock(previous.payload.runId, locks[0].payload.ownerActorId, { staleRecovery: true });
      // A completed journal records what a prior run observed; it is not proof
      // that the remote records still exist or remain intact. Start a fresh
      // idempotent reconciliation so every partition is checked against the
      // current database before shared mode is enabled.
    }
    let payload;
    if (previous && ['running', 'failed'].includes(previous.payload.status) && resumeRunId === previous.payload.runId) {
      if (!resumeRunId || resumeRunId !== previous.payload.runId) throw Error('A shared migration run needs explicit recovery confirmation before it can continue.');
      if (previous.payload.sourceFingerprint !== sourceFingerprint) throw Error('Local migration sources changed since the interrupted run. Keep both versions and start a new migration after reviewing the source changes.');
      const old = new Map(previous.payload.partitions.map(item => [item.id, item]));
      payload = { ...previous.payload, status: 'running', updatedAt: new Date().toISOString(), lastError: null, partitions: partitions.map(item => old.get(item.id)?.status === 'complete' ? old.get(item.id) : { ...item, status: 'pending' }) };
    } else {
      if (previous?.payload.status === 'running') throw Error('A shared migration is already marked running. Verify no other install is migrating, then explicitly resume its run.');
      const now = new Date().toISOString();
      payload = { format: 'rabbithole-shared-migration/v1', runId: crypto.randomUUID(), sourceFingerprint, status: 'running', startedAt: now, updatedAt: now, partitions: partitions.map(item => ({ ...item, status: 'pending' })), lastError: null };
    }
    const lock = await this.store.get('migration_lock', RECORD_ID, 'active-v1');
    if (lock.length) {
      if (!resumeRunId || lock.length !== 1 || lock[0].payload.runId !== resumeRunId) throw Error('A shared migration lock is active in another install. Do not start a second migration.');
      await this.store.releaseMigrationLock(lock[0].payload.runId, lock[0].payload.ownerActorId, { staleRecovery: true });
    }
    await this.store.acquireMigrationLock(payload.runId, this.actorId);
    try { this.state = await this.append(previous, payload); }
    catch (error) { await this.store.releaseMigrationLock(payload.runId, this.actorId).catch(() => {}); throw error; }
    return { complete: false, runId: payload.runId, revision: this.state.revision, partitions: clone(payload.partitions) };
  }

  async mark(partitionId, status, result = undefined) {
    if (!this.state || !['running', 'complete', 'failed'].includes(status)) throw Error('Shared migration journal is not active.');
    if (result !== undefined && (status !== 'complete' || !result || typeof result !== 'object' || Array.isArray(result) || Object.keys(result).length > 16 || Object.entries(result).some(([key, value]) => !/^[A-Za-z][A-Za-z0-9]{0,31}$/.test(key) || !['string', 'number', 'boolean'].includes(typeof value) || typeof value === 'string' && value.length > 256 || typeof value === 'number' && !Number.isFinite(value)))) throw Error('Migration partition result summary is invalid.');
    const current = await this.head();
    if (!current || current.revision !== this.state.revision || current.payload.runId !== this.state.payload.runId) throw Error('Another install changed the shared migration journal. Stop and inspect the remote journal before continuing.');
    const partitions = this.state.payload.partitions.map(item => {
      if (item.id !== partitionId) return item;
      const next = { ...item, status };
      if (status === 'complete' && result !== undefined) next.result = clone(result);
      else if (status !== 'complete') delete next.result;
      return next;
    });
    if (!partitions.some(item => item.id === partitionId)) throw Error('Migration partition is not present in the journal.');
    this.state = await this.append(current, { ...this.state.payload, partitions, updatedAt: new Date().toISOString() });
  }

  async finish(status, lastError = null) {
    if (!this.state || !['failed', 'complete'].includes(status)) throw Error('Shared migration journal is not active.');
    if (this.state.payload.status === 'complete') {
      await this.store.releaseMigrationLock(this.state.payload.runId, this.actorId);
      return this.state;
    }
    if (status === 'complete' && this.state.payload.partitions.some(item => item.status !== 'complete')) throw Error('Cannot complete migration while one or more partitions remain unfinished.');
    const current = await this.head();
    if (!current || current.revision !== this.state.revision || current.payload.runId !== this.state.payload.runId) throw Error('Another install changed the shared migration journal. Stop and inspect the remote journal before continuing.');
    const partitions = this.state.payload.partitions.map(item => item.status === 'running' ? { ...item, status: status === 'complete' ? 'complete' : 'failed' } : item);
    this.state = await this.append(current, { ...this.state.payload, status, lastError, partitions, updatedAt: new Date().toISOString() });
    await this.store.releaseMigrationLock(this.state.payload.runId, this.actorId);
    return this.state;
  }

  async append(previous, payload) {
    const revision = crypto.randomUUID();
    await this.store.append({ recordType: 'migration_journal', recordId: RECORD_ID, revision, parentRevision: previous?.revision || null, actorId: this.actorId, payload });
    const current = await this.head();
    if (!current || current.revision !== revision || current.payload.runId !== payload.runId) throw Error('Another install committed a concurrent migration-journal revision. No migration result was discarded.');
    return current;
  }
}

module.exports = { SharedMigrationJournal, RECORD_ID, currentHeads };
