export type ActionCheck = {
  op: 'equals' | 'contains' | 'exists';
  path: string;
  value: unknown;
  label?: string;
};

export function jsonValue(value: unknown): boolean;
export function validate(checks?: ActionCheck[]): ActionCheck[];
export function history(events?: Array<{ kind: string; value?: Record<string, unknown> }>): {
  passed: boolean | null;
  unresolved: Array<{ id?: string; tool?: string; passed: false }>;
};
