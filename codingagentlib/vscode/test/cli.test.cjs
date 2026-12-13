'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { test } = require('node:test');
const AgentProfile = require('../src/agent-profile.cjs');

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

test('headless CLI documents and validates portable Agent Profiles without changing the source', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-profile-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const file = path.join(root, 'profile.json');
  const profile = AgentProfile.createDefault();
  await fs.writeFile(file, JSON.stringify(profile));
  const before = await fs.readFile(file);

  const help = await runCli(['--help']);
  assert.equal(help.code, 0, help.stderr);
  assert.match(help.stdout, /--help=profiles/);
  const profileHelp = await runCli(['--help=profiles']);
  assert.equal(profileHelp.code, 0, profileHelp.stderr);
  assert.match(profileHelp.stdout, /profile validate profile\.json/);
  assert.match(profileHelp.stdout, /profile draft --goal/);

  const multiplexerHelp = await runCli(['--help=multiplexer']);
  assert.equal(multiplexerHelp.code, 0, multiplexerHelp.stderr);
  assert.doesNotMatch(multiplexerHelp.stdout, /multiplexer tui/);
  assert.match(multiplexerHelp.stdout, /rabbithole --workspace PATH tui/);

  const validation = await runCli(['--workspace', root, 'profile', 'validate', file]);
  assert.equal(validation.code, 0, validation.stderr);
  assert.equal(JSON.parse(validation.stdout).valid, true);

  const read = await runCli(['--workspace', root, 'profile', 'read', file]);
  assert.equal(read.code, 0, read.stderr);
  assert.equal(JSON.parse(read.stdout).id, profile.id);

  const instructions = await runCli(['--workspace', root, 'profile', 'instructions', file]);
  assert.equal(instructions.code, 0, instructions.stderr);
  assert.match(JSON.parse(instructions.stdout).instructions, /planning guidance/);
  assert.deepEqual(await fs.readFile(file), before, 'read-only profile commands leave the selected file intact');

  const patchFile = path.join(root, 'profile-patch.json');
  const editedFile = path.join(root, 'profile-edited.json');
  await fs.writeFile(patchFile, JSON.stringify({ set: { configuration: { settings: {
    'codingagent.transport': 'openai',
    'codingagent.endpoint': 'https://api.example.test/v1',
    'codingagent.apiKey': 'must-not-be-exported',
    'editor.fontSize': 18,
  } } } }));
  const edited = await runCli(['--workspace', root, 'profile', 'edit', file, patchFile, '--output', editedFile]);
  assert.equal(edited.code, 0, edited.stderr);
  const editedProfile = JSON.parse(await fs.readFile(editedFile, 'utf8'));
  assert.deepEqual(editedProfile.configuration.settings, {
    'codingagent.transport': 'openai',
    'codingagent.endpoint': 'https://api.example.test/v1',
  }, 'profile editing retains only portable, credential-free Coding Agent settings');
  assert.deepEqual(await fs.readFile(file), before, 'profile edit writes a new file and preserves its source');

  const vscodeSettings = path.join(root, 'vscode-settings.json');
  const capturedFile = path.join(root, 'captured-profile.json');
  await fs.writeFile(vscodeSettings, JSON.stringify({
    'codingagent.model': 'model-from-vscode',
    'codingagent.transport': 'openai',
    'codingagent.apiKey': 'must-not-be-exported',
    'editor.fontSize': 18,
  }));
  const captured = await runCli(['--workspace', root, 'profile', 'settings', 'capture', file, vscodeSettings, '--output', capturedFile]);
  assert.equal(captured.code, 0, captured.stderr);
  assert.deepEqual(JSON.parse(await fs.readFile(capturedFile, 'utf8')).configuration.settings, {
    'codingagent.model': 'model-from-vscode',
    'codingagent.transport': 'openai',
  });
  const renderedFile = path.join(root, 'reviewed-settings.json');
  const rendered = await runCli(['--workspace', root, 'profile', 'settings', 'render', editedFile, '--output', renderedFile]);
  assert.equal(rendered.code, 0, rendered.stderr);
  assert.deepEqual(JSON.parse(await fs.readFile(renderedFile, 'utf8')), {
    'codingagent.endpoint': 'https://api.example.test/v1',
    'codingagent.transport': 'openai',
  });
  assert.deepEqual(await fs.readFile(vscodeSettings), Buffer.from(JSON.stringify({
    'codingagent.model': 'model-from-vscode',
    'codingagent.transport': 'openai',
    'codingagent.apiKey': 'must-not-be-exported',
    'editor.fontSize': 18,
  })), 'capture and render never modify the exported settings source');
});

