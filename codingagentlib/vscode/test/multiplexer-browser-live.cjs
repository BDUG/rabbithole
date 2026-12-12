'use strict';

const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { MultiplexerBrowser } = require('../src/multiplexer-browser.cjs');

async function main() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-browser-live-'));
  const server = http.createServer((request, response) => {
    response.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    response.end('<!doctype html><title>Local browser fixture</title><label>Query <input id="query"></label><button id="submit" onclick="document.querySelector(\'#output\').textContent=document.querySelector(\'#query\').value">Submit</button><main id="output">Ready</main>');
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const { port } = server.address();
  const browser = new MultiplexerBrowser({ artifactRoot: root, workflowRoot: path.join(root, 'flows') });
  try {
    const url = `http://127.0.0.1:${port}/`;
    const navigated = await browser.run('live-task', 'browser_navigate', { url });
    assert.equal(navigated.status, 200);
    assert.equal(navigated.title, 'Local browser fixture');
    await browser.run('live-task', 'browser_flow_start', { name: 'Local form' });
    await browser.run('live-task', 'browser_type', { selector: '#query', text: 'observed by browser' });
    await browser.run('live-task', 'browser_click', { selector: '#submit' });
    const flow = await browser.run('live-task', 'browser_flow_stop');
    assert.equal(flow.steps, 2);
    const saved = await fs.readFile(path.join(root, 'flows', flow.flowId + '.json'), 'utf8');
    assert.ok(!saved.includes('observed by browser'));
    await browser.run('live-task', 'browser_flow_replay', { flowId: flow.flowId, step: 0, text: 'replayed fresh text' });
    await browser.run('live-task', 'browser_flow_replay', { flowId: flow.flowId, step: 1 });
    const snapshot = await browser.run('live-task', 'browser_snapshot');
    assert.match(snapshot.text, /replayed fresh text/);
    const screenshot = await browser.run('live-task', 'browser_screenshot');
    assert.equal(screenshot.mimeType, 'image/png');
    const image = await browser.readScreenshot('live-task', screenshot.assetId);
    assert.equal(image.length, screenshot.bytes);
    assert.equal(await browser.closeTask('live-task'), true);
    await assert.rejects(() => fs.access(path.join(root, 'live-task')));
    console.log('multiplexer browser live: Chrome flow recording, fresh-text replay, page snapshot, screenshot and cleanup passed');
  } finally {
    await browser.close();
    await new Promise(resolve => server.close(resolve));
    await fs.rm(root, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error); process.exitCode = 1; });
