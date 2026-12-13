'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const crypto = require('node:crypto');
const Usage = require('./usage.cjs');
const CacheDiagnostics = (() => { try { return require('./cache-diagnostics.cjs'); } catch (error) { if (error.code !== 'MODULE_NOT_FOUND') throw error; return require('../../javascript/cache-diagnostics.js'); } })();

const FORMAT = 'codingagentlib/usage-ledger-v1';
const MAX_RECORDS = 50000;
const validText = (value, limit) => typeof value === 'string' ? value.slice(0, limit) : '';
const safeCount = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
function normalizePrices(prices) {
  if (!prices || typeof prices !== 'object' || Array.isArray(prices)) throw Error('Price schedule must map model IDs to rate objects.');
  const entries=Object.entries(prices); if(entries.length>500)throw Error('Price schedule is limited to 500 models.');
  const result={},allowedRateFields=new Set(['currency','inputPerMillion','outputPerMillion','cachedInputPerMillion','cacheCreationInputPerMillion']);
  for(const [modelId,rate] of entries){
    if(rate&&typeof rate==='object'&&!Array.isArray(rate)&&Object.keys(rate).some(key=>!allowedRateFields.has(key)))throw Error('Price entries contain an unsupported field.');
    if(!modelId||modelId.length>256||!rate||typeof rate!=='object'||Array.isArray(rate)||!/^[A-Z]{3}$/.test(rate.currency)||!Number.isFinite(rate.inputPerMillion)||!Number.isFinite(rate.outputPerMillion)||rate.inputPerMillion<0||rate.outputPerMillion<0||rate.inputPerMillion>1e9||rate.outputPerMillion>1e9||['cachedInputPerMillion','cacheCreationInputPerMillion'].some(key=>rate[key]!==undefined&&(!Number.isFinite(rate[key])||rate[key]<0||rate[key]>1e9)))throw Error('Each price requires a 3-letter currency and non-negative input/output rates per million tokens; optional cache rates must also be non-negative.');
    result[modelId]={currency:rate.currency,inputPerMillion:rate.inputPerMillion,outputPerMillion:rate.outputPerMillion,...(rate.cachedInputPerMillion===undefined?{}:{cachedInputPerMillion:rate.cachedInputPerMillion}),...(rate.cacheCreationInputPerMillion===undefined?{}:{cacheCreationInputPerMillion:rate.cacheCreationInputPerMillion})};
  }
  return result;
}

function normalizedEvent(event) {
  if (!event || event.kind !== 'modelAttempt' || typeof event.requestId !== 'string' || !/^[0-9a-f-]{36}$/i.test(event.requestId)) return null;
  const usage = Usage.normalize(event.usage);
  const attempt = safeCount(event.attempt);
  if (!attempt || attempt < 1 || !usage) return null;
  return {
    format: FORMAT,
    id: crypto.createHash('sha256').update(event.requestId + ':' + attempt).digest('hex'),
    at: Date.now(),
    sessionId: validText(event.sessionId, 128),
    modelId: validText(event.modelId, 256) || 'unknown',
    role: validText(event.role, 64) || 'primary',
    attempt,
    ok: event.ok === true,
    durationMs: safeCount(event.durationMs),
    usage,
  };
}

async function ledgerDirectory(root) {
  if (typeof root !== 'string' || !root.trim()) throw Error('A usage ledger storage root is required.');
  const base = path.resolve(root);
  await fs.mkdir(base, { recursive: true, mode: 0o700 });
  const baseStat = await fs.lstat(base);
  if (!baseStat.isDirectory() || baseStat.isSymbolicLink()) throw Error('Usage ledger root must be a real directory.');
  const directory = path.join(base, 'usage-ledger-v1');
  await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Usage ledger storage must be a real directory.');
  return { base, directory };
}

async function record(root, event) {
  const value = normalizedEvent(event);
  if (!value) return { recorded: false, reason: 'usage_unavailable' };
  const { directory } = await ledgerDirectory(root);
  const filename = String(value.at).padStart(13, '0') + '-' + value.id + '.json';
  const file = path.join(directory, filename);
  const temporary = path.join(directory, '.usage-' + crypto.randomUUID() + '.tmp');
  let handle;
  try {
    handle = await fs.open(temporary, 'wx', 0o600);
    await handle.writeFile(JSON.stringify(value) + '\n', 'utf8');
    await handle.sync();
    await handle.close();
    handle = null;
    try { await fs.link(temporary, file); }
    catch (error) { if (error.code === 'EEXIST') return { recorded: false, reason: 'duplicate' }; throw error; }
    return { recorded: true, id: value.id };
  } finally {
    await handle?.close();
    try { await fs.unlink(temporary); } catch { /* Stale temporary receipts are ignored by reports. */ }
  }
}

function emptyAggregate() {
  return { calls: 0, failures: 0, retries: 0, elapsedMs: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, cachedInputTokens: 0, cacheCreationInputTokens: 0, cacheEligibleInputTokens: 0, cacheReports: 0, cacheHitRate: null, tokenReports: 0 };
}

