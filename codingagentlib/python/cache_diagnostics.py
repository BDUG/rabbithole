"""Provider-reported prompt cache trend diagnostics; no prompt text is read."""
import time

FORMAT = 'codingagentlib/prompt-cache-diagnostics-v1'
DAY_MS = 24 * 60 * 60 * 1000
MAX_SAFE = 9_007_199_254_740_991


def _count(value):
    return value if type(value) is int and 0 <= value <= MAX_SAFE else None


def analyze_prompt_cache(records, *, until=None, window_ms=7 * DAY_MS, min_eligible_tokens=1000, min_prior_hit_rate=0.5, min_drop=0.3):
    if until is None:
        until = time.time_ns() // 1_000_000
    if not isinstance(records, (list, tuple)) or len(records) > 50_000:
        raise ValueError('Prompt cache diagnostics requires at most 50,000 receipts')
    if type(until) is not int or not 0 <= until <= MAX_SAFE or type(window_ms) is not int or not 60 * 60 * 1000 <= window_ms <= 90 * DAY_MS:
        raise ValueError('Invalid prompt cache diagnostic time window')
    if type(min_eligible_tokens) is not int or not 1 <= min_eligible_tokens <= 1_000_000_000 or type(min_prior_hit_rate) not in (int, float) or not 0 <= min_prior_hit_rate <= 1 or type(min_drop) not in (int, float) or not 0 < min_drop <= 1:
        raise ValueError('Invalid prompt cache diagnostic thresholds')
    baseline_start = max(0, until - 2 * window_ms)
    recent_start = max(0, until - window_ms)
    grouped = {}
    ignored = 0
    for receipt in records:
        if not isinstance(receipt, dict):
            ignored += 1
            continue
        model_id, at = receipt.get('modelId'), receipt.get('at')
        input_tokens, cached_tokens = _count(receipt.get('inputTokens')), _count(receipt.get('cachedInputTokens'))
        if not isinstance(model_id, str) or not model_id.strip() or len(model_id) > 256 or type(at) is not int or not 0 <= at <= MAX_SAFE or input_tokens is None or cached_tokens is None or cached_tokens > input_tokens:
            ignored += 1
            continue
        recent = recent_start <= at <= until
        baseline = baseline_start <= at < recent_start
        if not recent and not baseline:
            continue
        if model_id not in grouped:
            grouped[model_id] = {key: {'calls': 0, 'inputTokens': 0, 'cachedInputTokens': 0} for key in ('baseline', 'recent')}
        bucket = grouped[model_id]['recent' if recent else 'baseline']
        bucket['calls'] += 1
        bucket['inputTokens'] = min(MAX_SAFE, bucket['inputTokens'] + input_tokens)
        bucket['cachedInputTokens'] = min(MAX_SAFE, bucket['cachedInputTokens'] + cached_tokens)
    models = []
    for model_id, stats in sorted(grouped.items()):
        baseline = stats['baseline']
        recent = stats['recent']
        baseline_rate = baseline['cachedInputTokens'] / baseline['inputTokens'] if baseline['inputTokens'] else None
        recent_rate = recent['cachedInputTokens'] / recent['inputTokens'] if recent['inputTokens'] else None
        drop = baseline_rate - recent_rate if baseline_rate is not None and recent_rate is not None else None
        status = 'insufficient_data'
        if baseline['inputTokens'] >= min_eligible_tokens and recent['inputTokens'] >= min_eligible_tokens:
            status = 'not_established' if baseline_rate < min_prior_hit_rate else 'possible_collapse' if drop >= min_drop else 'stable'
        models.append({'modelId': model_id, 'status': status, 'baseline': {**baseline, 'hitRate': baseline_rate}, 'recent': {**recent, 'hitRate': recent_rate}, 'drop': drop})
    return {
        'format': FORMAT, 'until': until, 'windowMs': window_ms,
        'baselineStart': baseline_start, 'recentStart': recent_start,
        'thresholds': {'minEligibleTokens': min_eligible_tokens, 'minPriorHitRate': min_prior_hit_rate, 'minDrop': min_drop},
        'models': models, 'possibleCollapses': [item['modelId'] for item in models if item['status'] == 'possible_collapse'],
        'ignoredRecords': ignored,
        'note': 'Possible cache collapse is a provider-usage signal, not a causal diagnosis. It compares reported cached-input tokens only; missing cache counts are excluded and never treated as zero.',
    }
