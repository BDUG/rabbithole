import type {WorkspaceBackend} from './workspace-backend';
export const DEFAULTS: Readonly<{
  template: string; timeoutMs: number; maxFiles: number; maxFileBytes: number;
  maxWorkspaceBytes: number; maxSyncBytes: number; remoteRoot: string; nodeCommand: string;
}>;
export type E2BWorkspaceOptions = Partial<typeof DEFAULTS>;
export function createE2BWorkspaceBackend(
  context: {workspace:string;sessionId:string;command:string},
  options?:E2BWorkspaceOptions
): WorkspaceBackend;
