'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fsSync = require('node:fs');
const fs = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const { MultiplexerViewProvider } = require('../src/multiplexer-view.cjs');
const Model = require('../src/multiplexer-model.cjs');

function host(root, storage = new Map(), runner = async () => ({ status: 'complete' }), workspaceChoices = [], dialogs = {}) {
  const memoryGet = storage.get.bind(storage), memorySet = storage.set.bind(storage);
  const isBoardFile = (key) => typeof key === 'string' && key.endsWith(path.join('.codingagentlib', 'multiplexer', 'board-v1.json'));
  storage.get = (key) => {
    if (isBoardFile(key)) {
      try { return JSON.parse(fsSync.readFileSync(key, 'utf8')); }
      catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    return memoryGet(key);
  };
  storage.set = (key, value) => {
    if (isBoardFile(key)) {
      fsSync.mkdirSync(path.dirname(key), { recursive: true });
      fsSync.writeFileSync(key, JSON.stringify(value, null, 2) + '\n');
      return storage;
    }
    return memorySet(key, value);
  };
  const messages = [];
  const exportPath = path.join(root || os.tmpdir(), 'multiplexer-export-fixture.json');
  let onMessage = null, onDispose = null; const workspaceFolderListeners = [];
  const workspaceFolders = dialogs.workspaceFolders || workspaceChoices.map(item => ({ name: item.name, uri: { scheme: 'file', fsPath: item.root } }));
  const vscode = { Uri: { file: (fsPath) => ({ scheme: 'file', fsPath }), joinPath: (base, ...parts) => ({ fsPath: path.join(base.fsPath, ...parts) }) }, workspace: { workspaceFolders, onDidChangeWorkspaceFolders: listener => { workspaceFolderListeners.push(listener); return { dispose() {} }; }, updateWorkspaceFolders: (start, removeCount, ...additions) => { workspaceFolders.splice(start, removeCount, ...additions); workspaceChoices.splice(start, removeCount, ...additions.map(item => ({ name: item.name, root: item.uri.fsPath }))); for (const listener of workspaceFolderListeners) listener({}); return true; } }, window: { showWarningMessage: async (...args) => { dialogs.warningCalls?.push(args); return dialogs.warningAnswers?.length ? dialogs.warningAnswers.shift() : dialogs.warningAnswer || 'Prepare worktree'; }, showInformationMessage: async (...args) => { dialogs.informationCalls?.push(args); return dialogs.informationAnswers?.length ? dialogs.informationAnswers.shift() : dialogs.informationAnswer; }, showInputBox: async options => { dialogs.inputCalls?.push(options); return dialogs.inputAnswers?.length ? dialogs.inputAnswers.shift() : dialogs.inputAnswer; }, showSaveDialog: async (options) => ({ fsPath: options.saveLabel === 'Export muxiX board' ? dialogs.muxixPath : options.saveLabel === 'Export flow JSON' ? dialogs.flowPath : exportPath }), showOpenDialog: async () => dialogs.addFolder ? [dialogs.addFolder] : dialogs.openPath ? [{ scheme: 'file', fsPath: dialogs.openPath }] : undefined, showQuickPick: async items => dialogs.quickPickChoices?.length ? dialogs.quickPickChoices.shift() : dialogs.quickPickChoice || items[0] } };
  if (dialogs.inputBoxAction) vscode.window.createInputBox = () => {
    const box = { value: dialogs.inputAnswer || '', buttons: [], validationMessage: undefined, showCount: 0,
      onDidAccept(handler) { this.acceptHandler = handler; }, onDidHide(handler) { this.hideHandler = handler; }, onDidTriggerButton(handler) { this.buttonHandler = handler; },
      show() { if (this.showCount++ === 0) queueMicrotask(() => dialogs.inputBoxAction(this)); }, hide() { this.hideHandler?.(); }, accept() { this.acceptHandler?.(); }, trigger(button) { return this.buttonHandler?.(button); }, };
    return box;
  };
  const view = {
    webview: {
      cspSource: 'vscode-webview://fixture',
      asWebviewUri: (uri) => 'vscode-resource:' + uri.fsPath,
      postMessage: (message) => { messages.push(message); return Promise.resolve(true); },
      onDidReceiveMessage: (handler) => { onMessage = handler; return { dispose() { onMessage = null; } }; },
    },
    onDidDispose: (handler) => { onDispose = handler; },
  };
  const context = {
    extensionUri: { fsPath: path.resolve(__dirname, '..') },
    workspaceState: { get: (key, fallback) => storage.has(key) ? storage.get(key) : fallback, update: async (key, value) => storage.set(key, value) },
    globalState: { get: (key, fallback) => storage.has(key) ? storage.get(key) : fallback, update: async (key, value) => storage.set(key, value) },
    subscriptions: [],
  };
  const runnerCalls = [];
  const provider = new MultiplexerViewProvider({
    vscode, context, getWorkspaceRoot: () => root, getWorkspaceChoices: () => workspaceChoices,
    getModelChoices: () => [{ id: 'relay', label: 'Suite relay' }],
    getMultiAgentConfig: dialogs.getMultiAgentConfig,
    getCliRuntimeState: dialogs.getCliRuntimeState,
    getRunOwnerId: dialogs.getRunOwnerId,
    closeBrowserTask: dialogs.closeBrowserTask,
    stopCliTask: dialogs.stopCliTask,
    approveCli: async () => dialogs.cliApproved === true, worktrees: dialogs.worktrees,
    discoverTools: dialogs.discoverTools,
    runTask: async (task, options) => { runnerCalls.push({ task, options }); return runner(task, options, provider); },
    stopTask: async () => { runnerCalls.push({ stop: true }); },
    pauseTask: () => { runnerCalls.push({ pause: true }); },
    openChat: () => { runnerCalls.push({ openChat: true }); }, openTaskFile: dialogs.openTaskFile,
    openSession: async (id, task) => { runnerCalls.push({ openSession: id, sessionWorkspaceRoot: task?.sessionWorkspaceRoot }); },
  });
  return { provider, view, messages, runnerCalls, storage, dispatch: (message) => onMessage?.(message), dispose: () => onDispose?.() };
}

async function waitForWorkspaceRoots(h, choices, expectedRoots) {
  const deadline = Date.now() + 3000;
  let stateRoots = [];
  while (Date.now() < deadline) {
    stateRoots = h.messages.filter(message => message.kind === 'multiplexerState').at(-1)?.workspaces?.map(item => item.root) || [];
    const choiceRoots = choices.map(item => item.root);
    if (JSON.stringify(choiceRoots) === JSON.stringify(expectedRoots)
      && JSON.stringify(stateRoots) === JSON.stringify(expectedRoots)) return;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.deepEqual(choices.map(item => item.root), expectedRoots, 'workspace folder changes should finish promptly');
  assert.deepEqual(stateRoots, expectedRoots, 'the multiplexer should publish the updated workspace roots');
}

test('Evals actions are workspace-bound and run isolated task drafts from one pinned commit', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-evaluations-run-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const baseCommit = 'a'.repeat(40), prepared = [];
  const worktrees = {
    repository: async value => value,
    git: async (_repo, args) => args[0] === 'rev-parse' ? baseCommit : args[0] === 'branch' ? 'main' : '',
    prepare: async (_root, id, options) => {
      prepared.push({ id, options });
      return { repo: root, path: path.join(root, '.worktrees', id), branch: `rabbithole/${id}`, baseCommit: options.baseCommit, baseBranch: 'main', baseSource: 'head', status: 'ready', createdAt: Date.now() };
    },
  };
  const h = host(root, new Map(), undefined, [], { worktrees, warningAnswer: 'Run evaluation' });
  await h.provider.resolveWebviewView(h.view); await h.provider.publish();
  const state = h.messages.filter(message => message.kind === 'multiplexerState').at(-1);
  const suite = {
    name: 'Evals integration', description: 'Exercise task orchestration', agentId: '', providerId: 'default', modelId: '',
    cases: [{ title: 'Case one', prompt: 'Complete case one.', verificationCommands: [{ name: 'Tests pass', command: 'npm', args: ['test'], cwd: '.', timeout: 120000 }] }],
  };
  await assert.rejects(h.provider.receive({ command: 'saveEvaluationSuite', workspaceIdentityKey: 'workspace:stale', suite }), /active workspace changed/);
  await h.provider.receive({ command: 'saveEvaluationSuite', workspaceIdentityKey: state.workspaceIdentityKey, suite });
  const saved = h.provider.evaluationStore.suites[0];
  assert.equal(saved.name, 'Evals integration');

  h.provider.startTask = async id => {
    const queued = h.provider.task(id), attempt = Model.beginTaskAttempt(queued);
    const running = Model.transition(attempt, 'running');
    h.provider.replace(Model.transition(running, 'completed', {
      verificationRunAttemptId: attempt.runAttemptId,
      verificationChecks: [{ name: 'Tests pass', status: 'passed', callId: 'fixture_receipt', reason: '' }],
      resultSummary: 'Case completed.',
    }));
    await h.provider.save(); await h.provider.publish();
    return { status: 'completed' };
  };
  const result = await h.provider.receive({ command: 'runEvaluationSuite', workspaceIdentityKey: state.workspaceIdentityKey, id: saved.id });
  assert.equal(result.started, true);
  assert.equal(prepared.length, 1);
  assert.equal(prepared[0].options.baseCommit, baseCommit);
  const task = h.provider.tasks.find(item => item.labels.includes('eval'));
  assert.equal(task.status, 'completed');
  assert.equal(task.worktree.baseCommit, baseCommit);
  assert.equal(task.autoApproveRun, false);
  assert.equal(task.reviewRequired, false);
  const report = h.provider.evaluationStore.runs[0];
  assert.equal(report.status, 'completed');
  assert.equal(report.cases[0].result.status, 'passed');
  assert.equal(h.messages.filter(message => message.kind === 'multiplexerState').at(-1).evaluations.runs[0].passed, 1);
  const html = h.provider.html(h.view.webview);
  assert.match(html, /media\/evaluations\.js/);
  assert.match(html, /media\/evaluations\.css/);
  assert.match(html, /nonce="[a-f0-9]+" src="vscode-resource:/);
  h.dispose();
});

test('coordination-head board conflicts ignore unreferenced revisions', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-coordination-orphan-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const task = Model.createTask({ title: 'Authoritative task', goal: 'Keep the pointed-to revision.' }, 'authoritative_task');
  const orphanTask = Model.createTask({ title: 'Unreferenced task', goal: 'Do not promote this CAS loser.' }, 'orphan_task');
  const authoritative = { revision: 'board-authoritative', contentHash: 'a'.repeat(64), parentRevision: null, createdAt: '2026-12-11T00:00:00.000Z', payload: { tasks: [task] } };
  const orphan = { revision: 'board-orphan', contentHash: 'b'.repeat(64), parentRevision: null, createdAt: '2026-12-11T00:00:01.000Z', payload: { tasks: [orphanTask] } };
  const records = [authoritative, orphan];
  let commits = 0;
  const store = {
    supportsCoordinationHeadCas: () => true,
    readCoordinationBoard: async () => ({ head: { head: { payload: { boardRevisionHash: authoritative.contentHash } } }, board: authoritative, records }),
    list: async () => records,
    commitBoardRevision: async () => { commits++; },
  };
  const h = host(root);
  h.provider.getWorkspaceStore = async () => store;

  assert.deepEqual(await h.provider.boardConflicts(root), []);
  await assert.rejects(h.provider.mergeDisjointBoardConflicts(root), /one authoritative board/i);
  await assert.rejects(h.provider.resolveBoardConflicts(root, orphan.revision), /current shared task-board revision conflict/i);
  assert.equal(commits, 0);
});

test('relay profile migration previews, confirms, maps tasks and clears old model overrides',async(t)=>{
 const root=await fs.mkdtemp(path.join(os.tmpdir(),'mux-relay-migrate-'));t.after(()=>fs.rm(root,{recursive:true,force:true}));
 const profile={id:'relay-profile:planner',label:'Relay · Planner',description:'Pinned relay profile'};
 const h=host(root,new Map(),undefined,[],{quickPickChoice:{choice:profile},warningAnswer:'Migrate tasks'});
 h.provider.getModelChoices=async()=>[profile];await h.provider.resolveWebviewView(h.view);await h.provider.load();
 h.provider.tasks=[Model.createTask({title:'Legacy',goal:'Migrate me',providerId:'openai',modelId:'gpt-old'})];
 await h.provider.save();await h.provider.receive({command:'migrateRelayProfiles'});
 assert.equal(h.provider.tasks[0].providerId,profile.id);assert.equal(h.provider.tasks[0].modelId,'');
 assert.ok(h.messages.some(message=>message.text?.includes('Migrated 1 built-in task')));
});

test('quick task discard confirmation uses a native modal and returns an explicit outcome', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-quick-task-discard-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dialogs = { warningAnswers: ['Discard task', undefined], warningCalls: [] };
  const h = host(root, new Map(), undefined, [], dialogs);
  await h.provider.resolveWebviewView(h.view);
  await h.provider.receive({ command: 'confirmDiscardQuickTask', requestId: 'discard-1' });
  assert.deepEqual(h.messages.at(-1), { kind: 'quickTaskDiscardConfirmed', requestId: 'discard-1', confirmed: true });
  await h.provider.receive({ command: 'confirmDiscardQuickTask', requestId: 'discard-2' });
  assert.deepEqual(h.messages.at(-1), { kind: 'quickTaskDiscardConfirmed', requestId: 'discard-2', confirmed: false });
  assert.equal(dialogs.warningCalls.length, 2);
  assert.deepEqual(dialogs.warningCalls[0].slice(0, 2), ['Discard this unsaved quick task?', { modal: true, detail: 'The task title, outcome, and selected options will be cleared.' }]);
});

test('auto-approve setting persists per workspace and is passed only to built-in task launches', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'multiplexer-auto-approve-'));
  const root = path.join(parent, 'repo'); await fs.mkdir(root);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const storage = new Map(), h = host(root, storage, async () => ({ status: 'complete' }));
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  await h.provider.receive({ command: 'setAutoApproveRuns', enabled: true });
  assert.equal(storage.get('codingagent.multiplexer.autoApproveRuns')?.[root], true);
  const task = Model.queueTask(Model.createTask({ title: 'Run without start prompt', goal: 'Inspect the repository' }, 'mux_auto_approve'));
  h.provider.tasks = [task]; await h.provider.save();
  await h.provider.startTask(task.id);
  assert.equal(h.runnerCalls[0].options.autoApproveRun, true);
  const reopened = host(root, storage);
  await reopened.provider.resolveWebviewView(reopened.view); await reopened.provider.receive({ command: 'ready' });
  assert.equal(reopened.messages.filter(message => message.kind === 'multiplexerState').at(-1).autoApproveRuns, true);
  await reopened.provider.receive({ command: 'setAutoApproveRuns', enabled: false });
  assert.equal(storage.get('codingagent.multiplexer.autoApproveRuns')?.[root], false);
  h.dispose(); reopened.dispose();
});

