'use strict';

const https = require('node:https');
const { randomInt } = require('node:crypto');
const redactSecrets = require('./agent-library.cjs').redactSecrets;

const TOKEN_KEY = 'telegram:botToken';
const CHAT_KEY = 'telegram:pairedChatId';
const PAIR_KEY = 'telegram:pairCode';
const OFFSET_KEY = 'telegram:updateOffset';

function api(token, method, params = {}, timeout = 35_000, signal = undefined) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(Object.assign(Error('Telegram request was cancelled.'), { name: 'AbortError' }));
    const body = Buffer.from(JSON.stringify(params));
    const request = https.request({
      hostname: 'api.telegram.org', path: `/bot${token}/${method}`, method: 'POST',
      headers: { 'content-type': 'application/json', 'content-length': body.length }, timeout, ...(signal ? { signal } : {})
    }, response => {
      const chunks = []; let size = 0;
      response.on('data', chunk => { size += chunk.length; if (size <= 1_000_000) chunks.push(chunk); });
      response.on('end', () => {
        if (size > 1_000_000) return reject(Error('Telegram response exceeded its size limit.'));
        let value;
        try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { return reject(Error('Telegram returned invalid JSON.')); }
        if (!response.statusCode || response.statusCode < 200 || response.statusCode >= 300 || value.ok !== true) return reject(Error(`Telegram ${method} failed (${response.statusCode || 'network'}).`));
        resolve(value.result);
      });
    });
    request.on('timeout', () => request.destroy(Error('Telegram request timed out.')));
    request.on('error', reject);
    request.end(body);
  });
}

function safeText(value, limit = 3500) {
  return String(value || '').replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').slice(0, limit);
}

class TelegramBridge {
  constructor({ context, vscode, output, getState, run, stop, pause, listSessions, getMultiplexer, approveRemoteRun, approvalLocation = 'VS Code', taskCommands = ['status', 'pause', 'stop'] }) {
    Object.assign(this, { context, vscode, output, getState, run, stop, pause, listSessions, getMultiplexer, approveRemoteRun, approvalLocation });
    this.taskCommands = Array.isArray(taskCommands) ? taskCommands.filter(action => ['status', 'pause', 'stop'].includes(action)) : ['status', 'pause', 'stop'];
    this.closed = false;
    this.offset = 0;
    this.pollGeneration = 0;
    this.pollAbortController = null;
    this.pollPromise = null;
    this.restartAfterPoll = false;
  }

  async configure() {
    const existing = await this.context.secrets.get(TOKEN_KEY);
    const token = await this.vscode.window.showInputBox({
      title: 'RabbitHole · Telegram bot token', password: true, ignoreFocusOut: true,
      value: existing || '', prompt: 'Create a private bot with @BotFather. The token is stored in VS Code SecretStorage.'
    });
    if (token === undefined) return;
    const clean = token.trim();
    if (!/^\d{5,15}:[A-Za-z0-9_-]{20,}$/.test(clean)) throw Error('That does not look like a Telegram Bot API token.');
    await this.connect(clean);
  }

  async connect(token) {
    const clean = String(token || '').trim();
    if (!/^\d{5,15}:[A-Za-z0-9_-]{20,}$/.test(clean)) throw Error('That does not look like a Telegram Bot API token.');
    // Validate a replacement before disrupting a working connection.
    const me = await api(clean, 'getMe', {});
    const previous = await this.context.secrets.get(TOKEN_KEY);
    await this.disconnect(false);
    if (previous !== clean) {
      this.offset = 0;
      await this.context.globalState.update(OFFSET_KEY, undefined);
    }
    await this.context.secrets.store(TOKEN_KEY, clean);
    const pair = { code: String(randomInt(100000, 1_000_000)), expiresAt: Date.now() + 10 * 60_000 };
    await this.context.globalState.update(PAIR_KEY, pair);
    await this.context.globalState.update(CHAT_KEY, undefined);
    this.output.appendLine(`Telegram bot connected: @${me.username || 'bot'}; awaiting private-chat pairing.`);
    this.startPolling();
    const message = `Telegram bot @${me.username || 'bot'} is ready. Send /pair ${pair.code} to it from your private phone chat.`;
    this.output.appendLine(message);
    this.vscode?.window?.showInformationMessage(message);
  }

  async disconnect(clearToken = true) {
    this.closed = true;
    this.pollGeneration++;
    this.restartAfterPoll = false;
    this.pollAbortController?.abort();
    if (this.pollPromise) await this.pollPromise.catch(() => {});
    if (clearToken) {
      await this.context.secrets.delete(TOKEN_KEY);
      await this.context.globalState.update(CHAT_KEY, undefined);
      await this.context.globalState.update(PAIR_KEY, undefined);
    }
  }

  startPolling() {
    this.closed = false;
    if (this.pollPromise) {
      this.restartAfterPoll = true;
      return;
    }
    const generation = this.pollGeneration;
    const abortController = new AbortController();
    this.pollAbortController = abortController;
    let promise;
    promise = this.pollLoop(generation, abortController.signal).finally(() => {
      if (this.pollPromise === promise) this.pollPromise = null;
      if (this.pollAbortController === abortController) this.pollAbortController = null;
      if (this.restartAfterPoll && !this.closed) {
        this.restartAfterPoll = false;
        this.startPolling();
      }
    });
    this.pollPromise = promise;
  }

