#!/usr/bin/env node
'use strict';

// Capture documentation screenshots from an isolated, installed RabbitHole
// VSIX. The script never opens the user's normal VS Code profile.
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { chromium } = require('../codingagentlib/vscode/node_modules/playwright');

const repository = path.resolve(__dirname, '..');
const defaults = {
  cli: process.env.VSCODE_CLI || '',
  electron: process.env.VSCODE_EXECUTABLE || '',
  vsix: path.join(repository, 'dist/vscode/codingagentlib-linux-x64-0.30.0.vsix'),
  output: path.join(repository, 'codingagentlib/vscode/media/playbook'),
};

function parse(argv) {
  const options = { ...defaults };
  for (let index = 0; index < argv.length; index++) {
    const token = argv[index];
    if (token === '--help' || token === '-h') {
      process.stdout.write('Usage: node scripts/capture-vscode-playbook.cjs --cli PATH --electron PATH [--vsix FILE] [--output DIR]\n');
      process.exit(0);
    }
    const key = ({ '--cli': 'cli', '--electron': 'electron', '--vsix': 'vsix', '--output': 'output' })[token];
    if (!key) throw Error(`Unknown option: ${token}`);
    if (!argv[index + 1] || argv[index + 1].startsWith('--')) throw Error(`Expected a path after ${token}.`);
    options[key] = path.resolve(argv[++index]);
  }
  for (const key of ['cli', 'electron']) {
    if (!options[key]) throw Error(`Set --${key} PATH or VSCODE_${key === 'cli' ? 'CLI' : 'EXECUTABLE'}.`);
  }
  return options;
}

async function waitFor(check, message, timeout = 30_000) {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    const value = await check();
    if (value) return value;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error(message);
}

async function waitForExitOrTimeout(editor, timeout) {
  if (editor.exitCode !== null || editor.signalCode !== null) return;
  await Promise.race([
    new Promise(resolve => editor.once('exit', resolve)),
    new Promise(resolve => setTimeout(resolve, timeout)),
  ]);
}

