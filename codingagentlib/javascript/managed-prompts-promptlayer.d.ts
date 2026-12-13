export type PromptLayerManagedPromptAdapterOptions = {apiKey:string;baseUrl?:string;provider?:'openai'|'anthropic';fetchImpl?:typeof fetch;timeoutMs?:number};
export const MAX_RESPONSE_BYTES:number;
export function createPromptLayerManagedPromptAdapter(options:PromptLayerManagedPromptAdapterOptions): (request:{providerId:'promptlayer';promptId:string;version?:string;variables?:Record<string,string|number|boolean>},context?:{signal?:AbortSignal})=>Promise<{providerId:'promptlayer';promptId:string;version:string;text:string}>;
