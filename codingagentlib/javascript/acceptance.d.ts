import type { ActionCheck } from './checks';

export type AcceptanceRule = {
  id: string;
  title: string;
  tool: string;
  match?: ActionCheck[];
  checks: ActionCheck[];
  afterEdits?: boolean;
};

export type NormalizedAcceptanceRule = Omit<AcceptanceRule, 'match' | 'afterEdits'> & {
  match: ActionCheck[];
  afterEdits: boolean;
};

export type AcceptanceResult = {
  passed: boolean;
  results: Array<{
    id: string;
    title: string;
    tool: string;
    status: 'pending' | 'stale' | 'failed' | 'passed';
    passed: boolean;
    callId: string | null;
  }>;
  note: string;
};

export function validate(rules?: AcceptanceRule[] | null): NormalizedAcceptanceRule[];
export function evaluate(
  rules?: AcceptanceRule[] | null,
  events?: Array<{ kind: string; value?: Record<string, unknown> }>
): AcceptanceResult;
