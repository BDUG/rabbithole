'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { processIdentity, processMatches } = require('./multiplexer-cli-supervisor.cjs');
const { TelegramBridge, TOKEN_KEY, CHAT_KEY, PAIR_KEY, OFFSET_KEY } = require('./telegram.cjs');

const STATE_LIMIT = 128 * 1024;
const SERVICE_LOCK = 'serve.lock';
const DISCONNECT_MARKER = 'disconnect.request.json';

function storageRoot(values = {}) {
  if (values.telegramStorage) return path.resolve(values.telegramStorage);
  if (process.env.RABBITHOLE_TELEGRAM_STORAGE) return path.resolve(process.env.RABBITHOLE_TELEGRAM_STORAGE);
  const configRoot = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), '.config');
  return path.resolve(configRoot, 'rabbithole-cli', 'telegram');
}

async function privateDirectory(directory, create = true) {
  if (create) await fs.mkdir(directory, { recursive: true, mode: 0o700 });
  const stat = await fs.lstat(directory);
  if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('Telegram storage must be a real private directory: ' + directory);
  if (process.platform !== 'win32') await fs.chmod(directory, 0o700);
  return directory;
}

async function writePrivateJson(file, value) {
  const temporary = file + '.' + crypto.randomUUID() + '.tmp';
  const content = JSON.stringify(value, null, 2) + '\n';
  try {
    await fs.writeFile(temporary, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    await fs.rename(temporary, file);
    if (process.platform !== 'win32') await fs.chmod(file, 0o600);
  } catch (error) {
    await fs.rm(temporary, { force: true }).catch(() => {});
    throw error;
  }
}

async function readPrivateRecord(root, filename, label, maximumBytes = 16 * 1024) {
  const file = path.join(root, filename);
  let stat;
  try { stat = await fs.lstat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maximumBytes) throw Error(label + ' must be a regular file no larger than ' + maximumBytes + ' bytes.');
  if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) throw Error(label + ' permissions must be private (chmod 600).');
  const bytes = await fs.readFile(file);
  let record;
  try { record = JSON.parse(bytes.toString('utf8')); } catch { throw Error(label + ' is malformed; inspect it before continuing.'); }
  return { file, record, fingerprint: crypto.createHash('sha256').update(bytes).digest('hex') };
}

async function readServiceLock(root) {
  const value = await readPrivateRecord(root, SERVICE_LOCK, 'Telegram service lock');
  if (!value) return null;
  const record = value.record;
  if (record?.format !== 'rabbithole-telegram-cli-serve/v1' || !Number.isSafeInteger(record.pid) || record.pid < 1
    || typeof record.identity !== 'string' || !record.identity || record.identity.length > 200
    || !Number.isSafeInteger(record.startedAt)) throw Error('Telegram service lock has an invalid process identity.');
  return value;
}

async function readDisconnectMarker(root) {
  const value = await readPrivateRecord(root, DISCONNECT_MARKER, 'Telegram disconnect request');
  if (!value) return null;
  const record = value.record;
  if (record?.format !== 'rabbithole-telegram-disconnect/v1' || !Number.isSafeInteger(record.pid) || record.pid < 1
    || typeof record.identity !== 'string' || !record.identity || typeof record.id !== 'string' || !record.id) throw Error('Telegram disconnect request has an invalid owner identity.');
  return value;
}

