'use strict';

const { spawnSync } = require('node:child_process');

function runVscodeCli(cli, args, options = {}, platform = process.platform, spawnSyncImpl = spawnSync) {
  if (typeof cli !== 'string' || !cli.trim()) throw Error('A VS Code CLI path is required.');
  if (!Array.isArray(args) || args.some(argument => typeof argument !== 'string')) throw Error('VS Code CLI arguments must be strings.');
  const isWindowsScript = platform === 'win32' && /\.(?:cmd|bat)$/i.test(cli);
  return spawnSyncImpl(isWindowsScript ? `"${cli}"` : cli, args, { ...options, ...(isWindowsScript ? { shell: true } : {}) });
}

module.exports = { runVscodeCli };
