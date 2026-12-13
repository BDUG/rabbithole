//! Provider-reported prompt cache trend diagnostics; prompt text is not inspected.
use crate::Result;
use serde_json::{json, Value};
use std::collections::BTreeMap;

pub const FORMAT: &str = "codingagentlib/prompt-cache-diagnostics-v1";
pub const DAY_MS: u64 = 24 * 60 * 60 * 1000;
pub const DEFAULT_WINDOW_MS: u64 = 7 * DAY_MS;
pub const DEFAULT_MIN_ELIGIBLE_TOKENS: u64 = 1000;
pub const DEFAULT_MIN_PRIOR_HIT_RATE: f64 = 0.5;
pub const DEFAULT_MIN_DROP: f64 = 0.3;
const MAX_SAFE: u64 = 9_007_199_254_740_991;

#[derive(Default)]
struct Counts {
    calls: u64,
    input: u64,
    cached: u64,
}

pub fn analyze_prompt_cache(
    records: &[Value],
    until: u64,
    window_ms: u64,
    min_eligible_tokens: u64,
    min_prior_hit_rate: f64,
    min_drop: f64,
) -> Result<Value> {
    if records.len() > 50_000 || until > MAX_SAFE {
        return Err(
            "Prompt cache diagnostics requires at most 50,000 receipts and safe-integer timestamps"
                .into(),
        );
    }
    if !(60 * 60 * 1000..=90 * DAY_MS).contains(&window_ms)
        || min_eligible_tokens == 0
        || min_eligible_tokens > 1_000_000_000
        || !min_prior_hit_rate.is_finite()
        || !(0.0..=1.0).contains(&min_prior_hit_rate)
        || !min_drop.is_finite()
        || !(f64::MIN_POSITIVE..=1.0).contains(&min_drop)
    {
        return Err("Invalid prompt cache diagnostic thresholds or time window".into());
    }
    let mut grouped: BTreeMap<String, (Counts, Counts)> = BTreeMap::new();
    let mut ignored = 0u64;
    for receipt in records {
        let model_id = receipt["modelId"].as_str();
        let at = receipt["at"].as_u64();
        let input = receipt["inputTokens"].as_u64();
        let cached = receipt["cachedInputTokens"].as_u64();
        let valid = model_id.is_some_and(|id| !id.trim().is_empty() && id.len() <= 256)
            && at.is_some_and(|v| v <= MAX_SAFE)
            && input.is_some_and(|v| v <= MAX_SAFE)
            && cached.is_some_and(|v| v <= MAX_SAFE)
            && cached
                .zip(input)
                .is_some_and(|(cache, total)| cache <= total);
        if !valid {
            ignored += 1;
            continue;
        }
        let model_id = model_id.unwrap().to_string();
        let at = at.unwrap();
        let recent = at >= until.saturating_sub(window_ms) && at <= until;
        let baseline = at >= until.saturating_sub(window_ms.saturating_mul(2))
            && at < until.saturating_sub(window_ms);
        if !recent && !baseline {
            continue;
        }
        let entry = grouped.entry(model_id).or_default();
        let bucket = if recent { &mut entry.1 } else { &mut entry.0 };
        bucket.calls = bucket.calls.saturating_add(1);
        bucket.input = bucket.input.saturating_add(input.unwrap()).min(MAX_SAFE);
        bucket.cached = bucket.cached.saturating_add(cached.unwrap()).min(MAX_SAFE);
    }
    let mut models = Vec::new();
    let mut possible = Vec::new();
    for (model_id, (baseline, recent)) in grouped {
        let baseline_rate =
            (baseline.input > 0).then(|| baseline.cached as f64 / baseline.input as f64);
        let recent_rate = (recent.input > 0).then(|| recent.cached as f64 / recent.input as f64);
        let drop = baseline_rate.zip(recent_rate).map(|(old, new)| old - new);
        let status = if baseline.input < min_eligible_tokens || recent.input < min_eligible_tokens {
            "insufficient_data"
        } else if baseline_rate.unwrap_or(0.0) < min_prior_hit_rate {
            "not_established"
        } else if drop.unwrap_or(0.0) >= min_drop {
            possible.push(model_id.clone());
            "possible_collapse"
        } else {
            "stable"
        };
        models.push(json!({
            "modelId":model_id,"status":status,
            "baseline":{"calls":baseline.calls,"inputTokens":baseline.input,"cachedInputTokens":baseline.cached,"hitRate":baseline_rate},
            "recent":{"calls":recent.calls,"inputTokens":recent.input,"cachedInputTokens":recent.cached,"hitRate":recent_rate},"drop":drop
        }));
    }
    Ok(json!({
        "format":FORMAT,"until":until,"windowMs":window_ms,
        "baselineStart":until.saturating_sub(window_ms.saturating_mul(2)),"recentStart":until.saturating_sub(window_ms),
        "thresholds":{"minEligibleTokens":min_eligible_tokens,"minPriorHitRate":min_prior_hit_rate,"minDrop":min_drop},
        "models":models,"possibleCollapses":possible,"ignoredRecords":ignored,
        "note":"Possible cache collapse is a provider-usage signal, not a causal diagnosis. It compares reported cached-input tokens only; missing cache counts are excluded and never treated as zero."
    }))
}

pub fn analyze_prompt_cache_default(records: &[Value], until: u64) -> Result<Value> {
    analyze_prompt_cache(
        records,
        until,
        DEFAULT_WINDOW_MS,
        DEFAULT_MIN_ELIGIBLE_TOKENS,
        DEFAULT_MIN_PRIOR_HIT_RATE,
        DEFAULT_MIN_DROP,
    )
}

pub fn analyze_prompt_cache_now(records: &[Value]) -> Result<Value> {
    let until = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis()
        .min(u64::MAX as u128) as u64;
    analyze_prompt_cache_default(records, until)
}
