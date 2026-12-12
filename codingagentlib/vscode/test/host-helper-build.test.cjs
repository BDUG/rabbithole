'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const shared = path.resolve(root, '../javascript');
const helpers = [
  ['handoff.js', 'handoff.cjs'],
  ['executable.js', 'executable.cjs'],
  ['mcp-transports.js', 'mcp-transports.cjs'],
  ['result-judge.js', 'result-judge.cjs'],
  ['guardrails.js', 'guardrails.cjs'],
];

test('npm test prepares canonical host helpers before loading tests from a clean checkout', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
  assert.equal(manifest.scripts.pretest, 'node scripts/build-host-helpers.cjs');
  assert.equal(manifest.scripts.test, 'node scripts/run-tests.cjs');

  for (const [sourceName, helperName] of helpers) {
    const source = fs.readFileSync(path.join(shared, sourceName));
    const helper = fs.readFileSync(path.join(root, 'src', helperName));
    assert.deepEqual(helper, source, `${helperName} must match its canonical source`);
  }

  assert.equal(
    fs.readFileSync(path.join(root, 'src', 'executable.js'), 'utf8'),
    "module.exports = require('./executable.cjs');\n",
  );
});
