#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const Factory = require('../../codingagentlib/vscode/src/software-factory.cjs');
const { sourceDependencies: SOURCE_DEPENDENCIES } = require('../../codingagentlib/vscode/scripts/release-provenance.cjs');

const execFileAsync = promisify(execFile);
const ROOT = path.resolve(__dirname, '../..');
const POLICY_PATH = '.github/software-factory-policy.json';
const SOURCE_SCOPE = 'codingagentlib/vscode';
const TEMP_ROOT = '/tmp';
const SYSTEM_PATH = ['/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin'].join(path.delimiter);
const POLICY_ARTIFACT = /^specs\/evidence\/software-factory-policy-(?:candidate|dependencies)-.*\.(?:bundle|tar\.gz)$/;
const SECRET_PATH = /(?:^|\/)(?:\.env(?:\.[^/]+)?|id_(?:rsa|dsa|ecdsa|ed25519)|[^/]*(?:private[-_]?key|credentials?)(?:\.[^/]*)?)$/i;
const SECRET_PATTERNS = [
  /-----BEGIN (?:OPENSSH |RSA |EC |DSA )?PRIVATE KEY-----/,
  /\bAKIA[0-9A-Z]{16}\b/,
  /\b(?:gh[pousr]_[A-Za-z0-9_]{30,}|github_pat_[A-Za-z0-9_]{50,})\b/,
  /\bxox[baprs]-[A-Za-z0-9-]{20,}\b/,
  /\bsk-proj-[A-Za-z0-9_-]{40,}\b/,
  /\bsk-[A-Za-z0-9_-]{48,}\b/,
  /(?:api[_-]?key|secret[_-]?key|access[_-]?token)\s*[:=]\s*["']?[A-Za-z0-9/+_=-]{32,}/i,
];

function parseArgs(argv) {
  if (argv.length === 1 && argv[0] === '--help') return null;
  const values = new Map();
  let includeUntracked = false;
  for (let index = 0; index < argv.length; index += 1) {
    const option = argv[index];
    if (option === '--include-untracked') {
      if (includeUntracked) throw Error('Duplicate --include-untracked option.');
      includeUntracked = true;
    } else if (['--output', '--bundle', '--dependencies'].includes(option)) {
      if (!argv[index + 1] || argv[index + 1].startsWith('--') || values.has(option)) throw Error('Missing or duplicate value for ' + option + '.');
      values.set(option, argv[++index]);
    } else {
      throw Error('Unknown policy-bundle option: ' + option);
    }
  }
  if (!['--output', '--bundle', '--dependencies'].every(option => values.has(option))) {
    throw Error('Use node scripts/qualification/software-factory-policy-bundle.cjs --output specs/evidence/REPORT.json --bundle specs/evidence/CANDIDATE.bundle --dependencies specs/evidence/DEPENDENCIES.tar.gz [--include-untracked].');
  }
  const paths = ['--output', '--bundle', '--dependencies'].map(option => path.resolve(ROOT, values.get(option)));
  for (const output of paths) {
    const relative = path.relative(path.join(ROOT, 'specs/evidence'), output);
    if (!relative || relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw Error('Report and bundle outputs must be new files under specs/evidence/.');
  }
  if (new Set(paths).size !== paths.length) throw Error('Report, candidate bundle and dependency archive need separate paths.');
  return { report: paths[0], bundle: paths[1], dependencies: paths[2], includeUntracked };
}

function sha256(bytes) {
  return crypto.createHash('sha256').update(bytes).digest('hex');
}

function comparePaths(left, right) {
  return left < right ? -1 : left > right ? 1 : 0;
}

async function ensureNewFile(file) {
  try { await fs.lstat(file); throw Error('Evidence output already exists: ' + path.relative(ROOT, file)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

async function exec(command, args, { cwd, env = safeGitEnv(), timeout = 60000, maxBuffer = 8 * 1024 * 1024 } = {}) {
  return execFileAsync(command, args, { cwd, env, timeout, maxBuffer, windowsHide: true, shell: false });
}

async function git(root, args, options = {}) {
  return exec('git', ['-C', root, ...args], { cwd: ROOT, env: safeGitEnv(), ...options });
}

function safeGitEnv(home = path.join(TEMP_ROOT, 'software-factory-git-home')) {
  return {
    PATH: SYSTEM_PATH,
    HOME: home,
    TMPDIR: TEMP_ROOT,
    TMP: TEMP_ROOT,
    TEMP: TEMP_ROOT,
    LANG: 'C.UTF-8',
    LC_ALL: 'C.UTF-8',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_SYSTEM: os.devNull,
    GIT_CONFIG_GLOBAL: os.devNull,
    GIT_CONFIG_COUNT: '0',
    GIT_ATTR_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_AUTHOR_NAME: 'Software Factory Evidence',
    GIT_AUTHOR_EMAIL: 'factory-evidence@example.invalid',
    GIT_COMMITTER_NAME: 'Software Factory Evidence',
    GIT_COMMITTER_EMAIL: 'factory-evidence@example.invalid',
  };
}

async function trackedAndUntrackedFiles(root, { includeUntracked = false } = {}) {
  const [trackedResult, untrackedResult] = await Promise.all([
    exec('git', ['ls-files', '--cached', '-z'], { cwd: root, env: safeGitEnv() }),
    exec('git', ['ls-files', '--others', '--exclude-standard', '-z'], { cwd: root, env: safeGitEnv() }),
  ]);
  const tracked = [...new Set(trackedResult.stdout.split('\0').filter(Boolean))];
  const candidates = [...new Set(untrackedResult.stdout.split('\0').filter(Boolean))].sort(comparePaths);
  const excludedArtifactPaths = candidates.filter(file => POLICY_ARTIFACT.test(file.replaceAll(path.sep, '/')));
  const untrackedFiles = candidates.filter(file => !POLICY_ARTIFACT.test(file.replaceAll(path.sep, '/')));
  if (untrackedFiles.length && !includeUntracked) throw Error(`Snapshot has ${untrackedFiles.length} nonignored untracked files; pass --include-untracked to include them explicitly.`);
  return {
    files: [...new Set([...tracked, ...(includeUntracked ? untrackedFiles : [])])].sort(comparePaths),
    untrackedFiles: includeUntracked ? untrackedFiles : [],
    excludedArtifactPaths,
  };
}

function normalizeRelative(file) {
  const normalized = file.split(path.sep).join('/');
  if (!normalized || normalized.startsWith('/') || normalized.split('/').some(part => !part || part === '.' || part === '..' || part === '.git')) {
    throw Error('Candidate file list contains an unsafe repository path.');
  }
  return normalized;
}

async function copySourceFiles(sourceRoot, candidateRoot, files) {
  const entries = [];
  for (const file of files) {
    const relative = normalizeRelative(file);
    const source = path.join(sourceRoot, file);
    const destination = path.join(candidateRoot, file);
    const sourceStat = await assertRegularFileWithDirectoryParents(sourceRoot, file);
    const contents = await fs.readFile(source);
    const gitMode = sourceStat.mode & 0o111 ? 0o755 : 0o644;
    await fs.mkdir(path.dirname(destination), { recursive: true });
    await fs.writeFile(destination, contents, { mode: gitMode });
    await fs.chmod(destination, gitMode);
    entries.push({ path: relative, mode: gitMode, sha256: sha256(contents) });
  }
  return entries;
}

async function assertRegularFileWithDirectoryParents(root, file) {
  const parts = normalizeRelative(file).split('/');
  let current = root;
  for (let index = 0; index < parts.length; index += 1) {
    current = path.join(current, parts[index]);
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink()) throw Error('Policy candidate snapshot rejects linked paths: ' + parts.slice(0, index + 1).join('/'));
    if (index < parts.length - 1 && !stat.isDirectory()) throw Error('Policy candidate snapshot requires regular directory parents: ' + parts.slice(0, index + 1).join('/'));
    if (index === parts.length - 1 && !stat.isFile()) throw Error('Policy candidate snapshot accepts only regular files: ' + parts.join('/'));
  }
  return await fs.lstat(current);
}

async function scanSnapshotFiles(sourceRoot, files) {
  const findings = [];
  for (const file of files) {
    const relative = normalizeRelative(file);
    await assertRegularFileWithDirectoryParents(sourceRoot, file);
    if (SECRET_PATH.test(relative)) {
      findings.push(relative);
      continue;
    }
    const contents = await fs.readFile(path.join(sourceRoot, file));
    const text = contents.toString('utf8');
    if (SECRET_PATTERNS.some(pattern => pattern.test(text))) findings.push(relative);
  }
  if (findings.length) throw Error('Credential scan rejected candidate paths: ' + findings.slice(0, 20).join(', ') + (findings.length > 20 ? ` (and ${findings.length - 20} more)` : ''));
  return { passed: true, checkedFiles: files.length, findings: [] };
}

async function sourceIdentityFromSnapshot(snapshotRoot, files, commit) {
  const inSourceSet = file => file === SOURCE_SCOPE || file.startsWith(SOURCE_SCOPE + '/') ||
    SOURCE_DEPENDENCIES.some(dependency => file === dependency || file.startsWith(dependency + '/'));
  const names = files.filter(inSourceSet).sort(comparePaths);
  if (!names.length) throw Error('No Git-visible source files found under ' + SOURCE_SCOPE);
  const hash = crypto.createHash('sha256');
  for (const name of names) {
    const contents = await fs.readFile(path.join(snapshotRoot, name));
    hash.update(name.replaceAll(path.sep, '/') + '\0file\0');
    hash.update(contents);
    hash.update('\0');
  }
  return { commit, scope: SOURCE_SCOPE, dependencies: SOURCE_DEPENDENCIES, sha256: hash.digest('hex'), files: names.length };
}

function manifestDigest(entries) {
  const sorted = [...entries].sort((a, b) => comparePaths(a.path, b.path));
  const body = sorted.map(item => `${item.mode.toString(8)}\t${item.sha256}\t${item.path}\n`).join('');
  return { fileCount: sorted.length, sha256: sha256(Buffer.from(body, 'utf8')) };
}

async function committedManifest(root) {
  const { stdout } = await git(root, ['ls-files', '--stage', '-z'], { env: safeGitEnv() });
  const entries = [];
  for (const record of stdout.split('\0').filter(Boolean)) {
    const tab = record.indexOf('\t');
    if (tab < 0) throw Error('Git returned an invalid staged-file record.');
    const metadata = record.slice(0, tab).split(' ');
    const relative = normalizeRelative(record.slice(tab + 1));
    if (metadata.length !== 3 || metadata[2] !== '0' || !['100644', '100755'].includes(metadata[0])) throw Error('Candidate tree contains an unsupported file entry: ' + relative);
    const contents = await fs.readFile(path.join(root, record.slice(tab + 1)));
    entries.push({ path: relative, mode: metadata[0] === '100755' ? 0o755 : 0o644, sha256: sha256(contents) });
  }
  return { entries, ...manifestDigest(entries) };
}

async function dependencyTree(root) {
  const entries = [];
  async function visit(directory, prefix = '') {
    const names = (await fs.readdir(directory)).sort(comparePaths);
    for (const name of names) {
      const absolute = path.join(directory, name);
      const relative = prefix ? prefix + '/' + name : name;
      const stat = await fs.lstat(absolute);
      if (stat.isSymbolicLink()) {
        entries.push({ path: relative, type: 'symlink', value: await fs.readlink(absolute) });
      } else if (stat.isDirectory()) {
        await visit(absolute, relative);
      } else if (stat.isFile()) {
        entries.push({ path: relative, type: 'file', mode: stat.mode & 0o777, sha256: sha256(await fs.readFile(absolute)) });
      } else {
        throw Error('Dependency tree contains an unsupported filesystem entry: ' + relative);
      }
    }
  }
  await visit(root);
  const body = entries.map(item => item.type === 'file'
    ? `${item.type}\t${item.mode.toString(8)}\t${item.sha256}\t${item.path}\n`
    : `${item.type}\t${item.value}\t${item.path}\n`).join('');
  return { files: entries.filter(item => item.type === 'file').length, entries: entries.length, sha256: sha256(Buffer.from(body, 'utf8')) };
}

async function prepareRuntimeDependencies(sourceRoot, candidateRoot, { copyDependencies = fs.cp } = {}) {
  const source = path.join(sourceRoot, 'codingagentlib/vscode/node_modules');
  const destination = path.join(candidateRoot, 'codingagentlib/vscode/node_modules');
  const packageLockPath = 'codingagentlib/vscode/package-lock.json';
  const candidatePackageLock = await fs.readFile(path.join(candidateRoot, packageLockPath));
  const candidatePackageLockSha256 = sha256(candidatePackageLock);
  const sourcePackageLockBefore = await fs.readFile(path.join(sourceRoot, packageLockPath));
  assert.equal(sha256(sourcePackageLockBefore), candidatePackageLockSha256, 'live package-lock.json differs from the copied candidate snapshot');
  const sourceStat = await fs.lstat(source);
  if (!sourceStat.isDirectory() || sourceStat.isSymbolicLink()) throw Error('Installed VS Code dependencies are required to run the policy bundle offline.');
  await copyDependencies(source, destination, { recursive: true, preserveTimestamps: true, dereference: false, verbatimSymlinks: true, errorOnExist: true, force: false });
  const sourcePackageLockAfter = await fs.readFile(path.join(sourceRoot, packageLockPath));
  assert.equal(sha256(sourcePackageLockAfter), candidatePackageLockSha256, 'live package-lock.json changed while runtime dependencies were copied');
  return {
    packageLockSha256: candidatePackageLockSha256,
    packageLockPath,
    copiedFrom: 'codingagentlib/vscode/node_modules',
    copiedIntoIgnoredRuntimeDirectory: 'codingagentlib/vscode/node_modules',
    tree: await dependencyTree(destination),
  };
}

async function archiveRuntimeDependencies(sourceRoot, archivePath, temporary, { run = exec } = {}) {
  const source = path.join(sourceRoot, 'codingagentlib/vscode/node_modules');
  const before = await dependencyTree(source);
  const tarVersion = (await run('tar', ['--version'])).stdout.split('\n')[0];
  await run('tar', ['--format=pax', '--sort=name', '--mtime=@0', '--owner=0', '--group=0', '--numeric-owner', '-czf', archivePath, '-C', sourceRoot, 'codingagentlib/vscode/node_modules'], { cwd: ROOT });
  const extractedRoot = path.join(temporary, 'dependency-archive-replay');
  let replayed;
  try {
    await fs.mkdir(extractedRoot, { recursive: true });
    await run('tar', ['-xzf', archivePath, '-C', extractedRoot], { cwd: ROOT });
    replayed = await dependencyTree(path.join(extractedRoot, 'codingagentlib/vscode/node_modules'));
    assert.equal(replayed.sha256, before.sha256, 'dependency archive did not reconstruct the exact source dependency tree');
  } finally {
    await fs.rm(extractedRoot, { recursive: true, force: true });
  }
  const stat = await fs.stat(archivePath);
  return {
    path: path.relative(ROOT, archivePath).split(path.sep).join('/'),
    sha256: sha256(await fs.readFile(archivePath)),
    bytes: stat.size,
    tar: tarVersion,
    command: 'tar --format=pax --sort=name --mtime=@0 --owner=0 --group=0 --numeric-owner -czf ARCHIVE.tar.gz -C SOURCE codingagentlib/vscode/node_modules',
    sourceTreeBeforeChecks: before,
    archiveReplayTree: replayed,
    replayVerified: replayed.sha256 === before.sha256,
  };
}

async function cloneCandidateBundle(bundlePath, replayRoot, { clone = (source, destination) =>
  exec('git', ['clone', '--quiet', source, destination], { cwd: ROOT, env: safeGitEnv() }) } = {}) {
  let firstError;
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    try {
      await clone(bundlePath, replayRoot);
      return { attempts: attempt, recoveredAfterRetry: Boolean(firstError) };
    } catch (error) {
      if (attempt === 2) throw error;
      firstError = error;
      await fs.rm(replayRoot, { recursive: true, force: true });
    }
  }
  throw Error('Unreachable Git bundle replay state.');
}

async function writeReport(file, report) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args) {
    process.stdout.write('Create a committed, content-addressed workspace snapshot, run its configured factory check bundle in Bubblewrap, and retain replayable Git and dependency artifacts. Untracked files require an explicit --include-untracked choice.\n\nUsage: node scripts/qualification/software-factory-policy-bundle.cjs --output specs/evidence/REPORT.json --bundle specs/evidence/CANDIDATE.bundle --dependencies specs/evidence/DEPENDENCIES.tar.gz [--include-untracked]\n');
    return;
  }
  await Promise.all([ensureNewFile(args.report), ensureNewFile(args.bundle), ensureNewFile(args.dependencies)]);
  if (process.platform !== 'linux') throw Error('This policy-bundle qualification currently requires Linux with Bubblewrap.');

  const observedAt = new Date().toISOString();
  const sourceCommit = (await git(ROOT, ['rev-parse', '--verify', 'HEAD'])).stdout.trim();
  const scriptPath = path.relative(ROOT, __filename).split(path.sep).join('/');
  const temporary = await fs.mkdtemp(path.join(TEMP_ROOT, 'software-factory-policy-bundle-'));
  const candidateRoot = path.join(temporary, 'candidate');
  const hooksPath = path.join(temporary, 'empty-hooks');
  const report = {
    format: 'software-factory-policy-bundle-run/v3',
    observedAt,
    command: 'node scripts/qualification/software-factory-policy-bundle.cjs --output ' + path.relative(ROOT, args.report).split(path.sep).join('/') + ' --bundle ' + path.relative(ROOT, args.bundle).split(path.sep).join('/') + ' --dependencies ' + path.relative(ROOT, args.dependencies).split(path.sep).join('/') + (args.includeUntracked ? ' --include-untracked' : ''),
    source: null,
    script: { path: scriptPath, sha256: '' },
    policy: { path: POLICY_PATH, sha256: '', checks: 0 },
    host: { platform: process.platform, arch: process.arch, node: process.version, git: '', npm: '', bubblewrap: '', tar: '' },
    candidate: { sha: '', fileCount: 0, treeManifestSha256: '', commitBundle: { path: path.relative(ROOT, args.bundle).split(path.sep).join('/'), sha256: '', bytes: 0, verified: false, replayAttempts: 0, recoveredAfterRetry: false } },
    runtimeDependencies: null,
    dependencyArchive: null,
    snapshot: null,
    credentialScan: null,
    checks: [],
    passed: false,
    scope: 'Configured repository policy checks executed through Factory.runRequiredChecks in Bubblewrap against a committed source snapshot. The standalone Git bundle contains the exact candidate commit and tree; node_modules are retained as a separate verified tar archive and copied into an ignored runtime directory for checks, then removed before Git replay. No model provider or GitHub CLI is invoked.',
    limitations: [
      'The report qualifies this Linux x64 host and the exact retained source snapshot only.',
      'Nonignored untracked files are included only when --include-untracked is supplied; known credential paths and high-confidence token patterns are rejected before snapshot creation.',
      'It does not qualify live provider quality, shared-board fencing, GitHub publication, actual human acceptance, other platforms, or resistance to every sandbox escape.',
    ],
  };

  try {
    await fs.mkdir(candidateRoot, { recursive: true });
    await fs.mkdir(hooksPath, { recursive: true });
    const snapshot = await trackedAndUntrackedFiles(ROOT, { includeUntracked: args.includeUntracked });
    const files = snapshot.files;
    report.snapshot = {
      trackedFileCount: files.length - snapshot.untrackedFiles.length,
      includedUntrackedFileCount: snapshot.untrackedFiles.length,
      includedUntrackedFiles: snapshot.untrackedFiles.map(file => normalizeRelative(file)),
      excludedPriorPolicyArtifactCount: snapshot.excludedArtifactPaths.length,
      excludedPriorPolicyArtifacts: snapshot.excludedArtifactPaths.map(file => normalizeRelative(file)),
    };
    const sourceEntries = await copySourceFiles(ROOT, candidateRoot, files);
    report.credentialScan = await scanSnapshotFiles(candidateRoot, files);
    report.source = await sourceIdentityFromSnapshot(candidateRoot, files, sourceCommit);
    report.script.sha256 = sha256(await fs.readFile(path.join(candidateRoot, scriptPath)));
    report.policy.sha256 = sha256(await fs.readFile(path.join(candidateRoot, POLICY_PATH)));
    const sourceManifest = manifestDigest(sourceEntries);
    const initialGit = await exec('git', ['init', '--quiet', '--initial-branch=main', candidateRoot], { cwd: ROOT, env: safeGitEnv() });
    void initialGit;
    await git(candidateRoot, ['config', 'user.name', 'Software Factory Evidence'], { env: safeGitEnv() });
    await git(candidateRoot, ['config', 'user.email', 'factory-evidence@example.invalid'], { env: safeGitEnv() });
    await git(candidateRoot, ['config', 'core.hooksPath', hooksPath], { env: safeGitEnv() });
    await git(candidateRoot, ['add', '--all'], { env: safeGitEnv() });
    await git(candidateRoot, ['-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'Create software factory policy-check snapshot'], { env: safeGitEnv() });
    report.candidate.sha = (await git(candidateRoot, ['rev-parse', '--verify', 'HEAD'], { env: safeGitEnv() })).stdout.trim();
    const committed = await committedManifest(candidateRoot);
    assert.equal(committed.sha256, sourceManifest.sha256, 'committed candidate differs from the copied source manifest');
    report.candidate.fileCount = committed.fileCount;
    report.candidate.treeManifestSha256 = committed.sha256;
    report.candidate.sourceFileListSha256 = sha256(Buffer.from(files.map(normalizeRelative).join('\0') + '\0', 'utf8'));
    report.candidate.commitTree = (await git(candidateRoot, ['rev-parse', 'HEAD^{tree}'], { env: safeGitEnv() })).stdout.trim();

    report.dependencyArchive = await archiveRuntimeDependencies(ROOT, args.dependencies, temporary);
    report.host.tar = report.dependencyArchive.tar;
    report.runtimeDependencies = await prepareRuntimeDependencies(ROOT, candidateRoot);
    assert.equal(report.runtimeDependencies.tree.sha256, report.dependencyArchive.sourceTreeBeforeChecks.sha256, 'copied runtime dependencies differ from the retained archive source tree');
    report.host.git = (await exec('git', ['--version'])).stdout.trim();
    report.host.npm = (await exec('/usr/bin/npm', ['--version'])).stdout.trim();
    report.host.bubblewrap = (await exec('/usr/bin/bwrap', ['--version'])).stdout.trim();

    const policySource = await Factory.loadPolicy(candidateRoot, POLICY_PATH);
    report.policy.checks = policySource.policy.requiredChecks.length;
    const inspectHead = async root => (await git(root, ['rev-parse', '--verify', 'HEAD'], { env: safeGitEnv() })).stdout.trim();
    const inspectClean = async root => !(await git(root, ['status', '--porcelain', '--untracked-files=normal'], { env: safeGitEnv() })).stdout.trim();
    const result = await Factory.runRequiredChecks(candidateRoot, policySource.policy, { inspectHead, inspectClean });
    report.sandbox = result.sandbox;
    report.checks = result.checks;
    report.passed = result.passed;

    await fs.rm(path.join(candidateRoot, 'codingagentlib/vscode/node_modules'), { recursive: true, force: true });

    await git(candidateRoot, ['bundle', 'create', args.bundle, 'HEAD'], { env: safeGitEnv() });
    await git(candidateRoot, ['bundle', 'verify', args.bundle], { env: safeGitEnv() });
    const bundleStat = await fs.stat(args.bundle);
    report.candidate.commitBundle.sha256 = sha256(await fs.readFile(args.bundle));
    report.candidate.commitBundle.bytes = bundleStat.size;
    const replayRoot = path.join(temporary, 'bundle-replay');
    const replay = await cloneCandidateBundle(args.bundle, replayRoot);
    report.candidate.commitBundle.replayAttempts = replay.attempts;
    report.candidate.commitBundle.recoveredAfterRetry = replay.recoveredAfterRetry;
    const replaySha = (await git(replayRoot, ['rev-parse', '--verify', 'HEAD'], { env: safeGitEnv() })).stdout.trim();
    const replayManifest = await committedManifest(replayRoot);
    report.candidate.commitBundle.verified = replaySha === report.candidate.sha && replayManifest.sha256 === report.candidate.treeManifestSha256;
    if (!report.candidate.commitBundle.verified) throw Error('Retained Git bundle did not reconstruct the exact candidate commit and content manifest.');
  } catch (error) {
    report.error = String(error.message || error).slice(0, 2000);
    report.passed = false;
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
    await writeReport(args.report, report);
  }

  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (!report.passed) process.exitCode = 1;
}

if (require.main === module) {
  main().catch(error => {
    process.stderr.write('software-factory policy bundle: ' + String(error.message || error) + '\n');
    process.exitCode = 1;
  });
}

module.exports = { safeGitEnv, git, trackedAndUntrackedFiles, assertRegularFileWithDirectoryParents, scanSnapshotFiles, sourceIdentityFromSnapshot, copySourceFiles, prepareRuntimeDependencies, archiveRuntimeDependencies, cloneCandidateBundle, sourceDependencies: SOURCE_DEPENDENCIES };
