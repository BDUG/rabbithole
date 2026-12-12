'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const Model = require('../src/multiplexer-model.cjs');

test('multiplexer task records bound goals, skills, timeouts and legal run lifecycle', () => {
  const draft = Model.createTask({}, 'mux_task_1');
  assert.equal(draft.status, 'draft');
  assert.throws(() => Model.queueTask(draft), /goal is required/);
  const task = Model.patchTask(draft, {
    title: 'Review migration', goal: 'Inspect the migration plan', agentId: 'reviewer',
    providerId: 'relay', skillNames: ['security', 'security'], edits: false,
    commands: true, multiAgent: true, maxRunSeconds: 120,
  });
  assert.deepEqual(task.skillNames, ['security']);
  const queued = Model.queueTask(task);
  const running = Model.transition(queued, 'running');
  assert.throws(() => Model.patchTask(running, { goal: 'changed while active' }), /Stop the running task/);
  const paused = Model.transition(running, 'paused', { sessionId: 'session-1' });
  assert.equal(Model.transition(paused, 'running').sessionId, 'session-1');
  assert.throws(() => Model.transition(Model.transition(running, 'completed'), 'running'), /Cannot move task/);
  assert.throws(() => Model.patchTask(task, { providerKey: 'secret' }), /cannot change providerKey/);
  assert.throws(() => Model.patchTask(task, { goal: 'x'.repeat(Model.MAX_GOAL + 1) }), /exceeds/);
  assert.throws(() => Model.patchTask(task, { skillNames: Array.from({ length: 9 }, (_, i) => 'skill-' + i) }), /at most 8/);
  assert.throws(() => Model.patchTask(task, { maxRunSeconds: 86401 }), /0–86400/);
  const withWorktree = Model.setWorktree(task, { branch: 'rabbithole/mux_model', baseCommit: 'a'.repeat(40), baseBranch: 'main', status: 'ready', createdAt: 1764670000000 });
  assert.equal(Model.normalizeTask(withWorktree).worktree.branch, 'rabbithole/mux_model');
  assert.throws(() => Model.patchTask(withWorktree, { worktree: null }), /cannot change worktree/);
  assert.throws(() => Model.setWorktree(task, { branch: 'main', baseCommit: 'bad', status: 'ready' }), /Invalid task worktree/);
  assert.throws(() => Model.setSessionWorkspaceRoot(Model.transition(Model.queueTask(task), 'running'), '/tmp/task-worktree'), /while the task is running/);
  assert.equal(Model.setSessionWorkspaceRoot(task, '/tmp/task-worktree').sessionWorkspaceRoot, '/tmp/task-worktree');
});

test('CLI output tails persist in task state with UTF-8-safe byte bounds', () => {
  const task = Model.createTask({ title: 'CLI output', goal: 'Run task', executor: 'cli', cli: { executable: process.execPath, args: ['--print', '{{goal}}'] } }, 'mux_output_tail');
  const next = Model.appendTaskOutput(task, 'stdout: ⌛\n');
  assert.match(next.outputTail, /stdout: ⌛/);
  const bounded = Model.appendTaskOutput(next, 'x'.repeat(Model.MAX_TASK_OUTPUT_BYTES + 100));
  assert.equal(Buffer.byteLength(bounded.outputTail, 'utf8'), Model.MAX_TASK_OUTPUT_BYTES);
  assert.doesNotMatch(bounded.outputTail, /\uFFFD/);
  assert.equal(Model.normalizeTask({ ...bounded, outputTail: 'y'.repeat(Model.MAX_TASK_OUTPUT_BYTES + 10) }).outputTail, 'y'.repeat(Model.MAX_TASK_OUTPUT_BYTES));
  assert.throws(() => Model.normalizeTask({ ...task, outputTail: { text: 'not text' } }), /output tail must be text/);
});

