'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { test } = require('node:test');
const Model = require('../src/multiplexer-model.cjs');
const MultiplexerCli = require('../src/cli-multiplexer.cjs');
const CliEntrypoint = require('../src/cli.cjs');

async function workspace(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-schedule-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}

async function saveBoard(root, tasks) {
  const file = MultiplexerCli.boardPath(root);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(tasks));
}

function dueTask(id, scheduledAt = Date.now() - 1000, fields = {}) {
  return Model.normalizeTask({
    ...Model.createTask({ title: id, goal: `Run ${id}`, ...fields }, id),
    status: 'scheduled', scheduledAt,
  });
}

test('headless CLI parses the one-time schedule flag as a value', () => {
  const at = new Date(Date.now() + 15 * 60_000).toISOString();
  const parsed = CliEntrypoint.parse([
    '--workspace', '/tmp/project', 'multiplexer', 'schedule', 'task_one',
    '--expected-revision', 'revision-token', '--at', at,
  ]);
  assert.equal(parsed.command, 'multiplexer');
  assert.deepEqual(parsed.positional, ['schedule', 'task_one']);
  assert.equal(parsed.values.expectedRevision, 'revision-token');
  assert.equal(parsed.values.at, at);
});

test('headless schedule and unschedule are revision-bound and approval-gated', async t => {
  const root = await workspace(t), task = Model.createTask({ title: 'Run later', goal: 'Inspect the workspace later.' }, 'cli_schedule');
  await saveBoard(root, [task]);
  const expectedRevision = MultiplexerCli.revision([task]);
  const at = new Date(Date.now() + 15 * 60_000).toISOString();
  let confirmations = 0;

  await assert.rejects(MultiplexerCli.run(['schedule', task.id], {
    workspace: root, values: { at, expectedRevision: 'stale' }, confirm: async () => { confirmations++; return true; },
  }), /board changed/i);
  assert.equal(confirmations, 0);

  await assert.rejects(MultiplexerCli.run(['schedule', task.id], {
    workspace: root, values: { at, expectedRevision }, confirm: async proposal => {
      confirmations++;
      assert.match(proposal.title, /task schedule/i);
      assert.match(proposal.prompt, /run-due/);
      return false;
    },
  }), /not approved/i);
  assert.equal((await MultiplexerCli.readBoard(root))[0].status, 'draft');

  const scheduled = await MultiplexerCli.run(['schedule', task.id], {
    workspace: root, values: { at, expectedRevision }, confirm: async () => { confirmations++; return true; },
  });
  assert.equal(scheduled.status, 'scheduled');
  assert.equal(scheduled.scheduledAt, Date.parse(at));
  const scheduledBoard = await MultiplexerCli.readBoard(root);
  assert.equal(scheduledBoard[0].status, 'scheduled');

  await assert.rejects(MultiplexerCli.run(['unschedule', task.id], {
    workspace: root, values: { expectedRevision: scheduled.revision }, confirm: async () => { confirmations++; return false; },
  }), /not approved/i);
  assert.equal((await MultiplexerCli.readBoard(root))[0].status, 'scheduled');

  const queued = await MultiplexerCli.run(['unschedule', task.id], {
    workspace: root, values: { expectedRevision: scheduled.revision }, confirm: async proposal => {
      confirmations++;
      assert.match(proposal.title, /task unschedule/i);
      return true;
    },
  });
  assert.equal(queued.status, 'queued');
  const finalTask = (await MultiplexerCli.readBoard(root))[0];
  assert.equal(finalTask.status, 'queued');
  assert.equal(finalTask.scheduledAt, null);
  assert.equal(confirmations, 4);
});

