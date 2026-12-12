'use strict';

const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const https = require('node:https');
const { test } = require('node:test');
const { TelegramBridge, CHAT_KEY, OFFSET_KEY, PAIR_KEY, TOKEN_KEY } = require('../src/telegram.cjs');

function context() {
  const state = new Map(), secrets = new Map();
  return {
    state, secretsMap: secrets,
    globalState: {
      get: async (key, fallback) => state.has(key) ? state.get(key) : fallback,
      update: async (key, value) => { if (value === undefined) state.delete(key); else state.set(key, value); },
    },
    secrets: {
      get: async key => secrets.get(key),
      store: async (key, value) => { secrets.set(key, value); },
      delete: async key => { secrets.delete(key); },
    },
  };
}

function privateMessage(chatId, text) {
  return { update_id: chatId, message: { chat: { id: chatId, type: 'private' }, from: { id: chatId }, text } };
}

test('Telegram commands require private pairing and local approval before run or resume', async t => {
  const saved = context(), replies = [], requests = [], runs = [], taskActions = [];
  let approve = false, paused = 0, stopped = 0;
  const bridge = new TelegramBridge({
    context: saved,
    output: { appendLine() {} },
    getState: () => ({ workspace: '/work/project', session: 'session-local', sessionStatus: 'paused', sessionMode: 'build', allowEdits: true, allowCommands: false, running: false }),
    approveRemoteRun: async request => { requests.push(request); return approve; },
    run: async request => { runs.push(request); },
    pause: async () => { paused++; return true; },
    stop: async () => { stopped++; return true; },
    listSessions: async () => [{ id: 'session-local', status: 'paused', goal: 'Inspect the project' }],
    getMultiplexer: async () => ({
      tasks: [{ id: 'task-1', status: 'running', title: 'Build' }],
      task: id => id === 'task-1' ? { id, status: 'running', title: 'Build' } : null,
      pauseTaskCallback: async id => { taskActions.push(['pause', id]); return true; },
      stopTaskCallback: async id => { taskActions.push(['stop', id]); return true; },
    }),
  });
  bridge.reply = async (_token, chatId, message) => { replies.push({ chatId: String(chatId), message }); };
  await saved.globalState.update(PAIR_KEY, { code: '654321', expiresAt: Date.now() + 60_000 });

  await bridge.handleUpdate({ message: { chat: { id: 8, type: 'group' }, from: { id: 8 }, text: '/pair 654321' } }, 'bot-token');
  assert.equal(await saved.globalState.get(CHAT_KEY), undefined, 'group pairing is ignored');
  await bridge.handleUpdate(privateMessage(8, '/pair 654321'), 'bot-token');
  assert.equal(await saved.globalState.get(CHAT_KEY), '8');
  assert.equal(await saved.globalState.get(PAIR_KEY), undefined);
  assert.match(replies.at(-1).message, /\/status.*\/run/s);

  const replyCount = replies.length;
  await bridge.handleUpdate(privateMessage(9, '/status'), 'bot-token');
  assert.equal(replies.length, replyCount, 'a different private chat cannot use the paired bot');
  await bridge.handleUpdate(privateMessage(8, '/status'), 'bot-token');
  assert.match(replies.at(-1).message, /\/work\/project/);
  await bridge.handleUpdate(privateMessage(8, '/sessions'), 'bot-token');
  assert.match(replies.at(-1).message, /session-local · paused/);

  await bridge.handleUpdate(privateMessage(8, '/run inspect the project'), 'bot-token');
  assert.equal(runs.length, 0, 'declined remote runs never reach the host');
  assert.equal(requests[0].command, 'run');
  assert.match(replies.at(-1).message, /declined by the local operator/i);
  approve = true;
  await bridge.handleUpdate(privateMessage(8, '/run inspect the project'), 'bot-token');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(runs[0].goal, 'inspect the project');
  assert.equal(runs[0].executionMode, 'build');

  await bridge.handleUpdate(privateMessage(8, '/resume continue with tests'), 'bot-token');
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(requests.at(-1).command, 'resume');
  assert.equal(runs.at(-1).resume, true);
  assert.equal(runs.at(-1).session, 'session-local');
  assert.equal(runs.at(-1).goal, 'continue with tests');

  await bridge.handleUpdate(privateMessage(8, '/pause'), 'bot-token');
  await bridge.handleUpdate(privateMessage(8, '/stop'), 'bot-token');
  assert.equal(paused, 1);
  assert.equal(stopped, 1);
  await bridge.handleUpdate(privateMessage(8, '/tasks'), 'bot-token');
  assert.match(replies.at(-1).message, /task-1 · running/);
  await bridge.handleUpdate(privateMessage(8, '/task task-1 pause'), 'bot-token');
  await bridge.handleUpdate(privateMessage(8, '/task task-1 stop'), 'bot-token');
  assert.deepEqual(taskActions, [['pause', 'task-1'], ['stop', 'task-1']]);
});

