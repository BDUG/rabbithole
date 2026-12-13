export interface StreamLoopFinding {
  format: 'codingagentlib/stream-loop-guard/v1';
  periodTokens: number;
  repetitions: number;
  pattern: string[];
}
export class StreamLoopGuard {
  push(chunk: string): StreamLoopFinding | null;
  finish(): StreamLoopFinding | null;
}
export const FORMAT: StreamLoopFinding['format'];
