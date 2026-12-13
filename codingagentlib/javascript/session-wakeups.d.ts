export type WakeupScheduleStatus = 'scheduled'|'already_scheduled'|'rejected';
export type WakeupClaimStatus = 'due'|'already_claimed'|'not_due'|'cancelled'|'uncertain';
export type WakeupCancelStatus = 'cancelled'|'already_cancelled'|'already_claimed'|'not_found'|'uncertain';
export interface SessionWakeups {
  scheduleWakeup(input:{wakeupId:string;at:number;reason:string;idempotencyKey:string},options?:{signal?:AbortSignal}):Promise<{sessionId:string;wakeupId:string;at:number;status:WakeupScheduleStatus;[key:string]:unknown}>;
  claimWakeup(wakeupId:string,options?:{signal?:AbortSignal}):Promise<{sessionId:string;wakeupId:string;status:WakeupClaimStatus;[key:string]:unknown}>;
  cancelWakeup(wakeupId:string,options?:{signal?:AbortSignal}):Promise<{sessionId:string;wakeupId:string;status:WakeupCancelStatus;[key:string]:unknown}>;
}
export function createSessionWakeups(options:{sessionId:string;schedule(request:{sessionId:string;wakeupId:string;at:number;reason:string;idempotencyKey:string},options?:{signal?:AbortSignal}):unknown|Promise<unknown>;claim(request:{sessionId:string;wakeupId:string},options?:{signal?:AbortSignal}):unknown|Promise<unknown>;cancel(request:{sessionId:string;wakeupId:string},options?:{signal?:AbortSignal}):unknown|Promise<unknown>}):SessionWakeups;
export const MAX_DELAY_MS:number;