  isCurrentPoll(generation, signal) {
    return !this.closed && !signal?.aborted && generation === this.pollGeneration;
  }

  async pollLoop(generation, signal) {
    const savedOffset = Number(await this.context.globalState.get(OFFSET_KEY, 0));
    if (!this.isCurrentPoll(generation, signal)) return;
    this.offset = Number.isSafeInteger(savedOffset) && savedOffset > 0 ? savedOffset : 0;
    while (this.isCurrentPoll(generation, signal)) {
      const token = await this.context.secrets.get(TOKEN_KEY);
      if (!token || !this.isCurrentPoll(generation, signal)) break;
      try {
        const updates = await api(token, 'getUpdates', { offset: this.offset, timeout: 25, allowed_updates: ['message'] }, 35_000, signal);
        for (const update of updates || []) {
          if (!this.isCurrentPoll(generation, signal)) break;
          const updateId = Number(update?.update_id);
          if (!Number.isSafeInteger(updateId) || updateId < 0) continue;
          this.offset = Math.max(this.offset, updateId + 1);
          await this.context.globalState.update(OFFSET_KEY, this.offset);
          if (this.isCurrentPoll(generation, signal)) await this.handleUpdate(update, token, generation, signal);
        }
      } catch (error) {
        if (this.isCurrentPoll(generation, signal)) {
          this.output.appendLine(`Telegram polling paused: ${safeText(error.message, 180)}`);
          await new Promise(resolve => {
            const finish = () => { clearTimeout(timer); signal?.removeEventListener('abort', finish); resolve(); };
            const timer = setTimeout(finish, 10_000);
            signal?.addEventListener('abort', finish, { once: true });
          });
        }
      }
    }
  }

  async reply(token, chatId, text, signal) {
    const chunks = safeText(redactSecrets(text), 12000).match(/[\s\S]{1,3800}/g) || [''];
    for (const chunk of chunks) {
      if (signal?.aborted) return;
      await api(token, 'sendMessage', { chat_id: chatId, text: chunk, disable_web_page_preview: true }, 35_000, signal);
    }
  }