test('disconnecting while a remote run awaits approval prevents the stale request from starting', async () => {
  const saved = context();
  let releaseApproval, approvalStarted, runCount = 0;
  const approved = new Promise(resolve => { releaseApproval = resolve; });
  const started = new Promise(resolve => { approvalStarted = resolve; });
  const bridge = new TelegramBridge({
    context: saved,
    output: { appendLine() {} },
    getState: () => ({ workspace: '/work/project', running: false, preparing: false }),
    approveRemoteRun: async () => { approvalStarted(); return approved; },
    run: async () => { runCount++; },
  });
  bridge.reply = async () => {};
  await saved.globalState.update(CHAT_KEY, '8');

  const handling = bridge.handleUpdate(privateMessage(8, '/run inspect the project'), 'bot-token');
  await started;
  await bridge.disconnect(false);
  releaseApproval(true);
  await handling;
  assert.equal(runCount, 0);
});

test('reconnecting Telegram aborts the old long poll and starts polling the new bot', async t => {
  const originalRequest = https.request, requests = [];
  t.after(() => { https.request = originalRequest; });
  https.request = (options, callback) => {
    const request = new EventEmitter();
    request.end = () => {
      const match = options.path.match(/^\/bot([^/]+)\/([^/]+)$/);
      assert.ok(match, 'Telegram API path has the expected fixed host and method');
      const [, token, method] = match;
      if (method === 'getUpdates') {
        requests.push({ token, signal: options.signal });
        options.signal?.addEventListener('abort', () => {
          const error = Error('request aborted');
          error.name = 'AbortError';
          request.emit('error', error);
        }, { once: true });
        return;
      }
      const result = method === 'getMe' ? { username: 'test-bot' } : true;
      const response = new EventEmitter();
      response.statusCode = 200;
      setImmediate(() => {
        callback(response);
        response.emit('data', Buffer.from(JSON.stringify({ ok: true, result })));
        response.emit('end');
      });
    };
    request.destroy = error => request.emit('error', error);
    return request;
  };

  const saved = context(), messages = [];
  const bridge = new TelegramBridge({
    context: saved, output: { appendLine: message => messages.push(message) },
    getState: () => ({}), run: async () => {},
  });
  t.after(() => bridge.disconnect(false));
  const firstToken = '12345:abcdefghijklmnopqrstuvwx';
  const secondToken = '67890:zyxwvutsrqponmlkjihgfedc';
  await bridge.connect(firstToken);
  for (let attempt = 0; requests.length < 1 && attempt < 50; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].token, firstToken);
  assert.ok(requests[0].signal, 'the active long poll has an abort signal');

  await bridge.connect(secondToken);
  for (let attempt = 0; requests.length < 2 && attempt < 50; attempt++) await new Promise(resolve => setTimeout(resolve, 5));
  assert.equal(requests.length, 2);
  assert.equal(requests[1].token, secondToken);
  assert.equal(requests[0].signal.aborted, true);
  assert.equal(await saved.secrets.get(TOKEN_KEY), secondToken);
  assert.equal(await saved.globalState.get(OFFSET_KEY, 0), 0);
  assert.ok(messages.some(message => /awaiting private-chat pairing/i.test(message)));
});
