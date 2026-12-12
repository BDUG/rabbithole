#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { MultiplexerViewProvider } = require('../../codingagentlib/vscode/src/multiplexer-view.cjs');
const Provenance = require('../../codingagentlib/vscode/scripts/release-provenance.cjs');
const { chromium } = require(require.resolve('playwright', { paths: [path.resolve(__dirname, '../../codingagentlib/vscode')] }));

function parseArgs(argv) {
  if (argv.length !== 2 || argv[0] !== '--output' || !argv[1]) {
    throw Error('Use node scripts/qualification/software-factory-webview-probe.cjs --output specs/evidence/REPORT.json.');
  }
  return path.resolve(argv[1]);
}

async function writeReport(output, report) {
  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
}

async function main() {
  const output = parseArgs(process.argv.slice(2));
  const extensionRoot = path.resolve(__dirname, '../../codingagentlib/vscode');
  const browserPath = process.env.CHROMIUM_PATH || chromium.executablePath();
  const report = {
    format: 'rabbithole/software-factory-webview-probe/v1',
    observedAt: new Date().toISOString(),
    command: 'node scripts/qualification/software-factory-webview-probe.cjs --output ' + path.relative(process.cwd(), output).split(path.sep).join('/'),
    source: {
      extension: await Provenance.sourceIdentity(),
      probeScript: { path: path.relative(process.cwd(), __filename).split(path.sep).join('/'), sha256: crypto.createHash('sha256').update(await fs.readFile(__filename)).digest('hex') },
    },
    environment: { platform: process.platform, arch: process.arch, node: process.version, browser: browserPath },
    status: 'failed',
    checks: [],
    limitations: [
      'This verifies the production Multiplexer webview markup and client entrypoint in Chromium; it does not qualify the installed VS Code extension host or any factory backend stage.',
      'The test sends no provider, GitHub or external network requests.',
    ],
  };
  let browser;
  try {
    browser = await chromium.launch({ executablePath: browserPath, args: ['--no-sandbox'] });
    report.environment.browserVersion = browser.version();
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    const pageErrors = [];
    page.on('pageerror', error => pageErrors.push(error.message));
    const provider = new MultiplexerViewProvider({
      vscode: { Uri: { joinPath: (base, ...parts) => ({ fsPath: path.join(base.fsPath, ...parts) }) } },
      context: { extensionUri: { fsPath: extensionRoot } },
      getWorkspaceRoot: () => '',
      getModelChoices: () => [],
    });
    const webview = { cspSource: 'vscode-webview://fixture', asWebviewUri: uri => `vscode-resource:${uri.fsPath}` };
    const html = provider.html(webview)
      .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/i, '')
      .replace(/<link rel="stylesheet"[^>]*>/i, '')
      .replace(/<script nonce="[^"]*" src="[^"]*"><\/script>/i, '');
    await page.setContent(html);
    await page.addStyleTag({ path: path.join(extensionRoot, 'media/multiplexer.css') });
    await page.evaluate(() => {
      window.__posted = [];
      window.acquireVsCodeApi = () => ({
        postMessage: message => window.__posted.push(message),
        getState: () => undefined,
        setState: () => {},
      });
    });
    await page.addScriptTag({ path: path.join(extensionRoot, 'media/multiplexer.js') });
    assert.equal(await page.evaluate(() => window.__posted[0]?.command), 'ready');
    report.checks.push({ name: 'production webview initializes through the VS Code message bridge', status: 'passed' });

    await page.locator('.header-more-tools > summary').click();
    const button = page.locator('#open-factory-workflow');
    assert.equal(await button.innerText(), 'Spec-to-PR factory');
    assert.match(await button.getAttribute('title'), /run-level stages require a local board/);
    assert.equal(await button.isVisible(), true);
    report.checks.push({ name: 'factory action is discoverable in the production More tools menu', status: 'passed' });

    await button.click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'openFactoryWorkflow' });
    assert.equal(await button.isDisabled(), true);
    assert.equal(await button.innerText(), 'Opening factory…');
    report.checks.push({ name: 'factory action posts the host command and prevents duplicate launch', status: 'passed' });

    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'factoryWorkflowSettled' } })));
    assert.equal(await button.isDisabled(), false);
    assert.equal(await button.innerText(), 'Spec-to-PR factory');
    assert.deepEqual(pageErrors, []);
    report.checks.push({ name: 'host settlement restores the factory action without webview errors', status: 'passed' });
    report.status = 'passed';
  } catch (error) {
    report.error = String(error.message || error).slice(0, 1200);
  } finally {
    await browser?.close().catch(() => {});
  }
  await writeReport(output, report);
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (report.status !== 'passed') process.exitCode = 1;
}

main().catch(error => {
  process.stderr.write('software-factory webview probe: ' + String(error.message || error) + '\n');
  process.exitCode = 1;
});