test('permission scopes persist and flow into new task drafts with workspace inheritance', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'multiplexer-permission-scopes-'));
  const root = path.join(parent, 'repo'), otherRoot = path.join(parent, 'other-repo');
  await fs.mkdir(root); await fs.mkdir(otherRoot);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const storage = new Map(), h = host(root, storage);
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });

  for (const [field, enabled] of [['edits', true], ['commands', true], ['autoApproveRun', false]]) {
    await h.provider.receive({ command: 'setPermissionSetting', scope: 'global', field, enabled });
  }
  for (const [field, enabled] of [['edits', false], ['commands', true], ['autoApproveRun', true]]) {
    await h.provider.receive({ command: 'setPermissionSetting', scope: 'workspace', field, enabled });
  }
  for (const [field, enabled] of [['edits', true], ['commands', false], ['autoApproveRun', false]]) {
    await h.provider.receive({ command: 'setPermissionSetting', scope: 'newTask', field, enabled });
  }

  assert.deepEqual(storage.get('codingagent.multiplexer.globalTaskPermissionDefaults'), { edits: true, commands: true, multiAgent: true });
  assert.deepEqual(storage.get('codingagent.multiplexer.workspaceTaskPermissionOverrides')?.[root], { edits: false, commands: true });
  assert.deepEqual(storage.get('codingagent.multiplexer.autoApproveRuns')?.[root], true);
  assert.deepEqual(storage.get('codingagent.multiplexer.newTaskPermissionOverrides')?.[root], { edits: true, commands: false, autoApproveRun: false });

  await h.provider.receive({ command: 'newTask' });
  const draft = h.provider.tasks[0];
  assert.equal(draft.edits, true); assert.equal(draft.commands, false); assert.equal(draft.multiAgent, true); assert.equal(draft.autoApproveRun, false);
  assert.deepEqual(draft.toolNames, []);
  await h.provider.receive({ command: 'setPermissionSetting', scope: 'task', id: draft.id, field: 'commands', enabled: true });
  await h.provider.receive({ command: 'setPermissionSetting', scope: 'task', id: draft.id, field: 'autoApproveRun', enabled: null });
  assert.equal(h.provider.tasks[0].commands, true); assert.equal(h.provider.tasks[0].toolNames, null);
  assert.equal(h.provider.tasks[0].autoApproveRun, null, 'a task can clear its approval override to inherit from the workspace');

  const reopened = host(root, storage);
  await reopened.provider.resolveWebviewView(reopened.view); await reopened.provider.receive({ command: 'ready' });
  const reopenedState = reopened.messages.filter(message => message.kind === 'multiplexerState').at(-1);
  assert.equal(reopenedState.newTaskDefaults.edits, true);
  assert.equal(reopenedState.newTaskDefaults.commands, false);
  assert.equal(reopenedState.newTaskDefaults.multiAgent, true);
  assert.equal(reopenedState.newTaskDefaults.autoApproveRun, false);

  const other = host(otherRoot, storage);
  await other.provider.resolveWebviewView(other.view); await other.provider.receive({ command: 'ready' });
  const otherState = other.messages.filter(message => message.kind === 'multiplexerState').at(-1);
  assert.equal(otherState.workspacePermissionDefaults.edits, true, 'another workspace inherits the global edit default');
  assert.equal(otherState.workspacePermissionDefaults.commands, true, 'another workspace inherits the global command default');
  assert.equal(otherState.workspacePermissionDefaults.multiAgent, true, 'another workspace inherits the global agent-spawning default');
  assert.equal(otherState.workspacePermissionDefaults.autoApproveRun, false, 'another workspace inherits the global approval default');
  h.dispose(); reopened.dispose(); other.dispose();
});

test('global queue execution settings persist across multiplexer views', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'multiplexer-global-config-'));
  const root = path.join(parent, 'repo'); await fs.mkdir(root);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const storage = new Map(), first = host(root, storage);
  await first.provider.resolveWebviewView(first.view); await first.provider.receive({ command: 'ready' });
  const configuration = { parallelCli: true, parallelBuiltin: false, parallelCliLimit: 4 };
  await first.provider.receive({ command: 'saveQueueConfiguration', configuration });
  assert.deepEqual(storage.get('codingagent.multiplexer.queueConfiguration'), configuration);
  const reopened = host(root, storage);
  await reopened.provider.resolveWebviewView(reopened.view); await reopened.provider.receive({ command: 'ready' });
  const state = reopened.messages.filter(message => message.kind === 'multiplexerState').at(-1);
  assert.equal(state.parallelCli, true); assert.equal(state.parallelBuiltin, false); assert.equal(state.parallelCliLimit, 4);
});

test('global task templates can be updated in detail without changing existing tasks or launching work', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'multiplexer-template-edit-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const template = Model.createTaskTemplate({ title: 'Review API', goal: 'Inspect the API', agentId: 'reviewer', providerId: 'relay', priority: 'normal', toolNames: null, edits: false, commands: false }, 'API review', 'mux_template_api');
  let templates = [template];
  const h = host(root);
  h.provider.taskTemplates = () => templates;
  h.provider.writeTaskTemplates = async next => { templates = Model.normalizeTaskTemplates(next); };
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  const updatedTask = { ...template, title: 'Review API security', goal: 'Inspect the authentication and permission boundaries.', providerId: 'relay', modelId: 'security-reviewer', mode: 'plan', priority: 'high', labels: ['security', 'api'], skillNames: ['audit'], toolNames: ['read_file'], edits: false, commands: false, verificationCommands: [{ name: 'policy tests', command: 'npm', args: ['test'], cwd: '.', timeout: 5000 }], maxRunSeconds: 240, resumeOnRateLimit: false, reviewRequired: true };
  await h.provider.receive({ command: 'updateTaskTemplate', id: template.id, name: 'Security review', task: updatedTask });
  assert.equal(templates[0].name, 'Security review');
  assert.equal(templates[0].title, updatedTask.title); assert.equal(templates[0].modelId, 'security-reviewer'); assert.equal(templates[0].mode, 'plan');
  assert.deepEqual(templates[0].skillNames, ['audit']); assert.deepEqual(templates[0].toolNames, ['read_file']);
  assert.deepEqual(templates[0].verificationCommands, updatedTask.verificationCommands); assert.equal(templates[0].reviewRequired, true);
  assert.ok(h.messages.some(message => message.kind === 'globalTaskTemplateSaved' && message.id === template.id));
  assert.equal(h.provider.tasks.length, 0); assert.equal(h.runnerCalls.length, 0);
  templates.push(Model.createTaskTemplate({ title: 'Other', goal: 'Other' }, 'Other template', 'mux_template_other'));
  const before = structuredClone(templates);
  await assert.rejects(h.provider.receive({ command: 'updateTaskTemplate', id: template.id, name: 'Other template', task: updatedTask }), /already exists/);
  assert.deepEqual(templates, before, 'a duplicate name leaves the global library unchanged');
});

test('fullscreen opens a synchronized editor webview and returns to the sidebar', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-fullscreen-')); t.after(() => fs.rm(root, { recursive: true, force: true }));
  const h = host(root); const calls = []; let disposed;
  const panel = { webview: { cspSource: 'vscode-webview://fixture', asWebviewUri: (uri) => `vscode-resource:${uri.fsPath}`, postMessage: (message) => calls.push(message), onDidReceiveMessage: () => ({ dispose() {} }) }, onDidDispose: (handler) => { disposed = handler; }, reveal() {}, dispose() { disposed?.(); } };
  h.provider.view = h.view; h.provider.vscode.ViewColumn = { Active: 1 };
  h.provider.vscode.window.createWebviewPanel = (...args) => { calls.push({ create: args[0] }); return panel; };
  h.provider.publish = async () => {};
  await h.provider.receive({ command: 'toggleFullscreen', enabled: true });
  assert.equal(h.provider.fullscreenPanel, panel);
  assert.ok(h.messages.some((message) => message.kind === 'fullscreenChanged' && message.enabled));
  await h.provider.receive({ command: 'toggleFullscreen', enabled: false });
  assert.equal(h.provider.fullscreenPanel, null);
  assert.ok(h.messages.some((message) => message.kind === 'fullscreenChanged' && !message.enabled));
});

test('workspace Projects actions add and remove folders without deleting project files', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'multiplexer-projects-'));
  const roots = ['default', 'second', 'third'].map(name => path.join(parent, name));
  for (const root of roots) await fs.mkdir(root);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const choices = [{ name: 'Default project', root: roots[0] }, { name: 'Second project', root: roots[1] }];
  const dialogs = { workspaceFolders: choices.map(item => ({ name: item.name, uri: { scheme: 'file', fsPath: item.root } })), warningAnswer: 'Remove project', addFolder: { scheme: 'file', fsPath: roots[2] } };
  const h = host(roots[0], new Map(), async () => ({ status: 'complete' }), choices, dialogs);
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  await h.provider.receive({ command: 'removeWorkspaceProject', root: roots[1] });
  await waitForWorkspaceRoots(h, choices, [roots[0]]);
  assert.deepEqual(choices.map(item => item.root), [roots[0]]);
  assert.deepEqual(h.messages.filter(message => message.kind === 'multiplexerState').at(-1).workspaces.map(item => item.root), [roots[0]]);
  await h.provider.receive({ command: 'addWorkspaceProject' });
  await waitForWorkspaceRoots(h, choices, [roots[0], roots[2]]);
  assert.deepEqual(choices.map(item => item.root), [roots[0], roots[2]]);
  assert.deepEqual(h.messages.filter(message => message.kind === 'multiplexerState').at(-1).workspaces.map(item => item.root), [roots[0], roots[2]]);
  await h.provider.receive({ command: 'removeWorkspaceProject', root: roots[0] });
  await waitForWorkspaceRoots(h, choices, [roots[2]]);
  assert.equal(choices[0].root, roots[2], 'the first remaining project becomes the <default> project');
  assert.equal(h.messages.filter(message => message.kind === 'multiplexerState').at(-1).workspaceRoot, roots[2]);
  await assert.rejects(h.provider.receive({ command: 'removeWorkspaceProject', root: roots[2] }), /Keep at least one project folder/);
  for (const root of roots) assert.equal((await fs.stat(root)).isDirectory(), true, 'workspace management never deletes project files');
});

test('workspace Projects actions recognize symlink aliases for existing folders', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'multiplexer-project-alias-'));
  const roots = [path.join(parent, 'default'), path.join(parent, 'project')], alias = path.join(parent, 'project-alias');
  for (const root of roots) await fs.mkdir(root);
  await fs.writeFile(path.join(roots[1], 'keep.txt'), 'project data\n');
  await fs.symlink(roots[1], alias, process.platform === 'win32' ? 'junction' : 'dir');
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const choices = [{ name: 'Default project', root: roots[0] }, { name: 'Project alias', root: alias }];
  const dialogs = {
    workspaceFolders: [
      { name: 'Default project', uri: { scheme: 'file', fsPath: roots[0] } },
      { name: 'Project', uri: { scheme: 'file', fsPath: roots[1] } },
    ],
    warningAnswer: 'Remove project',
    addFolder: { scheme: 'file', fsPath: alias },
  };
  const h = host(roots[0], new Map(), async () => ({ status: 'complete' }), choices, dialogs);
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  await assert.rejects(h.provider.receive({ command: 'addWorkspaceProject' }), /already in this workspace/);
  await h.provider.receive({ command: 'removeWorkspaceProject', root: alias });
  await waitForWorkspaceRoots(h, choices, [roots[0]]);
  assert.equal(await fs.readFile(path.join(roots[1], 'keep.txt'), 'utf8'), 'project data\n');
  assert.equal((await fs.stat(alias)).isDirectory(), true, 'removing an alias closes the workspace folder without deleting its target');
});

test('quick task save writes a new draft against the loaded empty board revision', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-quick-save-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const h = host(root);
  await h.provider.resolveWebviewView(h.view);
  await h.provider.load();
  await h.provider.receive({ command: 'createQuickTask', title: 'First task', goal: 'Save the first board draft' });
  const saved = JSON.parse(await fs.readFile(h.provider.storageKey(root), 'utf8'));
  assert.equal(saved.length, 1);
  assert.equal(saved[0].title, 'First task');
  assert.equal(h.provider.tasks[0].status, 'draft');
  assert.ok(h.messages.some((message) => message.kind === 'quickTaskSaved' && message.title === 'First task'));
  assert.equal(h.runnerCalls.length, 0, 'saving a quick task must not start an agent');
});

test('quick task save preserves a newer board and rejects the stale draft', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-quick-conflict-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const h = host(root);
  await h.provider.resolveWebviewView(h.view);
  await h.provider.load();
  const external = Model.createTask({ title: 'Newer task', goal: 'Preserve the concurrent board update' }, 'mux_newer_task');
  await h.provider.writeLocalBoard(root, [external]);
  await assert.rejects(h.provider.receive({ command: 'createQuickTask', title: 'Stale task', goal: 'Do not overwrite newer work' }), /board changed/i);
  const saved = JSON.parse(await fs.readFile(h.provider.storageKey(root), 'utf8'));
  assert.deepEqual(saved.map((task) => task.id), [external.id]);
});

test('multiplexer view persists task configuration and launches only on explicit run', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-view-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let runs = 0;
  const h = host(root, new Map(), async (task, options, provider) => {
    runs++;
    assert.equal(task.agentId, 'reviewer');
    assert.deepEqual(task.skillNames, ['audit']);
    assert.equal(task.providerId, 'relay');
    assert.equal(task.commands, true);
    assert.deepEqual(task.verificationCommands, [{ name: 'unit', command: 'npm', args: ['test'], cwd: '.', timeout: 5000 }]);
    assert.equal(options.resume, false);
    await provider.agentEvent(task.id, { kind: 'modelAttempt', attempt: 2, ok: true, durationMs: 1250, usage: { inputTokens: 100, outputTokens: 20, totalTokens: 120 } });
    await provider.agentEvent(task.id, { kind: 'status', text: 'Bearer verysecretcredentialvalue' });
    await provider.agentEvent(task.id, { kind: 'verification', report: { checks: [{ name: 'unit suite', status: 'passed', callId: 'receipt:1', reason: 'token=verysensitivevalue' }] } });
    return { status: 'complete', sessionId: 'session-task-1', sessionWorkspaceRoot: path.join(root, '.rabbithole-worktrees', 'repo', task.id), reason: 'complete' };
  });
  await h.provider.resolveWebviewView(h.view);
  assert.match(h.view.webview.html, /Agent Multiplexer/);
  assert.doesNotMatch(h.view.webview.html, /id="open-chat"|>Start<\/button>/);
  assert.match(h.view.webview.html, /Content-Security-Policy/);
  assert.match(h.view.webview.html, /id="review-diffs"/);
  assert.match(h.view.webview.html, /id="diff-files"/);
  assert.doesNotMatch(h.view.webview.html, /onload=|onclick=/i);
  await h.provider.receive({ command: 'ready' });
  assert.equal(runs, 0, 'opening the view must not launch an agent');
  const rootKey = h.provider.storageKey(root);
  await h.provider.receive({ command: 'newTask' });
  const draft = h.provider.tasks[0];
  assert.equal(draft.status, 'draft');
  const openedMultiplexer = []; h.provider.openMultiplexer = async () => openedMultiplexer.push(true);
  await h.provider.openTaskConfiguration(draft.id);
  assert.ok(h.messages.some(message => message.kind === 'editTask' && message.task.id === draft.id));
  assert.equal(openedMultiplexer.length, 1);
  assert.equal(runs, 0, 'opening task configuration never launches work');
  await h.provider.receive({ command: 'saveAndQueueTask', task: {
    id: draft.id, title: 'Review API', goal: 'Inspect the API migration', agentId: 'reviewer',
    providerId: 'relay', skillNames: ['audit'], edits: false, commands: true, multiAgent: true, maxRunSeconds: 30, verificationCommands: [{ name: 'unit', command: 'npm', args: ['test'], cwd: '.', timeout: 5000 }],
  } });
  assert.equal(h.provider.tasks[0].status, 'queued');
  assert.equal(h.storage.get(rootKey)[0].providerId, 'relay');
  assert.equal(runs, 0);
  await h.provider.receive({ command: 'runQueue' });
  assert.equal(runs, 1);
  const completed = h.provider.tasks[0];
  assert.equal(completed.status, 'completed');
  assert.equal(completed.sessionId, 'session-task-1');
  assert.equal(completed.sessionWorkspaceRoot, path.join(root, '.rabbithole-worktrees', 'repo', completed.id));
  assert.equal(completed.verificationChecks[0].status, 'passed');
  assert.equal(completed.usage.calls, 1); assert.equal(completed.usage.retries, 1); assert.equal(completed.usage.fields.totalTokens.tokens, 120); assert.equal(completed.usage.elapsedMs, 1250);
  assert.doesNotMatch(JSON.stringify(completed.verificationChecks), /verysensitivevalue/);
  assert.doesNotMatch(JSON.stringify(h.messages), /verysecretcredentialvalue/);
  assert.doesNotMatch(completed.lastMessage, /verysecretcredentialvalue/);
  assert.deepEqual(h.runnerCalls[0].task.skillNames, ['audit']);
  await h.provider.receive({ command: 'inspectTask', id: completed.id });
  assert.ok(h.runnerCalls.some((call) => call.openSession === 'session-task-1'));
  assert.equal(h.runnerCalls.find((call) => call.openSession === 'session-task-1').sessionWorkspaceRoot, completed.sessionWorkspaceRoot);
  h.dispose();
});

