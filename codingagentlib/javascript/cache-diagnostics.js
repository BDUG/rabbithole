'use strict';

const FORMAT = 'codingagentlib/prompt-cache-diagnostics-v1';
const DAY = 24 * 60 * 60 * 1000;
const count = value => Number.isSafeInteger(value) && value >= 0 ? value : null;

function analyzePromptCache(records, { until = Date.now(), windowMs = 7 * DAY, minEligibleTokens = 1000, minPriorHitRate = 0.5, minDrop = 0.3 } = {}) {
  if (!Array.isArray(records) || records.length > 50_000) throw Error('Prompt cache diagnostics requires at most 50,000 receipts');
  if (!Number.isSafeInteger(until) || until < 0 || !Number.isSafeInteger(windowMs) || windowMs < 60 * 60 * 1000 || windowMs > 90 * DAY) throw Error('Invalid prompt cache diagnostic time window');
  if (!Number.isSafeInteger(minEligibleTokens) || minEligibleTokens < 1 || minEligibleTokens > 1_000_000_000 || !Number.isFinite(minPriorHitRate) || minPriorHitRate < 0 || minPriorHitRate > 1 || !Number.isFinite(minDrop) || minDrop <= 0 || minDrop > 1) throw Error('Invalid prompt cache diagnostic thresholds');
  const baselineStart = Math.max(0, until - 2 * windowMs);
  const recentStart = Math.max(0, until - windowMs);
  const grouped = new Map(); let ignoredRecords = 0;
  for (const receipt of records) {
    const modelId = receipt?.modelId, at = receipt?.at;
    const inputTokens = count(receipt?.inputTokens), cachedInputTokens = count(receipt?.cachedInputTokens);
    if (typeof modelId !== 'string' || !modelId.trim() || modelId.length > 256 || !Number.isSafeInteger(at) || at < 0 || inputTokens === null || cachedInputTokens === null || cachedInputTokens > inputTokens) { ignoredRecords++; continue; }
    const recent = at >= recentStart && at <= until;
    const baseline = at >= baselineStart && at < recentStart;
    if (!recent && !baseline) continue;
    if (!grouped.has(modelId)) grouped.set(modelId, { baseline: { calls: 0, inputTokens: 0, cachedInputTokens: 0 }, recent: { calls: 0, inputTokens: 0, cachedInputTokens: 0 } });
    const bucket = grouped.get(modelId)[recent ? 'recent' : 'baseline'];
    bucket.calls++;
    bucket.inputTokens = count(bucket.inputTokens + inputTokens) ?? Number.MAX_SAFE_INTEGER;
    bucket.cachedInputTokens = count(bucket.cachedInputTokens + cachedInputTokens) ?? Number.MAX_SAFE_INTEGER;
  }
  const models = [...grouped].map(([modelId, stats]) => {
    const baselineRate = stats.baseline.inputTokens ? stats.baseline.cachedInputTokens / stats.baseline.inputTokens : null;
    const recentRate = stats.recent.inputTokens ? stats.recent.cachedInputTokens / stats.recent.inputTokens : null;
    const drop = baselineRate === null || recentRate === null ? null : baselineRate - recentRate;
    let status = 'insufficient_data';
    if (stats.baseline.inputTokens >= minEligibleTokens && stats.recent.inputTokens >= minEligibleTokens) {
      status = baselineRate < minPriorHitRate ? 'not_established' : drop >= minDrop ? 'possible_collapse' : 'stable';
    }
    return { modelId, status, baseline: { ...stats.baseline, hitRate: baselineRate }, recent: { ...stats.recent, hitRate: recentRate }, drop };
  }).sort((a, b) => a.modelId.localeCompare(b.modelId));
  return {
    format: FORMAT,
    until,
    windowMs,
    baselineStart,
    recentStart,
    thresholds: { minEligibleTokens, minPriorHitRate, minDrop },
    models,
    possibleCollapses: models.filter(item => item.status === 'possible_collapse').map(item => item.modelId),
    ignoredRecords,
    note: 'Possible cache collapse is a provider-usage signal, not a causal diagnosis. It compares reported cached-input tokens only; missing cache counts are excluded and never treated as zero.',
  };
}

module.exports = { FORMAT, analyzePromptCache };
