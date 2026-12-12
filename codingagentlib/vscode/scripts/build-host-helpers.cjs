'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const sources = path.resolve(root, '../javascript');
const helpers = [
  ['handoff.js', 'handoff.cjs'],
  ['executable.js', 'executable.cjs'],
  ['mcp-transports.js', 'mcp-transports.cjs'],
  ['result-judge.js', 'result-judge.cjs'],
  ['guardrails.js', 'guardrails.cjs'],
];

function copyIfChanged(source, destination) {
  const contents = fs.readFileSync(path.join(sources, source));
  const target = path.join(root, 'src', destination);
  try { if (fs.readFileSync(target).equals(contents)) return; }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  fs.writeFileSync(target, contents);
}

function build() {
  for (const [source, destination] of helpers) copyIfChanged(source, destination);
  const alias = path.join(root, 'src', 'executable.js');
  const aliasContents = Buffer.from("module.exports = require('./executable.cjs');\n");
  try { if (!fs.readFileSync(alias).equals(aliasContents)) fs.writeFileSync(alias, aliasContents); }
  catch (error) { if (error.code !== 'ENOENT') throw error; fs.writeFileSync(alias, aliasContents); }
  process.stdout.write('Prepared canonical host JavaScript helpers.\n');
}

if (require.main === module) build();

module.exports = { build };
