'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const { chromium } = require('playwright');
const { MultiplexerViewProvider } = require('../src/multiplexer-view.cjs');

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/google-chrome', args: ['--no-sandbox'] });
  try {
    const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    const extensionRoot = path.resolve(__dirname, '..');
    const provider = new MultiplexerViewProvider({
      vscode: { Uri: { joinPath: (base, ...parts) => ({ fsPath: path.join(base.fsPath, ...parts) }) } },
      context: { extensionUri: { fsPath: extensionRoot } },
      getWorkspaceRoot: () => '',
      getModelChoices: () => [],
    });
    const webview = {
      cspSource: 'vscode-webview://fixture',
      asWebviewUri: (uri) => `vscode-resource:${uri.fsPath}`,
    };
    // Exercise provider-generated markup; only VS Code's resource URLs and CSP wrapper are adapted for standalone Chromium.
    const productionHtml = provider.html(webview)
      .replace(/<meta http-equiv="Content-Security-Policy"[^>]*>/i, '')
      .replace(/<link rel="stylesheet"[^>]*>/gi, '')
      .replace(/<script nonce="[^"]*" src="[^"]*"><\/script>/gi, '');
    await page.setContent(productionHtml);
    await page.addStyleTag({ path: path.join(__dirname, '../media/multiplexer.css') });
    await page.addStyleTag({ path: path.join(__dirname, '../media/evaluations.css') });
    if (process.env.MUX_SCREENSHOT_DIR) await page.addStyleTag({ content: ':root{color-scheme:dark;--vscode-editor-background:#1e1e1e;--vscode-sideBar-background:#252526;--vscode-foreground:#d4d4d4;--vscode-descriptionForeground:#9d9d9d;--vscode-panel-border:#454545;--vscode-focusBorder:#007fd4;--vscode-button-background:#0e639c;--vscode-button-foreground:#fff;--vscode-button-hoverBackground:#1177bb;--vscode-button-secondaryBackground:#3a3d41;--vscode-button-secondaryForeground:#ddd;--vscode-input-background:#3c3c3c;--vscode-input-foreground:#f0f0f0;--vscode-input-border:#666;--vscode-badge-background:#4d4d4d;--vscode-badge-foreground:#fff;--vscode-textLink-foreground:#4daafc;--vscode-editorWarning-foreground:#cca700;--vscode-errorForeground:#f48771;--vscode-testing-iconPassed:#73c991}body{font-family:Arial,sans-serif}' });
    await page.evaluate(() => {
      window.__posted = [];
      window.__confirmCalls = 0;
      window.confirm = () => { window.__confirmCalls++; return true; };
      window.__savedState = undefined;
      window.acquireVsCodeApi = () => ({
        postMessage: (message) => window.__posted.push(message),
        getState: () => window.__savedState,
        setState: (value) => { window.__savedState = value; },
      });
    });
    await page.addScriptTag({ path: path.join(__dirname, '../media/evaluations.js') });
    await page.addScriptTag({ path: path.join(__dirname, '../media/multiplexer.js') });
    assert.equal((await page.evaluate(() => window.__posted[0]?.command)), 'ready');
    assert.deepEqual(await page.locator('header .actions').evaluate(node => [...node.children].slice(1, 5).map(child => child.id || (child.matches('details') ? 'more-tools' : ''))), ['refresh', 'queue-all-pending-header', 'new-session', 'more-tools'], 'Queue all pending sits immediately after Refresh');
    assert.equal(await page.locator('#open-chat').count(), 0);
    assert.equal(await page.locator('#queue-all-pending-header').isDisabled(), true, 'the header action waits for workspace drafts');
    assert.deepEqual(await page.locator('.multiplexer-tabs [role="tab"]').allTextContents(), ['Board', 'Fleet', 'Attention', 'Evals', 'Info', 'Projects', 'Config', 'Quick task', 'Plan a team', 'Review']);
    assert.equal(await page.locator('#fleet').isVisible(), false, 'Fleet has a separate tab and is not mixed into the Board');
    assert.equal(await page.locator('#setup-wizard').isVisible(), false);
    await page.locator('#tab-evals').click();
    assert.equal(await page.locator('#evaluation-panel').isVisible(), true);
    assert.equal(await page.locator('#evaluation-panel .evaluation-status').first().textContent(), '');
    assert.equal(await page.locator('#evaluation-panel button').filter({ hasText: 'New suite' }).isDisabled(), true, 'suite creation waits for a workspace');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: {
      kind: 'multiplexerState', workspace: 'Eval project', workspaceRoot: '/eval-project', workspaceIdentityKey: 'workspace:aaaaaaaaaaaaaaaaaaaaaaaa', hasWorkspace: true,
      providers: [{ id: 'relay', label: 'Suite relay' }], agents: [{ id: 'reviewer', name: 'Reviewer' }],
      evaluations: { format: 'rabbithole-multiplexer-evaluations/v1', suites: [{ id: 'eval_browser', name: 'Safe suite <img src=x>', description: 'Receipts only', agentId: '', providerId: 'relay', modelId: '', cases: [{ id: 'case_browser', title: 'Case one', prompt: '<script>ignored</script>', verificationCommands: [{ name: 'Tests pass', command: 'npm', args: ['test'], cwd: '.', timeout: 120000 }] }] }], runs: [] },
      tasks: [], workspaces: [], fleet: [], multiAgentRoles: [], taskTemplates: [],
    } })));
    assert.equal(await page.locator('#evaluation-panel button').filter({ hasText: 'New suite' }).isEnabled(), true);
    assert.equal(await page.locator('#evaluation-panel img').count(), 0, 'suite text is rendered without interpreting markup');
    assert.equal(await page.locator('#evaluation-panel script').count(), 0, 'case prompts are rendered without interpreting markup');
    await page.locator('#evaluation-panel .evaluation-suite-actions button').first().click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'runEvaluationSuite', id: 'eval_browser', workspaceIdentityKey: 'workspace:aaaaaaaaaaaaaaaaaaaaaaaa' });
    await page.locator('#evaluation-panel button').filter({ hasText: 'New suite' }).click();
    assert.equal(await page.locator('.evaluation-editor-dialog').isVisible(), true);
    await page.locator('.evaluation-editor-dialog input').first().fill('UI-created suite');
    await page.locator('.evaluation-editor-dialog .evaluation-case-editor .evaluation-field input').fill('UI case');
    await page.locator('.evaluation-editor-dialog .evaluation-case-editor .evaluation-field textarea').nth(0).fill('Ask the agent to make a focused change.');
    await page.locator('.evaluation-editor-dialog .evaluation-case-editor .evaluation-field textarea').nth(1).fill(JSON.stringify([{ name: 'Tests pass', command: 'npm', args: ['test'], cwd: '.', timeout: 120000 }], null, 2));
    await page.locator('.evaluation-editor-dialog button[type="submit"]').click();
    assert.equal((await page.evaluate(() => window.__posted.at(-1)?.command)), 'saveEvaluationSuite');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'evaluationSuiteSaved', suiteId: 'eval_ui', name: 'UI-created suite' } })));
    assert.equal(await page.locator('.evaluation-editor-dialog').isVisible(), false);
    assert.match(await page.locator('#evaluation-panel > .evaluation-status').textContent(), /Saved evaluation suite/);
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: {
      kind: 'multiplexerState', workspace: '', workspaceRoot: '', workspaceIdentityKey: '', hasWorkspace: false,
      providers: [], agents: [], evaluations: { suites: [], runs: [] }, tasks: [], workspaces: [], fleet: [], multiAgentRoles: [], taskTemplates: [],
    } })));
    await page.locator('#open-team-planner').click();
    assert.equal(await page.locator('#team-planner').isVisible(), true);
    assert.equal(await page.locator('#fleet').isVisible(), false);
    assert.equal(await page.locator('main').isVisible(), false);
    await page.locator('#guided-setup').click();
    assert.equal(await page.locator('#setup-wizard').isVisible(), false, 'quick task waits for a workspace folder');
    assert.equal(await page.locator('#workspace-projects-panel').isVisible(), true, 'quick task routes to project setup when no workspace is open');
    assert.equal(await page.locator('#add-workspace-project').evaluate(node => document.activeElement === node), true, 'project setup receives focus');
    assert.equal(await page.locator('#team-planner').isVisible(), false);
    await page.locator('#tab-board').click();
    assert.equal(await page.locator('#fleet').isVisible(), false);
    assert.equal(await page.locator('#setup-wizard').isVisible(), false);
    await page.locator('.header-more-tools > summary').click();
    await page.locator('#import-flow').click();
    assert.equal((await page.evaluate(() => window.__posted.at(-1)?.command)), 'importFlowBoard');
    await page.locator('#export-flow').click();
    assert.equal((await page.evaluate(() => window.__posted.at(-1)?.command)), 'exportFlowBoard');
    for (const id of ['#import-muxix', '#export-muxix']) {
      assert.equal(await page.locator(id).count(), 0, `${id} is no longer shown in the multiplexer menu`);
    }
    await page.locator('.header-more-tools > summary').click();
    await page.locator('#review-diffs').click();
    assert.equal((await page.evaluate(() => window.__posted.at(-1)?.command)), 'reviewTaskDiffs');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'diffReview', entries: [{ taskTitle: 'Task A', files: [{ path: 'src/a.js', hunks: [{ id: 'mux_a:0:0', header: '@@ -1 +1 @@', lines: ['@@ -1 +1 @@', '-old', '+new'] }] }] }] } })));
    assert.equal(await page.locator('#diff-review').isVisible(), true);
    assert.equal(await page.locator('#fleet').isVisible(), false);
    assert.equal(await page.locator('.diff-hunk').count(), 1);
    assert.match(await page.locator('#diff-review-status').textContent(), /1 change ready to review/);
    assert.equal(await page.locator('#adopt-hunks').isDisabled(), true, 'applying task changes requires an explicit selection');
    assert.equal(await page.locator('#clear-hunks').isDisabled(), true, 'clearing requires a selection');
    await page.locator('#select-all-hunks').click();
    assert.equal(await page.locator('#select-all-hunks').isDisabled(), true, 'all hunks are selected');
    assert.equal(await page.locator('#adopt-hunks').isEnabled(), true, 'select all enables applying task changes');
    await page.locator('#clear-hunks').click();
    assert.equal(await page.locator('#select-all-hunks').isEnabled(), true, 'clearing restores the select all action');
    assert.equal(await page.locator('#adopt-hunks').isDisabled(), true, 'clearing selection disables applying task changes');
    await page.locator('.diff-hunk input').check();
    assert.equal(await page.locator('#adopt-hunks').isEnabled(), true);
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Example project', workspaceRoot: '/example', hasWorkspace: true, queueActive: true, tasks: [] } })));
    assert.equal(await page.locator('#adopt-hunks').isDisabled(), true, 'changes cannot be applied while the task queue is active');
    assert.match(await page.locator('#adopt-hunks').getAttribute('title'), /Wait for task runs and the queue to stop/);
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Example project', workspaceRoot: '/example', hasWorkspace: true, queueActive: false, tasks: [] } })));
    assert.equal(await page.locator('#adopt-hunks').isEnabled(), true, 'the selected changes become available after the queue stops');
    await page.locator('#adopt-hunks').click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'adoptDiffHunks', selection: ['mux_a:0:0'] });
    await page.locator('#review-diffs').click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'reviewTaskDiffs' });
    assert.match(await page.locator('#diff-review-status').textContent(), /Checking task worktree changes/);
    assert.equal(await page.locator('.diff-hunk').count(), 0, 'a new scan clears stale task changes immediately');
    assert.equal(await page.locator('#adopt-hunks').isDisabled(), true, 'stale changes cannot be applied during a new scan');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'error', command: 'reviewTaskDiffs', text: 'Task changes could not be loaded.' } })));
    assert.equal(await page.locator('#diff-review-status').textContent(), 'Task changes could not be loaded.');
    await page.locator('#tab-board').click();
    assert.equal(await page.locator('#diff-review').isVisible(), false);
    assert.equal(await page.locator('#fleet').isVisible(), false);
    await page.locator('#global-task-config').click();
    assert.equal(await page.locator('#global-task-config-panel').isVisible(), true);
    assert.equal(await page.locator('.global-task-config .task-template-library').isVisible(), true, 'global task templates have a dedicated configuration tab');
    assert.equal(await page.locator('.global-task-execution #parallel-cli').count(), 1);
    await page.locator('#tab-board').click();
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: {
      kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true,
      workspaces: [{ name: 'Project A', root: '/project-a' }, { name: 'Project B', root: '/project-b' }],
      providers: [{ id: 'relay', label: 'Suite relay' }],
      agents: [{ id: 'reviewer', name: 'Reviewer' }], skills: [{ id: 'audit', name: 'audit', description: 'Read only guidance' }], multiAgentRoles: [{ id: 'reviewer', title: 'Reviewer role', enabled: true }, { id: 'tester', title: 'Test role', enabled: true }, { id: 'judge', title: 'Disabled judge', enabled: false }],
      toolChoices: [{ name: 'read_file', description: 'Read project files' }, { name: 'run_command', description: 'Run an approved command' }],
      taskTemplates: [{ id: 'mux_template_security', name: 'Security review', title: 'Review API security', goal: 'Inspect authentication boundaries.', agentId: 'reviewer', priority: 'high', labels: ['security'], dueDate: '', providerId: 'relay', modelId: 'security-model', mode: 'build', skillNames: ['audit'], sharedSkillRefs: [], toolNames: ['read_file'], edits: false, commands: true, multiAgent: true, multiAgentRoles: ['reviewer'], verificationCommands: [{ name: 'policy tests', command: 'npm', args: ['test'], cwd: '.', timeout: 5000 }], maxRunSeconds: 120, resumeOnRateLimit: false, reviewRequired: true }],
      fleet: [
        { id: 'mux_attention', title: 'Needs approval', status: 'failed', workspace: 'Project B', workspaceRoot: '/project-b', lastMessage: 'Provider needs attention', hasSession: true, updatedAt: 20 },
        { id: 'mux_question', title: 'Needs answer', status: 'paused', pendingQuestion: 'Which module should I inspect?', workspace: 'Project C', workspaceRoot: '/project-c', hasSession: true, updatedAt: 15 },
        { id: 'mux_review', title: 'Review API', status: 'completed', workspace: 'Project A', workspaceRoot: '/project-a', lastMessage: 'Ready to review', hasSession: true, updatedAt: 10 },
      ],
      autoApproveDefault: true, autoApproveRuns: false,
      globalPermissionDefaults: { edits: false, commands: false, autoApproveRun: true },
      workspacePermissionOverrides: { edits: true },
      workspacePermissionDefaults: { edits: true, commands: false, autoApproveRun: false },
      newTaskPermissionOverrides: {},
      newTaskDefaults: { edits: false, commands: false, autoApproveRun: false },
      tasks: [{ id: 'mux_1', title: 'Review API', goal: 'Inspect the API change', executor: 'builtin', autoApproveRun: null, agentId: 'reviewer', providerId: 'relay', skillNames: [], status: 'queued', dependsOn: [], edits: false, commands: false, multiAgent: true, multiAgentRoles: ['reviewer'], reviewRequired: true, maxRunSeconds: 30, sessionId: '', outputTail: 'Restored CLI output', lastMessage: '' }],
    } })));
    assert.equal(await page.locator('.task-card').count(), 1, errors.join(' | '));
    assert.equal(await page.locator('.auto-approve-scopes input[type=radio]').count(), 4, 'Global, Workspace, Selected task and New task are mutually exclusive settings targets');
    assert.equal(await page.locator('#permission-scope-global').isChecked(), true, 'Global is the initial target when no webview scope has been saved');
    await page.locator('#permission-scope-global').check();
    await page.locator('#new-task-default-edits').check();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'setPermissionSetting', scope: 'global', field: 'edits', enabled: true });
    await page.locator('#permission-scope-workspace').check();
    await page.locator('#new-task-default-tools').check();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'setPermissionSetting', scope: 'workspace', field: 'commands', enabled: true });
    await page.locator('#permission-edits-inherit').click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'setPermissionSetting', scope: 'workspace', field: 'edits', enabled: null });
    await page.locator('#permission-scope-task').check();
    await page.locator('#new-task-default-auto-approve').check();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'setPermissionSetting', scope: 'task', field: 'autoApproveRun', enabled: true, id: 'mux_1' });
    await page.locator('.header-more-tools > summary').click();
    await page.evaluate(() => { window.__confirmCalls = 0; });
    await page.locator('#remove-all-tasks').click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'removeAllTasks', expectedTaskIds: ['mux_1'] });
    await page.locator('#reset-workspace').click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'resetWorkspace', expectedTaskIds: ['mux_1'] });
    assert.equal(await page.evaluate(() => window.__confirmCalls), 0, 'destructive actions use the host confirmation dialog, not a webview confirm()');
    await page.locator('.header-more-tools > summary').click();
    assert.equal(await page.locator('#workspace-picker').count(), 0, 'project selection is kept out of the header');
    if (process.env.MUX_SCREENSHOT_DIR) {
      const out = name => path.join(process.env.MUX_SCREENSHOT_DIR, name);
      await page.setViewportSize({ width: 1800, height: 1000 });
      await page.locator('#tab-fleet').click(); await page.locator('[data-fleet-filter="all"]').click();
      await page.screenshot({ path: out('agent-multiplexer-fleet.png'), fullPage: true });
      await page.locator('#tab-attention').click();
      await page.screenshot({ path: out('agent-multiplexer-attention.png'), fullPage: true });
      await page.locator('#tab-fleet').click(); await page.locator('[data-fleet-filter="attention"]').click();
      const boardScreenshotTasks = [
        ['shot_draft', 'Define migration scope', 'List the modules and interfaces included in the migration.', 'draft'],
        ['shot_queued', 'Inspect compatibility', 'Check current API usage and identify compatibility constraints.', 'queued'],
        ['shot_running', 'Implement adapter', 'Build the compatibility adapter and keep the public API stable.', 'running'],
        ['shot_review', 'Review test results', 'Inspect the saved implementation result before downstream work starts.', 'review'],
        ['shot_failed', 'Resolve provider issue', 'Inspect the failed attempt and decide whether to resume it.', 'failed'],
        ['shot_done', 'Document the rollout', 'Write down release and migration steps.', 'completed'],
      ].map(([id, title, goal, status], index) => ({ id, title, goal, status, priority: index === 4 ? 'high' : 'normal', agentId: index % 2 ? 'reviewer' : '', providerId: 'default', executor: 'builtin', edits: status === 'running', commands: false, dependsOn: [], skillNames: [], toolNames: null, updatedAt: 1000 - index }));
      await page.evaluate(tasks => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Atlas', workspaceRoot: '/atlas', hasWorkspace: true, tasks } })), boardScreenshotTasks);
      await page.locator('#tab-board').click(); await page.locator('#kanban-view-button').click();
      assert.equal(await page.locator('.kanban-task-head').first().evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length), 1, 'task card headings use one readable column');
      assert.ok(await page.locator('.kanban-task-head').first().evaluate(node => { const title = node.querySelector(':scope > strong').getBoundingClientRect(), controls = node.querySelector('.kanban-task-head-controls').getBoundingClientRect(); return title.width > 180 && controls.top >= title.bottom; }), 'the task title gets the full card width before its actions');
      await page.screenshot({ path: out('agent-multiplexer-board.png'), fullPage: true });
      await page.setViewportSize({ width: 1100, height: 900 });
      await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, workspaces: [{ name: 'Project A', root: '/project-a' }, { name: 'Project B', root: '/project-b' }], providers: [{ id: 'relay', label: 'Suite relay' }], agents: [{ id: 'reviewer', name: 'Reviewer' }], skills: [{ id: 'audit', name: 'audit', description: 'Read only guidance' }], multiAgentRoles: [{ id: 'reviewer', title: 'Reviewer role', enabled: true }, { id: 'tester', title: 'Test role', enabled: true }, { id: 'judge', title: 'Disabled judge', enabled: false }], fleet: [
        { id: 'mux_attention', title: 'Needs approval', status: 'failed', workspace: 'Project B', workspaceRoot: '/project-b', lastMessage: 'Provider needs attention', hasSession: true, updatedAt: 20 },
        { id: 'mux_question', title: 'Needs answer', status: 'paused', pendingQuestion: 'Which module should I inspect?', workspace: 'Project C', workspaceRoot: '/project-c', hasSession: true, updatedAt: 15 },
        { id: 'mux_review', title: 'Review API', status: 'completed', workspace: 'Project A', workspaceRoot: '/project-a', lastMessage: 'Ready to review', hasSession: true, updatedAt: 10 },
      ], tasks: [{ id: 'mux_1', title: 'Review API', goal: 'Inspect the API change', agentId: 'reviewer', providerId: 'relay', skillNames: [], status: 'queued', dependsOn: [], edits: false, commands: false, multiAgent: true, multiAgentRoles: ['reviewer'], reviewRequired: true, maxRunSeconds: 30, sessionId: '', lastMessage: '' }] } })));
    }
    await page.locator('#global-task-config').click();
    await page.locator('#task-template').selectOption('mux_template_security');
    assert.equal(await page.locator('#edit-task-template').isEnabled(), true, 'saved global templates can be opened in the detailed editor');
    await page.locator('#edit-task-template').click();
    assert.equal(await page.locator('#task-config-dialog').isVisible(), true);
    assert.equal(await page.locator('#save-task').evaluate(node => node.parentElement.classList.contains('editor-actions')), true, 'Save appears with the task actions at the bottom of the editor');
    await page.setViewportSize({ width: 390, height: 800 });
    await page.locator('#task-config-dialog > .editor').evaluate(node => { node.scrollTop = node.scrollHeight; });
    assert.ok(await page.locator('#save-task').evaluate(node => { const rect = node.getBoundingClientRect(); return rect.top >= 0 && rect.bottom <= innerHeight; }), 'the mobile Save action is visible at the end of the editor');
    await page.locator('#task-config-dialog > .editor').evaluate(node => { node.scrollTop = 0; });
    await page.setViewportSize({ width: 1100, height: 900 });
    assert.equal(await page.locator('.global-template-editor-banner').isVisible(), true);
    assert.equal(await page.locator('#queue-task').isVisible(), false, 'editing a reusable template cannot queue a task');
    await page.locator('#task-advanced-meta > summary').click();
    await page.locator('#template-edit-name').fill('Security and API review');
    await page.locator('#title').fill('Review API security controls');
    await page.locator('#goal').fill('Check authorization behavior and its regressions.');
    await page.locator('#model').fill('security-model-v2');
    await page.locator('#edits').uncheck();
    await page.locator('#verification-commands').fill(JSON.stringify([{ name: 'security tests', command: 'npm', args: ['run', 'test:security'], cwd: '.', timeout: 8000 }]));
    assert.equal(await page.locator('#template-edit-name').inputValue(), 'Security and API review');
    await page.locator('#save-task').click();
    const updatedTemplate = await page.evaluate(() => window.__posted.at(-1));
    assert.equal(updatedTemplate.command, 'updateTaskTemplate'); assert.equal(updatedTemplate.id, 'mux_template_security');
    assert.equal(updatedTemplate.name, 'Security and API review'); assert.equal(updatedTemplate.task.title, 'Review API security controls');
    assert.equal(updatedTemplate.task.modelId, 'security-model-v2'); assert.equal(updatedTemplate.task.edits, false);
    assert.equal(updatedTemplate.task.commands, true); assert.equal(updatedTemplate.task.maxRunSeconds, 120);
    assert.deepEqual(updatedTemplate.task.verificationCommands, [{ name: 'security tests', command: 'npm', args: ['run', 'test:security'], cwd: '.', timeout: 8000 }]);
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'globalTaskTemplateSaved', id: 'mux_template_security', name: 'Security and API review' } })));
    assert.equal(await page.locator('#task-config-dialog').evaluate(node => node.open), false);
    await page.locator('#tab-fleet').click();
    assert.equal(await page.locator('#fleet').isVisible(), true, 'Fleet has its own full-page tab');
    assert.equal(await page.locator('#fleet').getAttribute('aria-labelledby'), 'tab-fleet');
    assert.equal(await page.locator('main').isVisible(), false, 'Fleet is separate from project-board content');
    assert.equal(await page.locator('.fleet-card').count(), 2, 'Fleet filter defaults to actionable work');
    await page.locator('#tab-attention').click();
    assert.equal(await page.locator('#fleet-title').innerText(), 'Attention');
    assert.equal(await page.locator('#fleet').getAttribute('aria-labelledby'), 'tab-attention');
    assert.equal(await page.locator('.fleet-card').count(), 2, 'Attention shows every task needing user action');
    assert.equal(await page.locator('#fleet-filters').isVisible(), false, 'Attention is an unfiltered action inbox');
    const approvalCard = page.locator('.fleet-card').filter({ hasText: 'Needs approval' });
    assert.equal(await approvalCard.locator('.fleet-info .fleet-discussion-action').count(), 0, 'discussion is grouped with the other task actions');
    assert.equal(await approvalCard.locator('> .actions .fleet-discussion-action').count(), 1);
    await page.setViewportSize({ width: 390, height: 800 });
    const mobileFleetFilterGap = await page.evaluate(() => document.querySelector('#fleet-filters').getBoundingClientRect().top - document.querySelector('#fleet-context').getBoundingClientRect().bottom);
    assert.ok(mobileFleetFilterGap < 40, `mobile Fleet filters should follow the heading without reserved desktop height (gap=${mobileFleetFilterGap})`);
    assert.equal(await approvalCard.evaluate(node => getComputedStyle(node).flexDirection), 'column', 'mobile Attention cards place all details above their actions');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.setViewportSize({ width: 1100, height: 900 });
    const manyAttention = Array.from({ length: 125 }, (_, index) => ({ id: `attention_item_${index}`, title: `Needs input ${index + 1}`, status: 'failed', workspace: `Project ${index % 4 + 1}`, workspaceRoot: `/attention-project-${index % 4 + 1}`, updatedAt: 1000 - index }));
    await page.evaluate((fleet) => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, fleet, tasks: [] } })), manyAttention);
    assert.equal(await page.locator('.fleet-card').count(), 125, 'the Attention tab has no client-side task cutoff');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, fleet: [
      { id: 'mux_attention', title: 'Needs approval', status: 'failed', workspace: 'Project B', workspaceRoot: '/project-b', lastMessage: 'Provider needs attention', hasSession: true, updatedAt: 20 },
      { id: 'mux_question', title: 'Needs answer', status: 'paused', pendingQuestion: 'Which module should I inspect?', workspace: 'Project C', workspaceRoot: '/project-c', hasSession: true, updatedAt: 15 },
      { id: 'mux_review', title: 'Review API', status: 'completed', workspace: 'Project A', workspaceRoot: '/project-a', lastMessage: 'Ready to review', hasSession: true, updatedAt: 10 },
      { id: 'mux_interrupted_handoff', title: 'Interrupted handoff', status: 'interrupted', workspace: 'Project D', workspaceRoot: '/project-d', hasSession: true, pendingHandoffDetails: [{ id: 'handoff_interrupt', kind: 'handoff', status: 'pending', text: 'Use the reviewed API contract.', senderTitle: 'API planner' }], updatedAt: 9 },
    ], tasks: [{ id: 'mux_1', title: 'Review API', goal: 'Inspect the API change', agentId: 'reviewer', providerId: 'relay', skillNames: [], status: 'queued', dependsOn: [], edits: false, commands: false, multiAgent: true, multiAgentRoles: ['reviewer'], reviewRequired: true, maxRunSeconds: 30, sessionId: '', lastMessage: '' }] } })));
    const interruptedHandoff = page.locator('.fleet-card').filter({ hasText: 'Interrupted handoff' });
    assert.equal(await interruptedHandoff.getByRole('button', { name: /Accept .*handoff.*next explicit run/ }).isEnabled(), true, 'an interrupted task can accept a handoff for its next explicit resume');
    await interruptedHandoff.getByRole('button', { name: /Accept .*handoff.*next explicit run/ }).click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'updateFleetInboxMessage', id: 'mux_interrupted_handoff', messageId: 'handoff_interrupt', workspaceRoot: '/project-d', status: 'accepted' });
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, fleet: [{ id: 'mux_interrupted_handoff', title: 'Interrupted handoff', status: 'interrupted', workspace: 'Project D', workspaceRoot: '/project-d', hasSession: true, pendingHandoffDetails: [{ id: 'handoff_interrupt', kind: 'handoff', status: 'pending', text: 'Use the reviewed API contract.', senderTitle: 'API planner' }], updatedAt: 9 }], tasks: [] } })));
    await page.locator('.fleet-card').filter({ hasText: 'Interrupted handoff' }).getByRole('button', { name: /Dismiss handoff/ }).click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'updateFleetInboxMessage', id: 'mux_interrupted_handoff', messageId: 'handoff_interrupt', workspaceRoot: '/project-d', status: 'dismissed' });
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, fleet: [
      { id: 'mux_attention', title: 'Needs approval', status: 'failed', workspace: 'Project B', workspaceRoot: '/project-b', lastMessage: 'Provider needs attention', hasSession: true, updatedAt: 20 },
      { id: 'mux_question', title: 'Needs answer', status: 'paused', pendingQuestion: 'Which module should I inspect?', workspace: 'Project C', workspaceRoot: '/project-c', hasSession: true, updatedAt: 15 },
      { id: 'mux_review', title: 'Review API', status: 'completed', workspace: 'Project A', workspaceRoot: '/project-a', lastMessage: 'Ready to review', hasSession: true, updatedAt: 10 },
    ], tasks: [] } })));
    await page.locator('#tab-board').click();
    await page.locator('#kanban-view-button').click();
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks: [] } })));
    assert.equal(await page.locator('.kanban-board-empty [role="heading"]').innerText(), 'Start with one clear task', 'an empty project board gives a direct first step');
    assert.equal(await page.locator('#open-task-config').isVisible(), false, 'the toolbar does not repeat the empty-state quick-task action');
    assert.equal(await page.locator('#open-advanced-task-config').isVisible(), true, 'advanced task setup remains available on an empty board');
    assert.equal(await page.locator('.kanban-board-empty').getByRole('button', { name: 'Create a quick task from the empty Kanban board' }).isVisible(), true);
    assert.equal(await page.locator('.kanban-board-empty').getByRole('button', { name: 'Plan a team' }).isVisible(), true, 'empty-board planning stays available as an alternative');
    assert.equal(await page.locator('#queue-all-pending-header').isDisabled(), true, 'an empty board cannot queue or start work');
    await page.locator('#open-team-planner').click();
    assert.equal(await page.locator('#team-goal').isVisible(), true, 'team planning starts with an outcome field');
    assert.equal(await page.locator('#team-plan-template').isVisible(), true, 'the optional shared task template is available before planning');
    assert.equal(await page.locator('#team-plan-apply-template').isChecked(), true);
    assert.equal(await page.locator('#create-team-plan').isEnabled(), true);
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'teamPlanReady', planId: 'mobile-plan', title: 'Release preparation', model: 'Fixture planner', agents: [], audit: { coverage: 'All launch steps are represented.', gaps: ['Confirm rollout owner'], risks: [], questionsForHuman: [], improvements: [] }, defaults: {}, tasks: [
      { title: 'Review current release requirements', goal: 'Inspect the existing release criteria and record gaps.', rationale: 'Establishes the current state.', dependsOnIndexes: [], agentId: '', multiAgent: false, multiAgentRoles: [], reviewRequired: false },
      { title: 'Prepare rollout and rollback checklist', goal: 'Write a concise checklist for deployment and recovery.', rationale: 'Depends on the confirmed requirements.', dependsOnIndexes: [0], agentId: '', multiAgent: false, multiAgentRoles: [], reviewRequired: true },
      { title: 'Document release handoff', goal: 'Summarize owners and decision points.', rationale: 'Can proceed independently.', dependsOnIndexes: [], agentId: '', multiAgent: false, multiAgentRoles: [], reviewRequired: false },
    ] } })));
    assert.equal(await page.locator('.team-plan-card').count(), 3, 'a generated team plan renders editable task cards');
    assert.equal(await page.locator('#save-team-plan').isVisible(), true);
    assert.equal(await page.locator('#save-team-plan').innerText(), 'Add tasks as drafts', 'reviewing the proposal keeps save distinct from execution');
    assert.equal(await page.locator('#save-team-plan').evaluate(node => node.parentElement.classList.contains('team-plan-final-actions')), true, 'the save action follows the proposal instead of staying above it');
    await page.setViewportSize({ width: 390, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'the mobile Team planner has no horizontal page overflow');
    assert.ok(await page.locator('#create-team-plan').evaluate(node => { const rect = node.getBoundingClientRect(); return rect.width > 0 && rect.right <= innerWidth; }), 'the planning action fits within the mobile panel');
    assert.ok(await page.locator('.team-plan-card').evaluateAll(cards => cards.every(card => card.getBoundingClientRect().width <= document.querySelector('#team-plan-preview').getBoundingClientRect().width)), 'editable plan cards stay within the mobile preview column');
    assert.equal((await page.locator('#team-plan-preview').evaluate(node => getComputedStyle(node).gridTemplateColumns.split(' ').length)), 1, 'mobile plan previews use one readable card column');
    await page.evaluate(() => { const preview = document.querySelector('#team-plan-preview'); window.scrollTo(0, preview.offsetTop + preview.offsetHeight - innerHeight - 80); });
    assert.equal(await page.locator('.team-plan-final-actions').evaluate(node => getComputedStyle(node).position), 'sticky');
    assert.ok(await page.locator('#save-team-plan').evaluate(node => node.getBoundingClientRect().bottom <= innerHeight), 'the sticky draft action stays reachable near the end of a mobile proposal');
    await page.locator('#open-team-planner').focus(); await page.keyboard.press('Home');
    assert.equal(await page.locator('#tab-board').getAttribute('aria-selected'), 'true', 'Home reaches the first tab from the keyboard');
    await page.waitForFunction(() => document.querySelector('.multiplexer-tabs-scroll-hint').innerText === 'More tabs →');
    assert.equal(await page.locator('.multiplexer-tabs-scroll-hint').innerText(), 'More tabs →');
    await page.keyboard.press('End');
    const lastTab = page.locator('.multiplexer-tabs [role="tab"]').last();
    assert.equal(await lastTab.getAttribute('aria-selected'), 'true', 'End reaches the last tab from the keyboard');
    await page.waitForFunction(() => document.querySelector('.multiplexer-tabs-scroll-hint').innerText === '← More tabs');
    assert.equal(await page.locator('.multiplexer-tabs-scroll-hint').innerText(), '← More tabs');
    assert.ok(await lastTab.evaluate(node => { const tab = node.getBoundingClientRect(), nav = node.parentElement.getBoundingClientRect(); return tab.left >= nav.left && tab.right <= nav.right; }), 'the selected overflow tab scrolls fully into view');
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.locator('#tab-board').click();
    const manyDrafts = Array.from({ length: 36 }, (_, index) => ({ id: `board_visible_${index}`, title: `Visible board task ${index + 1}`, goal: 'Confirm every task stays reachable in its lane.', status: index === 0 ? 'failed' : 'draft', priority: index === 0 ? 'urgent' : 'normal', dueDate: index === 0 ? '2000-01-01' : '', messages: index === 0 ? [
      { id: 'board_handoff_0', kind: 'handoff', status: 'pending', text: 'Please inspect the compatibility edge case.', senderTaskId: 'upstream_0', senderAgentId: 'reviewer', senderAgentKey: 'reviewer', senderTitle: 'Compatibility research' },
      { id: 'board_handoff_1', kind: 'handoff', status: 'pending', text: 'Also report the test coverage gap.', senderTaskId: 'upstream_1', senderAgentId: 'reviewer', senderAgentKey: 'reviewer', senderTitle: 'Test review' },
    ] : [], dependsOn: [], skillNames: [] }));
    await page.evaluate((tasks) => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks } })), manyDrafts);
    assert.equal(await page.locator('.kanban-task').count(), 36, 'the board renders all tasks without a hidden per-lane cutoff');
    assert.match(await page.locator('.kanban-task[data-task-id="board_visible_0"] .kanban-attention-label').textContent(), /Review handoff/);
    assert.match(await page.locator('.kanban-task[data-task-id="board_visible_0"] .kanban-attention-additional').textContent(), /Inspect failed run.*Overdue/);
    assert.equal(await page.locator('.kanban-task[data-task-id="board_visible_0"] > .kanban-card-actions > button').first().textContent(), 'Review handoff', 'the primary card action matches its attention reason');
    const primaryInboxActions = page.locator('.kanban-task[data-task-id="board_visible_0"] > .kanban-pending-handoff .kanban-inbox-actions');
    assert.equal(await primaryInboxActions.getByRole('button', { name: /Accept for next run/ }).isVisible(), true, 'Kanban exposes safe acceptance directly on pending inbox messages');
    assert.equal(await primaryInboxActions.getByRole('button', { name: /^Dismiss/ }).isVisible(), true, 'Kanban exposes dismissal directly on pending inbox messages');
    assert.equal(await page.locator('.kanban-task[data-task-id="board_visible_0"] > .kanban-pending-handoff').count(), 1, 'the highest-priority inbox excerpt stays visible on the card');
    const additionalInbox = page.locator('.kanban-task[data-task-id="board_visible_0"] .kanban-more-inbox');
    assert.equal(await additionalInbox.locator('.kanban-pending-handoff').isVisible(), false, 'additional inbox excerpts stay collapsed until requested');
    await additionalInbox.locator('summary').click();
    assert.equal(await additionalInbox.locator('.kanban-pending-handoff').isVisible(), true, 'additional inbox messages and their actions remain directly reachable');
    const postedBeforeInboxReview = await page.evaluate(() => window.__posted.length);
    await page.locator('.kanban-task[data-task-id="board_visible_0"] > .kanban-card-actions > button').first().click();
    assert.match(await page.evaluate(() => document.activeElement?.getAttribute('aria-label') || ''), /^Accept for next run · handoff/, 'Review handoff reveals and focuses its matching safe decision');
    assert.equal(await page.evaluate(() => window.__posted.length), postedBeforeInboxReview, 'opening a handoff for review does not accept or dismiss it');
    await primaryInboxActions.getByRole('button', { name: /Accept for next run/ }).click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'acceptTaskMessage', id: 'board_visible_0', messageId: 'board_handoff_0' }, 'accepting an inbox message from Kanban does not start a task');
    await page.locator('.kanban-task[data-task-id="board_visible_1"]').focus();
    const agentRecoveryTasks = manyDrafts.map((task, index) => index === 1 ? { ...task, status: 'failed', executor: 'builtin', attemptHistory: [] } : task);
    await page.evaluate((tasks) => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, taskRecoveryLimit: 3, taskAttemptLimit: 20, multiAgentRoles: [{ id: 'reviewer', title: 'Reviewer', enabled: true }, { id: 'tester', title: 'Tester', enabled: true }], tasks } })), agentRecoveryTasks);
    const agentRecoveryButton = page.locator('.kanban-task[data-task-id="board_visible_1"] .kanban-failure-summary [data-task-recovery]');
    assert.equal(await agentRecoveryButton.textContent(), 'Auto resolve', 'failed built-in task cards expose bounded agent recovery separately from retry');
    assert.match(await agentRecoveryButton.getAttribute('title'), /Resolution Board.*up to 3 corrections.*existing permissions and approvals/);
    await agentRecoveryButton.click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'autoResolveTask', id: 'board_visible_1', limit: 3 });
    const recoveryState = { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, taskRecoveryLimit: 3, taskAttemptLimit: 20, recoveringTaskIds: ['board_visible_1'], taskRecoveryProgress: { board_visible_1: { attempt: 1, limit: 3 } }, tasks: agentRecoveryTasks };
    await page.evaluate((data) => window.dispatchEvent(new MessageEvent('message', { data })), recoveryState);
    assert.equal(await page.locator('.kanban-task[data-task-id="board_visible_1"] .kanban-failure-summary strong').first().textContent(), 'Resolution Board · attempt 1 of 3');
    assert.equal(await page.locator('.kanban-task[data-task-id="board_visible_1"] .kanban-failure-summary [data-task-control="stopTask"]').textContent(), 'Stop recovery', 'the stop action stays visible between attempts');
    await page.evaluate((tasks) => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, recoveringTaskIds: [], taskRecoveryProgress: {}, tasks } })), agentRecoveryTasks);
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskRecoverySettled', id: 'board_visible_1', status: 'failed', attemptsMade: 1, limit: 3, text: 'Agent recovery stopped.' } })));
    assert.equal(await page.locator('.kanban-task[data-task-id="board_visible_1"] .kanban-failure-summary [data-task-recovery]').textContent(), 'Auto resolve', 'a failed recovery can be started again after its summary is shown');
    assert.equal(await page.evaluate(() => document.activeElement?.closest('.kanban-task')?.dataset.taskId), 'board_visible_1', 'live lane changes preserve focus on the same task');
    assert.ok(await page.locator('.kanban-task[data-task-id="board_visible_1"]').evaluate(node => { const board = node.closest('#kanban-board').getBoundingClientRect(), card = node.getBoundingClientRect(); return card.left >= board.left && card.right <= board.right; }), 'restored task focus scrolls its new lane into view');
    await page.evaluate((tasks) => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks } })), manyDrafts);
    await page.locator('#kanban-search').fill('no task can match this query');
    await page.waitForFunction(() => document.querySelector('#kanban-result-count')?.textContent.includes('No tasks match'), null, { timeout: 5000 });
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'kanban-search', 'typing a board search keeps focus in the search field');
    assert.match(await page.locator('#kanban-result-count').innerText(), /No tasks match/, 'the board reports when the search has no matches');
    assert.equal(await page.locator('#kanban-reset').isVisible(), true, 'the clear-search recovery action appears when no tasks match');
    await page.locator('#kanban-search').fill('');
    await page.waitForFunction(() => document.querySelectorAll('#kanban-board .kanban-task').length === 36);
    await page.locator('#kanban-compact-visible').focus(); await page.keyboard.press('Enter');
    assert.equal(await page.locator('.kanban-task.is-compact').count(), 36, 'the board can compact every visible task in one action');
    const compactReviewCard = page.locator('.kanban-task[data-task-id="board_visible_0"]');
    assert.equal(await compactReviewCard.locator('.kanban-task-status').isVisible(), true, 'compact cards retain task state');
    assert.equal(await compactReviewCard.locator('.priority-badge').isVisible(), true, 'compact cards retain task priority');
    assert.equal(await compactReviewCard.locator('.kanban-attention-label').isVisible(), true, 'compact cards retain human attention cues');
    assert.equal(await compactReviewCard.locator('.kanban-attention-additional').isVisible(), false, 'compact cards keep secondary attention details out of the scan line');
    assert.equal(await compactReviewCard.locator(':scope > .kanban-card-actions > button:first-child').isVisible(), true, 'compact cards retain their open/review action');
    assert.equal(await compactReviewCard.locator(':scope > .kanban-card-actions > button[data-compact-primary]').textContent(), 'Review handoff', 'compact attention cards prioritize reviewing the pending human decision');
    assert.equal(await compactReviewCard.locator(':scope > .kanban-card-actions > button[data-compact-primary]').isVisible(), true, 'the compact card attention action remains directly actionable');
    assert.equal(await compactReviewCard.locator(':scope > .kanban-card-actions > details').isVisible(), false, 'compact cards keep secondary collaboration actions collapsed');
    assert.equal(await page.locator('#kanban-compact-visible').evaluate(node => document.activeElement === node), true, 'keyboard focus stays on the bulk control when cards rerender');
    assert.equal(await page.locator('#kanban-compact-visible').innerText(), 'Expand visible cards', 'the bulk card control offers a direct way back');
    assert.equal(await page.locator('#kanban-board').getAttribute('aria-describedby'), 'kanban-keyboard-help', 'board instructions are included in the accessible description');
    assert.equal(await page.locator('#kanban-keyboard-help').getAttribute('aria-hidden'), null, 'keyboard instructions are available to assistive technology');
    assert.match(await page.locator('#kanban-keyboard-help').innerText(), /nearest task in next populated lane.*← \/ →/, 'the keyboard legend describes horizontal task navigation with the actual keys');
    assert.equal((await page.evaluate(() => window.__savedState.kanbanCollapsedTasks)).length, 36, 'bulk card density persists across webview reloads');
    await page.locator('.kanban-task[data-task-id="board_visible_0"] .kanban-task-compact-toggle').click();
    assert.equal(await compactReviewCard.locator('.kanban-attention-additional').isVisible(), true, 'expanded attention cards list secondary attention reasons');
    assert.equal(await compactReviewCard.locator('.kanban-task-head-controls .kanban-task-recovery-button').textContent(), 'Retry', 'the failed task keeps its explicit retry available after the attention review');
    assert.equal(await page.locator('#kanban-compact-visible').innerText(), 'Compact visible cards', 'the bulk control reflects per-task detail changes');
    await page.locator('#kanban-compact-visible').click();
    assert.equal(await page.locator('.kanban-task.is-compact').count(), 36, 'the bulk action can reapply compact layout after individual expansion');
    await page.locator('#kanban-compact-visible').click();
    assert.equal(await page.locator('.kanban-task.is-compact').count(), 0, 'all visible task details can be restored');
    assert.equal((await page.evaluate(() => window.__savedState.kanbanCollapsedTasks)).length, 0, 'restoring the cards clears the persisted compact selection');
    const laneRoutingTasks = [
      { id: 'lane_question', title: 'Question waiting', status: 'paused', pendingQuestion: 'Which module should I inspect?' },
      { id: 'lane_resolution_input', title: 'Resolution Board needs input', status: 'paused', resolutionBoard: { status: 'needs_input', summary: 'A report needs review.' } },
      { id: 'lane_handoff', title: 'Handoff waiting', status: 'running', messages: [{ id: 'lane_message', kind: 'handoff', status: 'pending', text: 'Review the affected module.' }] },
      { id: 'lane_failed', title: 'Failed task', status: 'failed' },
      { id: 'lane_cancelled', title: 'Cancelled task', status: 'cancelled' },
      { id: 'lane_interrupted', title: 'Interrupted task', status: 'interrupted' },
      { id: 'lane_review', title: 'Result review', status: 'review' },
      { id: 'lane_overdue', title: 'Overdue draft', status: 'draft', dueDate: '2000-01-01' },
      { id: 'lane_paused', title: 'Paused without question', status: 'paused' },
      { id: 'lane_completed', title: 'Completed task', status: 'completed', dueDate: '2000-01-01' },
    ].map(task => ({ priority: 'normal', dependsOn: [], ...task }));
    await page.evaluate(tasks => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks } })), laneRoutingTasks);
    const inLane = (lane, id) => page.locator(`.kanban-column[data-lane-key="${lane}"] .kanban-task[data-task-id="${id}"]`).count();
    for (const id of ['lane_question', 'lane_resolution_input', 'lane_handoff', 'lane_failed', 'lane_cancelled', 'lane_interrupted']) {
      assert.equal(await inLane('attention', id), 1, `${id} appears in Needs attention while retaining its saved lifecycle status`);
    }
    assert.equal(await page.locator('.kanban-task[data-task-id="lane_failed"] .kanban-task-status').textContent(), 'Failed', 'attention placement does not replace the task lifecycle label');
    assert.equal(await page.locator('.kanban-task[data-task-id="lane_resolution_input"] .kanban-task-status').textContent(), 'Paused', 'Resolution Board attention preserves the paused lifecycle label');
    assert.match(await page.locator('.kanban-task[data-task-id="lane_resolution_input"]').innerText(), /Review Resolution Board input/, 'the board explains why the paused task needs attention');
    assert.equal(await inLane('review', 'lane_review'), 1, 'result approval remains in the Review lane');
    assert.equal(await inLane('backlog', 'lane_overdue'), 1, 'overdue-only work stays in its lifecycle lane');
    assert.equal(await inLane('in-progress', 'lane_paused'), 1, 'a paused session without a question stays in progress');
    assert.equal(await inLane('done', 'lane_completed'), 1, 'completed work stays in Completed and is not overdue attention');
    await page.evaluate(tasks => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks } })), laneRoutingTasks.map(task => task.id === 'lane_question' ? { ...task, pendingQuestion: '' } : task));
    assert.equal(await inLane('in-progress', 'lane_question'), 1, 'answering a question returns a paused task to its lifecycle lane');
    await page.evaluate(tasks => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks } })), manyDrafts);
    assert.equal(await page.locator('.kanban-task').count(), 36, 'the board returns to its original task set after lane routing checks');
    await page.locator('#tab-fleet').click();
    assert.equal(await page.locator('#queue-all-pending-header').isVisible(), true, 'the global queue shortcut remains available outside the Board');
    await page.locator('#tab-board').click();
    assert.equal(await page.locator('#queue-all-pending-header').isVisible(), true, 'the sticky header queue action stays available on the Board');
    assert.equal(await page.locator('#queue-all-pending').isHidden(), true, 'the Board does not duplicate its sticky queue action');
    assert.equal(await page.locator('#queue-all-pending-header').isEnabled(), true, 'active drafts enable the sticky queue action');
    await page.locator('#queue-all-pending-header').click();
    assert.equal((await page.evaluate(() => window.__posted.at(-1)?.command)), 'queueAllPendingAndRun');
    await page.evaluate((tasks) => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, queueActive: true, tasks } })), manyDrafts.map((task) => ({ ...task, status: 'queued' })));
    await page.evaluate((tasks) => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, queueActive: false, tasks } })), manyDrafts.map((task) => ({ ...task, status: 'queued' })));
    assert.equal(await page.locator('#kanban-result-count').innerText(), '36 tasks');
    assert.equal(await page.locator('.kanban-column[aria-label="Backlog lane"]').evaluate(node => getComputedStyle(node).maxHeight), 'none');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, agents: [{ id: 'reviewer', name: 'Reviewer' }], tasks: [{ id: 'mux_1', title: 'Review API', goal: 'Inspect the API change', agentId: 'reviewer', providerId: 'relay', skillNames: [], status: 'queued', dependsOn: [], edits: false, commands: false, multiAgent: true, multiAgentRoles: ['reviewer'], reviewRequired: true, maxRunSeconds: 30, sessionId: '', outputTail: 'Restored CLI output', lastMessage: '' }] } })));
    await page.locator('#tab-info').click();
    assert.equal(await page.locator('#workspace-info-panel').isVisible(), true);
    assert.match(await page.locator('.workspace-info-card').first().innerText(), /Project A[\s\S]*Tasks 1[\s\S]*completed 1/);
    await page.locator('#toggle-fullscreen').click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'toggleFullscreen', enabled: true });
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'fullscreenChanged', enabled: true } })));
    assert.equal(await page.locator('#toggle-fullscreen').textContent(), 'Exit full screen');
    await page.locator('#toggle-fullscreen').click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'toggleFullscreen', enabled: false });
    await page.locator('#tab-board').click();
    await page.locator('#workspace-projects').click();
    assert.equal(await page.locator('#workspace-projects-panel').isVisible(), true);
    assert.equal(await page.locator('.workspace-project-card').count(), 2);
    assert.match(await page.locator('.workspace-project-card').first().locator('h3').textContent(), /^<default>/);
    assert.equal(await page.locator('.workspace-project-card').first().getByRole('button', { name: 'Current project' }).isDisabled(), true);
    assert.equal(await page.locator('#add-workspace-project').isEnabled(), true);
    await page.locator('#add-workspace-project').click();
    assert.equal((await page.evaluate(() => window.__posted.at(-1))).command, 'addWorkspaceProject');
    await page.locator('.workspace-project-card').nth(1).getByRole('button', { name: 'Remove from workspace' }).click();
    assert.equal((await page.evaluate(() => window.__posted.at(-1))).command, 'removeWorkspaceProject');
    await page.locator('#tab-board').click();
    assert.equal(await page.locator('#kanban-first-run').isHidden(), true, 'queued work dismisses the first-use guide');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, agents: [{ id: 'reviewer', name: 'Reviewer' }], multiAgentRoles: [{ id: 'reviewer', title: 'Reviewer role', enabled: true }, { id: 'tester', title: 'Test role', enabled: true }, { id: 'judge', title: 'Disabled judge', enabled: false }], tasks: [{ id: 'mux_1', title: 'Review API', goal: 'Inspect the API change', agentId: 'reviewer', providerId: 'relay', skillNames: [], status: 'draft', dependsOn: [], edits: false, commands: false, multiAgent: true, multiAgentRoles: ['reviewer'], reviewRequired: true, maxRunSeconds: 30, sessionId: '', outputTail: 'Restored CLI output', lastMessage: '' }] } })));
    assert.equal(await page.locator('#kanban-first-run').isVisible(), true, 'draft-only boards keep the short save, queue and approve guide visible');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, agents: [{ id: 'reviewer', name: 'Reviewer' }], multiAgentRoles: [{ id: 'reviewer', title: 'Reviewer role', enabled: true }, { id: 'tester', title: 'Test role', enabled: true }, { id: 'judge', title: 'Disabled judge', enabled: false }], tasks: [{ id: 'mux_1', title: 'Review API', goal: 'Inspect the API change', agentId: 'reviewer', providerId: 'relay', skillNames: [], status: 'queued', dependsOn: [], edits: false, commands: false, multiAgent: true, multiAgentRoles: ['reviewer'], reviewRequired: true, maxRunSeconds: 30, sessionId: '', outputTail: 'Restored CLI output', lastMessage: '' }] } })));
    assert.equal(await page.locator('#task-graph svg').count(), 1, 'task board should render its visual graph');
    assert.match(await page.locator('.task-node[data-task-id="mux_1"] .task-node-runtime').textContent(), /Built-in · read-only · no commands · multi-agent/);
    assert.match(await page.locator('.task-node[data-task-id="mux_1"] .task-node-config').textContent(), /Suite relay · 0 skills/);
    assert.match(await page.locator('.task-node[data-task-id="mux_1"]').getAttribute('aria-label'), /agent reviewer.*Model Suite relay \(relay\)/s);
    await page.locator('#kanban-view-button').click();
    assert.match(await page.locator('#kanban-scroll-top').getAttribute('aria-description'), /Swipe or scroll horizontally.*Left and Right Arrow/s, 'lane navigation explains touch and keyboard gestures');
    assert.equal(await page.locator('.kanban-task-config').textContent(), 'Edit', 'Kanban task configuration has a clear text action');
    assert.equal(await page.locator('.kanban-task-delete').textContent(), 'Delete', 'Kanban task deletion has a clear text action');
    assert.equal(await page.locator('.kanban-task-compact-label').first().textContent(), 'Hide details', 'card detail density has a visible action label');
    assert.equal(await page.locator('.kanban-task-delete').count(), 1, 'Kanban task deletion is available at the card top');
    const partyRow = page.locator('.kanban-task[data-task-id="mux_1"] .kanban-task-owner');
    assert.equal(await partyRow.locator('.party-avatar-agent').count(), 1, 'the assigned agent has a stable avatar in the card ownership strip');
    assert.equal(await partyRow.locator('.party-avatar-delegate').count(), 1, 'selected delegated roles are visible beside the owner');
    assert.equal(await partyRow.locator('.party-avatar-human').count(), 1, 'the human review gate is visible in the card party');
    assert.equal(await page.locator('#kanban-first-run').isHidden(), true, 'the onboarding guide gets out of the way when work is queued or complete');
    assert.match(await partyRow.getAttribute('aria-label'), /Task party: Agent · Reviewer, delegated agents, human review gate/);
    assert.equal(await partyRow.evaluate((node) => node.previousElementSibling?.classList.contains('kanban-task-head')), true, 'the party strip appears immediately after the card title');
    await page.setViewportSize({ width: 390, height: 800 });
    const mobileLaneWidth = await page.locator('.kanban-column').first().evaluate(node => node.getBoundingClientRect().width);
    const mobileBoardWidth = await page.locator('#kanban-board').evaluate(node => node.clientWidth);
    assert.ok(mobileLaneWidth > mobileBoardWidth - 24 && mobileLaneWidth <= mobileBoardWidth, 'mobile Kanban shows one readable lane at a time');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'the owner/delegate/reviewer strip fits the mobile webview without page overflow');
    assert.ok(await partyRow.evaluate((node) => node.getBoundingClientRect().width <= node.parentElement.getBoundingClientRect().width), 'party identity stays within the card width on mobile');
    assert.ok(await page.locator('.kanban-task[data-task-id="mux_1"] .kanban-task-head').evaluate(node => { const title = node.querySelector(':scope > strong').getBoundingClientRect(), controls = node.querySelector('.kanban-task-head-controls').getBoundingClientRect(); return title.width >= node.clientWidth - 2 && controls.top >= title.bottom; }), 'mobile card actions stay below a full-width task title');
    await page.locator('.kanban-advanced-filters').evaluate(node => { node.open = true; });
    await page.locator('#kanban-priority-filter').selectOption('normal');
    await page.locator('#kanban-search').fill('Review API');
    await page.getByRole('button', { name: 'Clear Search: Review API filter' }).click();
    assert.equal(await page.locator('#kanban-search').inputValue(), '', 'clearing the search chip removes only its query');
    assert.equal(await page.locator('#kanban-priority-filter').inputValue(), 'normal', 'clearing the search chip preserves other filters');
    assert.equal(await page.locator('.kanban-filter-chip').evaluate(node => document.activeElement === node), true, 'chip clearing moves focus to the next active filter');
    await page.locator('#kanban-priority-filter').selectOption('all');
    await page.locator('#kanban-search').fill('x'.repeat(160));
    assert.equal(await page.locator('#kanban-active-filters').getAttribute('role'), 'group', 'active filter chips form a named accessible group');
    assert.equal(await page.locator('#kanban-active-filters').getAttribute('aria-label'), 'Active filters');
    assert.ok(await page.locator('.kanban-filter-chip').first().evaluate(node => node.getBoundingClientRect().width <= node.parentElement.getBoundingClientRect().width), 'a long active filter chip wraps within the mobile toolbar');
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), 'long active filters do not create horizontal page overflow');
    await page.locator('#kanban-search').fill('');
    await page.setViewportSize({ width: 1100, height: 900 });
    assert.match(await page.locator('.task-live-output pre').evaluate((node) => node.textContent), /Restored CLI output/, 'saved CLI output is restored from the task board');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'cliOutput', id: 'mux_1', event: { text: 'x'.repeat(15000) } } })));
    await page.waitForFunction(() => document.querySelector('.task-live-output pre')?.textContent.length === 12000);
    const liveOutput = page.locator('.task-card[data-task-id="mux_1"] .task-live-output');
    assert.equal(await liveOutput.evaluate((panel) => panel.open), true, 'first CLI output opens its task-local view');
    assert.equal(await liveOutput.locator('pre').evaluate((node) => node.textContent.length), 12000, 'the task-local terminal tail remains bounded');
    assert.match(await liveOutput.locator('summary').innerText(), /12[,.]000 character tail · saved with task/);
    await liveOutput.locator('pre').evaluate((node) => {
      window.__outputMutations = 0;
      window.__outputObserver = new MutationObserver((records) => { window.__outputMutations += records.length; });
      window.__outputObserver.observe(node, { childList: true, characterData: true, subtree: true });
    });
    await page.locator('#status').evaluate((node) => {
      window.__statusMutations = 0;
      window.__statusObserver = new MutationObserver((records) => { window.__statusMutations += records.length; });
      window.__statusObserver.observe(node, { childList: true, characterData: true, subtree: true });
    });
    await page.evaluate(() => { for (let i = 0; i < 50; i++) window.dispatchEvent(new MessageEvent('message', { data: { kind: 'cliOutput', id: 'mux_1', event: { text: `${i}:` + 'y'.repeat(500) } } })); });
    await page.waitForTimeout(40);
    assert.ok(await liveOutput.locator('pre').evaluate((node) => node.textContent.endsWith('49:' + 'y'.repeat(500))), 'batched stream tail contains the newest chunk');
    assert.ok(await page.evaluate(() => window.__outputMutations <= 2), 'a burst of stream chunks is committed to the DOM in a small number of animation-frame updates');
    assert.ok(await page.evaluate(() => window.__statusMutations <= 1), 'the global stream status is also coalesced across the burst');
    await liveOutput.locator('pre').evaluate(() => window.__outputObserver.disconnect());
    await page.locator('#status').evaluate(() => window.__statusObserver.disconnect());
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'state', running: false } })));
    assert.equal(await page.locator('.task-card[data-task-id="mux_1"] .task-live-output pre').evaluate((node) => node.textContent.length), 12000, 'task-local output survives task-card rerenders in this webview');
    assert.equal(await page.locator('#workspace-picker').count(), 0, 'project switching remains available from Projects');
    assert.equal(await page.locator('#agent option').count(), 2);
    assert.equal(await page.locator('#provider option').count(), 1);
    assert.deepEqual(await page.locator('#multi-agent-roles option').evaluateAll(nodes => nodes.map(node => [node.value, node.disabled])), [['reviewer', false], ['tester', false], ['judge', true]]);
    assert.deepEqual(await page.locator('#multi-agent-roles').evaluate(node => [...node.selectedOptions].map(item => item.value)), ['reviewer']);
    await page.locator('#tab-fleet').click();
    assert.equal(await page.locator('[data-fleet-filter=attention]').getAttribute('aria-pressed'), 'true', 'fresh Fleet sessions open on Needs you');
    await page.locator('.fleet-card').filter({ hasText: 'Needs approval' }).getByRole('button', { name: /Inspect failed run/ }).click();
    await page.locator('[data-fleet-filter="all"]').click();
    assert.equal(await page.locator('.fleet-card').count(), 3);
    await page.locator('#fleet-search').fill('not-a-real-task');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, fleet: [
      { id: 'mux_attention', title: 'Needs approval', status: 'failed', workspace: 'Project B', workspaceRoot: '/project-b', lastMessage: 'Provider needs attention', hasSession: true, updatedAt: 20 },
      { id: 'mux_question', title: 'Needs answer', status: 'paused', pendingQuestion: 'Which module should I inspect?', workspace: 'Project C', workspaceRoot: '/project-c', hasSession: true, updatedAt: 15 },
      { id: 'mux_review', title: 'Review API', status: 'completed', workspace: 'Project A', workspaceRoot: '/project-a', lastMessage: 'Ready to review', hasSession: true, updatedAt: 10 },
    ], agents: [{ id: 'reviewer', name: 'Reviewer' }], multiAgentRoles: [{ id: 'reviewer', title: 'Reviewer role', enabled: true }, { id: 'tester', title: 'Test role', enabled: true }, { id: 'judge', title: 'Disabled judge', enabled: false }], queueActive: false, activeTaskId: '', activeTaskIds: [], launchingTaskId: '', tasks: [{ id: 'mux_1', title: 'Review API', goal: 'Inspect the API change', agentId: 'reviewer', providerId: 'relay', skillNames: [], status: 'queued', dependsOn: [], edits: false, commands: false, multiAgent: true, multiAgentRoles: ['reviewer'], reviewRequired: true, maxRunSeconds: 30, sessionId: '', outputTail: 'Restored CLI output', lastMessage: '' }] } })));
    await page.locator('#fleet-return').click();
    assert.equal(await page.locator('#fleet-search').inputValue(), 'not-a-real-task', 'returning preserves the Fleet search');
    assert.equal(await page.locator('.fleet-return-note').count(), 1, 'a zero-result Fleet view explains its pinned return card');
    assert.equal(await page.locator('.fleet-card[data-fleet-task-id="mux_attention"]').count(), 1, 'the opened task remains reachable under a zero-result search');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'fleetProgress', item: { id: 'mux_attention', title: 'Needs approval', status: 'failed', lastMessage: 'Step 4: run npm test', updatedAt: 30, hasSession: true, workspace: 'Project B', workspaceRoot: '/project-b' } } })));
    assert.match(await page.locator('.fleet-card').allInnerTexts().then(text => text.join('\n')), /Step 4: run npm test/);
    await page.locator('#tab-board').click();
    await page.locator('.kanban-task-config').click();
    assert.equal((await page.evaluate(() => window.__posted.at(-1))).command, 'editTask');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'editTask', task: { id: 'mux_1', title: 'Review API', goal: 'Inspect the API change', status: 'queued', agentId: 'reviewer', providerId: 'relay', modelId: '', mode: 'build', executor: 'builtin', edits: false, commands: false, skillNames: [], toolNames: [], multiAgent: true, multiAgentRoles: ['reviewer'], reviewRequired: true, maxRunSeconds: 30, dependsOn: [] } } })));
    assert.equal(await page.locator('#task-config-dialog').evaluate(node => node.open), true, 'task configuration opens after the host returns the selected task');
    await page.locator('#title').fill('Unsaved title survives discovery');
    await page.locator('#goal').fill('Unsaved goal survives discovery');
    await page.locator('#task-advanced-meta').evaluate(node => { node.open = true; });
    for (const selector of ['#task-skills-config', '#task-permissions-config']) {
      const disclosure = page.locator(selector);
      if (!(await disclosure.evaluate((node) => node.open))) await disclosure.locator('> summary').click();
    }
    await page.locator('#skills input').check();
    await page.locator('#edits').check();
    await page.locator('#discover-task-tools').click();
    assert.equal((await page.evaluate(() => window.__posted.at(-1))).command, 'discoverTools');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'toolChoices', tools: [{ name: 'read_file', description: 'Read a workspace file' }, { name: 'search_files', description: 'Search workspace files' }] } })));
    assert.equal(await page.locator('#tool-names option').count(), 2);
    assert.equal(await page.locator('#resume-on-rate-limit').isChecked(), true, 'built-in tasks default to provider-reset recovery');
    assert.equal(await page.locator('#title').inputValue(), 'Unsaved title survives discovery');
    assert.equal(await page.locator('#goal').inputValue(), 'Unsaved goal survives discovery');
    assert.deepEqual(await page.locator('#skills input:checked').evaluateAll(nodes => nodes.map(node => node.value)), ['audit']);
    assert.equal(await page.locator('#edits').isChecked(), true);
    assert.equal(await page.getByLabel('Relay profile for this task').inputValue(), 'relay');
    await page.getByRole('button', { name: 'Close task configuration' }).click();
    const closeRequest = await page.evaluate(() => window.__posted.at(-1));
    assert.equal(closeRequest.command, 'confirmTaskEditorClose', 'closing dirty task settings asks the host before discarding them');
    await page.evaluate((requestId) => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskEditorCloseConfirmed', requestId, confirmed: true } })), closeRequest.requestId);
    assert.equal(await page.locator('#task-config-dialog').evaluate(node => node.open), false);
    await page.locator('#tab-fleet').click();
    await page.locator('#fleet-clear-filters').click();
    await page.locator('[data-fleet-filter="attention"]').click();
    assert.equal(await page.locator('.fleet-card').count(), 2, 'Needs you filter should isolate blocked work');
    await page.locator('.fleet-card').filter({hasText: 'Needs approval'}).getByRole('button', {name: /Inspect failed run for Needs approval/}).click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'openFleetTask', id: 'mux_attention', workspaceRoot: '/project-b', focusTaskCard: true, focusTaskDetails: true, focusDueDate: false, focusReviewResult: false });
    const questionCard = page.locator('.fleet-card').filter({hasText: 'Needs answer'});
    assert.match(await questionCard.innerText(), /Agent asks: Which module should I inspect\?/);
    await questionCard.getByRole('button', {name: /Answer question for Needs answer in Project C/}).click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'answerFleetTask', id: 'mux_question', workspaceRoot: '/project-c' });
    await page.locator('.fleet-card').filter({ hasText: 'Needs answer' }).getByRole('button', { name: /Defer Needs answer/ }).click();
    assert.match(await page.locator('#fleet-summary').textContent(), /1 needs you tasks shown/, 'deferring removes the question from the actionable result count');
    assert.equal(await page.locator('.fleet-card[data-fleet-task-id="mux_question"].fleet-return-target .fleet-deferred-label').count(), 1, 'the deferred task remains visible as a clearly labeled return target');
    await page.locator('#tab-attention').click();
    assert.equal(await page.locator('.fleet-card').count(), 2, 'Attention still includes deferred tasks that require a decision');
    await page.locator('#tab-fleet').click();
    await page.locator('[data-fleet-filter="all"]').click();
    await page.locator('#tab-board').click();
    const boardCard = page.locator('.kanban-task[data-task-id="mux_1"]');
    await boardCard.focus();
    await boardCard.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'runTask', id: 'mux_1' }, 'Enter activates the queued card’s primary Run action');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'editTask', task: { id: 'mux_1', title: 'Review API', goal: 'Inspect the API change', agentId: 'reviewer', providerId: 'relay', skillNames: [], status: 'queued', dependsOn: [], edits: false, commands: false, multiAgent: true, multiAgentRoles: ['reviewer'], maxRunSeconds: 30, sessionId: '', outputTail: 'Restored CLI output', lastMessage: '' } } })));
    await page.locator('#task-advanced-meta').evaluate(node => { node.open = true; });
    const verification = [{ name: 'unit', command: 'npm', args: ['test'], cwd: '.', timeout: 5000 }];
    assert.equal(await page.locator('#save-task').textContent(), 'Save task', 'existing task edits have a save action distinct from creating a draft');
    await page.locator('#edits').check(); await page.locator('#commands').check();
    await page.locator('#verification-commands').fill(JSON.stringify(verification));
    await page.locator('#save-task').click();
    const savedPermissions = (await page.evaluate(() => window.__posted.at(-1))).task;
    assert.equal(savedPermissions.edits, true); assert.equal(savedPermissions.commands, true);
    assert.deepEqual(savedPermissions.verificationCommands, verification);
    await page.evaluate(task => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskProgress', task: { ...task, status: 'queued' } } })), savedPermissions);
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskSaved', id: 'mux_1', action: 'saved' } })));
    await page.locator('#edits').uncheck(); await page.locator('#commands').uncheck(); await page.locator('#save-task').click();
    const disabledPermissions = (await page.evaluate(() => window.__posted.at(-1))).task;
    assert.equal(disabledPermissions.edits, false); assert.equal(disabledPermissions.commands, false);
    await page.evaluate(task => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskProgress', task: { ...task, status: 'queued' } } })), disabledPermissions);
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskSaved', id: 'mux_1', action: 'saved' } })));
    if (!(await page.locator('#task-skills-config').evaluate((node) => node.open))) await page.locator('#task-skills-config > summary').click();
    await page.locator('#skills input').check();
    await page.locator('#verification-commands').fill('[]');
    await page.locator('#executor').selectOption('cli');
    assert.equal(await page.locator('#resume-on-rate-limit').isDisabled(), true, 'provider reset resume is unavailable to external CLI tasks');
    await page.locator('#cli-executable').fill(process.execPath);
    await page.locator('#cli-args').fill(JSON.stringify(['--print', '{{goal}}']));
    await page.locator('#executor').selectOption('cli');
    await page.locator('#cli-executable').fill(process.execPath);
    await page.locator('#cli-args').fill(JSON.stringify(['--print', '{{goal}}']));
    await page.locator('#cli-mode').selectOption('terminal');
    await page.locator('#title').fill('Review the migration');
    await page.locator('#goal').fill('Inspect current source and report evidence.');
    await page.locator('#task-advanced-meta').evaluate(node => { node.open = true; });
    await page.getByRole('checkbox', { name: 'Test role' }).check();
    await page.locator('#save-task').click();
    const saved = await page.evaluate(() => window.__posted.at(-1));
    assert.equal(saved.command, 'saveTask');
    assert.deepEqual(saved.task.skillNames, ['audit']);
    assert.equal(saved.task.providerId, 'relay');
    assert.equal(saved.task.executor, 'cli');
    assert.equal(saved.task.cliMode, 'terminal');
    assert.deepEqual(saved.task.multiAgentRoles, ['reviewer', 'tester']);
    assert.equal(saved.task.resumeOnRateLimit, false);
    assert.deepEqual(saved.task.cli.args, ['--print', '{{goal}}']);
    await page.evaluate(task => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskProgress', task: { ...task, status: 'queued' } } })), saved.task);
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskSaved', id: 'mux_1', action: 'saved' } })));
    assert.equal(saved.task.executor, 'cli');
    assert.deepEqual(saved.task.cli.args, ['--print', '{{goal}}']);
    await page.locator('#schedule-at').fill('2027-01-01T10:00');
    await page.locator('#schedule-task').click();
    const scheduled = await page.evaluate(() => window.__posted.at(-1));
    assert.equal(scheduled.command, 'saveAndScheduleTask');
    assert.equal(scheduled.task.title, 'Review the migration');
    assert.equal(Date.parse(scheduled.scheduledAt), new Date('2027-01-01T10:00').getTime());
    await page.evaluate(task => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskProgress', task: { ...task, status: 'queued' } } })), scheduled.task);
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskSaved', id: 'mux_1', action: 'scheduled' } })));
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'state', running: true, tasks: [{ id: 'unrelated-controller-task' }] } })));
    assert.equal(await page.locator('.task-card').count(), 1, 'runtime state must not replace the multiplexer board');
    await page.locator('#run-task').click();
    const run = await page.evaluate(() => window.__posted.at(-1));
    assert.equal(run.command, 'saveAndRunTask');
    assert.equal(run.task.multiAgent, true);
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'launchingTask', id: 'mux_1' } })));
    await page.getByRole('button', { name: 'Close task configuration' }).click();
    const runEditorClose = await page.evaluate(() => window.__posted.at(-1));
    if (runEditorClose.command === 'confirmTaskEditorClose') {
      await page.evaluate((requestId) => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskEditorCloseConfirmed', requestId, confirmed: true } })), runEditorClose.requestId);
    }
    await page.waitForFunction(() => !document.querySelector('#task-config-dialog').open);
    await page.setViewportSize({ width: 390, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.locator('#workspace-projects').click();
    await page.getByRole('button', { name: 'Open project' }).click();
    assert.equal((await page.evaluate(() => window.__posted.at(-1))).command, 'selectWorkspace');
    assert.equal((await page.evaluate(() => window.__posted.at(-1))).root, '/project-b');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, queueActive: false, launchingTaskId: '', activeTaskId: '', activeTaskIds: [], tasks: ['one', 'two'].map((id) => ({ id, title: id, goal: 'Run', executor: 'cli', status: 'queued', dependsOn: [], skillNames: [], sessionId: '', ...(id === 'one' ? { usage: { calls: 2, failures: 1, retries: 1, elapsedMs: 1250, fields: { inputTokens: { tokens: 100, reports: 1 }, outputTokens: { tokens: 20, reports: 1 }, totalTokens: { tokens: 120, reports: 1 }, cachedInputTokens: { tokens: 0, reports: 0 }, reasoningTokens: { tokens: 0, reports: 0 } } } } : {}) })) } })));
    assert.match(await page.locator('#tasks').innerText(), /2 model attempts · 1 failed · 1 retries · 120 tokens · 1\.3 s/);
    await page.locator('#global-task-config').click();
    await page.locator('#parallel-cli').check();
    await page.locator('#tab-board').click();
    await page.locator('#queue-view-button').click();
    assert.equal(await page.locator('.task-queue-row').count(), 2, 'Queue view shows all project tasks');
    assert.equal(await page.locator('#task-queue-view').evaluate(node => getComputedStyle(node).maxHeight), 'none', 'Queue rows use page scrolling instead of a nested height cap');
    assert.equal(await page.locator('#task-queue-view').evaluate(node => getComputedStyle(node).overflowY), 'visible');
    await page.setViewportSize({ width: 390, height: 800 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), 'mobile Queue rows do not create horizontal page overflow');
    assert.ok(await page.locator('.task-queue-row').evaluateAll(rows => rows.every(row => row.getBoundingClientRect().width <= innerWidth)), 'each Queue row stays within the mobile panel width');
    await page.setViewportSize({ width: 1100, height: 900 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.locator('#kanban-view-button').click();
    await page.locator('#queue-all-pending-header').click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'queueAllPendingAndRun', parallelCli: true, parallelBuiltin: false, parallelCliLimit: 8 });
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, queueActive: true, activeTaskIds: [], tasks: [{ id: 'one', title: 'one', goal: 'Run', executor: 'cli', status: 'queued', dependsOn: [], skillNames: [], sessionId: '' }, { id: 'two', title: 'two', goal: 'Run', executor: 'cli', status: 'queued', dependsOn: [], skillNames: [], sessionId: '' }] } })));
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, queueActive: false, activeTaskIds: [], tasks: [{ id: 'one', title: 'one', goal: 'Run', executor: 'cli', status: 'queued', dependsOn: [], skillNames: [], sessionId: '' }, { id: 'two', title: 'two', goal: 'Run', executor: 'cli', status: 'queued', dependsOn: [], skillNames: [], sessionId: '' }] } })));
    await page.locator('#run-queue').click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'runQueue', parallelCli: true, parallelBuiltin: false, parallelCliLimit: 8 });
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, queueActive: true, activeTaskIds: ['one'], activeTaskId: 'one', tasks: [{ id: 'one', title: 'one', goal: 'Run', executor: 'cli', status: 'running', dependsOn: [], skillNames: [], sessionId: '' }, { id: 'two', title: 'two', goal: 'Run', executor: 'cli', status: 'queued', dependsOn: [], skillNames: [], sessionId: '' }] } })));
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskFiles', id: 'one', title: 'Review task', files: [{ path: 'src/main.js', size: 12 }], truncated: false } })));
    assert.equal(await page.locator('#task-files').isVisible(), true);
    await page.locator('#task-file-search-query').fill('first query');
    await page.locator('#search-task-files').click();
    const firstSearch = await page.evaluate(() => window.__posted.at(-1));
    await page.locator('#task-file-search-query').fill('latest query');
    assert.match(await page.locator('#task-file-search-status').innerText(), /Search text changed.*Search again/);
    await page.locator('#search-task-files').click();
    const latestSearch = await page.evaluate(() => window.__posted.at(-1));
    assert.notEqual(latestSearch.requestId, firstSearch.requestId, 'each task-file search has its own response identity');
    await page.evaluate((requestId) => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskSearchResults', id: 'one', requestId, matches: [{ path: 'src/old.js', line: 1, snippet: 'old query' }], filesScanned: 1, bytesScanned: 10 } })), firstSearch.requestId);
    assert.equal(await page.locator('#task-file-search-results .task-file-row').count(), 0, 'a stale response cannot replace newer query results');
    await page.evaluate((requestId) => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskSearchResults', id: 'one', requestId, matches: [{ path: 'src/latest.js', line: 2, snippet: 'latest query' }], filesScanned: 2, bytesScanned: 20 } })), latestSearch.requestId);
    assert.equal(await page.locator('#task-file-search-results .task-file-row button').innerText(), 'src/latest.js:2');
    await page.locator('#task-file-search-query').fill('retry query');
    await page.locator('#search-task-files').click();
    const failedSearch = await page.evaluate(() => window.__posted.at(-1));
    await page.evaluate((requestId) => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'error', command: 'searchTaskFiles', requestId, text: 'Task file scope changed while searching.' } })), failedSearch.requestId);
    assert.match(await page.locator('#task-file-search-status').innerText(), /Task file scope changed.*Search again to retry/);
    await page.locator('#search-task-files').click();
    const retrySearch = await page.evaluate(() => window.__posted.at(-1));
    assert.notEqual(retrySearch.requestId, failedSearch.requestId, 'retry starts a fresh task-file search');
    await page.evaluate((requestId) => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskSearchResults', id: 'one', requestId, matches: [], filesScanned: 2, bytesScanned: 20 } })), retrySearch.requestId);
    assert.match(await page.locator('#task-file-search-status').innerText(), /0 matches/);
    await page.locator('#task-file-search-query').fill('cancel this search');
    await page.locator('#search-task-files').click();
    const cancelledSearch = await page.evaluate(() => window.__posted.at(-1));
    await page.locator('#task-file-search-query').press('Escape');
    assert.equal(await page.locator('#task-file-search-query').inputValue(), '');
    assert.match(await page.locator('#task-file-search-status').innerText(), /Search cleared/);
    await page.evaluate((requestId) => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskSearchResults', id: 'one', requestId, matches: [{ path: 'src/late.js', line: 9, snippet: 'late result' }], filesScanned: 1, bytesScanned: 10 } })), cancelledSearch.requestId);
    assert.equal(await page.locator('#task-file-search-results .task-file-row').count(), 0, 'Escape cancels the visible search context and ignores its late response');
    await page.locator('#task-file-list button').click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'openTaskFile', id: 'one', path: 'src/main.js' });
    await page.locator('#close-task-files').click(); assert.equal(await page.locator('#task-files').isVisible(), false);
    await page.setViewportSize({ width: 1100, height: 900 });
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, queueActive: false, activeTaskIds: [], activeTaskId: '', launchingTaskId: '', tasks: [
      { id: 'flow_source', title: 'Inspect source', goal: 'Inspect', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: [] },
      { id: 'flow_target', title: 'Review result', goal: 'Review', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: [] },
    ] } })));
    await page.locator('#flow-view-button').click();
    assert.match(await page.locator('.graph-help').innerText(), /background to pan.*Shift-drag to box-select.*Select multiple.*Shift\+Enter/, 'Flow help keeps touch selection, keyboard selection and mouse navigation discoverable');
    await page.locator('.task-node[data-task-id="flow_source"] .task-node-edit').click();
    assert.equal(await page.locator('#title').inputValue(), 'Inspect source', 'flow node exposes a direct Edit control');
    await page.getByRole('button', { name: 'Close task configuration' }).click();
    const flowCloseRequest = await page.evaluate(() => window.__posted.at(-1));
    assert.ok(['confirmTaskEditorClose'].includes(flowCloseRequest.command) || !(await page.locator('#task-config-dialog').evaluate(node => node.open)), `task editor close either closes cleanly or asks for confirmation (command=${flowCloseRequest.command})`);
    if (flowCloseRequest.command === 'confirmTaskEditorClose') {
      await page.evaluate((requestId) => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskEditorCloseConfirmed', requestId, confirmed: true } })), flowCloseRequest.requestId);
    }
    await page.waitForFunction(() => !document.querySelector('#task-config-dialog').open, null, { timeout: 5000 });
    await page.locator('.task-node[data-task-id="flow_source"] .task-port-output').focus();
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label')?.startsWith('Dependency output for Inspect source.'));
    await page.keyboard.press('Enter');
    await page.locator('.task-node[data-task-id="flow_target"] .task-port-input').focus();
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label')?.startsWith('Prerequisite input for Review result.'));
    await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'saveTask', task: { id: 'flow_target', dependsOn: ['flow_source'] } }, JSON.stringify(await page.evaluate(() => window.__posted.slice(-6))));
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks: [
      { id: 'flow_source', title: 'Inspect source', goal: 'Inspect', executor: 'builtin', status: 'failed', sessionId: 'saved_source_session', lastMessage: 'Provider request failed', skillNames: [], dependsOn: [] },
      { id: 'flow_target', title: 'Review result', goal: 'Review', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: ['flow_source'] },
    ] } })));
    assert.match(await page.locator('.task-card').filter({ has: page.locator('.task-title[aria-label="Edit Review result"]') }).locator('.task-dependency-status').innerText(), /Blocked by prerequisite: Inspect source \(Failed\).*Provider request failed/);
    const recoverableCard = page.locator('.task-card').filter({ has: page.locator('.task-title[aria-label="Edit Inspect source"]') });
    assert.equal(await recoverableCard.getByRole('button', { name: 'Mark done manually' }).count(), 1, 'saved-session recovery uses a direct manual-completion label');
    const dependentCard = page.locator('.task-card').filter({ has: page.locator('.task-title[aria-label="Edit Review result"]') });
    assert.equal(await dependentCard.getByRole('button', { name: 'Run' }).isDisabled(), true, 'a dependent task cannot run while its prerequisite failed');
    const sourceArchive = page.locator('.task-card').filter({ has: page.locator('.task-title[aria-label="Edit Inspect source"]') }).getByRole('button', { name: 'Archive' });
    assert.equal(await sourceArchive.isDisabled(), true, 'a visible prerequisite cannot be archived while dependent tasks reference it');
    assert.match(await sourceArchive.getAttribute('title'), /Remove this task as a prerequisite/);
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks: [
      { id: 'flow_source', title: 'Inspect source', goal: 'Inspect', executor: 'builtin', status: 'running', skillNames: [], dependsOn: [] },
      { id: 'flow_target', title: 'Review result', goal: 'Review', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: ['flow_source'] },
    ] } })));
    assert.match(await page.locator('.task-card').filter({ has: page.locator('.task-title[aria-label="Edit Review result"]') }).locator('.task-dependency-status').innerText(), /Waiting for prerequisite: Inspect source \(Running\)/);
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks: [
      { id: 'flow_source', title: 'Inspect source', goal: 'Inspect', executor: 'builtin', status: 'completed', skillNames: [], dependsOn: [] },
      { id: 'flow_target', title: 'Review result', goal: 'Review', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: ['flow_source'] },
    ] } })));
    assert.match(await page.locator('.task-card').filter({ has: page.locator('.task-title[aria-label="Edit Review result"]') }).locator('.task-dependency-status').innerText(), /Prerequisites complete; no result summary from: Inspect source/);
    assert.equal(await dependentCard.getByRole('button', { name: 'Run' }).isEnabled(), true, 'completion makes the dependent task runnable');
    await dependentCard.getByRole('button', { name: 'Run' }).click();
    assert.equal((await page.evaluate(() => window.__posted.at(-1))).command, 'runTask', 'the enabled per-task Run button dispatches its host action');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks: [
      { id: 'flow_source', title: 'Inspect source', goal: 'Inspect', executor: 'builtin', status: 'failed', lastMessage: 'Provider request failed', skillNames: [], dependsOn: [] },
      { id: 'flow_target', title: 'Review result', goal: 'Review', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: ['flow_source'] },
    ] } })));
    await page.locator('.task-edge').focus();
    await page.keyboard.press('Delete');
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'saveTask', task: { id: 'flow_target', dependsOn: [] } });
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks: [
      { id: 'flow_source', title: 'Inspect source', goal: 'Inspect', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: [] },
      { id: 'flow_source_two', title: 'Inspect tests', goal: 'Inspect tests', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: [] },
      { id: 'flow_target', title: 'Review result', goal: 'Review', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: [] },
    ] } })));
    await page.locator('.task-node[data-task-id="flow_source_two"] .task-port-output').focus(); await page.keyboard.press('Enter');
    await page.locator('.task-node[data-task-id="flow_target"] .task-port-input').focus(); await page.keyboard.press('Enter');
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'saveTask', task: { id: 'flow_target', dependsOn: ['flow_source_two'] } });
    const nodeBox = await page.locator('.task-node[data-task-id="flow_target"]').boundingBox();
    await page.mouse.move(nodeBox.x + nodeBox.width / 2, nodeBox.y + nodeBox.height / 2); await page.mouse.down();
    await page.mouse.move(nodeBox.x + nodeBox.width / 2 + 60, nodeBox.y + nodeBox.height / 2 + 35); await page.mouse.up();
    const moved = await page.evaluate(() => window.__posted.at(-1));
    assert.equal(moved.command, 'saveTaskPositions'); assert.equal(moved.positions.length, 1); assert.equal(moved.positions[0].id, 'flow_target');
    assert.ok(moved.positions[0].position.x > 0 && moved.positions[0].position.y > 0, 'dragging a node should persist bounded canvas coordinates');
    await page.evaluate(() => {
      window.dispatchEvent(new MessageEvent('message', { data: { kind: 'error', text: 'Canvas save rejected.' } }));
      window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks: [
        { id: 'flow_source', title: 'Inspect source', goal: 'Inspect', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: [] },
        { id: 'flow_source_two', title: 'Inspect tests', goal: 'Inspect tests', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: [] },
        { id: 'flow_target', title: 'Review result', goal: 'Review', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: ['flow_source', 'flow_source_two'] },
      ] } }));
    });
    assert.equal(await page.locator('.task-node[data-task-id="flow_target"]').getAttribute('transform'), 'translate(274,24)', 'a host refresh after a rejected save restores the authoritative node position');
    const initialZoomWidth = Number(await page.locator('#task-graph svg').getAttribute('width'));
    await page.locator('#graph-zoom-in').click();
    assert.ok(Number(await page.locator('#task-graph svg').getAttribute('width')) > initialZoomWidth, 'zoom-in scales the flow canvas');
    await page.locator('#graph-fit').click();
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks: [
      { id: 'flow_source', title: 'Inspect source', goal: 'Inspect', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: [] },
      { id: 'flow_source_two', title: 'Inspect tests', goal: 'Inspect tests', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: [] },
      { id: 'flow_target', title: 'Review result', goal: 'Review', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: [], position: { x: 1500, y: 300 } },
    ] } })));
    await page.locator('#task-graph svg').scrollIntoViewIfNeeded();
    await page.evaluate(() => window.scrollBy(0, -150));
    const marqueeCanvas = await page.locator('#task-graph svg').boundingBox();
    await page.keyboard.down('Shift');
    await page.mouse.move(marqueeCanvas.x + 8, marqueeCanvas.y + 8); await page.mouse.down();
    await page.mouse.move(marqueeCanvas.x + 220, marqueeCanvas.y + 230, { steps: 4 }); await page.mouse.up();
    await page.keyboard.up('Shift');
    assert.deepEqual(await page.locator('.task-node.selected').evaluateAll((nodes) => nodes.map((node) => node.dataset.taskId).sort()), ['flow_source', 'flow_source_two'], 'Shift-drag selects the nodes inside its marquee');
    await page.locator('.task-node[data-task-id="flow_target"]').focus(); await page.keyboard.down('Shift'); await page.keyboard.press('Enter'); await page.keyboard.up('Shift');
    assert.deepEqual(await page.locator('.task-node.selected').evaluateAll((nodes) => nodes.map((node) => node.dataset.taskId).sort()), ['flow_source', 'flow_source_two', 'flow_target'], 'Shift+Enter adds a focused node to multi-selection');
    await page.locator('.task-node[data-task-id="flow_target"]').focus(); await page.keyboard.down('Shift'); await page.keyboard.press('Enter'); await page.keyboard.up('Shift');
    assert.equal(await page.locator('#graph-selection-count').innerText(), '2 selected');
    await page.locator('#graph-multi-select').click();
    assert.equal(await page.locator('#graph-multi-select').getAttribute('aria-pressed'), 'true', 'Flow exposes an explicit multi-select mode for touch users');
    await page.locator('.task-node[data-task-id="flow_target"]').click();
    assert.equal(await page.locator('#graph-selection-count').innerText(), '3 selected', 'activating a task adds it while multi-select mode is on');
    await page.locator('.task-node[data-task-id="flow_target"]').click();
    assert.equal(await page.locator('#graph-selection-count').innerText(), '2 selected', 'activating a selected task removes it from the selection');
    await page.locator('#graph-multi-select').click();
    assert.equal(await page.locator('#graph-multi-select').getAttribute('aria-pressed'), 'false', 'multi-select mode can be turned off');
    await page.locator('#graph-arrange > summary').click();
    assert.equal(await page.locator('#graph-arrange').evaluate(node => node.open), true, 'less frequent layout actions are grouped behind Arrange');
    await page.locator('#graph-align-top').click();
    const aligned = await page.evaluate(() => window.__posted.at(-1));
    assert.equal(aligned.command, 'saveTaskPositions'); assert.equal(aligned.positions.length, 2);
    assert.equal(aligned.positions[0].position.y, aligned.positions[1].position.y, 'alignment applies to the selected node group');
    await page.locator('#graph-auto-layout').click();
    const layout = await page.evaluate(() => window.__posted.at(-1));
    assert.equal(layout.command, 'saveTaskPositions'); assert.equal(layout.positions.length, 3);
    assert.ok(layout.positions.every((entry) => entry.position.x < 300), 'auto layout restores DAG columns');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks: [
      { id: 'flow_source', title: 'Inspect source', goal: 'Inspect', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: [] },
      { id: 'flow_source_two', title: 'Inspect tests', goal: 'Inspect tests', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: [] },
      { id: 'flow_target', title: 'Review result', goal: 'Review', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: [], position: { x: 1500, y: 300 } },
    ] } })));
    await page.locator('.task-node[data-task-id="flow_source"]').click();
    if (await page.locator('#task-config-dialog').evaluate(node => node.open)) await page.getByRole('button', { name: 'Close task configuration' }).click();
    await page.locator('.task-node[data-task-id="flow_source_two"]').click({ modifiers: ['Shift'] });
    await page.locator('.task-node[data-task-id="flow_target"]').focus(); await page.keyboard.down('Shift'); await page.keyboard.press('Enter'); await page.keyboard.up('Shift');
    await page.locator('#graph-distribute').click();
    const distributed = await page.evaluate(() => window.__posted.at(-1));
    assert.equal(distributed.command, 'saveTaskPositions'); assert.equal(distributed.positions.length, 3);
    const spaced = distributed.positions.map((entry) => entry.position.x).sort((a, b) => a - b);
    assert.equal(spaced[1] - spaced[0], spaced[2] - spaced[1], 'horizontal distribution uses equal spacing');
    await page.locator('#graph-duplicate').click();
    const duplicateRequest = await page.evaluate(() => window.__posted.at(-1));
    assert.equal(duplicateRequest.command, 'duplicateTasks'); assert.equal(duplicateRequest.ids.length, 3);
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks: [
      { id: 'flow_source', title: 'Inspect source', goal: 'Inspect', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: [] },
      { id: 'flow_source_two', title: 'Inspect tests', goal: 'Inspect tests', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: [] },
      { id: 'flow_target', title: 'Review result', goal: 'Review', executor: 'builtin', status: 'queued', skillNames: [], dependsOn: [], position: { x: 1500, y: 300 } },
      { id: 'copy_source', title: 'Inspect source (copy)', goal: 'Inspect', executor: 'builtin', status: 'draft', skillNames: [], dependsOn: [] },
      { id: 'copy_source_two', title: 'Inspect tests (copy)', goal: 'Inspect tests', executor: 'builtin', status: 'draft', skillNames: [], dependsOn: [] },
      { id: 'copy_target', title: 'Review result (copy)', goal: 'Review', executor: 'builtin', status: 'draft', skillNames: [], dependsOn: ['copy_source_two'] },
    ] } })));
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'selectTasks', ids: ['copy_source', 'copy_source_two', 'copy_target'] } })));
    assert.equal(await page.locator('#graph-selection-count').innerText(), '3 selected', 'newly duplicated drafts become the active canvas selection');
    assert.equal(await page.locator('.task-node.selected').count(), 3);
    assert.equal(await page.locator('#flow-view > .graph-config').count(), 0, 'task configuration is removed from the inline Flow canvas');
    assert.equal(await page.locator('#graph-config-dialog').evaluate(node => node.open), false);
    await page.locator('#graph-config-open').click();
    assert.equal(await page.locator('#graph-config-dialog').evaluate(node => node.open), true, 'Flow configuration opens in a dialog for the selected tasks');
    await page.locator('#graph-agent').selectOption('reviewer'); await page.locator('#graph-provider').selectOption('relay');
    await page.locator('#graph-apply-model').click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'applyTaskConfiguration', ids: ['copy_source', 'copy_source_two', 'copy_target'], patch: { agentId: 'reviewer', providerId: 'relay', modelId: '' }, requestId: 'graph-config-1' });
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskConfigurationSettled', requestId: 'graph-config-1' } })));
    await page.locator('#graph-skills').selectOption('audit'); await page.locator('#graph-apply-skills').click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)).then((message) => message.patch), { skillNames: ['audit'] });
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskConfigurationSettled', requestId: 'graph-config-2' } })));
    await page.locator('#graph-tools-restricted').check();
    await page.locator('#graph-tools').selectOption('read_file'); await page.locator('#graph-apply-tools').click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)).then((message) => message.patch), { toolNames: ['read_file'] });
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskConfigurationSettled', requestId: 'graph-config-3' } })));
    await page.getByRole('button', { name: 'Close selected task configuration' }).click();
    assert.equal(await page.locator('#graph-config-dialog').evaluate(node => node.open), false);
    assert.equal(await page.locator('#graph-minimap').count(), 0, 'workflow editor has no minimap');
    await page.locator('.task-node[data-task-id="flow_source"]').click();
    await page.locator('#task-advanced-meta').evaluate(node => { node.open = true; });
    await page.locator('#tool-restrict').check();
    await page.locator('#tool-names').selectOption('read_file');
    await page.locator('#save-task').click();
    assert.deepEqual((await page.evaluate(() => window.__posted.at(-1))).task.toolNames, ['read_file']);
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskSaved', id: 'flow_source', action: 'saved' } })));
    assert.equal(await page.getByRole('button', { name: 'Close task configuration' }).isEnabled(), true, 'the editor unlocks after the host acknowledges the save');
    await page.getByRole('button', { name: 'Close task configuration' }).click();
    const stressTasks = Array.from({ length: 100 }, (_, index) => ({
      id: `perf_${index}`, title: `Task ${index}`, goal: 'Stress graph updates', executor: 'builtin', status: 'queued', skillNames: [],
      dependsOn: Array.from({ length: Math.min(32, index) }, (_, offset) => `perf_${index - offset - 1}`),
      ...(index === 0 ? { position: { x: 24, y: 24 } } : {}),
    }));
    await page.evaluate((tasks) => {
      window.__graphWriteCounts = { paths: 0, minimapEdges: 0, minimapNodes: 0 };
      const original = SVGElement.prototype.setAttribute;
      SVGElement.prototype.setAttribute = function (name, value) {
        if (window.__trackGraphWrites) {
          if (name === 'd' && this.matches('.task-edge')) window.__graphWriteCounts.paths++;
        }
        return original.call(this, name, value);
      };
      window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks } }));
      window.__graphWriteCounts = { paths: 0, minimapEdges: 0, minimapNodes: 0 };
      window.__trackGraphWrites = true;
    }, stressTasks);
    assert.equal(await page.locator('.task-node').count(), 100, 'the graph accepts its full task-board node limit');
    const edgeCount = await page.locator('.task-edge').count();
    assert.equal(edgeCount, 2672, 'stress board creates a dense but bounded prerequisite graph');
    const stressNode = page.locator('.task-node[data-task-id="perf_0"]');
    await page.locator('#task-graph').evaluate((element) => { element.scrollLeft = 0; element.scrollTop = 0; });
    await stressNode.scrollIntoViewIfNeeded();
    const stressBox = await stressNode.boundingBox();
    await page.mouse.move(stressBox.x + 50, stressBox.y + 30); await page.mouse.down();
    await page.mouse.move(stressBox.x + 80, stressBox.y + 50); await page.mouse.up();
    const graphWrites = await page.evaluate(() => { window.__trackGraphWrites = false; return window.__graphWriteCounts; });
    assert.ok(graphWrites.paths > 0 && graphWrites.paths < edgeCount, `single-node drag must update only incident connectors: ${JSON.stringify(graphWrites)}`);
    assert.equal(graphWrites.minimapEdges, 0, 'workflow editor no longer renders minimap connectors');
    assert.equal(graphWrites.minimapNodes, 0, 'workflow editor no longer renders minimap markers');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks: [
      { id: 'handoff_recipient', title: 'Review implementation', goal: 'Review', executor: 'builtin', status: 'queued', dependsOn: [], skillNames: [], messages: [{ id: 'msg_1', senderTaskId: 'handoff_sender', senderTitle: 'Planner', text: 'Check the edge cases.', status: 'pending', createdAt: Date.now() }] },
    ] } })));
    await page.getByRole('button', { name: 'Accept and run task' }).click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'acceptAndRunTaskMessage', id: 'handoff_recipient', messageId: 'msg_1' });
    const savedToolTask = { id: 'saved_browser_task', title: 'Saved browser task', goal: 'Inspect the page', executor: 'builtin', status: 'queued', dependsOn: [], skillNames: [], toolNames: ['browser_navigate'] };
    await page.evaluate((task) => {
      window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks: [task], toolChoices: [] } }));
      window.dispatchEvent(new MessageEvent('message', { data: { kind: 'editTask', task } }));
    }, savedToolTask);
    assert.equal(await page.locator('#tool-names option').count(), 1, 'saved tools remain visible when the live catalog has not been loaded');
    assert.match(await page.locator('#tool-names option').first().textContent(), /Saved: browser_navigate/);
    assert.equal(await page.locator('#tool-names').isDisabled(), true, 'saved unknown tool choices cannot be changed until rediscovery');
    await page.locator('#run-task').click();
    assert.deepEqual((await page.evaluate(() => window.__posted.at(-1))).task.toolNames, ['browser_navigate'], 're-running a saved task preserves its browser tool allowlist');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'launchingTask', id: 'saved_browser_task' } })));
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'launchingTask', id: '' } })));
    await page.getByRole('button', { name: 'Close task configuration' }).click();
    await page.locator('#kanban-view-button').click();
    await page.locator('.kanban-column[aria-label="Backlog lane"] .kanban-lane-toggle').click();
    await page.locator('#kanban-filter').selectOption('attention');
    await page.locator('#guided-setup').click();
    await page.locator('#wizard-save').click();
    assert.equal(await page.locator('#quick-goal').getAttribute('aria-errormessage'), 'quick-goal-error', 'missing outcome validation is associated with its inline error');
    assert.equal(await page.locator('#quick-goal-error').isVisible(), true);
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'quick-goal', 'validation focuses the missing outcome');
    await page.locator('#quick-goal').fill('Prepare the team handoff with a concise implementation summary.');
    assert.equal(await page.locator('#quick-goal').getAttribute('aria-errormessage'), null, 'editing clears the outcome error association');
    await page.locator('#quick-title').fill('');
    await page.locator('#wizard-save').click();
    assert.equal(await page.locator('#quick-title').getAttribute('aria-errormessage'), 'quick-title-error', 'missing title validation is associated with its inline error');
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'quick-title', 'validation focuses the missing title');
    await page.locator('#quick-goal').fill('Prepare the team handoff with a concise implementation summary.');
    await page.locator('#quick-title').fill('Prepare implementation handoff');
    await page.locator('#wizard-save').click();
    assert.deepEqual(await page.evaluate(() => window.__posted.at(-1)), { command: 'createQuickTask', title: 'Prepare implementation handoff', goal: 'Prepare the team handoff with a concise implementation summary.', agentId: '', edits: false, allowLocalTools: false, autoApproveRun: false });
    await page.evaluate((task) => {
      window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks: [task] } }));
      window.dispatchEvent(new MessageEvent('message', { data: { kind: 'quickTaskSaved', id: task.id, title: task.title } }));
    }, { id: 'mux_quick_created', title: 'Prepare implementation handoff', goal: 'Prepare the team handoff with a concise implementation summary.', status: 'draft', dependsOn: [], skillNames: [] });
    assert.equal(await page.locator('#kanban-filter').inputValue(), 'all', 'saving reveals a draft hidden by the current Kanban filter');
    assert.equal(await page.locator('.kanban-column[aria-label="Backlog lane"]').getAttribute('class').then(value => value.includes('is-collapsed')), false, 'saving expands the draft lane when it was collapsed');
    assert.equal(await page.evaluate(() => document.activeElement?.dataset?.taskId), 'mux_quick_created', 'saving returns keyboard focus to the new draft card');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, agents: [{ id: 'planner', name: 'Planner' }, { id: 'reviewer', name: 'Reviewer' }], tasks: [
      { id: 'mux_planner_task', title: 'Planner task', goal: 'Visible under agent filter', agentId: 'planner', status: 'draft', dependsOn: [], skillNames: [] },
      { id: 'mux_reviewer_task', title: 'Reviewer task', goal: 'Hidden by agent filter', agentId: 'reviewer', status: 'draft', dependsOn: [], skillNames: [] },
    ] } })));
    await page.locator('.kanban-advanced-filters').evaluate(node => { node.open = true; });
    await page.locator('#kanban-agent-filter').selectOption('planner');
    assert.deepEqual(await page.locator('.kanban-column[data-lane-key="lost"] .kanban-task').evaluateAll(nodes => nodes.map(node => node.dataset.taskId)), ['mux_reviewer_task'], 'tasks excluded by active filters remain visible in Lost tasks');
    assert.match(await page.locator('#kanban-result-count').textContent(), /1 task matches active filters · 2 total · 1 task in “Outside view \/ unknown status”/);
    const postedBeforeReactivate = await page.evaluate(() => window.__posted.length);
    await page.locator('.kanban-column[data-lane-key="lost"] button[aria-label="Show Reviewer task on the board"]').click();
    assert.equal(await page.evaluate(() => window.__posted.length), postedBeforeReactivate, 'reactivation is a local filter reset, not an agent launch or task mutation');
    assert.equal(await page.locator('#kanban-agent-filter').inputValue(), '', 'reactivating clears the hiding filter');
    assert.equal(await page.locator('.kanban-column[data-lane-key="lost"] .kanban-task').count(), 0, 'reactivated task returns to its lifecycle lane');
    assert.equal(await page.locator('.kanban-column[aria-label="Backlog lane"] .kanban-task').count(), 2);
    assert.equal(await page.locator('.kanban-column[aria-label="Backlog lane"] .kanban-task[data-task-id="mux_reviewer_task"]').getAttribute('data-status'), 'draft');
    await page.locator('#kanban-agent-filter').selectOption('');
    await page.evaluate(() => {
      const filter = document.querySelector('#kanban-agent-filter'); filter.value = 'planner'; filter.dispatchEvent(new Event('change', { bubbles: true }));
      window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project B', workspaceRoot: '/project-b', hasWorkspace: true, agents: [{ id: 'planner', name: 'Planner' }], tasks: [{ id: 'mux_project_b_task', title: 'Project B task', goal: 'No inherited agent filter', agentId: 'planner', status: 'draft', dependsOn: [], skillNames: [] }] } }));
    });
    assert.equal(await page.locator('#kanban-agent-filter').inputValue(), '', 'project changes clear the previous project’s active filter');
    await page.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Project A', workspaceRoot: '/project-a', hasWorkspace: true, tasks: [
      { id: 'mux_drag_a', title: 'First draft', goal: 'Drag within backlog', status: 'draft', dependsOn: [], skillNames: [] },
      { id: 'mux_drag_b', title: 'Second draft', goal: 'Drag within backlog', status: 'draft', dependsOn: [], skillNames: [] },
    ] } })));
    await page.locator('#kanban-filter').selectOption('all');
    await page.evaluate(() => {
      const cards = [...document.querySelectorAll('.kanban-column[data-lane-key="backlog"] .kanban-task')];
      const transfer = new DataTransfer();
      const start = new Event('dragstart', { bubbles: true }); Object.defineProperty(start, 'dataTransfer', { value: transfer }); cards[0].querySelector('.kanban-task-head strong').dispatchEvent(start);
      const target = cards[1], rect = target.getBoundingClientRect();
      const over = new Event('dragover', { bubbles: true, cancelable: true }); Object.defineProperties(over, { dataTransfer: { value: transfer }, clientY: { value: rect.bottom - 1 } }); target.dispatchEvent(over);
      const drop = new Event('drop', { bubbles: true, cancelable: true }); Object.defineProperties(drop, { dataTransfer: { value: transfer }, clientY: { value: rect.bottom - 1 } }); target.dispatchEvent(drop);
    });
    assert.deepEqual(await page.locator('.kanban-column[data-lane-key="backlog"] .kanban-task').evaluateAll(nodes => nodes.map(node => node.dataset.taskId)), ['mux_drag_b', 'mux_drag_a'], 'dragging reorders cards in a Kanban lane');
    assert.deepEqual(errors, []);
    const touchPage = await browser.newPage({ viewport: { width: 390, height: 800 }, isMobile: true, hasTouch: true });
    const touchErrors = [];
    touchPage.on('pageerror', (error) => touchErrors.push(error.message));
    await touchPage.setContent(productionHtml);
    await touchPage.addStyleTag({ path: path.join(__dirname, '../media/multiplexer.css') });
    await touchPage.evaluate(() => {
      window.__posted = []; window.__savedState = undefined;
      window.acquireVsCodeApi = () => ({ postMessage: message => window.__posted.push(message), getState: () => window.__savedState, setState: value => { window.__savedState = value; } });
    });
    await touchPage.addScriptTag({ path: path.join(__dirname, '../media/multiplexer.js') });
    assert.equal(await touchPage.evaluate(() => matchMedia('(hover: none)').matches && matchMedia('(pointer: coarse)').matches), true, 'touch qualification uses coarse-pointer, no-hover media rules');
    await touchPage.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Touch project', workspaceRoot: '/touch-project', hasWorkspace: true, tasks: [{ id: 'touch_task', title: 'Review touch actions', goal: 'Keep compact actions easy to tap.', status: 'draft', dependsOn: [], skillNames: [] }] } })));
    await touchPage.locator('#kanban-compact-visible').click();
    const touchActionSizes = await touchPage.locator('.kanban-task.is-compact > .kanban-card-actions > button').evaluateAll(buttons => buttons.map(button => { const rect = button.getBoundingClientRect(); return { text: button.textContent, width: rect.width, height: rect.height, visible: getComputedStyle(button).display !== 'none' }; }));
    assert.ok(touchActionSizes.length >= 2 && touchActionSizes.every(button => button.visible && button.width >= 40 && button.height >= 40), `compact task actions keep 40px touch targets: ${JSON.stringify(touchActionSizes)}`);
    assert.equal(await touchPage.locator('.kanban-task.is-compact .kanban-task-compact-toggle').evaluate(button => button.getBoundingClientRect().height >= 40), true, 'the detail expansion control also keeps a 40px touch target');
    const touchPrimary = touchPage.locator('.kanban-task.is-compact > .kanban-card-actions > button[data-compact-primary]');
    assert.equal(await touchPrimary.textContent(), 'Queue', 'the compact card labels its primary task action directly');
    await touchPrimary.click();
    assert.deepEqual(await touchPage.evaluate(() => window.__posted.at(-1)), { command: 'queueTask', id: 'touch_task' }, 'a touch on the compact primary action queues only the task');
    assert.equal(await touchPage.evaluate(() => window.__posted.some(message => message.command === 'runQueue')), false, 'queueing the card does not start the queue');
    await touchPage.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskQueueActionSettled', command: 'queueTask', id: 'touch_task' } })));
    await touchPage.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Touch project', workspaceRoot: '/touch-project', hasWorkspace: true, tasks: [{ id: 'touch_handoff', title: 'Review touch handoff', goal: 'Inspect the implementation handoff.', status: 'failed', sessionId: 'touch-session', dependsOn: [], skillNames: [], messages: [{ id: 'touch_message', kind: 'handoff', status: 'pending', text: 'Please inspect the compatibility edge case.', senderTaskId: 'upstream_task', senderAgentId: 'reviewer', senderAgentKey: 'reviewer', senderTitle: 'Compatibility research' }] }] } })));
    await touchPage.locator('#kanban-compact-visible').click();
    const compactHandoffAction = touchPage.locator('.kanban-task.is-compact[data-task-id="touch_handoff"] [data-compact-primary]');
    assert.equal(await compactHandoffAction.textContent(), 'Review handoff');
    const beforeHandoffReview = await touchPage.evaluate(() => window.__posted.length);
    await compactHandoffAction.click();
    assert.equal(await touchPage.locator('.kanban-task[data-task-id="touch_handoff"]').evaluate(node => node.classList.contains('is-compact')), false, 'reviewing inbox attention expands the compact card');
    assert.equal(await touchPage.locator('.kanban-task[data-task-id="touch_handoff"] .kanban-pending-handoff').isVisible(), true, 'the handoff message is visible before a decision');
    assert.match(await touchPage.evaluate(() => document.activeElement?.getAttribute('aria-label') || ''), /^Accept for next run · handoff/, 'touch review focus lands on the handoff decision');
    assert.equal(await touchPage.evaluate(() => window.__posted.length), beforeHandoffReview, 'opening a handoff for review does not accept or dismiss it');
    await touchPage.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Touch project', workspaceRoot: '/touch-project', hasWorkspace: true, tasks: [{ id: 'touch_result_review', title: 'Review touch result', goal: 'Inspect the saved result.', status: 'review', resultSummary: 'The compatibility adapter and focused regression test are ready.', sessionId: 'review-session', dependsOn: [], skillNames: [], reviewRequired: true }] } })));
    await touchPage.locator('#kanban-compact-visible').click();
    const compactResultAction = touchPage.locator('.kanban-task.is-compact[data-task-id="touch_result_review"] [data-compact-primary]');
    assert.equal(await compactResultAction.textContent(), 'Review result', 'the compact result card names its primary review action');
    const beforeResultReview = await touchPage.evaluate(() => window.__posted.length);
    await compactResultAction.click();
    const resultReview = touchPage.locator('.kanban-task[data-task-id="touch_result_review"] .kanban-result-review');
    assert.equal(await touchPage.locator('.kanban-task[data-task-id="touch_result_review"]').evaluate(node => node.classList.contains('is-compact')), false, 'opening a saved result expands the compact card');
    assert.equal(await resultReview.evaluate(node => node.open), true, 'the saved result disclosure opens from the compact primary action');
    assert.match(await touchPage.evaluate(() => document.activeElement?.getAttribute('aria-label') || ''), /Show saved result for Review touch result/);
    assert.equal(await touchPage.locator('.kanban-task[data-task-id="touch_result_review"]').getByRole('button', { name: /Approve result/ }).isVisible(), true, 'approval is exposed after the user inspects the saved result');
    assert.equal(await touchPage.evaluate(() => window.__posted.length), beforeResultReview, 'opening the saved result does not approve it');
    for (const [status, primaryLabel] of [['failed', 'Inspect failed run'], ['cancelled', 'Review cancelled task']]) {
      const taskId = `touch_${status}_review`;
      await touchPage.evaluate(({ taskId, status }) => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Touch project', workspaceRoot: '/touch-project', hasWorkspace: true, tasks: [{ id: taskId, title: `Inspect ${status} task`, goal: 'Review the saved task state.', executor: 'cli', status, lastMessage: `${status} after the provider stopped unexpectedly.`, dependsOn: [], skillNames: [] }] } })), { taskId, status });
      await touchPage.locator('#kanban-compact-visible').click();
      const compactRecoveryAction = touchPage.locator(`.kanban-task.is-compact[data-task-id="${taskId}"] [data-compact-primary]`);
      assert.equal(await compactRecoveryAction.textContent(), primaryLabel, `${status} compact card labels its inspection action`);
      const beforeRecoveryInspection = await touchPage.evaluate(() => window.__posted.length);
      await compactRecoveryAction.click();
      const recoveryCard = touchPage.locator(`.kanban-task[data-task-id="${taskId}"]`);
      assert.equal(await recoveryCard.evaluate(node => node.classList.contains('is-compact')), false, `${status} inspection expands its compact card`);
      assert.equal(await recoveryCard.locator('.kanban-task-details').evaluate(node => node.open), true, `${status} inspection opens saved details`);
      if (status === 'failed') {
        assert.equal(await recoveryCard.locator('.kanban-failure-summary p').filter({ hasText: `${status} after the provider stopped unexpectedly.` }).isVisible(), true, `${status} reason is visible before a retry`);
        assert.equal(await recoveryCard.locator('.kanban-task-head-controls .kanban-task-recovery-button').textContent(), 'Retry', `${status} recovery keeps retry separate from inspection`);
      } else {
        assert.equal(await recoveryCard.locator('.kanban-task-note').filter({ hasText: `${status} after the provider stopped unexpectedly.` }).isVisible(), true, `${status} reason is visible before a retry`);
        assert.equal(await recoveryCard.getByRole('button', { name: 'Queue fresh retry' }).isVisible(), true, `${status} recovery keeps retry as a separate action`);
      }
      assert.equal(await touchPage.evaluate(() => window.__posted.length), beforeRecoveryInspection, `${status} inspection does not queue a retry`);
    }
    await touchPage.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Touch project', workspaceRoot: '/touch-project', hasWorkspace: true, tasks: [{ id: 'touch_interrupted_session', title: 'Resume interrupted session', goal: 'Continue the saved built-in session.', executor: 'builtin', status: 'interrupted', sessionId: 'saved-session', lastMessage: 'VS Code closed while this task was running.', dependsOn: [], skillNames: [] }] } })));
    await touchPage.locator('#kanban-compact-visible').click();
    const interruptedInspection = touchPage.locator('.kanban-task.is-compact[data-task-id="touch_interrupted_session"] [data-compact-primary]');
    assert.equal(await interruptedInspection.textContent(), 'Inspect interrupted run');
    const beforeInterruptedInspection = await touchPage.evaluate(() => window.__posted.length);
    await interruptedInspection.click();
    const interruptedSessionCard = touchPage.locator('.kanban-task[data-task-id="touch_interrupted_session"]');
    assert.equal(await interruptedSessionCard.locator('.kanban-task-details').evaluate(node => node.open), true, 'interrupted session inspection opens saved details');
    assert.equal(await interruptedSessionCard.getByRole('button', { name: /^Resume ·/ }).isVisible(), true, 'the saved-session Resume action is explicit after inspection');
    assert.equal(await interruptedSessionCard.getByRole('button', { name: /Queue fresh retry/ }).count(), 0, 'a saved built-in session is not presented as a fresh retry');
    assert.equal(await touchPage.evaluate(() => window.__posted.length), beforeInterruptedInspection, 'interrupted inspection does not resume automatically');
    await interruptedSessionCard.getByRole('button', { name: /^Resume ·/ }).click();
    assert.deepEqual(await touchPage.evaluate(() => window.__posted.at(-1)), { command: 'runTask', id: 'touch_interrupted_session' }, 'the user can explicitly resume the saved session from its expanded card');
    await touchPage.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'multiplexerState', workspace: 'Touch project', workspaceRoot: '/touch-project', hasWorkspace: true, tasks: [{ id: 'touch_interrupted_cli', title: 'Retry interrupted CLI task', goal: 'Inspect the worktree and start a fresh CLI run.', executor: 'cli', cliMode: 'detached', status: 'interrupted', lastMessage: 'The CLI supervisor stopped unexpectedly.', worktree: { status: 'ready', branch: 'rabbithole/touch-interrupted', baseBranch: 'main', baseCommit: 'a'.repeat(40) }, dependsOn: [], skillNames: [] }] } })));
    assert.equal(await touchPage.locator('.kanban-task[data-task-id="touch_interrupted_cli"]').count(), 1, `interrupted CLI task renders (errors=${touchErrors.join(' | ')})`);
    await touchPage.locator('#kanban-compact-visible').click();
    assert.match(await touchPage.locator('.kanban-task[data-task-id="touch_interrupted_cli"]').getAttribute('class'), /is-compact/);
    const interruptedCliInspection = touchPage.locator('.kanban-task.is-compact[data-task-id="touch_interrupted_cli"] [data-compact-primary]');
    assert.equal(await interruptedCliInspection.textContent(), 'Inspect interrupted run');
    const beforeCliInspection = await touchPage.evaluate(() => window.__posted.length);
    await interruptedCliInspection.click();
    const interruptedCliCard = touchPage.locator('.kanban-task[data-task-id="touch_interrupted_cli"]');
    assert.equal(await interruptedCliCard.locator('.kanban-task-details').evaluate(node => node.open), true, 'interrupted CLI inspection opens saved details');
    assert.equal(await interruptedCliCard.getByRole('button', { name: 'Queue fresh retry' }).isVisible(), true, 'CLI recovery labels a fresh run explicitly');
    assert.equal(await interruptedCliCard.getByRole('button', { name: /^Resume/ }).count(), 0, 'external CLI tasks do not imply a resumable provider session');
    assert.equal(await touchPage.evaluate(() => window.__posted.length), beforeCliInspection, 'interrupted CLI inspection does not queue the retry');
    await interruptedCliCard.getByRole('button', { name: 'Queue fresh retry' }).click();
    assert.deepEqual(await touchPage.evaluate(() => window.__posted.at(-1)), { command: 'queueTask', id: 'touch_interrupted_cli' }, 'the user explicitly queues the fresh CLI retry after inspection');
    assert.equal(await interruptedCliCard.locator('[data-task-queue]').textContent(), 'Queueing…', 'queueing feedback stays visible on compact cards');
    assert.equal(await interruptedCliCard.locator('[data-task-queue]').isDisabled(), true, 'queueing feedback prevents duplicate retry requests');
    await touchPage.evaluate(() => window.dispatchEvent(new MessageEvent('message', { data: { kind: 'taskQueueActionSettled', command: 'queueTask', id: 'touch_interrupted_cli' } })));
    assert.equal(await interruptedCliCard.locator('[data-task-queue]').textContent(), 'Queue fresh retry', 'a settled host action restores the compact recovery action');
    assert.equal(await interruptedCliCard.locator('[data-task-queue]').isEnabled(), true, 'a settled host action restores retry controls');
    assert.deepEqual(touchErrors, []);
    console.log('PASS multiplexer production webview: provider-generated markup, quick-task save reveals and focuses a draft through active filters and collapsed lanes, Fleet attention default and actions, real progressive disclosures, keyboard task opening and Flow editing, queue and task configuration, graph editing and performance, hunk review, bounded file browser, explicit run boundaries, workspace picker, 390px layout, and touch-target qualification.');
  } finally { await browser.close(); }
})().catch((error) => { console.error(error); process.exitCode = 1; });