async function acquireServiceLock(root, { allowDisconnect = false } = {}) {
  await privateDirectory(root);
  if (!allowDisconnect && await readDisconnectMarker(root)) throw Error('A Telegram disconnect is in progress. Retry starting the service after it finishes.');
  const pid = process.pid, identity = await processIdentity(pid);
  if (!identity) throw Error('This platform cannot verify a process identity for Telegram polling; refusing to run without the service lock.');
  const file = path.join(root, SERVICE_LOCK), record = { format: 'rabbithole-telegram-cli-serve/v1', pid, identity, startedAt: Date.now() };
  const content = JSON.stringify(record) + '\n';
  const temporary = path.join(root, SERVICE_LOCK + '.' + crypto.randomUUID() + '.tmp');
  let handle, temporaryCreated = false;
  try {
    handle = await fs.open(temporary, 'wx', 0o600);
    temporaryCreated = true;
    await handle.writeFile(content, 'utf8');
    await handle.sync();
    await handle.close(); handle = null;
    // Publish a fully written lease in one exclusive operation. Readers never
    // mistake the brief file-creation window for a malformed process identity.
    await fs.link(temporary, file);
  } catch (error) {
    if (error.code === 'EEXIST' && temporaryCreated) throw Object.assign(Error('Another Telegram CLI service may already be running. Use `telegram status`; stop it before starting another poller.'), { code: 'EEXIST' });
    throw error;
  } finally {
    await handle?.close().catch(() => {});
    if (temporaryCreated) await fs.rm(temporary, { force: true }).catch(() => {});
  }
  const fingerprint = crypto.createHash('sha256').update(content).digest('hex');
  const release = async () => {
    const current = await readServiceLock(root);
    if (!current || current.fingerprint !== fingerprint) throw Error('Telegram service lock changed while polling; it was retained for inspection.');
    await fs.rm(file);
  };
  if (!allowDisconnect && await readDisconnectMarker(root)) {
    await release();
    throw Error('A Telegram disconnect began while the service was starting. Retry starting the service after it finishes.');
  }
  return release;
}

async function removeStaleServiceLock(root, expected) {
  const current = await readServiceLock(root);
  if (!current || current.fingerprint !== expected.fingerprint) throw Error('Telegram service lock changed during recovery.');
  if (await processMatches(current.record.pid, current.record.identity) !== false) throw Error('Telegram service lock owner may still be running or its identity is unknown.');
  await fs.rm(current.file);
}

async function waitForServiceStop(root, expected, timeoutMs = 10_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const current = await readServiceLock(root);
    if (!current) return;
    if (current.fingerprint !== expected.fingerprint) throw Error('Telegram service lock changed during disconnect; refusing to stop a different process.');
    const alive = await processMatches(current.record.pid, current.record.identity);
    if (alive === null) throw Error('Telegram service process identity cannot be verified; refusing to remove its lock.');
    if (!alive) { await removeStaleServiceLock(root, current); return; }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw Error('Telegram service did not stop within 10 seconds. Its pairing state was retained.');
}

async function disconnectService(root) {
  await privateDirectory(root);
  const pid = process.pid, identity = await processIdentity(pid);
  if (!identity) throw Error('This platform cannot verify the disconnect process identity; refusing to modify Telegram service state.');
  const markerFile = path.join(root, DISCONNECT_MARKER);
  const marker = { format: 'rabbithole-telegram-disconnect/v1', id: crypto.randomUUID(), pid, identity, requestedAt: Date.now() };
  let markerHandle;
  try { markerHandle = await fs.open(markerFile, 'wx', 0o600); }
  catch (error) {
    if (error.code === 'EEXIST') throw Error('Another Telegram disconnect is already in progress.');
    throw error;
  }
  try { await markerHandle.writeFile(JSON.stringify(marker) + '\n', 'utf8'); await markerHandle.sync(); }
  catch (error) { await markerHandle.close().catch(() => {}); await fs.rm(markerFile, { force: true }).catch(() => {}); throw error; }
  await markerHandle.close();
  const markerFingerprint = crypto.createHash('sha256').update(JSON.stringify(marker) + '\n').digest('hex');
  let release, stoppedService = false;
  try {
    for (let attempt = 0; attempt < 4; attempt++) {
      try { release = await acquireServiceLock(root, { allowDisconnect: true }); break; }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        const lease = await readServiceLock(root);
        if (!lease) { await new Promise(resolve => setTimeout(resolve, 50)); continue; }
        const alive = await processMatches(lease.record.pid, lease.record.identity);
        if (alive === null) throw Error('Telegram service process identity cannot be verified; refusing to signal it.');
        if (!alive) { await removeStaleServiceLock(root, lease); continue; }
        try { process.kill(lease.record.pid, 'SIGTERM'); }
        catch (signalError) { if (signalError.code !== 'ESRCH') throw Error('Could not stop the Telegram service: ' + String(signalError.message || signalError)); }
        await waitForServiceStop(root, lease);
        stoppedService = true;
      }
    }
    if (!release) throw Error('Could not acquire the Telegram service lock to clear pairing state. Retry `telegram disconnect`.');
    const state = await readState(root);
    delete state[CHAT_KEY]; delete state[PAIR_KEY]; delete state[OFFSET_KEY];
    await writePrivateJson(path.join(root, 'state.json'), state);
    return { stoppedService };
  } finally {
    if (release) await release();
    const current = await readDisconnectMarker(root).catch(() => null);
    if (current?.fingerprint === markerFingerprint) await fs.rm(markerFile, { force: true });
  }
}

