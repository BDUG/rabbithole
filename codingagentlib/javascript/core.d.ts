import type {ModelRequest, ModelResponse, ToolDefinition, AgentEvent, ToolResult} from './contracts';
import type {ProfileSessionStores} from './profile-storage';
export * from './contracts';
export type Snapshot = {format:string; tenant:string; id:string; revision:number; goal:string; status:string; step:number; events:AgentEvent[]; permissions:{edits:boolean;commands:boolean}; usage:Usage; pending:unknown; usedCallIds:string[]; successfulToolCallIds?:string[]; invalid:number};
export type Usage = {modelCalls:number;toolCalls:number;elapsedMs:number};
export type ToolContext = {sessionId:string;callId:string;step:number;context:unknown[];permissions:{allowEdits:boolean;allowCommands:boolean};signal?:AbortSignal;delegationDepth?:number};
export type GuardrailPhase = 'input'|'model_output'|'tool_call'|'tool_result'|'completion';
export type GuardrailCheckContext = {phase:GuardrailPhase;value:unknown;state:Snapshot|null};
export type GuardrailDecision = true|{action:'allow'}|{action:'deny';reason?:string};
export type Guardrail = {id:string;phases:GuardrailPhase[];check:(context:GuardrailCheckContext)=>GuardrailDecision|Promise<GuardrailDecision>};
export type Tool = ToolDefinition & {execute:(args:Record<string,unknown>,context:ToolContext)=>unknown|Promise<unknown>;available?:(context:unknown[],state:Snapshot)=>boolean|Promise<boolean>};
export type ToolCatalogMutationOptions = {expectedRevision?:number};
export type ToolBudgets = {perTool?:Record<string,number>;total?:number|null;refuseRepeats?:string[]};
export type LoopDetection = {action?:'nudge'|'error';window?:number;repeatedCallThreshold?:number|null;repeatedResultThreshold?:number|null;alternatingCallsThreshold?:number|null;repeatedResponseThreshold?:number|null};
export type AcceptanceCheck = {path:string;op:'equals'|'contains'|'exists';value:unknown;label?:string};
export type AcceptanceRule = {id:string;title:string;tool:string;match?:AcceptanceCheck[];checks:AcceptanceCheck[];afterEdits?:boolean};
export type ToolOutputContext = {maxBytes?:number;spill?:(bytes:Uint8Array,metadata:{sessionId:string;callId:string;tool:string;bytes:number;sha256:string})=>Record<string,unknown>|null|Promise<Record<string,unknown>|null>};
export interface SessionStore {
  acquire(tenant:string,id:string,owner:string):boolean|Promise<boolean>;
  release(tenant:string,id:string,owner:string):void|Promise<void>;
  load(tenant:string,id:string):Snapshot|null|Promise<Snapshot|null>;
  save(tenant:string,id:string,state:Snapshot,revision:number):number|Promise<number>;
}
export type ModelAttribution = {model:string;provider?:string;route?:string};
export type Options = {model:(request:ModelRequest,signal?:AbortSignal)=>ModelResponse|string|AsyncIterable<string>|Promise<ModelResponse|string|AsyncIterable<string>>;modelAttribution?:(request:ModelRequest)=>ModelAttribution|null|Promise<ModelAttribution|null>;tools?:Tool[];contextProviders?:Array<(state:Snapshot,signal?:AbortSignal)=>unknown|Promise<unknown>>;policy?:{authorize?:(action:NonNullable<ModelResponse['action']>,state:Snapshot)=>boolean|Promise<boolean>;complete?:(response:ModelResponse,state:Snapshot)=>boolean|Promise<boolean>;preflight?:(state:Snapshot)=>boolean|Promise<boolean>};guardrails?:Guardrail[];sessionStore?:SessionStore;sessionStores?:ProfileSessionStores;profile?:unknown;onEvent?:(event:AgentEvent)=>void|Promise<void>;budgets?:Partial<Usage & {sessionBytes:number;responseBytes:number}>;toolBudgets?:ToolBudgets;loopDetection?:LoopDetection|null;toolOutputContext?:ToolOutputContext|null;toolDiscovery?:boolean;acceptanceRules?:AcceptanceRule[];tenant?:string;requiredCapabilities?:string[];clock?:()=>number;idFactory?:()=>string};
/** Caller-chosen stable IDs match [A-Za-z0-9][A-Za-z0-9._-]{0,127}; persistence remains host-owned. */
export type RunOptions = {allowEdits?:boolean;allowCommands?:boolean;signal?:AbortSignal;sessionId?:string};
export type Result = {status:'complete'|'waiting'|'paused';sessionId:string;usage?:Usage;summary?:string;reason?:string;question?:string;pending?:unknown;acceptance?:Record<string,unknown>};
export interface CoreAgent {
  /** Add a validated host capability while idle. Runtime authorization still applies per call. */
  registerTool(tool:Tool,options?:ToolCatalogMutationOptions):{name:string;revision:number};
  /** Revoke a registered capability while idle; existing session history is retained. */
  revokeTool(name:string,options?:ToolCatalogMutationOptions):{revoked:boolean;name?:string;revision:number};
  /** Return registered public definitions without executable callbacks. */
  listTools():{revision:number;tools:ToolDefinition[]};
  run(goal:string,options?:RunOptions):Promise<Result>;
  resume(id:string,options?:RunOptions & {answer?:string}):Promise<Result>;
  resolvePending(id:string,result:ToolResult):Promise<void>;
  snapshot():Snapshot|null;
  preflight():{ok:boolean;issues:string[];capabilities:Record<string,unknown>};
  capabilities():Record<string,unknown>;
}
export function createAgent(options:Options):CoreAgent;
export function capabilities():Record<string,unknown>;
export function replay(snapshot:Snapshot,options?:{tools?:Record<string,Tool['execute']>;onEvent?:Options['onEvent']}):Promise<{result:Result;snapshot:Snapshot}>;
export class MemorySessionStore implements SessionStore {
  acquire(tenant:string,id:string,owner:string):Promise<boolean>;
  release(tenant:string,id:string,owner:string):Promise<void>;
  load(tenant:string,id:string):Promise<Snapshot|null>;
  save(tenant:string,id:string,state:Snapshot,revision:number):Promise<number>;
}
