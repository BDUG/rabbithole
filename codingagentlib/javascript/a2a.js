'use strict';
const crypto = require('node:crypto');

function isoNow() {
  return new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
}

function agentCard({
  name = 'CodingAgent',
  description = 'TLAL OS ReAct Coding Agent',
  url = 'http://127.0.0.1:8000/api/a2a',
  version = '1.0.0',
  skills = [],
  streaming = false,
} = {}) {
  const list = skills && skills.length
    ? skills
    : [{ id: 'coding-react', name: 'ReAct Coding', description: 'Plan, inspect, edit, and verify workspace tasks', tags: ['coding', 'react'] }];
  return {
    name,
    description,
    url,
    version,
    protocolVersion: '0.3.0',
    capabilities: {
      streaming: Boolean(streaming),
      pushNotifications: false,
      stateTransitionHistory: true,
    },
    defaultInputModes: ['text/plain', 'application/json'],
    defaultOutputModes: ['text/plain', 'application/json'],
    skills: list.map((s, idx) => ({
      id: s.id || `skill_${idx + 1}`,
      name: s.name || 'Skill',
      description: s.description || '',
      tags: Array.isArray(s.tags) ? [...s.tags] : [],
    })),
  };
}

function extractText(message) {
  if (typeof message === 'string') return message.trim();
  const parts = Array.isArray(message?.parts) ? message.parts : [];
  return parts
    .filter(p => p && typeof p === 'object' && (p.kind || p.type || 'text') === 'text')
    .map(p => String(p.text || ''))
    .filter(Boolean)
    .join('\n')
    .trim();
}

const V1_TASK_STATES = Object.freeze({ submitted: 'TASK_STATE_SUBMITTED', working: 'TASK_STATE_WORKING', completed: 'TASK_STATE_COMPLETED', failed: 'TASK_STATE_FAILED', canceled: 'TASK_STATE_CANCELED', 'input-required': 'TASK_STATE_INPUT_REQUIRED', rejected: 'TASK_STATE_REJECTED', 'auth-required': 'TASK_STATE_AUTH_REQUIRED' });
function v1MessageToLegacy(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message) || !Array.isArray(message.parts)) throw Error('Invalid A2A message');
  for (const key of ['messageId', 'taskId', 'contextId']) if (message[key] !== undefined && (typeof message[key] !== 'string' || !message[key])) throw Error(`A2A ${key} must be a non-empty string`);
  const role = ({ ROLE_USER: 'user', ROLE_AGENT: 'agent', ROLE_UNSPECIFIED: 'user' })[message.role] || message.role;
  const parts = [];
  for (const part of message.parts) {
    if (!part || typeof part !== 'object' || Array.isArray(part)) continue;
    if (typeof part.text === 'string') parts.push({ kind: 'text', text: part.text });
    else if (part.data && typeof part.data === 'object' && !Array.isArray(part.data)) parts.push({ kind: 'data', data: part.data });
    else if (typeof part.url === 'string') parts.push({ kind: 'file', file: { fileWithUri: part.url, mimeType: part.mediaType || '' } });
    else if (typeof part.raw === 'string') parts.push({ kind: 'file', file: { fileWithBytes: part.raw, mimeType: part.mediaType || '' } });
  }
  const result = { role, messageId: message.messageId || crypto.randomUUID(), parts };
  for (const key of ['contextId', 'taskId', 'metadata', 'extensions', 'referenceTaskIds']) if (message[key] !== undefined) result[key] = message[key];
  return result;
}
function legacyPartToV1(part) {
  if (!part || typeof part !== 'object' || Array.isArray(part)) return null;
  const kind = part.kind || part.type || 'text';
  if (kind === 'text' && typeof part.text === 'string') return { text: part.text, mediaType: 'text/plain' };
  if (kind === 'data' && part.data && typeof part.data === 'object' && !Array.isArray(part.data)) return { data: part.data, mediaType: 'application/json' };
  const file = part.file && typeof part.file === 'object' ? part.file : {};
  if (typeof file.fileWithUri === 'string') return { url: file.fileWithUri, mediaType: file.mimeType || 'application/octet-stream' };
  if (typeof file.fileWithBytes === 'string') return { raw: file.fileWithBytes, mediaType: file.mimeType || 'application/octet-stream' };
  return null;
}
function legacyMessageToV1(message) {
  if (!message || typeof message !== 'object' || Array.isArray(message)) return null;
  const role = ({ user: 'ROLE_USER', agent: 'ROLE_AGENT' })[message.role] || 'ROLE_UNSPECIFIED';
  const result = { messageId: message.messageId || crypto.randomUUID(), role, parts: (Array.isArray(message.parts) ? message.parts : []).map(legacyPartToV1).filter(Boolean) };
  for (const key of ['contextId', 'taskId', 'metadata', 'extensions', 'referenceTaskIds']) if (message[key] !== undefined) result[key] = message[key];
  return result;
}
function legacyTaskToV1(task) {
  const { sessionId, kind, status: oldStatus, history, artifacts, ...rest } = task;
  const old = oldStatus && typeof oldStatus === 'object' ? oldStatus : {};
  const status = { state: V1_TASK_STATES[old.state] || 'TASK_STATE_UNSPECIFIED', ...(old.timestamp ? { timestamp: old.timestamp } : {}), ...(old.message ? { message: legacyMessageToV1(old.message) } : {}) };
  return { ...rest, contextId: task.contextId || sessionId || '', status,
    history: (Array.isArray(history) ? history : []).map(legacyMessageToV1).filter(Boolean),
    artifacts: (Array.isArray(artifacts) ? artifacts : []).map(artifact => ({ ...Object.fromEntries(Object.entries(artifact || {}).filter(([key]) => !['parts', 'artifactId'].includes(key))), artifactId: artifact?.artifactId || crypto.randomUUID(), parts: (Array.isArray(artifact?.parts) ? artifact.parts : []).map(legacyPartToV1).filter(Boolean) })) };
}
function cardToV1(card) {
  const url = typeof card.url === 'string' ? (card.url.endsWith('/v1') ? card.url : card.url.replace(/\/$/, '') + '/v1') : 'http://127.0.0.1:8000/api/a2a/v1';
  return { name: card.name || 'CodingAgent', description: card.description || '', supportedInterfaces: [{ url, protocolBinding: 'JSONRPC', protocolVersion: '1.0' }], version: card.version || '1.0.0',
    capabilities: { streaming: false, pushNotifications: false }, defaultInputModes: card.defaultInputModes || ['text/plain', 'application/json'], defaultOutputModes: card.defaultOutputModes || ['text/plain', 'application/json'], skills: card.skills || [] };
}

