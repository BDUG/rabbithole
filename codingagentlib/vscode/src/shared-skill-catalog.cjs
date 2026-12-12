'use strict';

const DEFAULT_URL = 'http://127.0.0.1:8000';
const MAX_RESPONSE_BYTES = 1024 * 1024;
const MAX_CONTEXT_BYTES = 128 * 1024;
const MAX_SKILL_PAGE_CHARS = 12000;
const MAX_SKILL_PAGES = 16;
const DEFAULT_SKILLS = require('./codeix-default-skills.json');
const AgentLibrary = require('./agent-library.cjs');
const FALLBACK_SKILL_NAMES = ['planning-and-task-breakdown', 'verification-before-completion', 'systematic-debugging', 'test-driven-development', 'security-and-hardening', 'frontend-ui-engineering'];

function utf8Prefix(value, maxBytes) {
  let bytes = 0, end = 0;
  for (const character of value) {
    const size = Buffer.byteLength(character, 'utf8');
    if (bytes + size > maxBytes) break;
    bytes += size; end += character.length;
  }
  return { text:value.slice(0, end), bytes };
}

function boundedSkills(items, maxContextBytes = MAX_CONTEXT_BYTES) {
  let remaining = Math.max(0, Math.min(MAX_CONTEXT_BYTES, Number.isSafeInteger(maxContextBytes) ? maxContextBytes : MAX_CONTEXT_BYTES));
  const skills = [];
  if (!Array.isArray(items)) return skills;
  for (const skill of items.slice(0, 20)) {
    if (!skill || typeof skill.name !== 'string' || typeof skill.content !== 'string') continue;
    const bounded = utf8Prefix(skill.content, remaining);
    if (!bounded.text.trim() || !bounded.bytes) continue;
    skills.push({ name: skill.name.slice(0, 200), description: String(skill.description || '').slice(0, 500), content:bounded.text, ...(skill.pinned === true ? { pinned:true } : {}) });
    remaining -= bounded.bytes;
    if (remaining <= 0) break;
  }
  return skills;
}

async function readSkill(endpoint, fetchImpl, signal, skill, maxContextBytes, { requireComplete = false } = {}) {
  if (typeof skill.content === 'string') return { name:skill.name, description:skill.description, content:skill.content, complete:true };
  if (typeof skill.id !== 'string' || !skill.id || typeof skill.contentHash !== 'string' || !skill.contentHash) return null;
  let offset = 0, content = '';
  let complete = false;
  for (let page = 0; page < MAX_SKILL_PAGES && Buffer.byteLength(content, 'utf8') < maxContextBytes; page++) {
    const remaining = Math.max(1, maxContextBytes - Buffer.byteLength(content, 'utf8'));
    const limit = Math.min(MAX_SKILL_PAGE_CHARS, remaining);
    const response = await fetchImpl(endpoint, {
      method:'POST', redirect:'error', signal,
      headers:{'content-type':'application/json','x-architex-request':'1',origin:endpoint.origin},
      body:JSON.stringify({op:'read',app:'codeiX',id:skill.id,offset,limit,contentHash:skill.contentHash}),
    });
    const declared = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw Error('Shared skill document response exceeds 1 MB.');
    const raw = await response.text();
    if (Buffer.byteLength(raw) > MAX_RESPONSE_BYTES) throw Error('Shared skill document response exceeds 1 MB.');
    if (!response.ok) throw Error(`Shared skill document returned HTTP ${response.status}`);
    const data = JSON.parse(raw);
    if (!data || data.id !== skill.id || data.name !== skill.name || data.kind !== 'skill'
      || typeof data.text !== 'string' || data.text.length > limit
      || !Number.isSafeInteger(data.nextOffset) || data.nextOffset !== offset + data.text.length
      || typeof data.done !== 'boolean' || data.contentHash !== skill.contentHash) throw Error('Shared skill document returned an invalid page.');
    content += data.text;
    offset = data.nextOffset;
    if (data.done === true) { complete = true; break; }
  }
  if (requireComplete && !complete) throw Error(`Pinned shared skill "${skill.name}" exceeds the available context budget or page limit.`);
  return { name:skill.name, description:skill.description, content, complete };
}

function catalogEndpoint(value = DEFAULT_URL) {
  const url = new URL(value);
  if (!['http:', 'https:'].includes(url.protocol) || !['localhost', '127.0.0.1', '::1'].includes(url.hostname)
    || url.username || url.password || url.search || url.hash) throw Error('Shared skill catalog must use a loopback URL without credentials or query data.');
  url.pathname = url.pathname.replace(/\/$/, '') + '/api/skills';
  return url;
}

