export interface FleetAgent { id: string; run(context: { signal?: AbortSignal; fleetId: string; podId: string; agentId: string; trail: AgentTrail }): unknown | Promise<unknown> }
export interface FleetPod { id: string; agents: FleetAgent[] }
export interface FleetDefinition { id: string; pods: FleetPod[]; maxConcurrency?: number }
export interface ManagedFleetAgent { id: string; title: string; enabled?: boolean; model?: string; instructions?: string; allowEdits?: boolean; allowCommands?: boolean }
export interface ManagedFleetPod { id: string; title?: string; enabled?: boolean; agents: ManagedFleetAgent[] }
export interface ManagedFleetDefinition { format: 'codingagentlib/agent-fleet-definition-v1'; id: string; name: string; description?: string; maxConcurrency?: number; maxModelCalls?: number; maxChildSteps?: number; pods: ManagedFleetPod[] }
export interface AgentTrail { id: string; append(type: string, data?: Record<string, unknown>): unknown; snapshot(): AgentTrailDocument; query(options?: { type?: string; after?: number; limit?: number }): unknown[] }
export interface AgentTrailDocument { format: 'codingagentlib/agent-trail-v1'; id: string; events: Array<{ sequence: number; timestamp: string; type: string; data: Record<string, unknown>; previousHash: string; hash: string }> }
export function normalizeFleet(input: FleetDefinition): FleetDefinition;
export const FLEET_DEFINITION_FORMAT: 'codingagentlib/agent-fleet-definition-v1';
export function normalizeFleetDefinition(input: ManagedFleetDefinition): Required<Pick<ManagedFleetDefinition, 'format' | 'id' | 'name' | 'maxConcurrency' | 'maxModelCalls' | 'maxChildSteps' | 'pods'>> & ManagedFleetDefinition;
export function instantiateFleetDefinition(input: ManagedFleetDefinition, handlers: Record<string, FleetAgent['run']>): FleetDefinition;
export function fleetDefinitionFromConfig(config: { pods: unknown[]; roles: Array<Record<string, unknown>>; maxConcurrency?: number; maxModelCalls?: number; maxChildSteps?: number }, metadata: { id: string; name: string; description?: string }): ManagedFleetDefinition;
export function fleetDefinitionToConfig(input: ManagedFleetDefinition): { enabled: true; maxConcurrency: number; maxModelCalls: number; maxChildSteps: number; pods: Array<{ id: string; title: string; enabled: boolean }>; roles: Array<ManagedFleetAgent & { podId: string }> };
export function createAgentTrail(options?: { id?: string; clock?: () => string }): AgentTrail;
export function verifyAgentTrail(document: AgentTrailDocument): boolean;
export function runFleet(input: FleetDefinition, options?: { signal?: AbortSignal; trail?: AgentTrail }): Promise<{ format: 'codingagentlib/agent-fleet-result-v1'; fleetId: string; status: string; results: Array<Record<string, unknown>>; trail: AgentTrailDocument }>;
export function dockerCommand(options: { workspace: string; image: string; command: string; args?: string[]; timeoutMs?: number; maxOutputBytes?: number; network?: 'none'; signal?: AbortSignal }): Promise<{ code: number | null; signal: string | null; stdout: string; stderr: string; timedOut: boolean; cancelled: boolean }>;