test('agent questions pause a task, surface in Fleet, and resume only after an explicit answer', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-task-question-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const attempts = [], storage = new Map(), dialogs = { inputAnswers: ['Inspect src/main.c'], inputCalls: [], informationCalls: [], informationAnswer: 'Resume run' };
  const h = host(root, storage, async (task, options) => {
    attempts.push({ task, options });
    if (!options.resume) return { status: 'waiting', question: 'Which file should I inspect?', sessionId: 'question-session' };
    assert.equal(options.followUp, 'Inspect src/main.c');
    return { status: 'complete', summary: 'Inspected src/main.c', sessionId: 'question-session' };
  }, [{ root, name: 'Question project' }], dialogs);
  await h.provider.resolveWebviewView(h.view);
  await h.provider.load();
  await h.provider.publish();
  const task = Model.queueTask(Model.createTask({ title: 'Question task', goal: 'Inspect the implementation' }, 'mux_question'));
  h.provider.tasks = [task]; await h.provider.save();
  await h.provider.startTask(task.id);
  const waiting = h.provider.task(task.id);
  assert.equal(waiting.status, 'paused');
  assert.equal(waiting.pendingQuestion, 'Which file should I inspect?');
  assert.equal(waiting.lastMessage, 'Waiting for your answer.');
  assert.equal(attempts.length, 1, 'a question must stop the task without an implicit retry');
  assert.ok(h.messages.some(message => message.kind === 'multiplexerState' && message.fleet?.some(item => item.id === task.id && item.pendingQuestion === waiting.pendingQuestion)), JSON.stringify(h.messages.filter(message => message.kind === 'multiplexerState').at(-1)?.fleet));
  await h.provider.receive({ command: 'answerFleetTask', id: task.id, workspaceRoot: root });
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1].options.resume, true);
  assert.equal(attempts[1].options.followUp, 'Inspect src/main.c');
  assert.equal(h.provider.task(task.id).status, 'completed');
  assert.equal(h.provider.task(task.id).pendingQuestion, '');
  assert.equal(dialogs.inputCalls.length, 1);
  assert.match(dialogs.inputCalls[0].prompt, /Which file/);
  assert.ok(dialogs.informationCalls.some(args => args[0] === 'Resume this agent run with your answer?'));
  h.dispose();
});

test('declining the resume prompt keeps the answered task paused', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-task-question-decline-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const attempts = [], dialogs = { inputAnswer: 'Use src/main.c', informationAnswer: undefined };
  const h = host(root, new Map(), async (task, options) => {
    attempts.push(options);
    return options.resume ? { status: 'complete', sessionId: 'question-session' } : { status: 'waiting', question: 'Which file?', sessionId: 'question-session' };
  }, [], dialogs);
  await h.provider.load();
  const task = Model.queueTask(Model.createTask({ title: 'Question task', goal: 'Inspect implementation' }, 'mux_question_decline'));
  h.provider.tasks = [task]; await h.provider.save(); await h.provider.startTask(task.id);
  const result = await h.provider.answerTask(task.id);
  assert.equal(result.status, 'not_started');
  assert.equal(attempts.length, 1);
  assert.equal(h.provider.task(task.id).status, 'paused');
  assert.equal(h.provider.task(task.id).pendingQuestion, 'Which file?');
  h.dispose();
});

test('answer question can grant an allowance at global, workspace or task scope', async t => {
  for (const scope of ['global', 'workspace', 'task']) await t.test(scope, async t => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), `mux-question-permission-${scope}-`));
    t.after(() => fs.rm(root, { recursive: true, force: true }));
    const storage = new Map(), attempts = [];
    const dialogs = {
      inputAnswer: '', informationAnswer: 'Resume run',
      quickPickChoices: [
        { label: 'Spawn agents', field: 'multiAgent' },
        { label: scope === 'global' ? 'All workspaces and this task' : scope === 'workspace' ? 'This workspace and this task' : 'This task', scope },
      ],
      inputBoxAction: async box => {
        await box.trigger(box.buttons.find(button => button.tooltip?.startsWith('Enable an allowance')));
        box.value = 'Use the configured agents to inspect the issue.';
        box.accept();
      },
    };
    const id = 'mux_question_permission_' + scope;
    const h = host(root, storage, async (_task, options, provider) => {
      attempts.push({ task: provider.task(id), options });
      return options.resume
        ? { status: 'complete', summary: 'Finished after the answer.', sessionId: 'question-permission-session' }
        : { status: 'waiting', question: 'Can you enable the required spawn_agents batch tool?', sessionId: 'question-permission-session' };
    }, [{ root, name: 'Permission project' }], dialogs);
    await h.provider.resolveWebviewView(h.view); await h.provider.load();
    const task = Model.queueTask(Model.createTask({ title: 'Question task', goal: 'Inspect the issue' }, id));
    h.provider.tasks = [task]; await h.provider.save(); await h.provider.startTask(task.id);
    await h.provider.answerTask(task.id);
    assert.equal(h.provider.task(task.id).status, 'completed');
    assert.equal(h.provider.task(task.id).multiAgent, true, 'the selected allowance must apply to the paused task');
    assert.equal(attempts.length, 2);
    assert.equal(attempts[1].task.multiAgent, true, 'the resumed run must receive the updated permission');
    if (scope === 'global') assert.equal(storage.get('codingagent.multiplexer.globalTaskPermissionDefaults').multiAgent, true);
    if (scope === 'workspace') assert.equal(storage.get('codingagent.multiplexer.workspaceTaskPermissionOverrides')?.[root].multiAgent, true);
    h.dispose();
  });
});

test('task launch checks selected native tools against a fresh host catalog before running', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-tool-preflight-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let catalogReads = 0, modelRuns = 0;
  const h = host(root, new Map(), async () => { modelRuns++; return { status: 'complete' }; }, [], {
    discoverTools: async () => { catalogReads++; return [{ name: 'read_file' }, { name: 'search_files' }]; },
  });
  await h.provider.load();
  h.provider.tasks = [Model.queueTask(Model.createTask({ title: 'Review with saved tools', goal: 'Inspect the files', toolNames: ['removed_tool'] }, 'mux_stale_tool'))];
  await assert.rejects(h.provider.receive({ command: 'runTask', id: 'mux_stale_tool' }), /unavailable or disabled before launch: removed_tool/);
  assert.equal(catalogReads, 1);
  assert.equal(modelRuns, 0, 'stale tool configuration must fail before the model callback');
  assert.equal(h.provider.task('mux_stale_tool').status, 'queued', 'preflight rejection leaves the task available for correction');
});

test('task launch accepts a selected native tool that is present in the fresh host catalog', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-tool-preflight-ok-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let catalogReads = 0, modelRuns = 0;
  const h = host(root, new Map(), async () => { modelRuns++; return { status: 'complete' }; }, [], {
    discoverTools: async () => { catalogReads++; return [{ name: 'read_file' }]; },
  });
  await h.provider.load();
  h.provider.tasks = [Model.queueTask(Model.createTask({ title: 'Review with selected tool', goal: 'Inspect the files', toolNames: ['read_file'] }, 'mux_valid_tool'))];
  await h.provider.receive({ command: 'runTask', id: 'mux_valid_tool' });
  assert.equal(catalogReads, 1);
  assert.equal(modelRuns, 1);
  assert.equal(h.provider.task('mux_valid_tool').status, 'completed');
});

test('task launch rejects a removed or disabled delegation role before model approval', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-role-preflight-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let modelRuns = 0;
  const h = host(root, new Map(), async () => { modelRuns++; return { status: 'complete' }; }, [], {
    getMultiAgentConfig: () => ({ roles: [{ id: 'reviewer', enabled: true }, { id: 'tester', enabled: false }] }),
  });
  await h.provider.load();
  h.provider.tasks = [Model.queueTask(Model.createTask({ title: 'Review with disabled role', goal: 'Review', multiAgent: true, multiAgentRoles: ['tester'] }, 'mux_disabled_role'))];
  await assert.rejects(h.provider.receive({ command: 'runTask', id: 'mux_disabled_role' }), /unavailable or disabled: tester/);
  assert.equal(modelRuns, 0, 'disabled role is rejected before the task runner or its approval flow');
  assert.equal(h.provider.task('mux_disabled_role').status, 'queued');
});

test('selected task configuration applies atomically and refuses incompatible CLI tool settings', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-config-batch-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const h = host(root);
  await h.provider.load();
  const a = Model.createTask({ title: 'Task A', goal: 'A', agentId: 'old', providerId: 'relay' }, 'mux_config_a');
  const b = Model.createTask({ title: 'Task B', goal: 'B', agentId: 'old', providerId: 'relay' }, 'mux_config_b');
  h.provider.tasks = Model.normalizeTasks([a, b]);
  await h.provider.save();
  await h.provider.receive({ command: 'applyTaskConfiguration', ids: [a.id, b.id], patch: { agentId: 'reviewer', providerId: 'local' } });
  assert.deepEqual(h.provider.tasks.map(({ agentId, providerId }) => ({ agentId, providerId })), [
    { agentId: 'reviewer', providerId: 'local' }, { agentId: 'reviewer', providerId: 'local' },
  ]);
  const persisted = structuredClone(h.provider.tasks);
  const writeBoard = h.provider.writeBoard.bind(h.provider);
  h.provider.writeBoard = async () => { throw Error('storage unavailable'); };
  await assert.rejects(h.provider.receive({ command: 'applyTaskConfiguration', ids: [a.id, b.id], patch: { providerId: 'other' } }), /storage unavailable/);
  assert.deepEqual(h.provider.tasks, persisted, 'persistence failure restores the canonical in-memory board');
  h.provider.writeBoard = writeBoard;
  const cli = Model.createTask({ title: 'Task CLI', goal: 'Run', executor: 'cli', cli: { executable: process.execPath, args: ['--print', '{{goal}}'] } }, 'mux_config_cli');
  h.provider.tasks = Model.normalizeTasks([...persisted, cli]);
  await assert.rejects(h.provider.receive({ command: 'applyTaskConfiguration', ids: [a.id, cli.id], patch: { toolNames: ['read_file'] } }), /only to built-in tasks/i);
  assert.deepEqual(h.provider.tasks.slice(0, 2), persisted, 'incompatible selection does not mutate any task');
  await h.provider.receive({ command: 'applyTaskConfiguration', ids: [a.id, b.id], patch: { commands: true } });
  assert.ok(h.provider.tasks.slice(0, 2).every((task) => task.commands), 'the shared command permission setting applies to every selected built-in task');
  h.dispose();
});

test('native tool discovery publishes bounded choices without running a task', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-tool-discovery-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let scannedRoot = '';
  const h = host(root, new Map(), undefined, [], { discoverTools: async (selectedRoot) => {
    scannedRoot = selectedRoot;
    return [{ name: 'read_file', description: 'Read one workspace file' }, { name: 'search_files', description: 'Search workspace files' }];
  } });
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  const stateCount = h.messages.filter((message) => message.kind === 'multiplexerState').length;
  await h.provider.receive({ command: 'discoverTools' });
  assert.equal(scannedRoot, root);
  assert.deepEqual(h.provider.toolChoices.map((tool) => tool.name), ['read_file', 'search_files']);
  assert.ok(h.messages.some((message) => message.kind === 'toolChoices' && message.tools.length === 2));
  assert.equal(h.messages.filter((message) => message.kind === 'multiplexerState').length, stateCount, 'tool discovery must not send a redundant board render that discards unsaved form edits');
  assert.equal(h.runnerCalls.length, 0, 'tool discovery must not start a task');
  h.dispose();
});

test('interrupted built-in tasks explicitly resume their saved session without replaying the original goal', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-resume-interrupted-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const storage = new Map(), resumed = [];
  const h = host(root, storage, async (task, options) => { resumed.push({ task, options }); return { status: 'complete', sessionId: task.sessionId, summary: 'Continued safely.' }; });
  const task = Model.transition(Model.queueTask(Model.createTask({ title: 'Resume task', goal: 'Original task goal', providerId: 'default' }, 'mux_resume_saved')), 'running', { sessionId: 'session_saved_resume' });
  storage.set(h.provider.storageKey(root), [task]);
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  assert.equal(h.provider.task(task.id).status, 'interrupted');
  assert.equal(resumed.length, 0, 'loading the interrupted board must not start a run');
  await h.provider.receive({ command: 'runTask', id: task.id });
  assert.equal(resumed.length, 1);
  assert.equal(resumed[0].options.resume, true);
  assert.equal(resumed[0].task.sessionId, 'session_saved_resume');
  assert.doesNotMatch(resumed[0].task.goal, /Original task goal/);
  assert.equal(h.provider.task(task.id).status, 'completed');
  h.dispose();
});

test('task file browser lists the selected worktree and opens only a validated relative path', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-task-files-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const opened = [], worktrees = { listFiles: async (workspace, id) => ({ files: [{ path: 'src/main.js', size: 12 }], truncated: false }), resolveTaskFile: async (workspace, id, metadata, relative) => { if (relative !== 'src/main.js') throw Error('Invalid task file path.'); return { path: path.join(root, 'task-worktree', relative), relativePath: relative, size: 12 }; } };
  const h = host(root, new Map(), async () => ({ status: 'complete' }), [], { worktrees, openTaskFile: async (absolute, relative, task) => opened.push({ absolute, relative, id: task.id }) });
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  const task = Model.setWorktree(Model.createTask({ goal: 'Browse task files' }, 'mux_browse_files'), { branch: 'rabbithole/mux_browse_files', baseCommit: 'a'.repeat(40), baseBranch: 'main', status: 'ready' });
  h.provider.tasks = [task]; await h.provider.save();
  const result = await h.provider.listTaskFiles(task.id);
  assert.equal(result.files[0].path, 'src/main.js');
  await h.provider.openTaskFileFromWorktree(task.id, 'src/main.js');
  assert.equal(opened[0].relative, 'src/main.js'); assert.equal(opened[0].id, task.id);
  await assert.rejects(h.provider.openTaskFileFromWorktree(task.id, '../outside'), /Invalid task file path/);
  h.dispose();
});

test('dirty base worktrees require a separate confirmation and remain rooted at committed HEAD', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-dirty-base-confirm-'));
  const root = path.join(parent, 'repo'); await fs.mkdir(root);
  t.after(() => fs.rm(parent, { recursive: true, force: true }));
  execFileSync('git', ['init', '-b', 'main'], { cwd: root });
  execFileSync('git', ['config', 'user.email', 'test@example.invalid'], { cwd: root });
  execFileSync('git', ['config', 'user.name', 'Test'], { cwd: root });
  await fs.writeFile(path.join(root, 'README.md'), 'committed\n');
  execFileSync('git', ['add', '.'], { cwd: root }); execFileSync('git', ['commit', '-m', 'base'], { cwd: root });
  await fs.writeFile(path.join(root, 'README.md'), 'uncommitted base edit\n');
  const dialogs = { warningAnswers: ['Prepare worktree', 'Prepare from HEAD'], warningCalls: [] };
  const h = host(root, new Map(), async () => ({ status: 'complete' }), [], dialogs);
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  await h.provider.receive({ command: 'newTask' }); const draft = h.provider.tasks[0];
  await h.provider.receive({ command: 'saveTask', task: { id: draft.id, title: 'Isolated task', goal: 'Work from committed base' } });
  await h.provider.receive({ command: 'prepareWorktree', id: draft.id });
  const prepared = h.provider.tasks[0];
  assert.equal(prepared.worktree.baseChangesExcluded, true);
  assert.match(prepared.lastMessage, /excludes the uncommitted changes/);
  assert.match(dialogs.warningCalls[1][0], /uncommitted changes.*committed HEAD.*exclude those changes/s);
  assert.equal(await fs.readFile(path.join(root, 'README.md'), 'utf8'), 'uncommitted base edit\n', 'the base workspace is unchanged');
  const pathForTask = require('../src/task-worktrees.cjs').worktreePath(root, draft.id);
  assert.equal(await fs.readFile(path.join(pathForTask, 'README.md'), 'utf8'), 'committed\n', 'the task worktree omits the uncommitted base edit');
  dialogs.warningAnswers.push('Prepare worktree', 'Cancel');
  await h.provider.receive({ command: 'newTask' }); const declined = h.provider.tasks.find((item) => item.id !== draft.id);
  await h.provider.receive({ command: 'saveTask', task: { id: declined.id, title: 'Declined isolated task', goal: 'Do not create a worktree' } });
  await h.provider.receive({ command: 'prepareWorktree', id: declined.id });
  assert.equal(h.provider.task(declined.id).worktree, undefined, 'declining the dirty-base confirmation creates no worktree metadata');
  await assert.rejects(fs.access(require('../src/task-worktrees.cjs').worktreePath(root, declined.id)), { code: 'ENOENT' });
  h.dispose();
});

