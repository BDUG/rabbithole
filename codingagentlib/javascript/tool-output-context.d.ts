import type {AgentEvent} from './contracts';

export type SpillMetadata = {sessionId?:string;callId?:string;tool?:string;bytes:number;sha256:string};
export type ToolOutputReference = Record<string,unknown>;
export type ToolOutputContextOptions = {maxBytes?:number;spill?:(bytes:Uint8Array,metadata:SpillMetadata)=>ToolOutputReference|null|Promise<ToolOutputReference|null>};

/** Projects bounded copies for model requests; the durable session events are unchanged. */
export function projectToolOutputEvents(events:AgentEvent[],options?:ToolOutputContextOptions):Promise<AgentEvent[]>;

/** Redacts and pages a retained result using Unicode character offsets. */
export function pageToolOutput(result:unknown,request:{callId:string;tool:string;offset?:number;limit?:number}):Promise<{format:'codingagentlib/tool-output-page/v1';callId:string;tool:string;content:string;offset:number;nextOffset:number;totalCharacters:number;sha256:string;done:boolean}>;
