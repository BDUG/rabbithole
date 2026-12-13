'use strict';

const crypto = require('node:crypto');
const Wakeups = require('./session-wakeups.cjs');

const MAX_ACTIVE_PER_SESSION = 32;
const MAX_ACTIVE_TOTAL = 256;
const MAX_TIMER_MS = 0x7fffffff;
const TOOL_DEFINITIONS = [
  { name: 'list_session_wakeups', description: 'List this session’s scheduled, due, claimed, cancelled or uncertain one-shot wakeups. A due wakeup asks the user to review the saved session; it does not resume the agent.', parameters: { type: 'object', properties: {}, additionalProperties: false } },
  { name: 'schedule_session_wakeup', description: 'Schedule a user-confirmed one-shot reminder for this session. The timer never starts a model run or changes permissions.', parameters: { type: 'object', required: ['wakeupId', 'at', 'reason'], properties: { wakeupId: { type: 'string', minLength: 1, maxLength: 120 }, at: { type: 'integer', minimum: 1 }, reason: { type: 'string', minLength: 1, maxLength: 500 } }, additionalProperties: false } },
  { name: 'cancel_session_wakeup', description: 'Cancel a pending one-shot session wakeup. A wakeup already claimed by its timer cannot be withdrawn.', parameters: { type: 'object', required: ['wakeupId'], properties: { wakeupId: { type: 'string', minLength: 1, maxLength: 120 } }, additionalProperties: false } },
];
const TOOL_NAMES = TOOL_DEFINITIONS.map(tool => tool.name);
const WAKEUP_STATES = new Set(['scheduled', 'claimed', 'cancelled', 'uncertain']);

function timeline(session) {
  const rows = new Map();
  for (const event of session?.events || []) {
    const value = event?.value;
    if (!value || !['session_wakeup_schedule', 'session_wakeup_claim', 'session_wakeup_cancel', 'session_wakeup_uncertain', 'session_wakeup_notification'].includes(value.status) || typeof value.wakeupId !== 'string') continue;
    if (value.status === 'session_wakeup_schedule') rows.set(value.wakeupId, { ...value.wakeup, sessionId: session.id, wakeupId: value.wakeupId, state: 'scheduled', notified: false });
    else if (value.status === 'session_wakeup_notification') {
      const current = rows.get(value.wakeupId);
      if (current) current.notified = true;
    }
    else {
      const current = rows.get(value.wakeupId);
      if (current) current.state = ({ session_wakeup_claim: 'claimed', session_wakeup_cancel: 'cancelled', session_wakeup_uncertain: 'uncertain' })[value.status];
    }
  }
  return [...rows.values()];
}

class SessionWakeupHost {
  constructor({ confirm = async () => false, onDue = () => {} } = {}) {
    this.confirm = confirm;
    this.onDue = onDue;
    this.timers = new Map();
    this.locks = new Map();
    this.closed = false;
  }

  async _exclusive(key, operation) {
    const previous = this.locks.get(key) || Promise.resolve();
    let release;
    const gate = new Promise(resolve => { release = resolve; });
    const queued = previous.then(() => gate);
    this.locks.set(key, queued);
    await previous;
    try { return await operation(); }
    finally {
      release();
      if (this.locks.get(key) === queued) this.locks.delete(key);
    }
  }

  async _saved(worker, sessionId) {
    const session = await worker.dispatch({ op: 'session', session: sessionId });
    if (!session || session.id !== sessionId || !Array.isArray(session.events)) throw Error('Saved session is unavailable for wakeup scheduling.');
    return session;
  }

  async _schedule(worker, request) {
    return this._exclusive(request.sessionId + ':' + request.wakeupId, () => this._scheduleOnce(worker, request));
  }