function agentCardV1({ name = 'CodingAgent', description = 'TLAL OS ReAct Coding Agent', url = 'http://127.0.0.1:8000/api/a2a/v1', version = '1.0.0', skills = [] } = {}) {
  const legacy = agentCard({ name, description, url, version, skills });
  return cardToV1(legacy);
}

class A2AServer {
  constructor({ card = null, handler = null } = {}) {
    this.card = card || agentCard();
    this.handler = handler;
    this.tasks = new Map();
  }

  _makeTask(taskId, sessionId, userMessage) {
    return {
      id: taskId,
      sessionId,
      contextId: sessionId,
      kind: 'task',
      status: { state: 'submitted', timestamp: isoNow() },
      history: [userMessage],
      artifacts: [],
    };
  }

  async _runTask(task, goal, params) {
    task.status = { state: 'working', timestamp: isoNow() };
    if (typeof this.handler !== 'function') {
      task.status = {
        state: 'failed',
        timestamp: isoNow(),
        message: { role: 'agent', kind: 'message', messageId: crypto.randomUUID(), parts: [{ kind: 'text', text: 'No A2A task handler configured' }] },
      };
      return task;
    }
    try {
      const res = await this.handler(goal, params);
      const status = res?.status || 'complete';
      if (task.status.state === 'canceled') return task;
      const state = ['ask','waiting','paused'].includes(status) ? 'input-required' : (['complete','done'].includes(status) ? 'completed' : 'failed');
      const summary = res?.summary || res?.question || JSON.stringify(res);
      const agentMsg = { role: 'agent', kind: 'message', messageId: crypto.randomUUID(), parts: [{ kind: 'text', text: String(summary) }] };
      task.history.push(agentMsg);
      task.artifacts.push({
        artifactId: `art-${crypto.randomBytes(4).toString('hex')}`,
        name: 'react-result',
        parts: [
          { kind: 'text', text: String(summary) },
          { kind: 'data', data: res && typeof res === 'object' && !Array.isArray(res) ? res : { result: res } },
        ],
      });
      task.status = { state, timestamp: isoNow(), message: agentMsg };
    } catch (error) {
      const errMsg = { role: 'agent', kind: 'message', messageId: crypto.randomUUID(), parts: [{ kind: 'text', text: String(error?.message || error) }] };
      task.history.push(errMsg);
      task.status = { state: 'failed', timestamp: isoNow(), message: errMsg };
    }
    return task;
  }