test('headless CLI manages session-local scripts with explicit permissions and hash checks', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-scripts-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const input = path.join(root, 'hello.py');
  const argsFile = path.join(root, 'args.json');
  await fs.writeFile(input, 'import sys\nprint("hello " + " ".join(sys.argv[1:]))\n');
  await fs.writeFile(argsFile, JSON.stringify(['Alice', 'local']));

  const created = await runCli([
    '--workspace', root, '--yes', '--allow-edits', '--allow-commands', '--allow-command', 'python3',
    '--input', input, '--expected-hash', 'missing', 'scripts', 'write', 'new', 'hello.py',
  ]);
  assert.equal(created.code, 0, created.stderr);
  const createdCall = JSON.parse(created.stdout);
  assert.match(createdCall.sessionId, /^[a-f0-9]{32}$/);
  assert.equal(createdCall.observation.tool, 'write_script');
  const sessionId = createdCall.sessionId;

  const listed = await runCli(['--workspace', root, '--yes', 'scripts', 'list', sessionId]);
  assert.equal(listed.code, 0, listed.stderr);
  assert.deepEqual(JSON.parse(listed.stdout).observation.result.files.map(file => file.path), ['hello.py']);

  const read = await runCli(['--workspace', root, '--yes', 'scripts', 'read', sessionId, 'hello.py']);
  assert.equal(read.code, 0, read.stderr);
  const readResult = JSON.parse(read.stdout).observation.result;
  assert.match(readResult.hash, /^[a-f0-9]{64}$/);
  assert.match(readResult.text, /print/);

  const unguardedDelete = await runCli([
    '--workspace', root, '--yes', 'tool', sessionId, 'delete_script', JSON.stringify({ path: 'hello.py' }),
  ]);
  assert.equal(unguardedDelete.code, 1);
  assert.match(unguardedDelete.stderr, /expectedHash/i);

  const executed = await runCli([
    '--workspace', root, '--yes', '--allow-command', 'python3', '--interpreter', 'python3', '--args-file', argsFile,
    '--tool-timeout', '5000', 'scripts', 'run', sessionId, 'hello.py',
  ]);
  assert.equal(executed.code, 0, executed.stderr);
  const executionResult = JSON.parse(executed.stdout).observation.result;
  assert.equal(executionResult.exitCode, 0);
  assert.equal(executionResult.stdout.trim(), 'hello Alice local');

  const jobs = await runCli(['--workspace', root, 'output', sessionId]);
  assert.equal(jobs.code, 0, jobs.stderr);
  const listedJobs = JSON.parse(jobs.stdout).jobs;
  assert.equal(listedJobs.length, 1);
  assert.equal(listedJobs[0].id, executionResult.jobId);
  assert.equal(listedJobs[0].tool, 'run_script');
  assert.equal(listedJobs[0].failed, false);
  const outputPage = await runCli(['--workspace', root, 'output', sessionId, executionResult.jobId, '--stream', 'stdout', '--offset', '0']);
  assert.equal(outputPage.code, 0, outputPage.stderr);
  assert.equal(JSON.parse(outputPage.stdout).text.trim(), 'hello Alice local');

  const replacement = path.join(root, 'replacement.py');
  await fs.writeFile(replacement, 'print("updated")\n');
  const replaced = await runCli([
    '--workspace', root, '--yes', '--input', replacement, '--expected-hash', readResult.hash,
    'scripts', 'write', sessionId, 'hello.py',
  ]);
  assert.equal(replaced.code, 0, replaced.stderr);
  const replacementHash = JSON.parse(replaced.stdout).observation.result.hash;
  assert.match(replacementHash, /^[a-f0-9]{64}$/);

  const staleDelete = await runCli([
    '--workspace', root, '--yes', '--expected-hash', readResult.hash,
    'scripts', 'delete', sessionId, 'hello.py',
  ]);
  assert.equal(staleDelete.code, 1);
  assert.match(staleDelete.stderr, /changed|hash/i);

  const deleted = await runCli([
    '--workspace', root, '--yes', '--expected-hash', replacementHash,
    'scripts', 'delete', sessionId, 'hello.py',
  ]);
  assert.equal(deleted.code, 0, deleted.stderr);
  assert.equal(JSON.parse(deleted.stdout).observation.result.deleted, 'hello.py');
  const empty = await runCli(['--workspace', root, '--yes', 'scripts', 'list', sessionId]);
  assert.equal(empty.code, 0, empty.stderr);
  assert.deepEqual(JSON.parse(empty.stdout).observation.result.files, []);
});

