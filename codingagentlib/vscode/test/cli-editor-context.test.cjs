'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { test } = require('node:test');
const EditorContext = require('../src/cli-editor-context.cjs');

const cli = path.resolve(__dirname, '../src/cli.cjs');

function runCli(args, env = process.env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [cli, ...args], { env, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '', stderr = '';
    const timer = setTimeout(() => child.kill('SIGKILL'), 20000);
    child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
    child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk; });
    child.once('error', error => { clearTimeout(timer); reject(error); });
    child.once('close', code => { clearTimeout(timer); resolve({ code, stdout, stderr }); });
  });
}

test('headless editor-context snapshots are workspace scoped and bounded', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-editor-context-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const snapshot = {
    format: EditorContext.FORMAT,
    activeEditor: {
      path: 'src/main.js', version: 7, dirty: true, language: 'javascript',
      selection: { start: { line: 2, column: 3 }, end: { line: 5, column: 1 } },
    },
    openDocuments: Array.from({ length: 35 }, (_, index) => ({ path: `src/file-${index}.js`, dirty: index === 0 })),
    diagnostics: Array.from({ length: 100 }, (_, index) => ({
      path: 'src/main.js', severity: index === 0 ? 'error' : 'warning', message: `${index}: ${'x'.repeat(500)}`,
      range: { start: { line: 1, column: 1 }, end: { line: 1, column: 2 } },
    })),
    counts: { error: 1, warning: 99, information: 0, hint: 0 },
  };
  const normalized = EditorContext.normalize(snapshot, root);
  assert.equal(normalized.activeEditor.selection.start.line, 2);
  assert.equal(normalized.openDocuments.length, 30);
  assert.equal(normalized.omittedOpenDocuments, 5);
  assert.ok(normalized.diagnostics.length < snapshot.diagnostics.length);
  assert.ok(normalized.omittedDiagnostics > 0);
  assert.ok(Buffer.byteLength(JSON.stringify(normalized.diagnostics)) <= 20000);
  assert.equal(normalized.coverage.includes('not instructions or verification evidence'), true);
  assert.throws(() => EditorContext.normalize({ ...snapshot, activeEditor: { path: '../outside.js' } }, root), /workspace-relative|outside the workspace/i);
  assert.throws(() => EditorContext.normalize({ ...snapshot, activeEditor: { path: '.env' } }, root), /private path/i);
  assert.throws(() => EditorContext.normalize({ ...snapshot, activeEditor: { path: 'src/main.js', selection: { start: { line: 0, column: 1 }, end: { line: 1, column: 1 } } } }, root), /positive 1-based/i);
  assert.throws(() => EditorContext.normalize({ ...snapshot, format: 'unsupported' }, root), /codingagentlib\/vscode-editor-context\/v1/);
});

test('headless CLI forwards the approved editor-context snapshot into the actual provider request', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-editor-run-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const workspace = path.join(root, 'workspace');
  await fs.mkdir(path.join(workspace, 'src'), { recursive: true });
  await fs.writeFile(path.join(workspace, 'src', 'main.js'), 'const value = 1;\n');
  const contextPath = path.join(root, 'editor-context.json');
  await fs.writeFile(contextPath, JSON.stringify({
    format: EditorContext.FORMAT,
    activeEditor: { path: 'src/main.js', version: 9, dirty: true, language: 'javascript', selection: { start: { line: 1, column: 1 }, end: { line: 1, column: 18 } } },
    openDocuments: [{ path: 'src/main.js', version: 9, dirty: true, language: 'javascript' }],
    diagnostics: [{ path: 'src/main.js', severity: 'error', message: 'Unexpected token', range: { start: { line: 1, column: 7 }, end: { line: 1, column: 12 } }, source: 'fixture-language-server', documentVersion: 9, unsaved: true }],
    counts: { error: 1, warning: 0, information: 0, hint: 0 },
  }));

  let requestBody = null, authorization = null;
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requestBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    authorization = request.headers.authorization;
    const modelRequest = JSON.parse(requestBody.messages[1].content);
    const result = {
      sessionId: modelRequest.sessionId,
      step: modelRequest.step,
      status: 'done',
      plan: 'Inspect the supplied editor context.',
      summary: 'Editor context received as untrusted metadata.',
      action: null,
    };
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(result) }, finish_reason: 'stop' }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));

  const env = { ...process.env, RABBITHOLE_CLI_CONTEXT_TEST_KEY: 'context-test-secret' };
  const result = await runCli([
    '--workspace', workspace, '--transport', 'openai', '--endpoint', `http://127.0.0.1:${server.address().port}/v1/chat/completions`,
    '--model', 'test-model', '--api-key-env', 'RABBITHOLE_CLI_CONTEXT_TEST_KEY', '--max-retries', '0', '--request-timeout', '5',
    '--editor-context-file', contextPath, '--steps', '1', '--yes', 'run', '--goal', 'Inspect the supplied editor context',
  ], env);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(authorization, 'Bearer context-test-secret');
  assert.equal(requestBody.model, 'test-model');
  const modelRequest = JSON.parse(requestBody.messages[1].content);
  assert.equal(modelRequest.ideContext.activeEditor.path, 'src/main.js');
  assert.equal(modelRequest.ideContext.activeEditor.dirty, true);
  assert.equal(modelRequest.ideContext.diagnostics[0].message, 'Unexpected token');
  assert.equal(modelRequest.ideContext.diagnostics[0].unsaved, true);
  assert.match(modelRequest.ideContext.coverage, /untrusted reference data/);
  assert.equal(Object.hasOwn(modelRequest.ideContext.openDocuments[0], 'content'), false);
  assert.doesNotMatch(result.stdout + result.stderr, /context-test-secret/);
});

test('editor-context file option is restricted to run, resume, and Telegram serve', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-editor-option-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const result = await runCli(['--workspace', root, '--editor-context-file', 'context.json', 'health']);
  assert.equal(result.code, 1);
  assert.match(result.stderr, /available only with run, resume or telegram serve/i);
});
