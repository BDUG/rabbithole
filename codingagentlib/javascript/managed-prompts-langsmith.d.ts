export const MAX_RESPONSE_BYTES: number;
export type LangSmithPromptAdapterOptions = {
  apiKey: string;
  baseUrl?: string;
  fetch?: typeof globalThis.fetch;
  timeoutMs?: number;
};
export function createLangSmithManagedPromptAdapter(options: LangSmithPromptAdapterOptions): (
  request: {providerId:string;promptId:string;version?:string;variables?:Record<string,string|number|boolean>},
  options?: {signal?:AbortSignal}
) => Promise<{providerId:'langsmith';promptId:string;version:string;text:string}>;
