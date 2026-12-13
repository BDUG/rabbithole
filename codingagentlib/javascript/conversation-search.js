'use strict';

const { redactSecrets, redactValue } = require('./guardrails.js');

const TOKEN = /[\p{L}\p{N}_]+/gu;
function tokens(value) {
  return String(value || '').toLowerCase().match(TOKEN) || [];
}
function flatten(value, output = []) {
  if (typeof value === 'string') output.push(value);
  else if (Array.isArray(value)) for (const item of value) flatten(item, output);
  else if (value && typeof value === 'object') {
    for (const [key, item] of Object.entries(value)) { output.push(key); flatten(item, output); }
  }
  return output.join(' ');
}
function sourceRows(source) {
  if (Array.isArray(source)) return source.map((event, index) => ({ source: 'event', index, event }));
  if (!source || typeof source !== 'object') throw Error('Conversation source must be an event array, session snapshot or Wisper archive');
  const rows = [];
  for (const [field, kind] of [['events', 'event'], ['agentEvents', 'agentEvent'], ['messages', 'message']]) {
    if (!Array.isArray(source[field])) continue;
    source[field].forEach((event, index) => rows.push({ source: kind, index, event }));
  }
  return rows;
}
function preview(text, queryTokens, max = 240) {
  const clean = redactSecrets(text).replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const lower = clean.toLowerCase();
  const found = queryTokens.map(term => lower.indexOf(term)).filter(index => index >= 0).sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, Math.min(found - Math.floor(max / 3), clean.length - max));
  return (start ? '…' : '') + clean.slice(start, start + max) + (start + max < clean.length ? '…' : '');
}

function searchConversation(source, query, { limit = 10, k1 = 1.2, b = 0.75 } = {}) {
  if (typeof query !== 'string' || !query.trim() || query.length > 4000) throw Error('Conversation search query must contain 1..4000 characters');
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw Error('Conversation search limit must be 1..100');
  if (!Number.isFinite(k1) || k1 <= 0 || k1 > 3 || !Number.isFinite(b) || b < 0 || b > 1) throw Error('Invalid BM25 parameters');
  const queryTerms = tokens(query);
  if (!queryTerms.length) return [];
  const docs = sourceRows(source).map(row => {
    const event = row.event || {};
    const kind = event.kind || event.type || row.source;
    const payload = redactValue(Object.hasOwn(event, 'value') ? event.value : Object.hasOwn(event, 'payload') ? event.payload : event);
    const text = flatten({ kind, payload, ...(row.source === 'message' ? { content: redactValue(event.content), role: event.role } : {}) });
    const terms = tokens(text), frequencies = new Map();
    for (const term of terms) frequencies.set(term, (frequencies.get(term) || 0) + 1);
    return { ...row, kind, event, text, terms, frequencies };
  }).filter(doc => doc.terms.length);
  if (!docs.length) return [];
  const averageLength = docs.reduce((sum, doc) => sum + doc.terms.length, 0) / docs.length;
  const documentFrequency = new Map();
  for (const doc of docs) for (const term of new Set(doc.terms)) documentFrequency.set(term, (documentFrequency.get(term) || 0) + 1);
  const results = [];
  for (const doc of docs) {
    let score = 0;
    for (const term of queryTerms) {
      const frequency = doc.frequencies.get(term) || 0;
      if (!frequency) continue;
      const df = documentFrequency.get(term) || 0;
      const idf = Math.log(1 + (docs.length - df + 0.5) / (df + 0.5));
      score += idf * frequency * (k1 + 1) / (frequency + k1 * (1 - b + b * doc.terms.length / averageLength));
    }
    if (score <= 0) continue;
    results.push({ source: doc.source, index: doc.index, id: doc.event.id || doc.event.value?.callId || doc.event.payload?.callId || null, kind: doc.kind, score, preview: preview(doc.text, queryTerms) });
  }
  return results.sort((left, right) => right.score - left.score || left.index - right.index || left.source.localeCompare(right.source)).slice(0, limit);
}

module.exports = { searchConversation };