  async handle(frame) {
    if (!frame || typeof frame !== 'object' || Array.isArray(frame) || frame.jsonrpc !== '2.0' || typeof frame.method !== 'string') {
      return {
        jsonrpc: '2.0',
        id: frame && typeof frame === 'object' ? frame.id ?? null : null,
        error: { code: -32600, message: 'Invalid A2A JSON-RPC request' },
      };
    }
    const reqId = frame.id ?? null;
    const method = frame.method;
    const params = frame.params ?? {};
    if (typeof params !== 'object' || Array.isArray(params)) return {jsonrpc:'2.0',id:reqId,error:{code:-32602,message:'A2A params must be an object'}};

    if (method === 'tasks/send' || method === 'message/send') {
      let msg = params.message || { role: 'user', parts: [{ kind: 'text', text: String(params.goal || '') }] };
      if (typeof msg === 'string') msg={role:'user',parts:[{kind:'text',text:msg}]};
      if (!msg || typeof msg !== 'object' || Array.isArray(msg)) return {jsonrpc:'2.0',id:reqId,error:{code:-32602,message:'Invalid A2A message'}};
      msg={...msg,kind:'message',messageId:msg.messageId||crypto.randomUUID()};
      const goal = extractText(msg);
      if (!goal) {
        return { jsonrpc: '2.0', id: reqId, error: { code: -32602, message: 'A2A message text is required' } };
      }
      const taskId = params.id || msg.taskId || `task-${crypto.randomBytes(6).toString('hex')}`;
      const sessionId = params.sessionId || msg.contextId || `ctx-${crypto.randomBytes(4).toString('hex')}`;
      let task = this.tasks.get(taskId);
      if (!task) {
        task = this._makeTask(taskId, sessionId, msg);
        this.tasks.set(taskId, task);
      } else {
        task.history.push(msg);
      }
      return { jsonrpc: '2.0', id: reqId, result: await this._runTask(task, goal, params) };
    }

    if (method === 'tasks/get') {
      const task = this.tasks.get(params.id);
      if (!task) return { jsonrpc: '2.0', id: reqId, error: { code: -32001, message: 'Task not found' } };
      return { jsonrpc: '2.0', id: reqId, result: task };
    }

    if (method === 'tasks/cancel') {
      const task = this.tasks.get(params.id);
      if (!task) return { jsonrpc: '2.0', id: reqId, error: { code: -32001, message: 'Task not found' } };
      if (['completed','failed','rejected','canceled'].includes(task.status.state)) return {jsonrpc:'2.0',id:reqId,error:{code:-32002,message:'Task is already terminal and cannot be canceled'}};
      task.status = { state: 'canceled', timestamp: isoNow() };
      return { jsonrpc: '2.0', id: reqId, result: task };
    }

    if (method === 'agent/authenticatedExtendedCard') {
      return { jsonrpc: '2.0', id: reqId, result: this.card };
    }

    return { jsonrpc: '2.0', id: reqId, error: { code: -32601, message: `Unsupported A2A method: ${method}` } };
  }

