'use strict';

const MAX_RESPONSE_BYTES = 1024 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;
const VERSION = /^(?:latest|[A-Za-z0-9][A-Za-z0-9._-]{0,63})$/;
const bytes = value => new TextEncoder().encode(value).length;

function origin(value) {
  let url;
  try { url = new URL(value); } catch { throw Error('LangSmith base URL must be an absolute HTTPS origin.'); }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    throw Error('LangSmith base URL must be an HTTPS origin without credentials or a path.');
  }
  return url.origin;
}

function render(template, format, variables) {
  if (typeof template !== 'string' || bytes(template) > MAX_RESPONSE_BYTES) throw Error('LangSmith prompt template is invalid or oversized.');
  if (format === 'mustache') return template.replace(/\{\{\s*([A-Za-z_][A-Za-z0-9_]*)\s*\}\}/g, (_m, key) => {
    if (!Object.hasOwn(variables, key)) throw Error(`LangSmith prompt requires missing variable: ${key}`);
    const value = variables[key];
    if (!['string', 'number', 'boolean'].includes(typeof value)) throw Error('LangSmith prompt variables must be primitive values.');
    return String(value);
  });
  if (format !== 'f-string') throw Error('LangSmith prompt uses an unsupported template format.');
  return template.replace(/\{([A-Za-z_][A-Za-z0-9_]*)\}/g, (_m, key) => {
    if (!Object.hasOwn(variables, key)) throw Error(`LangSmith prompt requires missing variable: ${key}`);
    const value = variables[key];
    if (!['string', 'number', 'boolean'].includes(typeof value)) throw Error('LangSmith prompt variables must be primitive values.');
    return String(value);
  });
}

function renderKwargs(kwargs, variables) {
  if (Array.isArray(kwargs.input_variables) && (kwargs.input_variables.length > 64 || kwargs.input_variables.some(key => typeof key !== 'string' || !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key) || !Object.hasOwn(variables, key)))) {
    throw Error('LangSmith prompt has missing or invalid declared input variables.');
  }
  return render(kwargs.template, kwargs.template_format || 'f-string', variables);
}

function promptTemplate(value, variables) {
  if (!value || value.type !== 'constructor' || !Array.isArray(value.id) || !value.kwargs || typeof value.kwargs !== 'object') throw Error('LangSmith prompt manifest has an unsupported structure.');
  const type = value.id.at(-1), kwargs = value.kwargs;
  if (type === 'RunnableSequence') return promptTemplate(kwargs.first, variables);
  if (type === 'PromptTemplate') return renderKwargs(kwargs, variables);
  if (type !== 'ChatPromptTemplate' || !Array.isArray(kwargs.messages) || kwargs.messages.length < 1 || kwargs.messages.length > 256) throw Error('LangSmith prompt manifest is not a supported text or chat template.');
  const messages = kwargs.messages.map(item => {
    if (!item || item.type !== 'constructor' || !Array.isArray(item.id) || !item.kwargs) throw Error('LangSmith chat prompt contains an unsupported message.');
    const kind = item.id.at(-1), role = kind === 'SystemMessagePromptTemplate' ? 'system' : kind === 'HumanMessagePromptTemplate' ? 'user' : kind === 'AIMessagePromptTemplate' ? 'assistant' : kind === 'ChatMessagePromptTemplate' ? item.kwargs.role : null;
    if (!['system', 'user', 'assistant', 'developer'].includes(role)) throw Error('LangSmith chat prompt contains an unsupported role.');
    const content = item.kwargs.prompt;
    if (typeof content === 'string') return {role, content};
    if (content?.id?.at?.(-1) !== 'PromptTemplate') throw Error('LangSmith chat prompt contains an unsupported content template.');
    return {role, content: renderKwargs(content.kwargs || {}, variables)};
  });
  return JSON.stringify(messages);
}

