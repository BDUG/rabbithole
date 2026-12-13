export const FORMAT: 'codingagentlib/prompt-cache-diagnostics-v1';
export interface PromptCacheReceipt { modelId: string; at: number; inputTokens: number; cachedInputTokens: number }
export interface PromptCacheModelDiagnostic {
  modelId: string;
  status: 'insufficient_data' | 'not_established' | 'possible_collapse' | 'stable';
  baseline: { calls: number; inputTokens: number; cachedInputTokens: number; hitRate: number | null };
  recent: { calls: number; inputTokens: number; cachedInputTokens: number; hitRate: number | null };
  drop: number | null;
}
export interface PromptCacheDiagnostics {
  format: typeof FORMAT;
  until: number;
  windowMs: number;
  baselineStart: number;
  recentStart: number;
  thresholds: { minEligibleTokens: number; minPriorHitRate: number; minDrop: number };
  models: PromptCacheModelDiagnostic[];
  possibleCollapses: string[];
  ignoredRecords: number;
  note: string;
}
export function analyzePromptCache(
  records: PromptCacheReceipt[],
  options?: { until?: number; windowMs?: number; minEligibleTokens?: number; minPriorHitRate?: number; minDrop?: number }
): PromptCacheDiagnostics;
