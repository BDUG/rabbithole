import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { dirname, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import test, { after } from 'node:test';
import { Client } from '@modelcontextprotocol/client';
import { StdioClientTransport } from '@modelcontextprotocol/client/stdio';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const checkResults = [];

const cases = [
  {
    env: 'TRACKER_MCP_BINARY',
    name: 'suite-task-trackers',
    expectedTools: [
      'tracker_create_issue',
      'tracker_update_issue',
      'tracker_list_issues',
      'github_projects_add_item',
      'github_projects_update_item_field'
    ],
    tool: 'tracker_list_issues',
    args: { provider: 'invalid', token: 'qualification-placeholder' },
    errorText: 'Enter the tracker HTTPS base URL'
  },
  {
    env: 'CODE_HOSTING_MCP_BINARY',
    name: 'suite-code-hosting',
    expectedTools: [
      'code_host_list_pull_requests',
      'code_host_get_pull_request',
      'code_host_list_ci_runs',
      'code_host_list_repository_files',
      'code_host_read_file'
    ],
    tool: 'code_host_list_pull_requests',
    args: { provider: 'invalid', token: 'qualification-placeholder', target: 'owner/repo' },
    errorText: 'Choose GitHub or GitLab'
  }
];

for (const item of cases) {
  test(`${item.name} interoperates with the official MCP TypeScript client over stdio`, { timeout: 20_000 }, async () => {
    const command = process.env[item.env];
    const record = {
      server: item.name,
      binary: command ? relative(repoRoot, resolve(command)).split(sep).join('/') : null,
      status: 'running'
    };
    checkResults.push(record);
    let client;
    try {
      assert.ok(command, `${item.env} must point to a built server binary`);
      await access(command);
      record.binarySha256 = createHash('sha256').update(await readFile(command)).digest('hex');

      client = new Client({ name: 'suite-mcp-interop-test', version: '1.0.0' });
      const transport = new StdioClientTransport({ command, args: [] });
      await client.connect(transport);
      record.serverInfo = client.getServerVersion();
      record.protocolEra = client.getProtocolEra();
      record.protocolVersion = client.getNegotiatedProtocolVersion();
      assert.equal(record.serverInfo?.name, item.name);
      assert.equal(record.protocolEra, 'legacy');
      assert.equal(record.protocolVersion, '2025-11-25');

      const discovery = await client.listTools();
      const names = discovery.tools.map((tool) => tool.name).sort();
      assert.deepEqual(names, [...item.expectedTools].sort());
      record.discoveredTools = names;

      const result = await client.callTool({ name: item.tool, arguments: item.args });
      assert.equal(result.isError, true);
      const errorText = result.content.map((block) => block.text ?? '').join('\n');
      assert.match(errorText, new RegExp(item.errorText));
      record.preflightError = errorText;
      record.status = 'passed';
    } catch (error) {
      record.status = 'failed';
      record.error = error instanceof Error ? error.message : String(error);
      throw error;
    } finally {
      await client?.close().catch(() => {});
    }
  });
}

async function sourceFiles(root, output = []) {
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'target') continue;
    const path = resolve(root, entry.name);
    if (entry.isDirectory()) await sourceFiles(path, output);
    else if (entry.isFile()) output.push(path);
  }
  return output;
}

after(async () => {
  const reportPath = process.env.MCP_INTEROP_REPORT;
  if (!reportPath) return;

  const scopedRoot = resolve(repoRoot, 'mcp-server');
  const paths = (await sourceFiles(scopedRoot)).sort();
  const sourceHash = createHash('sha256');
  for (const path of paths) {
    sourceHash.update(relative(repoRoot, path).split(sep).join('/'));
    sourceHash.update('\0');
    sourceHash.update(await readFile(path));
    sourceHash.update('\0');
  }
  const clientPackage = JSON.parse(await readFile(new URL('../node_modules/@modelcontextprotocol/client/package.json', import.meta.url), 'utf8'));
  const rustVersion = execFileSync('rustc', ['--version'], { encoding: 'utf8' }).trim();
  const statuses = checkResults.map(({ server, status, protocolVersion, protocolEra }) => ({ server, status, protocolVersion, protocolEra }));
  const report = {
    schemaVersion: 1,
    generatedAt: new Date().toISOString(),
    source: {
      gitCommit: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: repoRoot, encoding: 'utf8' }).trim(),
      scope: 'mcp-server/** excluding node_modules and target',
      fileCount: paths.length,
      sha256: sourceHash.digest('hex')
    },
    environment: {
      platform: process.platform,
      architecture: process.arch,
      node: process.version,
      rust: rustVersion,
      client: '@modelcontextprotocol/client',
      clientVersion: clientPackage.version
    },
    checks: checkResults,
    summary: {
      total: checkResults.length,
      passed: checkResults.filter((item) => item.status === 'passed').length,
      failed: checkResults.filter((item) => item.status === 'failed').length
    },
    protocolCoverage: ['initialize negotiation 2025-11-25', 'tools/list', 'preflight tool error over stdio'],
    limitations: ['Does not qualify MCP HTTP, authentication, malformed frames, streaming, cancellation, reconnects, A2A, ACP or live provider APIs.']
  };
  const destination = resolve(process.cwd(), reportPath);
  await mkdir(dirname(destination), { recursive: true });
  await writeFile(destination, `${JSON.stringify(report, null, 2)}\n`);
});
