export const presets: {
  aggressive: { target: number; field: number; recent: number; items: number };
  balanced: { target: number; field: number; recent: number; items: number };
};

export function pack(
  request: Record<string, unknown>,
  options?: { mode?: 'off' | 'balanced' | 'aggressive'; snapshot?: string | null }
): {
  payload: Record<string, unknown>;
  stats: {
    mode: string;
    beforeCharacters: number;
    afterCharacters: number;
    savedPercent: number;
    estimatedTokens: number;
    targetCharacters?: number;
    overTarget: boolean;
  };
};

export function recoverMissing<T extends Record<string, unknown>>(
  observation: T,
  options?: {
    context?: unknown;
    snapshot?: string;
    archive?: (context: unknown, signal?: AbortSignal) => Promise<{ snapshot: string; [key: string]: unknown }>;
    signal?: AbortSignal;
  }
): Promise<T & { contextArchive?: unknown; contextRestored?: boolean }>;

export function recoverRead<T extends Record<string, unknown>>(
  observation: T,
  options?: {
    context?: unknown;
    snapshot?: string;
    archive?: (context: unknown, signal?: AbortSignal) => Promise<{ snapshot: string; [key: string]: unknown }>;
    retry?: (signal?: AbortSignal) => Record<string, unknown> | Promise<Record<string, unknown>>;
    signal?: AbortSignal;
  }
): Promise<Record<string, unknown>>;

export function compressConversation<T extends { kind: string; value?: Record<string, unknown> }>(
  events?: T[],
  options?: { keepRecent?: number; maxSummaryItems?: number }
): {
  events: T[];
  summary: null | {
    format: 'suite-conversation-summary/v1';
    compactedEvents: number;
    keptRecentEvents: number;
    followUps: string[];
    filesChanged: string[];
    commandsRun: Array<Record<string, unknown>>;
    failures: Array<Record<string, unknown>>;
    note: string;
  };
  stats: {
    originalEvents: number;
    keptEvents: number;
    compactedEvents: number;
    originalChars: number;
    compressedChars: number;
    savedPercent: number;
  };
};
