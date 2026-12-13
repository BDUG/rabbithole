'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { test } = require('node:test');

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

test('headless CLI applies compact/full history modes to actual provider requests and previews retained history', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-history-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const referencePath = path.join(root, 'reference.md');
  const referenceContent = 'history-reference-marker ' + 'r'.repeat(9000);
  await fs.writeFile(referencePath, referenceContent);
  const requests = [];
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    const modelRequest = JSON.parse(body.messages[1].content);
    requests.push(modelRequest);
    const reply = {
      sessionId: modelRequest.sessionId, step: modelRequest.step,
      status: 'done', plan: 'Inspect the retained session history.',
      summary: 'The request was received.', action: null,
    };
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify(reply) }, finish_reason: 'stop' }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));

  const endpoint = `http://127.0.0.1:${server.address().port}/v1/chat/completions`;
  const env = { ...process.env, RABBITHOLE_CLI_HISTORY_TEST_KEY: 'history-test-secret' };
  const base = [
    '--workspace', root, '--transport', 'openai', '--endpoint', endpoint, '--model', 'test-model',
    '--api-key-env', 'RABBITHOLE_CLI_HISTORY_TEST_KEY', '--max-retries', '0', '--request-timeout', '5', '--steps', '1', '--yes', '--attach', referencePath,
  ];
  const goal = 'Inspect the attached reference and preserve its complete content.';

  const compact = await runCli([...base, '--history-mode', 'compact', '--history-budget', '8000', 'run', '--goal', goal], env);
  assert.equal(compact.code, 0, compact.stderr);
  const compactSession = JSON.parse(compact.stdout).sessionId;
  assert.match(compactSession, /^[a-f0-9]{32}$/);
  assert.equal(requests.length, 1);
  assert.equal(requests[0].historyView.mode, 'compacted');
  assert.equal(requests[0].historyView.budget, 8000);
  assert.equal(requests[0].historyView.overBudget, true, 'the pinned reference remains whole above the soft budget');
  assert.ok(requests[0].historyView.retainedEvents < requests[0].historyView.originalEvents);
  assert.ok(requests[0].events.some(event => event.kind === 'user' && event.value?.attachments?.some(item => item.content === referenceContent)));
  assert.match(compact.stderr, /History view: compact · 8000 character budget/);
  assert.match(compact.stderr, /Context history:/);

  const preview = await runCli(['--workspace', root, '--history-budget', '8000', 'context', compactSession]);
  assert.equal(preview.code, 0, preview.stderr);
  const previewResult = JSON.parse(preview.stdout);
  assert.equal(previewResult.sessionId, compactSession);
  assert.equal(previewResult.mode, 'compacted');
  assert.equal(previewResult.budget, 8000);
  assert.ok(previewResult.retainedEvents < previewResult.totalEvents);
  assert.ok(previewResult.omittedRanges > 0);

  const search = await runCli(['--workspace', root, 'sessions', 'search', compactSession, 'retained session history']);
  assert.equal(search.code, 0, search.stderr);
  const searchResult = JSON.parse(search.stdout);
  assert.equal(searchResult.sessionId, compactSession);
  assert.ok(searchResult.hits.length > 0);
  assert.ok(searchResult.hits.some(hit => /retained session history/i.test(hit.preview)));

  const full = await runCli([...base, '--history-mode', 'full', '--history-budget', '8000', 'run', '--goal', goal], env);
  assert.equal(full.code, 0, full.stderr);
  assert.equal(requests.length, 2);
  assert.equal(requests[1].historyView, undefined, 'full mode leaves the request unmodified by compaction');
  assert.ok(requests[1].events.length > requests[0].events.length, 'full mode retains events that compact mode omitted');
  assert.ok(requests[1].events.some(event => event.kind === 'user' && event.value?.attachments?.some(item => item.content === referenceContent)));
  assert.match(full.stderr, /History view: full · 8000 character budget/);
  assert.doesNotMatch(compact.stdout + compact.stderr + full.stdout + full.stderr, /history-test-secret/);
});

test('history CLI controls reject unsupported commands and budgets before contacting a provider', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-history-options-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const fullOnContext = await runCli(['--workspace', root, '--history-mode', 'full', 'context', 'session-id']);
  assert.equal(fullOnContext.code, 1);
  assert.match(fullOnContext.stderr, /context always previews compact history/i);
  const shortBudget = await runCli(['--workspace', root, '--history-budget', '7999', 'context', 'session-id']);
  assert.equal(shortBudget.code, 1);
  assert.match(shortBudget.stderr, /8000 to 500000/i);
  const wrongCommand = await runCli(['--workspace', root, '--history-budget', '8000', 'health']);
  assert.equal(wrongCommand.code, 1);
  assert.match(wrongCommand.stderr, /available only with run, resume, telegram serve, multiplexer run-queue, multiplexer run-due, multiplexer run or context/i);
});
