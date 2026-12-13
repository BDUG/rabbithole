'use strict';

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const MAX_DELAY_MS = 366 * 24 * 60 * 60 * 1000;
const byteLength = value => new TextEncoder().encode(value).length;

function identity(value, sessionId, wakeupId) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || value.sessionId !== sessionId || value.wakeupId !== wakeupId) throw Error('Host returned a wakeup for a different session or ID.');
  return JSON.parse(JSON.stringify(value));
}

function createSessionWakeups({ sessionId, schedule, claim, cancel } = {}) {
  if (!ID.test(sessionId || '') || [schedule, claim, cancel].some(callback => typeof callback !== 'function')) {
    throw Error('Session wakeups require a session ID and host schedule, claim and cancel callbacks.');
  }
  const call = async (callback, request, signal) => {
    if (signal?.aborted) throw signal.reason || Error('Session wakeup operation cancelled.');
    const result = await callback({ sessionId, ...request }, { signal });
    if (signal?.aborted) throw signal.reason || Error('Session wakeup operation cancelled.');
    return result;
  };
  return {
    async scheduleWakeup({ wakeupId, at, reason, idempotencyKey } = {}, { signal } = {}) {
      const delay = at - Date.now();
      if (!ID.test(wakeupId || '') || !ID.test(idempotencyKey || '') || !Number.isSafeInteger(at)
          || delay < 1000 || delay > MAX_DELAY_MS || typeof reason !== 'string'
          || !reason.trim() || byteLength(reason) > 500) throw Error('Invalid one-shot session wakeup.');
      const result = identity(await call(schedule, { wakeupId, at, reason, idempotencyKey }, signal), sessionId, wakeupId);
      if (result.at !== at || !['scheduled', 'already_scheduled', 'rejected'].includes(result.status)) throw Error('Host returned an invalid wakeup receipt.');
      return result;
    },
    async claimWakeup(wakeupId, { signal } = {}) {
      if (!ID.test(wakeupId || '')) throw Error('Invalid session wakeup ID.');
      const result = identity(await call(claim, { wakeupId }, signal), sessionId, wakeupId);
      if (!['due', 'already_claimed', 'not_due', 'cancelled', 'uncertain'].includes(result.status)) throw Error('Host returned an invalid wakeup claim.');
      return result;
    },
    async cancelWakeup(wakeupId, { signal } = {}) {
      if (!ID.test(wakeupId || '')) throw Error('Invalid session wakeup ID.');
      const result = identity(await call(cancel, { wakeupId }, signal), sessionId, wakeupId);
      if (!['cancelled', 'already_cancelled', 'already_claimed', 'not_found', 'uncertain'].includes(result.status)) throw Error('Host returned an invalid wakeup cancellation.');
      return result;
    },
  };
}

module.exports = { createSessionWakeups, MAX_DELAY_MS };