test('CLI task mode defaults to detached and preserves an explicit interactive terminal choice', () => {
  const config = { executor: 'cli', cli: { executable: process.execPath, args: ['--print', '{{goal}}'] }, goal: 'run' };
  assert.equal(Model.createTask(config, 'mux_detached_mode').cliMode, 'detached');
  const terminal = Model.createTask({ ...config, cliMode: 'terminal' }, 'mux_terminal_mode');
  assert.equal(terminal.cliMode, 'terminal');
  assert.equal(Model.patchTask(terminal, { cliMode: 'detached' }).cliMode, 'detached');
  const firstRun = Model.transition(Model.queueTask(terminal), 'running');
  const retryRun = Model.transition(Model.transition(firstRun, 'failed'), 'running');
  assert.ok(retryRun.updatedAt > firstRun.updatedAt, 'each retry receives a distinct monotonic runtime identity');
  assert.equal(Model.duplicateTaskSubgraph([terminal], [terminal.id]).tasks[0].cliMode, 'terminal');
  assert.throws(() => Model.createTask({ ...config, cliMode: 'shell' }, 'mux_bad_cli_mode'), /Invalid CLI execution mode/);
});

test('provider reset recovery is a backward-compatible per-task built-in policy', () => {
  const legacy = Model.normalizeTask({ id: 'mux_legacy_cli', title: 'Old CLI task', goal: 'Run', executor: 'cli', cli: { executable: process.execPath, args: ['--print', '{{goal}}'] } });
  const builtin = Model.createTask({ goal: 'Use rate limit metadata' }, 'mux_rate_policy');
  assert.equal(legacy.resumeOnRateLimit, false);
  assert.equal(builtin.resumeOnRateLimit, true);
  assert.equal(Model.patchTask(builtin, { resumeOnRateLimit: false }).resumeOnRateLimit, false);
  assert.throws(() => Model.patchTask(builtin, { resumeOnRateLimit: 'yes' }), /built-in task option/);
  assert.throws(() => Model.createTask({ goal: 'CLI', executor: 'cli', cli: { executable: process.execPath, args: ['{{goal}}'] }, resumeOnRateLimit: true }, 'mux_rate_policy_cli'), /built-in task option/);
  const copied = Model.duplicateTaskSubgraph([Model.patchTask(builtin, { resumeOnRateLimit: false })], [builtin.id]).tasks[0];
  assert.equal(copied.resumeOnRateLimit, false);
  const bundle = Model.flowBoard([Model.patchTask(builtin, { resumeOnRateLimit: false })]);
  assert.equal(bundle.tasks[0].resumeOnRateLimit, false);
  assert.equal(Model.importFlowBoard(bundle).tasks[0].resumeOnRateLimit, false);
});

test('per-task usage summaries retain bounded attempt and token counters', () => {
  const usage = require('../src/usage.cjs').record(require('../src/usage.cjs').empty(), { attempt: 2, ok: false, durationMs: 125, usage: { inputTokens: 10, outputTokens: 5, totalTokens: 15 } });
  const task = Model.normalizeTask({ ...Model.createTask({ goal: 'Usage tracking' }, 'mux_usage'), usage });
  assert.equal(task.usage.calls, 1); assert.equal(task.usage.retries, 1); assert.equal(task.usage.failures, 1);
  assert.equal(task.usage.fields.totalTokens.tokens, 15); assert.equal(task.usage.elapsedMs, 125);
  assert.throws(() => Model.normalizeTask({ ...task, usage: { ...usage, calls: -1 } }), /Invalid task usage call count/);
});

test('task canvas positions are optional, bounded, and patchable', () => {
  const task = Model.createTask({ goal: 'Place node', position: { x: 640, y: 280 } }, 'mux_position');
  assert.deepEqual(task.position, { x: 640, y: 280 });
  assert.equal(Model.createTask({ goal: 'Legacy positionless task' }, 'mux_old_position').position, null);
  assert.deepEqual(Model.patchTask(task, { position: { x: 10000, y: 0 } }).position, { x: 10000, y: 0 });
  for (const position of [{ x: -1, y: 0 }, { x: 0, y: 10001 }, { x: 1.5, y: 2 }, { x: 1, y: 2, z: 3 }, []]) {
    assert.throws(() => Model.patchTask(task, { position }), /Task position/);
  }
});

