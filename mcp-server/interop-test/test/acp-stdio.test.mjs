import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { execFileSync } from 'node:child_process';
import { delimiter, dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import { Readable, Writable } from 'node:stream';
import { client, ndJsonStream, PROTOCOL_VERSION } from '@agentclientprotocol/sdk';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const checks = [];

for (const language of ['javascript', 'python']) {
  test(`official ACP client interoperates with the ${language} adapter over stdio`, { timeout: 20_000 }, async () => {
    const isJavaScript = language === 'javascript';
    const command = isJavaScript ? process.execPath : (process.env.PYTHON || 'python3');
    const args = isJavaScript
      ? [resolve(dirname(fileURLToPath(import.meta.url)), 'acp-peer.cjs')]
      : [resolve(dirname(fileURLToPath(import.meta.url)), 'acp-peer.py')];
    const record = { implementation: language, transport: 'stdio NDJSON', status: 'running' };
    checks.push(record);
    const child = spawn(command, args, {
      cwd: repoRoot,
      stdio: ['pipe', 'pipe', 'pipe'],
      env: { ...process.env, PYTHONPATH: [repoRoot, process.env.PYTHONPATH].filter(Boolean).join(delimiter) }
    });
    let errors = '';
    child.stderr.on('data', (data) => { errors += data; });
    const updates = [];
    const app = client({ name: 'independent-qualification-client', version: '1.0.0' });
    app.onNotification('session/update', (context) => { updates.push(context.params); });
    try {
      await access(args[0]);
      await app.connectWith(
        ndJsonStream(Writable.toWeb(child.stdin), Readable.toWeb(child.stdout)),
        async (context) => {
          const initialized = await context.request('initialize', { protocolVersion: PROTOCOL_VERSION, clientCapabilities: {} });
          assert.equal(initialized.protocolVersion, 1);
          record.protocolVersion = initialized.protocolVersion;

          const session = await context.request('session/new', { cwd: repoRoot, mcpServers: [] });
          const result = await context.request('session/prompt', {
            sessionId: session.sessionId,
            prompt: [{ type: 'text', text: 'independent ACP message' }]
          });
          assert.equal(result.stopReason, 'end_turn');
          assert.ok(updates.some((entry) => entry.update.content?.text === 'peer: independent ACP message'));

          await assert.rejects(context.request('session/prompt', {
            sessionId: 'missing', prompt: [{ type: 'text', text: 'invalid session' }]
          }));

          const pending = context.request('session/prompt', {
            sessionId: session.sessionId,
            prompt: [{ type: 'text', text: 'wait for cancellation' }]
          });
          const deadline = Date.now() + 3000;
          while (!updates.some((entry) => entry.update.content?.text === 'peer: wait for cancellation') && Date.now() < deadline) {
            await new Promise((resolve) => setTimeout(resolve, 10));
          }
          assert.ok(updates.some((entry) => entry.update.content?.text === 'peer: wait for cancellation'));
          await context.notify('session/cancel', { sessionId: session.sessionId });
          assert.equal((await pending).stopReason, 'cancelled');

          const next = await context.request('session/prompt', {
            sessionId: session.sessionId,
            prompt: [{ type: 'text', text: 'new turn' }]
          });
          assert.equal(next.stopReason, 'end_turn');
        }
      );
      assert.equal(errors, '');
      record.status = 'passed';
      record.coverage = ['initialize', 'session/new', 'session/prompt', 'session/update notification', 'unknown session rejection', 'cancellation', 'new turn after cancellation'];
    } catch (error) {
      record.status = 'failed';
      record.error = error instanceof Error ? error.message : String(error);
      if (errors) record.stderr = errors.slice(-4000);
      throw error;
    } finally {
      child.stdin.end();
      if (child.exitCode === null) {
        const exited = new Promise((resolvePromise) => child.once('exit', resolvePromise));
        child.kill();
        await exited;
      }
    }
  });
}

after(async () => {
  const output = process.env.ACP_INTEROP_REPORT;
  if (!output) return;
  const sdk = JSON.parse(await readFile(new URL('../node_modules/@agentclientprotocol/sdk/package.json', import.meta.url), 'utf8'));
  const tracked = [
    'codingagentlib/javascript/streaming.js',
    'codingagentlib/python/streaming.py',
    'mcp-server/interop-test/package.json',
    'mcp-server/interop-test/package-lock.json',
    'mcp-server/interop-test/test/acp-peer.cjs',
    'mcp-server/interop-test/test/acp-peer.py',
    'mcp-server/interop-test/test/acp-stdio.test.mjs'
  ];
  const hash = createHash('sha256');
  for (const path of tracked) {
    hash.update(path);
    hash.update('\0');
    hash.update(await readFile(resolve(repoRoot, path)));
    hash.update('\0');
  }
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    source: {
      gitCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim(),
      scope: tracked,
      fileCount: tracked.length,
      sha256: hash.digest('hex')
    },
    environment: {
      platform: process.platform,
      architecture: process.arch,
      node: process.version,
      client: '@agentclientprotocol/sdk',
      clientVersion: sdk.version,
      protocolVersion: PROTOCOL_VERSION
    },
    checks,
    summary: {
      total: checks.length,
      passed: checks.filter((entry) => entry.status === 'passed').length,
      failed: checks.filter((entry) => entry.status === 'failed').length
    },
    limitations: ['Does not qualify ACP authentication, cross-platform editor hosts or remote CI.']
  };
  const destination = resolve(process.cwd(), output);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, `${JSON.stringify(report, null, 2)}\n`);
});
