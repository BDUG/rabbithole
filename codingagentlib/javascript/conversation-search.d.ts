export type ConversationSearchHit = {
  source: 'event' | 'agentEvent' | 'message';
  index: number;
  id: string | null;
  kind: string;
  score: number;
  preview: string;
};
export type ConversationSource = Array<Record<string, unknown>> | {
  events?: Array<Record<string, unknown>>;
  agentEvents?: Array<Record<string, unknown>>;
  messages?: Array<Record<string, unknown>>;
};
export function searchConversation(
  source: ConversationSource,
  query: string,
  options?: { limit?: number; k1?: number; b?: number }
): ConversationSearchHit[];
