'use strict';

const os = require('node:os');
const path = require('node:path');
const { run } = require('../test/installed-ui.cjs');

const vsix = process.env.VSCODE_VSIX || path.resolve(__dirname, '../rabbithole-linux-x64-0.30.0.vsix');
const report = process.env.VSCODE_TEST_REPORT || path.join(os.tmpdir(), 'installed-vsix-flow-report.json');

run({
  executable: process.env.VSCODE_EXECUTABLE,
  cli: process.env.VSCODE_CLI,
  vsix: path.resolve(vsix),
  report: path.resolve(report),
  keep: process.env.VSCODE_TEST_KEEP === '1',
})
  .catch((error) => { console.error(error); process.exitCode = 1; });