test('native flow bundles preserve design configuration and import fresh safe drafts', () => {
  const source = Model.createTask({ title: 'Produce', goal: 'Create a structured result', agentId: 'reviewer', providerId: 'relay', skillNames: ['audit'], toolNames: ['read_file'], edits: true, commands: true, multiAgent: true, multiAgentRoles: ['reviewer', 'tester'], maxRunSeconds: 30, verificationCommands: [{ name: 'unit', command: 'npm', args: ['test'], cwd: '.', timeout: 5000 }], position: { x: 320, y: 180 }, outputSchema: { type: 'object', properties: { result: { type: 'string' } }, required: ['result'] } }, 'mux_flow_source');
  const consumer = Model.createTask({ title: 'Consume', goal: 'Use the result', dependsOn: [source.id], inputSchema: { type: 'object', properties: { [source.id]: { type: 'object', properties: { result: { type: 'string' } }, required: ['result'] } }, required: [source.id] }, position: { x: 640, y: 180 } }, 'mux_flow_consumer');
  const completed = Model.normalizeTask({ ...source, status: 'completed', sessionId: 'native-session', sessionWorkspaceRoot: '/tmp/worktree', resultSummary: 'private result', pendingQuestion: 'runtime question', outputTail: 'private CLI text', executorReceipt: { executable: 'secret-cli', startedAt: Date.now(), finishedAt: Date.now(), exitCode: 0, outputBytes: 4 } });
  const bundle = Model.flowBoard([completed, consumer], 'Reusable design');
  assert.equal(bundle.kind, 'rabbithole-multiplexer-flow');
  assert.equal(bundle.tasks[0].status, undefined);
  assert.equal(bundle.tasks[0].sessionId, undefined);
  assert.equal(bundle.tasks[0].resultSummary, undefined);
  assert.equal(bundle.tasks[0].pendingQuestion, undefined, 'runtime question state is not part of portable flow design');
  const imported = Model.importFlowBoard(bundle).tasks;
  assert.notEqual(imported[0].id, source.id);
  assert.equal(imported[0].status, 'draft');
  assert.equal(imported[0].providerId, 'relay');
  assert.deepEqual(imported[0].skillNames, ['audit']);
  assert.deepEqual(imported[0].toolNames, ['read_file']);
  assert.equal(imported[0].commands, true);
  assert.deepEqual(imported[0].multiAgentRoles, ['reviewer', 'tester']);
  assert.deepEqual(imported[0].position, { x: 320, y: 180 });
  assert.deepEqual(imported[1].dependsOn, [imported[0].id]);
  assert.deepEqual(imported[1].inputSchema.required, [imported[0].id]);
  assert.equal(imported[0].sessionId, '');
  assert.equal(imported[0].sessionWorkspaceRoot, '');
  assert.equal(imported[0].resultSummary, '');
  assert.equal(imported[0].pendingQuestion, '');
  assert.equal(imported[0].executorReceipt, null);
  assert.throws(() => Model.importFlowBoard({ ...bundle, tasks: [{ id: 'a', title: 'A', goal: 'A', dependsOn: ['missing'] }] }), /missing prerequisites/);
});

test('pending task questions are bounded workspace runtime state', () => {
  const task = Model.normalizeTask({ ...Model.createTask({ title: 'Question', goal: 'Wait for user input' }, 'mux_pending_question'), status: 'paused', pendingQuestion: 'Which option?' });
  assert.equal(task.pendingQuestion, 'Which option?');
  assert.throws(() => Model.normalizeTask({ ...task, pendingQuestion: 'x'.repeat(2001) }), /Pending agent question/);
});

