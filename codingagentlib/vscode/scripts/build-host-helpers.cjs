'use strict';

const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');
const sources = path.resolve(root, '../javascript');
const packagedSources = path.join(root, 'javascript');
const helpers = [
  ['contracts.js', 'contracts.js'],
  ['contracts-data.js', 'contracts-data.js'],
  ['guardrails.js', 'guardrails.js'],
  ['handoff.js', 'handoff.cjs'],
  ['executable.js', 'executable.cjs'],
  ['mcp-transports.js', 'mcp-transports.cjs'],
  ['result-judge.js', 'result-judge.cjs'],
  ['agent-fleet.js', 'agent-fleet.cjs'],
  ['collaboration.js', 'collaboration.cjs'],
  ['plan-approval.js', 'plan-approval.cjs'],
  ['peer-messaging.js', 'peer-messaging.cjs'],
  ['background-tasks.js', 'background-tasks.cjs'],
  ['session-wakeups.js', 'session-wakeups.cjs'],
  ['code-mode.js', 'code-mode.cjs'],
  ['structured-output.js', 'structured-output.cjs'],
  ['managed-prompts.js', 'managed-prompts.cjs'],
  ['managed-prompts-langfuse.js', 'managed-prompts-langfuse.cjs'],
  ['managed-prompts-langsmith.js', 'managed-prompts-langsmith.cjs'],
  ['managed-prompts-promptlayer.js', 'managed-prompts-promptlayer.cjs'],
  ['browser-capability.js', 'browser-capability.cjs'],
  ['workspace-backend.js', 'workspace-backend.cjs'],
  ['guardrails.js', 'guardrails.cjs'],
  ['internet-research.js', 'internet-research.cjs'],
  ['cache-diagnostics.js', 'cache-diagnostics.cjs'],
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
  fs.mkdirSync(packagedSources, {recursive: true});
  for (const entry of fs.readdirSync(sources, {withFileTypes: true})) {
    if (!entry.isFile() || !entry.name.endsWith('.js') || entry.name.endsWith('.test.js')) continue;
    const source = path.join(sources, entry.name);
    const destination = path.join(packagedSources, entry.name);
    const contents = fs.readFileSync(source);
    try { if (fs.readFileSync(destination).equals(contents)) continue; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
    fs.writeFileSync(destination, contents);
  }
  const alias = path.join(root, 'src', 'executable.js');
  const aliasContents = Buffer.from("module.exports = require('./executable.cjs');\n");
  try { if (!fs.readFileSync(alias).equals(aliasContents)) fs.writeFileSync(alias, aliasContents); }
  catch (error) { if (error.code !== 'ENOENT') throw error; fs.writeFileSync(alias, aliasContents); }
  process.stdout.write('Prepared canonical host JavaScript helpers.\n');
}

if (require.main === module) build();

module.exports = { build };