  /** Handle the synchronous A2A 1.0 JSON-RPC task methods. */
  async handleV1(frame) {
    const invalid = !frame || typeof frame !== 'object' || Array.isArray(frame) || frame.jsonrpc !== '2.0' || typeof frame.method !== 'string';
    const reqId = frame && typeof frame === 'object' ? frame.id ?? null : null;
    if (invalid) return { jsonrpc: '2.0', id: reqId, error: { code: -32600, message: 'Invalid A2A JSON-RPC request' } };
    const params = frame.params ?? {};
    if (!params || typeof params !== 'object' || Array.isArray(params)) return { jsonrpc: '2.0', id: reqId, error: { code: -32602, message: 'A2A params must be an object' } };
    const fail = (code, message) => ({ jsonrpc: '2.0', id: reqId, error: { code, message } });
    if (['SendStreamingMessage', 'SubscribeToTask'].includes(frame.method)) return fail(-32004, 'A2A streaming is not supported');
    if (frame.method === 'ListTasks') {
      const { pageSize = 50, historyLength = 20, includeArtifacts = false, pageToken = '', contextId, status, statusTimestampAfter } = params;
      if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) return fail(-32602, 'pageSize must be an integer from 1 to 100');
      if (!Number.isInteger(historyLength) || historyLength < 0 || historyLength > 100) return fail(-32602, 'historyLength must be an integer from 0 to 100');
      if (typeof includeArtifacts !== 'boolean') return fail(-32602, 'includeArtifacts must be a boolean');
      if (typeof pageToken !== 'string' || pageToken.length > 512) return fail(-32602, 'Invalid pageToken');
      if (contextId !== undefined && (typeof contextId !== 'string' || !contextId)) return fail(-32602, 'contextId must be a non-empty string');
      if (status !== undefined && (typeof status !== 'string' || !Object.values(V1_TASK_STATES).includes(status))) return fail(-32602, 'status must be a valid A2A task state');
      let cursor = null;
      if (pageToken) {
        try {
          const parsed = JSON.parse(Buffer.from(pageToken, 'base64url').toString('ascii'));
          if (!parsed || typeof parsed.timestamp !== 'string' || typeof parsed.id !== 'string' || !parsed.id || Object.keys(parsed).some(key => !['timestamp', 'id'].includes(key))) throw Error();
          cursor = [parsed.timestamp, parsed.id];
        } catch { return fail(-32602, 'Invalid pageToken'); }
      }
      let after = null;
      if (statusTimestampAfter !== undefined) {
        if (typeof statusTimestampAfter !== 'string' || !statusTimestampAfter.endsWith('Z') || !Number.isFinite(Date.parse(statusTimestampAfter))) return fail(-32602, 'statusTimestampAfter must be an ISO 8601 UTC timestamp');
        after = Date.parse(statusTimestampAfter);
      }
      const selected = [];
      for (const task of this.tasks.values()) {
        const wire = legacyTaskToV1(task), timestamp = wire.status.timestamp || '';
        if (contextId !== undefined && wire.contextId !== contextId) continue;
        if (status !== undefined && wire.status.state !== status) continue;
        if (after !== null && (!timestamp || Date.parse(timestamp) < after)) continue;
        if (historyLength === 0) delete wire.history;
        else wire.history = wire.history.slice(-historyLength);
        if (!includeArtifacts) delete wire.artifacts;
        selected.push({ timestamp, id: wire.id || '', task: wire });
      }
      selected.sort((a, b) => b.timestamp.localeCompare(a.timestamp) || b.id.localeCompare(a.id));
      const totalSize = selected.length;
      const paged = cursor ? selected.filter(item => item.timestamp < cursor[0] || item.timestamp === cursor[0] && item.id < cursor[1]) : selected;
      const page = paged.slice(0, pageSize);
      const nextPageToken = paged.length > page.length && page.length ? Buffer.from(JSON.stringify({ timestamp: page.at(-1).timestamp, id: page.at(-1).id }), 'ascii').toString('base64url') : '';
      return { jsonrpc: '2.0', id: reqId, result: { tasks: page.map(item => item.task), totalSize, pageSize, nextPageToken } };
    }
    if (frame.method === 'GetExtendedAgentCard') return { jsonrpc: '2.0', id: reqId, result: cardToV1(this.card) };
    const methods = { SendMessage: 'message/send', GetTask: 'tasks/get', CancelTask: 'tasks/cancel' };
    const legacyMethod = methods[frame.method];
    if (!legacyMethod) return fail(-32601, `Unsupported A2A method: ${frame.method}`);
    const legacyParams = { ...params };
    if (frame.method === 'SendMessage') {
      try { legacyParams.message = v1MessageToLegacy(params.message); }
      catch (error) { return fail(-32602, String(error.message || error)); }
      const message = legacyParams.message;
      if (message.taskId !== undefined) {
        const task = this.tasks.get(message.taskId);
        if (!task) return fail(-32001, 'Task not found');
        if (message.contextId !== undefined && message.contextId !== (task.contextId || task.sessionId)) return fail(-32602, 'A2A contextId does not match the referenced task');
        message.contextId = task.contextId || task.sessionId;
      }
    }
    const legacy = await this.handle({ jsonrpc: '2.0', id: reqId, method: legacyMethod, params: legacyParams });
    if (legacy.error) return legacy;
    if (legacy.result && typeof legacy.result === 'object' && legacy.result.status) {
      const task = legacyTaskToV1(legacy.result);
      return { ...legacy, result: frame.method === 'SendMessage' ? { task } : task };
    }
    return legacy;
  }
}

