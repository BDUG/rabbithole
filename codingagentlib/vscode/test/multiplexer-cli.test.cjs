'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const os = require('node:os');
const path = require('node:path');
const fs = require('node:fs/promises');
const { execFileSync } = require('node:child_process');
const Cli = require('../src/multiplexer-cli.cjs');

test('CLI task arguments are validated and expanded as literal argv values', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-args-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const config = { executable: process.execPath, args: ['--print', '{{goal}} in {{workspace}}'] };
  assert.deepEqual(Cli.expandArgs(config, { goal: 'inspect; do not shell-expand', workspaceRoot: root }), ['--print', `inspect; do not shell-expand in ${root}`]);
  assert.throws(() => Cli.normalizeConfig({ executable: 'node', args: ['{{goal}}'] }), /absolute executable/);
  assert.throws(() => Cli.normalizeConfig({ executable: process.execPath, args: ['--api-key=secret', '{{goal}}'] }), /credentials/);
  assert.throws(() => Cli.normalizeConfig({ executable: process.execPath, args: [] }), /Include \{\{goal\}\}/);
});

test('CLI process is shell-free, bounded, and reports a redacted receipt', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-run-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  process.env.MUX_TEST_SECRET = 'do-not-forward-this';
  t.after(() => { delete process.env.MUX_TEST_SECRET; });
  let firstOutput = '';
  const output = await Cli.run({ executable: process.execPath, args: ['-e', 'process.stdout.write(JSON.stringify({args:process.argv.slice(1), secret:process.env.MUX_TEST_SECRET||null}))', '{{goal}}'] }, {
    goal: 'literal; echo nope', workspaceRoot: root, timeoutMs: 2000, onOutput: (event) => { firstOutput += event.text; },
    redact: (text) => text.replace('very-secret', '[redacted]'),
  });
  assert.equal(output.status, 'complete');
  assert.equal(output.receipt.exitCode, 0);
  assert.ok(output.receipt.outputBytes > 0);
  assert.ok(output.summary.includes('literal; echo nope'), 'the bounded task summary captures redacted CLI output for dependent tasks');
  const childObservation = JSON.parse(firstOutput);
  assert.deepEqual(childObservation.args, ['literal; echo nope']);
  assert.equal(childObservation.secret, null, 'arbitrary parent environment values are not forwarded');
  let received = '';
  const redacted = await Cli.run({ executable: process.execPath, args: ['-e', "process.stdout.write('very-secret')", '{{goal}}'] }, { goal: 'test', workspaceRoot: root, timeoutMs: 2000, onOutput: (event) => { received += event.text; }, redact: (text) => text.replace('very-secret', '[redacted]') });
  assert.equal(received, '[redacted]');
  assert.equal(redacted.summary, '[stdout] [redacted]\n');
});

test('CLI output redaction and UTF-8 decoding survive pipe chunk boundaries', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-stream-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const chunks = [];
  const script = [
    "const secret='sk-'+'abcdefghijklmnopqrstuvwxyz0123456789';",
    "const utf8=Buffer.from('🙂');",
    "process.stdout.write('prefix '+secret.slice(0,12));",
    "setTimeout(()=>{process.stdout.write(secret.slice(12));process.stdout.write(' suffix ');process.stdout.write(utf8.subarray(0,2));},20);",
    "setTimeout(()=>process.stdout.write(utf8.subarray(2)),40);",
  ].join('');
  const result = await Cli.run({ executable: process.execPath, args: ['-e', script, '{{goal}}'] }, {
    goal: 'stream', workspaceRoot: root, timeoutMs: 2000,
    onOutput: (event) => chunks.push(event),
    redact: (text) => text.replace(/\bsk-[A-Za-z0-9_-]{16,}\b/g, '[REDACTED]'),
  });
  assert.equal(result.status, 'complete');
  const output = chunks.filter((item) => item.stream === 'stdout').map((item) => item.text).join('');
  assert.equal(output, 'prefix [REDACTED] suffix 🙂');
  assert.equal(result.summary, '[stdout] prefix [REDACTED] suffix 🙂\n');
  assert.ok(!output.includes('abcdefghijklmnopqrstuvwxyz'));
});

test('CLI task summaries are UTF-8 bounded and retain the output tail', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-summary-cap-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const result = await Cli.run({ executable: process.execPath, args: ['-e', "process.stdout.write('🙂'.repeat(5000))", '{{goal}}'] }, { goal: 'large output', workspaceRoot: root, timeoutMs: 2000 });
  assert.ok(Buffer.byteLength(result.summary) <= Cli.MAX_RESULT_SUMMARY_BYTES);
  assert.ok(result.summary.includes('🙂'));
  assert.ok(!result.summary.includes('\ufffd'));
});

test('CLI cancellation stops the child and returns cancelled status', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-stop-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const controller = new AbortController();
  const running = Cli.run({ executable: process.execPath, args: ['-e', 'setInterval(()=>{},1000)', '{{goal}}'] }, { goal: 'wait', workspaceRoot: root, timeoutMs: 5000, signal: controller.signal });
  setTimeout(() => controller.abort(), 50);
  const result = await running;
  assert.equal(result.status, 'cancelled');
  assert.equal(result.receipt.cancelled, true);
});

test('CLI execution returns failure for nonzero exits and rejects unsafe timeout values', async (t) => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'mux-cli-exit-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const failed = await Cli.run({ executable: process.execPath, args: ['-e', 'process.exit(7)', '{{goal}}'] }, { goal: 'exit', workspaceRoot: root, timeoutMs: 2000 });
  assert.equal(failed.status, 'failed'); assert.equal(failed.receipt.exitCode, 7);
  await assert.rejects(Cli.run({ executable: process.execPath, args: ['{{goal}}'] }, { goal: 'x', workspaceRoot: root, timeoutMs: 25 * 60 * 60 * 1000 }), /timeout/);
});
