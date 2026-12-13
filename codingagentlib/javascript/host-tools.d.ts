export const FORMAT: 'codingagentlib/host-tool-adapter-v1';
export const MAX_TOOLS: 16;
export const MAX_ARGUMENT_BYTES: 65536;
export const MAX_RESULT_BYTES: 65536;
export interface HostToolDefinition {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  permission: 'read' | 'edits' | 'commands';
  version?: 1;
  purposeGroup?: string;
}
export interface HostToolAdapter {
  readonly format: typeof FORMAT;
  readonly id: string;
  readonly definitions: readonly HostToolDefinition[];
  execute(name: string, args: Record<string, unknown>, context?: HostToolExecutionContext): Promise<unknown>;
  coreTools(): Array<HostToolDefinition & { execute(args: Record<string, unknown>, context: HostToolExecutionContext): Promise<unknown> }>;
  close(): Promise<void>;
}
export interface HostToolExecutionContext {
  workspace?: string;
  sessionId?: string;
  callId?: string;
  step?: number;
  context?: unknown;
  signal?: AbortSignal;
  permissions: { allowEdits: boolean; allowCommands: boolean };
}
export function createHostToolAdapter(options: {
  id: string;
  tools: HostToolDefinition[];
  execute(name: string, args: Record<string, unknown>, context: HostToolExecutionContext): unknown | Promise<unknown>;
  dispose?(context: { adapterId: string }): void | Promise<void>;
}): HostToolAdapter;
