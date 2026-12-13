export type LangfuseManagedPromptAdapterOptions = {
  baseUrl?: string;
  /** Langfuse project secret key. Keep it in host secret storage or the process environment. */
  secretKey: string;
  projectId: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

/** Create a bounded, version-pinned Langfuse prompt resolver for managedPrompts.resolveManagedPrompt. */
export function createLangfuseManagedPromptAdapter(options:LangfuseManagedPromptAdapterOptions): (
  request:{format:'codingagentlib/managed-prompt-v1';providerId:string;promptId:string;version?:string;variables:Record<string,string|number|boolean>},
  options?:{signal?:AbortSignal}
)=>Promise<{providerId:'langfuse';promptId:string;version:string;text:string}>;