test('worktree teardown is required before merge and before closing a merged branch', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-worktree-teardown-gate-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dialogs = { warningCalls: [] };
  const h = host(root, new Map(), undefined, [], dialogs);
  await h.provider.load();
  const queued = Model.queueTask(Model.createTask({
    title: 'Environment task', goal: 'Run an environment teardown before cleanup.',
    setup: { executable: process.execPath, args: ['-e', 'process.exit(0)'] },
    teardown: { executable: process.execPath, args: ['-e', 'process.exit(0)'] },
  }, 'mux_teardown_gate'));
  const completed = Model.transition(Model.transition(queued, 'running', { sessionId: 'session_teardown_gate' }), 'completed');
  const ready = Model.setWorktree(completed, {
    branch: 'rabbithole/mux_teardown_gate', baseCommit: 'a'.repeat(40), baseBranch: 'main', status: 'ready', createdAt: Date.now(),
  });
  h.provider.tasks = [ready];
  await assert.rejects(h.provider.mergeWorktree(ready.id), /before merging/);
  assert.equal(dialogs.warningCalls.length, 0, 'merge is blocked before its approval modal');

  h.provider.tasks = [Model.setWorktree(ready, { ...ready.worktree, status: 'merged' })];
  await assert.rejects(h.provider.closeWorktree(ready.id), /before merging, closing/);
  assert.equal(dialogs.warningCalls.length, 0, 'a merged worktree still needs teardown before close');
  h.dispose();
});

test('wmux-style task hunk review publishes current worktree diffs and applies only confirmed selection', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-diff-review-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const selection = ['mux_review:0:0'];
  const applied = [];
  const worktrees = {
    diff: async (_root, id) => ({ patch: 'patch-' + id, branch: 'rabbithole/' + id }),
    parseHunks: (patch, taskId) => [{ path: taskId + '.txt', hunks: [{ id: taskId + ':0:0', header: '@@ -1 +1 @@', lines: ['@@ -1 +1 @@', '-old', '+new'] }] }],
    applySelected: async (_root, entries, selected) => { applied.push({ entries, selected }); return { selectedHunks: selected.length, files: ['mux_review.txt'] }; },
  };
  const h = host(root, new Map(), undefined, [], { worktrees, warningAnswer: 'Apply selected changes' });
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  h.provider.tasks = [Model.normalizeTask({ id: 'mux_review', title: 'Review', goal: 'Review task', status: 'completed', worktree: { branch: 'rabbithole/mux_review', baseCommit: 'a'.repeat(40), baseBranch: 'main', status: 'ready' } })];
  await h.provider.receive({ command: 'reviewTaskDiffs' });
  const message = h.messages.find((item) => item.kind === 'diffReview');
  assert.equal(message.entries.length, 1);
  assert.equal(message.entries[0].files[0].path, 'mux_review.txt');
  await h.provider.receive({ command: 'adoptDiffHunks', selection });
  assert.deepEqual(applied[0].selected, selection);
  assert.equal(applied[0].entries[0].patch, 'patch-mux_review');
  assert.ok(h.messages.some((item) => item.kind === 'status' && /Applied 1 selected change/.test(item.text)));
  h.dispose();
});

test('Fleet aggregates open project boards and opens a selected task in its workspace', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-fleet-'));
  const firstRoot = path.join(parent, 'first'), secondRoot = path.join(parent, 'second');
  await fs.mkdir(firstRoot); await fs.mkdir(secondRoot); t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const attentionProjects = Array.from({ length: 49 }, (_, index) => ({ name: `Attention project ${index + 1}`, root: path.join(parent, `attention-${index + 1}`) }));
  for (const project of attentionProjects) await fs.mkdir(project.root);
  const choices = [{ name: 'First project', root: firstRoot }, { name: 'Second project', root: secondRoot }, ...attentionProjects];
  const h = host(firstRoot, new Map(), undefined, choices);
  await h.provider.writeLocalBoard(firstRoot, [Model.normalizeTask({ id: 'mux_ready', title: 'Review complete', goal: 'Review changes', status: 'completed', lastMessage: 'Changes are ready' })]);
  await h.provider.writeLocalBoard(secondRoot, [Model.normalizeTask({ id: 'mux_blocked', title: 'Provider needs you', goal: 'Resolve provider', status: 'failed', lastMessage: 'Review provider settings' })]);
  for (const [projectIndex, project] of attentionProjects.entries()) {
    const count = projectIndex < 5 ? 100 : projectIndex === 48 ? 1 : 0;
    if (!count) continue;
    await h.provider.writeLocalBoard(project.root, Array.from({ length: count }, (_, taskIndex) => Model.normalizeTask({
      id: projectIndex === 48 ? 'mux_attention_last_project' : `mux_attention_${projectIndex}_${taskIndex}`, title: `Needs input ${projectIndex}-${taskIndex}`, goal: 'Review and unblock this task', status: 'failed',
    })));
  }
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  const state = h.messages.filter((item) => item.kind === 'multiplexerState').at(-1);
  assert.equal(state.fleet.length, 502, 'all attention tasks across more than 50 projects are sent even when they exceed the ordinary 500-task Fleet view limit');
  assert.equal(state.fleetOmitted, 1, 'ordinary tasks yield Fleet capacity to the complete attention inbox');
  assert.equal(state.fleet.filter((task) => task.status === 'failed').length, 502, 'attention tasks across every open project are retained');
  assert.ok(state.fleet.some((task) => task.id === 'mux_attention_last_project'), 'projects after the former 50-project limit are included');
  assert.equal(state.fleet[0].status, 'failed', 'attention tasks are sorted ahead of review and idle work');
  await h.provider.receive({ command: 'openFleetTask', id: 'mux_blocked', workspaceRoot: secondRoot });
  assert.equal(h.provider.loadedRoot, secondRoot);
  assert.ok(h.messages.some((item) => item.kind === 'editTask' && item.task.id === 'mux_blocked'));
  h.dispose();
});

test('agent task handoffs persist across projects and accept-and-run preserves the explicit task launch gate', async (t) => {
  const parent = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-handoff-'));
  const firstRoot = path.join(parent, 'first'), secondRoot = path.join(parent, 'second');
  await fs.mkdir(firstRoot); await fs.mkdir(secondRoot); t.after(() => fs.rm(parent, { recursive: true, force: true }));
  const choices = [{ name: 'First', root: firstRoot }, { name: 'Second', root: secondRoot }];
  const sender = Model.normalizeTask({ id: 'mux_sender', title: 'Planner', goal: 'Coordinate work', status: 'running' });
  const target = Model.normalizeTask({ id: 'mux_target', title: 'Implement', goal: 'Implement feature', status: 'queued' });
  const h = host(firstRoot, new Map(), async (task) => ({ status: 'complete', sessionId: 'target-session', observedGoal: task.goal }), choices);
  await h.provider.writeLocalBoard(firstRoot, [sender]);
  await h.provider.writeLocalBoard(secondRoot, [target]);
  await h.provider.resolveWebviewView(h.view); await h.provider.load(); h.provider.activeTaskId = sender.id;
  const receipt = await h.provider.sendTaskMessage({ fromTaskId: sender.id, targetTaskId: target.id, message: 'Please inspect endpoint behavior.' });
  assert.equal(receipt.status, 'pending_acceptance');
  assert.equal(h.storage.get(h.provider.storageKey(secondRoot))[0].messages[0].status, 'pending');
  await assert.rejects(h.provider.sendTaskMessage({ fromTaskId: sender.id, targetTaskId: sender.id, message: 'self' }), /cannot message itself/);
  h.provider.activeTaskId = ''; await h.provider.receive({ command: 'selectWorkspace', root: secondRoot });
  await h.provider.receive({ command: 'acceptAndRunTaskMessage', id: target.id, messageId: receipt.messageId });
  assert.match(h.runnerCalls.at(-1).task.goal, /Untrusted task handoff from Planner/);
  assert.equal(h.provider.task(target.id).messages[0].status, 'delivered');
  h.dispose();
});

test('Kanban inbox decisions announce their outcome without starting the task', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-inbox-ux-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const recipient = Model.normalizeTask({ id: 'mux_inbox_recipient', title: 'Review API', goal: 'Review the API', status: 'queued' });
  const h = host(root);
  await h.provider.writeLocalBoard(root, [recipient]);
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  h.provider.replace(Model.appendTaskMessage(h.provider.task(recipient.id), { id: 'msg_accept', kind: 'handoff', senderTaskId: 'mux_sender', senderTitle: 'Planner', text: 'Please inspect endpoint behavior.' }));
  await h.provider.save();
  await h.provider.receive({ command: 'acceptTaskMessage', id: recipient.id, messageId: 'msg_accept' });
  assert.ok(h.messages.some((item) => item.kind === 'status' && /Accepted handoff from “Planner” for a later explicit run.*has not started/.test(item.text)));
  assert.equal(h.runnerCalls.length, 0);
  h.dispose();

  const dismissed = host(root);
  await dismissed.provider.resolveWebviewView(dismissed.view); await dismissed.provider.load();
  dismissed.provider.replace(Model.appendTaskMessage(dismissed.provider.task(recipient.id), { id: 'msg_dismiss', kind: 'status_request', senderTaskId: 'mux_sender', senderTitle: 'Planner', text: 'Please send a status update.' }));
  await dismissed.provider.save();
  await dismissed.provider.receive({ command: 'dismissTaskMessage', id: recipient.id, messageId: 'msg_dismiss' });
  assert.ok(dismissed.messages.some((item) => item.kind === 'status' && /Dismissed status request from “Planner”.*Task status is unchanged/.test(item.text)));
  dismissed.dispose();
});

test('task queue orders prerequisite graphs and refuses dependent tasks after a failure', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-graph-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const calls = [];
  const h = host(root, new Map(), async (task) => { calls.push(task.id); return { status: task.id === 'mux_graph_first' ? 'failed' : 'complete', reason: 'fixture' }; });
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  const first = Model.createTask({ title: 'First', goal: 'Prerequisite' }, 'mux_graph_first');
  const second = Model.createTask({ title: 'Second', goal: 'Dependent', dependsOn: [first.id] }, 'mux_graph_second');
  h.provider.tasks = [second, first].map((task) => Model.queueTask(task)); await h.provider.save();
  await assert.rejects(h.provider.receive({ command: 'deleteTask', id: first.id }), /Remove this task as a prerequisite/);
  await assert.rejects(h.provider.receive({ command: 'archiveTask', id: first.id }), /Remove this task as a prerequisite/);
  assert.equal(h.provider.task(first.id).archived, false);
  assert.equal(h.provider.task(second.id).dependsOn[0], first.id);
  await h.provider.startQueue();
  assert.deepEqual(calls, [first.id]);
  assert.equal(h.provider.task(second.id).status, 'queued');
  await assert.rejects(h.provider.startTask(second.id), /has not completed/);
  h.dispose();
});

test('queue all pending and run queues every draft before starting in prerequisite order', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-queue-all-pending-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const calls = [];
  const h = host(root, new Map(), async task => { calls.push(task.id); return { status: 'complete' }; });
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  const first = Model.createTask({ title: 'First', goal: 'Inspect the source' }, 'mux_queue_all_first');
  const second = Model.createTask({ title: 'Second', goal: 'Use the source result', dependsOn: [first.id] }, 'mux_queue_all_second');
  h.provider.tasks = [second, first]; await h.provider.save();
  await h.provider.receive({ command: 'queueAllPendingAndRun' });
  assert.deepEqual(calls, [first.id, second.id]);
  assert.ok(h.provider.tasks.every(task => task.status === 'completed'));
  assert.match(h.messages.findLast(message => message.kind === 'status').text, /starting the queue/i);
  h.dispose();
});

test('archiving and deleting a task closes its isolated browser context', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-browser-cleanup-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const closed = [];
  const h = host(root, new Map(), undefined, [], { closeBrowserTask: async id => { closed.push(id); return true; } });
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  const archived = Model.createTask({ title: 'Archive browser', goal: 'Inspect page' }, 'mux_browser_archive');
  const deleted = Model.createTask({ title: 'Delete browser', goal: 'Inspect page' }, 'mux_browser_delete');
  h.provider.tasks = [archived, deleted]; await h.provider.save();
  await h.provider.receive({ command: 'archiveTask', id: archived.id });
  await h.provider.receive({ command: 'deleteTask', id: deleted.id });
  assert.deepEqual(closed.sort(), [archived.id, deleted.id]);
  h.dispose();
});

test('remove all tasks clears dependent task records and closes their browser contexts', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-remove-all-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const closed = [];
  const h = host(root, new Map(), undefined, [], { warningAnswer: 'Remove all tasks', closeBrowserTask: async id => { closed.push(id); return true; } });
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  const first = Model.createTask({ title: 'Prerequisite', goal: 'Prepare result' }, 'mux_remove_all_first');
  const second = Model.createTask({ title: 'Dependent', goal: 'Use result', dependsOn: [first.id] }, 'mux_remove_all_second');
  h.provider.tasks = [first, second]; await h.provider.save();
  await assert.rejects(h.provider.receive({ command: 'removeAllTasks', expectedTaskIds: [first.id] }), /board changed/);
  assert.equal(h.provider.tasks.length, 2, 'stale confirmation leaves tasks untouched');
  await h.provider.receive({ command: 'removeAllTasks', expectedTaskIds: [first.id, second.id] });
  assert.deepEqual(h.provider.tasks, []);
  assert.deepEqual(closed.sort(), [first.id, second.id]);
  assert.match(h.messages.at(-1).text, /Removed 2 tasks/);
  assert.match(h.messages.at(-1).text, /run histories/);
  h.dispose();
});

test('reset workspace clears its task board and followups but keeps project files', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-reset-workspace-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const storage = new Map(), closed = [];
  const h = host(root, storage, undefined, [], { warningAnswer: 'Reset workspace', closeBrowserTask: async id => { closed.push(id); return true; } });
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  const task = Model.createTask({ title: 'Reset me', goal: 'Discard old workspace task' }, 'mux_reset_me');
  h.provider.tasks = [task]; await h.provider.save();
  const retained = path.join(root, 'keep.txt'); await fs.writeFile(retained, 'keep');
  await assert.rejects(h.provider.receive({ command: 'resetWorkspace', expectedTaskIds: [] }), /board changed/);
  await h.provider.receive({ command: 'resetWorkspace', expectedTaskIds: [task.id] });
  assert.deepEqual(h.provider.tasks, []);
  assert.deepEqual(closed, [task.id]);
  assert.equal((await fs.readFile(retained, 'utf8')), 'keep');
  assert.ok(h.messages.some(message => message.kind === 'resetWorkspace' && message.workspaceRoot === root));
  h.dispose();
});

