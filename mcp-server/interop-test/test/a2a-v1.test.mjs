import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import { ClientFactory, JsonRpcTransportFactory } from '@a2a-js/sdk/client';
import { TaskState } from '@a2a-js/sdk';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const result = { status: 'not_run' };

test('official A2A v1.0 client interoperates with the production Python server over HTTP JSON-RPC', { timeout: 25_000 }, async () => {
  const folder = await mkdtemp(resolve(process.env.TMPDIR || tmpdir(), 'a2a-v1-'));
  const python = process.env.PYTHON || 'python3';
  const child = spawn(python, [
    '-u', 'server/server.py', '--port', '0', '--skills-offline',
    '--config', resolve(folder, 'providers.json'),
    '--search-config', resolve(folder, 'search.json'),
    '--agent-workspace', folder,
    '--agent-state-dir', resolve(folder, 'state')
  ], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  child.stderr.on('data', (data) => { stderr += data; });
  try {
    const line = await new Promise((resolveLine, reject) => {
      const timer = setTimeout(() => reject(new Error('A2A test server startup timed out')), 15_000);
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
      child.stdout.once('data', (chunk) => { clearTimeout(timer); resolveLine(chunk.toString()); });
    });
    assert.match(line, /listening on /, stderr);
    const base = `http://${line.split('listening on ')[1].trim()}/`;
    const authorizedFetch = async (input, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set('Origin', base.slice(0, -1));
      headers.set('X-Architex-Request', '1');
      return fetch(input, { ...init, headers });
    };
    const publicCardResponse = await authorizedFetch(new URL('.well-known/agent-card.json', base));
    assert.equal(publicCardResponse.status, 200);
    const publicCard = await publicCardResponse.json();
    assert.equal(publicCard.capabilities.streaming, false);
    assert.equal(publicCard.capabilities.pushNotifications, false);
    const factory = new ClientFactory({
      transports: [new JsonRpcTransportFactory({ fetchImpl: authorizedFetch })]
    });
    const client = await factory.createFromUrl(base);
    const task = await client.sendMessage({
      message: {
        messageId: randomUUID(),
        role: 'ROLE_USER',
        parts: [{ content: { $case: 'text', value: 'independent official A2A v1 client' } }]
      }
    });
    assert.equal(task.status.state, TaskState.TASK_STATE_COMPLETED);
    assert.ok(task.id);
    assert.ok(task.artifacts.some((artifact) => artifact.parts?.some((part) => part.content?.value === 'independent official A2A v1 client')));

    const retrieved = await client.getTask({ id: task.id });
    assert.equal(retrieved.id, task.id);
    assert.equal(retrieved.status.state, TaskState.TASK_STATE_COMPLETED);
    await assert.rejects(client.cancelTask({ id: task.id }));

    const versionedRequest = async (method, params = {}) => fetch(`${base}api/a2a/v1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'A2A-Version': '1.0', 'Origin': base.slice(0, -1), 'X-Architex-Request': '1' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 901, method, params })
    });
    const malformed = await versionedRequest('SendMessage', []);
    assert.equal((await malformed.json()).error.code, -32602);
    const unsupportedStreaming = await versionedRequest('SendStreamingMessage', {});
    assert.equal((await unsupportedStreaming.json()).error.code, -32004);
    const unknownTask = await versionedRequest('SendMessage', {
      message: {
        messageId: randomUUID(), role: 'ROLE_USER', taskId: 'missing-a2a-task',
        parts: [{ text: 'continue' }]
      }
    });
    assert.equal((await unknownTask.json()).error.code, -32001);
    for (const contextId of ['wrong-context', '']) {
      const mismatchedContext = await versionedRequest('SendMessage', {
        message: {
          messageId: randomUUID(), role: 'ROLE_USER', taskId: task.id, contextId,
          parts: [{ text: 'continue' }]
        }
      });
      assert.equal((await mismatchedContext.json()).error.code, -32602);
    }
    const terminalContinuation = await versionedRequest('SendMessage', {
      message: {
        messageId: randomUUID(), role: 'ROLE_USER', taskId: task.id, contextId: retrieved.contextId,
        parts: [{ text: 'a completed task cannot be continued' }]
      }
    });
    assert.equal((await terminalContinuation.json()).error.code, -32004);
    const unauthorized = await fetch(`${base}api/a2a/v1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'A2A-Version': '1.0' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 902, method: 'GetTask', params: { id: task.id } })
    });
    assert.equal(unauthorized.status, 403);

    result.status = 'passed';
    result.server = 'TLAL Python A2A v1.0 endpoint';
    result.client = '@a2a-js/sdk official ClientFactory';
    result.coverage = [
      'Agent Card discovery and unadvertised streaming/push capabilities', 'A2A-Version 1.0 negotiation',
      'server-assigned task IDs', 'SendMessage/GetTask', 'unknown task ID rejection', 'mismatched contextId rejection',
      'completed-task continuation and cancellation rejection', 'malformed params', 'unsupported streaming rejection', 'same-origin authorization'
    ];
  } catch (error) {
    result.status = 'failed';
    result.error = error instanceof Error ? error.message : String(error);
    if (stderr) result.stderr = stderr.slice(-4000);
    throw error;
  } finally {
    if (child.exitCode === null) {
      const exited = new Promise((resolveExit) => child.once('exit', resolveExit));
      child.kill('SIGTERM');
      await Promise.race([exited, new Promise((resolveTimeout) => {
        const timer = setTimeout(resolveTimeout, 2000);
        timer.unref();
      })]);
      if (child.exitCode === null) {
        child.kill('SIGKILL');
        await exited;
      }
    }
    await rm(folder, { recursive: true, force: true });
  }
});

after(async () => {
  const output = process.env.A2A_V1_INTEROP_REPORT;
  if (!output) return;
  const sdk = JSON.parse(await readFile(new URL('../node_modules/@a2a-js/sdk/package.json', import.meta.url), 'utf8'));
  const tracked = [
    'codingagentlib/python/a2a.py',
    'server/relay.py',
    'server/server.py',
    'mcp-server/interop-test/package.json',
    'mcp-server/interop-test/package-lock.json',
    'mcp-server/interop-test/test/a2a-v1.test.mjs'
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
      client: '@a2a-js/sdk',
      clientVersion: sdk.version
    },
    protocolVersion: '1.0',
    transport: 'HTTP JSON-RPC',
    checks: [result],
    summary: { total: 1, passed: result.status === 'passed' ? 1 : 0, failed: result.status === 'failed' ? 1 : 0 },
    limitations: [
      'A2A server streaming, task listing and push notifications are unsupported.',
      'No remote CI result is included.'
    ]
  };
  const destination = resolve(process.cwd(), output);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, `${JSON.stringify(report, null, 2)}\n`);
});
