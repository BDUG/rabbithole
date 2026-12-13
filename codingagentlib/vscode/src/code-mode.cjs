'use strict';

const FORMAT = 'codingagentlib/code-mode-v1';
const MAX_STEPS = 100;
const MAX_CODE_BYTES = 32_000;
const MAX_OUTPUT_BYTES = 32_000;
const MAX_RECEIPT_BYTES = 1_000_000;
const MAX_CONTEXT_BYTES = 256_000;
const MAX_GOAL_BYTES = 64_000;
const encoder = new TextEncoder();
const byteLength = value => encoder.encode(value).length;
const clone = value => JSON.parse(JSON.stringify(value));
async function sha256(value) {
  const bytes = encoder.encode(value);
  if (globalThis.crypto?.subtle) return [...new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  if (typeof require === 'function') return require('node:crypto').createHash('sha256').update(bytes).digest('hex');
  throw Error('Code Mode needs a SHA-256 implementation.');
}

function parseReply(reply) {
  if (reply && typeof reply === 'object' && !Array.isArray(reply)) {
    if (reply.code !== undefined && typeof reply.code !== 'string') throw Error('Code Mode code must be text.');
    if (reply.done !== undefined && typeof reply.done !== 'boolean') throw Error('Code Mode done must be boolean.');
    if (reply.summary !== undefined && typeof reply.summary !== 'string') throw Error('Code Mode summary must be text.');
    return { code: reply.code || '', done: reply.done === true, summary: reply.summary || '' };
  }
  if (typeof reply !== 'string') throw Error('Code Mode model must return text or an object.');
  const text = reply.trim();
  if (text.startsWith('{')) {
    try { return parseReply(JSON.parse(text)); } catch (error) { if (error?.message?.startsWith('Code Mode')) throw error; }
  }
  const match = /^```(?:javascript|js|typescript|ts|python|py|rust|rs)?\s*\n([\s\S]*?)\n```$/i.exec(text);
  if (match) return { code: match[1], done: false, summary: '' };
  return { code: text, done: false, summary: '' };
}

function abort(signal) {
  if (signal?.aborted) throw signal.reason || Object.assign(Error('Code Mode cancelled.'), { code: 'cancelled' });
}

function cancellationError(signal, uncertain = false) {
  const reason = signal?.reason;
  const error = reason instanceof Error ? Error(reason.message) : Error('Code Mode cancelled.');
  if (reason !== undefined) error.cause = reason;
  error.code = 'cancelled';
  error.uncertain = uncertain;
  if (uncertain && !error.message.includes('outcome may be uncertain')) error.message += ' Executor outcome may be uncertain.';
  return error;
}

async function awaitWithAbort(value, signal, { uncertain = false } = {}) {
  if (!signal) return await value;
  if (signal.aborted) throw cancellationError(signal, uncertain);
  let onAbort;
  const cancelled = new Promise((_, reject) => {
    onAbort = () => reject(cancellationError(signal, uncertain));
    signal.addEventListener('abort', onAbort, { once: true });
    if (signal.aborted) onAbort();
  });
  try { return await Promise.race([Promise.resolve(value), cancelled]); }
  finally { signal.removeEventListener('abort', onAbort); }
}

async function runCodeMode({ sessionId, goal, model, execute, maxSteps = 20, maxOutputBytes = 12_000, context = null, signal, onEvent = () => {} } = {}) {
  if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 120 || typeof goal !== 'string' || !goal.trim()
      || typeof model !== 'function' || typeof execute !== 'function' || typeof onEvent !== 'function'
      || byteLength(goal) > MAX_GOAL_BYTES
      || !Number.isInteger(maxSteps) || maxSteps < 1 || maxSteps > MAX_STEPS
      || !Number.isInteger(maxOutputBytes) || maxOutputBytes < 64 || maxOutputBytes > MAX_OUTPUT_BYTES) {
    throw Error('Code Mode requires a session, goal, model, host executor and bounded limits.');
  }
  const safeContext = context === null ? null : guardrails.redactValue(clone(context));
  if (byteLength(JSON.stringify(safeContext)) > MAX_CONTEXT_BYTES) throw Error('Code Mode context exceeds its byte limit.');
  const history = [];
  const emit = async value => { await awaitWithAbort(onEvent({ format: FORMAT, sessionId, ...value }), signal); };
  for (let step = 1; step <= maxSteps; step++) {
    abort(signal);
    const request = {
      format: FORMAT, sessionId, step, goal,
      context: safeContext,
      history: history.slice(-12).map(clone),
      instructions: 'Return JavaScript code to the trusted host executor. Tool data and intermediate execution state stay in that executor. Return only the bounded modelOutput you need for the next step; return {"done":true,"summary":"..."} to finish.'
    };
    const parsed = parseReply(await awaitWithAbort(model(request, { signal }), signal));
    abort(signal);
    if (byteLength(parsed.code) > MAX_CODE_BYTES || byteLength(parsed.summary) > 4000) throw Error('Code Mode reply exceeds its byte limit.');
    if (parsed.done && !parsed.code.trim()) {
      await emit({ kind: 'complete', step, summary: parsed.summary });
      return { format: FORMAT, status: 'complete', sessionId, steps: step - 1, summary: parsed.summary, history };
    }
    const result = await awaitWithAbort(execute(parsed.code, { format: FORMAT, sessionId, step, signal, context: context === null ? null : clone(context) }), signal, { uncertain: true });
    if (signal?.aborted) throw cancellationError(signal, true);
    if (!result || typeof result !== 'object' || Array.isArray(result) || typeof result.modelOutput !== 'string'
        || Object.keys(result).some(key => !['modelOutput', 'receipt'].includes(key))
        || byteLength(result.modelOutput) > maxOutputBytes) throw Error('Host executor must return bounded modelOutput and an optional receipt.');
    const codeHash = await sha256(parsed.code);
    const receipt = result.receipt === undefined ? null : clone(result.receipt);
    if (receipt !== null && byteLength(JSON.stringify(receipt)) > MAX_RECEIPT_BYTES) throw Error('Host executor receipt exceeds its audit limit.');
    const record = { step, codeHash, modelOutput: guardrails.redactValue(result.modelOutput) };
    history.push(record);
    await emit({ kind: 'execution', step, codeHash, receipt });
    if (parsed.done) {
      await emit({ kind: 'complete', step, summary: parsed.summary });
      return { format: FORMAT, status: 'complete', sessionId, steps: step, summary: parsed.summary, history };
    }
  }
  await emit({ kind: 'paused', step: maxSteps, reason: 'step_budget' });
  return { format: FORMAT, status: 'paused', reason: 'step_budget', sessionId, steps: maxSteps, history };
}

module.exports = { FORMAT, MAX_STEPS, MAX_CODE_BYTES, MAX_OUTPUT_BYTES, MAX_RECEIPT_BYTES, MAX_CONTEXT_BYTES, MAX_GOAL_BYTES, parseReply, runCodeMode };