function add(aggregate, record) {
  aggregate.calls++;
  if (!record.ok) aggregate.failures++;
  if (record.attempt > 1) aggregate.retries++;
  if (record.durationMs !== null) aggregate.elapsedMs += record.durationMs;
  const input = safeCount(record.usage.inputTokens), output = safeCount(record.usage.outputTokens);
  const sum = (current, value) => current === null ? null : safeCount(current + value);
  if (input !== null) aggregate.inputTokens = sum(aggregate.inputTokens, input);
  if (output !== null) aggregate.outputTokens = sum(aggregate.outputTokens, output);
  if (input !== null || output !== null) {
    aggregate.totalTokens = sum(aggregate.totalTokens, safeCount(record.usage.totalTokens) ?? (input || 0) + (output || 0));
    aggregate.tokenReports++;
  }
  const cached=safeCount(record.usage.cachedInputTokens),created=safeCount(record.usage.cacheCreationInputTokens);
  if(cached!==null){aggregate.cachedInputTokens=sum(aggregate.cachedInputTokens,cached);if(input!==null){aggregate.cacheEligibleInputTokens=sum(aggregate.cacheEligibleInputTokens,input);aggregate.cacheReports++;}}
  if(created!==null)aggregate.cacheCreationInputTokens=sum(aggregate.cacheCreationInputTokens,created);
}

async function report(root, { since = 0, until = Date.now(), modelId = null, maxRecords = MAX_RECORDS, prices = {} } = {}) {
  if (!Number.isSafeInteger(since) || since < 0 || !Number.isSafeInteger(until) || until < since) throw Error('Usage report time bounds are invalid.');
  if (!Number.isSafeInteger(maxRecords) || maxRecords < 1 || maxRecords > MAX_RECORDS) throw Error('maxRecords must be 1..50000.');
  prices=normalizePrices(prices);
  const { base, directory } = await ledgerDirectory(root);
  const filenames = [];
  let recordCount = 0;
  const handle = await fs.opendir(directory);
  for await (const entry of handle) {
    if (!entry.isFile() || !/^\d{13}-[0-9a-f]{64}\.json$/.test(entry.name)) continue;
    recordCount++;
    filenames.push(entry.name);
    if (filenames.length > maxRecords * 2) { filenames.sort(); filenames.splice(0, filenames.length - maxRecords); }
  }
  filenames.sort();
  if (filenames.length > maxRecords) filenames.splice(0, filenames.length - maxRecords);
  const totals = emptyAggregate(), byModel = new Map(), costs = new Map(), unpricedModels = new Set(), cacheReceipts = [];
  let invalidRecords = 0;
  for (const filename of filenames) {
    let value;
    try {
      const stat = await fs.lstat(path.join(directory, filename));
      if (!stat.isFile() || stat.size > 8192) { invalidRecords++; continue; }
      value = JSON.parse(await fs.readFile(path.join(directory, filename), 'utf8'));
    } catch { invalidRecords++; continue; }
    const usage = Usage.normalize(value?.usage);
    if (value?.format !== FORMAT || !Number.isSafeInteger(value.at) || value.at < since || value.at > until || modelId && value.modelId !== modelId || typeof value.modelId !== 'string' || value.modelId.length > 256 || typeof value.role !== 'string' || value.role.length > 64 || typeof value.ok !== 'boolean' || !Number.isSafeInteger(value.attempt) || value.attempt < 1 || !usage || value.id !== filename.slice(14, -5)) {
      invalidRecords++;
      continue;
    }
    value.usage = usage;
    add(totals, value);
    if (safeCount(usage.inputTokens) !== null && safeCount(usage.cachedInputTokens) !== null) cacheReceipts.push({ modelId: value.modelId, at: value.at, inputTokens: usage.inputTokens, cachedInputTokens: usage.cachedInputTokens });
    const rate = prices?.[value.modelId];
    if (rate && Number.isFinite(rate.inputPerMillion) && Number.isFinite(rate.outputPerMillion) && typeof rate.currency === 'string') {
      const inputTokens=safeCount(usage.inputTokens), outputTokens=safeCount(usage.outputTokens);
      if(inputTokens===null||outputTokens===null)unpricedModels.add(value.modelId);
      else { const cached=Math.min(inputTokens,safeCount(usage.cachedInputTokens)??0),created=Math.min(inputTokens-cached,safeCount(usage.cacheCreationInputTokens)??0),plain=inputTokens-cached-created;const amount=(plain*rate.inputPerMillion+cached*(rate.cachedInputPerMillion??rate.inputPerMillion)+created*(rate.cacheCreationInputPerMillion??rate.inputPerMillion)+outputTokens*rate.outputPerMillion)/1_000_000; costs.set(rate.currency,(costs.get(rate.currency)||0)+amount); }
    } else unpricedModels.add(value.modelId);
    const key = value.modelId + '\0' + value.role;
    if (!byModel.has(key)) byModel.set(key, { modelId: value.modelId, role: value.role, ...emptyAggregate() });
    add(byModel.get(key), value);
  }
  const finalize=aggregate=>({...aggregate,cacheHitRate:aggregate.cacheEligibleInputTokens>0?aggregate.cachedInputTokens/aggregate.cacheEligibleInputTokens:null});
  return {
    format: FORMAT,
    tenant: crypto.createHash('sha256').update(base).digest('hex').slice(0, 24),
    since, until, truncated: recordCount > filenames.length,
    estimatedCostByCurrency: [...costs].map(([currency,amount])=>({currency,amount})), unpricedModels:[...unpricedModels].sort(),
    note: 'Estimated from provider-reported tokens and caller-supplied per-million-token rates. Optional cache rates apply only to provider-reported cache token counts; missing counts use the base input rate. Provider billing rules, taxes and other charges may differ.',
    totals:finalize(totals), byModel: [...byModel.values()].map(item=>({...item,...finalize(item)})).sort((a, b) => a.modelId.localeCompare(b.modelId) || a.role.localeCompare(b.role)),
    cacheDiagnostics: CacheDiagnostics.analyzePromptCache(cacheReceipts, { until }),
    invalidRecords,
  };
}

module.exports = { FORMAT, MAX_RECORDS, record, report };