async function readState(root) {
  const file = path.join(root, 'state.json');
  try {
    const stat = await fs.lstat(file);
    if (!stat.isFile() || stat.isSymbolicLink() || stat.size > STATE_LIMIT) throw Error('Telegram state must be a regular file smaller than 128 KiB.');
    if (process.platform !== 'win32' && (stat.mode & 0o077) !== 0) throw Error('Telegram state file permissions must be private (chmod 600).');
    const state = JSON.parse(await fs.readFile(file, 'utf8'));
    if (!state || typeof state !== 'object' || Array.isArray(state)) throw Error('Telegram state file must contain a JSON object.');
    if (Object.hasOwn(state, TOKEN_KEY)) throw Error('Telegram state contains a forbidden credential field; remove the stored bot token and configure it with an environment variable.');
    return state;
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    throw error;
  }
}

async function stateAdapter(root) {
  await privateDirectory(root);
  let state = await readState(root), writeQueue = Promise.resolve();
  const file = path.join(root, 'state.json');
  const persist = () => {
    const content = JSON.stringify(state, null, 2) + '\n';
    if (Buffer.byteLength(content, 'utf8') > STATE_LIMIT) throw Error('Telegram state exceeds 128 KiB.');
    const temporary = file + '.' + crypto.randomUUID() + '.tmp';
    writeQueue = writeQueue.catch(() => {}).then(async () => {
      await fs.writeFile(temporary, content, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      try {
        await fs.rename(temporary, file);
        if (process.platform !== 'win32') await fs.chmod(file, 0o600);
      } catch (error) {
        await fs.rm(temporary, { force: true }).catch(() => {});
        throw error;
      }
    });
    return writeQueue;
  };
  return {
    file,
    globalState: {
      get(key, fallback) { return Object.hasOwn(state, key) ? state[key] : fallback; },
      update(key, value) {
        if (typeof key !== 'string' || key.length > 200) throw Error('Invalid Telegram state key.');
        if (value === undefined) delete state[key]; else state[key] = value;
        return persist();
      },
    },
    secrets: {
      values: new Map(),
      async get(key) { return this.values.get(key); },
      async store(key, value) { this.values.set(key, value); },
      async delete(key) { this.values.delete(key); },
    },
  };
}

async function localCommand(action, values = {}, output = process.stdout) {
  if (!['status', 'disconnect'].includes(action)) throw Error('Use telegram serve|status|disconnect.');
  const root = storageRoot(values);
  const tokenEnv = values.telegramTokenEnv || process.env.RABBITHOLE_TELEGRAM_TOKEN_ENV || 'RABBITHOLE_TELEGRAM_BOT_TOKEN';
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(tokenEnv)) throw Error('Telegram token environment variable name is invalid.');
  let state = {};
  try {
    await privateDirectory(root, false);
    state = await readState(root);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  let stoppedService = false;
  if (action === 'disconnect') {
    ({ stoppedService } = await disconnectService(root));
    state = await readState(root);
  }
  const serviceLease = await readServiceLock(root);
  const serviceOwner = serviceLease ? await processMatches(serviceLease.record.pid, serviceLease.record.identity) : false;
  const serviceStatus = serviceOwner === true ? 'running' : serviceOwner === false ? (serviceLease ? 'stale' : 'stopped') : 'unknown';
  const result = {
    paired: Boolean(action === 'disconnect' ? false : state[CHAT_KEY]),
    pendingPairing: Boolean(action !== 'disconnect' && state[PAIR_KEY]?.expiresAt > Date.now()),
    service: serviceStatus,
    stoppedService,
    tokenEnvironment: tokenEnv,
    tokenAvailable: Boolean(process.env[tokenEnv]),
    storage: root,
  };
  output.write(JSON.stringify(result, null, 2) + '\n');
  return result;
}

async function boundedJson(file, maximumBytes, label) {
  if (!file) return null;
  const stat = await fs.lstat(file);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > maximumBytes) throw Error(label + ' must be a regular file no larger than ' + maximumBytes + ' bytes.');
  return JSON.parse(await fs.readFile(file, 'utf8'));
}