test('per-task multi-agent role selections are validated and copied with task designs', () => {
  const task = Model.createTask({ title: 'Scoped delegation', goal: 'Delegate review', multiAgent: true, multiAgentRoles: ['reviewer'] }, 'mux_role_scope');
  assert.deepEqual(task.multiAgentRoles, ['reviewer']);
  assert.deepEqual(Model.duplicateTaskSubgraph([task], [task.id]).tasks.find((item) => item.id !== task.id).multiAgentRoles, ['reviewer']);
  assert.throws(() => Model.patchTask(task, { multiAgentRoles: ['reviewer', 'reviewer'] }), /unique identifiers/);
  assert.throws(() => Model.patchTask(task, { multiAgentRoles: ['bad role'] }), /unique identifiers/);
  assert.equal(Model.createTask({ goal: 'Legacy delegation', multiAgent: true }, 'mux_role_legacy').multiAgentRoles, null);
});

test('native flow interchange never exports external CLI executable arguments', () => {
  const cli = Model.createTask({ title: 'CLI design', goal: 'Review CLI task', executor: 'cli', cli: { executable: '/opt/private-agent', args: ['--profile', 'private-profile', '{{goal}}'] } }, 'mux_flow_cli');
  const bundle = Model.flowBoard([cli]);
  assert.doesNotMatch(JSON.stringify(bundle), /private-agent|private-profile|"args"/);
  assert.equal(bundle.tasks[0].cliConfigurationOmitted, true);
  const imported = Model.importFlowBoard({ ...bundle, tasks: [{ ...bundle.tasks[0], importNote: 'Bearer live-secret-12345678901234567890' }] }).tasks[0];
  assert.equal(imported.executor, 'builtin');
  assert.equal(imported.status, 'draft');
  assert.match(imported.lastMessage, /were omitted/);
  assert.doesNotMatch(imported.lastMessage, /live-secret/);
});

test('task tool selections are bounded, deduplicated and excluded from external CLI tasks', () => {
  const task = Model.createTask({ goal: 'Use selected native tools', toolNames: ['read_file', 'search_files', 'read_file'] }, 'mux_task_tools');
  assert.deepEqual(task.toolNames, ['read_file', 'search_files']);
  assert.equal(Model.createTask({ goal: 'Use native defaults' }, 'mux_task_default_tools').toolNames, null);
  assert.deepEqual(Model.patchTask(task, { toolNames: [] }).toolNames, []);
  assert.throws(() => Model.patchTask(task, { toolNames: ['invalid tool'] }), /Invalid task tool name/);
  assert.throws(() => Model.patchTask(task, { toolNames: Array.from({ length: 65 }, (_, index) => 'tool_' + index) }), /at most 64/);
  assert.throws(() => Model.normalizeTask({ ...task, executor: 'cli', cli: { executable: '/bin/agent', args: ['{{goal}}'] } }), /built-in tools/);
});

test('task native tool allowlist only narrows tools available after host policy', () => {
  const { selectTaskTools } = require('../src/multiplexer-tools.cjs');
  const tools = [{ name: 'read_file' }, { name: 'write_file' }, { name: 'run_command' }];
  assert.deepEqual(selectTaskTools(tools, null), tools);
  assert.deepEqual(selectTaskTools(tools, ['read_file']), [{ name: 'read_file' }]);
  assert.deepEqual(selectTaskTools(tools, []), []);
  assert.throws(() => selectTaskTools([{ name: 'read_file' }], ['run_command']), /unavailable or disabled/);
  assert.throws(() => selectTaskTools(tools, ['bad name']), /selection is invalid/);
});

