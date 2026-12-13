import type {SessionStore, Snapshot} from './core';

export const FORMAT: 'codingagentlib/restate-session-store-v1';
export const MAX_SNAPSHOT_BYTES: number;
export type RestateSessionCallbacks = {
  acquire(request:{tenant:string;sessionId:string;owner:string;operationId:string}):Promise<boolean>|boolean;
  release(request:{tenant:string;sessionId:string;owner:string;operationId:string}):Promise<void>|void;
  load(request:{tenant:string;sessionId:string}):Promise<Snapshot|null|undefined>|Snapshot|null|undefined;
  save(request:{tenant:string;sessionId:string;snapshot:Snapshot;expectedRevision:number;operationId:string}):Promise<number>|number;
};
export type RestateRunContext = {
  run<T>(name:string, action:()=>Promise<T>|T):PromiseLike<T>;
};
export function createRestateSessionStore(
  context:RestateRunContext,
  callbacks:RestateSessionCallbacks,
  options?:{maxSnapshotBytes?:number;stepPrefix?:string},
):SessionStore & {format:typeof FORMAT};
