'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { ResourceManagerViewProvider } = require('../src/resource-manager-view.cjs');

(async () => {
  const executablePath = process.env.CHROMIUM_PATH || '/usr/bin/google-chrome';
  const browser = await chromium.launch({ executablePath, args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    const extensionRoot = path.resolve(__dirname, '..');
    const provider = new ResourceManagerViewProvider({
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
    await page.setContent(html);
    await page.addStyleTag({ path: path.join(extensionRoot, 'media/resource-manager.css') });
    await page.evaluate(() => {
      window.__posted = [];
      window.acquireVsCodeApi = () => ({ postMessage: message => window.__posted.push(message) });
    });
    await page.addScriptTag({ path: path.join(extensionRoot, 'media/resource-manager.js') });
    assert.deepEqual(await page.evaluate(() => window.__posted[0]), { command: 'listResources' });

    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: {
      kind: 'state',
      state: {
        catalog: {
          skills: [{ category: 'skills', id: 'api-audit', title: 'API audit', description: 'Check the public API', content: 'Inspect auth boundaries', source: 'global' }],
          agents: [{ category: 'agents', id: 'release-planner', title: 'Release planner', description: 'Plan a safe release', content: 'Coordinate owners', source: 'global' }],
          workflows: [{ category: 'workflows', id: 'api-audit-flow', title: 'API audit flow', description: 'Check changes before release', content: '{"steps":[]}', source: 'global' }],
          tools: [{ category: 'tools', id: 'read_file', title: 'Read file', description: 'Inspect workspace files', content: 'Reads bounded source text', source: 'native', globallyDisabled: false }],
        },
        sources: [{ id: 'registry', category: 'mcp', title: 'Official MCP Registry', url: 'https://registry.modelcontextprotocol.io/v0.1/servers' }],
        mcpConnections: [{ id: 'local-tools', name: 'Local tools', engine: 'stdio', transport: 'stdio', enabled: true, toolNames: ['inspect'] }],
        ontology: { format: 'codingagentlib/agent-ontology-v1', version: 1, terms: [
          { id: 'operations', preferred: 'Operations', aliases: ['Ops'], definition: 'Service operations.' },
          { id: 'incident', preferred: 'Incident', aliases: ['outage'], definition: 'Unexpected service disruption.', parentId: 'operations' },
        ] },
      },
    } })));

    assert.equal(await page.locator('#tab-all').getAttribute('aria-selected'), 'true', 'the unified catalogue is the first view');
    assert.deepEqual(await page.locator('#tabs [role="tab"]').allTextContents(), [
      'All · 4', 'Skills · 1', 'Agents · 1', 'Workflows · 1', 'MCP servers · 1', 'Sources · 1', 'Tools · 1',
    ]);
    assert.equal(await page.locator('#items article.card').count(), 4);
    assert.deepEqual(await page.locator('#items .category').allTextContents(), ['Skill', 'Agent', 'Workflow', 'Tool']);
    assert.equal(await page.locator('#new-skill').isVisible(), true);
    assert.equal(await page.locator('#new-agent').isVisible(), true);
    assert.equal(await page.locator('#new-workflow').isVisible(), true);
    assert.equal(await page.locator('#connect-mcp').isVisible(), true, 'the unified catalogue exposes explicit MCP connection setup');
    assert.equal(await page.locator('#ontology-canvas .ontology-node').count(), 2);
    assert.equal(await page.locator('#ontology-canvas').evaluate(node => node.classList.contains('is-list')), false, 'mind map mode is the default');
    assert.equal(await page.locator('#ontology-canvas .ontology-links .ontology-link').count(), 2, 'mind map mode draws connections between concepts');
    await page.locator('#ontology-canvas .ontology-node').filter({ hasText: 'Incident' }).click();
    await page.locator('#ontology-aliases').fill('outage, service outage');
    await page.locator('#ontology-apply').click();
    assert.match(await page.locator('#ontology-canvas .ontology-node').filter({ hasText: 'Incident' }).textContent(), /service outage/);
    await page.locator('#ontology-save').click();
    const savedOntology = await page.evaluate(() => window.__posted.at(-1));
    assert.equal(savedOntology.command, 'saveResourceOntology');
    assert.equal(savedOntology.ontology.terms.find(term => term.id === 'incident').parentId, 'operations');
    await page.locator('#ontology-mode').selectOption('list');
    assert.equal(await page.locator('#ontology-canvas').evaluate(node => node.classList.contains('is-list')), true, 'list mode presents concepts in a vertical editor');
    if (process.env.RESOURCE_MANAGER_SCREENSHOT) {
      await page.addStyleTag({ content: ':root{color-scheme:dark;--vscode-editor-background:#1e1e1e;--vscode-sideBar-background:#252526;--vscode-foreground:#d4d4d4;--vscode-descriptionForeground:#9d9d9d;--vscode-panel-border:#454545;--vscode-focusBorder:#007fd4;--vscode-button-background:#0e639c;--vscode-button-foreground:#fff;--vscode-button-secondaryBackground:#3a3d41;--vscode-button-secondaryForeground:#ddd;--vscode-input-background:#3c3c3c;--vscode-input-foreground:#f0f0f0;--vscode-input-border:#666;--vscode-textCodeBlock-background:#292929}body{font-family:Arial,sans-serif}' });
      await page.screenshot({ path: process.env.RESOURCE_MANAGER_SCREENSHOT, fullPage: true });
    }

    await page.locator('#filter').fill('api audit');
    assert.equal(await page.locator('#items article.card').count(), 2, 'one search spans resource categories');
    assert.deepEqual(await page.locator('#items .category').allTextContents(), ['Skill', 'Workflow']);
    await page.locator('#filter').fill('no-such-resource');
    assert.equal(await page.locator('#items article.card').count(), 0);
    assert.equal(await page.locator('#items .empty').textContent(), 'No matching resources.');

    await page.locator('#filter').fill('');
    await page.locator('#connect-mcp').click();
    assert.equal((await page.evaluate(() => window.__posted.at(-1)?.command)), 'connectMcpServer');
    await page.locator('#items article.card').filter({ hasText: 'Read file' }).getByRole('button', { name: 'Global availability for Read file' }).click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), {
      command: 'toggleResource', category: 'tools', id: 'read_file', source: 'native', enabled: false, scope: undefined,
    });

    await page.locator('#new-skill').click();
    assert.equal(await page.locator('#tab-skills').getAttribute('aria-selected'), 'true', 'create actions route to their category editor');
    assert.equal(await page.locator('#items .editor').count(), 1);
    await page.locator('#tab-all').click();
    assert.equal(await page.locator('#items .editor').count(), 1, 'the unified catalogue keeps a new cross-category draft visible');
    await page.locator('#tabs').press('ArrowRight');
    assert.equal(await page.locator('#tab-skills').getAttribute('aria-selected'), 'true', 'arrow navigation moves through the category tabs');
    assert.equal(errors.length, 0, errors.join('\n'));

    const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    mobile.on('pageerror', error => errors.push(error.message));
    await mobile.setContent(html);
    await mobile.addStyleTag({ path: path.join(extensionRoot, 'media/resource-manager.css') });
    await mobile.evaluate(() => {
      window.__posted = [];
      window.acquireVsCodeApi = () => ({ postMessage: message => window.__posted.push(message) });
    });
    await mobile.addScriptTag({ path: path.join(extensionRoot, 'media/resource-manager.js') });
    await mobile.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: {
      kind: 'state', state: { catalog: { skills: [], agents: [], workflows: [], tools: [] }, sources: [], mcpConnections: [] },
    } })));
    const mobileWidth = await mobile.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }));
    assert.ok(mobileWidth.content <= mobileWidth.viewport, `Agent Resources should not overflow horizontally on touch screens: ${JSON.stringify(mobileWidth)}`);
    const touchHeights = await mobile.locator('#filter,#new-skill,#new-agent,#new-workflow,#connect-mcp,#tab-all,#tab-skills').evaluateAll(nodes => nodes.map(node => ({ id: node.id, height: node.getBoundingClientRect().height })));
    assert.ok(touchHeights.every(item => item.height >= 40), `visible mobile controls should have 40px touch targets: ${JSON.stringify(touchHeights)}`);
    assert.equal(errors.length, 0, errors.join('\n'));
    console.log('PASS Agent Resources production webview: unified cross-category search, live category counts, scoped actions, create routing, keyboard tabs, responsive layout and 40px touch targets.');
  } finally {
    await browser.close();
  }
})().catch(error => { console.error(error); process.exitCode = 1; });
