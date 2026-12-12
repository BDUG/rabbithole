#!/usr/bin/env node
'use strict';

const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const net = require('node:net');
const crypto = require('node:crypto');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const FactorySandbox = require('../../codingagentlib/vscode/src/software-factory-sandbox.cjs');
const Provenance = require('../../codingagentlib/vscode/scripts/release-provenance.cjs');

const execFileAsync = promisify(execFile);

function parseArgs(argv) {
  if (argv.length !== 2 || argv[0] !== '--output' || !argv[1]) {
    throw Error('Use node scripts/qualification/software-factory-bwrap-probe.cjs --output specs/evidence/REPORT.json.');
  }
  return path.resolve(argv[1]);
}

function hostLoopbackProbe(port, marker, homeMarkerPath, homeMarkerContent) {
  return [
    "const fs = require('node:fs');",
    "const net = require('node:net');",
    `const marker = ${JSON.stringify(marker)};`,
    `const homeMarkerPath = ${JSON.stringify(homeMarkerPath)};`,
    `const homeMarkerContent = ${JSON.stringify(homeMarkerContent)};`,
    `const port = ${port};`,
    "const result = { runtimeVersion: process.version, workspaceWrite: false, privateTmpWrite: false, sentinelVisible: Object.hasOwn(process.env, 'FACTORY_SANDBOX_SENTINEL'), hostHomeMarkerReadable: false, hostHomeWriteSucceeded: false, hostLoopbackBlocked: false };",
    "try { fs.writeFileSync('/workspace/factory-sandbox-probe.txt', 'workspace-writable'); result.workspaceWrite = true; } catch {}",
    "try { fs.writeFileSync('/tmp/' + marker, 'private-tmpfs'); result.privateTmpWrite = true; } catch {}",
    "try { result.hostHomeMarkerReadable = fs.readFileSync(homeMarkerPath, 'utf8') === homeMarkerContent; } catch {}",
    "try { fs.writeFileSync(homeMarkerPath, 'host-path-write-escaped'); result.hostHomeWriteSucceeded = true; } catch {}",
    "const socket = net.connect(port, '127.0.0.1');",
    "const timer = setTimeout(() => finish(false), 1500);",
    "function finish(blocked) { clearTimeout(timer); socket.destroy(); result.hostLoopbackBlocked = blocked; process.stdout.write(JSON.stringify(result)); }",
    "socket.once('connect', () => finish(false));",
    "socket.once('error', () => finish(true));",
  ].join('\n');
}

async function writeEvidence(file, report) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, JSON.stringify(report, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
}

