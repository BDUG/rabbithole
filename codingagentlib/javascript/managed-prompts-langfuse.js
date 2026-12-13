'use strict';

const MAX_RESPONSE_BYTES = 1024 * 1024;
const ID = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,119}$/;

function template(text, variables, used) {
  return text.replace(/{{\s*([A-Za-z_][A-Za-z0-9_]*)\s*}}/g, (match, name) => {
    if (!Object.hasOwn(variables, name)) throw Error(`Langfuse prompt requires missing variable: ${name}`);
    used.add(name);
    return String(variables[name]);
  });
}

function renderPrompt(value, variables) {
  const used = new Set();
  if (typeof value === 'string') return { text: template(value, variables, used), used };
  if (!Array.isArray(value) || value.length > 256) throw Error('Langfuse prompt has an unsupported content shape.');
  const messages = value.map(message => {
    if (!message || typeof message !== 'object' || Array.isArray(message)
        || !['system', 'developer', 'user', 'assistant'].includes(message.role)
        || typeof message.content !== 'string') {
      throw Error('Langfuse chat prompts must contain at most 256 role/content text messages.');
    }
    return { role: message.role, content: template(message.content, variables, used) };
  });
  return { text: JSON.stringify(messages), used };
}

function normalizedVariables(value) {
  const variables = value === undefined ? {} : value;
  if (!variables || typeof variables !== 'object' || Array.isArray(variables) || Object.keys(variables).length > 64) {
    throw Error('Langfuse prompt variables must be an object with at most 64 entries.');
  }
  for (const [key, item] of Object.entries(variables)) {
    if (!/^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(key)
        || !['string', 'number', 'boolean'].includes(typeof item)
        || typeof item === 'number' && !Number.isFinite(item)) {
      throw Error('Langfuse prompt variables are invalid.');
    }
  }
  if (new TextEncoder().encode(JSON.stringify(variables)).length > 16 * 1024) throw Error('Langfuse prompt variables exceed 16 KiB.');
  return variables;
}

async function boundedBody(response) {
  const declared = Number(response.headers?.get?.('content-length'));
  if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) throw Error('Langfuse prompt response exceeds 1 MiB.');
  if (!response.body?.getReader) {
    const text = await response.text();
    if (new TextEncoder().encode(text).length > MAX_RESPONSE_BYTES) throw Error('Langfuse prompt response exceeds 1 MiB.');
    return text;
  }
  const reader = response.body.getReader(), chunks = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => {});
        throw Error('Langfuse prompt response exceeds 1 MiB.');
      }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const joined = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) { joined.set(chunk, offset); offset += chunk.byteLength; }
  return new TextDecoder('utf-8', { fatal: true }).decode(joined);
}

function createLangfuseManagedPromptAdapter({ baseUrl = 'https://cloud.langfuse.com', secretKey, projectId, fetchImpl = globalThis.fetch, timeoutMs = 10000 } = {}) {
  let endpoint;
  try { endpoint = new URL(baseUrl); } catch { throw Error('Langfuse baseUrl must be an absolute URL.'); }
  const localHttp = endpoint.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(endpoint.hostname);
  if (!(endpoint.protocol === 'https:' || localHttp) || endpoint.username || endpoint.password || endpoint.search || endpoint.hash || endpoint.pathname !== '/') {
    throw Error('Langfuse baseUrl must be an HTTPS origin (HTTP is allowed only for localhost).');
  }
  if (typeof secretKey !== 'string' || !secretKey.trim() || secretKey.length > 8192 || /[\r\n]/.test(secretKey)) throw Error('Langfuse secretKey is required.');
  if (typeof projectId !== 'string' || !ID.test(projectId)) throw Error('Langfuse projectId is required.');
  if (typeof fetchImpl !== 'function') throw Error('A fetch implementation is required for Langfuse prompt resolution.');
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 60000) throw Error('Langfuse timeoutMs must be between 100 and 60000.');

  return async (request, { signal } = {}) => {
    if (request?.providerId !== 'langfuse' || typeof request.promptId !== 'string' || !ID.test(request.promptId)) throw Error('Langfuse adapter requires providerId "langfuse" and a valid prompt name.');
    const variables = normalizedVariables(request.variables);
    const url = new URL('/api/public/v2/prompts/' + encodeURIComponent(request.promptId), endpoint.origin);
    if (request.version !== undefined) {
      if (typeof request.version !== 'string' || !/^[1-9][0-9]{0,8}$/.test(request.version)) throw Error('Langfuse prompt versions must be positive numeric version strings.');
      url.searchParams.set('version', request.version);
    } else url.searchParams.set('label', 'production');

    const timeout = new AbortController();
    const onAbort = () => timeout.abort(signal.reason || Error('Langfuse prompt resolution cancelled.'));
    if (signal?.aborted) onAbort();
    else signal?.addEventListener('abort', onAbort, { once: true });
    const timer = setTimeout(() => timeout.abort(Error('Langfuse prompt resolution timed out.')), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: 'GET', redirect: 'error', signal: timeout.signal,
        headers: { authorization: 'Bearer ' + secretKey, 'langfuse-project-id': projectId, accept: 'application/json' }
      });
      if (!response.ok) throw Error(`Langfuse prompt request failed with HTTP ${response.status}.`);
      let payload;
      try { payload = JSON.parse(await boundedBody(response)); }
      catch (error) { if (/exceeds 1 MiB/.test(String(error.message))) throw error; throw Error('Langfuse returned an invalid prompt response.'); }
      const version = Number.isSafeInteger(payload?.version) && payload.version > 0 ? String(payload.version) : null;
      if (payload?.name !== request.promptId || !version || !['text', 'chat'].includes(payload.type)) throw Error('Langfuse returned a prompt with an invalid identity or content type.');
      if (request.version !== undefined && version !== request.version) throw Error('Langfuse returned a different requested prompt version.');
      const rendered = renderPrompt(payload.prompt, variables);
      return { providerId: 'langfuse', promptId: request.promptId, version, text: rendered.text };
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    }
  };
}

module.exports = { createLangfuseManagedPromptAdapter };
