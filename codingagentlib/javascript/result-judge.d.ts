export type JudgeMode = 'off' | 'complete' | 'strict';
export type JudgeVerdict = 'pass' | 'revise' | 'fail';
export type JudgeErrorPolicy = 'allow' | 'fail';

export interface ResultJudgment {
  format: 'codingagentlib/result-judgment-v1';
  verdict: JudgeVerdict;
  score: number;
  summary: string;
  criteria: Array<{ name: string; passed: boolean; detail?: string }>;
  issues: Array<{ severity: 'error' | 'warning' | 'info'; message: string; path?: string; suggestion?: string }>;
  repairInstructions: string;
  source: 'model' | 'deterministic_precheck' | 'fallback_on_error';
  durationMs?: number;
  cached?: boolean;
  error?: string;
}

export function resolveJudgeMode(resultJudge?: ((req: Record<string, unknown>, signal?: AbortSignal) => unknown) | null, mode?: JudgeMode | 'auto'): JudgeMode;
export function deterministicPrecheck(request: Record<string, unknown>, candidate: Record<string, unknown>): ResultJudgment | null;
export function stateFingerprint(request: Record<string, unknown>, candidate: Record<string, unknown>): string;
export function buildJudgeRequest(request: Record<string, unknown>, candidate?: Record<string, unknown> | null): Record<string, unknown>;
export function normalizeJudgment(raw: unknown, source?: ResultJudgment['source']): ResultJudgment;
export function evaluateResult(
  resultJudge: (req: Record<string, unknown>, signal?: AbortSignal) => unknown,
  request: Record<string, unknown>,
  candidate: Record<string, unknown>,
  options?: { cache?: Map<string, ResultJudgment> | null; precheck?: boolean; onError?: JudgeErrorPolicy; signal?: AbortSignal },
): Promise<ResultJudgment>;
