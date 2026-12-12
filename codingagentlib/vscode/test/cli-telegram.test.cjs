'use strict';

const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const TelegramCli = require('../src/cli-telegram.cjs');
const { TelegramBridge, CHAT_KEY } = require('../src/telegram.cjs');

const TOKEN_ENV = 'RABBITHOLE_TEST_TELEGRAM_TOKEN';
const TOKEN = '12345:abcdefghijklmnopqrstuvwx';

test('CLI Telegram storage root matches the documented archive path and explicit overrides', () => {
  const previousXdg = process.env.XDG_CONFIG_HOME, previousStorage = process.env.RABBITHOLE_TELEGRAM_STORAGE;
  const xdgRoot = path.join(os.tmpdir(), 'rabbithole-xdg'), customStorage = path.join(os.tmpdir(), 'rabbithole-telegram-custom'), explicitStorage = path.join(os.tmpdir(), 'explicit-telegram');
  try {
    process.env.XDG_CONFIG_HOME = xdgRoot;
    delete process.env.RABBITHOLE_TELEGRAM_STORAGE;
    assert.equal(TelegramCli.storageRoot(), path.join(xdgRoot, 'rabbithole-cli', 'telegram'));
    process.env.RABBITHOLE_TELEGRAM_STORAGE = customStorage;
    assert.equal(TelegramCli.storageRoot(), path.resolve(customStorage));
    assert.equal(TelegramCli.storageRoot({ telegramStorage: explicitStorage }), path.resolve(explicitStorage));
  } finally {
    if (previousXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = previousXdg;
    if (previousStorage === undefined) delete process.env.RABBITHOLE_TELEGRAM_STORAGE; else process.env.RABBITHOLE_TELEGRAM_STORAGE = previousStorage;
  }
});

async function waitForOutput(child, read, needle, timeoutMs = 8000) {
  if (read().includes(needle)) return;
  if (child.exitCode !== null || child.signalCode !== null) throw Error(`Child exited before output ${needle} (${child.exitCode ?? child.signalCode}).`);
  await new Promise((resolve, reject) => {
    const timer = setTimeout(() => finish(Error('Timed out waiting for child output: ' + needle)), timeoutMs);
    const onData = () => { if (read().includes(needle)) finish(); };
    const onExit = (code, signal) => finish(Error(`Child exited before output ${needle} (${code ?? signal}).`));
    function finish(error) {
      clearTimeout(timer);
      child.stdout.off('data', onData);
      child.off('exit', onExit);
      error ? reject(error) : resolve();
    }
    child.stdout.on('data', onData);
    child.once('exit', onExit);
  });
}

function waitForExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) return Promise.resolve(child.exitCode ?? child.signalCode);
  return new Promise(resolve => child.once('exit', (code, signal) => resolve(code ?? signal)));
}

