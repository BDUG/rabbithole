'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn, spawnSync } = require('node:child_process');
const { resolveExecutable } = require('./executable.cjs');

const PROFILE = 'linux-bubblewrap-workspace-v1';
const SYSTEM_PATH = ['/usr/local/sbin', '/usr/local/bin', '/usr/sbin', '/usr/bin', '/sbin', '/bin'];
const MAX_COMMANDS = 64;

function rustupToolchainBins(home) {
  if (!home) return [];
  const resolvedHome = path.resolve(home);
  const rustupHome = path.join(resolvedHome, '.rustup');
  const toolchainsPath = path.join(rustupHome, 'toolchains');
  let entries;
  try { entries = fs.readdirSync(toolchainsPath, { withFileTypes: true }); }
  catch { return []; }
  let defaultToolchain = '';
  try {
    const settings = fs.readFileSync(path.join(rustupHome, 'settings.toml'), 'utf8');
    defaultToolchain = settings.match(/^\s*default_toolchain\s*=\s*"([A-Za-z0-9][A-Za-z0-9._+-]*)"\s*$/m)?.[1] || '';
  } catch {}
  const names = entries.filter(entry => entry.isDirectory() && /^[A-Za-z0-9][A-Za-z0-9._+-]*$/.test(entry.name)).map(entry => entry.name);
  names.sort((left, right) => {
    const rank = name => name === defaultToolchain ? 0 : name.startsWith('stable') ? 1 : 2;
    return rank(left) - rank(right) || left.localeCompare(right);
  });
  const bins = [];
  for (const name of names) {
    try {
      const toolchain = fs.realpathSync(path.join(toolchainsPath, name));
      const bin = path.join(toolchain, 'bin');
      if (!within(rustupHome, toolchain) || !within(rustupHome, bin) || !fs.statSync(bin).isDirectory()) continue;
      bins.push(bin);
    } catch {}
  }
  return [...new Set(bins)];
}

function safePath(homeValue = process.env.HOME) {
  const entries = [];
  const home = homeValue ? path.resolve(homeValue) : '';
  if (home) entries.push(path.join(home, '.cargo', 'bin'), ...rustupToolchainBins(home));
  entries.push(...SYSTEM_PATH);
  return [...new Set(entries.filter(entry => path.isAbsolute(entry)))].join(path.delimiter);
}

function exists(value) {
  try { fs.accessSync(value, fs.constants.R_OK); return true; }
  catch { return false; }
}

function within(parent, candidate) {
  const relative = path.relative(parent, candidate);
  return relative === '' || (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative));
}

function playwrightBrowserCache(home) {
  if (!home) return null;
  const resolvedHome = path.resolve(home);
  const candidate = path.join(resolvedHome, '.cache', 'ms-playwright');
  try {
    const stat = fs.lstatSync(candidate);
    if (stat.isSymbolicLink() || !stat.isDirectory()) return null;
    const hostPath = fs.realpathSync(candidate);
    if (!within(resolvedHome, hostPath)) return null;
    return { name: 'Playwright browser cache', hostPath, sandboxPath: '/tmp/home/.cache/ms-playwright' };
  } catch { return null; }
}

function runtimeRootFor(executable, homeValue = process.env.HOME) {
  if (['/usr', '/bin', '/sbin', '/lib', '/lib64'].some(root => within(root, executable))) return 'system';
  const home = homeValue ? path.resolve(homeValue) : '';
  const cargoBin = home ? path.join(home, '.cargo', 'bin') : '';
  const rustupHome = home ? path.join(home, '.rustup') : '';
  if (cargoBin && within(cargoBin, executable)) return 'rustup';
  if (rustupHome && within(rustupHome, executable)) return 'rustup';
  return null;
}

function resolveBwrap() {
  if (process.platform !== 'linux') throw Error('This software-factory command boundary requires Linux with Bubblewrap; command execution is blocked on this host.');
  let executable;
  try { executable = resolveExecutable('bwrap', { PATH: safePath() }); }
  catch { throw Error('This software-factory command boundary requires an installed Bubblewrap executable (`bwrap`). No command was run.'); }
  if (runtimeRootFor(executable) !== 'system') throw Error('Bubblewrap must resolve from a trusted system executable directory.');
  return executable;
}

function versionOfBwrap(executable) {
  const result = spawnSync(executable, ['--version'], {
    encoding: 'utf8', windowsHide: true,
    env: { PATH: SYSTEM_PATH.join(path.delimiter), HOME: '/nonexistent', LANG: 'C.UTF-8' },
  });
  const output = String(result.stdout || '').trim();
  const match = /^(?:bubblewrap|bwrap)\s+([0-9][A-Za-z0-9.+-]*)$/.exec(output);
  if (result.error || result.status !== 0 || !match) throw Error('Bubblewrap version could not be established; factory command execution is blocked.');
  return 'bubblewrap ' + match[1];
}

