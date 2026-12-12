import type {JudgeMode, JudgeErrorPolicy} from './result-judge';
import { ToolDefinition } from './core';

export const SCRIPT_TOOL_NAMES: readonly string[];
export const PROGRAM_TOOL_NAMES: readonly string[];

export interface LocalRuntimeOptions {
  workspace: string;
  commands?: string[];
  python?: string;
  pythonPath?: string;
  env?: Record<string, string | undefined>;
  exclusiveWorkspace?: boolean;
  toolLibrary?: string | null;
}

export interface CoreToolsOptions {
  sessionId?: string | null;
  allowEdits?: boolean;
  allowCommands?: boolean;
  names?: string[] | null;
  includeBrowser?: boolean;
}

export interface LocalRunOptions extends Record<string, unknown> {
  goal?: string;
  model: (request: Record<string, any>, signal?: AbortSignal) => unknown | Promise<unknown>;
  resultJudge?: ((request: Record<string, unknown>, signal?: AbortSignal) => unknown | Promise<unknown>) | null;
  judgeMode?: JudgeMode | 'auto';
  maxJudgeRetries?: number;
  judgeOnError?: JudgeErrorPolicy;
  judgePrecheck?: boolean;
}

export class LocalRuntime {
  constructor(options?: LocalRuntimeOptions);
  dispatch(params: Record<string, unknown>): Promise<any>;
  pythonEnv(action?: string, params?: Record<string, unknown>): Promise<any>;
  scriptLibrary(action?: string, params?: Record<string, unknown>): Promise<any>;
  toolLibrary(action?: string, params?: Record<string, unknown>): Promise<any>;
  agentMemory(action?: string, params?: Record<string, unknown>): Promise<any>;
  memorySuite(action?: string, params?: Record<string, unknown>): Promise<any>;
  coreTools(options?: CoreToolsOptions): Promise<ToolDefinition[]>;
  scriptTools(options?: CoreToolsOptions): Promise<ToolDefinition[]>;
  programTools(options?: CoreToolsOptions): Promise<ToolDefinition[]>;
  run(options?: LocalRunOptions): Promise<any>;
  close(): Promise<void>;
}
