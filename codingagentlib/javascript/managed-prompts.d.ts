export const FORMAT: 'codingagentlib/managed-prompt-v1';
export const MAX_TEXT_BYTES: number;
export const MAX_VARIABLE_BYTES: number;
export type ManagedPromptReference = {providerId:string;promptId:string;version?:string;variables?:Record<string,string|number|boolean>};
export type ManagedPrompt = {format:typeof FORMAT;providerId:string;promptId:string;version:string;text:string;variablesApplied:string[]};
export function resolveManagedPrompt(adapter:(request:ManagedPromptReference & {format:typeof FORMAT},options:{signal?:AbortSignal})=>{providerId:string;promptId:string;version:string;text:string}|Promise<{providerId:string;promptId:string;version:string;text:string}>,request:ManagedPromptReference,options?:{signal?:AbortSignal}):Promise<ManagedPrompt>;