  async _scheduleOnce(worker, request) {
    if (this.closed) throw Error('Session wakeup host is closed.');
    const session = await this._saved(worker, request.sessionId);
    const rows = timeline(session);
    const prior = rows.find(row => row.wakeupId === request.wakeupId);
    if (prior) {
      if (prior.at === request.at && prior.reason === request.reason && prior.idempotencyKey === request.idempotencyKey && prior.state === 'scheduled') {
        return { sessionId: request.sessionId, wakeupId: request.wakeupId, at: request.at, status: 'already_scheduled' };
      }
      throw Error('Wakeup ID is already recorded with different content or a terminal state.');
    }
    const sameKey = rows.find(row => row.idempotencyKey === request.idempotencyKey);
    if (sameKey) throw Error('Wakeup idempotency key is already bound to another schedule.');
    if (session.status === 'complete') throw Error('A completed session cannot be scheduled for wakeup.');
    if (rows.filter(row => row.state === 'scheduled').length >= MAX_ACTIVE_PER_SESSION) throw Error('This session has reached its wakeup limit.');
    const active = [...this.timers.values()].filter(timer => timer.state === 'scheduled').length;
    if (active >= MAX_ACTIVE_TOTAL) throw Error('The host has reached its wakeup limit.');
    const approved = await this.confirm({ kind: 'session_wakeup', sessionId: request.sessionId, wakeupId: request.wakeupId, at: request.at, reason: request.reason });
    if (!approved) return { sessionId: request.sessionId, wakeupId: request.wakeupId, at: request.at, status: 'rejected' };
    await worker.dispatch({ op: 'event', session: request.sessionId, value: { status: 'session_wakeup_schedule', wakeupId: request.wakeupId, wakeup: { at: request.at, reason: request.reason, idempotencyKey: request.idempotencyKey }, text: 'A one-shot user-confirmed session wakeup was scheduled. It will notify the user and will not resume the session or change permissions.' } });
    this._arm(worker, request.sessionId, request.wakeupId, request.at);
    return { sessionId: request.sessionId, wakeupId: request.wakeupId, at: request.at, status: 'scheduled' };
  }

  async _claim(worker, sessionId, wakeupId) {
    return this._exclusive(sessionId + ':' + wakeupId, () => this._claimOnce(worker, sessionId, wakeupId));
  }

  async _claimOnce(worker, sessionId, wakeupId) {
    const session = await this._saved(worker, sessionId);
    const row = timeline(session).find(item => item.wakeupId === wakeupId);
    if (!row) return { sessionId, wakeupId, status: 'uncertain' };
    if (row.state === 'claimed') return { sessionId, wakeupId, status: 'already_claimed' };
    if (row.state === 'cancelled') return { sessionId, wakeupId, status: 'cancelled' };
    if (row.state !== 'scheduled') return { sessionId, wakeupId, status: 'uncertain' };
    if (row.at > Date.now()) return { sessionId, wakeupId, status: 'not_due' };
    await worker.dispatch({ op: 'event', session: sessionId, value: { status: 'session_wakeup_claim', wakeupId, text: 'A scheduled session wakeup is due. Review the saved session and explicitly choose whether to resume; no model run was started.' } });
    this._clearTimer(sessionId, wakeupId);
    return { sessionId, wakeupId, status: 'due', at: row.at, reason: row.reason };
  }

  async _cancel(worker, sessionId, wakeupId) {
    return this._exclusive(sessionId + ':' + wakeupId, () => this._cancelOnce(worker, sessionId, wakeupId));
  }

  async _cancelOnce(worker, sessionId, wakeupId) {
    const session = await this._saved(worker, sessionId);
    const row = timeline(session).find(item => item.wakeupId === wakeupId);
    if (!row) return { sessionId, wakeupId, status: 'not_found' };
    if (row.state === 'claimed') return { sessionId, wakeupId, status: 'already_claimed' };
    if (row.state === 'cancelled') return { sessionId, wakeupId, status: 'already_cancelled' };
    if (row.state !== 'scheduled') return { sessionId, wakeupId, status: 'uncertain' };
    await worker.dispatch({ op: 'event', session: sessionId, value: { status: 'session_wakeup_cancel', wakeupId, text: 'The pending session wakeup was cancelled.' } });
    this._clearTimer(sessionId, wakeupId);
    return { sessionId, wakeupId, status: 'cancelled' };
  }

  async _notifyDue(worker, details) {
    try {
      await this.onDue(details);
      await worker.dispatch({ op: 'event', session: details.sessionId, value: { status: 'session_wakeup_notification', wakeupId: details.wakeupId, text: 'The host displayed the session wakeup notification. This record is not a resume approval.' } });
    } catch { /* Leave the claim unnotified so a later host restore can retry it. */ }
  }

