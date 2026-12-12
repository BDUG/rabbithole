'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');

const workflow = fs.readFileSync(path.resolve(__dirname, '../.github/workflows/quality-gates.yml'), 'utf8');
const factoryPolicy = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../.github/software-factory-policy.json'), 'utf8'));

function jobSection(name) {
  const marker = new RegExp(`^  ${name}:\\r?\\n`, 'm');
  const match = marker.exec(workflow);
  assert.ok(match, `quality workflow must define the ${name} job`);
  const start = match.index + match[0].length;
  const nextJob = /^  [a-z0-9_-]+:\s*$/m.exec(workflow.slice(start));
  return workflow.slice(start, nextJob ? start + nextJob.index : workflow.length);
}

function assertStepOrder(section, before, after, label) {
  const first = section.indexOf(before);
  const second = section.indexOf(after);
  assert.notEqual(first, -1, `${label} must include: ${before}`);
  assert.notEqual(second, -1, `${label} must include: ${after}`);
  assert.ok(first < second, `${label} must run ${before} before ${after}`);
}

test('JavaScript gate installs Chromium before running browser-backed checks', () => {
  const javascript = jobSection('javascript');
  assertStepOrder(javascript, 'npx playwright install --with-deps chromium', 'node scripts/verify-suite.cjs', 'JavaScript gate');
  assertStepOrder(javascript, 'npx playwright install --with-deps chromium', 'npm test', 'JavaScript gate');
});

test('dedicated browser gates install Chromium before launching their fixtures', () => {
  assertStepOrder(
    jobSection('remote-control-pwa'),
    'npx playwright install --with-deps chromium',
    'node server/remote_control_browser_test.cjs',
    'remote-control PWA gate',
  );
  assertStepOrder(
    jobSection('app-format-qualification'),
    'npx playwright install --with-deps chromium',
    'node scripts/verify-app-formats.cjs',
    'app-format qualification gate',
  );
});

test('remote-control PWA browser step runs from the repository root with package-local Playwright', () => {
  const remoteControl = jobSection('remote-control-pwa');
  const marker = '- name: Exercise the production PWA at a mobile viewport';
  const start = remoteControl.indexOf(marker);
  assert.notEqual(start, -1, 'remote-control PWA job must define its production-markup browser step');
  const nextStep = remoteControl.indexOf('\n      - ', start + marker.length);
  const step = remoteControl.slice(start, nextStep === -1 ? undefined : nextStep);
  assert.ok(step.includes('run: node server/remote_control_browser_test.cjs'));
  assert.ok(!step.includes('working-directory:'), 'root-relative browser script must use the repository-root default');
  const harness = fs.readFileSync(path.resolve(__dirname, '../server/remote_control_browser_test.cjs'), 'utf8');
  assert.ok(harness.includes("paths: [path.resolve(__dirname, '../codingagentlib/vscode')]"), 'browser harness must resolve Playwright from the installed package');
});

test('Python gate runs the real MCP relay interoperability regression', () => {
  const python = jobSection('python');
  assert.ok(python.includes('codingagentlib.test_react_protocols'));
  assert.ok(python.includes('server.mcp_http_test'));
  assert.ok(python.includes('codingagentlib.test_profile_storage'));
  assert.ok(python.includes('codingagentlib.test_sdk_packages'));
  assert.ok(python.includes('codingagentlib.test_extension_pack'));
});

test('sandboxed software-factory Python gate retains protocol regressions', () => {
  const check = factoryPolicy.requiredChecks.find(item => item.name === 'Python SDK and server gate');
  assert.ok(check, 'factory policy must define the Python SDK and server gate');
  for (const module of ['codingagentlib.test_react_protocols', 'codingagentlib.test_profile_storage', 'codingagentlib.test_sdk_packages', 'codingagentlib.test_extension_pack', 'server.mcp_http_test']) {
    assert.ok(check.args.includes(module), `factory policy must run ${module}`);
  }
});

test('Rust gate runs profile storage conformance coverage', () => {
  const rust = jobSection('rust');
  assert.ok(rust.includes('--test profile_storage'));
  const check = factoryPolicy.requiredChecks.find(item => item.name === 'Rust SDK gate');
  assert.ok(check, 'factory policy must define the Rust SDK gate');
  assert.ok(check.args.includes('profile_storage'), 'factory policy must run profile storage tests');
});

test('sandboxed software-factory JavaScript gate covers the complete suite in bounded partitions', () => {
  const suite = fs.readFileSync(path.resolve(__dirname, 'verify-suite.cjs'), 'utf8');
  assert.ok(suite.includes('codingagentlib/vscode/test/cli-multiplexer-queue.test.cjs'), 'task-storage approval regression must run in the repository JavaScript gate');
  const checks = factoryPolicy.requiredChecks.filter(item => item.name.startsWith('Suite JavaScript unit gate (sandbox-compatible mode, part '));
  assert.equal(checks.length, 3, 'factory policy must define all three JavaScript suite partitions');
  assert.deepEqual(checks.map(item => item.args.at(-1)), ['1/3', '2/3', '3/3']);
  for (const check of checks) {
    assert.deepEqual(check.args.slice(0, 3), ['scripts/verify-suite.cjs', '--factory-policy-check', '--factory-policy-part']);
    assert.equal(check.timeout, 120000, 'each partition must stay within the native verification timeout limit');
  }
});

test('protocol gate qualifies stateless MCP 2026 over stdio and HTTP', () => {
  const protocol = jobSection('mcp-interoperability');
  assertStepOrder(protocol, 'npm ci --ignore-scripts', 'node scripts/verify-database-mcp.cjs', 'protocol gate');
  assert.ok(protocol.includes('DATABASE_MCP_INTEROP_REPORT'));
  assert.ok(protocol.includes('artifacts/*-interop-report.json'));
});

test('platform lifecycle matrix retains Linux, Windows and both macOS architectures', () => {
  const section = jobSection('vscode-multiplexer-platform');
  for (const target of ['linux-x64', 'win32-x64', 'darwin-arm64', 'darwin-x64']) {
    assert.ok(section.includes(`target: ${target}`), `platform matrix must include ${target}`);
  }
  assert.ok(section.includes('fail-fast: false'), 'one platform failure must not cancel the other platform jobs');
});