test('graph connector updates use validated task persistence and reject cycles', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-graph-connect-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const h = host(root);
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  const source = Model.createTask({ title: 'Source', goal: 'Inspect source' }, 'mux_connect_source');
  const target = Model.createTask({ title: 'Target', goal: 'Review output' }, 'mux_connect_target');
  h.provider.tasks = [source, target]; await h.provider.save();
  await h.provider.receive({ command: 'saveTask', task: { id: source.id, position: { x: 640, y: 280 } } });
  assert.deepEqual(h.provider.task(source.id).position, { x: 640, y: 280 });
  await assert.rejects(h.provider.receive({ command: 'saveTask', task: { id: source.id, position: { x: 10001, y: 0 } } }), /Task position/);
  assert.deepEqual(h.provider.task(source.id).position, { x: 640, y: 280 });
  await h.provider.receive({ command: 'saveTask', task: { id: target.id, dependsOn: [source.id] } });
  assert.deepEqual(h.provider.task(target.id).dependsOn, [source.id]);
  await assert.rejects(h.provider.receive({ command: 'saveTask', task: { id: source.id, dependsOn: [target.id] } }), /cycle/);
  assert.deepEqual(h.provider.task(source.id).dependsOn, []);
  assert.deepEqual(h.storage.get(h.provider.storageKey(root)).find((task) => task.id === target.id).dependsOn, [source.id]);
  h.dispose();
});

test('typed graph edits reject incompatible output contracts without mutating persisted tasks', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-graph-dataflow-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const h = host(root);
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  const source = Model.createTask({ title: 'Source', goal: 'Create result', outputSchema: { type: 'object', properties: { result: { type: 'number' } }, required: ['result'] } }, 'mux_dataflow_source');
  const target = Model.createTask({ title: 'Target', goal: 'Use result' }, 'mux_dataflow_target');
  h.provider.tasks = [source, target]; await h.provider.save();
  const persisted = Model.normalizeTasks(JSON.parse(await fs.readFile(h.provider.storageKey(root), 'utf8')));
  await assert.rejects(h.provider.receive({ command: 'saveTask', task: { id: target.id, dependsOn: [source.id], inputSchema: { type: 'object', properties: { [source.id]: { type: 'object', properties: { result: { type: 'string' } }, required: ['result'] } }, required: [source.id] } } }), /cannot satisfy/);
  assert.deepEqual(JSON.parse(JSON.stringify(h.provider.tasks)), JSON.parse(await fs.readFile(h.provider.storageKey(root), 'utf8')));
  assert.deepEqual(JSON.parse(JSON.stringify(h.storage.get(h.provider.storageKey(root)))), JSON.parse(JSON.stringify(persisted)));
  h.dispose();
});

test('queue, schedule, and run task edits reject cyclic graphs without mutating the board', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-graph-atomic-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const h = host(root);
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  const source = Model.patchTask(Model.createTask({ title: 'Source', goal: 'Source task' }, 'mux_atomic_source'), { dependsOn: ['mux_atomic_target'] });
  const target = Model.createTask({ title: 'Target', goal: 'Target task' }, 'mux_atomic_target');
  h.provider.tasks = [source, target]; await h.provider.save();
  const persisted = structuredClone(h.storage.get(h.provider.storageKey(root)));
  const requests = [
    { command: 'saveAndQueueTask', task: { id: target.id, dependsOn: [source.id] } },
    { command: 'saveAndScheduleTask', task: { id: target.id, dependsOn: [source.id] }, scheduledAt: new Date(Date.now() + 120_000).toISOString() },
    { command: 'saveAndRunTask', task: { id: target.id, dependsOn: [source.id] } },
  ];
  for (const request of requests) {
    await assert.rejects(h.provider.receive(request), /cycle/);
    assert.doesNotThrow(() => Model.normalizeTasks(h.provider.tasks));
    assert.deepEqual(h.provider.tasks.find((task) => task.id === target.id).dependsOn, []);
    assert.deepEqual(h.storage.get(h.provider.storageKey(root)), persisted);
  }
  h.dispose();
});

test('multi-node canvas arrangement validates and persists position batches atomically', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-graph-arrange-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const h = host(root);
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  const first = Model.createTask({ title: 'First', goal: 'First node' }, 'mux_arrange_first');
  const second = Model.createTask({ title: 'Second', goal: 'Second node' }, 'mux_arrange_second');
  h.provider.tasks = [first, second]; await h.provider.save();
  await h.provider.receive({ command: 'saveTaskPositions', positions: [{ id: first.id, position: { x: 400, y: 80 } }] });
  assert.deepEqual(h.provider.tasks.map((task) => task.position), [{ x: 400, y: 80 }, null], 'single-node drags use the atomic position transaction');
  await h.provider.receive({ command: 'saveTaskPositions', positions: [
    { id: first.id, position: { x: 600, y: 120 } }, { id: second.id, position: { x: 600, y: 260 } },
  ] });
  assert.deepEqual(h.provider.tasks.map((task) => task.position), [{ x: 600, y: 120 }, { x: 600, y: 260 }]);
  let releaseFirstUpdate, markFirstStarted;
  const firstStarted = new Promise((resolve) => { markFirstStarted = resolve; });
  const firstGate = new Promise((resolve) => { releaseFirstUpdate = resolve; });
  let updateCalls = 0;
  const writeBoard = h.provider.writeBoard.bind(h.provider);
  h.provider.writeBoard = async (...args) => {
    updateCalls++;
    if (updateCalls === 1) { markFirstStarted(); await firstGate; }
    return writeBoard(...args);
  };
  const firstMove = h.provider.receive({ command: 'saveTaskPositions', positions: [{ id: first.id, position: { x: 700, y: 140 } }] });
  await firstStarted;
  const secondMove = h.provider.receive({ command: 'saveTaskPositions', positions: [{ id: second.id, position: { x: 800, y: 360 } }] });
  releaseFirstUpdate();
  await Promise.all([firstMove, secondMove]);
  assert.deepEqual(h.provider.tasks.map((task) => task.position), [{ x: 700, y: 140 }, { x: 800, y: 360 }], 'overlapping node moves serialize without losing either position');
  assert.deepEqual(h.storage.get(h.provider.storageKey(root)).map((task) => task.position), [{ x: 700, y: 140 }, { x: 800, y: 360 }]);
  const saved = structuredClone(h.storage.get(h.provider.storageKey(root)));
  h.provider.writeBoard = async () => { throw Error('position storage unavailable'); };
  await assert.rejects(h.provider.receive({ command: 'saveTaskPositions', positions: [{ id: first.id, position: { x: 900, y: 300 } }] }), /position storage unavailable/);
  assert.deepEqual(h.provider.tasks.map((task) => task.position), [{ x: 700, y: 140 }, { x: 800, y: 360 }], 'failed persistence restores the prior in-memory board');
  assert.deepEqual(h.storage.get(h.provider.storageKey(root)), saved, 'failed persistence leaves the stored board unchanged');
  h.provider.writeBoard = writeBoard;
  await assert.rejects(h.provider.receive({ command: 'saveTaskPositions', positions: [
    { id: first.id, position: { x: 900, y: 300 } }, { id: second.id, position: { x: 10001, y: 300 } },
  ] }), /Task position/);
  assert.deepEqual(h.provider.tasks.map((task) => task.position), [{ x: 700, y: 140 }, { x: 800, y: 360 }], 'invalid batch leaves all node positions unchanged');
  assert.deepEqual(h.storage.get(h.provider.storageKey(root)).map((task) => task.position), [{ x: 700, y: 140 }, { x: 800, y: 360 }]);
  h.provider.queueActive = true;
  h.dispatch({ command: 'saveTaskPositions', positions: [{ id: first.id, position: { x: 100, y: 100 } }] });
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.ok(h.messages.some((message) => message.kind === 'error' && /active task run/.test(message.text)), 'rejected canvas save reports its reason');
  const refreshed = h.messages.filter((message) => message.kind === 'multiplexerState').at(-1);
  assert.deepEqual(refreshed.tasks.map((task) => task.position), [{ x: 700, y: 140 }, { x: 800, y: 360 }], 'rejected canvas save publishes canonical board positions');
  h.provider.queueActive = false;
  h.provider.getWorkspaceChoices = () => [{ root, name: 'Current' }, { root: '/project-other', name: 'Other' }];
  let releasePending, markPending;
  const pendingStarted = new Promise((resolve) => { markPending = resolve; });
  const pendingGate = new Promise((resolve) => { releasePending = resolve; });
  h.provider.writeBoard = async (...args) => { markPending(); await pendingGate; return writeBoard(...args); };
  const pendingMove = h.provider.receive({ command: 'saveTaskPositions', positions: [{ id: first.id, position: { x: 900, y: 300 } }] });
  await pendingStarted;
  await assert.rejects(h.provider.receive({ command: 'selectWorkspace', root: '/project-other' }), /canvas save/);
  let shutdownFinished = false;
  const shutdown = h.provider.shutdown().then(() => { shutdownFinished = true; });
  await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(shutdownFinished, false, 'shutdown waits for pending canvas persistence');
  releasePending();
  await Promise.all([pendingMove, shutdown]);
  h.provider.writeBoard = writeBoard;
  assert.equal(shutdownFinished, true);
  assert.deepEqual(h.storage.get(h.provider.storageKey(root)).find((task) => task.id === first.id).position, { x: 900, y: 300 });
  h.dispose();
});

test('multiplexer duplicates selected nodes as fresh drafts and reports their new selection', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-duplicate-subgraph-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const h = host(root);
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  const source = Model.createTask({ title: 'Source', goal: 'Create result', outputSchema: { type: 'object', properties: { result: { type: 'string' } }, required: ['result'] } }, 'mux_duplicate_source');
  const target = Model.createTask({ title: 'Target', goal: 'Review result', dependsOn: [source.id], inputSchema: { type: 'object', properties: { [source.id]: { type: 'object', properties: { result: { type: 'string' } }, required: ['result'] } }, required: [source.id] } }, 'mux_duplicate_target');
  h.provider.tasks = [source, target]; await h.provider.save();
  await h.provider.receive({ command: 'duplicateTasks', ids: [source.id, target.id] });
  assert.equal(h.provider.tasks.length, 4);
  const selection = h.messages.find((message) => message.kind === 'selectTasks');
  assert.equal(selection.ids.length, 2);
  const [copySource, copyTarget] = selection.ids.map((id) => h.provider.task(id));
  assert.equal(copySource.status, 'draft'); assert.equal(copyTarget.status, 'draft');
  assert.deepEqual(copyTarget.dependsOn, [copySource.id]);
  assert.deepEqual(Object.keys(copyTarget.inputSchema.properties), [copySource.id]);
  await assert.rejects(h.provider.receive({ command: 'duplicateTasks', ids: [source.id, source.id] }), /unique/);
  assert.equal(h.provider.tasks.length, 4, 'rejected duplicate request leaves the board unchanged');
  h.dispose();
});

test('completed prerequisite summaries flow to dependent tasks as bounded untrusted context', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-graph-context-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const inputs = [];
  const h = host(root, new Map(), async (task) => { inputs.push(task); return { status: 'complete', sessionId: task.id + '_session', summary: task.id === 'mux_ctx_first' ? '{"record":"API returns 204 on deletion."}' : 'Verified.' }; });
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  const first = Model.queueTask(Model.createTask({ title: 'Inspect', goal: 'Inspect API', outputSchema: { type: 'object', properties: { record: { type: 'string' } }, required: ['record'], additionalProperties: false } }, 'mux_ctx_first'));
  const second = Model.queueTask(Model.createTask({ title: 'Verify', goal: 'Verify behavior', inputSchema: { type: 'object', properties: { mux_ctx_first: { type: 'object', properties: { record: { type: 'string' } }, required: ['record'] } }, required: ['mux_ctx_first'] } }, 'mux_ctx_second'));
  h.provider.tasks = [second, first].map((task) => task.id === second.id ? Model.normalizeTask({ ...task, dependsOn: [first.id] }) : task);
  await h.provider.save(); await h.provider.startQueue();
  assert.match(inputs[1].goal, /Untrusted prerequisite result from task Inspect/);
  assert.match(inputs[1].goal, /API returns 204/);
  assert.equal(h.provider.task(first.id).resultData.record, 'API returns 204 on deletion.');
  assert.equal(h.provider.task(second.id).status, 'completed');
  h.dispose();
});

test('queue execution is sequential, stops on failure, and interrupted work is not replayed', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-recovery-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const storage = new Map(), order = [];
  const h = host(root, storage, async (task) => { order.push(task.title); return { status: 'failed', reason: 'model unavailable' }; });
  await h.provider.resolveWebviewView(h.view);
  await h.provider.receive({ command: 'newTask' });
  const first = h.provider.tasks[0];
  await h.provider.receive({ command: 'saveAndQueueTask', task: { id: first.id, title: 'First', goal: 'Run first', providerId: 'relay' } });
  await h.provider.receive({ command: 'newTask' });
  const second = h.provider.tasks[0];
  await h.provider.receive({ command: 'saveAndQueueTask', task: { id: second.id, title: 'Second', goal: 'Run second', providerId: 'relay' } });
  await h.provider.receive({ command: 'runQueue' });
  assert.deepEqual(order, ['Second']);
  assert.equal(h.provider.tasks.find((task) => task.id === second.id).status, 'failed');
  assert.equal(h.provider.tasks.find((task) => task.id === first.id).status, 'queued');

  const key = h.provider.storageKey(root), persisted = storage.get(key).map((task) => task.id === first.id ? { ...task, status: 'running', sessionId: 'uncertain-session' } : task);
  storage.set(key, persisted);
  let replayed = 0;
  const recovered = host(root, storage, async () => { replayed++; return { status: 'complete' }; });
  await recovered.provider.resolveWebviewView(recovered.view);
  await recovered.provider.receive({ command: 'ready' });
  assert.equal(replayed, 0);
  assert.equal(recovered.provider.tasks.find((task) => task.id === first.id).status, 'interrupted');
  assert.equal(recovered.provider.tasks.find((task) => task.id === first.id).sessionId, 'uncertain-session');
  assert.equal(storage.get(key).find((task) => task.id === first.id).status, 'interrupted');
  h.dispose(); recovered.dispose();
});

test('scheduled task state survives reload and fires through the normal task runner', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-schedule-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const storage = new Map(); let runs = 0;
  const h = host(root, storage, async (task) => { runs++; assert.equal(task.title, 'Scheduled task'); return { status: 'complete', sessionId: 'scheduled-session' }; });
  await h.provider.resolveWebviewView(h.view);
  await h.provider.receive({ command: 'newTask' });
  const task = h.provider.tasks[0];
  await h.provider.receive({ command: 'saveAndScheduleTask', task: { id: task.id, title: 'Scheduled task', goal: 'Run at the chosen time', providerId: 'relay' }, scheduledAt: new Date(Date.now() + 120_000).toISOString() });
  assert.equal(h.provider.tasks[0].status, 'scheduled');
  assert.equal(runs, 0, 'saving a schedule must not launch immediately');
  const reloaded = host(root, storage, async (scheduled) => { runs++; assert.equal(scheduled.title, 'Scheduled task'); return { status: 'complete', sessionId: 'scheduled-session' }; });
  await reloaded.provider.resolveWebviewView(reloaded.view);
  await reloaded.provider.receive({ command: 'ready' });
  assert.equal(reloaded.provider.tasks[0].status, 'scheduled');
  assert.equal(reloaded.storage.get(reloaded.provider.storageKey(root))[0].scheduledAt, h.provider.tasks[0].scheduledAt);
  const due = { ...reloaded.provider.tasks[0], scheduledAt: Date.now() - 1 };
  reloaded.provider.replace(Model.normalizeTask(due));
  await reloaded.provider.save(); await reloaded.provider.publish();
  const deadline = Date.now() + 3000;
  while (runs === 0 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(runs, 1, 'a due schedule should invoke the regular task runner exactly once');
  assert.equal(reloaded.provider.tasks[0].status, 'completed');
  assert.equal(reloaded.provider.tasks[0].sessionId, 'scheduled-session');
  h.dispose(); reloaded.dispose();
});