  async handleUpdate(update, token, generation = this.pollGeneration, signal) {
    const message = update?.message, chat = message?.chat, from = message?.from;
    if (chat?.type !== 'private' || String(chat.id) !== String(from?.id) || typeof message.text !== 'string') return;
    const current = () => this.isCurrentPoll(generation, signal);
    const send = text => this.reply(token, chat.id, text, signal);
    if (!current()) return;
    const chatId = String(chat.id), paired = await this.context.globalState.get(CHAT_KEY);
    if (!current()) return;
    const input = message.text.trim();
    if (!paired) {
      const match = input.match(/^\/pair(?:@\w+)?\s+(\d{6})$/);
      const pair = await this.context.globalState.get(PAIR_KEY);
      if (!current()) return;
      if (!match || !pair || pair.expiresAt < Date.now() || match[1] !== pair.code) return;
      await this.context.globalState.update(CHAT_KEY, chatId);
      if (!current()) return;
      await this.context.globalState.update(PAIR_KEY, undefined);
      const taskUsage = this.taskCommands.length ? ` /task <id> ${this.taskCommands.join('|')}` : '';
      await send(`Paired with this RabbitHole host. Commands: /status, /sessions, /run <goal>, /resume [session-id] [follow-up], /pause, /stop, /tasks${taskUsage}, /help.`);
      return;
    }
    if (chatId !== String(paired)) return;
    const [commandRaw, ...rest] = input.split(/\s+/), command = commandRaw.split('@')[0].toLowerCase(), argument = rest.join(' ').trim();
    const taskUsage = this.taskCommands.length ? `, /task <id> ${this.taskCommands.join('|')}` : '';
    try {
      if (command === '/help' || command === '/start') return send(`Commands: /status, /sessions, /run <goal>, /resume [session-id] [follow-up], /pause, /stop, /tasks${taskUsage}, /disconnect. Runs use the configured provider and permissions; action approvals remain in ${this.approvalLocation}.`);
      if (command === '/disconnect') { await this.context.globalState.update(CHAT_KEY, undefined); return current() ? send('Phone pairing removed. Restart the Telegram bridge to pair a chat again.') : undefined; }
      if (command === '/status') {
        const state = this.getState();
        return send(`Workspace: ${state.workspace || 'none'}\nSession: ${state.session || 'none'} (${state.sessionStatus || 'idle'})\nRunning: ${state.running ? 'yes' : 'no'}\nPermissions: edits ${state.allowEdits ? 'on' : 'off'}, commands ${state.allowCommands ? 'on' : 'off'}\nProvider: ${state.providerDisplay || state.provider || 'configured provider'}`);
      }
      if (command === '/sessions') {
        const sessions = await this.listSessions();
        return current() ? send(sessions.length ? sessions.slice(0, 20).map(item => `${item.id} · ${item.status} · ${safeText(item.goal, 120)}`).join('\n') : 'No saved sessions.') : undefined;
      }
      if (command === '/run') {
        if (!argument) return send('Usage: /run <goal>');
        if (this.getState().running || this.getState().preparing) return send('A run is already active. Use /pause or /stop first.');
        if (this.approveRemoteRun && !await this.approveRemoteRun({ command: 'run', goal: argument, workspace: this.getState().workspace, editorContext: this.getState().editorContextSummary })) return current() ? send('Run request was declined by the local operator.') : undefined;
        if (!current()) return;
        await send(`Starting in ${this.getState().workspace || 'the active workspace'} with the current permissions. Action approvals are handled in ${this.approvalLocation}.`);
        if (!current()) return;
        void this.run({ goal: argument, executionMode: this.getState().sessionMode || 'build', edits: this.getState().allowEdits, commands: this.getState().allowCommands }).catch(error => send(`Run could not start: ${safeText(error.message, 500)}`).catch(() => {}));
        return;
      }
      if (command === '/resume') {
        const state = this.getState();
        if (state.running || state.preparing) return send('A run is already active.');
        let session = state.session, followUp = argument;
        const [candidate, ...tail] = argument.split(/\s+/).filter(Boolean);
        if (candidate) {
          const sessions = await this.listSessions();
          if (!current()) return;
          if (sessions.some(item => item.id === candidate)) { session = candidate; followUp = tail.join(' '); }
        }
        if (!session) return send('No session is selected. Use /sessions, then /resume <session-id> [follow-up].');
        if (this.approveRemoteRun && !await this.approveRemoteRun({ command: 'resume', session, followUp, workspace: state.workspace, editorContext: state.editorContextSummary })) return current() ? send('Resume request was declined by the local operator.') : undefined;
        if (!current()) return;
        await send(`Resuming session ${session}. Action approvals are handled in ${this.approvalLocation}.`);
        if (!current()) return;
        void this.run({ goal: followUp, resume: true, session, edits: state.allowEdits, commands: state.allowCommands }).catch(error => send(`Resume could not start: ${safeText(error.message, 500)}`).catch(() => {}));
        return;
      }
      if (command === '/pause') { const paused = await this.pause(); return current() ? send(paused ? 'Pause requested.' : 'No active run to pause.') : undefined; }
      if (command === '/stop') { const stopped = await this.stop(); return current() ? send(stopped ? 'Stop requested.' : 'No active run to stop.') : undefined; }
      if (command === '/tasks') {
        const mux = await this.getMultiplexer(), tasks = mux?.tasks || [];
        return current() ? send(tasks.length ? tasks.slice(0, 30).map(task => `${task.id} · ${task.status} · ${safeText(task.title || task.goal, 100)}`).join('\n') : 'No multiplexer tasks loaded.') : undefined;
      }
      if (command === '/task') {
        const [id, action] = rest;
        if (!id || !this.taskCommands.includes(action)) return send(`Usage: /task <id> ${this.taskCommands.join('|') || 'status'}`);
        const mux = await this.getMultiplexer(), task = mux?.task?.(id);
        if (!current()) return;
        if (!task) return send('Task not found in the open Multiplexer project.');
        if (action === 'status') return send(`${task.id} · ${task.status}\n${safeText(task.summary || task.lastError || task.goal, 1000)}`);
        const callback = action === 'pause' ? mux.pauseTaskCallback : mux.stopTaskCallback;
        if (typeof callback !== 'function') return send(`Task ${action} is not available from this host.`);
        const accepted = await callback.call(mux, id);
        return current() ? send(accepted ? `Task ${action} requested.` : 'Task is not running.') : undefined;
      }
      return send('Unknown command. Send /help.');
    } catch (error) { return current() ? send(`Command failed: ${safeText(error.message, 500)}`) : undefined; }
  }

  async publish(event) {
    const token = await this.context.secrets.get(TOKEN_KEY), chatId = await this.context.globalState.get(CHAT_KEY);
    if (!token || !chatId || this.closed) return;
    const task = event?.taskId ? `Task ${event.taskId}: ` : '';
    let text = '';
    if (event?.kind === 'session') text = `${task}started ${event.session?.goal || 'agent session'} (${event.session?.id || ''})`;
    else if (event?.kind === 'result' && event.result?.summary) text = `${task}${event.result.summary}`;
    else if (event?.kind === 'result' && event.result?.question) text = `${task}Agent needs input: ${event.result.question}`;
    else if (event?.kind === 'idle') text = `${task}Agent paused and is waiting for input.`;
    else if (event?.kind === 'status' && /complete|failed|paused|waiting|cancel/i.test(event.text || '')) text = `${task}${event.text}`;
    if (text) await this.reply(token, chatId, text).catch(error => this.output.appendLine(`Telegram notification failed: ${safeText(error.message, 160)}`));
  }
}

module.exports = { TelegramBridge, TOKEN_KEY, CHAT_KEY, PAIR_KEY, OFFSET_KEY, safeText };
