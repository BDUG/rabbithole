import type {SessionStore, Snapshot} from './core';
export const FORMAT: 'codingagentlib/dbos-session-store-v1';
export const MAX_SNAPSHOT_BYTES: number;
export type DBOSSessionOperations = {
  acquire(tenant:string, sessionId:string, owner:string):Promise<boolean>;
  release(tenant:string, sessionId:string, owner:string):Promise<void>;
  load(tenant:string, sessionId:string):Promise<Snapshot|null|undefined>;
  save(tenant:string, sessionId:string, snapshot:Snapshot, expectedRevision:number):Promise<number>;
};
export type DBOSWorkflowRuntime = {
  runStep<T>(fn:()=>Promise<T>|T, options:{name:string}):Promise<T>;
  acquire:DBOSSessionOperations['acquire'];
  release:DBOSSessionOperations['release'];
  load:DBOSSessionOperations['load'];
  save:DBOSSessionOperations['save'];
};
export function createDBOSSessionStore(dbos:DBOSWorkflowRuntime, options?:{maxSnapshotBytes?:number;stepPrefix?:string}):SessionStore & {format:typeof FORMAT};