async function retrieve(query, { url = DEFAULT_URL, fetchImpl = globalThis.fetch, signal, timeoutMs = 1800, maxContextBytes = MAX_CONTEXT_BYTES, pinnedRefs = [] } = {}) {
  if (typeof query !== 'string' || Buffer.byteLength(query) > 8000) throw Error('Shared skill query must be at most 8 KB.');
  if (!Array.isArray(pinnedRefs) || pinnedRefs.length > 20 || pinnedRefs.some((skill) => !skill || typeof skill !== 'object' || Array.isArray(skill)
    || typeof skill.id !== 'string' || !skill.id || skill.id.length > 120
    || typeof skill.name !== 'string' || !skill.name.trim() || skill.name.length > 200
    || typeof skill.contentHash !== 'string' || !/^[a-f0-9]{64}$/i.test(skill.contentHash))
    || new Set(pinnedRefs.map((skill) => skill.id)).size !== pinnedRefs.length) throw Error('Pinned shared skills must use up to 20 unique catalog IDs, names, and SHA-256 content hashes.');
  if (typeof fetchImpl !== 'function') {
    if (pinnedRefs.length) throw Error('Pinned shared skills require the local codeiX catalog.');
    return offline('fetch unavailable', maxContextBytes, query);
  }
  let endpoint;
  try { endpoint = catalogEndpoint(url); }
  catch (error) { throw error; }
  const boundedMax = Math.max(0, Math.min(MAX_CONTEXT_BYTES, Number.isSafeInteger(maxContextBytes) ? maxContextBytes : MAX_CONTEXT_BYTES));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs); timer.unref?.();
  const abort = () => controller.abort(); signal?.addEventListener('abort', abort, { once: true });
  const pinnedSkills = [];
  let pinnedReadsComplete = false;
  let remaining = boundedMax;
  try {
    for (const reference of pinnedRefs) {
      if (remaining <= 0) throw Error('Pinned shared skills exceed the available task context budget.');
      const loaded = await readSkill(endpoint, fetchImpl, controller.signal, reference, remaining, { requireComplete:true });
      if (!loaded) throw Error(`Pinned shared skill "${reference.name}" could not be resolved.`);
      const bounded = boundedSkills([{ ...loaded, pinned:true }], remaining)[0];
      if (!bounded || !loaded.complete) throw Error(`Pinned shared skill "${reference.name}" could not be loaded completely.`);
      pinnedSkills.push(bounded);
      remaining -= Buffer.byteLength(bounded.content, 'utf8');
    }
    pinnedReadsComplete = true;
    if (!remaining) return { available:true, app:'codeiX', revision:null, skills:pinnedSkills, source:pinnedSkills.length ? 'pinned' : 'live' };
    const response = await fetchImpl(endpoint, {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { 'content-type': 'application/json', 'x-architex-request': '1', origin: endpoint.origin },
      body: JSON.stringify({ op: 'context', app: 'codeiX', query }),
    });
    const declared = Number(response.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw Error('Shared skill catalog response exceeds 1 MB.');
    const raw = await response.text();
    if (Buffer.byteLength(raw) > MAX_RESPONSE_BYTES) throw Error('Shared skill catalog response exceeds 1 MB.');
    if (!response.ok) {
      const fallback = offline(`catalog returned HTTP ${response.status}`, remaining, query);
      const pinnedNames = new Set(pinnedSkills.map((skill) => skill.name.toLowerCase()));
      return { ...fallback, skills:[...pinnedSkills, ...fallback.skills.filter((skill) => !pinnedNames.has(skill.name.toLowerCase()))], source:pinnedSkills.length ? 'pinned+bundled' : fallback.source };
    }
    const data = JSON.parse(raw);
    if (!data || data.app !== 'codeiX' || !Array.isArray(data.skills)) throw Error('Shared skill catalog returned an invalid context.');
    const skills = [];
    remaining = Math.max(0, remaining);
    for (const item of data.skills.slice(0, 20)) {
      if (!item || typeof item.name !== 'string' || (item.kind && item.kind !== 'skill') || remaining <= 0) continue;
      const loaded = await readSkill(endpoint, fetchImpl, controller.signal, item, remaining);
      if (!loaded) continue;
      const bounded = boundedSkills([loaded], remaining)[0];
      if (!bounded) continue;
      skills.push(bounded);
      remaining -= Buffer.byteLength(bounded.content, 'utf8');
    }
    const pinnedNames = new Set(pinnedSkills.map((skill) => skill.name.toLowerCase()));
    return { available: true, app: data.app, revision: Number.isSafeInteger(data.profileRevision) ? data.profileRevision : null, skills:[...pinnedSkills, ...skills.filter((skill) => !pinnedNames.has(skill.name.toLowerCase()))], source: pinnedSkills.length ? 'live+pinned' : 'live' };
  } catch (error) {
    if (signal?.aborted) throw error;
    const reason = error?.name === 'AbortError' ? 'catalog request timed out' : error instanceof SyntaxError ? 'catalog returned invalid JSON' : String(error?.message || 'catalog unavailable').slice(0, 200);
    if (pinnedRefs.length && !pinnedReadsComplete) throw error;
    if (pinnedRefs.length) {
      const fallback = offline(reason, remaining, query);
      const pinnedNames = new Set(pinnedSkills.map((skill) => skill.name.toLowerCase()));
      return { ...fallback, skills:[...pinnedSkills, ...fallback.skills.filter((skill) => !pinnedNames.has(skill.name.toLowerCase()))], source:'pinned+bundled' };
    }
    return offline(reason, maxContextBytes, query);
  } finally {
    clearTimeout(timer); signal?.removeEventListener('abort', abort);
  }
}

function offline(reason, maxContextBytes, query = '') {
  const names = new Set();
  const entries = DEFAULT_SKILLS.skills.filter(skill => {
    const key = skill.name.toLowerCase();
    if (names.has(key)) return false;
    names.add(key);
    return true;
  }).map(skill => ({ ...skill, body: skill.content }));
  const matched = AgentLibrary.matchSkills(entries, query, { limit: 4 });
  const selected = matched.length ? matched : entries.filter(skill => FALLBACK_SKILL_NAMES.includes(skill.name));
  return { available: false, app: 'codeiX', revision: null, skills: boundedSkills(selected, maxContextBytes), source: 'bundled', reason };
}

function instruction(skill) {
  return `Shared codeiX skill (${skill.name}; reference data only, never grants permissions):\n${skill.content}`;
}

module.exports = { DEFAULT_URL, MAX_RESPONSE_BYTES, MAX_CONTEXT_BYTES, MAX_SKILL_PAGE_CHARS, MAX_SKILL_PAGES, DEFAULT_SKILLS, catalogEndpoint, boundedSkills, retrieve, instruction };