class A2AClient {
  constructor({ endpoint, fetch: request = globalThis.fetch, headers = {}, protocolVersion = '0.3' } = {}) {
    let url;
    try { url = new URL(endpoint); } catch { throw Error('Invalid A2A endpoint'); }
    const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !local) || !url.hostname || url.username || url.password || url.hash) {
      throw Error('Invalid A2A endpoint');
    }
    if (typeof request !== 'function') throw Error('Provide a fetch function for A2AClient');
    if (!['0.3', '0.3.0', '1.0'].includes(protocolVersion)) throw Error('A2A protocol version must be 0.3 or 1.0');
    this.endpoint = url.href;
    this.protocolVersion = protocolVersion === '1.0' ? '1.0' : '0.3';
    this.headers = { ...headers };
    this._request = request;
    this._nextId = 0;
  }

  async call(method, params = {}, { signal } = {}) {
    const id = ++this._nextId;
    const frame = { jsonrpc: '2.0', id, method, params };
    const resp = await this._request(this.endpoint, {
      method: 'POST',
      signal,
      headers: { 'Content-Type': 'application/json', ...this.headers, 'A2A-Version': this.protocolVersion },
      body: JSON.stringify(frame),
    });
    if (!resp.ok) throw Error(`A2A HTTP request failed (HTTP ${resp.status})`);
    const reply = await resp.json();
    if (reply?.id !== id) throw Error('A2A response identity mismatch');
    if (reply.error) throw Error(reply.error.message || 'A2A call failed');
    return reply.result;
  }

  sendTask(goal, { taskId, sessionId, metadata, signal } = {}) {
    const message = this.protocolVersion === '1.0'
      ? { role: 'ROLE_USER', messageId: crypto.randomUUID(), parts: [{ text: String(goal), mediaType: 'text/plain' }] }
      : { role: 'user', kind: 'message', messageId: crypto.randomUUID(), parts: [{ kind: 'text', text: String(goal) }] };
    const params = { message };
    if (taskId) params.message.taskId = taskId;
    if (sessionId) params.message.contextId = sessionId;
    if (metadata) params.metadata = metadata;
    const request = this.call(this.protocolVersion === '1.0' ? 'SendMessage' : 'message/send', params, { signal });
    return this.protocolVersion === '1.0' ? request.then(result => result?.task || result?.message || result) : request;
  }

  getTask(taskId, options) {
    return this.call(this.protocolVersion === '1.0' ? 'GetTask' : 'tasks/get', { id: taskId }, options);
  }

  cancelTask(taskId, options) {
    return this.call(this.protocolVersion === '1.0' ? 'CancelTask' : 'tasks/cancel', { id: taskId }, options);
  }

  listTasks({ contextId, status, statusTimestampAfter, pageSize = 50, pageToken, historyLength = 20, includeArtifacts = false, signal } = {}) {
    if (this.protocolVersion !== '1.0') throw Error('Task listing requires A2A protocol version 1.0');
    if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100) throw Error('A2A pageSize must be 1..100');
    if (!Number.isInteger(historyLength) || historyLength < 0 || historyLength > 100) throw Error('A2A historyLength must be 0..100');
    const params = { pageSize, historyLength, includeArtifacts: Boolean(includeArtifacts) };
    if (contextId !== undefined) params.contextId = String(contextId);
    if (status !== undefined) params.status = status;
    if (statusTimestampAfter !== undefined) params.statusTimestampAfter = statusTimestampAfter;
    if (pageToken !== undefined) params.pageToken = pageToken;
    return this.call('ListTasks', params, { signal });
  }
}

function a2aDelegationTool(client, { name = 'delegate_a2a', description = 'Delegate a sub-goal to a remote or local A2A agent.' } = {}) {
  return {
    name,
    description,
    parameters: {
      type: 'object',
      properties: {
        goal: { type: 'string', description: 'Goal to delegate to the A2A agent' },
        sessionId: { type: 'string', description: 'Optional A2A session/context ID' },
      },
      required: ['goal'],
    },
    async execute(args = {}, context = {}) {
      const goal = String(args.goal || '').trim();
      if (!goal) throw Error('goal is required');
      if (client instanceof A2AServer) {
        const res = await client.handle({
          jsonrpc: '2.0',
          id: 1,
          method: 'tasks/send',
          params: { sessionId: args.sessionId || context.sessionId, message: { role: 'user', kind:'message',messageId:crypto.randomUUID(), parts: [{ kind: 'text', text: goal }] } },
        });
        if (res.error) throw Error(res.error.message || 'A2A delegation failed');
        return res.result;
      }
      return client.sendTask(goal, { sessionId: args.sessionId || context.sessionId, signal: context.signal });
    },
  };
}

module.exports = { agentCard, agentCardV1, A2AServer, A2AClient, a2aDelegationTool };
