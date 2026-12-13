export interface ToolDefinition {
  name: string;
  [key: string]: unknown;
}

export interface ToolRoutingState {
  tools: ToolDefinition[];
  events?: Array<{ kind: string; value?: { status?: string; text?: string; [key: string]: unknown } }>;
  goal?: string;
  acceptanceRules?: Array<{ tool?: string; [key: string]: unknown }>;
}

export interface ToolRoutingMetadata {
  format: 'codingagentlib/tool-discovery-v1';
  mode: 'off' | 'runtime-unavailable' | 'full' | 'progressive';
  totalTools: number;
  advertisedTools: number;
  target: number;
  overTarget: boolean;
  fullSchemaCharacters: number;
  advertisedSchemaCharacters: number;
  directory: Array<{ id?: string; family?: string; label?: string; count: number }>;
  note: string;
}

export function select(
  state: ToolRoutingState,
  options?: { enabled?: boolean; target?: number }
): { tools: ToolDefinition[]; metadata: ToolRoutingMetadata };
