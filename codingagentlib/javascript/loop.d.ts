export type AgentAction = {
  tool: string;
  args: Record<string, unknown>;
  checks?: Array<Record<string, unknown>>;
  taskId?: string;
};

export type AgentPlan = {
  sessionId: string;
  step: number;
  status: 'act' | 'ask' | 'done';
  plan: string;
  action: AgentAction | null;
  question?: string;
  summary?: string;
  outcome?: 'complete' | 'partial' | 'blocked';
  verification?: string[];
  tasks?: Array<Record<string, unknown>>;
  expectation?: string;
  reflection?: { observation: string; adjustment: string; evidenceIds?: string[] };
};

export type AgentEvent = { kind: string; index?: number; value: Record<string, unknown> };
export type AgentState = {
  id: string;
  goal: string;
  step?: number;
  events: AgentEvent[];
  tools?: Array<{ name: string; [key: string]: unknown }>;
  permissions?: Record<string, unknown>;
  tasks?: Array<Record<string, unknown>>;
  acceptanceRules?: Array<Record<string, unknown>>;
  [key: string]: unknown;
};

export type RunOptions = {
  model: (request: Record<string, unknown>, signal?: AbortSignal) =>
    | AgentPlan
    | string
    | { partialPaging: true; text: string; [key: string]: unknown }
    | AsyncIterable<string>
    | Promise<AgentPlan | string | { partialPaging: true; text: string; [key: string]: unknown } | AsyncIterable<string>>;
  act: (action: AgentAction, details: { callId: string; userRevision: number; signal?: AbortSignal }) => unknown | Promise<unknown>;
  record: (plan: AgentPlan) => unknown | Promise<unknown>;
  finish: (plan: AgentPlan, details: { userRevision: number; signal?: AbortSignal }) => unknown | Promise<unknown>;
  sync?: (signal?: AbortSignal) => unknown | Promise<unknown>;
  recover?: (action: AgentAction, details: { callId: string; error: unknown; signal?: AbortSignal }) => unknown | Promise<unknown>;
  reserveTurn?: (details: { userRevision: number; signal?: AbortSignal }) => unknown | Promise<unknown>;
  feedback?: (details: Record<string, unknown>, signal?: AbortSignal) => unknown | Promise<unknown>;
  recall?: (request: { goal: string; events: AgentEvent[]; signal?: AbortSignal }) => unknown | Promise<unknown>;
  recallSkills?: (request: { goal: string; events: AgentEvent[]; signal?: AbortSignal }) => unknown | Promise<unknown>;
  recallWorkflows?: (request: { goal: string; events: AgentEvent[]; signal?: AbortSignal }) => unknown | Promise<unknown>;
  decisionModel?: ((request: Record<string, unknown>, signal?: AbortSignal) => unknown | Promise<unknown>) | null;
  decisionMode?: 'off' | 'assist' | 'gate' | 'auto';
  resultJudge?: ((request: Record<string, unknown>, signal?: AbortSignal) => unknown | Promise<unknown>) | null;
  judgeMode?: 'off' | 'auto' | 'strict';
  maxJudgeRetries?: number;
  judgeOnError?: 'fail' | 'continue';
  judgePrecheck?: boolean;
  onUpdate?: (event: Record<string, unknown>) => void;
  onTrace?: (event: Record<string, unknown>) => void;
  onPause?: (details: Record<string, unknown>) => unknown | Promise<unknown>;
  review?: (plan: AgentPlan, details: { userRevision: number; signal?: AbortSignal }) => unknown | Promise<unknown>;
  shouldPause?: () => boolean;
  signal?: AbortSignal;
  batch?: number;
  toolDiscovery?: boolean;
  limits?: { maxToolCalls?: number; maxActiveMs?: number };
  now?: () => number;
};

export type RunResult =
  | { status: 'complete'; outcome: 'complete' | 'partial' | 'blocked'; summary: string; verification: string[]; state: AgentState; [key: string]: unknown }
  | { status: 'waiting'; question?: string; reason?: string; state: AgentState; [key: string]: unknown };

export function parse(text: string): AgentPlan;
export function validate(value: unknown, sessionId: string, step: number, tools: Array<{ name: string }>): AgentPlan;
export function run(state: AgentState, options: RunOptions): Promise<RunResult>;
export function identityDetails(value: unknown, sessionId: string, step: number): Record<string, unknown>;
export function responseRecovery(events: AgentEvent[], sessionId: string): Record<string, unknown> | null;
export function completionIssue(state: AgentState, plan: AgentPlan): string | null;
export function workingBrief(state: AgentState): Record<string, unknown>;
export function evidence(events: AgentEvent[]): Record<string, unknown>;
export function evidenceSummary(events: AgentEvent[]): Record<string, unknown>;
export function failureRecords(events: AgentEvent[]): Record<string, unknown>;
export function failureRecovery(events?: AgentEvent[]): Record<string, unknown> | null;
export function followUpEvidence(state: AgentState): Record<string, unknown>;
export function revision(events?: AgentEvent[]): number;
export function stalled(events: AgentEvent[], action: AgentAction): boolean;
export function repetition(events: AgentEvent[], action: AgentAction): { period: number; repetitions: number } | null;
export function assess(events?: AgentEvent[]): Record<string, unknown>;
export function failureBudget(events: AgentEvent[], action: AgentAction): Record<string, unknown>;