function spawnService(workspace, storage, preload) {
  const modulePath = path.resolve(__dirname, '../src/cli-telegram.cjs');
  const script = `
    const { serve } = require(${JSON.stringify(modulePath)});
    const controller = { running: false, notify() {}, requestPause() { return false; }, async stop() { return false; } };
    const host = { provider: { config: { transport: 'openai', model: 'test-model' } }, controller, notify() {}, commands: [],
      async sessions() { return []; }, async session() { return null; }, async prepareContext() { return {}; } };
    serve({ host, values: { telegramStorage: process.env.RABBITHOLE_TELEGRAM_STORAGE }, workspace: process.cwd(),
      confirmRemoteRun: async () => false, output: { write(value) { process.stdout.write(String(value)); } } })
      .then(() => process.stdout.write('SERVE_RETURNED\\n'))
      .catch(error => { process.stderr.write(String(error.stack || error) + '\\n'); process.exitCode = 1; });
  `;
  const extra = process.env.NODE_OPTIONS ? process.env.NODE_OPTIONS + ' ' : '';
  return spawn(process.execPath, ['-e', script], {
    cwd: workspace,
    env: { ...process.env, RABBITHOLE_TELEGRAM_STORAGE: storage, [TOKEN_ENV]: TOKEN,
      RABBITHOLE_TELEGRAM_TOKEN_ENV: TOKEN_ENV, NODE_OPTIONS: extra + '--require ' + preload },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

test('CLI Telegram service locks out a second poller and disconnect stops it before clearing private state', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-telegram-'));
  const workspace = path.join(root, 'workspace'), storage = path.join(root, 'storage');
  await fs.mkdir(workspace);
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const preload = path.join(root, 'telegram-https-mock.cjs');
  await fs.writeFile(preload, String.raw`
    const https = require('node:https');
    const { EventEmitter } = require('node:events');
    https.request = (options, callback) => {
      const request = new EventEmitter();
      request.end = () => {
        const method = options.path.split('/').at(-1);
        if (method === 'getUpdates') {
          const keepAlive = setInterval(() => {}, 1000);
          const abort = () => { clearInterval(keepAlive); const error = Error('request aborted'); error.name = 'AbortError'; request.emit('error', error); };
          if (options.signal?.aborted) abort(); else options.signal?.addEventListener('abort', abort, { once: true });
          return;
        }
        const response = new EventEmitter();
        response.statusCode = 200;
        const result = method === 'getMe' ? { username: 'cli-test-bot' } : true;
        setImmediate(() => {
          callback(response);
          response.emit('data', Buffer.from(JSON.stringify({ ok: true, result })));
          response.emit('end');
        });
      };
      request.destroy = error => request.emit('error', error);
      return request;
    };
  `);

  const first = spawnService(workspace, storage, preload);
  let firstStdout = '', firstStderr = '';
  first.stdout.on('data', chunk => { firstStdout += chunk; });
  first.stderr.on('data', chunk => { firstStderr += chunk; });
  t.after(() => { if (first.exitCode === null) first.kill('SIGKILL'); });
  await waitForOutput(first, () => firstStdout, 'Telegram bridge running.');

  const stateFile = path.join(storage, 'state.json');
  const previousToken = process.env[TOKEN_ENV];
  process.env[TOKEN_ENV] = TOKEN;
  let tokenAvailable, disconnected;
  try {
    tokenAvailable = await TelegramCli.localCommand('status', { telegramStorage: storage, telegramTokenEnv: TOKEN_ENV }, { write() {} });
  } finally {
    if (previousToken === undefined) delete process.env[TOKEN_ENV];
    else process.env[TOKEN_ENV] = previousToken;
  }
  assert.equal(tokenAvailable.service, 'running');
  assert.equal(tokenAvailable.tokenAvailable, true);
  assert.equal(tokenAvailable.pendingPairing, true);
  assert.equal((await fs.stat(stateFile)).mode & 0o777, 0o600);
  assert.equal((await fs.stat(storage)).mode & 0o777, 0o700);
  assert.doesNotMatch(await fs.readFile(stateFile, 'utf8'), new RegExp(TOKEN));

  const second = spawnService(workspace, storage, preload);
  let secondStderr = '';
  second.stderr.on('data', chunk => { secondStderr += chunk; });
  const secondExit = await waitForExit(second);
  assert.equal(secondExit, 1);
  assert.match(secondStderr, /another Telegram CLI service/i);

  disconnected = await TelegramCli.localCommand('disconnect', { telegramStorage: storage, telegramTokenEnv: TOKEN_ENV }, { write() {} });
  assert.equal(disconnected.service, 'stopped');
  assert.equal(disconnected.stoppedService, true);
  assert.equal(disconnected.paired, false);
  assert.equal(disconnected.pendingPairing, false);
  await waitForOutput(first, () => firstStdout, 'SERVE_RETURNED');
  const firstExit = await waitForExit(first);
  assert.equal(firstExit, 0, firstStderr);
  assert.doesNotMatch(await fs.readFile(stateFile, 'utf8'), /pairedChatId|pairCode|updateOffset/);
  await assert.rejects(fs.access(path.join(storage, 'serve.lock')));
});

test('CLI Telegram status rejects symlinked state and never accepts a disk token', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-telegram-state-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const target = path.join(root, 'target.json'), state = path.join(root, 'state.json');
  const alreadyStopped = await TelegramCli.localCommand('disconnect', { telegramStorage: root }, { write() {} });
  assert.equal(alreadyStopped.service, 'stopped');
  assert.equal(alreadyStopped.stoppedService, false);
  await fs.rm(state, { force: true });
  await fs.writeFile(target, '{}', { mode: 0o600 });
  await fs.symlink(target, state);
  await assert.rejects(TelegramCli.localCommand('status', { telegramStorage: root }, { write() {} }), /regular file/i);
  await fs.rm(state);
  await fs.writeFile(state, JSON.stringify({ 'telegram:botToken': TOKEN }), { mode: 0o600 });
  await assert.rejects(TelegramCli.localCommand('status', { telegramStorage: root }, { write() {} }), /forbidden credential/i);
});

test('CLI task chat exposes status and locally approved stop, but not pause', async () => {
  const state = new Map([[CHAT_KEY, '8']]), replies = [], approvals = [], stopped = [];
  const context = {
    globalState: { get: async (key, fallback) => state.has(key) ? state.get(key) : fallback, update: async (key, value) => value === undefined ? state.delete(key) : state.set(key, value) },
    secrets: { async get() { return undefined; } },
  };
  const bridge = new TelegramBridge({
    context,
    output: { appendLine() {} },
    taskCommands: ['status', 'stop'],
    approveRemoteRun: async request => { approvals.push(request); return true; },
    getMultiplexer: async () => ({
      task: id => id === 'task-1' ? { id, status: 'running', title: 'CLI task', summary: 'Building' } : null,
      stopTaskCallback: async id => {
        const approved = await bridge.approveRemoteRun({ command: 'task stop', taskId: id, taskTitle: 'CLI task', detail: 'Stop the active CLI task.' });
        if (approved) stopped.push(id);
        return approved;
      },
    }),
  });
  bridge.reply = async (_token, chatId, message) => replies.push({ chatId: String(chatId), message });

  await bridge.handleUpdate({ message: { chat: { id: 8, type: 'private' }, from: { id: 8 }, text: '/task task-1 pause' } }, 'bot-token');
  assert.match(replies.at(-1).message, /status\|stop/);
  assert.deepEqual(stopped, []);
  await bridge.handleUpdate({ message: { chat: { id: 8, type: 'private' }, from: { id: 8 }, text: '/task task-1 status' } }, 'bot-token');
  assert.match(replies.at(-1).message, /task-1 · running\nBuilding/);
  await bridge.handleUpdate({ message: { chat: { id: 8, type: 'private' }, from: { id: 8 }, text: '/task task-1 stop' } }, 'bot-token');
  assert.deepEqual(approvals, [{ command: 'task stop', taskId: 'task-1', taskTitle: 'CLI task', detail: 'Stop the active CLI task.' }]);
  assert.deepEqual(stopped, ['task-1']);
  assert.match(replies.at(-1).message, /Task stop requested/);
});
