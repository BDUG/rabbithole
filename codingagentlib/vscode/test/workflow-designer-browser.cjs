'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { chromium } = require('playwright');
const { WorkflowDesignerViewProvider } = require('../src/workflow-designer-view.cjs');

(async () => {
  const executablePath = process.env.CHROMIUM_PATH || '/usr/bin/google-chrome';
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
  try {
    const extensionRoot = path.resolve(__dirname, '..');
    const provider = new WorkflowDesignerViewProvider({
      context: { extensionUri: { fsPath: extensionRoot } },
      vscode: { Uri: { joinPath: (base, ...parts) => ({ fsPath: path.join(base.fsPath, ...parts) }) } },
      onMessage: async () => ({}),
      getState: async () => ({}),
    });
    const webview = {
      cspSource: 'vscode-webview://fixture',
      asWebviewUri: uri => `vscode-resource:${uri.fsPath}`,
    };
    const html = provider.html(webview)
      .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/i, '')
      .replace(/<link rel="stylesheet"[^>]*>/i, '')
      .replace(/<script nonce="[^"]*" src="[^"]*"><\/script>/i, '');
    const page = await browser.newPage({ viewport: { width: 1180, height: 820 }, acceptDownloads: true });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => dialog.accept());
    await page.setContent(html);
    await page.addStyleTag({ path: path.join(extensionRoot, 'media/workflow-designer.css') });
    await page.evaluate(() => {
      window.__posted = [];
      window.acquireVsCodeApi = () => ({ postMessage: message => window.__posted.push(message) });
    });
    await page.addScriptTag({ path: path.join(extensionRoot, 'media/workflow-designer.js') });
    assert.deepEqual(await page.evaluate(() => window.__posted[0]), { command: 'refreshResources' });

    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: {
      kind: 'state',
      state: { catalog: {
        skills: [{ id: 'security-audit', title: 'Security audit' }],
        agents: [{ id: 'planner', title: 'Planner' }, { id: 'implementer', title: 'Implementer' }],
        tools: [{ id: 'run_command', title: 'Run command' }],
        workflows: [{
          id: 'saved-check', title: 'Saved check', source: 'workspace', path: '.agents/workflows/saved-check.json', expectedHash: 'project-revision-1',
          visual: true, content: JSON.stringify({ format: 'suite-tool-workflow/v2', id: 'saved-check', name: 'Saved check', steps: [] }),
        }],
      } },
    } })));
    assert.equal(await page.locator('#workflow-picker option').count(), 2, 'only visual resource workflows enter the designer picker');

    await page.locator('#workflow-picker').selectOption('workspace:.agents/workflows/saved-check.json');
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), {
      command: 'loadVisualWorkflow', id: 'saved-check', path: '.agents/workflows/saved-check.json', expectedHash: 'project-revision-1',
    });
    const projectWorkflow = { id: 'saved-check', name: 'Saved check', description: 'Read one source file', inputs: {}, nodes: [
      { id: 'inspect', kind: 'tool', ref: 'read_file', label: 'Read source', args: {}, dependsOn: [] },
    ] };
    await page.evaluate(workflow => window.dispatchEvent(new MessageEvent('message', { data: {
      kind: 'visualWorkflowLoaded', source: 'workspace', path: '.agents/workflows/saved-check.json', expectedHash: 'project-revision-1', workflow,
    } })), projectWorkflow);
    await page.locator('#node-label').fill('Read project source');
    await page.locator('#save-workflow').click();
    let posted = await page.evaluate(() => window.__posted.at(-1));
    assert.equal(posted.command, 'saveVisualWorkflow');
    assert.equal(posted.path, '.agents/workflows/saved-check.json');
    assert.equal(posted.expectedHash, 'project-revision-1', 'project saves retain the loaded optimistic revision');
    await page.evaluate(workflow => window.dispatchEvent(new MessageEvent('message', { data: {
      kind: 'visualWorkflowSaved', source: 'workspace', path: '.agents/workflows/saved-check.json', expectedHash: 'project-revision-2', workflow,
    } })), posted.workflow);
    await page.locator('#delete-workflow').click();
    posted = await page.evaluate(() => window.__posted.at(-1));
    assert.deepEqual(posted, {
      command: 'deleteVisualWorkflow', id: 'saved-check', path: '.agents/workflows/saved-check.json', expectedHash: 'project-revision-2',
    });
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'visualWorkflowDeleted' } })));

    await page.locator('#template-picker').selectOption('implement-verify-review');
    await page.locator('#apply-template').click();
    assert.equal(await page.locator('#workflow-rows tr').count(), 4, 'starter workflow creates editable steps');
    assert.match(await page.locator('#status').textContent(), /Starter loaded/);
    assert.equal(await page.locator('#validation').textContent(), 'Unsaved changes.');
    await page.locator('#view-graph').click();
    assert.equal(await page.locator('#graph-panel').isVisible(), true);
    assert.equal(await page.locator('#graph-nodes .graph-node').count(), 4);
    assert.equal(await page.locator('#graph-edges .edge-path').count(), 3, 'workflow dependencies render as graph edges');

    await page.locator('#draft-workflow').click();
    posted = await page.evaluate(() => window.__posted.at(-1));
    assert.equal(posted.command, 'draftVisualWorkflow');
    assert.equal(posted.workflow.nodes.length, 4);
    assert.equal(await page.evaluate(() => window.__posted.some(message => message.command === 'run')), false, 'drafting a prompt never starts an agent run');

    await page.locator('#view-table').click();
    await page.locator('#save-workflow').click();
    const saved = await page.evaluate(() => window.__posted.at(-1));
    assert.equal(saved.command, 'saveVisualWorkflow');
    assert.equal(saved.workflow.nodes.length, 4);
    assert.equal(saved.workflow.nodes[1].dependsOn.length, 1);
    assert.equal(await page.evaluate(() => window.__posted.some(message => message.command === 'run')), false, 'editing and saving a definition never starts an agent run');

    await page.evaluate(workflow => window.dispatchEvent(new MessageEvent('message', { data: {
      kind: 'visualWorkflowSaved', source: 'global', globalId: workflow.id, expectedHash: 'revision-1', workflow,
    } })), saved.workflow);
    assert.match(await page.locator('#status').textContent(), /Saved “Implement, verify and review”/);
    assert.equal(await page.locator('#delete-workflow').isVisible(), true, 'saved global resources expose a delete action');

    const downloadPromise = page.waitForEvent('download');
    await page.locator('#export-workflow').click();
    const download = await downloadPromise;
    assert.equal(download.suggestedFilename(), saved.workflow.id + '.json');
    const exported = JSON.parse(await fs.readFile(await download.path(), 'utf8'));
    assert.equal(exported.format, 'suite-tool-workflow/v2');
    assert.equal(exported.steps.length, 4);
    assert.deepEqual(exported.steps[1].dependsOn, ['plan']);

    const n8n = {
      name: 'n8n review chain', nodes: [
        { id: 'first', name: 'Start', type: 'n8n-nodes-base.manualTrigger', parameters: {}, position: [240, 300] },
        { id: 'second', name: 'Check', type: 'n8n-nodes-base.httpRequest', parameters: { url: 'https://example.invalid' }, position: [460, 300] },
      ], connections: { Start: { main: [[{ node: 'Check', type: 'main', index: 0 }]] } },
    };
    await page.locator('#import-workflow').setInputFiles({ name: 'n8n.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(n8n)) });
    await page.waitForFunction(() => document.getElementById('workflow-name').value === 'n8n review chain');
    assert.equal(await page.locator('#workflow-name').inputValue(), 'n8n review chain');
    assert.equal(await page.locator('#draft-workflow').isDisabled(), true, 'n8n workflows are not drafted as Suite prompts');
    assert.equal(await page.locator('#publish-n8n-workflow').isDisabled(), false);
    await page.locator('#publish-n8n-workflow').click();
    posted = await page.evaluate(() => window.__posted.at(-1));
    assert.equal(posted.command, 'publishN8nWorkflow');
    assert.deepEqual(posted.workflow.connections, n8n.connections, 'n8n connections survive import');

    const unrelated = { format: 'external-flow/v1', nodes: [], edges: [] };
    await page.locator('#import-workflow').setInputFiles({ name: 'foreign.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(unrelated)) });
    await page.waitForFunction(() => document.getElementById('status').textContent.includes('another workflow format'));
    assert.match(await page.locator('#status').textContent(), /another workflow format/);

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    mobile.on('pageerror', error => errors.push(error.message));
    await mobile.setContent(html);
    await mobile.addStyleTag({ path: path.join(extensionRoot, 'media/workflow-designer.css') });
    await mobile.evaluate(() => { window.acquireVsCodeApi = () => ({ postMessage() {} }); });
    await mobile.addScriptTag({ path: path.join(extensionRoot, 'media/workflow-designer.js') });
    const width = await mobile.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }));
    assert.ok(width.content <= width.viewport, `workflow designer should not overflow a mobile-sized view: ${JSON.stringify(width)}`);
    assert.equal(errors.length, 0, errors.join('\n'));
    console.log('PASS Workflow Designer production webview: starter steps, dependency graph, revision-checked project saves/deletes, import/export, n8n connection preservation, inert editing and mobile layout.');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
