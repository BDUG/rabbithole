'use strict';
// Optional real installed-VSIX test. Playwright drives a disposable Electron
// window, including real custom approval dialogs; no VS Code API is mocked.
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const http = require('node:http');
const {spawn, spawnSync} = require('node:child_process');
const {chromium} = require('playwright');
const Provenance = require('../scripts/release-provenance.cjs');

async function waitFor(check, message, timeout = 30000) {
  const end = Date.now() + timeout;
  while (Date.now() < end) {const value = await check(); if (value) return value; await new Promise(r => setTimeout(r, 100));}
  throw Error(message);
}
async function panel(page) {
  return waitFor(async () => {
    for (const frame of page.frames()) {
      try {
        if (!(await frame.locator('#goal').count()) || !(await frame.frameElement().then(element => element.isVisible()))) continue;
        const title = await frame.locator('#mode-pill').getAttribute('title');
        const workspace = (await frame.locator('#workspace').textContent() || '').trim();
        if (title && title !== 'Switch to read-only Plan mode' && workspace && workspace !== 'RabbitHole') return frame;
      } catch {}
    }
  }, 'RabbitHole webview did not finish its initial state');
}
async function multiplexerFrame(page) {
  return waitFor(async () => {
    for (const frame of page.frames()) {try {if (await frame.locator('#task-graph').count() && await frame.frameElement().then(element => element.isVisible())) return frame;} catch {}}
  }, 'Agent Multiplexer webview did not open');
}
async function command(page, title) {
  await page.bringToFront();
  const shortcut = page.getByText('Show All Commands', {exact: true});
  if (await shortcut.isVisible().catch(() => false)) await shortcut.click();
  else await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Shift+P' : 'Control+Shift+P');
  const input = page.locator('.quick-input-widget input').first();
  await input.fill('>' + title); await page.keyboard.press('Enter');
  await waitFor(async () => !await input.isVisible().catch(() => false), `Command palette did not close after ${title}`, 10000);
}
async function approval(page, accept) {
  const button = page.getByRole('button', {name: accept ? 'Start run' : 'Cancel', exact: true});
  await button.waitFor({state: 'visible'}); await button.click();
}
async function status(frame, expected) {
  try {
    await waitFor(async () => !(await frame.locator('#start').isDisabled()) &&
      (await frame.locator('#status').textContent()).includes(expected), 'run completion controls not ready', 30000);
  } catch {
    const state = await frame.evaluate(() => ({
      status: document.querySelector('#status')?.textContent?.trim(),
      startDisabled: document.querySelector('#start')?.disabled,
      spinnerHidden: document.querySelector('#spinner')?.hidden,
      stopDisabled: document.querySelector('#stop')?.disabled,
      pauseDisabled: document.querySelector('#pause')?.disabled,
    }));
    throw Error(`Run did not finish with status ${expected}; observed ${JSON.stringify(state)}`);
  }
}
async function openDisclosure(frame, selector) {
  const disclosure = frame.locator(selector);
  if (!(await disclosure.evaluate(node => node.open))) await disclosure.locator('summary').first().click();
}
async function openQuickTask(frame) {
  const quickTask = frame.locator('#guided-setup');
  await quickTask.scrollIntoViewIfNeeded();
  await quickTask.click();
  await frame.locator('#quick-title').waitFor({state: 'visible'});
}
async function openTaskEditor(frame, title) {
  const card = frame.locator('.kanban-task').filter({hasText: title});
  await waitFor(() => card.count().then(count => count === 1), `Task card was not rendered: ${title}`);
  await card.getByRole('button', {name: `Edit task configuration for ${title}`, exact: true}).click();
  await openDisclosure(frame, '#task-advanced-meta');
  const agent = frame.locator('#task-config-dialog[open] #agent');
  await agent.scrollIntoViewIfNeeded();
  await agent.waitFor({state: 'visible'});
}

async function closeTaskEditor(frame) {
  const dialog = frame.locator('#task-config-dialog[open]');
  await dialog.getByRole('button', {name: 'Close task configuration'}).click();
  await dialog.waitFor({state: 'hidden'});
}

async function chooseFactoryFile(page, title, absolutePath) {
  const field = page.getByRole('textbox', {name: `Folder path - ${title}`, exact: true});
  await field.waitFor({state: 'visible', timeout: 15000});
  const picker = page.locator('.quick-input-widget').filter({has: field});
  const ok = picker.getByRole('button', {name: 'OK', exact: true});
  await field.fill(absolutePath);
  await ok.waitFor({state: 'visible', timeout: 10000});
  // Click the current picker directly. Pressing Enter can leak into the next
  // VS Code dialog when the extension opens it immediately after selection.
  await ok.click();
  await waitFor(async () => !(await field.isVisible().catch(() => false)), `Factory file picker did not close for ${title}`, 10000);
}

async function approveFactoryPrompt(page, buttonName = 'Continue') {
  const button = page.getByRole('button', {name: buttonName, exact: true});
  await button.waitFor({state: 'visible', timeout: 30000});
  await button.click();
}

async function openFactoryWorkflow(page, mux, choice) {
  const action = mux.locator('#open-factory-workflow');
  await waitFor(async () => await action.isEnabled() && (await action.textContent()).trim() === 'Spec-to-PR factory',
    'Installed factory action did not settle before opening the next workflow');
  const tools = mux.locator('.header-more-tools');
  if (!(await tools.evaluate(node => node.open))) await tools.locator('summary[aria-label="More tools"]').click();
  await action.click();
  await page.getByText(choice, {exact: true}).click();
}

async function openFactoryStage(page, mux, stage) {
  await openFactoryWorkflow(page, mux, 'Continue a run-level pipeline');
  await page.getByText(stage, {exact: true}).click();
}