function resolveCommands(commands, { allowUnavailable = false, home = process.env.HOME } = {}) {
  if (!Array.isArray(commands) || commands.length > MAX_COMMANDS
    || commands.some(value => typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.+-]*$/.test(value))) {
    throw Error('Factory sandbox commands must be unique bare executable names.');
  }
  const names = [...new Set(commands)];
  const entries = [];
  const unavailable = [];
  for (const name of names) {
    let executable = null;
    try { executable = resolveExecutable(name, { PATH: safePath(home) }); }
    catch { unavailable.push({ name, reason: 'not found in the trusted system or Rustup executable paths' }); continue; }
    if (path.basename(executable).toLowerCase() === 'snap') {
      unavailable.push({ name, reason: 'resolved to the Snap command dispatcher, which is not available inside the Bubblewrap profile' });
      continue;
    }
    const root = runtimeRootFor(executable, home);
    if (!root) {
      unavailable.push({ name, reason: 'resolved outside the supported system and Rustup runtime paths' });
      continue;
    }
    entries.push({ name, executable, root });
  }
  if (unavailable.length && !allowUnavailable) {
    throw Error('Factory commands cannot run in the OS boundary: ' + unavailable.map(item => `${item.name} (${item.reason})`).join(', ') + '. Use a system or Rustup toolchain executable.');
  }
  return { entries, unavailable };
}

function safeWorkspace(value) {
  if (typeof value !== 'string' || !path.isAbsolute(value)) throw Error('Factory sandbox needs an absolute candidate worktree path.');
  const workspace = fs.realpathSync(value);
  if (!fs.statSync(workspace).isDirectory() || workspace === path.parse(workspace).root) throw Error('Factory sandbox refuses a filesystem root as its writable candidate.');
  const home = process.env.HOME ? path.resolve(process.env.HOME) : '';
  if (home && within(workspace, home)) throw Error('Factory sandbox refuses a candidate that contains the host home directory.');
  return workspace;
}

