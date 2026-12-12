'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const crypto = require('node:crypto');
const {sourceIdentity, artifactIdentity} = require('../scripts/release-provenance.cjs');

test('release provenance binds the Git-visible VS Code worktree and artifact bytes', async () => {
  const first = await sourceIdentity(), second = await sourceIdentity();
  assert.match(first.commit, /^[a-f0-9]{40}$/);
  assert.equal(first.scope, 'codingagentlib/vscode');
  assert.deepEqual(first.dependencies, [
    'codingagentlib/javascript/handoff.js',
    'codingagentlib/javascript/executable.js',
    'codingagentlib/javascript/mcp-transports.js',
    'codingagentlib/javascript/result-judge.js',
    'codingagentlib/javascript/guardrails.js',
    'codingagentlib/rust',
  ]);
  assert.match(first.sha256, /^[a-f0-9]{64}$/);
  assert.ok(first.files > 300);
  assert.deepEqual(second, first);

  const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'release-provenance-'));
  try {
    const artifactPath = path.join(directory, 'fixture.vsix'), bytes = Buffer.from('exact artifact fixture');
    await fs.writeFile(artifactPath, bytes);
    const artifact = await artifactIdentity(artifactPath);
    assert.equal(artifact.path, artifactPath);
    assert.equal(artifact.bytes, bytes.length);
    assert.equal(artifact.sha256, crypto.createHash('sha256').update(bytes).digest('hex'));
  } finally {await fs.rm(directory, {recursive: true, force: true});}
});

test('release source scope includes canonical JavaScript helpers and Rust worker inputs', async () => {
  const source = await sourceIdentity();
  assert.ok(source.dependencies.includes('codingagentlib/javascript/result-judge.js'));
  assert.ok(source.dependencies.includes('codingagentlib/javascript/guardrails.js'));
  assert.ok(source.dependencies.includes('codingagentlib/rust'));
  assert.ok(source.files > 350);
});