test('duplicating a selected subgraph preserves configuration and internal typed edges as fresh drafts', () => {
  const outside = Model.createTask({ title: 'Outside prerequisite', goal: 'Inspect input' }, 'mux_clone_outside');
  const source = Model.createTask({ title: 'Build result', goal: 'Create a result', providerId: 'relay', agentId: 'builder', skillNames: ['review'], toolNames: ['read_file'], edits: true, position: { x: 200, y: 120 }, dependsOn: [outside.id], outputSchema: { type: 'object', properties: { result: { type: 'string' } }, required: ['result'] } }, 'mux_clone_source');
  const target = Model.createTask({ title: 'Verify result', goal: 'Verify it', position: { x: 500, y: 120 }, dependsOn: [source.id], inputSchema: { type: 'object', properties: { [source.id]: { type: 'object', properties: { result: { type: 'string' } }, required: ['result'] } }, required: [source.id] } }, 'mux_clone_target');
  const completed = [outside, source, target].map((task) => Model.transition(Model.transition(Model.queueTask(task), 'running', { sessionId: 'session_' + task.id }), 'completed', { resultSummary: 'Prior run result' }));
  const result = Model.duplicateTaskSubgraph(completed, [source.id, target.id]);
  assert.equal(result.tasks.length, 5);
  assert.equal(result.ids.length, 2);
  const [copySource, copyTarget] = result.ids.map((id) => result.tasks.find((task) => task.id === id));
  assert.notEqual(copySource.id, source.id);
  assert.equal(copySource.status, 'draft'); assert.equal(copySource.sessionId, ''); assert.equal(copySource.resultSummary, '');
  assert.equal(copySource.goal, source.goal); assert.equal(copySource.providerId, source.providerId);
  assert.deepEqual(copySource.skillNames, source.skillNames); assert.deepEqual(copySource.toolNames, source.toolNames);
  assert.deepEqual(copySource.dependsOn, [outside.id], 'external prerequisites remain connected to their original tasks');
  assert.deepEqual(copyTarget.dependsOn, [copySource.id], 'internal graph edges are rewired to the duplicated node');
  assert.deepEqual(Object.keys(copyTarget.inputSchema.properties), [copySource.id], 'typed input keys follow the rewired prerequisite');
  assert.deepEqual(copySource.position, { x: 240, y: 160 });
  assert.throws(() => Model.duplicateTaskSubgraph(completed, [source.id, source.id]), /unique/);
  assert.throws(() => Model.duplicateTaskSubgraph([...completed, ...Array.from({ length: 97 }, (_, i) => Model.createTask({ title: 'Filler ' + i, goal: 'Fill' }, 'mux_clone_filler_' + i))], [source.id, target.id]), /100 task/);
});

test('interrupted records are marked for inspection and never automatically resumed', () => {
  const running = Model.transition(Model.queueTask(Model.patchTask(Model.createTask({}, 'mux_task_2'), { goal: 'Inspect saved work' })), 'running', { sessionId: 'session-uncertain' });
  const [recovered] = Model.recoverInterrupted([running]);
  assert.equal(recovered.status, 'interrupted');
  assert.equal(recovered.sessionId, 'session-uncertain');
  assert.match(recovered.lastMessage, /Inspect the saved session, then explicitly resume/);
  assert.equal(Model.transition(recovered, 'running').status, 'running');
  assert.throws(() => Model.transition(recovered, 'queued'), /Cannot move task/);
});

test('task inbox bounds, accept, delivery and interrupted delivery recovery are explicit', () => {
  const sender = Model.patchTask(Model.createTask({}, 'mux_sender'), { title: 'Planner', goal: 'Coordinate tasks' });
  const target = Model.patchTask(Model.createTask({}, 'mux_target'), { title: 'Implement', goal: 'Make the change' });
  const queued = Model.queueTask(target);
  const pending = Model.appendTaskMessage(queued, { senderTaskId: sender.id, senderTitle: sender.title, text: 'Inspect this API' });
  assert.equal(pending.messages[0].status, 'pending');
  const accepted = Model.updateTaskMessage(pending, pending.messages[0].id, 'accepted', 10);
  assert.equal(accepted.messages[0].status, 'accepted');
  const running = Model.transition(accepted, 'running');
  assert.equal(Model.recoverInterrupted([running])[0].messages[0].status, 'uncertain');
  const retried = Model.updateTaskMessage(Model.recoverInterrupted([running])[0], pending.messages[0].id, 'accepted', 20);
  assert.equal(Model.deliverAcceptedMessages(retried, [pending.messages[0].id], true, 30).messages[0].status, 'delivered');
  assert.throws(() => Model.appendTaskMessage(Model.transition(Model.queueTask(target), 'running'), { senderTaskId: sender.id, senderTitle: sender.title, text: 'no' }), /only to active/);
});