exports.run = async config => {
  if (!config.executable || !config.cli) throw Error('Set VSCODE_EXECUTABLE (Electron) and VSCODE_CLI (code launcher).');
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'installed-rabbithole-'));
  const workspace = path.join(temporary, 'workspace'), profile = path.join(temporary, 'profile'), extensions = path.join(temporary, 'extensions');
  const checks = []; let calls = 0, browserModelCalls = 0, factoryPlanningCalls = 0, factoryTaskCalls = 0, factoryReviewCalls = 0, child, browser, page, server, browserFixtureServer, browserResultObserved = false, browserTaskId = '', processLog = '', factoryEvidence = null;
  const script = "require('node:assert/strict').equal(require('./source.js').add(2,3),5)";
  const environment = {...process.env}; delete environment.ELECTRON_RUN_AS_NODE; delete environment.VSCODE_IPC_HOOK_CLI;
  // Keep Electron/Snap configuration and shared storage inside this disposable
  // test root instead of the user's normal home directory.
  environment.HOME = path.join(temporary, 'home');
  environment.XDG_CONFIG_HOME = path.join(environment.HOME, '.config');
  environment.XDG_DATA_HOME = path.join(environment.HOME, '.local', 'share');
  environment.XDG_CACHE_HOME = path.join(environment.HOME, '.cache');
  environment.PLAYWRIGHT_BROWSERS_PATH ||= path.join(os.homedir(), '.cache', 'ms-playwright');
  const record = name => {checks.push({name, passed: true}); console.log('PASS installed VSIX: ' + name);};
  const stopEditor = async () => {
    await browser?.close().catch(() => {}); browser = null;
    if (child && child.exitCode === null && child.signalCode === null) {
      const exit = new Promise(resolve => child.once('exit', resolve)); child.kill('SIGTERM');
      const timer = setTimeout(() => child.kill('SIGKILL'), 5000); await exit; clearTimeout(timer);
    }
  };
  const startEditor = async () => {
    child = spawn(config.executable, ['--new-window', '--no-sandbox', '--disable-gpu', '--skip-welcome', '--skip-release-notes',
      '--disable-workspace-trust', '--disable-updates', '--disable-telemetry', '--remote-debugging-port=0',
      '--user-data-dir=' + profile, '--extensions-dir=' + extensions, workspace], {env: environment, stdio: ['ignore', 'pipe', 'pipe']});
    let socket;
    const capture = data => {processLog = (processLog + data).slice(-20000); const match = String(data).match(/DevTools listening on (ws:\/\/\S+)/); if (match) socket = match[1];};
    child.stdout.on('data', capture); child.stderr.on('data', capture);
    await waitFor(() => socket, 'Editor did not expose its test-only debugging endpoint');
    browser = await chromium.connectOverCDP(socket);
    page = await waitFor(() => browser.contexts()[0]?.pages().find(p => /workbench/.test(p.url())), 'Editor workbench missing');
    await page.waitForLoadState('domcontentloaded');
    await page.locator('.monaco-workbench').waitFor({state: 'visible'});
    await command(page, 'RabbitHole: Open Chat');
    return panel(page);
  };
  let result, source, artifact;
  try {
    source = await Provenance.sourceIdentity();
    artifact = await Provenance.artifactIdentity(config.vsix);
    const harnessSha256 = crypto.createHash('sha256').update(await fs.readFile(__filename)).digest('hex');
    await fs.mkdir(workspace); await fs.mkdir(environment.HOME, {recursive: true}); await fs.mkdir(path.join(profile, 'User'), {recursive: true});
    await fs.mkdir(path.join(workspace, '.agents', 'skills', 'installed-audit'), {recursive: true});
    await fs.writeFile(path.join(workspace, '.agents', 'skills', 'installed-audit', 'SKILL.md'), '---\nname: installed-audit\ndescription: Installed multiplexer qualification fixture\n---\nRead current files and report observed evidence.\n');
    await fs.writeFile(path.join(workspace, 'source.js'), 'exports.add = (a,b) => a-b;\n');
    await fs.writeFile(path.join(workspace, 'reference.txt'), 'A'.repeat(12000) + 'B'.repeat(12000) + 'C'.repeat(12000));
    const factorySpec = '# Installed VS Code factory fixture\n\n## Acceptance criteria\n- Create `factory-output.txt` containing exactly `Factory output.` followed by a newline.\n';
    const factoryPolicy = {
      format: 'rabbithole/software-factory-policy/v1', name: 'Installed editor fixture policy', baseBranch: 'main', githubRepository: 'fixture/installed-ui',
      requiredChecks: [{name: 'Factory output', command: 'node', args: ['tools/check-factory-output.cjs'], cwd: '.', timeout: 15000}],
      protectedPaths: [], deniedPaths: [], limits: {maxTasks: 2, maxRunSeconds: 120, maxModelCalls: 20},
      permissions: {edits: true, commands: false, nativeTools: ['read_file', 'write_file']}, independentReviewRequired: true,
    };
    await fs.mkdir(path.join(workspace, '.github'), {recursive: true});
    await fs.mkdir(path.join(workspace, 'docs'), {recursive: true});
    await fs.mkdir(path.join(workspace, 'tools'), {recursive: true});
    await fs.writeFile(path.join(workspace, 'FACTORY-SPEC.md'), factorySpec);
    await fs.writeFile(path.join(workspace, '.github', 'software-factory-policy.json'), JSON.stringify(factoryPolicy, null, 2) + '\n');
    await fs.writeFile(path.join(workspace, 'tools', 'check-factory-output.cjs'), "const fs=require('node:fs');if(fs.readFileSync('factory-output.txt','utf8')!=='Factory output.\\n')process.exit(1);\n");
    const gitEnvironment = {...environment, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: os.devNull, GIT_TERMINAL_PROMPT: '0'};
    const git = (cwd, args) => {
      const result = spawnSync('git', args, {cwd, env: gitEnvironment, encoding: 'utf8'});
      assert.equal(result.status, 0, `git ${args.join(' ')} failed: ${result.stderr || result.stdout}`);
      return String(result.stdout || '').trim();
    };
    git(workspace, ['init', '-q', '--initial-branch=main']);
    git(workspace, ['config', 'user.name', 'Installed Factory Fixture']);
    git(workspace, ['config', 'user.email', 'installed-factory@example.invalid']);
    git(workspace, ['add', '.']);
    git(workspace, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Create installed editor factory fixture']);
    await fs.appendFile(path.join(workspace, '.git', 'info', 'exclude'), '\n/.codingagentlib/\n');
    let gitFixture = null;
    if (process.platform === 'linux') {
      const bareOrigin = path.join(temporary, 'factory-origin.git'), fixtureBin = path.join(temporary, 'fixture-bin'), githubState = path.join(temporary, 'fixture-github-pr.json');
      await fs.mkdir(fixtureBin, {recursive: true});
      git(temporary, ['init', '-q', '--bare', '--initial-branch=main', bareOrigin]);
      git(workspace, ['push', '-q', bareOrigin, 'main']);
      git(workspace, ['remote', 'add', 'origin', 'https://github.com/fixture/installed-ui.git']);
      git(bareOrigin, ['symbolic-ref', 'HEAD', 'refs/heads/main']);
      const rewrittenOrigin = `url.file://${bareOrigin}.insteadOf=https://github.com/fixture/installed-ui.git`;
      const gitShim = `#!/bin/sh\ncase " $* " in *" config --includes --name-only --get-regexp "*) exec /usr/bin/git "$@" ;; esac\ncase " $* " in *" remote get-url "*) exec /usr/bin/git "$@" ;; esac\nexec /usr/bin/git -c '${rewrittenOrigin}' "$@"\n`;
      const ghShim = `#!/usr/bin/env node\nconst fs=require('node:fs');const {execFileSync}=require('node:child_process');const args=process.argv.slice(2);const state=${JSON.stringify(githubState)};\n` +
        `if(args[0]==='auth'&&args[1]==='status')process.exit(0);\n` +
        `if(args[0]==='pr'&&args[1]==='list'){let item=null;try{item=JSON.parse(fs.readFileSync(state,'utf8'));}catch{};const head=args[args.indexOf('--head')+1],base=args[args.indexOf('--base')+1];console.log(JSON.stringify(item&&item.head===head&&item.base===base?[item]:[]));process.exit(0);}\n` +
        `if(args[0]==='pr'&&args[1]==='create'){const head=args[args.indexOf('--head')+1],base=args[args.indexOf('--base')+1],line=execFileSync('git',['ls-remote','--heads','origin','refs/heads/'+head],{encoding:'utf8'}).trim();const sha=(line.split(/\\s+/)[0]||'');if(!sha){console.error('fixture branch not found');process.exit(2);}const item={number:731,url:'https://github.com/fixture/installed-ui/pull/731',isDraft:true,state:'OPEN',headRefOid:sha,baseRefName:base,head,base,createAttempts:1};fs.writeFileSync(state,JSON.stringify(item));console.error('fixture simulated an ambiguous create response after recording the draft PR');process.exit(1);}\n` +
        `console.error('unsupported fixture gh command: '+args.join(' '));process.exit(2);\n`;
      const realGit = await fs.realpath('/usr/bin/git');
      await fs.writeFile(path.join(fixtureBin, 'git'), gitShim.replaceAll('/usr/bin/git', realGit), {mode: 0o755});
      await fs.writeFile(path.join(fixtureBin, 'gh'), ghShim, {mode: 0o755});
      environment.PATH = fixtureBin + path.delimiter + environment.PATH;
      gitEnvironment.PATH = environment.PATH;
      gitFixture = {bareOrigin, githubState};
    }
    server = http.createServer(async (request, response) => {
      try {
        if (request.method === 'GET' && request.url === '/api/health') {
          response.writeHead(200, {'Content-Type': 'application/json'});
          response.end(JSON.stringify({modelProfiles: [{id: 'installed-profile-revision', profileId: 'installed-profile', name: 'Installed fixture', modalities: ['text'], enabled: true}], activeProfileId: 'installed-profile'}));
          return;
        }
        let raw = ''; for await (const chunk of request) raw += chunk;
        const body = JSON.parse(raw), promptText = (body.messages || []).map(message => typeof message.content === 'string'
          ? message.content : Array.isArray(message.content) ? message.content.map(part => part.text || '').join('\n') : '').join('\n');
        const sendCompletion = value => {
          calls++;
          response.writeHead(200, {'Content-Type': 'application/json'});
          response.end(JSON.stringify({choices: [{message: {role: 'assistant', content: JSON.stringify(value)}, finish_reason: 'stop'}], usage: {prompt_tokens: 10, completion_tokens: 5}}));
        };
        if (promptText.includes('Create a reviewable software-factory task DAG')) {
          factoryPlanningCalls++;
          sendCompletion({title: 'Create the specified factory output', tasks: [{title: 'Write factory output', goal: 'Create factory-output.txt containing exactly Factory output. followed by a newline.', rationale: 'This file directly satisfies the sole acceptance criterion.', dependsOnIndexes: [], edits: true, commands: false, tools: ['read_file', 'write_file']}], coverage: [{criterion: 1, taskIndexes: [0], checks: ['Factory output'], rationale: 'The task writes the required file and the named check reads it back and compares its exact contents.'}], unresolvedQuestions: [], assumptions: []});
          return;
        }
        if (promptText.includes('Audit this proposed software-factory plan')) {
          factoryPlanningCalls++;
          sendCompletion({gaps: [], risks: [], questionsForHuman: [], coverageIssues: []});
          return;
        }
        if (promptText.includes('Refine the draft into a complete, bounded software-factory plan')) {
          factoryPlanningCalls++;
          sendCompletion({title: 'Create the specified factory output', tasks: [{title: 'Write factory output', goal: 'Create factory-output.txt containing exactly Factory output. followed by a newline.', rationale: 'This file directly satisfies the sole acceptance criterion.', dependsOnIndexes: [], edits: true, commands: false, tools: ['read_file', 'write_file']}], coverage: [{criterion: 1, taskIndexes: [0], checks: ['Factory output'], rationale: 'The task writes the required file and the named check reads it back and compares its exact contents.'}], unresolvedQuestions: [], assumptions: []});
          return;
        }
        if (body.model === 'installed-review-fixture') {
          factoryReviewCalls++;
          sendCompletion({verdict: 'approve', summary: 'The integrated candidate implements the mapped criterion and the recorded check validates its exact output.', findings: []});
          return;
        }
        const content = body.messages.at(-1).content;
        const r = JSON.parse(typeof content === 'string' ? content : content.find(p => p.type === 'text').text);
        calls++;
        const observed = tool => r.events.filter(e => e.kind === 'observation' && e.value.tool === tool && e.value.ok).at(-1)?.value.result;
        let action = null, state = 'done', question;
        if (r.goal.includes('factory-output.txt')) {
          factoryTaskCalls++;
          if (!observed('write_file')) action = {tool: 'write_file', args: {path: 'factory-output.txt', content: 'Factory output.\n', expectedHash: 'missing'}};
        } else if (r.goal.includes('Plan must reject writes')) action = {tool: 'write_file', args: {path: 'forbidden.txt', content: 'bad'}};
        else if (r.goal.includes('Reference page')) {
          const references = r.events.filter(e => e.kind === 'user').flatMap(e => e.value.attachments || []);
          assert.ok(references.some(f => f.page === 1 && f.content === 'B'.repeat(12000)));
        } else if (r.goal.includes('Repair addition')) {
          if (!observed('read_file')) action = {tool: 'read_file', args: {path: 'source.js'}};
          else if (!observed('replace_text')) action = {tool: 'replace_text', args: {path: 'source.js', find: 'a-b', replacement: 'a+b', expectedHash: observed('read_file').hash}};
          else if (!observed('run_command')) action = {tool: 'run_command', args: {command: process.execPath, args: ['-e', script]}};
        } else if (r.goal.includes('Cancellable command')) action = {tool: 'run_command', args: {command: process.execPath, args: ['-e', "require('fs').writeFileSync('command-started.txt','started');setTimeout(()=>{},60000)"], timeout: 120000}};
        else if (r.goal.includes('Installed browser task')) {
          browserModelCalls++;
          const navigation = observed('browser_navigate');
          if (!navigation) action = {tool: 'browser_navigate', args: {url: `http://127.0.0.1:${browserFixtureServer.address().port}/fixture`}};
          else {
            assert.equal(navigation.title, 'Installed browser fixture');
            assert.match(navigation.url, /127\.0\.0\.1/);
            browserResultObserved = true;
          }
        } else if (r.goal.includes('Restart and resume')) {
          if (!observed('write_file')) action = {tool: 'write_file', args: {path: 'resumed.txt', content: 'persisted before restart', expectedHash: 'missing'}};
          else if (!r.events.some(e => e.kind === 'user' && e.value.status === 'follow_up')) {state = 'ask'; question = 'Continue verification after restart?';}
          else if (!observed('run_command')) action = {tool: 'run_command', args: {command: process.execPath, args: ['-e', script]}};
        }
        if (action) state = 'act';
        const value = {sessionId: r.sessionId, step: r.step, status: state, plan: 'Installed package workflow qualification', action, summary: 'Observed installed workflow', ...(question ? {question} : {})};
        response.writeHead(200, {'Content-Type': 'application/json'});
        response.end(request.url === '/api/chat'
          ? JSON.stringify({text: JSON.stringify(value), usage: {prompt_tokens: 10, completion_tokens: 5}})
          : JSON.stringify({choices: [{message: {role: 'assistant', content: JSON.stringify(value)}, finish_reason: 'stop'}], usage: {prompt_tokens: 10, completion_tokens: 5}}));
      } catch (error) {response.writeHead(500); response.end(JSON.stringify({error: {message: error.message}}));}
    });
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    browserFixtureServer = http.createServer((request, response) => {
      response.writeHead(200, {'Content-Type': 'text/html; charset=utf-8'});
      response.end('<!doctype html><title>Installed browser fixture</title><main>Browser action reached the installed editor fixture.</main>');
    });
    await new Promise(resolve => browserFixtureServer.listen(0, '127.0.0.1', resolve));
    const settings = {'window.dialogStyle': 'custom', 'files.simpleDialog.enable': true, 'workbench.startupEditor': 'none',
      'extensions.autoUpdate': false, 'chat.disableAIFeatures': true, 'security.workspace.trust.enabled': false,
      'codingagent.parallelReviewer': 'off',
      'codingagent.transport': 'openai', 'codingagent.endpoint': 'http://127.0.0.1:' + server.address().port + '/v1/chat/completions', 'codingagent.model': 'installed-fixture',
      'codingagent.purposeModels': {
        planning: {transport: 'openai', endpoint: 'http://127.0.0.1:' + server.address().port + '/v1/chat/completions', model: 'installed-planning-fixture'},
        review: {transport: 'openai', endpoint: 'http://127.0.0.1:' + server.address().port + '/v1/chat/completions', model: 'installed-review-fixture'},
      },
      'codingagent.skillsCatalogUrl': 'http://127.0.0.1:' + server.address().port,
      'codingagent.allowedCommands': [process.execPath], 'codingagent.maxSteps': 12,
      'codingagent.verificationCommands': [{name: 'Addition', command: process.execPath, args: ['-e', script], cwd: '.'}]};
    await fs.writeFile(path.join(profile, 'User/settings.json'), JSON.stringify(settings));
    const installed = spawnSync(config.cli, ['--user-data-dir=' + profile, '--extensions-dir=' + extensions, '--install-extension', config.vsix, '--force'],
      {env: environment, encoding: 'utf8', timeout: 60000});
    assert.equal(installed.status, 0, installed.stderr + installed.stdout);
    record('exact VSIX installed into a disposable profile');
    let frame = await startEditor();
    await waitFor(async () => frame.locator('#welcome-title').isVisible(), 'RabbitHole welcome content remained hidden after opening the sidebar');
    assert.equal(await frame.locator('#goal').isVisible(), true, 'RabbitHole composer should be visible before a run starts');
    record('RabbitHole shows its welcome screen and composer in the installed sidebar');
    let callsBeforeMultiplexer = calls;
    await command(page, 'RabbitHole: Open Agent Multiplexer');
    const mux = await multiplexerFrame(page);
    await waitFor(async () => (await mux.locator('#workspace').textContent()).includes(path.basename(workspace)), 'Multiplexer did not bind the installed fixture workspace');
    const factoryMoreTools = mux.locator('.header-more-tools > summary[aria-label="More tools"]');
    await factoryMoreTools.click();
    const factoryAction = mux.locator('#open-factory-workflow');
    await factoryAction.waitFor({state: 'visible'});
    await factoryAction.click();
    const factoryChoices = page.locator('.quick-input-widget');
    await factoryChoices.waitFor({state: 'visible'});
    for (const choice of ['Plan from a human specification', 'Import reviewed plan as task drafts', 'Continue a run-level pipeline']) {
      await page.getByText(choice, {exact: true}).waitFor({state: 'visible'});
    }
    await page.keyboard.press('Escape');
    await waitFor(async () => await factoryAction.isEnabled() && (await factoryAction.textContent()).trim() === 'Spec-to-PR factory',
      'Installed factory menu action did not settle after cancelling workflow selection');
    record('installed VSIX exposes planning, draft-import and pipeline choices, then settles after cancellation');
    if (process.platform === 'linux') {
      const planPath = path.join(workspace, 'docs', 'SOFTWARE-FACTORY-PLAN.json');
      await openFactoryWorkflow(page, mux, 'Plan from a human specification');
      await chooseFactoryFile(page, 'Choose the human-authored Markdown specification', path.join(workspace, 'FACTORY-SPEC.md'));
      await chooseFactoryFile(page, 'Choose the repository software-factory policy', path.join(workspace, '.github', 'software-factory-policy.json'));
      await chooseFactoryFile(page, 'Choose a new factory plan file', planPath);
      await approveFactoryPrompt(page);
      await waitFor(async () => factoryPlanningCalls === 3 && fs.access(planPath).then(() => true, () => false), 'Installed factory planner did not save its reviewed plan');
      const savedPlan = JSON.parse(await fs.readFile(planPath, 'utf8'));
      assert.equal(savedPlan.format, 'rabbithole/software-factory-plan/v1');
      assert.equal(savedPlan.coverage.mappings.length, 1);
      git(workspace, ['add', 'docs/SOFTWARE-FACTORY-PLAN.json']);
      git(workspace, ['-c', 'commit.gpgsign=false', 'commit', '-q', '-m', 'Pin the reviewed factory plan']);
      git(workspace, ['push', '-q', 'origin', 'main']);
      record('installed factory planning uses three bounded fixture rounds and writes an inert, source-pinned plan');

      await openFactoryWorkflow(page, mux, 'Import reviewed plan as task drafts');
      await chooseFactoryFile(page, 'Choose a reviewed software-factory plan', planPath);
      await approveFactoryPrompt(page);
      const boardPath = path.join(workspace, '.codingagentlib', 'multiplexer', 'board-v1.json');
      await waitFor(async () => fs.readFile(boardPath, 'utf8').then(text => JSON.parse(text).some(task => task.id === savedPlan.tasks[0].id), () => false), 'Installed factory plan was not imported as a task draft');
      record('installed reviewed-plan import adds a draft task without starting it');

      const bubblewrap = spawnSync('bwrap', ['--version'], {env: environment, encoding: 'utf8'});
      if (bubblewrap.status === 0 && gitFixture) {
        const runDirectory = path.join(workspace, '.codingagentlib', 'multiplexer', 'factory-runs');
        const readRun = async wantedStatus => waitFor(async () => {
          let names = []; try {names = await fs.readdir(runDirectory);} catch {}
          for (const name of names.filter(item => item.endsWith('.json'))) {
            try {const manifest = JSON.parse(await fs.readFile(path.join(runDirectory, name), 'utf8')); if (!wantedStatus || manifest.status === wantedStatus) return manifest; } catch {}
          }
        }, `Installed factory did not reach run state ${wantedStatus || 'created'}`, 60000);
        await openFactoryStage(page, mux, 'Authorize a reviewed task plan');
        await chooseFactoryFile(page, 'Choose the reviewed plan or requirement coverage JSON', planPath);
        await approveFactoryPrompt(page);
        let manifest = await readRun('authorized');
        const factoryRunId = manifest.runId;
        record('installed factory authorization pins the plan, policy, task DAG, origin base and sandbox');

        await openFactoryStage(page, mux, 'Prepare authorized worktrees');
        await page.getByText(factoryRunId, {exact: true}).click();
        await approveFactoryPrompt(page);
        await waitFor(async () => fs.readFile(boardPath, 'utf8').then(text => JSON.parse(text).some(task => task.worktree?.factoryRunId === factoryRunId), () => false), 'Installed factory worktree was not prepared');
        record('installed factory preparation creates the authorized task worktree');

        await openFactoryStage(page, mux, 'Run authorized task DAG');
        await page.getByText(factoryRunId, {exact: true}).click();
        await approveFactoryPrompt(page);
        await waitFor(async () => fs.readFile(boardPath, 'utf8').then(text => JSON.parse(text).some(task => task.worktree?.factoryRunId === factoryRunId && task.status === 'completed'), () => false), 'Installed factory task did not complete');
        record('installed factory runner executes the authorized task and host-commits its file');

        await openFactoryStage(page, mux, 'Integrate completed task commits');
        await page.getByText(factoryRunId, {exact: true}).click();
        await approveFactoryPrompt(page);
        manifest = await readRun('integrated');
        record('installed factory integration assembles the isolated task commit into a candidate');

        await openFactoryStage(page, mux, 'Verify integrated candidate');
        await page.getByText(factoryRunId, {exact: true}).click();
        await approveFactoryPrompt(page);
        manifest = await readRun('verified');
        assert.equal(manifest.checks.passed, true);
        assert.equal(manifest.checks.checks[0].status, 'passed');
        record('installed factory verification runs the required check in Bubblewrap against the candidate SHA');

        await openFactoryStage(page, mux, 'Independent candidate review');
        await page.getByText(factoryRunId, {exact: true}).click();
        await waitFor(async () => factoryReviewCalls >= 1 && await page.getByRole('button', {name: 'Continue', exact: true}).isVisible().catch(() => false), 'Installed factory independent review did not reach human acceptance');
        await approveFactoryPrompt(page);
        manifest = await readRun('reviewed');
        assert.equal(manifest.review.humanDecision, 'approved');
        record('installed factory review records fixture findings and requires explicit candidate acceptance');

        await openFactoryStage(page, mux, 'Publish draft GitHub PR');
        await page.getByText(factoryRunId, {exact: true}).click();
        await approveFactoryPrompt(page);
        manifest = await readRun('publishing');
        await waitFor(async () => fs.readFile(gitFixture.githubState, 'utf8').then(text => JSON.parse(text).createAttempts === 1, () => false), 'Fake GitHub did not record its single ambiguous draft-create attempt');
        record('installed factory publication preserves an uncertain write as publishing without retrying');

        await openFactoryStage(page, mux, 'Reconcile uncertain PR publication');
        await page.getByText(factoryRunId, {exact: true}).click();
        manifest = await readRun('published');
        const fakePullRequest = JSON.parse(await fs.readFile(gitFixture.githubState, 'utf8'));
        assert.equal(fakePullRequest.createAttempts, 1, 'reconciliation must not create a second draft PR');
        assert.equal(manifest.pullRequest.number, 731);
        assert.equal(manifest.pullRequest.existing, true);
        factoryEvidence = {status: manifest.status, runId: factoryRunId, candidateSha: manifest.candidate.head, check: manifest.checks.checks[0], review: {model: manifest.review.model, decision: manifest.review.humanDecision, calls: factoryReviewCalls}, pullRequest: {number: fakePullRequest.number, url: fakePullRequest.url, isDraft: fakePullRequest.isDraft, fixtureOnly: true}, createAttempts: fakePullRequest.createAttempts, modelCalls: {planning: factoryPlanningCalls, task: factoryTaskCalls, review: factoryReviewCalls}, gitOrigin: 'local bare repository behind a test-only Git URL rewrite', limitations: ['Provider responses were deterministic local fixtures.', 'The gh command was a local fixture; no real GitHub request or pull request was created.', 'This Linux run does not qualify other Linux runtime classes, Windows, macOS or live-model quality.']};
        record('installed factory reconciliation records the matching draft identity without a duplicate create attempt');
      } else {
        factoryEvidence = {status: 'drafts_imported', reason: 'Bubblewrap and the local GitHub fixture are required for later run-level stages.', modelCalls: {planning: factoryPlanningCalls, task: factoryTaskCalls, review: factoryReviewCalls}};
        record('installed factory planning and draft import passed; command-capable run stages were unavailable on this host');
      }
    }
    callsBeforeMultiplexer = calls;
    await factoryMoreTools.click();
    await openQuickTask(mux);
    await mux.locator('#quick-title').fill('Installed flow node');
    await mux.locator('#quick-goal').fill('Review the isolated API change');
    assert.equal(await mux.locator('#quick-title').inputValue(), 'Installed flow node');
    assert.equal(await mux.locator('#quick-goal').inputValue(), 'Review the isolated API change');
    await mux.locator('#wizard-save').click();
    await waitFor(async () => (await mux.locator('#task-id').inputValue()).length > 0,
      `Multiplexer quick draft was not created (status=${await mux.locator('#status').textContent()}, title=${await mux.locator('#quick-title').inputValue()}, goal=${await mux.locator('#quick-goal').inputValue()})`);
    await openTaskEditor(mux, 'Installed flow node');
    await mux.locator('#agent').selectOption('reviewer');
    const providerId = await mux.locator('#provider option').evaluateAll(options => options.find(option => option.value)?.value || '');
    assert.ok(providerId, 'Installed task provider choices did not include a usable profile');
    await mux.locator('#provider').selectOption(providerId);
    await mux.locator('#model').fill('installed-fixture');
    await openDisclosure(mux, '#task-skills-config');
    await mux.locator('#skills input').check();
    await openDisclosure(mux, '#task-permissions-config');
    await mux.locator('#edits').check();
    await mux.locator('#discover-task-tools').click();
    await waitFor(async () => Promise.all([
      mux.locator('#tool-names option[value="read_file"]').count(),
      mux.locator('#tool-names option[value="browser_navigate"]').count(),
    ]).then(([nativeCount, browserCount]) => nativeCount === 1 && browserCount === 1), 'Installed native and browser tool catalogs did not load');
    await mux.locator('#tool-restrict').check();
    await mux.locator('#tool-names').selectOption('read_file');
    await mux.locator('#save-task').click();
    await closeTaskEditor(mux);
    const installedKanbanCard = mux.locator('.kanban-task').filter({hasText: 'Installed flow node'});
    await waitFor(() => installedKanbanCard.count().then(count => count === 1), 'Installed task did not render on the Kanban board');
    const installedOwner = installedKanbanCard.locator('.kanban-task-owner .party-avatar');
    await waitFor(() => installedOwner.getAttribute('aria-label').then(label => label?.toLocaleLowerCase().includes('reviewer')),
      `Installed Kanban card omitted owner identity: ${await installedKanbanCard.innerText()}`);
    assert.equal(await installedOwner.getAttribute('data-party-kind'), 'agent');
    await mux.locator('#flow-view-button').click();
    await waitFor(() => mux.locator('.task-node text').filter({hasText: 'Installed flow node'}).count().then(count => count === 1), 'Installed task did not render on the flow canvas');
    const installedNode = mux.locator('.task-node[aria-label*="Installed flow node"]');
    await waitFor(() => installedNode.getAttribute('aria-label').then(label => label?.includes('agent reviewer') && label.includes('installed-fixture') && label.includes('skills installed-audit') && label.includes('tools read_file')), 'Installed graph node omitted its selected agent, model, skill, or tool policy');
    assert.equal(calls, callsBeforeMultiplexer, 'opening and configuring the multiplexer must not call a model');
    record('installed multiplexer opens, persists a rich task draft, and renders its graph node without inference');
    const boardPathForEvals = path.join(workspace, '.codingagentlib', 'multiplexer', 'board-v1.json');
    const tasksBeforeEvals = JSON.parse(await fs.readFile(boardPathForEvals, 'utf8')).length;
    await mux.locator('#tab-evals').click();
    await mux.locator('#evaluation-panel button').filter({hasText: 'New suite'}).click();
    await mux.locator('.evaluation-editor-dialog input').first().fill('Installed eval suite');
    await mux.locator('.evaluation-case-editor .evaluation-field input').fill('Installed case');
    await mux.locator('.evaluation-case-editor .evaluation-field textarea').nth(0).fill('Ask the agent to make a focused change.');
    await mux.locator('.evaluation-case-editor .evaluation-field textarea').nth(1).fill(JSON.stringify([{name: 'Tests pass', command: 'npm', args: ['test'], cwd: '.', timeout: 120000}], null, 2));
    await mux.locator('.evaluation-editor-dialog button[type="submit"]').click();
    const evaluationPath = path.join(workspace, '.codingagentlib', 'multiplexer', 'evals-v1.json');
    await waitFor(async () => fs.readFile(evaluationPath, 'utf8').then(text => JSON.parse(text).suites?.some(suite => suite.name === 'Installed eval suite'), () => false), 'Installed evaluation suite was not saved');
    const evaluationStore = JSON.parse(await fs.readFile(evaluationPath, 'utf8'));
    assert.equal(evaluationStore.suites[0].cases[0].verificationCommands[0].command, 'npm');
    assert.equal(JSON.parse(await fs.readFile(boardPathForEvals, 'utf8')).length, tasksBeforeEvals, 'saving an eval suite must not create or start tasks');
    assert.equal(calls, callsBeforeMultiplexer, 'authoring an eval suite must not call a model');
    record('installed Evals tab saves a workspace suite and deterministic check without creating tasks or calling a model');
    await mux.locator('#tab-board').click();
    await openQuickTask(mux);
    await mux.locator('#quick-title').fill('Installed browser approval');
    await mux.locator('#quick-goal').fill('Installed browser task: navigate to the local fixture and report its title.');
    await mux.locator('#wizard-save').click();
    await waitFor(async () => (await mux.locator('#task-id').inputValue()).length > 0, 'Browser quick draft was not created');
    browserTaskId = await mux.locator('#task-id').inputValue();
    await mux.locator('#kanban-view-button').click();
    await openTaskEditor(mux, 'Installed browser approval');
    await mux.locator('#tool-restrict').check();
    await mux.locator('#tool-names').selectOption('browser_navigate');
    assert.deepEqual(await mux.locator('#tool-names').evaluate(element => [...element.selectedOptions].map(option => option.value)), ['browser_navigate'], 'browser tool selection must be present in the task form');
    await mux.locator('#save-task').click();
    await closeTaskEditor(mux);
    await mux.locator('#kanban-view-button').click();
    const browserTaskCardBeforeQueue = mux.locator(`.kanban-task[data-task-id="${browserTaskId}"]`);
    await waitFor(() => browserTaskCardBeforeQueue.count().then(count => count === 1), 'Saved browser task did not render on the Kanban board');
    const savedBrowserTask = JSON.parse(await fs.readFile(path.join(workspace, '.codingagentlib', 'multiplexer', 'board-v1.json'), 'utf8'))
      .find(task => task.id === browserTaskId);
    assert.deepEqual(savedBrowserTask?.toolNames, ['browser_navigate'], 'saved browser tool selection was not persisted to the workspace board');
    assert.equal(calls, callsBeforeMultiplexer, 'queuing a configured browser task must not call a model');
    record('browser configuration persists as an unrun draft without inference');
    await browserTaskCardBeforeQueue.getByRole('button', {name: `Queue · Installed browser approval`, exact: true}).click();
    await waitFor(() => browserTaskCardBeforeQueue.getAttribute('data-status').then(status => status === 'queued'), 'Saved browser task did not move from Draft to Queued');
    assert.equal(calls, callsBeforeMultiplexer, 'queueing a task must not call a model');
    record('Kanban queue action advances a saved draft without starting inference');
    await command(page, 'RabbitHole: Open Chat'); frame = await panel(page);
    const callsBeforePlanRun = calls;
    await frame.locator('#mode-pill').click();
    await waitFor(async () => (await frame.locator('#mode-pill').textContent()).trim() === 'Plan', 'Could not enter Plan mode for the write-block check');
    await frame.locator('#goal').fill('Plan must reject writes'); await frame.locator('#start').click(); await approval(page, true);
    await status(frame, 'plan_action_blocked');
    assert.ok(calls > callsBeforePlanRun, 'Plan mode did not contact the configured provider'); await assert.rejects(fs.access(path.join(workspace, 'forbidden.txt')));
    record('installed Plan mode makes no edit when the model proposes a write');
    await frame.locator('#goal').fill('/plan Plan must reject writes'); await frame.locator('#start').click(); await approval(page, true);
    await status(frame, 'plan_action_blocked'); await assert.rejects(fs.access(path.join(workspace, 'forbidden.txt')));
    record('Plan blocks a model-proposed write in the installed package');
    await frame.locator('#goal').fill('/plan Reference page @file:reference.txt#page=2'); await frame.locator('#start').click(); await approval(page, true); await status(frame, 'complete');
    record('composer page reference reaches the actual provider request intact');
    await frame.locator('#new-session-top').click();
    await frame.locator('#mode-pill').click();
    await waitFor(async () => (await frame.locator('#mode-pill').textContent()).trim() === 'Build', 'Could not start a fresh Build session');
    await frame.locator('#edits').check(); await frame.locator('#commands').check();
    await frame.locator('#goal').fill('/build Repair addition'); await frame.locator('#start').click(); await approval(page, true); await status(frame, 'complete');
    assert.match(await fs.readFile(path.join(workspace, 'source.js'), 'utf8'), /a\+b/);
    record('approved Build edits source and satisfies actual configured verification');
    // Additional lifecycle scenarios use the same installed artifact/profile.
    await frame.locator('#goal').fill('/build Cancellable command'); await frame.locator('#start').click(); await approval(page, true);
    await waitFor(async () => !(await frame.locator('#stop').isDisabled()), 'Cancellable run did not start');
    await waitFor(() => fs.access(path.join(workspace, 'command-started.txt')).then(() => true, () => false), 'Native command never actually started');
    const cancelStarted = Date.now(); await frame.locator('#stop').click(); await status(frame, 'cancelled');
    assert.ok(Date.now() - cancelStarted < 5000, 'Cancellation did not interrupt the native command promptly');
    record('Stop cancels an installed native command');
    await frame.locator('#goal').fill('/build Restart and resume'); await frame.locator('#start').click(); await approval(page, true); await status(frame, 'waiting');
    assert.equal(await fs.readFile(path.join(workspace, 'resumed.txt'), 'utf8'), 'persisted before restart');
    await stopEditor(); frame = await startEditor();
    await frame.locator('#more-actions').click(); await frame.locator('[data-command="openSessions"]').click();
    await frame.locator('#sessions-drawer').waitFor({state: 'visible'});
    await frame.locator('#sessions-filter').fill('Restart and resume');
    await frame.locator('.session-item').filter({hasText: 'Restart and resume'}).click();
    await frame.locator('#goal').fill('Proceed with verification'); await frame.locator('#resume').click(); await approval(page, true); await status(frame, 'complete');
    assert.equal(await fs.readFile(path.join(workspace, 'resumed.txt'), 'utf8'), 'persisted before restart');
    record('editor restart restores a paused edited session and resumes verification');
    await frame.locator('#more-actions').click();
    await frame.locator('[data-command="package"]').click();
    const save = page.locator('.quick-input-widget input').first();
    await save.waitFor({state: 'visible'});
    const exportPath = await save.inputValue();
    assert.ok(exportPath.startsWith(workspace) && exportPath.endsWith('.zip'), 'Save dialog default must stay inside the disposable workspace');
    await page.keyboard.press('Enter');
    await waitFor(() => fs.access(exportPath).then(() => true, () => false), 'ZIP save did not complete');
    const archiveCheck = spawnSync(process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3'), ['-c',
      "import sys,zipfile;z=zipfile.ZipFile(sys.argv[1]);assert any(z.read(n)==b'persisted before restart' for n in z.namelist() if not n.endswith('/'))", exportPath], {encoding: 'utf8'});
    assert.equal(archiveCheck.status, 0, archiveCheck.stderr);
    record('actual Save dialog exports a ZIP containing the retained edited artifact');
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+P' : 'Control+P');
    const openFile = page.locator('.quick-input-widget input').first(); await openFile.waitFor({state: 'visible'}); await openFile.fill('source.js');
    const sourceFileRow = page.locator('.quick-input-list .monaco-list-row').filter({hasText: 'source.js'});
    await waitFor(() => sourceFileRow.count().then(count => count > 0), 'Quick Open did not list source.js');
    await sourceFileRow.first().click();
    await waitFor(async () => !await openFile.isVisible().catch(() => false), 'Quick Open did not close after selecting source.js', 10000);
    await waitFor(async () => page.locator('.monaco-workbench .tab.active').filter({hasText: 'source.js'}).count().then(count => count === 1), 'source.js was not the active editor after Quick Open');
    await page.locator('.monaco-editor').first().waitFor({state: 'visible'});
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+ArrowDown' : 'Control+End');
    await page.keyboard.type('// dirty editor marker\n');
    const diskBefore = await fs.readFile(path.join(workspace, 'source.js'), 'utf8');
    assert.ok(!diskBefore.includes('dirty editor marker'));
    await command(page, 'RabbitHole: Open Chat'); frame = await panel(page);
    const beforeDirtyRun = calls;
    await frame.locator('#goal').fill('/plan Dirty file check'); await frame.locator('#start').click();
    await page.getByRole('button', {name: 'Cancel', exact: true}).click();
    await waitFor(async () => !(await frame.locator('#start').isDisabled()), 'Dirty-file denial remained busy');
    assert.equal(calls, beforeDirtyRun);
    assert.equal(await fs.readFile(path.join(workspace, 'source.js'), 'utf8'), diskBefore);
    record('dirty-buffer denial preserves unsaved work and sends no model request');
    await frame.locator('#start').click(); await page.getByRole('button', {name: 'Save all', exact: true}).click();
    await approval(page, true); await status(frame, 'complete');
    assert.match(await fs.readFile(path.join(workspace, 'source.js'), 'utf8'), /dirty editor marker/);
    record('explicit Save all resolves dirty buffers before run approval and inspection');
    await command(page, 'RabbitHole: Open Agent Multiplexer');
    const browserMux = await multiplexerFrame(page);
    const queuedBrowserTask = browserMux.locator(`.kanban-task[data-task-id="${browserTaskId}"]`);
    await waitFor(() => queuedBrowserTask.getAttribute('data-status').then(status => status === 'queued'), 'Queued browser task did not survive editor recovery');
    // Select the restored task directly; the separate Edit action asks the
    // host to echo it back asynchronously, adding a second message round trip
    // that is irrelevant to checking task-board recovery after restart.
    const restoredBrowserTitle = queuedBrowserTask.getByRole('button', {name: 'Open task for Installed browser approval', exact: true});
    await restoredBrowserTitle.scrollIntoViewIfNeeded();
    await restoredBrowserTitle.click();
    await waitFor(async () => await browserMux.locator('#task-id').inputValue() === browserTaskId
      && (await browserMux.locator('#goal').inputValue()).includes('Installed browser task'),
    `Browser task configuration was not loaded before run (id=${await browserMux.locator('#task-id').inputValue()}, goal=${await browserMux.locator('#goal').inputValue()})`);
    const callsBeforeBrowserTask = calls;
    await browserMux.locator('#run-task').click();
    const browserApproval = page.getByRole('button', {name: 'Run browser action', exact: true});
    const runApproval = page.getByRole('button', {name: 'Start run', exact: true});
    await waitFor(async () => await runApproval.isVisible().catch(() => false) || await browserApproval.isVisible().catch(() => false),
      'Neither task-run approval nor browser-action approval appeared');
    if (await runApproval.isVisible().catch(() => false)) await runApproval.click();
    await browserApproval.waitFor({state: 'visible', timeout: 30000}).catch(() => {
      throw Error(`Installed browser approval did not appear (model calls=${calls}, browser turns=${browserModelCalls}, receipt=${browserResultObserved}, task=${browserTaskId}).`);
    });
    assert.match(await page.locator('.monaco-dialog-box').innerText(), /browser operation|untrusted data/i);
    await browserApproval.click();
    await waitFor(() => calls >= callsBeforeBrowserTask + 2 && browserResultObserved, 'The installed model did not receive the successful browser receipt');
    record('installed browser tool reaches real Chrome only after its modal action approval');
    const editorVersion = spawnSync(config.cli, ['--version'], {env: environment, encoding: 'utf8'}).stdout.trim().split('\n')[0];
    result = {format: 'installed-vsix-qualification/v1', passed: true, createdAt: new Date().toISOString(), platform: process.platform,
      arch: process.arch, editorVersion, tools: {node: process.version},
      command: ['node', path.resolve(process.argv[1]), ...process.argv.slice(2)], source, artifact, harnessSha256, checks, modelCalls: calls,
      factory: factoryEvidence || {status: 'menu_only', limitations: ['Run-level factory stages require Linux with Bubblewrap in this harness.']},
      limitations: ['The HTTP provider and GitHub CLI were deterministic local fixtures; no live model quality or real GitHub PR is qualified.', 'VS Code startup may perform unauthenticated service lookups; this does not qualify live GitHub actions.', 'Only the recorded platform and runtime are qualified.']};
  } catch (error) {
    result = {format: 'installed-vsix-qualification/v1', passed: false, platform: process.platform, arch: process.arch,
      tools: {node: process.version}, command: ['node', path.resolve(process.argv[1]), ...process.argv.slice(2)],
      ...(source ? {source} : {}), ...(artifact ? {artifact} : {}), checks, error: error.message,
      diagnostics: {modelCalls: calls, browserModelCalls, browserResultObserved, browserTaskId}, workspace: temporary};
    if (page) await page.screenshot({path: path.join(temporary, 'failure.png')}).catch(() => {});
    if (page) {
      const inputs = await page.locator('input').evaluateAll(nodes => nodes.map(n => ({value:n.value,placeholder:n.placeholder,aria:n.getAttribute('aria-label')}))).catch(() => []);
      await fs.writeFile(path.join(temporary, 'inputs.json'), JSON.stringify(inputs)).catch(() => {});
    }
    await fs.writeFile(path.join(temporary, 'editor.log'), processLog);
    throw error;
  } finally {
    await stopEditor();
    if (server) {server.closeAllConnections(); await new Promise(resolve => server.close(resolve));}
    if (browserFixtureServer) {browserFixtureServer.closeAllConnections(); await new Promise(resolve => browserFixtureServer.close(resolve));}
    if (result) {await fs.mkdir(path.dirname(config.report), {recursive: true}); await fs.writeFile(config.report, JSON.stringify(result, null, 2) + '\n');}
    if (!config.keep) await fs.rm(temporary, {recursive: true, force: true});
    else console.log('Installed test artifacts: ' + temporary);
  }
  return result;
};