test('run-due executes due scheduled tasks in order and leaves future schedules alone', async t => {
  const root = await workspace(t), now = Date.now();
  const tasks = [dueTask('cli_due_first', now - 2000), dueTask('cli_due_second', now - 1000), dueTask('cli_future', now + 15 * 60_000)];
  await saveBoard(root, tasks);
  const executions = [], confirmations = [];
  const result = await MultiplexerCli.run(['run-due'], {
    workspace: root,
    values: { expectedRevision: MultiplexerCli.revision(tasks) },
    confirm: async proposal => { confirmations.push(proposal.title); return true; },
    runTask: async (task, options) => {
      executions.push({ id: task.id, status: task.status, ...options });
      return { status: 'completed', summary: `Finished ${task.id}`, sessionId: `session_${task.id}` };
    },
  });

  assert.deepEqual(executions.map(item => item.id), ['cli_due_first', 'cli_due_second']);
  assert.ok(executions.every(item => item.status === 'running' && item.resume === false));
  assert.deepEqual(confirmations, ['RabbitHole Multiplexer task run', 'RabbitHole Multiplexer task run']);
  assert.equal(result.ran.length, 2);
  assert.equal(result.nextScheduled.id, 'cli_future');
  const board = await MultiplexerCli.readBoard(root);
  assert.deepEqual(board.map(item => item.status), ['completed', 'completed', 'scheduled']);
});

test('run-due stops after a noncompleted task and queues other due work', async t => {
  const root = await workspace(t), now = Date.now();
  const tasks = [dueTask('cli_due_failed', now - 2000), dueTask('cli_due_queued', now - 1000)];
  await saveBoard(root, tasks);
  const executions = [];
  const result = await MultiplexerCli.run(['run-due'], {
    workspace: root,
    values: { expectedRevision: MultiplexerCli.revision(tasks) },
    confirm: async () => true,
    runTask: async task => {
      executions.push(task.id);
      return { status: 'failed', reason: 'needs review' };
    },
  });

  assert.deepEqual(executions, ['cli_due_failed']);
  assert.equal(result.stoppedAfter, 'cli_due_failed');
  assert.match(result.reason, /remaining due tasks were returned to the queue/);
  const board = await MultiplexerCli.readBoard(root);
  assert.deepEqual(board.map(item => item.status), ['failed', 'queued']);
});

test('answer requires the current revision and resumes the saved session with the user answer', async t => {
  const root = await workspace(t);
  const task = Model.normalizeTask({
    ...Model.createTask({ title: 'Need input', goal: 'Inspect the requested target.' }, 'cli_answer'),
    status: 'paused', sessionId: 'session_cli_answer', pendingQuestion: 'Which target should I inspect?',
  });
  await saveBoard(root, [task]);
  const expectedRevision = MultiplexerCli.revision([task]);
  let confirmations = 0, execution = null;

  await assert.rejects(MultiplexerCli.run(['answer', task.id], {
    workspace: root, values: { text: 'Inspect the config.' },
    confirm: async () => { confirmations++; return true; },
    runTask: async () => ({ status: 'completed' }),
  }), /expected-revision/i);
  assert.equal(confirmations, 0);

  const result = await MultiplexerCli.run(['answer', task.id], {
    workspace: root, values: { expectedRevision, text: ' Inspect the config. ' },
    confirm: async proposal => {
      confirmations++;
      assert.match(proposal.detail, /Which target should I inspect/);
      assert.match(proposal.detail, /Inspect the config/);
      return true;
    },
    runTask: async (runningTask, options) => {
      execution = { task: runningTask, options };
      return { status: 'completed', summary: 'Inspected the config.', sessionId: task.sessionId };
    },
  });

  assert.equal(result.status, 'completed');
  assert.equal(execution.task.pendingQuestion, 'Which target should I inspect?');
  assert.equal(execution.options.resume, true);
  assert.equal(execution.options.followUp, 'Inspect the config.');
  const finalTask = (await MultiplexerCli.readBoard(root))[0];
  assert.equal(finalTask.status, 'completed');
  assert.equal(finalTask.pendingQuestion, '');
  assert.equal(confirmations, 1);
});
