'use strict';

const assert = require('node:assert/strict');
const path = require('node:path');
const test = require('node:test');
const {FORMAT_CASES, qualificationEnv, sameSourceIdentity, validateManifest} = require('./verify-app-formats.cjs');

test('format qualification maps every registered app to existing focused browser checks', () => {
  assert.equal(validateManifest(), 20);
  assert.equal(FORMAT_CASES.length, 29);
  const apps = new Set(FORMAT_CASES.map(item => item.app).filter(app => app !== 'shared-suite'));
  assert.equal(apps.size, 20);
  for (const item of FORMAT_CASES) {
    assert.match(item.coverage, /\S/);
    assert.equal(path.isAbsolute(item.file), false);
  }
  assert.ok(FORMAT_CASES.some(item => item.app === 'shared-suite' && item.file === 'shared-suite/project-zip-browser-test.cjs'));
});

test('format qualification clears ambient secrets and uses only its temporary home', () => {
  const env = qualificationEnv('/tmp/app-formats-test', {
    PATH: '/usr/bin', HOME: '/home/user', OPENAI_API_KEY: 'must-not-leak',
    REMOTE_CONTROL_BOOTSTRAP_TOKEN: 'must-not-leak', GITHUB_TOKEN: 'must-not-leak',
  });
  assert.equal(env.HOME, '/tmp/app-formats-test');
  assert.equal(env.TMPDIR, '/tmp/app-formats-test');
  assert.equal(env.PATH, '/usr/bin');
  assert.equal('OPENAI_API_KEY' in env, false);
  assert.equal('REMOTE_CONTROL_BOOTSTRAP_TOKEN' in env, false);
  assert.equal('GITHUB_TOKEN' in env, false);
});

test('format qualification rejects evidence when scoped sources change during the run', () => {
  const source = {commit: 'abc', scope: ['webapps'], sha256: 'start', files: 20};
  assert.equal(sameSourceIdentity(source, {...source, scope: ['webapps']}), true);
  assert.equal(sameSourceIdentity(source, {...source, sha256: 'changed'}), false);
  assert.equal(sameSourceIdentity(source, {...source, files: 21}), false);
  assert.equal(sameSourceIdentity(source, {...source, commit: 'def'}), false);
});
