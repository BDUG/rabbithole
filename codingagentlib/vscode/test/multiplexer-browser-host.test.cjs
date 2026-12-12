'use strict';

const assert = require('node:assert/strict');
const Controller = require('../src/controller.cjs').Controller;
const { TOOL_DEFINITIONS } = require('../src/multiplexer-browser.cjs');

async function main() {
  const calls = [], persistedEvents = [], reviews = [], cleanup = [];
  let step = 0, executed = 0;
  const worker = {
    call: async (method, params) => {
      calls.push(method);
      if (method === 'agent_start') return { id: 'mux-session' };
      if (method === 'agent_next') {
        step++;
        return { sessionId: 'mux-session', step, tools: [], events: persistedEvents, permissions: { allowEdits: false, allowCommands: false } };
      }
      if (method === 'agent_host_tool_begin') {
        assert.equal(params.response.action.tool, 'browser_navigate');
        return { state: 'started', callId: `mux-session_${step}`, fingerprint: 'a'.repeat(64) };
      }
      if (method === 'agent_host_tool_finish') {
        assert.equal(params.outcome.ok, true);
        const observation = { id: params.callId, tool: 'browser_navigate', ok: true, result: params.outcome.result };
        persistedEvents.push({ kind: 'observation', value: observation });
        return { status: 'continue', observation };
      }
      if (method === 'agent_submit') return { status: 'complete', summary: 'Page inspected' };
      throw Error(`Unexpected worker method: ${method}`);
    },
    dispatch: async params => { if (params.op === 'event') persistedEvents.push({ kind: 'user', value: params.value }); return {}; },
    interrupt: async () => {},
  };
  const controller = new Controller(worker, async request => {
    if (request.step === 1) {
      assert.ok(request.tools.some(tool => tool.name === 'browser_navigate'));
      return { sessionId: request.sessionId, step: request.step, status: 'act', plan: 'Open the requested page', action: { tool: 'browser_navigate', args: { url: 'https://example.test/' } } };
    }
    assert.ok(request.events.some(event => event.kind === 'observation' && event.value.tool === 'browser_navigate'));
    return { sessionId: request.sessionId, step: request.step, status: 'done', plan: 'Report the page title', action: null, summary: 'Example' };
  }, () => {}, async (response, { request }) => {
    if (response.action?.tool === 'browser_navigate') reviews.push(request.tools.some(tool => tool.name === 'browser_navigate'));
    return { approved: true };
  });
  const result = await controller.run('Inspect page', {}, 3, false, [], [], 'run', 0, 'build', {
    hostTaskId: 'task-1', hostToolNames: ['browser_navigate'],
    hostToolDefinitions: TOOL_DEFINITIONS.filter(tool => tool.name === 'browser_navigate'),
    hostToolHandler: async (name, args, identity) => {
      executed++;
      assert.equal(name, 'browser_navigate');
      assert.equal(args.url, 'https://example.test/');
      assert.equal(identity.taskId, 'task-1');
      return { url: args.url, title: 'Example' };
    },
    hostToolCleanup: async identity => cleanup.push(identity),
  });
  assert.equal(result.status, 'complete');
  assert.equal(executed, 1);
  assert.deepEqual(reviews, [true]);
  assert.deepEqual(calls.filter(method => method.startsWith('agent_host_tool_')), ['agent_host_tool_begin', 'agent_host_tool_finish']);
  assert.equal(calls.includes('agent_submit'), true, 'the following normal model completion is submitted through the native runtime');
  assert.equal(cleanup.length, 1);
  assert.equal(cleanup[0].taskId, 'task-1');

  let childStep = 0, childCleanups = 0;
  const childWorker = {
    call: async method => method === 'agent_start' ? { id: 'child-session' } : method === 'agent_next'
      ? { sessionId: 'child-session', step: ++childStep, tools: [], events: [], permissions: {} }
      : method === 'agent_submit' ? { status: 'complete' } : (() => { throw Error(`Unexpected child worker method: ${method}`); })(),
    dispatch: async () => ({}), interrupt: async () => {},
  };
  const child = new Controller(childWorker, async request => {
    assert.deepEqual(request.taskToolNames, []);
    assert.equal(request.tools.some(tool => tool.name.startsWith('browser_')), false, 'parallel role workers do not share the parent browser context');
    return { sessionId: request.sessionId, step: request.step, status: 'done', plan: 'Finish without browser access', action: null, summary: 'Done' };
  });
  assert.equal((await child.run('Read only child', {}, 2, false, [], [], 'run', 0, 'build', {
    groupChild: true, toolNames: ['browser_navigate'], hostToolNames: ['browser_navigate'],
    hostToolDefinitions: TOOL_DEFINITIONS.filter(tool => tool.name === 'browser_navigate'),
    hostTaskId: 'task-1', hostToolHandler: async () => { throw Error('Child must not reach host tool bridge'); },
    hostToolCleanup: async () => { childCleanups++; },
  })).status, 'complete');
  assert.equal(childCleanups, 0);

  let deniedBegins = 0, deniedExecutes = 0, deniedStep = 0;
  const deniedWorker = {
    call: async method => method === 'agent_start' ? { id: 'denied-session' } : method === 'agent_next'
      ? { sessionId: 'denied-session', step: ++deniedStep, tools: [], events: [], permissions: {} }
      : method === 'agent_host_tool_begin' ? (deniedBegins++, { state: 'started', callId: 'denied-session_1', fingerprint: 'b'.repeat(64) })
        : { status: 'complete' },
    dispatch: async () => ({}), interrupt: async () => {},
  };
  const denied = new Controller(deniedWorker, request => ({ sessionId: request.sessionId, step: request.step, status: 'act', plan: 'Try one browser action', action: { tool: 'browser_navigate', args: { url: 'https://example.test/' } } }), () => {}, async () => ({ approved: false, reason: 'declined' }));
  const deniedResult = await denied.run('Decline browser action', {}, 2, false, [], [], 'run', 0, 'build', {
    hostToolNames: ['browser_navigate'], hostToolDefinitions: TOOL_DEFINITIONS.filter(tool => tool.name === 'browser_navigate'),
    hostToolHandler: async () => { deniedExecutes++; },
  });
  assert.equal(deniedResult.reason, 'tool_review_declined');
  assert.equal(deniedBegins, 0);
  assert.equal(deniedExecutes, 0);
  console.log('multiplexer browser host: selected tool injection, host review, native receipts and cleanup passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
