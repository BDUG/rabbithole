#!/usr/bin/env node
'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const FactorySandbox = require('../../codingagentlib/vscode/src/software-factory-sandbox.cjs');
const Provenance = require('../../codingagentlib/vscode/scripts/release-provenance.cjs');

function parseArgs(argv) {
  if (argv.length !== 2 || argv[0] !== '--output' || !argv[1]) {
    throw Error('Use node scripts/qualification/software-factory-bwrap-failclosed.cjs --output specs/evidence/REPORT.json.');
  }
  return path.resolve(argv[1]);
}

function childResult(source, workspace) {
  const result = spawnSync(process.execPath, ['-e', source, workspace], {
    cwd: process.cwd(), env: process.env, encoding: 'utf8', timeout: 5000,
    windowsHide: true, maxBuffer: 16 * 1024,
  });
  if (result.error || result.status !== 0) {
    throw Error('Preflight fixture child failed: ' + String(result.stderr || result.error?.message || result.status).slice(0, 1000));
  }
  return JSON.parse(String(result.stdout || '').trim());
}

async function main() {
  const output = parseArgs(process.argv.slice(2));
  try { await fs.lstat(output); throw Error('Evidence output already exists; choose a new path.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (process.platform !== 'linux') throw Error('This probe requires Linux.');

  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'software-factory-bwrap-failclosed-'));
  const workspace = path.join(temporary, 'workspace');
  const sandboxPath = path.resolve(__dirname, '../../codingagentlib/vscode/src/software-factory-sandbox.cjs');
  const executablePath = path.resolve(__dirname, '../../codingagentlib/vscode/src/executable.cjs');
  const report = {
    format: 'rabbithole/software-factory-bwrap-failclosed/v1',
    observedAt: new Date().toISOString(),
    command: 'node scripts/qualification/software-factory-bwrap-failclosed.cjs --output ' + path.relative(process.cwd(), output).split(path.sep).join('/'),
    source: {
      extension: await Provenance.sourceIdentity(),
      probeScript: { path: path.relative(process.cwd(), __filename).split(path.sep).join('/'), sha256: crypto.createHash('sha256').update(await fs.readFile(__filename)).digest('hex') },
    },
    environment: { node: process.version, platform: process.platform, arch: process.arch, kernel: os.release(), bubblewrap: null },
    status: 'failed',
    checks: [],
    limitations: [
      'This probe exercises fail-closed validation on the recorded Linux host; two Bubblewrap failure cases are dependency-injected fixtures, not missing or broken system installations.',
      'It does not qualify other Linux runtime classes, prove resistance to every kernel or sandbox escape, or exercise live providers, GitHub or human review.',
    ],
  };

  try {
    await fs.mkdir(workspace, { recursive: true });
    const bwrapVersion = spawnSync('bwrap', ['--version'], { encoding: 'utf8', windowsHide: true });
    if (bwrapVersion.error || bwrapVersion.status !== 0) throw Error('Bubblewrap is required for this probe.');
    report.environment.bubblewrap = String(bwrapVersion.stdout || '').trim();

    const expectRejected = async (name, action, pattern, simulated = false) => {
      try {
        await action();
        report.checks.push({ name, simulated, passed: false, observed: 'accepted invalid input' });
      } catch (error) {
        const message = String(error.message || error);
        report.checks.push({ name, simulated, passed: pattern.test(message), observed: message.slice(0, 500) });
      }
    };

    await expectRejected('filesystem root cannot be an authorized candidate',
      () => FactorySandbox.preflight({ workspace: path.parse(workspace).root, commands: [] }), /refuses a filesystem root/);
    await expectRejected('host home cannot be an authorized candidate',
      () => FactorySandbox.preflight({ workspace: os.homedir(), commands: [] }), /contains the host home directory/);
    await expectRejected('working directory outside the candidate is rejected before invocation',
      () => FactorySandbox.commandInvocation({ workspace, cwd: temporary, command: 'node', args: [], commands: ['node'] }), /working directory resolves outside/);
    await expectRejected('unavailable executable blocks preflight',
      () => FactorySandbox.preflight({ workspace, commands: ['rabbithole-factory-probe-missing-' + crypto.randomUUID().replaceAll('-', '')] }), /cannot run in the OS boundary/);
    await expectRejected('non-bare command name is rejected',
      () => FactorySandbox.commandInvocation({ workspace, command: '../node', args: [], commands: ['node'] }), /bare executable and literal string arguments/);
    await expectRejected('NUL-containing command argument is rejected',
      () => FactorySandbox.commandInvocation({ workspace, command: 'node', args: ['\0'], commands: ['node'] }), /bare executable and literal string arguments/);

    const nonLinux = childResult(`
      const descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
      Object.defineProperty(process, 'platform', { ...descriptor, value: 'win32' });
      const sandbox = require(${JSON.stringify(sandboxPath)});
      try { sandbox.preflight({ workspace: process.argv[1], commands: [] }); process.stdout.write(JSON.stringify({ blocked: false })); process.exitCode = 1; }
      catch (error) { process.stdout.write(JSON.stringify({ blocked: /requires Linux with Bubblewrap/.test(error.message), message: error.message })); }
    `, workspace);
    report.checks.push({ name: 'unsupported non-Linux host fails closed', simulated: true, passed: nonLinux.blocked === true, observed: nonLinux.message || 'preflight did not block' });

    const missingBwrap = childResult(`
      const executable = require(${JSON.stringify(executablePath)});
      executable.resolveExecutable = () => { throw Object.assign(new Error('fixture: unavailable'), { code: 'ENOENT' }); };
      delete require.cache[require.resolve(${JSON.stringify(sandboxPath)})];
      const sandbox = require(${JSON.stringify(sandboxPath)});
      try { sandbox.preflight({ workspace: process.argv[1], commands: ['node'] }); process.stdout.write(JSON.stringify({ blocked: false })); process.exitCode = 1; }
      catch (error) { process.stdout.write(JSON.stringify({ blocked: /No command was run/.test(error.message), message: error.message })); }
    `, workspace);
    report.checks.push({ name: 'missing Bubblewrap resolver blocks execution', simulated: true, passed: missingBwrap.blocked === true, observed: missingBwrap.message || 'preflight did not block' });

    const invalidVersion = childResult(`
      const childProcess = require('node:child_process');
      const realSpawnSync = childProcess.spawnSync;
      let versionCalls = 0;
      childProcess.spawnSync = (file, args, options) => {
        if (Array.isArray(args) && args[0] === '--version') { versionCalls++; return { stdout: 'fixture-invalid-version', stderr: '', status: 0, signal: null, error: null }; }
        return realSpawnSync(file, args, options);
      };
      const sandbox = require(${JSON.stringify(sandboxPath)});
      try { sandbox.preflight({ workspace: process.argv[1], commands: ['node'] }); process.stdout.write(JSON.stringify({ blocked: false, versionCalls })); process.exitCode = 1; }
      catch (error) { process.stdout.write(JSON.stringify({ blocked: /version could not be established/.test(error.message), versionCalls, message: error.message })); }
    `, workspace);
    report.checks.push({ name: 'unrecognized Bubblewrap version blocks execution', simulated: true, passed: invalidVersion.blocked === true && invalidVersion.versionCalls === 1, observed: invalidVersion.message || 'preflight did not block' });

    report.status = report.checks.length === 9 && report.checks.every(check => check.passed) ? 'passed' : 'failed';
  } catch (error) {
    report.error = String(error.message || error).slice(0, 1200);
  } finally {
    await fs.rm(temporary, { recursive: true, force: true });
  }

  await fs.mkdir(path.dirname(output), { recursive: true });
  await fs.writeFile(output, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (report.status !== 'passed') process.exitCode = 1;
}

main().catch(error => {
  process.stderr.write('software-factory Bubblewrap fail-closed probe: ' + String(error.message || error) + '\n');
  process.exitCode = 1;
});
