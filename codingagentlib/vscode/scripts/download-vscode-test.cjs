'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { downloadAndUnzipVSCode, resolveCliPathFromVSCodeExecutablePath } = require('@vscode/test-electron');

(async () => {
  const version = process.env.VSCODE_TEST_VERSION || 'stable';
  const cachePath = process.env.VSCODE_TEST_CACHE || path.join(os.tmpdir(), 'rabbithole-vscode-test-cache');
  const executable = await downloadAndUnzipVSCode({ version, cachePath });
  const cli = resolveCliPathFromVSCodeExecutablePath(executable);
  if ([executable, cli].some(value => /[\r\n]/.test(value))) throw Error('Downloaded VS Code paths cannot contain line breaks.');
  if (process.env.GITHUB_ENV) fs.appendFileSync(process.env.GITHUB_ENV, `VSCODE_EXECUTABLE=${executable}\nVSCODE_CLI=${cli}\n`);
  console.log(JSON.stringify({ version, executable, cli }));
})().catch(error => { console.error(error); process.exitCode = 1; });
