'use strict';

const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
const STATES = new Set(['pending', 'running', 'succeeded', 'failed', 'cancelled', 'uncertain']);
const MAX_OUTPUT_BYTES = 65536;
const byteLength = value => new TextEncoder().encode(value).length;

function job(value, sessionId, requestedId) {
  if (!value || typeof value !== 'object' || Array.isArray(value)
      || value.sessionId !== sessionId || value.jobId !== requestedId
      || !STATES.has(value.status)) throw Error('Host returned an invalid background job.');
  if (Object.hasOwn(value, 'output') && (typeof value.output !== 'string' || byteLength(value.output) > MAX_OUTPUT_BYTES)) {
    throw Error('Background job output exceeds the bounded result size.');
  }
  if (Object.hasOwn(value, 'error') && (typeof value.error !== 'string' || byteLength(value.error) > 2000)) {
    throw Error('Background job error exceeds the bounded result size.');
  }
  return JSON.parse(JSON.stringify(value));
}

function createBackgroundTasks({ sessionId, start, inspect, cancel } = {}) {
  if (!ID.test(sessionId || '') || [start, inspect, cancel].some(callback => typeof callback !== 'function')) {
    throw Error('Background tasks require a session ID and host start, inspect and cancel callbacks.');
  }
  const call = async (callback, request, signal) => {
    if (signal?.aborted) throw signal.reason || Error('Background task operation cancelled.');
    const result = await callback({ sessionId, ...request }, { signal });
    if (signal?.aborted) throw signal.reason || Error('Background task operation cancelled.');
    return result;
  };
  return {
    async startTask({ tool, args = {}, idempotencyKey } = {}, { signal } = {}) {
      if (typeof tool !== 'string' || !ID.test(tool) || !args || typeof args !== 'object' || Array.isArray(args)
          || byteLength(JSON.stringify(args)) > 16384 || !ID.test(idempotencyKey || '')) throw Error('Invalid background task request.');
      const result = await call(start, { tool, args, idempotencyKey }, signal);
      const id = result?.jobId;
      if (!ID.test(id || '')) throw Error('Host returned an invalid background job ID.');
      return job(result, sessionId, id);
    },
    async inspectTask(jobId, { signal } = {}) {
      if (!ID.test(jobId || '')) throw Error('Invalid background job ID.');
      return job(await call(inspect, { jobId }, signal), sessionId, jobId);
    },
    async cancelTask(jobId, { signal } = {}) {
      if (!ID.test(jobId || '')) throw Error('Invalid background job ID.');
      return job(await call(cancel, { jobId }, signal), sessionId, jobId);
    },
  };
}

module.exports = { createBackgroundTasks, STATES: [...STATES], MAX_OUTPUT_BYTES };