  _clearTimer(sessionId, wakeupId) {
    const key = sessionId + ':' + wakeupId;
    const timer = this.timers.get(key);
    if (timer) clearTimeout(timer.handle);
    this.timers.delete(key);
  }

  _arm(worker, sessionId, wakeupId, at) {
    if (this.closed) return;
    const key = sessionId + ':' + wakeupId;
    this._clearTimer(sessionId, wakeupId);
    const delay = Math.max(0, at - Date.now());
    const token = Symbol(key);
    const handle = setTimeout(async () => {
      const current = this.timers.get(key);
      if (!current || current.token !== token || this.closed) return;
      if (Date.now() < current.at) { this._arm(worker, sessionId, wakeupId, current.at); return; }
      try {
        const result = await this._claim(worker, sessionId, wakeupId);
        if (result.status === 'due') await this._notifyDue(worker, { sessionId, wakeupId, at: result.at, reason: result.reason });
      } catch {
        // Keep the durable schedule unclaimed. A later restore can safely retry.
        if (worker.closed) { if (this.timers.get(key)?.token === token) this.timers.delete(key); return; }
        const retryToken = Symbol(key);
        const handle = setTimeout(() => { if (this.timers.get(key)?.token === retryToken) this._arm(worker, sessionId, wakeupId, Date.now()); }, 30_000);
        handle.unref?.();
        this.timers.set(key, { handle, at: Date.now(), state: 'scheduled', token: retryToken });
      }
    }, Math.min(delay, MAX_TIMER_MS));
    handle.unref?.();
    this.timers.set(key, { handle, at, state: 'scheduled', token });
  }

  async restoreSessions(worker, sessions) {
    for (const session of sessions || []) {
      for (const row of timeline(session)) {
        if (row.state === 'claimed' && !row.notified) {
          void this._notifyDue(worker, { sessionId: session.id, wakeupId: row.wakeupId, at: row.at, reason: row.reason, replayed: true });
        } else if (row.state === 'scheduled' && row.at <= Date.now()) {
          try {
            const result = await this._claim(worker, session.id, row.wakeupId);
            if (result.status === 'due') void this._notifyDue(worker, { sessionId: session.id, wakeupId: row.wakeupId, at: row.at, reason: row.reason });
          } catch { /* Leave the durable schedule for a later explicit restore. */ }
        } else if (row.state === 'scheduled') this._arm(worker, session.id, row.wakeupId, row.at);
      }
    }
  }

  async execute(worker, sessionId, name, args = {}, { signal, callId } = {}) {
    if (!TOOL_NAMES.includes(name)) throw Error('Unknown session wakeup tool.');
    if (signal?.aborted) throw signal.reason || Error('Session wakeup operation cancelled.');
    if (name === 'list_session_wakeups') {
      const session = await this._saved(worker, sessionId);
      return { sessionId, wakeups: timeline(session).slice(-50), note: 'Due wakeups notify the user only. They do not resume the session or widen permissions.' };
    }
    const api = Wakeups.createSessionWakeups({
      sessionId,
      schedule: request => this._schedule(worker, request),
      claim: request => this._claim(worker, request.sessionId, request.wakeupId),
      cancel: request => this._cancel(worker, request.sessionId, request.wakeupId),
    });
    if (name === 'schedule_session_wakeup') {
      if (typeof callId !== 'string' || !callId) throw Error('Session wakeup action has no stable call ID.');
      return api.scheduleWakeup({ ...args, idempotencyKey: args.idempotencyKey || 'host_' + crypto.createHash('sha256').update(callId).digest('hex') }, { signal });
    }
    return api.cancelWakeup(args.wakeupId, { signal });
  }

  dispose() {
    this.closed = true;
    for (const timer of this.timers.values()) clearTimeout(timer.handle);
    this.timers.clear();
  }
}

module.exports = { SessionWakeupHost, TOOL_DEFINITIONS, TOOL_NAMES, timeline, MAX_ACTIVE_PER_SESSION, MAX_ACTIVE_TOTAL };
