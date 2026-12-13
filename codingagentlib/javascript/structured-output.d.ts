export const FORMAT:'codingagentlib/structured-output-v1';
export const MAX_ATTEMPTS:number;
export const MAX_PROMPT_BYTES:number;
export const MAX_CONTEXT_BYTES:number;
export const MAX_SCHEMA_BYTES:number;
export const MAX_OUTPUT_BYTES:number;
export type StructuredOutputRequest={format:typeof FORMAT;prompt:string;context:unknown;schema:Record<string,unknown>;responseSchema:Record<string,unknown>;tools:[];attempt:number;previousErrors:string[];instructions:string};
export function generateStructuredOutput(options:{prompt:string;schema:Record<string,unknown>;model:(request:StructuredOutputRequest,options:{signal?:AbortSignal})=>unknown|Promise<unknown>;context?:unknown;maxAttempts?:number;maxOutputBytes?:number;signal?:AbortSignal}):Promise<{format:typeof FORMAT;status:'complete';value:unknown;attempts:number}|{format:typeof FORMAT;status:'invalid';attempts:number;errors:string[]}>;
