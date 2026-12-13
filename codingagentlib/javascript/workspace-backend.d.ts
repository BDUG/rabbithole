export const FORMAT: 'codingagentlib/workspace-backend-v1';
export const MAX_BYTES: number;
export const MAX_OUTPUT: number;
export interface WorkspaceCommand {requestId:string;argv:string[];cwd?:string;stdin?:string;env?:Record<string,string>;timeoutMs?:number;maxOutputBytes?:number}
export interface WorkspaceReceipt {format:typeof FORMAT;requestId:string;status:'completed'|'cancelled'|'timed_out';exitCode:number;stdout:string;stderr:string;durationMs:number}
export interface WorkspaceBackend {readonly format:typeof FORMAT;readonly backendId:string;prepare(options:{workspaceId:string;revision?:string|null;signal?:AbortSignal}):Promise<{format:typeof FORMAT;backendId:string;status:'ready'}>;run(request:WorkspaceCommand,options?:{signal?:AbortSignal}):Promise<WorkspaceReceipt>;dispose():Promise<void>}
export function normalizeRequest(value:unknown):WorkspaceCommand;
export function validateReceipt(value:unknown,request:WorkspaceCommand):WorkspaceReceipt;
export function createWorkspaceBackend(options:{backendId:string;prepare:(request:{format:typeof FORMAT;backendId:string;workspaceId:string;revision:string|null},options:{signal?:AbortSignal})=>unknown|Promise<unknown>;execute:(request:{format:typeof FORMAT;backendId:string;request:WorkspaceCommand},options:{handle:unknown;signal:AbortSignal})=>unknown|Promise<unknown>;cancel:(request:{format:typeof FORMAT;backendId:string;requestId:string;reason:'timeout'|'cancelled'},options:{handle:unknown})=>unknown|Promise<unknown>;dispose:(request:{format:typeof FORMAT;backendId:string;priorState:string},options:{handle:unknown})=>unknown|Promise<unknown>;onEvent?:(event:Record<string,unknown>)=>unknown|Promise<unknown>}):WorkspaceBackend;
