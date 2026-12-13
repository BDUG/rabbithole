'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const testDirectory = path.resolve(__dirname, '../test');
const disabledTests = new Set([
  'multiplexer-browser.test.cjs',
  'multiplexer-browser-host.test.cjs',
]);
const testFiles = fs.readdirSync(testDirectory)
  .filter(name => name.endsWith('.test.cjs') && !disabledTests.has(name))
  .sort()
  .map(name => path.join(testDirectory, name));

const testRoot = path.resolve(__dirname, '..');
const temporaryBase = process.env.RABBITHOLE_TEST_TMPDIR
  || (process.platform === 'win32' ? os.tmpdir() : '/var/tmp');
fs.mkdirSync(temporaryBase, { recursive: true });
const temporaryDirectory = fs.mkdtempSync(path.join(temporaryBase, 'rh-vscode-test-'));
let result;
try {
  result = spawnSync(process.execPath, [
    '--test', '--test-concurrency=1', ...process.argv.slice(2), ...testFiles,
  ], {
    cwd: testRoot,
    stdio: 'inherit',
    env: {
      ...process.env,
      TMPDIR: temporaryDirectory,
      TMP: temporaryDirectory,
      TEMP: temporaryDirectory,
    },
  });
} finally {
  fs.rmSync(temporaryDirectory, { recursive: true, force: true });
}

if (result?.error) {
  console.error(result.error.message);
  process.exitCode = 1;
} else {
  process.exitCode = result?.status ?? 1;
}
