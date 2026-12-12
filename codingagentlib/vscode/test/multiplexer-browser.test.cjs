'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { MultiplexerBrowser, TOOL_NAMES, validateAction, validateUrl, validateFlowArgs } = require('../src/multiplexer-browser.cjs');

function fixture({ holdNavigation = false, holdTitle = false, artifactRoot = '' } = {}) {
  const launched = [];
  let releaseNavigation, releaseTitle;
  const page = {
    url: () => 'https://example.test/', title: async () => { if (holdTitle) await new Promise(resolve => { releaseTitle = resolve; }); return 'Example'; }, setDefaultTimeout() {},
    goto: async url => { page.currentUrl = url; if (holdNavigation) await new Promise(resolve => { releaseNavigation = resolve; }); return { status: () => 200 }; },
    locator: selector => ({
      innerText: async () => selector === 'body' ? 'page content' : '',
      first: () => ({ click: async () => { page.clicked = selector; }, fill: async text => { page.typed = [selector, text]; } }),
    }),
    screenshot: async () => Buffer.from('png'),
  };
  const playwright = { chromium: { launchPersistentContext: async (profile, options) => {
    const context = { pages: () => [page], close: async () => { context.didClose = true; releaseNavigation?.(); } };
    launched.push({ profile, options, context });
    return context;
  } } };
  return { launched, page, browser: new MultiplexerBrowser({ playwright, artifactRoot }), releaseTitle: () => releaseTitle?.() };
}

async function main() {
  assert.deepEqual(TOOL_NAMES, ['browser_navigate', 'browser_snapshot', 'browser_click', 'browser_type', 'browser_screenshot', 'browser_flow_start', 'browser_flow_stop', 'browser_flow_list', 'browser_flow_delete', 'browser_flow_replay']);
  assert.equal(validateUrl('https://example.test/a'), 'https://example.test/a');
  for (const url of ['file:///etc/passwd', 'javascript:alert(1)', 'https://user:pass@example.test', 'not a URL']) assert.throws(() => validateUrl(url));
  assert.throws(() => validateAction('browser_navigate', { url: 'https://example.test', shell: 'true' }));
  assert.throws(() => validateAction('browser_type', { selector: 'input', text: 'x'.repeat(4001) }));
  assert.throws(() => validateFlowArgs('browser_flow_replay', { flowId: '../x', step: 0 }));

  const artifactRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-browser-artifacts-'));
  const workflowRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-browser-flows-'));
  const { launched, page, browser } = fixture({ artifactRoot });
  browser.workflowRoot = workflowRoot;
  assert.deepEqual(await browser.run('task-a', 'browser_navigate', { url: 'https://example.test/' }), { url: 'https://example.test/', title: 'Example', status: 200 });
  assert.deepEqual(await browser.run('task-a', 'browser_snapshot'), { url: 'https://example.test/', title: 'Example', text: 'page content', truncated: false });
  await browser.run('task-a', 'browser_click', { selector: 'button.submit' });
  assert.equal(page.clicked, 'button.submit');
  await browser.run('task-a', 'browser_type', { selector: 'input[name=q]', text: 'query' });
  assert.deepEqual(page.typed, ['input[name=q]', 'query']);
  await browser.run('task-a', 'browser_flow_start', { name: 'Search flow' });
  await browser.run('task-a', 'browser_navigate', { url: 'https://example.test/search' });
  await browser.run('task-a', 'browser_type', { selector: 'input[name=q]', text: 'private value' });
  await assert.rejects(() => browser.run('task-a', 'browser_navigate', { url: 'https://example.test/?token=secret' }), /query or fragment/);
  const saved = await browser.run('task-a', 'browser_flow_stop');
  assert.equal(saved.steps, 2);
  const storedFlow = await fs.readFile(path.join(workflowRoot, saved.flowId + '.json'), 'utf8');
  assert.ok(!storedFlow.includes('private value') && !storedFlow.includes('secret'), 'flow storage omits typed values and private URL query data');
  assert.deepEqual((await browser.run('task-a', 'browser_flow_list')).flows.map(flow => flow.flowId), [saved.flowId]);
  await assert.rejects(() => browser.run('task-a', 'browser_flow_replay', { flowId: saved.flowId, step: 1 }), /needs a new text value/);
  const replayed = await browser.run('task-a', 'browser_flow_replay', { flowId: saved.flowId, step: 1, text: 'new value' });
  assert.equal(replayed.step, 1);
  assert.deepEqual(page.typed, ['input[name=q]', 'new value']);
  const screenshot = await browser.run('task-a', 'browser_screenshot');
  assert.equal(screenshot.url, 'https://example.test/');
  assert.equal(screenshot.mimeType, 'image/png');
  assert.equal(screenshot.bytes, 3);
  assert.match(screenshot.assetId, /^[a-f0-9]{32}$/);
  const image = await browser.readScreenshot('task-a', screenshot.assetId);
  assert.equal(image.toString(), 'png');
  const multimodal = require('../src/attachments.cjs').modelContent({ events: [{ kind: 'user', value: { status: 'reference_files', attachments: [{ name: 'browser-screenshot.png', path: 'browser-screenshot.png', kind: 'image', mimeType: 'image/png', dataUrl: 'data:image/png;base64,' + image.toString('base64'), sha256: screenshot.sha256 }] } }] });
  assert.ok(Array.isArray(multimodal) && multimodal.some(part => part.type === 'image_url'), 'screen captures use the existing multimodal image transport');
  await browser.run('task-b', 'browser_snapshot');
  assert.equal(launched.length, 2, 'each task gets an isolated browser context');
  assert.equal(launched[0].options.headless, true);
  assert.equal(await browser.closeTask('task-a'), true);
  assert.equal(launched[0].context.didClose, true);
  await assert.rejects(() => fs.access(path.join(artifactRoot, 'task-a')));
  await fs.access(path.join(workflowRoot, saved.flowId + '.json'));
  await browser.run('task-a', 'browser_flow_delete', { flowId: saved.flowId });
  await assert.rejects(() => fs.access(path.join(workflowRoot, saved.flowId + '.json')));
  await browser.close();
  assert.equal(launched[1].context.didClose, true);
  await fs.rm(artifactRoot, { recursive: true, force: true });
  await fs.rm(workflowRoot, { recursive: true, force: true });
  await assert.rejects(() => browser.run('task-a', 'browser_snapshot'), /shut down/);
  const { browser: cancelledBrowser } = fixture();
  await assert.rejects(() => cancelledBrowser.run('task-c', 'browser_snapshot', {}, { signal: AbortSignal.abort() }), /cancelled/);
  await cancelledBrowser.close();
  const active = fixture({ holdNavigation: true, holdTitle: true });
  const abort = new AbortController();
  const navigation = active.browser.run('task-d', 'browser_navigate', { url: 'https://example.test/' }, { signal: abort.signal });
  await new Promise(resolve => setImmediate(resolve));
  abort.abort();
  await assert.rejects(() => navigation, /cancelled/);
  assert.equal(active.launched[0].context.didClose, true, 'cancellation closes the task browser to interrupt active Playwright work');
  let browserClosed = false;
  const closing = active.browser.close().then(() => { browserClosed = true; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(browserClosed, false, 'shutdown waits for the cancelled Playwright action to finish');
  active.releaseTitle();
  await closing;
  console.log('multiplexer browser: validation, isolated contexts, bounded actions, receipts, cancellation and cleanup passed');
}

main().catch(error => { console.error(error); process.exitCode = 1; });
