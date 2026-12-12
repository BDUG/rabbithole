'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const {spawnSync} = require('node:child_process');

const repositoryRoot = path.resolve(__dirname, '../../..');
const sourceScope = 'codingagentlib/vscode';
const sourceDependencies = Object.freeze([
  'codingagentlib/javascript/handoff.js',
  'codingagentlib/javascript/executable.js',
  'codingagentlib/javascript/mcp-transports.js',
  'codingagentlib/javascript/result-judge.js',
  'codingagentlib/javascript/guardrails.js',
  'codingagentlib/rust',
]);

function git(args) {
  const result = spawnSync('git', args, {cwd: repositoryRoot, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024});
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error((result.stderr || 'git command failed').trim());
  return result.stdout;
}

function version(command, args) {
  const result = spawnSync(command, args, {cwd: repositoryRoot, encoding: 'utf8'});
  return result.status === 0 ? result.stdout.trim().split('\n')[0] : 'unavailable';
}

async function sourceIdentity() {
  const commit = git(['rev-parse', 'HEAD']).trim();
  const names = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', sourceScope, ...sourceDependencies])
    .split('\0').filter(Boolean).sort();
  if (!names.length) throw Error('No Git-visible package source files found.');
  const hash = crypto.createHash('sha256');
  for (const name of names) {
    const absolute = path.join(repositoryRoot, name);
    let kind, content;
    try {
      const stat = await fs.lstat(absolute);
      if (stat.isSymbolicLink()) {kind = 'symlink'; content = Buffer.from(await fs.readlink(absolute));}
      else if (stat.isFile()) {kind = 'file'; content = await fs.readFile(absolute);}
      else {kind = 'other'; content = Buffer.from(String(stat.mode));}
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      kind = 'deleted'; content = Buffer.alloc(0);
    }
    hash.update(name.replaceAll(path.sep, '/') + '\0' + kind + '\0');
    hash.update(content); hash.update('\0');
  }
  return {commit, scope: sourceScope, dependencies: sourceDependencies, sha256: hash.digest('hex'), files: names.length};
}

async function artifactIdentity(filename) {
  const absolute = path.resolve(filename), bytes = await fs.readFile(absolute);
  return {path: absolute, sha256: crypto.createHash('sha256').update(bytes).digest('hex'), bytes: bytes.length};
}

async function createProvenance(filename) {
  return {format: 'release-provenance/v1', createdAt: new Date().toISOString(), platform: process.platform, arch: process.arch,
    tools: {node: process.version, npm: version('npm', ['--version']), rustc: version('rustc', ['--version']), cargo: version('cargo', ['--version'])},
    command: ['node', path.resolve(process.argv[1]), ...process.argv.slice(2)],
    source: await sourceIdentity(), artifact: await artifactIdentity(filename)};
}

function option(name) {
  const index = process.argv.indexOf(name);
  return index < 0 ? undefined : process.argv[index + 1];
}

if (require.main === module) {
  (async () => {
    const artifactPath = option('--artifact'), outputPath = option('--out');
    if (!artifactPath || !outputPath) throw Error('Usage: node scripts/release-provenance.cjs --artifact <file> --out <json>');
    const provenance = await createProvenance(artifactPath);
    const target = path.resolve(outputPath);
    await fs.mkdir(path.dirname(target), {recursive: true});
    await fs.writeFile(target, JSON.stringify(provenance, null, 2) + '\n');
    process.stdout.write(JSON.stringify(provenance) + '\n');
  })().catch(error => {console.error(error.message || String(error)); process.exitCode = 1;});
}

module.exports = {sourceScope, sourceDependencies, sourceIdentity, artifactIdentity, createProvenance};