test('task dependency graphs reject missing edges, self edges and cycles', () => {
  const a = Model.createTask({ goal: 'A' }, 'mux_graph_a');
  const b = Model.createTask({ goal: 'B', dependsOn: [a.id] }, 'mux_graph_b');
  assert.deepEqual(Model.normalizeTasks([b, a]).map((task) => task.dependsOn), [[a.id], []]);
  assert.throws(() => Model.normalizeTasks([a, { ...b, dependsOn: ['missing'] }]), /missing or self/);
  assert.throws(() => Model.normalizeTasks([{ ...a, dependsOn: [a.id] }]), /missing or self/);
  assert.throws(() => Model.normalizeTasks([{ ...a, dependsOn: [b.id] }, { ...b, dependsOn: [a.id] }]), /cycle/);
});

test('typed task dataflow rejects undeclared, missing and incompatible prerequisite outputs', () => {
  const producer = Model.createTask({ goal: 'Create result', outputSchema: { type: 'object', properties: { result: { type: 'string' } }, required: ['result'] } }, 'mux_data_producer');
  const consumer = Model.createTask({ goal: 'Use result', dependsOn: [producer.id], inputSchema: { type: 'object', properties: { [producer.id]: { type: 'object', properties: { result: { type: 'string' } }, required: ['result'] } }, required: [producer.id] } }, 'mux_data_consumer');
  assert.equal(Model.validateTaskDataflow([producer, consumer]).length, 2);
  assert.throws(() => Model.validateTaskDataflow([producer, Model.patchTask(consumer, { dependsOn: [] })]), /selected prerequisite/);
  const noOutput = Model.patchTask(producer, { outputSchema: null });
  assert.throws(() => Model.validateTaskDataflow([noOutput, consumer]), /needs a declared output schema/);
  const incompatible = Model.patchTask(producer, { outputSchema: { type: 'object', properties: { result: { type: 'number' } }, required: ['result'] } });
  assert.throws(() => Model.validateTaskDataflow([incompatible, consumer]), /cannot satisfy/);
  const optionalConsumer = Model.patchTask(consumer, { inputSchema: { type: 'object', properties: { [producer.id]: { type: 'object', properties: { result: { type: 'string' } } } } } });
  assert.equal(Model.validateTaskDataflow([noOutput, optionalConsumer]).length, 2, 'optional dependency data may be absent');
});

test('task plan mode is read-only and cannot be assigned to an external CLI', () => {
  const task = Model.createTask({ goal: 'Plan an implementation', mode: 'plan' }, 'mux_plan_mode');
  assert.equal(task.mode, 'plan');
  assert.throws(() => Model.patchTask(task, { edits: true }), /cannot enable edits or commands/);
  assert.throws(() => Model.normalizeTask({ ...task, executor: 'cli', cli: { executable: '/bin/agent', args: ['--goal', '{{goal}}'] } }), /requires the built-in/);
});