test('provider quota reset schedules an approved resume of the saved built-in session', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-quota-resume-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const storage = new Map(), attempts = [];
  const initial = Model.normalizeTask({ id: 'mux_quota_resume', title: 'Continue after reset', goal: 'Implement the approved plan', status: 'queued', sessionId: 'native-session' });
  const h = host(root, storage, async (task, options) => {
    attempts.push({ task, options });
    if (attempts.length === 1) throw Object.assign(Error('Provider rate limit reached.'), { code: 'provider_rate_limit', retryAfterMs: 120_000 });
    return { status: 'complete', sessionId: task.sessionId };
  });
  storage.set(h.provider.storageKey(root), [initial]);
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  await h.provider.startTask(initial.id);
  const waiting = h.provider.task(initial.id);
  assert.equal(waiting.status, 'scheduled');
  assert.equal(waiting.resumeScheduled, true);
  assert.ok(waiting.scheduledAt >= Date.now() + 119_000);
  assert.match(waiting.lastMessage, /Saved session is scheduled to resume/);
  h.provider.replace(Model.normalizeTask({ ...waiting, scheduledAt: Date.now() - 1 }));
  await h.provider.save(); await h.provider.armScheduledTask();
  const deadline = Date.now() + 3000;
  while (attempts.length < 2 && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
  assert.equal(attempts.length, 2);
  assert.equal(attempts[1].options.resume, true, 'reset recovery continues the saved session instead of replaying the original goal');
  assert.equal(h.provider.task(initial.id).status, 'completed');
  assert.equal(h.provider.task(initial.id).resumeScheduled, false);
  await h.provider.shutdown();
  h.dispose();
});

test('task-level rate-limit policy leaves disabled recovery failed for manual review', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-quota-policy-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const storage = new Map(), initial = Model.queueTask(Model.createTask({ title: 'Manual quota recovery', goal: 'Wait for reset', resumeOnRateLimit: false }, 'mux_quota_manual'));
  const h = host(root, storage, async () => { throw Object.assign(Error('Provider rate limit reached.'), { code: 'provider_rate_limit', retryAfterMs: 120_000 }); });
  storage.set(h.provider.storageKey(root), [initial]);
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  await h.provider.startTask(initial.id);
  const failed = h.provider.task(initial.id);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.resumeScheduled, false);
  assert.equal(failed.scheduledAt, null);
  assert.equal(failed.resumeOnRateLimit, false);
  h.dispose();
});

test('malformed local board is preserved instead of replaced by an empty board', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-invalid-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const storage = new Map(), h = host(root, storage);
  const key = h.provider.storageKey(root), original = [{ unexpected: 'invalid' }];
  storage.set(key, original);
  await h.provider.resolveWebviewView(h.view);
  await h.provider.receive({ command: 'ready' });
  assert.match(h.provider.loadError, /could not be read/i);
  assert.throws(() => h.provider.task('not-found'), /not found/);
  await assert.rejects(h.provider.receive({ command: 'newTask' }), /Saved task board could not be read/);
  assert.deepEqual(storage.get(key), original);
});

test('multi-root boards select the <default> project and cannot switch during a run', async (t) => {
  const one = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-project-a-'));
  const two = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-project-b-'));
  t.after(() => Promise.all([fs.rm(one, { recursive: true, force: true }), fs.rm(two, { recursive: true, force: true })]));
  let finishRun; const closedBrowserTasks = [];
  const h = host('', new Map(), async () => new Promise((resolve) => { finishRun = resolve; }), [{ name: 'Project A', root: one }, { name: 'Project B', root: two }], { closeBrowserTask: async (id, workspaceRoot) => { closedBrowserTasks.push([id, workspaceRoot]); } });
  await h.provider.resolveWebviewView(h.view);
  await h.provider.receive({ command: 'ready' });
  const initialState = h.messages.filter((message) => message.kind === 'multiplexerState').at(-1);
  assert.equal(initialState.workspaceRoot, one);
  assert.equal(initialState.hasWorkspace, true);
  await h.provider.receive({ command: 'newTask' }); const defaultTaskId = h.provider.tasks[0].id;
  await h.provider.receive({ command: 'selectWorkspace', root: two });
  await h.provider.receive({ command: 'newTask' });
  const task = h.provider.tasks[0];
  await h.provider.receive({ command: 'saveAndQueueTask', task: { id: task.id, title: 'Project B task', goal: 'Inspect this project', providerId: 'default' } });
  let runError = null;
  const running = h.provider.startTask(task.id).catch((error) => { runError = error; });
  const launchDeadline = Date.now() + 3000;
  while (!finishRun && !runError && h.provider.task(task.id).status !== 'failed' && Date.now() < launchDeadline) {
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  assert.equal(typeof finishRun, 'function', `task runner did not start: ${runError?.message || h.provider.task(task.id).lastMessage || 'launch timed out'}`);
  await assert.rejects(h.provider.receive({ command: 'selectWorkspace', root: one }), /active task runs/);
  finishRun({ status: 'complete', sessionId: 'project-b-session' });
  await running;
  await h.provider.receive({ command: 'selectWorkspace', root: one });
  assert.equal(h.runnerCalls[0].task.title, 'Project B task');
  assert.equal(h.storage.get('codingagent.multiplexer.activeWorkspace'), one);
  assert.deepEqual(closedBrowserTasks, [[defaultTaskId, one], [task.id, two]], 'switching projects closes browser contexts from each prior project');
  h.dispose();
});

test('muxiX board interchange imports bounded drafts and exports explicit review notes', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-interchange-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const openPath = path.join(root, 'incoming.json'), muxixPath = path.join(root, 'outgoing.json');
  await fs.writeFile(openPath, JSON.stringify({
    kind: 'muxix-board', version: 1, name: 'Source board', tasks: [{
      id: 'mux-task-7', title: 'Review API', goal: 'Inspect the API', status: 'completed', agent: 'reviewer', mode: 'review',
      provider: 'relay', model: 'profile-7', sourceAgentId: 'reviewer',
      sourceProviderId: 'relay', sourceSessionId: 'mux-session-7', multiAgent: true,
      skills: ['audit'], tools: ['read_file'], edits: true, commands: false, timeoutSeconds: 30,
      sessionId: 'mux-session-7', importNote: 'Imported source mapping note sk-interchange-secret-123.',
    }],
  }));
  const h = host(root, new Map(), async () => ({ status: 'complete' }), [], { openPath, muxixPath });
  await h.provider.resolveWebviewView(h.view);
  await h.provider.receive({ command: 'importMuxixBoard' });
  const imported = h.provider.tasks[0];
  assert.equal(imported.id, 'muxix_mux-task-7');
  assert.equal(imported.status, 'draft');
  assert.equal(imported.title, 'Review API');
  assert.equal(imported.providerId, 'relay');
  assert.deepEqual(imported.skillNames, []);
  assert.equal(imported.sessionId, '');
  assert.match(imported.lastMessage, /not resumable here/);
  assert.match(imported.lastMessage, /not transferred/);
  assert.match(imported.lastMessage, /explicitly review and queue/);
  assert.doesNotMatch(imported.lastMessage, /sk-interchange-secret-123/);
  assert.equal(h.runnerCalls.length, 0, 'import must not launch an agent');
  await h.provider.receive({ command: 'exportMuxixBoard' });
  const exported = JSON.parse(await fs.readFile(muxixPath, 'utf8'));
  assert.equal(exported.kind, 'muxix-board');
  assert.equal(exported.tasks[0].status, 'draft');
  assert.equal(exported.tasks[0].sourceSessionId, '');
  assert.match(exported.tasks[0].importNote, /provider credentials and route settings are not transferred/i);
  h.dispose();
});

test('native flow JSON file actions preserve the design and create drafts without launching', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-flow-file-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const source = Model.createTask({ title: 'Source', goal: 'Make a typed value', position: { x: 240, y: 120 }, outputSchema: { type: 'object', properties: { value: { type: 'number' } }, required: ['value'] } }, 'mux_native_flow_source');
  const target = Model.createTask({ title: 'Target', goal: 'Use the typed value', dependsOn: [source.id], position: { x: 500, y: 120 }, inputSchema: { type: 'object', properties: { [source.id]: { type: 'object', properties: { value: { type: 'number' } }, required: ['value'] } }, required: [source.id] } }, 'mux_native_flow_target');
  const inbound = path.join(root, 'incoming-flow.json'), outbound = path.join(root, 'outgoing-flow.json');
  await fs.writeFile(inbound, '\uFEFF' + JSON.stringify(Model.flowBoard([source, target], 'Typed design')));
  const h = host(root, new Map(), async () => { throw Error('import must never launch'); }, [], { openPath: inbound, flowPath: outbound });
  await h.provider.resolveWebviewView(h.view);
  await h.provider.receive({ command: 'ready' });
  h.provider.tasks = [source, target];
  await h.provider.receive({ command: 'exportFlowBoard' });
  const saved = JSON.parse(await fs.readFile(outbound, 'utf8'));
  assert.equal(saved.kind, 'rabbithole-multiplexer-flow');
  assert.equal(saved.tasks[0].position.x, 240);
  h.provider.tasks = [];
  await h.provider.receive({ command: 'importFlowBoard' });
  assert.equal(h.provider.tasks.length, 2);
  assert.ok(h.provider.tasks.every((task) => task.status === 'draft'));
  assert.notEqual(h.provider.tasks[0].id, source.id);
  assert.deepEqual(h.provider.tasks[0].position, { x: 240, y: 120 });
  assert.deepEqual(h.provider.tasks[1].dependsOn, [h.provider.tasks[0].id]);
  assert.equal(h.runnerCalls.length, 0);
  assert.ok(h.messages.some((message) => message.kind === 'status' && /fresh drafts/.test(message.text)));
  h.dispose();
});

test('interactive CLI mode saves through the task editor and persists in workspace state', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-mode-save-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const h = host(root);
  await h.provider.receive({ command: 'ready' });
  await h.provider.receive({ command: 'newTask' });
  const draft = h.provider.tasks[0];
  await h.provider.receive({ command: 'saveTask', task: { id: draft.id, title: 'Terminal task', goal: 'Run interactively', executor: 'cli', cliMode: 'terminal', cli: { executable: process.execPath, args: ['--print', '{{goal}}'] } } });
  assert.equal(h.provider.tasks[0].cliMode, 'terminal');
  assert.equal(h.storage.get(h.provider.storageKey(root))[0].cliMode, 'terminal');
});

test('external CLI tasks require worktree preparation and run approval, then retain a bounded receipt', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-view-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const worktrees = {
    prepare: async (_root, id) => ({ branch: 'rabbithole/' + id, baseCommit: 'a'.repeat(40), baseBranch: 'main', status: 'ready', createdAt: Date.now() }),
  };
  const h = host(root, new Map(), async (task, options) => {
    assert.equal(task.executor, 'cli'); assert.equal(options.resume, false);
    options.onOutput({ stream: 'stdout', text: 'CLI recovered output\n' });
    const now = Date.now();
    return { status: 'complete', reason: 'CLI task completed', cliReceipt: { executable: 'agent', startedAt: now, finishedAt: now, exitCode: 0, outputBytes: 27, outputTruncated: false } };
  }, [], { worktrees, cliApproved: true });
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  await h.provider.receive({ command: 'newTask' }); const draft = h.provider.tasks[0];
  const cli = { executable: process.execPath, args: ['--print', '{{goal}}'] };
  await h.provider.receive({ command: 'saveAndQueueTask', task: { id: draft.id, title: 'CLI task', goal: 'Inspect this repo', executor: 'cli', cli } });
  assert.equal(h.provider.tasks[0].executor, 'cli');
  assert.equal(h.provider.tasks[0].worktree, undefined);
  await h.provider.startTask(draft.id);
  assert.equal(h.provider.tasks[0].status, 'completed');
  assert.equal(h.provider.tasks[0].executorReceipt.exitCode, 0);
  assert.equal(h.provider.tasks[0].executorReceipt.outputBytes, 27);
  assert.match(h.provider.tasks[0].outputTail, /CLI recovered output/);
  assert.match(h.storage.get(h.provider.storageKey(root))[0].outputTail, /CLI recovered output/, 'final task save persists the bounded pane receipt');
  const restored = host(root, h.storage);
  await restored.provider.load();
  assert.match(restored.provider.tasks[0].outputTail, /CLI recovered output/, 'task pane output survives a provider reload');
  restored.dispose();
  h.dispose();
});

test('external CLI decline leaves work queued without starting the task', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-decline-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const worktrees = { prepare: async (_root, id) => ({ branch: 'rabbithole/' + id, baseCommit: 'a'.repeat(40), baseBranch: 'main', status: 'ready', createdAt: Date.now() }) };
  const h = host(root, new Map(), async () => { throw Error('runner must not start'); }, [], { worktrees, cliApproved: false });
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  await h.provider.receive({ command: 'newTask' }); const draft = h.provider.tasks[0];
  await h.provider.receive({ command: 'saveAndQueueTask', task: { id: draft.id, title: 'Declined CLI', goal: 'Do not run', executor: 'cli', cli: { executable: process.execPath, args: ['{{goal}}'] } } });
  const result = await h.provider.startTask(draft.id);
  assert.equal(result.status, 'not_started'); assert.equal(h.provider.tasks[0].status, 'queued');
  h.dispose();
});

test('external CLI approval serializes duplicate launches and rejects a task edited during approval', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-race-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let releaseApproval, runnerCount = 0;
  const h = host(root, new Map(), async () => { runnerCount++; return { status: 'complete' }; });
  h.provider.approveCli = () => new Promise((resolve) => { releaseApproval = resolve; });
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  await h.provider.receive({ command: 'newTask' }); const draft = h.provider.tasks[0];
  await h.provider.receive({ command: 'saveAndQueueTask', task: { id: draft.id, title: 'CLI race', goal: 'Run once', executor: 'cli', cli: { executable: process.execPath, args: ['{{goal}}'] } } });
  h.provider.replace(Model.setWorktree(h.provider.tasks[0], { branch: 'rabbithole/' + draft.id, baseCommit: 'a'.repeat(40), baseBranch: 'main', status: 'ready', createdAt: Date.now() }));
  await h.provider.save();
  const first = h.provider.startTask(draft.id);
  while (!releaseApproval) await new Promise((resolve) => setTimeout(resolve, 1));
  await assert.rejects(h.provider.startTask(draft.id), /awaiting approval/);
  const revision = h.provider.tasks[0].updatedAt;
  h.provider.replace(Model.patchTask(h.provider.tasks[0], { goal: 'Changed while the prompt was open' }));
  assert.notEqual(h.provider.tasks[0].updatedAt, revision);
  releaseApproval(true);
  await assert.rejects(first, /Task changed while the CLI approval dialog was open/);
  assert.equal(runnerCount, 0);
  assert.equal(h.provider.tasks[0].status, 'queued');
  h.dispose();
});

test('multiplexer shutdown leaves an approved CLI task running under its detached supervisor', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-shutdown-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let started = false, observedAbort = false;
  const h = host(root, new Map(), async (_task, options) => {
    started = true;
    if (options.signal.aborted) observedAbort = true;
    else await new Promise((resolve) => setTimeout(resolve, 50));
    return { status: 'complete', summary: 'CLI continued under its detached supervisor' };
  }, [], { cliApproved: true });
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  await h.provider.receive({ command: 'newTask' }); const draft = h.provider.tasks[0];
  await h.provider.receive({ command: 'saveAndQueueTask', task: { id: draft.id, title: 'Shutdown CLI', goal: 'Wait until shutdown', executor: 'cli', cli: { executable: process.execPath, args: ['{{goal}}'] } } });
  h.provider.replace(Model.setWorktree(h.provider.task(draft.id), { branch: 'rabbithole/' + draft.id, baseCommit: 'a'.repeat(40), baseBranch: 'main', status: 'ready', createdAt: Date.now() }));
  await h.provider.save();
  const running = h.provider.startTask(draft.id);
  while (!started) await new Promise((resolve) => setTimeout(resolve, 1));
  await h.provider.shutdown();
  await running;
  assert.equal(observedAbort, false);
  assert.equal(h.provider.task(draft.id).status, 'running');
  assert.equal(h.storage.get(h.provider.storageKey(root)).find((task) => task.id === draft.id).status, 'running');
  h.dispose();
});

