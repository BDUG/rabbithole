export interface ToolDiscoveryGroupsResult {
  format: 'codingagentlib/tool-discovery-v1';
  stage: 'groups';
  groups: Array<{ id: string; label: string; count: number }>;
  totalMatches: number;
  done: true;
  note: string;
}
export interface ToolDiscoveryDefinitionsResult<T = unknown> {
  format: 'codingagentlib/tool-discovery-v1';
  stage: 'definitions';
  group: string | null;
  tools: Array<T & { purposeGroup: string }>;
  totalMatches: number;
  nextOffset: number;
  done: boolean;
  unavailableNames: string[];
  note: string;
}
export type ToolDiscoveryResult<T = unknown> = ToolDiscoveryGroupsResult | ToolDiscoveryDefinitionsResult<T>;
export function search<T extends { name: string }>(tools: T[], args: { listGroups: true }): ToolDiscoveryGroupsResult;
export function search<T extends { name: string }>(tools: T[], args?: {
  query?: string;
  listGroups?: boolean;
  group?: string; // Purpose-group ID returned by listGroups.
  names?: string[];
  offset?: number; // Integer from 0 through 1,000,000.
  limit?: number;
}): ToolDiscoveryDefinitionsResult<T>;