function baseArgs({ workspace, cwd = workspace, bwrapPath, commands = [], home = process.env.HOME, policyCheck = false }) {
  const root = safeWorkspace(workspace);
  const current = fs.realpathSync(cwd);
  const relativeCwd = path.relative(root, current);
  if (relativeCwd.startsWith('..' + path.sep) || relativeCwd === '..' || path.isAbsolute(relativeCwd)) {
    throw Error('Factory sandbox working directory resolves outside the candidate worktree.');
  }
  const entries = Array.isArray(commands) ? commands : commands.entries;
  const args = [
    '--die-with-parent', '--unshare-user', '--unshare-pid', '--unshare-net',
    '--unshare-ipc', '--unshare-uts', '--cap-drop', 'ALL',
  ];
  for (const source of ['/usr', '/bin', '/sbin', '/lib', '/lib64']) {
    if (exists(source)) args.push('--ro-bind', source, source);
  }
  args.push('--dir', '/etc');
  for (const source of ['/etc/ld.so.cache', '/etc/passwd', '/etc/group', '/etc/nsswitch.conf', '/etc/localtime', '/etc/os-release', '/etc/alternatives', '/etc/ssl/certs']) {
    if (exists(source)) args.push('--ro-bind', source, source);
  }
  args.push('--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp', '--dir', '/tmp/home', '--dir', '/tmp/cargo-home');
  const browserCache = policyCheck ? playwrightBrowserCache(home) : null;
  if (browserCache) {
    args.push('--dir', '/tmp/home/.cache', '--dir', browserCache.sandboxPath);
    args.push('--ro-bind', browserCache.hostPath, browserCache.sandboxPath);
  }
  args.push('--bind', root, '/workspace', '--dir', '/factory-bin');
  const runtimeState = path.join(root, '.codingagentlib-rust');
  try {
    const stateStat = fs.lstatSync(runtimeState);
    if (stateStat.isSymbolicLink() || !stateStat.isDirectory()) throw Error('Factory sandbox refuses invalid private worker state.');
    args.push('--tmpfs', '/workspace/.codingagentlib-rust');
    const scripts = path.join(runtimeState, 'scripts');
    try {
      const scriptsStat = fs.lstatSync(scripts);
      if (scriptsStat.isSymbolicLink() || !scriptsStat.isDirectory()) throw Error('Factory sandbox refuses invalid managed scripts.');
      args.push('--dir', '/workspace/.codingagentlib-rust/scripts', '--ro-bind', scripts, '/workspace/.codingagentlib-rust/scripts');
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  } catch (error) { if (error.code !== 'ENOENT') throw error; }

  const resolvedHome = home ? path.resolve(home) : '';
  const rustupHome = resolvedHome ? path.join(resolvedHome, '.rustup') : '';
  const mountRustup = !!(rustupHome && exists(rustupHome) && entries.some(item => item.root === 'rustup'));
  let rustupPathEntries = [];
  if (mountRustup) {
    args.push('--dir', '/rustup', '--ro-bind', rustupHome, '/rustup');
    rustupPathEntries = rustupToolchainBins(resolvedHome).map(bin => '/rustup/' + path.relative(rustupHome, bin).split(path.sep).join('/'));
    for (const sourceName of ['registry', 'git']) {
      const source = path.join(resolvedHome, '.cargo', sourceName);
      const target = '/tmp/cargo-home/' + sourceName;
      if (exists(source)) {
        args.push('--dir', target, '--ro-bind', source, target);
      }
    }
  }
  for (const item of entries) args.push('--ro-bind', item.executable, `/factory-bin/${item.name}`);
  const safeEnv = [
    '--clearenv', '--setenv', 'PATH', [...new Set(['/factory-bin', ...rustupPathEntries, ...SYSTEM_PATH])].join(path.delimiter),
    '--setenv', 'HOME', '/tmp/home', '--setenv', 'TMPDIR', '/tmp', '--setenv', 'TMP', '/tmp', '--setenv', 'TEMP', '/tmp',
    '--setenv', 'LANG', 'C.UTF-8', '--setenv', 'LC_ALL', 'C.UTF-8', '--setenv', 'CARGO_HOME', '/tmp/cargo-home',
  ];
  if (mountRustup) safeEnv.push('--setenv', 'RUSTUP_HOME', '/rustup');
  args.push(...safeEnv, '--chdir', '/workspace' + (relativeCwd ? '/' + relativeCwd.split(path.sep).join('/') : ''));
  return { bwrapPath, args, root, entries };
}

function smoke(workspace, bwrapPath, { home = process.env.HOME, policyCheck = false } = {}) {
  const built = baseArgs({ workspace, bwrapPath, commands: [], home, policyCheck });
  const result = spawnSync(bwrapPath, [...built.args, '--', '/usr/bin/true'], {
    cwd: built.root,
    env: { PATH: SYSTEM_PATH.join(path.delimiter), HOME: '/nonexistent', LANG: 'C.UTF-8' },
    stdio: 'ignore', windowsHide: true,
  });
  if (result.error || result.status !== 0) {
    const reason = result.error?.message || `Bubblewrap exited ${result.status}${result.signal ? ` (${result.signal})` : ''}`;
    throw Error('Bubblewrap could not create the required isolated workspace. No factory command was run: ' + reason);
  }
}

function preflight({ workspace, commands = [], policyCheck = false } = {}) {
  const root = safeWorkspace(workspace);
  const bwrapPath = resolveBwrap();
  const bubblewrapVersion = versionOfBwrap(bwrapPath);
  const resolved = resolveCommands(commands);
  const browserCache = policyCheck ? playwrightBrowserCache(process.env.HOME) : null;
  smoke(root, bwrapPath, { policyCheck });
  return {
    profile: PROFILE,
    bubblewrapPath: bwrapPath,
    bubblewrapVersion,
    executables: resolved.entries.map(({ name, executable }) => ({ name, path: executable })),
    readOnlyRuntimePaths: [...(browserCache ? [browserCache] : []), ...(resolved.entries.some(item => item.root === 'rustup') ? rustupToolchainBins(process.env.HOME).map(hostPath => ({ name: 'Rustup toolchain', hostPath, sandboxPath: '/rustup/' + path.relative(path.join(path.resolve(process.env.HOME), '.rustup'), hostPath).split(path.sep).join('/') })) : [])],
    writablePaths: ['/workspace', '/tmp'],
    network: 'unshared',
  };
}

function commandInvocation({ workspace, cwd = workspace, command, args = [], commands = [] } = {}) {
  if (typeof command !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.+-]*$/.test(command)
    || !Array.isArray(args) || args.some(value => typeof value !== 'string' || value.includes('\0'))) {
    throw Error('Factory verification command must use a bare executable and literal string arguments.');
  }
  const bwrapPath = resolveBwrap();
  const resolved = resolveCommands(commands.length ? commands : [command]);
  const built = baseArgs({ workspace, cwd, bwrapPath, commands: resolved.entries, policyCheck: true });
  const selected = resolved.entries.find(item => item.name === command);
  if (!selected) throw Error(`Verification executable ${command} is missing from the sandbox command set.`);
  return {
    file: bwrapPath,
    args: [...built.args, '--', `/factory-bin/${selected.name}`, ...args.map(value => mapWorkspaceArgument(value, built.root))],
    cwd: built.root,
    env: { PATH: SYSTEM_PATH.join(path.delimiter), HOME: '/nonexistent', LANG: 'C.UTF-8' },
    metadata: { profile: PROFILE, bubblewrapPath: bwrapPath, bubblewrapVersion: versionOfBwrap(bwrapPath), resolvedExecutables: resolved.entries.map(({ name, executable }) => ({ name, path: executable })) },
  };
}