test('profile drafting uses the approved no-tool provider request and writes a private new output file', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-profile-draft-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const output = path.join(root, 'draft.json');
  const expectedProfile = AgentProfile.createDefault();
  let requestBody = null, authorization = null;
  const server = http.createServer(async (request, response) => {
    const chunks = [];
    for await (const chunk of request) chunks.push(chunk);
    requestBody = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    authorization = request.headers.authorization;
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ assistantMessage: 'Draft ready for review.', profile: expectedProfile }) } }] }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));

  const endpoint = `http://127.0.0.1:${server.address().port}/v1/chat/completions`;
  const env = { ...process.env, RABBITHOLE_CLI_TEST_KEY: 'cli-test-secret' };
  const result = await runCli([
    '--workspace', root, '--transport', 'openai', '--endpoint', endpoint, '--model', 'test-model',
    '--api-key-env', 'RABBITHOLE_CLI_TEST_KEY', '--max-retries', '0', '--request-timeout', '5',
    '--yes', '--output', output, 'profile', 'draft', '--goal', 'Coordinate a small API maintenance team',
  ], env);
  assert.equal(result.code, 0, result.stderr);
  assert.equal(JSON.parse(result.stdout).assistantMessage, 'Draft ready for review.');
  assert.equal(authorization, 'Bearer cli-test-secret');
  assert.equal(JSON.parse(requestBody.messages[1].content).purpose, 'agent_profile_generation');
  assert.match(requestBody.messages[1].content, /"tools":\[\]/, 'profile drafting cannot call tools');
  assert.equal(requestBody.model, 'test-model');
  const saved = JSON.parse(await fs.readFile(output, 'utf8'));
  assert.equal(saved.id, expectedProfile.id);
  if (process.platform !== 'win32') assert.equal((await fs.stat(output)).mode & 0o777, 0o600);
  assert.doesNotMatch(result.stdout + result.stderr, /cli-test-secret/);
});

