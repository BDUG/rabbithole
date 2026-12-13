export type GuardrailPhase = 'input'|'model_output'|'tool_call'|'tool_result'|'completion';
export type GuardrailCheckContext = {phase:GuardrailPhase;value:unknown;state:unknown};
export type GuardrailDecision = true|{action:'allow'}|{action:'deny';reason?:string};
export type Guardrail = {id:string;phases:GuardrailPhase[];check:(context:GuardrailCheckContext)=>GuardrailDecision|Promise<GuardrailDecision>};
export const PHASES: readonly GuardrailPhase[];
export function redactSecrets(text:string):string;
export function redactValue<T>(value:T):T;
export type UntrustedContentScan = {format:'codingagentlib/untrusted-content-scan-v1';bytes:number;scannedBytes:number;truncated:boolean;disposition:'review'|'no_match';findings:Array<{id:string;category:'instruction_injection'}>};
/** Heuristic triage only; findings are inert and do not grant or deny authority. */
export function classifyUntrustedContent(value:string,options?:{maxBytes?:number}):UntrustedContentScan;
export type ArtifactScan = {format:'codingagentlib/artifact-scan-v1';name:string;bytes:number;scannedBytes:number;truncated:boolean;disposition:'review'|'no_match';findings:Array<{id:string;category:'executable'|'active_reference'|'active_document_content'|'active_content'}>};
/** Bounded static scan for selected executable and active-content indicators; never unpacks or executes. */
export function scanArtifact(name:string,content:string|Uint8Array,options?:{maxBytes?:number}):ArtifactScan;
export function checkDestructiveAction(candidate:unknown):{id:string;phase:'tool_call';tool:string;reason:string}|null;
export function validateGuardrails(guardrails:Guardrail[]):string[];
export function evaluateGuardrails(guardrails:Guardrail[],phase:GuardrailPhase,value:unknown,state:unknown):Promise<{allowed:boolean;id?:string;phase:GuardrailPhase;tool?:string;reason?:string}>;
