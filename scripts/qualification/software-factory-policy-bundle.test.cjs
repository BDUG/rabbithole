'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const Runner = require('./software-factory-policy-bundle.cjs');
const ReleaseProvenance = require('../../codingagentlib/vscode/scripts/release-provenance.cjs');

async function main() {
  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'software-factory-policy-bundle-test-'));
  const repo = path.join(temporary, 'repo');
  const decoy = path.join(temporary, 'decoy');
  const linkedParent = path.join(temporary, 'linked-parent');
  const outside = path.join(temporary, 'outside');
  const previous = {};
  const injected = {
    GIT_CONFIG_COUNT: '2',
    GIT_CONFIG_KEY_0: 'core.bare',
    GIT_CONFIG_VALUE_0: 'true',
    GIT_CONFIG_KEY_1: 'core.hooksPath',
    GIT_CONFIG_VALUE_1: path.join(temporary, 'untrusted-hooks'),
    GIT_DIR: path.join(decoy, '.git'),
    GIT_WORK_TREE: decoy,
    GIT_INDEX_FILE: path.join(decoy, 'index'),
    GIT_CONFIG_PARAMETERS: 'core.bare=true',
    PATH: path.join(temporary, 'untrusted-bin'),
    TMPDIR: path.join(temporary, 'untrusted-tmp'),
  };
  for (const [key, value] of Object.entries(injected)) {
    previous[key] = process.env[key];
    process.env[key] = value;
  }

  try {
    await Promise.all([fs.mkdir(repo, { recursive: true }), fs.mkdir(decoy, { recursive: true }), fs.mkdir(outside, { recursive: true })]);
    const safeEnv = Runner.safeGitEnv(path.join(temporary, 'safe-home'));
    for (const key of Object.keys(injected).filter(key => !['GIT_CONFIG_COUNT', 'PATH', 'TMPDIR'].includes(key))) assert.equal(Object.hasOwn(safeEnv, key), false, key + ' must not be inherited');
    assert.equal(safeEnv.GIT_CONFIG_COUNT, '0');
    assert.equal(safeEnv.GIT_CONFIG_NOSYSTEM, '1');
    assert.equal(safeEnv.GIT_CONFIG_GLOBAL, os.devNull);
    assert.equal(safeEnv.PATH, '/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin');
    assert.equal(safeEnv.TMPDIR, '/tmp');

    await Runner.git(repo, ['init', '--quiet', '--initial-branch=main']);
    await Runner.git(decoy, ['init', '--quiet', '--initial-branch=main']);
    await fs.writeFile(path.join(repo, 'tracked.txt'), 'tracked\n');
    await Runner.git(repo, ['add', 'tracked.txt']);
    await Runner.git(repo, ['-c', 'commit.gpgsign=false', 'commit', '--quiet', '-m', 'test snapshot']);
    const top = await Runner.git(repo, ['rev-parse', '--show-toplevel']);
    assert.equal(path.resolve(top.stdout.trim()), repo, 'ambient Git repository overrides must not redirect Git');
    const bare = await Runner.git(repo, ['config', '--get', 'core.bare']);
    assert.equal(bare.stdout.trim(), 'false', 'ambient Git config injection must not affect the repository');
    await assert.rejects(() => Runner.git(repo, ['config', '--get', 'core.hooksPath']), /returned non-zero exit status|Command failed/);

    await fs.writeFile(path.join(repo, 'untracked.txt'), 'untracked\n');
    await assert.rejects(() => Runner.trackedAndUntrackedFiles(repo), /pass --include-untracked/);
    const explicit = await Runner.trackedAndUntrackedFiles(repo, { includeUntracked: true });
    assert.deepEqual(explicit.untrackedFiles, ['untracked.txt']);
    assert(explicit.files.includes('tracked.txt'));

    const snapshotRoot = path.join(temporary, 'snapshot');
    const candidateRoot = path.join(temporary, 'candidate');
    const scopedPath = 'codingagentlib/vscode/runner.cjs';
    const scopedSource = path.join(snapshotRoot, scopedPath);
    const copiedBytes = Buffer.from('snapshot version one\n');
    await fs.mkdir(path.dirname(scopedSource), { recursive: true });
    await fs.writeFile(scopedSource, copiedBytes);
    const dependencyFiles = ReleaseProvenance.sourceDependencies.map(dependency =>
      dependency === 'codingagentlib/rust' ? dependency + '/src/lib.rs' : dependency);
    const dependencyBytes = new Map();
    for (const file of dependencyFiles) {
      const bytes = Buffer.from('snapshot source: ' + file + '\n');
      dependencyBytes.set(file, bytes);
      const source = path.join(snapshotRoot, file);
      await fs.mkdir(path.dirname(source), { recursive: true });
      await fs.writeFile(source, bytes);
    }
    const sourceFiles = [scopedPath, ...dependencyFiles];
    await Runner.copySourceFiles(snapshotRoot, candidateRoot, sourceFiles);
    await fs.writeFile(scopedSource, 'concurrent source edit\n');
    const snapshotScan = await Runner.scanSnapshotFiles(candidateRoot, sourceFiles);
    assert.equal(snapshotScan.passed, true);
    const sourceIdentity = await Runner.sourceIdentityFromSnapshot(candidateRoot, sourceFiles, 'fixture-parent-commit');
    const expectedHash = crypto.createHash('sha256');
    for (const file of [...sourceFiles].sort()) {
      expectedHash.update(file + '\0file\0');
      expectedHash.update(file === scopedPath ? copiedBytes : dependencyBytes.get(file));
      expectedHash.update('\0');
    }
    assert.equal(sourceIdentity.commit, 'fixture-parent-commit');
    assert.equal(sourceIdentity.scope, ReleaseProvenance.sourceScope);
    assert.deepEqual(sourceIdentity.dependencies, ReleaseProvenance.sourceDependencies);
    assert.equal(sourceIdentity.files, sourceFiles.length);
    assert.equal(sourceIdentity.sha256, expectedHash.digest('hex'), 'source identity must bind canonical JavaScript and Rust inputs from copied snapshot bytes');
    assert.equal(await fs.readFile(path.join(candidateRoot, scopedPath), 'utf8'), copiedBytes.toString('utf8'));

    let cloneAttempts = 0;
    const retryRoot = path.join(temporary, 'bundle-replay-retry');
    const replay = await Runner.cloneCandidateBundle('fixture.bundle', retryRoot, {
      clone: async (_bundle, destination) => {
        cloneAttempts += 1;
        if (cloneAttempts === 1) {
          await fs.mkdir(destination, { recursive: true });
          await fs.writeFile(path.join(destination, 'partial'), 'discarded');
          throw Error('transient checkout write failure');
        }
        await fs.mkdir(destination, { recursive: true });
        await fs.writeFile(path.join(destination, 'replayed'), 'complete');
      },
    });
    assert.deepEqual(replay, { attempts: 2, recoveredAfterRetry: true });
    assert.equal(cloneAttempts, 2);
    assert.deepEqual(await fs.readdir(retryRoot), ['replayed'], 'retry removes the partial checkout before replay');

    const runtimeSource = path.join(temporary, 'runtime-source');
    const runtimeCandidate = path.join(temporary, 'runtime-candidate');
    const lockPath = 'codingagentlib/vscode/package-lock.json';
    const lockBytes = Buffer.from('{"lockfileVersion":3}\n');
    const sourceLock = path.join(runtimeSource, lockPath);
    const candidateLock = path.join(runtimeCandidate, lockPath);
    const dependencyFile = path.join(runtimeSource, 'codingagentlib/vscode/node_modules/example/index.js');
    await Promise.all([fs.mkdir(path.dirname(sourceLock), { recursive: true }), fs.mkdir(path.dirname(candidateLock), { recursive: true }), fs.mkdir(path.dirname(dependencyFile), { recursive: true })]);
    await Promise.all([fs.writeFile(sourceLock, lockBytes), fs.writeFile(candidateLock, lockBytes), fs.writeFile(dependencyFile, 'module.exports = true;\n')]);
    const runtime = await Runner.prepareRuntimeDependencies(runtimeSource, runtimeCandidate);
    assert.equal(runtime.packageLockSha256, crypto.createHash('sha256').update(lockBytes).digest('hex'));
    const dependencyArchivePath = path.join(temporary, 'runtime-dependencies.tar.gz');
    const replayRoot = path.join(temporary, 'dependency-archive-replay');
    const archive = await Runner.archiveRuntimeDependencies(runtimeSource, dependencyArchivePath, temporary, {
      run: async (_command, args) => {
        if (args[0] === '--version') return {stdout: 'tar fixture 1.0\n'};
        if (args.includes('-czf')) {
          await fs.writeFile(args[args.indexOf('-czf') + 1], 'archive fixture');
          return {stdout: ''};
        }
        if (args[0] === '-xzf') {
          const extracted = path.join(args[args.indexOf('-C') + 1], 'codingagentlib/vscode/node_modules');
          await fs.mkdir(path.dirname(extracted), {recursive: true});
          await fs.cp(path.join(runtimeSource, 'codingagentlib/vscode/node_modules'), extracted, {recursive: true});
          return {stdout: ''};
        }
        throw Error('Unexpected tar fixture command.');
      },
    });
    assert.equal(archive.replayVerified, true);
    assert.deepEqual(archive.sourceTreeBeforeChecks, archive.archiveReplayTree);
    await assert.rejects(() => fs.access(replayRoot), {code: 'ENOENT'}, 'verified extraction is removed before later replay work');
    await fs.writeFile(sourceLock, '{"lockfileVersion":3,"changed":true}\n');
    await assert.rejects(() => Runner.prepareRuntimeDependencies(runtimeSource, runtimeCandidate), /differs from the copied candidate snapshot/);
    await fs.writeFile(sourceLock, lockBytes);
    const postCopyCandidate = path.join(temporary, 'runtime-post-copy-candidate');
    const postCopyLock = path.join(postCopyCandidate, lockPath);
    await fs.mkdir(path.dirname(postCopyLock), { recursive: true });
    await fs.writeFile(postCopyLock, lockBytes);
    await assert.rejects(() => Runner.prepareRuntimeDependencies(runtimeSource, postCopyCandidate, {
      copyDependencies: async (source, destination, options) => {
        await fs.cp(source, destination, options);
        await fs.writeFile(sourceLock, '{"lockfileVersion":3,"changedDuringCopy":true}\n');
      },
    }), /changed while runtime dependencies were copied/);

    await fs.writeFile(path.join(outside, 'linked.txt'), 'external\n');
    await fs.symlink(outside, linkedParent, 'dir');
    await assert.rejects(() => Runner.assertRegularFileWithDirectoryParents(temporary, 'linked-parent/linked.txt'), /rejects linked paths/);

    const credential = 'ghp_' + 'abcdefghijklmnopqrstuvwxyz0123456789ABCDEFG';
    await fs.writeFile(path.join(repo, 'credential-fixture.txt'), credential);
    await assert.rejects(async () => Runner.scanSnapshotFiles(repo, ['credential-fixture.txt']), error => {
      assert.match(error.message, /credential-fixture\.txt/);
      assert.equal(error.message.includes(credential), false, 'credential scan errors must not print matched content');
      return true;
    });
    console.log('PASS policy-bundle runner clears injected Git state, gates untracked snapshots, binds provenance and dependencies to copied bytes, rejects linked paths and redacts credential matches');
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await fs.rm(temporary, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
