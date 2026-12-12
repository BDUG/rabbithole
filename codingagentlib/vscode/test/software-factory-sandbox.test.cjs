'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const test = require('node:test');
const Sandbox = require('../src/software-factory-sandbox.cjs');

function fixture() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-rustup-home-'));
  const rustupHome = path.join(home, '.rustup');
  const stableBin = path.join(rustupHome, 'toolchains', 'stable-test', 'bin');
  const nightlyBin = path.join(rustupHome, 'toolchains', 'nightly-test', 'bin');
  const browserCache = path.join(home, '.cache', 'ms-playwright');
  fs.mkdirSync(stableBin, { recursive: true });
  fs.mkdirSync(nightlyBin, { recursive: true });
  fs.mkdirSync(browserCache, { recursive: true });
  fs.writeFileSync(path.join(rustupHome, 'settings.toml'), 'version = "12"\ndefault_toolchain = "nightly-test"\n');
  for (const bin of [stableBin, nightlyBin]) {
    const cargo = path.join(bin, 'cargo');
    fs.writeFileSync(cargo, '#!/bin/sh\nexit 0\n', { mode: 0o700 });
    fs.chmodSync(cargo, 0o700);
  }
  const workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'factory-rustup-candidate-'));
  return { home, rustupHome, stableBin, nightlyBin, browserCache, workspace };
}

function cleanup(value) {
  fs.rmSync(value.home, { recursive: true, force: true });
  fs.rmSync(value.workspace, { recursive: true, force: true });
}

test('sandbox resolver accepts direct executables from the selected Rustup toolchain', () => {
  const value = fixture();
  try {
    const bins = Sandbox.rustupToolchainBins(value.home);
    assert.deepEqual(bins, [value.nightlyBin, value.stableBin]);
    const pathEntries = Sandbox.safePath(value.home).split(path.delimiter);
    assert.deepEqual(pathEntries.slice(1, 3), bins);

    const resolved = Sandbox.resolveCommands(['cargo'], { home: value.home });
    assert.equal(resolved.unavailable.length, 0);
    assert.equal(resolved.entries[0].name, 'cargo');
    assert.equal(resolved.entries[0].executable, fs.realpathSync(path.join(value.nightlyBin, 'cargo')));
    assert.equal(resolved.entries[0].root, 'rustup');
  } finally {
    cleanup(value);
  }
});

test('Rustup toolchain paths are mounted read-only and available to compiler subprocesses', () => {
  const value = fixture();
  try {
    const resolved = Sandbox.resolveCommands(['cargo'], { home: value.home });
    const built = Sandbox.baseArgs({
      workspace: value.workspace,
      bwrapPath: '/usr/bin/bwrap',
      commands: resolved.entries,
      home: value.home,
    });
    const pathIndex = built.args.findIndex((argument, index) => argument === '--setenv' && built.args[index + 1] === 'PATH');
    assert.notEqual(pathIndex, -1);
    assert.equal(built.args[pathIndex + 2], ['/factory-bin', '/rustup/toolchains/nightly-test/bin', '/rustup/toolchains/stable-test/bin', ...['/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin']].join(path.delimiter));
    assert.ok(built.args.some((argument, index) => argument === '--ro-bind' && built.args[index + 1] === value.rustupHome && built.args[index + 2] === '/rustup'));
  } finally {
    cleanup(value);
  }
});

test('policy-check sandboxes expose only the read-only Playwright browser cache', () => {
  const value = fixture();
  try {
    const resolved = Sandbox.resolveCommands(['node'], { home: value.home });
    const checked = Sandbox.baseArgs({ workspace: value.workspace, bwrapPath: '/usr/bin/bwrap', commands: resolved.entries, home: value.home, policyCheck: true });
    const browserMount = checked.args.findIndex((argument, index) => argument === '--ro-bind' && checked.args[index + 1] === value.browserCache);
    assert.notEqual(browserMount, -1);
    assert.equal(checked.args[browserMount + 2], '/tmp/home/.cache/ms-playwright');

    const task = Sandbox.baseArgs({ workspace: value.workspace, bwrapPath: '/usr/bin/bwrap', commands: resolved.entries, home: value.home });
    assert.equal(task.args.includes(value.browserCache), false);
    assert.equal(task.args.includes('CODINGAGENTLIB_FACTORY_POLICY_CHECK'), false);
  } finally {
    cleanup(value);
  }
});