function mapWorkspaceArgument(value, root) {
  if (value === root) return '/workspace';
  return value.startsWith(root + path.sep) ? '/workspace/' + value.slice(root.length + 1).split(path.sep).join('/') : value;
}

function shellQuote(value) { return "'" + String(value).replace(/'/g, "'\\''") + "'"; }

function createWorkerSandbox({ workspace, commands = [] } = {}) {
  const plan = preflight({ workspace, commands });
  const root = safeWorkspace(workspace);
  const resolved = resolveCommands(commands);
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'rabbithole-factory-sandbox-'));
  try {
    if (process.platform !== 'win32') fs.chmodSync(directory, 0o700);
    for (const item of resolved.entries) {
      const launchPath = path.join(directory, `launch-${item.name}.cjs`);
      const config = {
        workspace: root, command: item.name, bwrapPath: plan.bubblewrapPath,
        executables: resolved.entries, profile: PROFILE,
      };
      const source = `'use strict';\nrequire(${JSON.stringify(__filename)}).launchWorkerCommand(${JSON.stringify(config)}, process.argv.slice(2), process.cwd());\n`;
      fs.writeFileSync(launchPath, source, { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      const wrapperPath = path.join(directory, item.name);
      const wrapper = `#!/bin/sh\nexec ${shellQuote(process.execPath)} ${shellQuote(launchPath)} "$@"\n`;
      fs.writeFileSync(wrapperPath, wrapper, { encoding: 'utf8', mode: 0o700, flag: 'wx' });
      if (process.platform !== 'win32') fs.chmodSync(wrapperPath, 0o700);
    }
    const workerPath = [directory, safePath()].join(path.delimiter);
    const env = { PATH: workerPath, HOME: root, LANG: process.env.LANG || 'C.UTF-8', LC_ALL: process.env.LC_ALL || 'C.UTF-8' };
    return {
      profile: plan.profile,
      env,
      detail: plan,
      cleanup: () => fs.promises.rm(directory, { recursive: true, force: true }),
      cleanupSync: () => fs.rmSync(directory, { recursive: true, force: true }),
    };
  } catch (error) {
    fs.rmSync(directory, { recursive: true, force: true });
    throw error;
  }
}

function launchWorkerCommand(config, args, cwd) {
  const root = safeWorkspace(config.workspace);
  const selected = config.executables.find(item => item.name === config.command);
  if (!selected) {
    process.stderr.write(`Factory command ${config.command} is not available in the isolated runtime.\n`);
    process.exitCode = 126;
    return;
  }
  const current = fs.realpathSync(cwd);
  const relative = path.relative(root, current);
  if (relative.startsWith('..' + path.sep) || relative === '..' || path.isAbsolute(relative)) {
    process.stderr.write('Factory command working directory is outside the authorized task worktree.\n');
    process.exitCode = 126;
    return;
  }
  const built = baseArgs({ workspace: root, cwd: current, bwrapPath: config.bwrapPath, commands: config.executables });
  const child = spawn(config.bwrapPath, [
    ...built.args, '--', `/factory-bin/${config.command}`,
    ...args.map(value => mapWorkspaceArgument(value, root)),
  ], {
    cwd: root,
    env: { PATH: SYSTEM_PATH.join(path.delimiter), HOME: '/nonexistent', LANG: 'C.UTF-8' },
    stdio: 'inherit', windowsHide: true, detached: false,
  });
  let settled = false;
  const stopChild = signal => { if (!settled && child.exitCode === null && child.signalCode === null) child.kill(signal); };
  for (const signal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(signal, () => stopChild(signal));
  child.once('error', error => {
    if (settled) return;
    settled = true;
    process.stderr.write(`Bubblewrap could not start the factory command: ${error.message}\n`);
    process.exit(126);
  });
  child.once('exit', (status, signal) => {
    if (settled) return;
    settled = true;
    const signalNumber = signal ? (require('node:os').constants.signals[signal] || 0) : 0;
    process.exit(Number.isInteger(status) ? status : 128 + signalNumber || 126);
  });
}

module.exports = {
  PROFILE, rustupToolchainBins, safePath, runtimeRootFor, resolveCommands, baseArgs,
  preflight, commandInvocation, createWorkerSandbox, launchWorkerCommand,
};
