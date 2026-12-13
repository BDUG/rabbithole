export type BackgroundTaskStatus = 'pending'|'running'|'succeeded'|'failed'|'cancelled'|'uncertain';
export type BackgroundTask = {sessionId:string;jobId:string;status:BackgroundTaskStatus;output?:string;error?:string;[key:string]:unknown};
export interface BackgroundTasks {
  startTask(input:{tool:string;args?:Record<string,unknown>;idempotencyKey:string},options?:{signal?:AbortSignal}):Promise<BackgroundTask>;
  inspectTask(jobId:string,options?:{signal?:AbortSignal}):Promise<BackgroundTask>;
  cancelTask(jobId:string,options?:{signal?:AbortSignal}):Promise<BackgroundTask>;
}
export function createBackgroundTasks(options:{sessionId:string;start(request:{sessionId:string;tool:string;args:Record<string,unknown>;idempotencyKey:string},options?:{signal?:AbortSignal}):unknown|Promise<unknown>;inspect(request:{sessionId:string;jobId:string},options?:{signal?:AbortSignal}):unknown|Promise<unknown>;cancel(request:{sessionId:string;jobId:string},options?:{signal?:AbortSignal}):unknown|Promise<unknown>}):BackgroundTasks;
export const STATES:readonly BackgroundTaskStatus[];
export const MAX_OUTPUT_BYTES:number;
