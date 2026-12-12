import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync, spawn } from 'node:child_process';
import { dirname, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const result = { status: 'not_run' };

test('official MCP client interoperates with the production relay over Streamable HTTP', { timeout: 30_000 }, async () => {
  const folder = await mkdtemp(resolve(process.env.TMPDIR || tmpdir(), 'mcp-http-'));
  const python = process.env.PYTHON || 'python3';
  const child = spawn(python, [
    '-u', 'server/server.py', '--port', '0', '--skills-offline',
    '--config', resolve(folder, 'providers.json'),
    '--search-config', resolve(folder, 'search.json'),
    '--agent-workspace', folder,
    '--agent-state-dir', resolve(folder, 'state')
  ], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = '';
  let client;
  let transport;
  let reconnectedClient;
  let reconnectedTransport;
  let deniedTransport;
  let clientClosed = false;
  let reconnectedClientClosed = false;
  child.stderr.on('data', (data) => { stderr += data; });
  try {
    const line = await new Promise((resolveLine, reject) => {
      const timer = setTimeout(() => reject(new Error('MCP test server startup timed out')), 15_000);
      child.once('error', (error) => { clearTimeout(timer); reject(error); });
      child.stdout.once('data', (chunk) => { clearTimeout(timer); resolveLine(chunk.toString()); });
    });
    assert.match(line, /listening on /, stderr);
    const origin = `http://${line.split('listening on ')[1].trim()}`;
    const endpoint = `${origin}/api/mcp`;
    const requests = [];
    const authorizedFetch = async (input, init = {}) => {
      const headers = new Headers(init.headers);
      headers.set('Origin', origin);
      headers.set('X-Architex-Request', '1');
      requests.push({ method: init.method || 'GET', rpcMethod: headers.get('Mcp-Method'), hadSession: headers.has('Mcp-Session-Id') });
      return fetch(input, { ...init, headers });
    };
    transport = new StreamableHTTPClientTransport(new URL(endpoint), { fetch: authorizedFetch });
    client = new Client({ name: 'official-mcp-qualification-client', version: '1.0.0' });
    await client.connect(transport);
    result.negotiatedProtocolVersion = client.getNegotiatedProtocolVersion();
    result.protocolEra = client.getProtocolEra();
    assert.equal(result.negotiatedProtocolVersion, '2025-11-25');
    assert.equal(result.protocolEra, 'legacy');
    assert.ok(transport.sessionId, 'server must create a session ID');

    const listing = await client.listTools();
    const names = listing.tools.map((tool) => tool.name);
    assert.ok(names.includes('project_graph'));
    assert.ok(names.includes('skills'));
    const progress = [];
    const call = await client.callTool({ name: 'project_graph', arguments: { action: 'stats' } }, { onprogress: (event) => progress.push(event) });
    assert.equal(call.isError, false);
    assert.deepEqual(progress.map((event) => event.progress), [0, 1]);

    const missingVersion = await authorizedFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Mcp-Session-Id': transport.sessionId },
      body: JSON.stringify({ jsonrpc: '2.0', id: 499, method: 'tools/list', params: {} })
    });
    assert.equal(missingVersion.status, 400);
    const mismatchedVersion = await authorizedFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Mcp-Session-Id': transport.sessionId, 'MCP-Protocol-Version': '2025-03-26' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 498, method: 'tools/list', params: {} })
    });
    assert.equal(mismatchedVersion.status, 400);
    const missingDeleteVersion = await authorizedFetch(endpoint, {
      method: 'DELETE',
      headers: { 'Mcp-Session-Id': transport.sessionId }
    });
    assert.equal(missingDeleteVersion.status, 400);
    const mismatchedDeleteVersion = await authorizedFetch(endpoint, {
      method: 'DELETE',
      headers: { 'Mcp-Session-Id': transport.sessionId, 'MCP-Protocol-Version': '2025-03-26' }
    });
    assert.equal(mismatchedDeleteVersion.status, 400);

    const streamHeaders = {
      Accept: 'application/json, text/event-stream',
      'Mcp-Session-Id': transport.sessionId,
      'MCP-Protocol-Version': client.getNegotiatedProtocolVersion(),
    };
    const unauthenticatedStream = await fetch(endpoint, { method: 'GET', headers: { ...streamHeaders, Origin: origin } });
    assert.equal(unauthenticatedStream.status, 403);
    await unauthenticatedStream.arrayBuffer();
    const crossOriginStream = await fetch(endpoint, {
      method: 'GET',
      headers: { ...streamHeaders, Origin: 'http://attacker.invalid', 'X-Architex-Request': '1' }
    });
    assert.equal(crossOriginStream.status, 403);
    await crossOriginStream.arrayBuffer();
    const wrongAcceptStream = await authorizedFetch(endpoint, {
      method: 'GET',
      headers: { 'Mcp-Session-Id': transport.sessionId, 'MCP-Protocol-Version': client.getNegotiatedProtocolVersion(), Accept: 'application/json' }
    });
    assert.equal(wrongAcceptStream.status, 406);
    await wrongAcceptStream.arrayBuffer();
    const wrongAcceptPost = await authorizedFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', 'Mcp-Session-Id': transport.sessionId, 'MCP-Protocol-Version': client.getNegotiatedProtocolVersion() },
      body: JSON.stringify({ jsonrpc: '2.0', id: 497, method: 'tools/list', params: {} })
    });
    assert.equal(wrongAcceptPost.status, 406);
    await wrongAcceptPost.arrayBuffer();
    const disabledEventStreamPost = await authorizedFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream;q=0', 'Mcp-Session-Id': transport.sessionId, 'MCP-Protocol-Version': client.getNegotiatedProtocolVersion() },
      body: JSON.stringify({ jsonrpc: '2.0', id: 496, method: 'tools/list', params: {} })
    });
    assert.equal(disabledEventStreamPost.status, 406);
    await disabledEventStreamPost.arrayBuffer();

    const streamResponse = await authorizedFetch(endpoint, {
      method: 'GET',
      headers: streamHeaders
    });
    assert.equal(streamResponse.status, 200);
    assert.match(streamResponse.headers.get('content-type'), /text\/event-stream/);
    const streamReader = streamResponse.body.getReader();
    let openingFrame = '';
    while (!openingFrame.includes('\n\n')) {
      const streamOpened = await streamReader.read();
      assert.equal(streamOpened.done, false);
      openingFrame += new TextDecoder().decode(streamOpened.value);
    }
    assert.match(openingFrame, /: connected/);

    const malformed = await authorizedFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Mcp-Session-Id': transport.sessionId },
      body: '{'
    });
    assert.equal(malformed.status, 400);
    const malformedFrame = await authorizedFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Mcp-Session-Id': transport.sessionId, 'MCP-Protocol-Version': client.getNegotiatedProtocolVersion() },
      body: JSON.stringify({ jsonrpc: '1.0', id: 503, method: 'tools/list', params: {} })
    });
    assert.equal(malformedFrame.status, 200);
    assert.equal((await malformedFrame.json()).error.code, -32602);

    const uniqueRequest = JSON.stringify({ jsonrpc: '2.0', id: 'interop-replay-check', method: 'tools/list', params: {} });
    const firstRequest = await authorizedFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Mcp-Session-Id': transport.sessionId, 'MCP-Protocol-Version': client.getNegotiatedProtocolVersion() },
      body: uniqueRequest
    });
    assert.ok((await firstRequest.json()).result.tools.length > 0);
    const replayedRequest = await authorizedFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Mcp-Session-Id': transport.sessionId, 'MCP-Protocol-Version': client.getNegotiatedProtocolVersion() },
      body: uniqueRequest
    });
    assert.equal((await replayedRequest.json()).error.code, -32602);

    const notification = await authorizedFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Mcp-Session-Id': transport.sessionId, 'MCP-Protocol-Version': client.getNegotiatedProtocolVersion() },
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/cancelled', params: { requestId: 'interop-replay-check' } })
    });
    assert.equal(notification.status, 202);

    const stale = await authorizedFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Mcp-Session-Id': 'unknown-session', 'MCP-Protocol-Version': client.getNegotiatedProtocolVersion() },
      body: JSON.stringify({ jsonrpc: '2.0', id: 501, method: 'tools/list', params: {} })
    });
    assert.equal(stale.status, 404);

    const unauthenticated = new Client({ name: 'unauthenticated-mcp-client', version: '1.0.0' });
    deniedTransport = new StreamableHTTPClientTransport(new URL(endpoint));
    await assert.rejects(unauthenticated.connect(deniedTransport));
    await deniedTransport.close().catch(() => {});

    const sessionId = transport.sessionId;
    const deleted = await authorizedFetch(endpoint, {
      method: 'DELETE',
      headers: { 'Mcp-Session-Id': sessionId, 'MCP-Protocol-Version': client.getNegotiatedProtocolVersion() }
    });
    assert.equal(deleted.status, 200);
    let streamEnded;
    do { streamEnded = await streamReader.read(); } while (!streamEnded.done);
    assert.equal(streamEnded.done, true);
    await client.close();
    clientClosed = true;
    assert.ok(requests.some((request) => request.method === 'POST' && request.hadSession));
    assert.ok(requests.some((request) => request.method === 'DELETE' && request.hadSession));
    const closedSession = await authorizedFetch(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream', 'Mcp-Session-Id': sessionId, 'MCP-Protocol-Version': client.getNegotiatedProtocolVersion() },
      body: JSON.stringify({ jsonrpc: '2.0', id: 502, method: 'tools/list', params: {} })
    });
    assert.equal(closedSession.status, 404);

    reconnectedTransport = new StreamableHTTPClientTransport(new URL(endpoint), { fetch: authorizedFetch });
    reconnectedClient = new Client({ name: 'official-mcp-reconnect-client', version: '1.0.0' });
    await reconnectedClient.connect(reconnectedTransport);
    assert.ok(reconnectedTransport.sessionId);
    assert.notEqual(reconnectedTransport.sessionId, sessionId);
    assert.ok((await reconnectedClient.listTools()).tools.some((tool) => tool.name === 'project_graph'));
    await reconnectedClient.close();
    reconnectedClientClosed = true;

    result.status = 'passed';
    result.server = 'TLAL local relay MCP HTTP endpoint';
    result.protocolCoverage = [
      'official client initialize negotiation', 'Streamable HTTP session creation', 'tools/list',
      'read-only tools/call', 'same-origin authorization', 'unauthorized rejection',
      'GET requires same-origin authorization', 'GET requires text/event-stream Accept',
      'POST requires application/json and text/event-stream Accept with positive quality values',
      'negotiated protocol header required and enforced on POST/DELETE', 'request-scoped progress SSE through an official-client callback',
      'malformed JSON and JSON-RPC frame rejection', 'replayed request identity rejection',
      'cancellation notification acknowledgement', 'session-bound server-initiated SSE stream',
      'unknown and closed session rejection',
      'session DELETE and fresh-session reconnect'
    ];
    result.requestMethods = requests.map((request) => request.method);
  } catch (error) {
    result.status = 'failed';
    result.error = error instanceof Error ? error.message : String(error);
    if (stderr) result.stderr = stderr.slice(-4000);
    throw error;
  } finally {
    if (!clientClosed) await client?.close().catch(() => {});
    if (!reconnectedClientClosed) await reconnectedClient?.close().catch(() => {});
    await deniedTransport?.close().catch(() => {});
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
  const output = process.env.MCP_HTTP_INTEROP_REPORT;
  if (!output) return;
  const sdk = JSON.parse(await readFile(new URL('../node_modules/@modelcontextprotocol/client/package.json', import.meta.url), 'utf8'));
  const tracked = [
    'codingagentlib/rpc.py',
    'codingagentlib/test_react_protocols.py',
    'server/mcp_http.py',
    'server/mcp_http_test.py',
    'server/relay.py',
    'server/server.py',
    'mcp-server/interop-test/package.json',
    'mcp-server/interop-test/package-lock.json',
    'mcp-server/interop-test/test/mcp-http.test.mjs'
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
      client: '@modelcontextprotocol/client',
      clientVersion: sdk.version
    },
    checks: [result],
    summary: { total: 1, passed: result.status === 'passed' ? 1 : 0, failed: result.status === 'failed' ? 1 : 0 },
    limitations: ['This check covers local same-origin HTTP only. It does not qualify public OAuth, remote deployment, failure recovery, cross-platform hosting or remote CI. The test covers request-scoped progress over POST SSE; the separate GET event stream still has no independent production event source.']
  };
  const destination = resolve(process.cwd(), output);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, `${JSON.stringify(report, null, 2)}\n`);
});
