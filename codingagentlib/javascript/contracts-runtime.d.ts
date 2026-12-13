import type {
  AgentError,
  AgentEvent,
  ModelRequest,
  ModelResponse,
  ToolDefinition,
  ToolResult,
} from './contracts';

export const protocol: 'codingagentlib/sdk-v1';
export const schemas: {
  AgentError: Record<string, unknown>;
  ToolDefinition: Record<string, unknown>;
  ModelResponse: Record<string, unknown>;
  AgentEvent: Record<string, unknown>;
  ToolResult: Record<string, unknown>;
  ModelRequest: Record<string, unknown>;
};

type ContractMap = {
  AgentError: AgentError;
  AgentEvent: AgentEvent;
  ModelRequest: ModelRequest;
  ModelResponse: ModelResponse;
  ToolDefinition: ToolDefinition;
  ToolResult: ToolResult;
};

export function checkSchema(schema: Record<string, unknown>): true;
export function validate<T>(
  schema: Record<string, unknown>,
  value: T,
  path?: string,
  depth?: number
): T;
export function contract<K extends keyof ContractMap>(
  name: K,
  value: ContractMap[K]
): ContractMap[K];
