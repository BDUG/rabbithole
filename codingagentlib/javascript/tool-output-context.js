'use strict';

const encoder = new TextEncoder();
const guardrails = require('./guardrails.js');
async function sha256(bytes) {
  if (globalThis.crypto?.subtle) return [...new Uint8Array(await globalThis.crypto.subtle.digest('SHA-256', bytes))].map(byte => byte.toString(16).padStart(2, '0')).join('');
  return require('node:crypto').createHash('sha256').update(bytes).digest('hex');
}

function canonical(value) {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

function utf8Prefix(text, limit) {
  const bytes = encoder.encode(text);
  if (bytes.length <= limit) return text;
  let end = limit;
  const decoder = new TextDecoder('utf-8', {fatal:true});
  while (end > 0) {
    try { return decoder.decode(bytes.subarray(0, end)); } catch { end--; }
  }
  return '';
}

async function projectToolOutputEvents(events, {maxBytes = 8192, spill = null} = {}) {
  if (!Array.isArray(events) || !Number.isSafeInteger(maxBytes) || maxBytes < 64 || maxBytes > 1_000_000 || (spill !== null && typeof spill !== 'function')) throw Error('Invalid tool-output context options');
  const projected = [];
  for (const event of events) {
    const copy = JSON.parse(JSON.stringify(event));
    const result = copy?.kind === 'tool_result' && copy.value?.ok === true && copy.value?.tool !== 'read_tool_output' ? copy.value.result : undefined;
    if (result === undefined) { projected.push(copy); continue; }
    const serialized = canonical(guardrails.redactValue(result));
    const encoded = encoder.encode(serialized);
    const bytes = encoded.length;
    if (bytes <= maxBytes) { projected.push(copy); continue; }
    const digest = await sha256(encoded);
    const reference = spill ? await spill(encoded, {sessionId:copy.sessionId, callId:copy.value.callId, tool:copy.value.tool, bytes, sha256:digest}) : null;
    if (reference !== null && (!reference || typeof reference !== 'object' || Array.isArray(reference))) throw Error('Tool-output spill callback must return an object reference or null');
    copy.value.result = {
      format: 'codingagentlib/tool-output-ref/v1',
      preview: utf8Prefix(serialized, maxBytes),
      bytes,
      sha256: digest,
      truncated: true,
      ...(reference ? {reference: guardrails.redactValue(JSON.parse(JSON.stringify(reference)))} : {})
    };
    projected.push(copy);
  }
  return projected;
}

async function pageToolOutput(result, {callId, tool, offset = 0, limit = 1500} = {}) {
  if (typeof callId !== 'string' || callId.length < 1 || callId.length > 200
    || typeof tool !== 'string' || tool.length < 1 || tool.length > 100
    || !Number.isSafeInteger(offset) || offset < 0
    || !Number.isSafeInteger(limit) || limit < 1 || limit > 2000) throw Error('Invalid tool-output page request');
  const content = canonical(guardrails.redactValue(result));
  const chars = Array.from(content);
  if (offset > chars.length) throw Error('Tool output offset exceeds the available result');
  const nextOffset = Math.min(offset + limit, chars.length);
  return {format:'codingagentlib/tool-output-page/v1',callId,tool,content:chars.slice(offset,nextOffset).join(''),offset,nextOffset,totalCharacters:chars.length,sha256:await sha256(encoder.encode(content)),done:nextOffset===chars.length};
}

module.exports = {projectToolOutputEvents, pageToolOutput};