test('headless MCP CLI stores credentials privately and gates explicit server and tool operations', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'rabbithole-cli-mcp-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const storage = path.join(root, 'private-mcp');
  const configPath = path.join(root, 'fixture.json');
  const serverScript = String.raw`
'use strict';
const readline = require('node:readline');
readline.createInterface({ input: process.stdin }).on('line', line => {
  let frame;
  try { frame = JSON.parse(line); } catch { return; }
  if (frame.id === undefined) return;
  let result = {};
  if (frame.method === 'initialize') result = { protocolVersion: '2025-03-26', capabilities: { tools: {} }, serverInfo: { name: 'fixture-mcp', version: '1' } };
  else if (frame.method === 'tools/list') result = { tools: [{ name: 'echo', description: 'Echo a text value.', inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'], additionalProperties: false } }] };
  else if (frame.method === 'tools/call') result = { content: [{ type: 'text', text: 'Echo: ' + frame.params.arguments.text }], isError: false };
  process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: frame.id, result }) + '\n');
});
`;
  const config = {
    name: 'Fixture MCP', engine: 'fixture', transport: 'stdio', command: process.execPath,
    args: ['-e', serverScript], env: { MCP_FIXTURE_TOKEN: 'fixture-mcp-secret' }, cwd: root,
  };
  await fs.writeFile(configPath, JSON.stringify(config), { mode: 0o600 });

  const connected = await runCli(['--mcp-storage', storage, '--yes', 'mcp', 'connect', configPath]);
  assert.equal(connected.code, 0, connected.stderr);
  assert.doesNotMatch(connected.stdout + connected.stderr, /fixture-mcp-secret/);
  const connection = JSON.parse(connected.stdout).server;
  assert.equal(connection.name, 'Fixture MCP');
  assert.deepEqual(connection.toolNames, ['echo']);
  assert.match(connection.id, /^[a-f0-9-]{36}$/i);

  const metadataPath = path.join(storage, 'connections.json');
  const secretPath = path.join(storage, 'secrets', connection.id + '.json');
  const listed = await runCli(['--mcp-storage', storage, 'mcp', 'list']);
  assert.equal(listed.code, 0, listed.stderr);
  assert.equal(JSON.parse(listed.stdout).connections[0].id, connection.id);
  if (process.platform !== 'win32') {
    assert.equal((await fs.stat(storage)).mode & 0o777, 0o700);
    assert.equal((await fs.stat(path.join(storage, 'secrets'))).mode & 0o777, 0o700);
    assert.equal((await fs.stat(metadataPath)).mode & 0o777, 0o600);
    assert.equal((await fs.stat(secretPath)).mode & 0o777, 0o600);
  }
  assert.match(await fs.readFile(secretPath, 'utf8'), /fixture-mcp-secret/);

  const mcpCli = require('../src/cli-mcp.cjs');
  const priorXdg = process.env.XDG_CONFIG_HOME, priorMcpStorage = process.env.RABBITHOLE_MCP_STORAGE;
  try {
    process.env.XDG_CONFIG_HOME = path.join(root, 'xdg-config');
    delete process.env.RABBITHOLE_MCP_STORAGE;
    assert.equal(mcpCli.storageRoot({}), path.join(root, 'xdg-config', 'rabbithole', 'mcp'));
  } finally {
    if (priorXdg === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = priorXdg;
    if (priorMcpStorage === undefined) delete process.env.RABBITHOLE_MCP_STORAGE; else process.env.RABBITHOLE_MCP_STORAGE = priorMcpStorage;
  }
  const runConnections = await mcpCli.prepareRun({ mcpStorage: storage }, [connection.id]);
  const prepared = await runConnections.refresh();
  assert.equal(prepared.connections[0].id, connection.id);
  assert.equal(prepared.definitions.length, 1);
  assert.equal(runConnections.connections.toolDetails(prepared.definitions[0].name).tool, 'echo');
  assert.equal(prepared.definitions[0].permission, 'commands');
  const directResult = await runConnections.connections.call(prepared.definitions[0].name, { text: 'hello' });
  assert.equal(directResult.content[0].text, 'Echo: hello');
  await assert.rejects(runConnections.connections.call(prepared.definitions[0].name, { other: 1 }), /text is required by the MCP server/);

  const denied = await runCli(['--mcp-storage', storage, '--yes', 'mcp', 'call', connection.id, 'echo', '{"text":"hello"}']);
  assert.equal(denied.code, 1);
  assert.match(denied.stderr, /requires --allow-commands/);
  const called = await runCli(['--mcp-storage', storage, '--allow-commands', '--yes', 'mcp', 'call', connection.id, 'echo', '{"text":"hello"}']);
  assert.equal(called.code, 1);
  assert.match(called.stderr, /MCP operation was not approved/);
  assert.match(called.stderr, /RabbitHole MCP tool call/);
  const invalid = await runCli(['--mcp-storage', storage, '--allow-commands', '--yes', 'mcp', 'call', connection.id, 'echo', '{"other":1}']);
  assert.equal(invalid.code, 1);
  assert.match(invalid.stderr, /MCP operation was not approved/);

  const disabled = await runCli(['--mcp-storage', storage, '--yes', 'mcp', 'enable', connection.id, 'off']);
  assert.equal(disabled.code, 0, disabled.stderr);
  await assert.rejects(mcpCli.prepareRun({ mcpStorage: storage }, [connection.id]), /disabled/);
  const removed = await runCli(['--mcp-storage', storage, '--yes', 'mcp', 'remove', connection.id]);
  assert.equal(removed.code, 0, removed.stderr);
  assert.equal(JSON.parse(removed.stdout).removed, true);
  await assert.rejects(fs.access(secretPath), { code: 'ENOENT' });
});
