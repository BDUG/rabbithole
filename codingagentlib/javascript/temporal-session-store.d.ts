import type {SessionStore, Snapshot} from './core';
export const FORMAT: 'codingagentlib/temporal-session-store-v1';
export const MAX_SNAPSHOT_BYTES: number;
export type TemporalSessionActivities = {
  acquire(request:{tenant:string;sessionId:string;owner:string;operationId:string}):Promise<boolean>;
  release(request:{tenant:string;sessionId:string;owner:string;operationId:string}):Promise<void>;
  load(request:{tenant:string;sessionId:string}):Promise<Snapshot|null|undefined>;
  save(request:{tenant:string;sessionId:string;snapshot:Snapshot;expectedRevision:number;operationId:string}):Promise<number>;
};
export function createTemporalSessionStore(activities:TemporalSessionActivities,options?:{maxSnapshotBytes?:number}):SessionStore & {format:typeof FORMAT};
