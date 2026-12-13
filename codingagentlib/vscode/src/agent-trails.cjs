'use strict';

const Fleet = require('./agent-fleet.cjs');
const crypto = require('node:crypto');
const MAX_EVENTS = 100000;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;
function canonicalJson(value) {
  if (Array.isArray(value)) return '[' + value.map(canonicalJson).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonicalJson(value[key])).join(',') + '}';
  return JSON.stringify(value);
}

function fromSession(session, { clock = () => new Date().toISOString() } = {}) {
  if (!session || typeof session.id !== 'string' || !ID.test(session.id) || !Array.isArray(session.events) || session.events.length > MAX_EVENTS) throw Error('Session is invalid or exceeds Agent Trail limits.');
  const trail = { format: 'codingagentlib/agent-trail-v1', id: session.id, events: [] };
  let previousHash = '0'.repeat(64);
  for (let index = 0; index < session.events.length; index++) {
    const source = session.events[index] || {};
    const value = source.value && typeof source.value === 'object' && !Array.isArray(source.value) ? source.value : {};
    const sourceKind = String(source.kind || 'unknown').slice(0, 40).replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�');
    const data = { sourceIndex: index, sourceKind };
    for (const key of ['status', 'step', 'tool', 'role', 'agentId', 'attempt', 'mode', 'approved']) {
      const item = value[key];
      if (typeof item === 'string') data[key] = item.slice(0, 160).replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '�');
      else if (typeof item === 'number' && Number.isSafeInteger(item) || typeof item === 'boolean') data[key] = item;
    }
    const hasSourceTimestamp = typeof source.timestamp === 'string' && Buffer.byteLength(source.timestamp, 'utf8') <= 64 && Number.isFinite(Date.parse(source.timestamp));
    data.timestampSource = hasSourceTimestamp ? 'source' : 'export';
    const rawTimestamp = hasSourceTimestamp ? source.timestamp : clock();
    const timestamp = typeof rawTimestamp === 'string' && Buffer.byteLength(rawTimestamp, 'utf8') <= 64 && Number.isFinite(Date.parse(rawTimestamp)) ? rawTimestamp : new Date().toISOString();
    const typePart = data.sourceKind.toLowerCase().replace(/[^a-z0-9._-]/g, '_').replace(/^[^a-z]+/, '').slice(0, 48) || 'unknown';
    const event = { sequence: index, timestamp, type: 'session.' + typePart, data, previousHash };
    event.hash = crypto.createHash('sha256').update(canonicalJson(event)).digest('hex');
    previousHash = event.hash;
    trail.events.push(event);
  }
  return trail;
}

function verify(trail) {
  return !!trail && Array.isArray(trail.events) && trail.events.length <= MAX_EVENTS && Fleet.verifyAgentTrail(trail);
}

module.exports = { fromSession, verify, MAX_EVENTS };