test('typed data schemas are bounded and reject undeclared or wrong-typed output', () => {
  const schema = Model.normalizeDataSchema({ type: 'object', properties: { count: { type: 'integer' }, note: { type: 'string' } }, required: ['count'], additionalProperties: false });
  assert.equal(Model.validateStructuredData(schema, { count: 2, note: 'ok' }), true);
  assert.equal(Model.validateStructuredData(schema, { count: 2, unexpected: true }), false);
  assert.equal(Model.validateStructuredData(schema, { count: 2.5 }), false);
  const nested = Model.normalizeDataSchema({ type: 'object', properties: { context: { type: 'object', properties: { record: { type: 'string' } }, required: ['record'] } }, required: ['context'] });
  assert.equal(Model.validateStructuredData(nested, { context: { record: 'ok' } }), true);
  assert.equal(Model.validateStructuredData(nested, { context: { record: 3 } }), false);
  assert.throws(() => Model.normalizeDataSchema({ type: 'object', properties: { deep: { type: 'object' } } }), /object schemas/);
  const protoKeySchema = Model.normalizeDataSchema(JSON.parse('{"type":"object","properties":{"__proto__":{"type":"string"}},"required":["__proto__"]}'));
  assert.ok(Object.hasOwn(protoKeySchema.properties, '__proto__'), 'schema property names are retained as data keys');
  assert.equal(Model.validateStructuredData(protoKeySchema, JSON.parse('{"__proto__":"kept"}')), true);
});

test('one-time schedules are bounded, persisted, and explicitly cancellable', () => {
  const now = 1_800_000_000_000;
  const queued = Model.queueTask(Model.patchTask(Model.createTask({}, 'mux_scheduled'), { title: 'Run later', goal: 'Inspect later' }));
  const scheduled = Model.scheduleTask(queued, now + 60_000, now);
  assert.equal(scheduled.status, 'scheduled');
  assert.equal(Model.normalizeTask(scheduled).scheduledAt, now + 60_000);
  assert.equal(Model.unscheduleTask(scheduled).status, 'queued');
  assert.equal(Model.unscheduleTask(scheduled).scheduledAt, null);
  assert.throws(() => Model.scheduleTask(queued, now + 59_999, now), /at least one minute/);
  assert.throws(() => Model.scheduleTask(queued, now + 367 * 24 * 60 * 60 * 1000, now), /within one year/);
  assert.throws(() => Model.normalizeTask({ ...scheduled, scheduledAt: null }), /valid run time/);
});

test('provider quota retry preserves a saved built-in session and never auto schedules external CLIs', () => {
  const now = 1_800_000_000_000;
  const running = Model.normalizeTask({ id: 'mux_quota', title: 'Resume after quota', goal: 'Implement safely', status: 'running', sessionId: 'native-session' });
  const failed = Model.transition(running, 'failed', { lastMessage: 'Provider rate limit reached.' });
  const scheduled = Model.scheduleQuotaResume(failed, 120_000, now);
  assert.equal(scheduled.status, 'scheduled');
  assert.equal(scheduled.scheduledAt, now + 120_000);
  assert.equal(scheduled.resumeScheduled, true);
  const queued = Model.unscheduleTask(scheduled);
  assert.equal(queued.status, 'queued');
  assert.equal(queued.resumeScheduled, true, 'unscheduling keeps the intent to continue the existing session');
  assert.throws(() => Model.scheduleQuotaResume({ ...failed, executor: 'cli' }, 120_000, now), /built-in task with a saved session/);
  assert.throws(() => Model.scheduleQuotaResume(failed, 366 * 24 * 60 * 60 * 1000 + 1, now), /one-year scheduling limit/);
});

test('task boards reject duplicate IDs and more than 100 records', () => {
  const task = Model.createTask({}, 'mux_duplicate');
  assert.throws(() => Model.normalizeTasks([task, task]), /unique/);
  assert.throws(() => Model.normalizeTasks(Array.from({ length: 101 }, (_, i) => Model.createTask({}, 'mux_' + i))), /100 tasks/);
});