function createLangSmithManagedPromptAdapter({apiKey, baseUrl='https://api.smith.langchain.com', fetch:fetchImpl=globalThis.fetch, timeoutMs=10000}={}) {
  const base = origin(baseUrl);
  if (typeof apiKey !== 'string' || !apiKey.trim() || apiKey.length > 8192 || /[\r\n]/.test(apiKey) || typeof fetchImpl !== 'function' || !Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000) throw Error('Invalid LangSmith managed-prompt adapter configuration.');
  const request = async (url, signal) => {
    const controller = new AbortController(), timer = setTimeout(() => controller.abort(), timeoutMs);
    const cancel = () => controller.abort(signal.reason);
    signal?.addEventListener('abort', cancel, {once:true});
    try {
      const response = await fetchImpl(url, {method:'GET', headers:{'x-api-key':apiKey, accept:'application/json'}, redirect:'error', signal:controller.signal});
      if (response.status < 200 || response.status >= 300 || response.redirected) throw Error('LangSmith prompt request failed or was redirected.');
      const declared = Number(response.headers?.get?.('content-length'));
      if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw Error('LangSmith prompt response exceeds 1 MiB.');
      let body;
      if (response.body?.getReader) {
        const reader = response.body.getReader(), chunks = [];
        let total = 0;
        try {
          while (true) {
            const {done, value} = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > MAX_RESPONSE_BYTES) { await reader.cancel(); throw Error('LangSmith prompt response exceeds 1 MiB.'); }
            chunks.push(value);
          }
        } finally { reader.releaseLock?.(); }
        const joined = new Uint8Array(total); let offset = 0;
        for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.byteLength; }
        body = new TextDecoder('utf-8', {fatal:true}).decode(joined);
      } else {
        body = await response.text();
        if (bytes(body) > MAX_RESPONSE_BYTES) throw Error('LangSmith prompt response exceeds 1 MiB.');
      }
      try { return JSON.parse(body); } catch { throw Error('LangSmith returned an invalid prompt response.'); }
    } finally { clearTimeout(timer); signal?.removeEventListener('abort', cancel); }
  };
  return async (requestValue, {signal}={}) => {
    if (signal?.aborted) throw signal.reason || Error('LangSmith prompt resolution cancelled.');
    if (requestValue?.providerId !== 'langsmith') throw Error('LangSmith adapter requires providerId `langsmith`.');
    const parts = typeof requestValue.promptId === 'string' ? requestValue.promptId.split('/') : [];
    if (parts.length !== 2 || parts.some(part => !ID.test(part))) throw Error('LangSmith promptId must be owner/name using safe identifier characters.');
    const version = requestValue.version || 'latest';
    if (typeof version !== 'string' || !VERSION.test(version)) throw Error('LangSmith prompt version must be latest, a commit hash, or a tag.');
    const variables = requestValue.variables || {};
    if (!variables || typeof variables !== 'object' || Array.isArray(variables) || Object.keys(variables).length > 64 || bytes(JSON.stringify(variables)) > 16 * 1024 || Object.entries(variables).some(([key,value]) => !/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key) || !['string','number','boolean'].includes(typeof value) || typeof value === 'number' && !Number.isFinite(value))) throw Error('LangSmith prompt variables are invalid or exceed 16 KiB.');
    const [owner, name] = parts;
    let resolvedVersion = version;
    if (version === 'latest') {
      const listing = await request(`${base}/commits/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/?limit=1&offset=0`, signal);
      resolvedVersion = listing?.commits?.[0]?.commit_hash;
      if (typeof resolvedVersion !== 'string' || !VERSION.test(resolvedVersion) || resolvedVersion === 'latest') throw Error('LangSmith returned no usable prompt commit.');
    }
    const payload = await request(`${base}/commits/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/${encodeURIComponent(resolvedVersion)}`, signal);
    if (payload?.owner !== undefined && payload.owner !== owner || payload?.repo !== undefined && payload.repo !== name || payload?.commit_hash !== resolvedVersion || !payload.manifest || typeof payload.manifest !== 'object') throw Error('LangSmith returned a prompt with a different identity or invalid manifest.');
    const text = promptTemplate(payload.manifest, variables);
    if (bytes(text) > 256 * 1024) throw Error('LangSmith rendered prompt exceeds 256 KiB.');
    return {providerId:'langsmith', promptId:parts.join('/'), version:resolvedVersion, text};
  };
}

module.exports={MAX_RESPONSE_BYTES,createLangSmithManagedPromptAdapter};