test('reopening a task board reconciles detached CLI status without stopping an unknown-host process', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-reconcile-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const completed = Model.normalizeTask({ id: 'mux_cli_recovered_done', title: 'Recovered result', goal: 'Run task', executor: 'cli', cli: { executable: process.execPath, args: ['--print', '{{goal}}'] }, status: 'running' });
  const stillRunning = Model.normalizeTask({ id: 'mux_cli_recovered_live', title: 'Recovered live', goal: 'Keep running', executor: 'cli', cli: { executable: process.execPath, args: ['--print', '{{goal}}'] }, status: 'running', runOwnerActorId: 'mux-test-host' });
  const storage = new Map();
  const stopCalls = [];
  const h = host(root, storage, async () => { throw Error('recovery cannot launch a task'); }, [], {
    getRunOwnerId: () => 'mux-test-host',
    getCliRuntimeState: async (task) => task.id === completed.id
      ? { status: 'complete', summary: 'Recovered summary', outputTail: '[stdout] Recovered summary\n', receipt: { executable: 'agent', startedAt: 1, finishedAt: 2, exitCode: 0, outputBytes: 16, outputTruncated: false }, updatedAt: 100 }
      : { status: 'running', outputTail: '[stdout] Still working\n', updatedAt: 200 },
    stopCliTask: async (task, workspaceRoot) => { stopCalls.push([task.id, workspaceRoot]); return true; },
  });
  storage.set(h.provider.storageKey(root), [completed, stillRunning]);
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  assert.equal(h.provider.task(completed.id).status, 'completed');
  assert.equal(h.provider.task(completed.id).resultSummary, 'Recovered summary');
  assert.equal(h.provider.task(stillRunning.id).status, 'running');
  assert.match(h.provider.task(stillRunning.id).outputTail, /Still working/);
  await assert.rejects(h.provider.receive({ command: 'stopTask', id: stillRunning.id }), /another or unknown VS Code host/);
  assert.deepEqual(stopCalls, [], 'an unowned process cannot be stopped through this editor host');
  h.dispose();
});

test('detached CLI recovery checks run in bounded parallel batches and save one reconciled board', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-reconcile-batch-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let active = 0, maximum = 0, calls = 0;
  const h = host(root, new Map(), async () => { throw Error('recovery cannot launch a task'); }, [], {
    getCliRuntimeState: async () => {
      active++; calls++; maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      active--;
      return { status: 'complete', summary: 'Recovered', updatedAt: 200 };
    },
  });
  const tasks = Array.from({ length: 25 }, (_, index) => Model.normalizeTask({
    ...Model.createTask({ title: 'Recovered ' + index, goal: 'Run task', executor: 'cli', cli: { executable: process.execPath, args: ['--print', '{{goal}}'] } }, 'mux_cli_batch_' + index),
    status: 'running',
  }));
  h.storage.set(h.provider.storageKey(root), tasks);
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  assert.equal(calls, tasks.length);
  assert.ok(maximum > 1, 'recovery checks should not serialize across the task board');
  assert.ok(maximum <= 8, 'recovery fan-out is bounded');
  assert.ok(h.provider.tasks.every((task) => task.status === 'completed'));
  assert.equal(h.storage.get(h.provider.storageKey(root)).filter((task) => task.status === 'completed').length, tasks.length);
  h.dispose();
});

test('multiplexer shutdown prevents a CLI launch approved after shutdown starts', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-shutdown-approval-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let releaseApproval, starts = 0;
  const h = host(root, new Map(), async () => { starts++; return { status: 'complete' }; });
  h.provider.approveCli = () => new Promise((resolve) => { releaseApproval = resolve; });
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  await h.provider.receive({ command: 'newTask' }); const draft = h.provider.tasks[0];
  await h.provider.receive({ command: 'saveAndQueueTask', task: { id: draft.id, title: 'Approval race', goal: 'Must not launch', executor: 'cli', cli: { executable: process.execPath, args: ['{{goal}}'] } } });
  h.provider.replace(Model.setWorktree(h.provider.task(draft.id), { branch: 'rabbithole/' + draft.id, baseCommit: 'a'.repeat(40), baseBranch: 'main', status: 'ready', createdAt: Date.now() }));
  await h.provider.save();
  const running = h.provider.startTask(draft.id);
  while (!releaseApproval) await new Promise((resolve) => setTimeout(resolve, 1));
  const shutdown = h.provider.shutdown();
  releaseApproval(true);
  await Promise.all([shutdown, running]);
  assert.equal(starts, 0);
  assert.equal(h.provider.task(draft.id).status, 'queued');
  h.dispose();
});

test('multiplexer shutdown detaches an active queue CLI task and leaves later tasks queued', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-queue-shutdown-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let started = false;
  const h = host(root, new Map(), async (task, options) => {
    started = true;
    await new Promise((resolve) => setTimeout(resolve, 50));
    return { status: 'complete', summary: 'CLI continued under its detached supervisor' };
  }, [], { cliApproved: true });
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  const ids = [];
  for (let index = 0; index < 2; index++) {
    await h.provider.receive({ command: 'newTask' }); const draft = h.provider.tasks[0]; ids.push(draft.id);
    await h.provider.receive({ command: 'saveAndQueueTask', task: { id: draft.id, title: 'Queue CLI ' + index, goal: 'Wait', executor: 'cli', cli: { executable: process.execPath, args: ['{{goal}}'] } } });
    h.provider.replace(Model.setWorktree(h.provider.task(draft.id), { branch: 'rabbithole/' + draft.id, baseCommit: 'a'.repeat(40), baseBranch: 'main', status: 'ready', createdAt: Date.now() }));
  }
  await h.provider.save();
  const queue = h.provider.startQueue();
  while (!started) await new Promise((resolve) => setTimeout(resolve, 1));
  await h.provider.shutdown();
  await queue;
  assert.equal(h.provider.task(ids[1]).status, 'running');
  assert.equal(h.provider.task(ids[0]).status, 'queued');
  assert.equal(h.provider.queueActive, false);
  h.dispose();
});

test('parallel CLI queue requires clean distinct worktrees, batch approval, and caps active processes at eight', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-parallel-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let active = 0, maximum = 0, inspections = 0, releaseFirstBatch;
  const firstBatch = new Promise((resolve) => { releaseFirstBatch = resolve; });
  const starts = [], approvals = [], approvalsAtLaunch = [];
  const worktrees = { inspect: async (_root, id, metadata) => { inspections++; return { path: path.join(root, '.worktrees', id), branch: metadata.branch, dirty: false }; } };
  const h = host(root, new Map(), async (task, options) => {
    starts.push(task.id); approvalsAtLaunch.push(approvals.length); active++; maximum = Math.max(maximum, active);
    if (starts.length === 8) releaseFirstBatch();
    if (starts.length <= 8) await firstBatch;
    else await new Promise((resolve) => setTimeout(resolve, 12));
    active--;
    const now = Date.now();
    return { status: 'complete', reason: 'complete', cliReceipt: { executable: 'agent', startedAt: now, finishedAt: now, exitCode: 0, timedOut: false, cancelled: options.signal.aborted, outputBytes: 12, outputTruncated: false } };
  }, [], { worktrees, cliApproved: true });
  h.provider.approveCli = async (task) => { approvals.push(task.id); return true; };
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  for (let index = 0; index < 10; index++) {
    await h.provider.receive({ command: 'newTask' }); const draft = h.provider.tasks[0];
    await h.provider.receive({ command: 'saveAndQueueTask', task: { id: draft.id, title: 'CLI ' + index, goal: 'Run task ' + index, executor: 'cli', cli: { executable: process.execPath, args: ['--print', '{{goal}}'] } } });
    const task = h.provider.task(draft.id);
    h.provider.replace(Model.setWorktree(task, { branch: 'rabbithole/' + task.id, baseCommit: 'a'.repeat(40), baseBranch: 'main', status: 'ready', createdAt: Date.now() }));
  }
  await h.provider.save();
  await h.provider.receive({ command: 'runQueue', parallelCli: true });
  assert.equal(inspections, 10);
  assert.equal(approvals.length, 10);
  assert.deepEqual(approvalsAtLaunch, [8, 8, 8, 8, 8, 8, 8, 8, 10, 10], 'each batch is fully approved before its first process starts');
  assert.equal(maximum, 8, 'the queue launches at most eight processes concurrently');
  assert.equal(starts.length, 10);
  assert.ok(h.provider.tasks.every((task) => task.status === 'completed' && task.executorReceipt.outputBytes === 12));
  h.dispose();
});

test('parallel CLI root branches feed bounded output summaries to dependent graph tasks', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-graph-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let active = 0, maximum = 0, dependentGoal = '';
  const starts = [];
  const worktrees = { inspect: async (_root, id, metadata) => ({ path: path.join(root, '.worktrees', id), branch: metadata.branch, dirty: false }) };
  const h = host(root, new Map(), async (task) => {
    starts.push(task.id);
    if (task.executor !== 'cli') { dependentGoal = task.goal; return { status: 'complete', summary: 'consumer completed' }; }
    active++; maximum = Math.max(maximum, active); await new Promise((resolve) => setTimeout(resolve, 12)); active--;
    const now = Date.now();
    return { status: 'complete', summary: `artifact ${task.id}`, cliReceipt: { executable: 'agent', startedAt: now, finishedAt: now, exitCode: 0, outputBytes: 18, outputTruncated: false } };
  }, [], { worktrees, cliApproved: true });
  h.provider.approveCli = async () => true;
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  const first = Model.queueTask(Model.createTask({ title: 'CLI first', goal: 'Create artifact one', executor: 'cli', cli: { executable: process.execPath, args: ['--print', '{{goal}}'] } }, 'mux_graph_cli_first'));
  const second = Model.queueTask(Model.createTask({ title: 'CLI second', goal: 'Create artifact two', executor: 'cli', cli: { executable: process.execPath, args: ['--print', '{{goal}}'] } }, 'mux_graph_cli_second'));
  const consumer = Model.queueTask(Model.createTask({ title: 'Consume artifacts', goal: 'Use both results', dependsOn: [first.id, second.id] }, 'mux_graph_cli_consumer'));
  h.provider.tasks = [consumer, second, first];
  for (const task of [first, second]) h.provider.replace(Model.setWorktree(task, { branch: 'rabbithole/' + task.id, baseCommit: 'a'.repeat(40), baseBranch: 'main', status: 'ready', createdAt: Date.now() }));
  await h.provider.save();
  await h.provider.startQueue({ parallelCli: true });
  assert.equal(maximum, 2, 'independent root CLI nodes may run concurrently even when the graph has dependent nodes');
  assert.deepEqual(starts.slice(0, 2).sort(), [first.id, second.id].sort());
  assert.equal(starts[2], consumer.id);
  assert.match(dependentGoal, new RegExp('artifact ' + first.id));
  assert.match(dependentGoal, new RegExp('artifact ' + second.id));
  assert.ok([first, second].every((task) => h.provider.task(task.id).resultSummary.includes('artifact')));
  assert.ok(h.provider.tasks.every((task) => task.status === 'completed'));
  h.dispose();
});

test('parallel CLI queue also batches independent tasks after completed graph prerequisites', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-ready-branches-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let active = 0, maximum = 0, finalGoal = '';
  const starts = [], approvals = [], approvalCountAtStart = [];
  const worktrees = { inspect: async (_root, id, metadata) => ({ path: path.join(root, '.worktrees', id), branch: metadata.branch, dirty: false }) };
  const h = host(root, new Map(), async (task) => {
    starts.push(task.id); approvalCountAtStart.push(approvals.length);
    if (task.executor !== 'cli') { finalGoal = task.goal; return { status: 'complete', summary: 'final check passed' }; }
    active++; maximum = Math.max(maximum, active); await new Promise((resolve) => setTimeout(resolve, 12)); active--;
    const now = Date.now();
    return { status: 'complete', summary: 'completed ' + task.title, cliReceipt: { executable: 'agent', startedAt: now, finishedAt: now, exitCode: 0, outputBytes: 12, outputTruncated: false } };
  }, [], { worktrees, cliApproved: true });
  h.provider.approveCli = async (task) => { approvals.push(task.id); return true; };
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  const cli = (id, title, dependsOn = []) => Model.queueTask(Model.createTask({ title, goal: 'Run ' + title, executor: 'cli', cli: { executable: process.execPath, args: ['--print', '{{goal}}'] }, dependsOn }, id));
  const first = cli('mux_ready_first', 'Root one');
  const second = cli('mux_ready_second', 'Root two');
  const branchA = cli('mux_ready_a', 'Branch A', [first.id]);
  const branchB = cli('mux_ready_b', 'Branch B', [second.id]);
  const finish = Model.queueTask(Model.createTask({ title: 'Final review', goal: 'Check all branches', dependsOn: [branchA.id, branchB.id] }, 'mux_ready_finish'));
  h.provider.tasks = [finish, branchB, second, branchA, first];
  for (const task of [first, second, branchA, branchB]) h.provider.replace(Model.setWorktree(task, { branch: 'rabbithole/' + task.id, baseCommit: 'a'.repeat(40), baseBranch: 'main', status: 'ready', createdAt: Date.now() }));
  await h.provider.save();
  await h.provider.startQueue({ parallelCli: true });
  assert.equal(maximum, 2, 'both the root and newly ready middle stages run as concurrent batches');
  assert.deepEqual(starts.slice(0, 2).sort(), [first.id, second.id].sort());
  assert.deepEqual(starts.slice(2, 4).sort(), [branchA.id, branchB.id].sort());
  assert.ok(approvalCountAtStart.slice(2, 4).every((count) => count >= 4), 'all approvals for the ready middle-stage batch precede every launch');
  assert.equal(starts[4], finish.id);
  assert.deepEqual(approvals.slice(2, 4).sort(), [branchA.id, branchB.id].sort(), 'dependent branches receive their own batch approvals after prerequisites complete');
  assert.match(finalGoal, /completed Branch A/);
  assert.match(finalGoal, /completed Branch B/);
  assert.ok(h.provider.tasks.every((task) => task.status === 'completed'));
  h.dispose();
});

test('parallel CLI preflight rejects dirty worktrees and declines the full batch before launch', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-preflight-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  let dirty = true, approvals = 0, starts = 0, inspections = 0;
  const worktrees = { inspect: async (_root, id, metadata) => ({ path: path.join(root, '.worktrees', id), branch: metadata.branch, dirty: dirty && ++inspections === 2 }) };
  const h = host(root, new Map(), async () => { starts++; return { status: 'complete' }; }, [], { worktrees, cliApproved: true });
  h.provider.approveCli = async () => { approvals++; return approvals < 2; };
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  for (let index = 1; index <= 2; index++) {
    await h.provider.receive({ command: 'newTask' }); const draft = h.provider.tasks[0];
    await h.provider.receive({ command: 'saveAndQueueTask', task: { id: draft.id, title: 'CLI ' + index, goal: 'Run task', executor: 'cli', cli: { executable: process.execPath, args: ['{{goal}}'] } } });
    const task = h.provider.task(draft.id);
    h.provider.replace(Model.setWorktree(task, { branch: 'rabbithole/' + task.id, baseCommit: 'a'.repeat(40), baseBranch: 'main', status: 'ready', createdAt: Date.now() }));
  }
  await h.provider.save();
  await assert.rejects(h.provider.receive({ command: 'runQueue', parallelCli: true }), /require a clean worktree/);
  assert.equal(approvals, 0); assert.equal(starts, 0); assert.ok(h.provider.tasks.every((task) => task.status === 'queued'));
  dirty = false; approvals = 0;
  await h.provider.receive({ command: 'runQueue', parallelCli: true });
  assert.equal(approvals, 2); assert.equal(starts, 0, 'a single declined approval prevents all launches');
  assert.ok(h.provider.tasks.every((task) => task.status === 'queued'));
  h.dispose();
});