test('muxiX interchange keeps tasks reviewable and never carries runnable or resumable state', () => {
  const task = Model.patchTask(Model.createTask({}, 'mux_source_1'), {
    title: 'Review API', goal: 'Inspect the API', agentId: 'reviewer', providerId: 'relay',
    skillNames: ['audit'], edits: true, commands: true, maxRunSeconds: 30, resumeOnRateLimit: false,
    outputSchema: { type: 'object', properties: { report: { type: 'object', properties: { status: { type: 'string' } }, required: ['status'] } }, required: ['report'] },
  });
  const running = Model.transition(Model.transition(Model.queueTask(task), 'running', { sessionId: 'native-session-1' }), 'completed');
  const withLocalOutput = Model.appendTaskOutput(running, 'private local receipt');
  const child = Model.patchTask(Model.createTask({}, 'mux_source_child'), { title: 'Verify API', goal: 'Run verification', dependsOn: [task.id] });
  const board = Model.muxixBoard([withLocalOutput, child], 'Project');
  assert.equal(board.kind, 'muxix-board');
  assert.equal(board.tasks[0].status, 'draft');
  assert.equal(board.tasks[0].sourceSessionId, 'native-session-1');
  assert.equal(board.tasks[0].sessionId, undefined);
  assert.equal(board.tasks[0].outputTail, undefined, 'local CLI output is not included in portable muxiX interchange');
  assert.match(board.tasks[0].importNote, /cannot be resumed/);
  assert.match(board.tasks[0].importNote, /route settings are not transferred/);
  assert.match(board.tasks[0].importNote, /provider-reset resume preference is not transferred/);

  const imported = Model.importMuxixBoard(board, {
    agents: [{ name: 'reviewer' }], skills: [{ name: 'audit' }], providers: [{ id: 'relay' }],
  });
  assert.equal(imported.tasks.length, 2);
  assert.equal(imported.tasks[0].id, 'muxix_mux_source_1');
  assert.equal(imported.tasks[0].status, 'draft');
  assert.deepEqual(imported.tasks[1].dependsOn, [imported.tasks[0].id]);
  assert.equal(imported.tasks[0].agentId, 'reviewer');
  assert.equal(imported.tasks[0].providerId, 'relay');
  assert.deepEqual(imported.tasks[0].outputSchema, task.outputSchema);
  assert.deepEqual(imported.tasks[0].skillNames, ['audit']);
  assert.match(imported.tasks[0].lastMessage, /not resumable here/);
  assert.equal(Model.importMuxixBoard(board, { existingTasks: imported.tasks }).skipped, 2);
  const plan = Model.createTask({ goal: 'Plan only', mode: 'plan' }, 'mux_plan_interchange');
  const planRoundTrip = Model.importMuxixBoard(Model.muxixBoard([plan]), { agents: [], skills: [], providers: [] }).tasks[0];
  assert.equal(planRoundTrip.mode, 'plan'); assert.equal(planRoundTrip.edits, false); assert.equal(planRoundTrip.commands, false);
  const scheduled = Model.scheduleTask(Model.queueTask(task), Date.now() + 120_000);
  const scheduledExport = Model.muxixBoard([scheduled]);
  assert.equal(scheduledExport.tasks[0].status, 'draft');
  assert.match(scheduledExport.tasks[0].importNote, /run time is not transferred/);
});

test('per-task verification commands are normalized, cloned, and kept out of CLI tasks', () => {
  const command = { name: 'unit', command: 'npm', args: ['test'], cwd: '.', timeout: 5000 };
  const task = Model.createTask({ goal: 'Verify feature', verificationCommands: [command] }, 'mux_verification_commands');
  assert.deepEqual(task.verificationCommands, [command]);
  assert.deepEqual(Model.patchTask(task, { verificationCommands: [] }).verificationCommands, []);
  const copied = Model.duplicateTaskSubgraph([task], [task.id]).tasks.find(item => item.id !== task.id);
  assert.deepEqual(copied.verificationCommands, [command]);
  assert.throws(() => Model.patchTask(task, { verificationCommands: [{ ...command, args: ['a\0b'] }] }), /literal-argument limits/);
  assert.throws(() => Model.patchTask(task, { verificationCommands: Array.from({ length: 21 }, (_, index) => ({ ...command, name: 'check' + index })) }), /at most 20/);
  assert.throws(() => Model.createTask({ goal: 'CLI check', executor: 'cli', cli: { executable: process.execPath, args: ['--print', '{{goal}}'] }, verificationCommands: [command] }, 'mux_cli_verification'), /built-in Coding Agent/);
});