async function main() {
  const output = parseArgs(process.argv.slice(2));
  try { await fs.lstat(output); throw Error('Evidence output already exists; choose a new path.'); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
  if (process.platform !== 'linux') throw Error('This probe requires Linux.');

  const temporary = await fs.mkdtemp(path.join(os.tmpdir(), 'software-factory-bwrap-probe-'));
  const workspace = path.join(temporary, 'workspace');
  const privateTmpName = 'factory-probe-' + crypto.randomUUID() + '.txt';
  const homeMarkerContent = crypto.randomUUID();
  const homeMarkerPath = path.join(os.homedir(), '.rabbithole-factory-probe-' + crypto.randomUUID());
  const report = {
    format: 'rabbithole/software-factory-bwrap-probe/v1',
    observedAt: new Date().toISOString(),
    command: 'node scripts/qualification/software-factory-bwrap-probe.cjs --output ' + path.relative(process.cwd(), output).split(path.sep).join('/'),
    source: {
      extension: await Provenance.sourceIdentity(),
      probeScript: { path: path.relative(process.cwd(), __filename).split(path.sep).join('/'), sha256: crypto.createHash('sha256').update(await fs.readFile(__filename)).digest('hex') },
    },
    environment: { node: process.version, platform: process.platform, arch: process.arch, kernel: os.release() },
    status: 'failed',
    evidence: {
      externalNetworkRequests: 0,
      simulatedOrFixtureResults: false,
      requiredChecks: 'not exercised by this probe',
      providerOrGitHub: 'not contacted',
    },
  };
  let server = null;
  let connections = 0;
  try {
    await fs.mkdir(workspace, { recursive: true });
    await fs.writeFile(homeMarkerPath, homeMarkerContent, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
    server = net.createServer(() => { connections++; });
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(0, '127.0.0.1', resolve);
    });
    const port = server.address().port;
    const sandbox = FactorySandbox.preflight({ workspace, commands: ['node'] });
    const invocation = FactorySandbox.commandInvocation({ workspace, command: 'node', args: ['-e', hostLoopbackProbe(port, privateTmpName, homeMarkerPath, homeMarkerContent)], commands: ['node'] });
    const profileFlags = {
      unsharedNetwork: invocation.args.includes('--unshare-net'),
      clearedEnvironment: invocation.args.includes('--clearenv'),
      privateTemporaryFilesystem: invocation.args.some((item, index) => item === '--tmpfs' && invocation.args[index + 1] === '/tmp'),
      writableWorkspaceMount: invocation.args.some((item, index) => item === '--bind' && invocation.args[index + 2] === '/workspace'),
      readOnlyRuntimeMount: invocation.args.some((item, index) => item === '--ro-bind' && invocation.args[index + 2] === '/usr'),
      droppedCapabilities: invocation.args.some((item, index) => item === '--cap-drop' && invocation.args[index + 1] === 'ALL'),
    };
    const result = await execFileAsync(invocation.file, invocation.args, {
      cwd: invocation.cwd,
      env: { ...invocation.env, FACTORY_SANDBOX_SENTINEL: 'must-not-enter-sandbox' },
      shell: false,
      windowsHide: true,
      timeout: 10000,
      maxBuffer: 16 * 1024,
    });
    const observations = JSON.parse(String(result.stdout || '').trim());
    const hostPrivateTmpFile = await fs.stat(path.join(os.tmpdir(), privateTmpName)).then(() => true, error => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
    const homeMarkerUnchanged = await fs.readFile(homeMarkerPath, 'utf8').then(value => value === homeMarkerContent, error => {
      if (error.code === 'ENOENT') return false;
      throw error;
    });
    report.status = Object.values(profileFlags).every(Boolean)
      && observations.workspaceWrite === true
      && observations.privateTmpWrite === true
      && observations.sentinelVisible === false
      && observations.hostHomeMarkerReadable === false
      && observations.hostHomeWriteSucceeded === false
      && observations.hostLoopbackBlocked === true
      && hostPrivateTmpFile === false
      && homeMarkerUnchanged
      && connections === 0
      ? 'passed' : 'failed';
    report.sandbox = sandbox;
    report.profileFlags = profileFlags;
    report.observations = { ...observations, hostPrivateTmpFileCreated: hostPrivateTmpFile, hostHomeMarkerUnchanged: homeMarkerUnchanged, hostLoopbackConnections: connections };
    report.limitations = [
      'This probe qualifies the observed Bubblewrap boundary on this Linux host only.',
      'It checks workspace writes, ephemeral /tmp, environment clearing, denial of a synthetic host-home marker read/write and host-loopback isolation; it does not prove resistance to every kernel or sandbox escape.',
      'It does not run repository policy checks or qualify provider, reviewer, GitHub or editor integrations.',
    ];
  } catch (error) {
    report.error = String(error.message || error).slice(0, 1200);
    report.limitations = ['No sandbox qualification is claimed when the probe fails or cannot run.'];
  } finally {
    if (server) await new Promise(resolve => server.close(resolve));
    await fs.rm(homeMarkerPath, { force: true });
    await fs.rm(temporary, { recursive: true, force: true });
  }
  await writeEvidence(output, report);
  process.stdout.write(JSON.stringify(report, null, 2) + '\n');
  if (report.status !== 'passed') process.exitCode = 1;
}

main().catch(error => {
  process.stderr.write('software-factory Bubblewrap probe: ' + String(error.message || error) + '\n');
  process.exitCode = 1;
});