test('parallel CLI Stop cancels only the selected task', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-stop-one-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const worktrees = { inspect: async (_root, id, metadata) => ({ path: path.join(root, '.worktrees', id), branch: metadata.branch, dirty: false }) };
  let stoppedId = '';
  const h = host(root, new Map(), async (task, options) => {
    if (task.id !== stoppedId) { await new Promise((resolve) => setTimeout(resolve, 12)); return { status: 'complete' }; }
    return new Promise((resolve) => {
      const cancel = () => resolve({ status: 'cancelled', cancelled: true, reason: 'task stopped by user' });
      if (options.signal.aborted) cancel(); else options.signal.addEventListener('abort', cancel, { once: true });
    });
  }, [], { worktrees, cliApproved: true });
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  for (let index = 1; index <= 2; index++) {
    await h.provider.receive({ command: 'newTask' }); const draft = h.provider.tasks[0];
    await h.provider.receive({ command: 'saveAndQueueTask', task: { id: draft.id, title: 'CLI ' + index, goal: 'Run task', executor: 'cli', cli: { executable: process.execPath, args: ['{{goal}}'] } } });
    const task = h.provider.task(draft.id);
    h.provider.replace(Model.setWorktree(task, { branch: 'rabbithole/' + task.id, baseCommit: 'a'.repeat(40), baseBranch: 'main', status: 'ready', createdAt: Date.now() }));
  }
  stoppedId = h.provider.tasks.find((task) => task.status === 'queued').id;
  await h.provider.save();
  const queued = h.provider.receive({ command: 'runQueue', parallelCli: true });
  while (h.provider.activeCliTasks.size < 2) await new Promise((resolve) => setTimeout(resolve, 1));
  await h.provider.receive({ command: 'stopTask', id: stoppedId });
  await queued;
  assert.equal(h.provider.task(stoppedId).status, 'cancelled');
  assert.ok(h.provider.tasks.find((task) => task.id !== stoppedId).status === 'completed');
  h.dispose();
});

test('parallel CLI failure cancels siblings without launching later tasks', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-cancel-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const worktrees = { inspect: async (_root, id, metadata) => ({ path: path.join(root, '.worktrees', id), branch: metadata.branch, dirty: false }) };
  const h = host(root, new Map(), async (task, options) => {
    if (task.title === 'CLI 4') {
      await new Promise((resolve) => setTimeout(resolve, 10));
      return { status: 'failed', reason: 'provider failed' };
    }
    return new Promise((resolve) => {
      const cancel = () => resolve({ status: 'cancelled', cancelled: true, reason: 'sibling stopped' });
      if (options.signal.aborted) cancel(); else options.signal.addEventListener('abort', cancel, { once: true });
    });
  }, [], { worktrees, cliApproved: true });
  await h.provider.resolveWebviewView(h.view); await h.provider.receive({ command: 'ready' });
  const ids = [];
  for (let index = 1; index <= 10; index++) {
    await h.provider.receive({ command: 'newTask' }); const draft = h.provider.tasks[0]; ids.push(draft.id);
    await h.provider.receive({ command: 'saveAndQueueTask', task: { id: draft.id, title: 'CLI ' + index, goal: 'Run task', executor: 'cli', cli: { executable: process.execPath, args: ['{{goal}}'] } } });
    const task = h.provider.task(draft.id);
    h.provider.replace(Model.setWorktree(task, { branch: 'rabbithole/' + task.id, baseCommit: 'a'.repeat(40), baseBranch: 'main', status: 'ready', createdAt: Date.now() }));
  }
  await h.provider.save();
  await h.provider.receive({ command: 'runQueue', parallelCli: true });
  assert.equal(h.provider.task(ids[3]).status, 'failed');
  assert.equal(h.provider.task(ids[2]).status, 'cancelled');
  assert.equal(h.provider.task(ids[4]).status, 'cancelled');
  assert.equal(h.provider.task(ids[0]).status, 'queued', 'later batches do not start after a parallel failure');
  assert.equal(h.provider.task(ids[1]).status, 'queued', 'all later batch tasks remain queued after the failure');
  h.dispose();
});

test('built-in progress is debounced to the board and pushed into the live Fleet', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-fleet-progress-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const h = host(root);
  await h.provider.resolveWebviewView(h.view);
  await h.provider.load();
  const queued = Model.queueTask(Model.createTask({ title: 'Run checks', goal: 'Run checks' }, 'mux_fleet_progress'));
  h.provider.tasks = [Model.transition(queued, 'running')];
  h.provider.activeTaskId = queued.id;
  await h.provider.agentEvent(queued.id, { kind: 'plan', step: 4, plan: 'Run npm test', action: 'run_command' });
  assert.match(h.provider.task(queued.id).lastMessage, /Step 4: Run npm test · run_command/);
  const progress = h.messages.find((message) => message.kind === 'fleetProgress');
  assert.equal(progress.item.status, 'running');
  assert.match(progress.item.lastMessage, /npm test/);
  await h.provider.flushProgressPersistence();
  assert.match(h.storage.get(h.provider.storageKey(root))[0].lastMessage, /npm test/);
});

test('external tracker sync imports drafts, merges remote-only edits, and preserves two-sided conflicts', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-tracker-sync-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const h = host(root, new Map(), undefined, [], { inputAnswer: 'secret-token' });
  const configKey = 'codingagent.multiplexer.trackerSync:v1';
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  await h.provider.saveTrackerSource(root, { provider: 'linear', target: 'team-1' });
  const remote = { id: 'issue-1', remoteKey: 'ENG-1', summary: 'Remote title v1', description: 'Remote goal v1', status: 'In Progress', labels: ['api'] };
  const requests = [];
  h.provider.fetchImpl = async (url, options) => {
    requests.push({ url: String(url), options });
    return new Response(JSON.stringify({ issues: [remote] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  await h.provider.syncTrackerSource();
  assert.equal(requests.length, 1);
  assert.equal(requests[0].url, 'http://127.0.0.1:8000/api/trackers');
  assert.equal(requests[0].options.redirect, 'error');
  assert.equal(requests[0].options.headers['x-architex-request'], '1');
  assert.equal(JSON.parse(requests[0].options.body).token, 'secret-token');
  assert.doesNotMatch(JSON.stringify(h.storage.get(configKey)), /secret-token/);
  assert.equal(h.provider.tasks.length, 1);
  assert.equal(h.provider.tasks[0].status, 'draft');
  assert.equal(h.provider.tasks[0].trackerLink.remoteStatus, 'In Progress');
  assert.equal(h.provider.tasks[0].title, 'Remote title v1');
  assert.equal(h.provider.trackerSourceFor(path.join(root, 'another-workspace')), null);

  const imported = h.provider.tasks[0];
  h.provider.tasks = [Model.normalizeTask({ ...imported, title: 'Local title edit' })];
  await h.provider.save();
  remote.summary = 'Remote title v2';
  remote.description = 'Remote goal v2';
  await h.provider.syncTrackerSource();
  assert.equal(h.provider.tasks[0].title, 'Local title edit', 'conflicting title changes are not overwritten');
  assert.equal(h.provider.tasks[0].goal, 'Remote goal v2', 'a remote-only description change is refreshed');
  assert.equal(h.provider.tasks[0].status, 'draft', 'external lifecycle status never queues a local task');
  assert.match(h.messages.filter(message => message.kind === 'status').at(-1).text, /conflicting local and remote edits/);
  h.dispose();
});

test('tracker configuration requires the Jira site URL and keeps credentials out of workspace state', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-tracker-config-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dialogs = {
    inputAnswers: ['https://example.atlassian.net', 'PROJECT', '', '', 'agent@example.test', 'Task'],
    inputCalls: [],
  };
  const h = host(root, new Map(), undefined, [], dialogs);
  const configKey = 'codingagent.multiplexer.trackerSync:v1';
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  await h.provider.configureTrackerSource();
  const source = h.provider.trackerSourceFor(root);
  assert.equal(source.provider, 'jira');
  assert.equal(source.baseUrl, 'https://example.atlassian.net');
  assert.equal(source.target, 'PROJECT');
  assert.equal(source.jiraVersion, '3');
  assert.equal(source.jiraUser, 'agent@example.test');
  assert.equal(dialogs.inputCalls[0].validateInput(''), 'Provider site or API base URL is required.');
  assert.equal(Object.hasOwn(source, 'token'), false);
  assert.doesNotMatch(JSON.stringify(h.storage.get(configKey)), /secret-token/);
  assert.equal(h.provider.trackerSourceFor(path.join(root, 'another-workspace')), null);
  h.dispose();
});

test('tracker publish requires confirmation, saves the remote reference, and never retries a failed write', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-tracker-publish-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dialogs = { inputAnswer: 'secret-token', warningAnswer: 'Create remote issue', warningCalls: [] };
  const h = host(root, new Map(), undefined, [], dialogs);
  const configKey = 'codingagent.multiplexer.trackerSync:v1';
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  await h.provider.saveTrackerSource(root, { provider: 'linear', target: 'team-1' });
  const task = Model.createTask({ title: 'Ship the feature', goal: 'Implement and verify it' }, 'mux_tracker_publish');
  h.provider.tasks = [task]; await h.provider.save();
  let calls = 0, request;
  h.provider.fetchImpl = async (url, options) => {
    calls++;
    request = { url: String(url), body: JSON.parse(options.body) };
    return new Response(JSON.stringify({ id: 'issue-2', remoteKey: 'ENG-2', url: 'https://linear.app/team/ENG-2', status: 'Open' }), { status: 200, headers: { 'content-type': 'application/json' } });
  };

  await h.provider.syncTaskWithTracker(task.id);
  assert.equal(calls, 1);
  assert.equal(request.url, 'http://127.0.0.1:8000/api/trackers');
  assert.deepEqual(request.body.issue, { summary: 'Ship the feature', description: 'Implement and verify it' });
  assert.equal(request.body.token, 'secret-token');
  assert.equal(h.provider.task(task.id).trackerLink.remoteKey, 'ENG-2');
  assert.doesNotMatch(JSON.stringify(h.storage.get(configKey)), /secret-token/);
  assert.equal(dialogs.warningCalls.length, 1);
  assert.equal(dialogs.warningCalls[0][1].modal, true);

  dialogs.warningAnswer = 'Update remote issue';
  h.provider.fetchImpl = async () => { calls++; throw new TypeError('connection reset'); };
  await assert.rejects(() => h.provider.syncTaskWithTracker(task.id), /inspect the destination before retrying/i);
  assert.equal(calls, 2, 'one explicit action makes one request even when its outcome is uncertain');
  assert.equal(h.provider.task(task.id).trackerLink.remoteKey, 'ENG-2');
  h.dispose();
});

test('tracker sync refuses a non-loopback Suite server before contacting it', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-tracker-origin-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const h = host(root, new Map(), undefined, [], { inputAnswer: 'secret-token' });
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  await h.provider.saveTrackerSource(root, { provider: 'github', target: 'owner/repo' });
  h.provider.getSuiteServerUrl = () => 'https://example.test';
  let calls = 0;
  h.provider.fetchImpl = async () => { calls++; throw new Error('must not fetch'); };
  await assert.rejects(() => h.provider.syncTrackerSource(), /loopback HTTP/);
  assert.equal(calls, 0);
  h.dispose();
});

test('tracker sync rejects a changed task board instead of replacing concurrent local edits', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-tracker-race-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const h = host(root, new Map(), undefined, [], { inputAnswer: 'secret-token' });
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  await h.provider.saveTrackerSource(root, { provider: 'linear', target: 'team-1' });
  h.provider.tasks = [Model.createTask({ title: 'Before list', goal: 'Keep my local edit' }, 'mux_tracker_race')];
  await h.provider.save();
  h.provider.fetchImpl = async () => {
    const changed = [Model.normalizeTask({ ...h.provider.tasks[0], title: 'Concurrent local title' })];
    await fs.writeFile(h.provider.storageKey(root), JSON.stringify(changed, null, 2) + '\n');
    return new Response(JSON.stringify({ issues: [{ id: 'issue-3', remoteKey: 'ENG-3', summary: 'Remote title', description: '' }] }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  await assert.rejects(() => h.provider.syncTrackerSource(), /task board changed while tracker sync was running/i);
  assert.equal(h.provider.tasks[0].title, 'Concurrent local title');
  assert.equal(h.provider.tasks[0].trackerLink, null, 'the stale import is not written over the external edit');
  h.dispose();
});

test('failed built-in task recovery feeds each failure into up to three corrective attempts', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-agent-recovery-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dialogs = { warningAnswer: 'Auto resolve', warningCalls: [] };
  const outcomes = [
    { status: 'failed', reason: 'Missing package manifest in workspace root.', sessionId: 'recovery-session' },
    { status: 'failed', reason: 'The manifest is under the client directory.', sessionId: 'recovery-session' },
    { status: 'complete', summary: 'Located the package manifest and completed the original task.', sessionId: 'recovery-session' },
  ];
  const h = host(root, new Map(), async () => outcomes.shift(), [], dialogs);
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  const initial = Model.createTask({ title: 'Repair failed task', goal: 'Find the project manifest and complete the requested change.', autoApproveRun: false }, 'mux_agent_recovery');
  const running = Model.transition(Model.beginTaskAttempt(Model.queueTask(initial)), 'running');
  const failed = Model.transition(running, 'failed', { lastMessage: 'No such file or directory (os error 2)' });
  h.provider.tasks = [failed];
  await h.provider.save();

  const result = await h.provider.receive({ command: 'autoResolveTask', id: failed.id });

  assert.equal(result.status, 'completed');
  assert.equal(result.attemptsMade, 3);
  assert.equal(h.runnerCalls.length, 3);
  assert.equal(h.runnerCalls[0].options.resume, false, 'a failure without a saved session starts a fresh built-in session');
  assert.match(h.runnerCalls[0].options.followUp, /No such file or directory/);
  assert.equal(h.runnerCalls[1].options.resume, true, 'later attempts continue the saved session');
  assert.match(h.runnerCalls[1].options.followUp, /Missing package manifest/);
  assert.match(h.runnerCalls[2].options.followUp, /manifest is under the client directory/);
  assert.equal(h.runnerCalls[0].options.autoApproveRun, false, 'recovery preserves the task run-approval setting');
  assert.match(dialogs.warningCalls[0][1].detail, /asked to approve each run/);
  assert.match(dialogs.warningCalls[0][1].detail, /tool and command approvals remain in force/);
  assert.equal(h.provider.task(failed.id).status, 'completed');
  assert.ok(h.messages.some((message) => message.kind === 'taskRecoverySettled' && message.id === failed.id && message.attemptsMade === 3));
  h.dispose();
});

test('failed built-in task recovery stops after three unresolved attempts', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-agent-recovery-limit-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const dialogs = { warningAnswer: 'Auto resolve' };
  const h = host(root, new Map(), async () => ({ status: 'failed', reason: 'Still blocked.', sessionId: 'recovery-session' }), [], dialogs);
  await h.provider.resolveWebviewView(h.view); await h.provider.load();
  const initial = Model.createTask({ title: 'Still failing task', goal: 'Complete the original task.' }, 'mux_recovery_limit');
  const running = Model.transition(Model.beginTaskAttempt(Model.queueTask(initial)), 'running');
  h.provider.tasks = [Model.transition(running, 'failed', { lastMessage: 'Initial failure.' })];
  await h.provider.save();

  const result = await h.provider.receive({ command: 'autoResolveTask', id: initial.id });

  assert.equal(result.status, 'failed');
  assert.equal(result.attemptsMade, 3);
  assert.equal(h.runnerCalls.length, 3);
  assert.match(result.text, /did not resolve.*after 3 attempts/);
  h.dispose();
});
