'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { chromium } = require('playwright');
const Profile = require('../src/agent-profile.cjs');
const { AgentProfileViewProvider } = require('../src/agent-profile-view.cjs');
const manifest = require('../package.json');
const extensionSource = fs.readFileSync(path.join(__dirname, '../src/extension.cjs'), 'utf8');

test('VS Code view contributions have a container, host registration and packaged icon', () => {
  const containers = manifest.contributes.viewsContainers.activitybar;
  const views = manifest.contributes.views;
  const viewIds = Object.values(views).flat().map(view => view.id);
  assert.equal(new Set(viewIds).size, viewIds.length, 'view IDs must be unique');

  for (const container of containers) {
    assert.ok(views[container.id]?.length, `container ${container.id} must contribute at least one view`);
    assert.ok(fs.existsSync(path.join(__dirname, '..', container.icon)), `missing Activity Bar icon ${container.icon}`);
  }

  assert.ok(views.codingagentProfile.some(view => view.id === 'codingagent.agentProfileView'));
  assert.ok(manifest.contributes.commands.some(command => command.command === 'codingagent.openAgentProfile'));
  assert.ok(manifest.activationEvents.includes('onView:codingagent.agentProfileView'));
  assert.match(extensionSource, /registerWebviewViewProvider\('codingagent\.agentProfileView'/);
  assert.match(extensionSource, /Object\.entries\(\{[\s\S]{0,8000}\bopenAgentProfile\b/);
  assert.equal(manifest.contributes.configuration.properties['codingagent.promptWorkflows'].codingagentProfile, undefined);
});

test('profile normalization strips credentials, permission grants and approval controls', () => {
  const profile = Profile.createDefault();
  profile.configuration = { settings: {
    'codingagent.model': 'team-model',
    'codingagent.endpoint': 'https://user:password@example.test/chat',
    'codingagent.apiKey': 'must-not-export',
    'codingagent.headers': { Authorization: 'Bearer hidden', 'X-Api-Key': 'hidden' },
    'codingagent.allowEdits': true,
    'codingagent.allowCommands': true,
    'codingagent.allowedCommands': ['bash'],
    'codingagent.commandReview': 'off',
    unrelated: 'ignored',
  } };

  const normalized = Profile.normalizeProfile(profile);
  assert.deepEqual(normalized.configuration.settings, { 'codingagent.model': 'team-model' });
});

test('profile resource references are not capped at twenty per category', () => {
  const profile = Profile.createDefault();
  profile.resources.tools = Array.from({ length: 69 }, (_, index) => `tool-${index + 1}`);
  const normalized = Profile.normalizeProfile(profile);
  assert.equal(normalized.resources.tools.length, 69);
});

test('captured configuration uses the extension manifest and filters nested secrets', () => {
  const values = {
    model: 'reviewer-model',
    apiKey: 'secret',
    headers: { Authorization: 'Bearer secret' },
    allowEdits: true,
    allowCommands: true,
    allowedCommands: ['bash'],
    commandReview: 'off',
    'research.rag.apiKey': 'nested-secret',
  };
  const captured = Profile.captureConfiguration({
    workspace: { getConfiguration: () => ({ get: key => values[key] }) },
  }, { extension: { packageJSON: manifest } });

  assert.deepEqual(captured, { 'codingagent.model': 'reviewer-model' });
});

test('included settings resolve to declared scopes and reject unknown or privileged keys', () => {
  const profile = Profile.normalizeProfile({
    ...Profile.createDefault(),
    configuration: { settings: {
      'codingagent.model': 'local-model',
      'codingagent.allowEdits': true,
      'codingagent.unknown': 'ignored',
    } },
  });

  assert.deepEqual(Profile.applyableSettings(profile, { extension: { packageJSON: manifest } }), [
    { key: 'codingagent.model', value: 'local-model', scope: 'machine' },
  ]);
});

test('profile view serves a nonce-protected editor and refreshes after actions', async () => {
  const posted = [];
  let receiveMessage;
  let refreshes = 0;
  const vscode = { Uri: { joinPath: (_base, ...parts) => ({ fsPath: path.join(...parts) }) } };
  const context = { extensionUri: { fsPath: '/extension' } };
  const provider = new AgentProfileViewProvider({
    context,
    vscode,
    getState: async () => { refreshes++; return { profile: Profile.createDefault() }; },
    onMessage: async message => message.command === 'captureConfiguration' ? { settings: { 'codingagent.model': 'test' } } : { ok: true },
  });
  const view = {
    webview: {
      cspSource: 'vscode-webview://test',
      options: null,
      asWebviewUri: uri => uri.fsPath,
      postMessage: message => { posted.push(message); return Promise.resolve(true); },
      onDidReceiveMessage: handler => { receiveMessage = handler; return { dispose() {} }; },
    },
    onDidDispose() {},
  };

  provider.resolveWebviewView(view);
  assert.match(view.webview.html, /default-src 'none'/);
  assert.match(view.webview.html, /nonce-[A-Za-z0-9+/=]+/);
  assert.match(view.webview.html, /agent-profile\.js/);
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(posted.some(message => message.kind === 'state'));

  await receiveMessage({ command: 'captureConfiguration' });
  assert.ok(posted.some(message => message.kind === 'actionComplete' && message.result.settings['codingagent.model'] === 'test'));
  assert.equal(refreshes, 1, 'configuration capture leaves the editor draft intact');

  await receiveMessage({ command: 'saveProfile' });
  assert.equal(refreshes, 2, 'successful profile actions refresh the active state');
});

test('production profile editor preserves pending edits across structural actions and fits mobile width', async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || chromium.executablePath(), args: ['--no-sandbox'] });
  try {
    const extensionRoot = path.resolve(__dirname, '..');
    const provider = new AgentProfileViewProvider({
      context: { extensionUri: { fsPath: extensionRoot } },
      vscode: { Uri: { joinPath: (base, ...parts) => ({ fsPath: path.join(base.fsPath, ...parts) }) } },
      onMessage: async () => ({}),
      getState: async () => ({}),
    });
    const webview = { cspSource: 'vscode-webview://fixture', asWebviewUri: uri => `vscode-resource:${uri.fsPath}` };
    const html = provider.html(webview)
      .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/i, '')
      .replace(/<link rel="stylesheet"[^>]*>/i, '')
      .replace(/<script nonce="[^"]*" src="[^"]*"><\/script>/i, '');
    const page = await browser.newPage({ viewport: { width: 1180, height: 900 } });
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.setContent(html);
    await page.addStyleTag({ path: path.join(extensionRoot, 'media/agent-profile.css') });
    await page.evaluate(() => {
      window.__posted = [];
      window.acquireVsCodeApi = () => ({ postMessage: message => window.__posted.push(message) });
    });
    await page.addScriptTag({ path: path.join(extensionRoot, 'media/agent-profile.js') });
    const initial = Profile.createDefault();
    initial.configuration = { settings: { 'codingagent.model': 'safe-model' } };
    await page.evaluate(profile => window.dispatchEvent(new MessageEvent('message', { data: {
      kind: 'state', state: { profile, sourcePath: '/workspace/profile.json', active: true, resourceCatalog: { skills: [], workflows: [], agents: [], tools: [] } },
    } })), initial);

    await page.locator('#profile-name').fill('Edited profile');
    await page.locator('#stages [data-key="name"]').first().fill('Specify carefully');
    await page.locator('#add-term').click();
    assert.equal(await page.locator('#profile-name').inputValue(), 'Edited profile');
    assert.equal(await page.locator('#stages [data-key="name"]').first().inputValue(), 'Specify carefully');

    await page.locator('#terms [data-key="preferred"]').last().fill('reviewable outcome');
    await page.locator('#workflow-description').fill('Keep the human acceptance evidence visible.');
    await page.locator('#add-stage').click();
    assert.equal(await page.locator('#terms [data-key="preferred"]').last().inputValue(), 'reviewable outcome');
    assert.equal(await page.locator('#workflow-description').inputValue(), 'Keep the human acceptance evidence visible.');

    await page.locator('#stages [data-key="intent"]').first().fill('Preserve the current scope.');
    await page.locator('#stages .card').last().getByRole('button', { name: 'Remove' }).click();
    assert.equal(await page.locator('#stages .card').count(), initial.workflow.stages.length);
    assert.equal(await page.locator('#stages [data-key="intent"]').first().inputValue(), 'Preserve the current scope.');
    assert.equal(await page.locator('#profile-description').inputValue(), initial.description);

    await page.locator('#profile-description').fill('Description edited before settings removal.');
    await page.locator('#remove-config').click();
    assert.equal(await page.locator('#profile-description').inputValue(), 'Description edited before settings removal.');
    assert.equal(await page.locator('#apply-config').isVisible(), false);

    await page.locator('#capture-config').click();
    assert.equal(await page.evaluate(() => window.__posted.at(-1)?.command), 'captureConfiguration');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: {
      kind: 'actionComplete', command: 'captureConfiguration', result: { settings: { 'codingagent.model': 'captured-model' } },
    } })));
    assert.equal(await page.locator('#profile-description').inputValue(), 'Description edited before settings removal.');
    assert.match(await page.locator('#config-summary').textContent(), /1 non-secret settings/);

    await page.setViewportSize({ width: 390, height: 844 });
    const dimensions = await page.evaluate(() => ({ viewport: innerWidth, content: document.documentElement.scrollWidth }));
    assert.ok(dimensions.content <= dimensions.viewport, `Agent Profile should fit a mobile-width view: ${JSON.stringify(dimensions)}`);
    assert.equal(errors.length, 0, errors.join('\n'));
  } finally {
    await browser.close();
  }
});
