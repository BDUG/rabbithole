'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const { Worker } = require('../src/worker.cjs');
const { Controller } = require('../src/controller.cjs');
const { MultiplexerBrowser, TOOL_DEFINITIONS } = require('../src/multiplexer-browser.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-browser-worker-e2e-'));
  const server = http.createServer((_request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>Native browser receipt</title><input id="q"><button id="go" onclick="document.querySelector(\'#out\').textContent=document.querySelector(\'#q\').value">Go</button><main id="out">Ready</main>');
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const worker = new Worker(path.resolve(__dirname, '../bin/codingagent-worker' + (process.platform === 'win32' ? '.exe' : '')), root);
  const artifactRoot = path.join(root, 'browser-artifacts');
  const browser = new MultiplexerBrowser({ artifactRoot });
  const taskId = crypto.createHash('sha256').update('browser-e2e-task').digest('hex');
  const { port } = server.address();
  const actions = [
    ['browser_navigate', { url: `http://127.0.0.1:${port}/` }],
    ['browser_type', { selector: '#q', text: 'receipt is persisted' }],
    ['browser_click', { selector: '#go' }],
    ['browser_snapshot', {}],
    ['browser_screenshot', {}],
  ];
  try {
    const controller = new Controller(worker, async request => {
      const observed = (request.events || []).filter(event => event.kind === 'observation' && event.value?.tool?.startsWith('browser_')).length;
      assert.equal(observed, request.step - 1);
      if (observed === actions.length) return { sessionId: request.sessionId, step: request.step, status: 'done', plan: 'Report the page state', action: null, summary: 'Browser task completed' };
      const [tool, args] = actions[observed];
      assert.ok(request.tools.some(item => item.name === tool), `model receives ${tool}`);
      return { sessionId: request.sessionId, step: request.step, status: 'act', plan: `Perform ${tool}`, action: { tool, args } };
    }, () => {}, async (_response, { signal }) => ({ approved: !signal.aborted }));
    const result = await controller.run('Inspect the local browser fixture', {}, 8, false, [], [], 'run', 0, 'build', {
      toolNames: actions.map(([name]) => name), hostToolNames: actions.map(([name]) => name),
      hostToolDefinitions: TOOL_DEFINITIONS.filter(tool => actions.some(([name]) => name === tool.name)), hostTaskId: taskId,
      hostToolHandler: async (name, args, identity) => {
        assert.equal(identity.taskId, taskId);
        return browser.run(identity.taskId, name, args, { signal: identity.signal });
      },
      hostToolCleanup: async ({ taskId: id }) => browser.closeTask(id),
    });
    assert.equal(result.status, 'complete', JSON.stringify(result));
    const saved = await worker.dispatch({ op: 'session', session: controller.session });
    const receipts = saved.events.filter(event => event.kind === 'observation' && event.value?.tool?.startsWith('browser_'));
    assert.deepEqual(receipts.map(event => event.value.tool), actions.map(([name]) => name));
    assert.equal(receipts[3].value.result.text.includes('receipt is persisted'), true);
    assert.equal(receipts[4].value.result.data, undefined, 'screenshot bytes are kept out of the native session journal');
    await assert.rejects(() => browser.readScreenshot(taskId, receipts[4].value.result.assetId), { code: 'ENOENT' }, 'screenshot artifact is removed by completion cleanup');
    console.log('multiplexer browser integration: native worker receipts, approved action sequence, screenshot privacy and completion cleanup passed');
  } finally {
    await browser.close();
    await worker.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