function signalProcessGroup(pid, signal) {
  try { process.kill(-pid, signal); return true; }
  catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

function processGroupExists(pid) {
  try { process.kill(-pid, 0); return true; }
  catch (error) {
    if (error.code === 'ESRCH') return false;
    throw error;
  }
}

async function stopEditor(editor) {
  if (!editor?.pid) return;
  if (process.platform === 'win32') {
    if (editor.exitCode === null && editor.signalCode === null) {
      const exited = new Promise(resolve => editor.once('exit', resolve));
      editor.kill('SIGTERM');
      await Promise.race([exited, new Promise(resolve => setTimeout(resolve, 3000))]);
      if (editor.exitCode === null && editor.signalCode === null) editor.kill('SIGKILL');
    }
    await waitForExitOrTimeout(editor, 1000);
    return;
  }

  signalProcessGroup(editor.pid, 'SIGTERM');
  const deadline = Date.now() + 3000;
  while (processGroupExists(editor.pid) && Date.now() < deadline) {
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  if (processGroupExists(editor.pid)) signalProcessGroup(editor.pid, 'SIGKILL');
  await waitForExitOrTimeout(editor, 1000);
}

async function removeTemporaryDirectory(directory) {
  await fs.rm(directory, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}

async function command(page, title) {
  await selectPaletteCommand(page, title);
  await waitFor(async () => !(await page.locator('.quick-input-widget').isVisible().catch(() => false)),
    `VS Code did not run the command: ${title}`, 10_000);
  await page.waitForTimeout(700);
}

async function selectPaletteCommand(page, title) {
  await page.bringToFront();
  await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+P' : 'Control+Shift+P');
  const input = page.locator('.quick-input-widget input').first();
  await input.waitFor({ state: 'visible' });
  await input.fill('>' + title);
  const result = page.locator('.quick-input-list .monaco-list-row').filter({ hasText: title }).first();
  await result.waitFor({ state: 'visible' });
  await result.click();
}

async function webview(page, selector) {
  try { return await waitFor(async () => {
    const matches = [];
    for (const frame of page.frames()) {
      try {
        if (await frame.locator(selector).count()) {
          const area = await frame.evaluate(() => innerWidth * innerHeight).catch(() => 0);
          matches.push({ frame, area });
        }
      } catch { /* A webview can be replaced while its view activates. */ }
    }
    return matches.sort((left, right) => right.area - left.area)[0]?.frame;
  }, `Could not find the RabbitHole view element ${selector}.`);
  } catch (error) {
    const diagnostics = await Promise.all(page.frames().map(async frame => ({
      url: frame.url(),
      body: (await frame.locator('body').innerText().catch(() => '')).slice(0, 400),
    })));
    await page.screenshot({ path: path.join(path.dirname(__filename), 'vscode-playbook-failure.png') }).catch(() => {});
    throw Error(`${error.message} Page: ${page.url()} ${JSON.stringify(diagnostics)}`);
  }
}

async function capture(page, output, name, selector, title) {
  await command(page, title);
  const frame = await webview(page, selector);
  await page.waitForTimeout(900);
  await captureFrameViewport(page, frame, path.join(output, name));
  process.stdout.write(`Captured ${name}\n`);
}

async function captureFrameViewport(page, frame, outputPath) {
  await frame.evaluate(() => {
    const height = `${window.innerHeight}px`;
    document.documentElement.style.height = height;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.height = height;
    document.body.style.maxHeight = height;
    document.body.style.overflow = 'hidden';
    window.scrollTo(0, 0);
  });
  await frame.locator('body').screenshot({ path: outputPath, animations: 'disabled' });
}

async function main() {
  const options = parse(process.argv.slice(2));
  await fs.access(options.cli);
  await fs.access(options.electron);
  await fs.access(options.vsix);
  await fs.mkdir(options.output, { recursive: true });
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-playbook-'));
  const workspace = path.join(temporary, 'workspace');
  const userData = path.join(temporary, 'user-data');
  const extensions = path.join(temporary, 'extensions');
  await fs.mkdir(workspace);
  const cliEntry = path.join(repository, 'codingagentlib/vscode/src/cli.cjs');
  const cliWrapper = `#!/usr/bin/env node\n'use strict';\nconst { spawnSync } = require('node:child_process');\nconst result = spawnSync(process.execPath, [${JSON.stringify(cliEntry)}, ...process.argv.slice(2)], { stdio: 'inherit' });\nif (result.error) throw result.error;\nprocess.exitCode = result.status ?? 1;\n`;
  await fs.writeFile(path.join(workspace, 'rabbithole.cjs'), cliWrapper, { mode: 0o700 });
  const environment = { ...process.env };
  for (const key of Object.keys(environment)) {
    if (/(?:^|_)(?:API_KEY|ACCESS_KEY|SECRET|TOKEN|PASSWORD|CREDENTIALS?|PRIVATE_KEY)$/i.test(key)
      || /^(?:OPENAI|ANTHROPIC|AWS|AZURE|GITHUB|GH|GITLAB|NPM|TELEGRAM|RABBITHOLE|CODINGAGENT|GOOGLE_APPLICATION)_/i.test(key)
      || /^(?:SSH_AUTH_SOCK|SSH_AGENT_PID|GPG_AGENT_INFO|KRB5CCNAME|GIT_ASKPASS|SSH_ASKPASS)$/i.test(key)) {
      delete environment[key];
    }
  }
  delete environment.ELECTRON_RUN_AS_NODE;
  delete environment.VSCODE_IPC_HOOK_CLI;
  environment.HOME = path.join(temporary, 'home');
  environment.XDG_CONFIG_HOME = path.join(environment.HOME, '.config');
  environment.XDG_DATA_HOME = path.join(environment.HOME, '.local', 'share');
  environment.XDG_CACHE_HOME = path.join(environment.HOME, '.cache');
  environment.HISTFILE = '/dev/null';
  environment.HISTSIZE = '0';

  const install = spawnSync(options.cli, [
    '--user-data-dir', userData, '--extensions-dir', extensions,
    '--install-extension', options.vsix, '--force',
  ], { env: environment, encoding: 'utf8', windowsHide: true });
  if (install.error) throw install.error;
  if (install.status !== 0) throw Error(`VS Code could not install the requested VSIX: ${install.stderr || install.stdout}`);
  process.stdout.write(`${install.stdout.trim()}\n`);

  const args = [
    '--new-window', '--skip-welcome', '--skip-release-notes', '--disable-updates',
    '--disable-telemetry', '--disable-workspace-trust', '--remote-debugging-port=0',
    `--user-data-dir=${userData}`, `--extensions-dir=${extensions}`, workspace,
  ];
  if (process.platform === 'linux') args.unshift('--no-sandbox', '--disable-gpu');
  const editor = spawn(options.electron, args, {
    env: environment, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true,
    detached: process.platform !== 'win32',
  });
  let browser;
  let processLog = '';
  const recordOutput = chunk => { processLog = (processLog + String(chunk)).slice(-30_000); };
  editor.stdout.on('data', recordOutput);
  editor.stderr.on('data', recordOutput);
  try {
    const socket = await waitFor(() => {
      const match = processLog.match(/DevTools listening on (ws:\/\/\S+)/);
      return match && match[1];
    }, 'VS Code did not expose its isolated Playwright debugging endpoint.');
    browser = await chromium.connectOverCDP(socket);
    const page = await waitFor(async () => {
      const pages = browser.contexts()[0]?.pages() || [];
      return pages.find(candidate => /workbench/.test(candidate.url()));
    }, 'The VS Code workbench did not open.');
    await page.locator('.monaco-workbench').waitFor({ state: 'visible' });
    process.stdout.write('Connected to isolated VS Code.\n');

    await capture(page, options.output, 'chat.png', '#goal', 'RabbitHole: Open Chat');
    await capture(page, options.output, 'agent-resources.png', '#resource-manager', 'RabbitHole: Open Agent Resources');
    await capture(page, options.output, 'workflow-designer.png', '#workflow-designer', 'RabbitHole: Open Workflow Designer');
    await capture(page, options.output, 'agent-profile.png', '#profile-name', 'RabbitHole: Open Agent Profile');
    await capture(page, options.output, 'rag-integrations.png', '#provider-list', 'RabbitHole: Open RAG Integrations');
    await command(page, 'RabbitHole: Open Agent Multiplexer');
    const mux = await webview(page, '#task-graph');
    await mux.locator('#toggle-fullscreen').click();
    const fullScreenMux = await webview(page, '#task-graph');
    await page.waitForTimeout(900);
    await captureFrameViewport(page, fullScreenMux, path.join(options.output, 'multiplexer.png'));
    process.stdout.write('Captured multiplexer.png\n');

    await fullScreenMux.locator('#tab-evals').click();
    const evaluations = fullScreenMux.locator('#evaluation-panel');
    await evaluations.waitFor({ state: 'visible' });
    await evaluations.getByRole('button', { name: 'New suite' }).click();
    const evaluationDialog = fullScreenMux.locator('.evaluation-editor-dialog');
    await evaluationDialog.waitFor({ state: 'visible' });
    await evaluationDialog.getByLabel('Suite name').fill('Reviewable task example');
    await evaluationDialog.getByLabel('Description').fill('Compare a reusable task prompt against a deterministic native check.');
    const evaluationCase = evaluationDialog.locator('.evaluation-case-editor').first();
    await evaluationCase.getByLabel('Case title').fill('Add a health check');
    await evaluationCase.getByLabel('Prompt for the agent').fill('Add a small health-check endpoint and explain how to verify it.');
    await evaluationCase.locator('textarea[aria-label^="Verification commands for case"]').fill(JSON.stringify([{ name: 'Tests pass', command: 'npm', args: ['test'], cwd: '.', timeout: 120000 }], null, 2));
    await evaluationDialog.getByRole('button', { name: 'Save suite' }).click();
    await evaluations.locator('.evaluation-suite-card').waitFor({ state: 'visible' });
    await page.waitForTimeout(500);
    await captureFrameViewport(page, fullScreenMux, path.join(options.output, 'agent-evaluations.png'));
    process.stdout.write('Captured agent-evaluations.png\n');

    const muxMoreTools = mux.locator('.header-more-tools > summary[aria-label="More tools"]');
    await muxMoreTools.click();
    await mux.locator('#open-factory-workflow').click();
    await waitFor(async () => page.locator('.quick-input-widget').isVisible(), 'The factory workflow picker did not open.');
    await page.screenshot({ path: path.join(options.output, 'factory-stage-picker.png'), animations: 'disabled' });
    process.stdout.write('Captured factory-stage-picker.png\n');
    await page.keyboard.press('Escape');
    await waitFor(async () => !(await page.locator('.quick-input-widget').isVisible().catch(() => false)), 'The factory workflow picker did not close.');

    await command(page, 'Terminal: Create New Terminal');
    await command(page, 'View: Toggle Primary Side Bar');
    await command(page, 'View: Toggle Maximized Panel');
    await command(page, 'View: Toggle Primary Side Bar');
    await command(page, 'View: Toggle Secondary Side Bar');
    const terminalInput = page.locator('.xterm-helper-textarea').last();
    await terminalInput.click();
    await terminalInput.pressSequentially("export PS1='rabbithole$ '");
    await terminalInput.press('Enter');
    await page.waitForTimeout(250);
    await terminalInput.pressSequentially('clear');
    await terminalInput.press('Enter');
    await page.waitForTimeout(250);
    const cliCommand = 'node ./rabbithole.cjs --help=run';
    await terminalInput.pressSequentially(cliCommand);
    await terminalInput.press('Enter');
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(options.output, 'cli-quickstart.png'), animations: 'disabled' });
    process.stdout.write('Captured cli-quickstart.png\n');

    await terminalInput.click();
    await terminalInput.pressSequentially('clear');
    await terminalInput.press('Enter');
    await terminalInput.pressSequentially('node ./rabbithole.cjs tui');
    await terminalInput.press('Enter');
    await page.waitForTimeout(1500);
    await page.screenshot({ path: path.join(options.output, 'ratatui-workbench.png'), animations: 'disabled' });
    process.stdout.write('Captured ratatui-workbench.png\n');
    await terminalInput.press('q');
    await page.waitForTimeout(500);

    await selectPaletteCommand(page, 'RabbitHole: Configure Shared Database');
    await waitFor(async () => (await page.locator('.quick-input-widget').innerText().catch(() => '')).includes('Shared database'),
      'The shared database storage picker did not open.');
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(options.output, 'shared-database-setup.png'), animations: 'disabled' });
    process.stdout.write('Captured shared-database-setup.png\n');

    for (const name of ['agent-multiplexer-board.png', 'agent-multiplexer-fleet.png', 'agent-multiplexer-attention.png']) {
      await fs.copyFile(path.join(repository, 'assets/screenshots', name), path.join(options.output, name));
      process.stdout.write(`Copied ${name}\n`);
    }
  } finally {
    await browser?.close().catch(() => {});
    await stopEditor(editor);
    await removeTemporaryDirectory(temporary);
  }
}

const running = main();
running.catch(error => { process.stderr.write(`Screenshot capture failed: ${error.message}\n`); process.exitCode = 1; });
