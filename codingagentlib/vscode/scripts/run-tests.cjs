'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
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

const result = spawnSync(process.execPath, [
  '--test', '--test-concurrency=4', ...process.argv.slice(2), ...testFiles,
], { cwd: path.resolve(__dirname, '..'), stdio: 'inherit' });

if (result.error) {
  console.error(result.error.message);
  process.exitCode = 1;
} else {
  process.exitCode = result.status ?? 1;
}