async function serve({ host, values, workspace, confirmRemoteRun, confirmToolDefinitions = async () => false, output = process.stderr }) {
  const tokenEnv = values.telegramTokenEnv || process.env.RABBITHOLE_TELEGRAM_TOKEN_ENV || 'RABBITHOLE_TELEGRAM_BOT_TOKEN';
  if (!/^[A-Za-z_][A-Za-z0-9_]{0,127}$/.test(tokenEnv)) throw Error('Telegram token environment variable name is invalid.');
  const token = process.env[tokenEnv];
  if (!token) throw Error('Set the Telegram bot token in ' + tokenEnv + ' before starting telegram serve. The token is not stored by the CLI.');
  if (values.allowCommands === true && !values.allowCommand?.length && !values.mcp?.length) throw Error('Telegram command permission requires at least one --allow-command EXECUTABLE or selected MCP connection.');
  const root = storageRoot(values), context = await stateAdapter(root);
  let preparing = false, currentMode = values.mode || 'build', sessionStatus = 'idle';
  let currentAllowEdits = values.allowEdits === true, currentAllowCommands = values.allowCommands === true;
  const providerName = host.provider?.config?.transport + ' · ' + (host.provider?.config?.model || 'configured model');
  const editorContextRaw = await boundedJson(values.editorContextFile, 256 * 1024, 'Editor context');
  const editorContext = editorContextRaw
    ? require('./cli-editor-context.cjs').normalize(editorContextRaw, await fs.realpath(workspace))
    : null;
  const editorContextSummary = editorContext ? JSON.stringify({
    file: path.resolve(values.editorContextFile),
    activeEditor: editorContext.activeEditor?.path || null,
    selectionTextBytes: Buffer.byteLength(editorContext.activeEditor?.selection?.text || '', 'utf8'),
    selectionTextTruncated: editorContext.activeEditor?.selection?.textTruncated === true,
    diagnostics: editorContext.diagnostics.length,
  }) : 'none';
  const lineOutput = { appendLine: text => output.write(String(text) + '\n') };
  const { readBoard } = require('./cli-multiplexer.cjs');
  const bridge = new TelegramBridge({
    context,
    output: lineOutput,
    approvalLocation: 'the local CLI terminal',
    taskCommands: ['status', 'pause', 'stop'],
    approveRemoteRun: confirmRemoteRun,
    getState: () => ({
      workspace,
      session: host.controller?.session || null,
      sessionStatus,
      running: Boolean(host.controller?.running),
      preparing,
      allowEdits: currentAllowEdits && currentMode !== 'plan',
      allowCommands: currentAllowCommands && currentMode !== 'plan',
      sessionMode: currentMode,
      provider: providerName,
      providerDisplay: providerName,
      editorContextSummary,
    }),
    run: async request => {
      if (preparing || host.controller?.running) throw Error('A CLI run is already active.');
      preparing = true;
      try {
        const saved = request.resume ? await host.session(request.session) : null;
        currentMode = saved ? require('./execution-mode.cjs').saved(saved) : (request.executionMode === 'plan' ? 'plan' : (values.mode || 'build'));
        const goal = String(request.goal || '');
        const contextGoal = request.resume ? [saved.goal, goal].filter(Boolean).join('\n') : goal;
        if (!contextGoal.trim()) throw Error('Telegram /run requires a goal.');
        const savedGoalMode = saved && (saved.events || []).some(event => event.kind === 'user' && event.value?.status === 'goal_mode_policy');
        const savedResourcePolicy = saved
          ? await require('./cli-resources.cjs').resolvedSessionPolicy(saved.events, workspace, values.globalStorage || process.env.RABBITHOLE_GLOBAL_STORAGE || null)
          : { version: 1, disabled: { skills: [], agents: [], tools: [] }, activeAgent: null };
        const AgentProfile = require('./agent-profile.cjs');
        const profile = values.profilePath
          ? AgentProfile.normalizeProfile(await boundedJson(path.resolve(workspace, values.profilePath), AgentProfile.MAX_PROFILE_BYTES, 'Agent Profile'))
          : null;
        const skills = values.skill || [];
        if (skills.length > 8 || skills.some(name => !name.trim() || name.length > 120)) throw Error('Choose at most 8 skill names, each 1–120 characters.');
        const agent = values.agent || (savedGoalMode ? 'implementer' : savedResourcePolicy.activeAgent || null);
        const preparedContext = await host.prepareContext(contextGoal, currentMode, agent, skills, profile, {
          disableAgents: savedResourcePolicy.disabled.agents,
          disableSkills: savedResourcePolicy.disabled.skills,
          disableTools: savedResourcePolicy.disabled.tools,
        });
        const effectiveEdits = saved ? saved.allowEdits === true : values.allowEdits === true && currentMode !== 'plan';
        const effectiveCommands = saved ? saved.allowCommands === true : values.allowCommands === true && currentMode !== 'plan';
        currentAllowEdits = effectiveEdits; currentAllowCommands = effectiveCommands;
        if (effectiveCommands && !host.commands.length && !values.mcp?.length) throw Error('Telegram run has command permission enabled but no --allow-command executable is configured.');
        host.requestTimeoutMs = Number(values.requestTimeout || 180) * 1000;
        const verification = await require('./cli.cjs').readVerification(values.verificationFile);
        const Attachments = require('./attachments.cjs');
        const attachments = Attachments.validate(await Promise.all((values.attachment || []).map(file => Attachments.attachment(workspace, path.resolve(workspace, file)))));
        const requestTimeout = Number(values.requestTimeout || 180);
        if (!Number.isInteger(requestTimeout) || requestTimeout < 5 || requestTimeout > 1800) throw Error('Request timeout must be from 5 to 1800 seconds.');
        const steps = Number(values.steps || 500), maxSeconds = Number(values.maxSeconds || 0);
        if (!Number.isInteger(steps) || steps < 1 || steps > 500) throw Error('Step budget must be an integer from 1 to 500.');
        if (!Number.isInteger(maxSeconds) || maxSeconds < 0 || maxSeconds > 86400) throw Error('Run time limit must be an integer from 0 to 86400 seconds.');
        if (values.commandReview && !['run', 'per-action'].includes(values.commandReview)) throw Error('--command-review must be run or per-action.');
        const options = {
          goal,
          sessionId: request.resume ? request.session : null,
          followUp: request.resume ? goal : '',
          allowEdits: effectiveEdits,
          allowCommands: effectiveCommands,
          steps: savedGoalMode ? 500 : steps,
          mode: currentMode,
          commandReview: values.commandReview || 'run',
          maxSeconds,
          goalMode: savedGoalMode || values.goalMode === true,
          decisionMode: values.decisionMode || 'auto',
          judgeMode: values.judgeMode || 'auto',
          multiAgent: values.multiAgent === true,
          toolNames: values.toolName?.length ? values.toolName : null,
          agent,
          skillNames: skills,
          profile,
          preparedContext,
          attachments,
          verification,
          editorContext,
        };
        const ragProfile = values.rag ? await require('./cli-rag.cjs').getRunProfile({ workspace, values }) : null;
        if (ragProfile && preparedContext.disabledTools.includes(ragProfile.profile.toolName || ('rag_search_' + ragProfile.provider))) throw Error('This RAG search tool is disabled in global RabbitHole resources: ' + ragProfile.provider);
        let mcpRun = null, mcpDefinitions = [];
        if (values.mcp?.length) {
          if (currentMode === 'plan') throw Error('MCP connections are unavailable in Plan mode.');
          if (!effectiveCommands) throw Error('MCP tools require command permission on this run.');
          mcpRun = await require('./cli-mcp.cjs').prepareRun(values, values.mcp);
          const discovered = await mcpRun.refresh();
          const disabled = new Set(preparedContext.disabledTools || []);
          mcpDefinitions = discovered.definitions.filter(item => !disabled.has(item.name));
          const review = mcpDefinitions.map(item => ({
            name: item.name,
            server: mcpRun.connections.toolDetails(item.name)?.serverName,
            description: item.description,
            schema: item.parameters,
          }));
          if (Buffer.byteLength(JSON.stringify(review), 'utf8') > 1024 * 1024) throw Error('Selected MCP tool definitions exceed the 1 MiB review limit. Use fewer connections.');
          output.write('MCP tool definitions from selected servers (untrusted descriptions and schemas):\n' + JSON.stringify(review, null, 2) + '\n');
          if (values.yes !== true && !await confirmToolDefinitions(review)) throw Error('MCP tool definitions were not approved.');
          options.mcpConnections = mcpRun.connections;
          options.mcpTargets = mcpRun.selected;
          options.mcpDefinitions = mcpDefinitions;
        }
        host.requestTimeoutMs = requestTimeout * 1000;
        const result = ragProfile
          ? await (async () => {
            await host.worker.dispatch({ op: 'configure_research', config: { enabled: true, rag: { enabled: true, provider: ragProfile.provider, profiles: { [ragProfile.profile.toolName || ragProfile.provider]: ragProfile.profile } } } });
            try { return await host.run(options); }
            finally { await host.worker.dispatch({ op: 'configure_research', config: { rag: { enabled: false, profiles: {} } } }).catch(() => {}); }
          })()
          : await host.run(options);
        sessionStatus = result?.status || sessionStatus;
        return result;
      } finally { preparing = false; }
    },
    stop: async () => {
      if (!host.controller?.running) return false;
      await host.controller.stop(); return true;
    },
    pause: async () => host.controller?.requestPause() || false,
    listSessions: async () => {
      const result = await host.sessions();
      return Array.isArray(result) ? result : (result.sessions || []);
    },
    getMultiplexer: async () => {
      const tasks = await readBoard(workspace);
      return {
        tasks,
        task: id => tasks.find(item => item.id === id) || null,
        pauseTaskCallback: async id => {
          const currentTasks = await readBoard(workspace), task = currentTasks.find(item => item.id === id);
          if (!task || task.executor !== 'builtin' || task.status !== 'running' || task.runOwnerActorId !== 'headless-cli') return false;
          const { run: runMultiplexer, revision } = require('./cli-multiplexer.cjs');
          const result = await runMultiplexer(['pause', id], {
            workspace,
            values: { expectedRevision: revision(currentTasks) },
          });
          return result?.pauseRequested === true;
        },
        stopTaskCallback: async id => {
          const currentTasks = await readBoard(workspace), task = currentTasks.find(item => item.id === id);
          if (!task || task.executor !== 'cli' || task.status !== 'running' || typeof confirmRemoteRun !== 'function') return false;
          const { run: runMultiplexer, revision } = require('./cli-multiplexer.cjs');
          const globalStorage = values.globalStorage || process.env.RABBITHOLE_GLOBAL_STORAGE;
          const result = await runMultiplexer(['stop', id], {
            workspace,
            values: { expectedRevision: revision(currentTasks), ...(globalStorage ? { globalStorage } : {}) },
            confirm: proposal => confirmRemoteRun({ command: 'task stop', taskId: id, taskTitle: task.title, workspace, detail: proposal.detail }),
          });
          return result?.stopping === true;
        },
      };
    },
  });

  const previousHostNotify = host.notify;
  host.notify = event => {
    if (event?.kind === 'session') sessionStatus = event.session?.status || 'running';
    else if (event?.kind === 'idle' && sessionStatus !== 'complete') sessionStatus = 'paused';
    else if (event?.kind === 'result' && event.result?.status) sessionStatus = event.result.status;
    previousHostNotify(event); void bridge.publish(event);
  };
  const previousControllerNotify = host.controller.notify;
  host.controller.notify = event => {
    if (event?.kind === 'session') sessionStatus = event.session?.status || 'running';
    else if (event?.kind === 'idle' && sessionStatus !== 'complete') sessionStatus = 'paused';
    else if (event?.kind === 'result' && event.result?.status) sessionStatus = event.result.status;
    previousControllerNotify(event); void bridge.publish(event);
  };
  let resolveStop;
  const stopped = new Promise(resolve => { resolveStop = resolve; });
  const onSignal = signal => { output.write('\nTelegram CLI stopping after ' + signal + '.\n'); resolveStop(signal); };
  const releaseService = await acquireServiceLock(root);
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    await bridge.connect(token);
    output.write('Telegram bridge running. Keep this CLI process open; /run and /resume require local approval.\n');
    await stopped;
  }
  finally {
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    try { await bridge.disconnect(false); }
    finally { await releaseService(); }
  }
  return { status: 'stopped', storage: context.file };
}

module.exports = { localCommand, serve, storageRoot };
