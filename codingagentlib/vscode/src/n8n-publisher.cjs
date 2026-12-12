'use strict';

const { Buffer } = require('node:buffer');
const WorkflowEngines = require('./workflow-engines.cjs');

function validateN8nApiBase(raw) {
  let url;
  try { url = new URL(String(raw || '').trim()); }
  catch { throw Error('Enter a valid n8n API base URL ending in /api/v1.'); }
  const loopback = ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  if (url.username || url.password || url.search || url.hash
      || !(url.protocol === 'https:' || url.protocol === 'http:' && loopback)
      || !/(?:^|\/)api\/v1\/?$/.test(url.pathname)) {
    throw Error('Use an HTTPS n8n API base URL ending in /api/v1. HTTP is allowed only for localhost.');
  }
  url.pathname = url.pathname.replace(/\/+$/, '');
  return url;
}

async function requestJson(base, key, method, endpoint, payload) {
  const target = new URL(endpoint.replace(/^\/+/, ''), base.href.replace(/\/?$/, '/'));
  const transport = target.protocol === 'https:' ? require('node:https') : require('node:http');
  const body = payload === undefined ? undefined : JSON.stringify(payload);
  return await new Promise((resolve, reject) => {
    let settled = false;
    const finish = (error, value) => {
      if (settled) return;
      settled = true;
      error ? reject(error) : resolve(value);
    };
    const request = transport.request(target, {
      method,
      headers: {
        Accept: 'application/json',
        'X-N8N-API-KEY': key,
        ...(body ? { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) } : {}),
      },
      signal: AbortSignal.timeout(30000),
    }, response => {
      const chunks = [];
      let size = 0;
      response.on('data', chunk => {
        size += chunk.length;
        if (size > 1024 * 1024) {
          response.destroy();
          finish(Error('n8n API response exceeded 1 MiB.'));
          return;
        }
        chunks.push(chunk);
      });
      response.on('error', error => finish(error));
      response.on('end', () => {
        if (response.statusCode < 200 || response.statusCode >= 300) {
          finish(Error(`n8n API returned HTTP ${response.statusCode}. Check the API key scopes and workflow permissions.`));
          return;
        }
        const bytes = Buffer.concat(chunks);
        if (!bytes.length) { finish(null, {}); return; }
        try { finish(null, JSON.parse(bytes.toString('utf8'))); }
        catch { finish(Error('n8n API returned invalid JSON.')); }
      });
    });
    request.on('error', error => finish(Error(error?.name === 'AbortError' ? 'n8n API request timed out.' : 'Could not reach the n8n API endpoint.')));
    if (body) request.write(body);
    request.end();
  });
}

async function publishN8nWorkflow({ workflow: raw, apiBase, apiKey, active = false } = {}) {
  if (!raw || !WorkflowEngines.isN8nWorkflow(raw)) throw Error('Select an n8n-native workflow first.');
  if (typeof apiKey !== 'string' || !apiKey.trim()) throw Error('Set the configured n8n API key environment variable.');
  const base = validateN8nApiBase(apiBase);
  const workflow = WorkflowEngines.graphFromN8n(raw);
  const payload = WorkflowEngines.toN8nApiPayload(workflow);
  const remoteId = String(workflow.remoteId || '');
  if (remoteId && !/^[A-Za-z0-9._-]{1,120}$/.test(remoteId)) throw Error('The saved n8n remote workflow ID is invalid.');

  if (remoteId && !active) await requestJson(base, apiKey.trim(), 'POST', `workflows/${encodeURIComponent(remoteId)}/deactivate`);
  const result = remoteId
    ? await requestJson(base, apiKey.trim(), 'PUT', `workflows/${encodeURIComponent(remoteId)}`, payload)
    : await requestJson(base, apiKey.trim(), 'POST', 'workflows', payload);
  const id = String(result?.id || result?.data?.id || remoteId || '');
  if (!id || !/^[A-Za-z0-9._-]{1,120}$/.test(id)) throw Error('n8n accepted the workflow request but did not return a valid workflow ID; inspect the instance before retrying.');

  let activationFailed = false;
  let activationError = '';
  if (active) {
    try { await requestJson(base, apiKey.trim(), 'POST', `workflows/${encodeURIComponent(id)}/activate`); }
    catch (error) {
      activationFailed = true;
      activationError = String(error?.message || error);
    }
  }
  return {
    remoteId: id,
    active: active && !activationFailed,
    activationFailed,
    ...(activationError ? { activationError } : {}),
    created: !remoteId,
  };
}

module.exports = { validateN8nApiBase, publishN8nWorkflow };
