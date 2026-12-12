#!/usr/bin/env node
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {spawn, spawnSync} = require('node:child_process');

const root = path.resolve(__dirname, '..');
const sourceScope = [
  'codingagentlib/vscode/package-lock.json',
  'scripts/verify-app-formats.cjs',
  'scripts/verify-app-formats.test.cjs',
  'server',
  'shared-suite',
  'specs/APP-FORMAT-MATRIX.md',
  'webapps',
];

// Every app row is backed by at least one format-specific import/edit/export
// check. Extra checks cover independently implemented formats, parsers and
// high-risk editing paths that should run with the PR-gated app browser suite.
const FORMAT_CASES = [
  {app: 'automatextiX', coverage: 'workflow JSON', file: 'webapps/automatextiX/format-browser-test.cjs'},
  {app: 'cncfiX', coverage: 'JSON, SVG, YAML and PNG', file: 'webapps/cncfiX/browser-test.cjs'},
  {app: 'codeiX', coverage: 'source files, JSON and ZIP', file: 'webapps/codeiX/format-browser-test.cjs'},
  {app: 'colabriX', coverage: 'board JSON and image interchange', file: 'webapps/colabriX/browser-test.cjs'},
  {app: 'designiX', coverage: 'native JSON, brand kit and image exports', file: 'webapps/designiX/format-browser-test.cjs'},
  {app: 'formiX', coverage: 'LaTeX, SVG and native JSON', file: 'webapps/formiX/browser-test.cjs'},
  {app: 'graphiX', coverage: 'SVG sanitization and raster export', file: 'webapps/graphiX/browser-test.cjs'},
  {app: 'graphiX', coverage: 'native SVG round trip', file: 'webapps/graphiX/format-browser-test.cjs'},
  {app: 'markiX', coverage: 'Markdown, RST and native JSON', file: 'webapps/markiX/format-browser-test.cjs'},
  {app: 'mergiX', coverage: 'text, binary, folders, comparison JSON and ZIP', file: 'webapps/mergiX/browser-test.cjs'},
  {app: 'mindiX', coverage: 'native mind-map JSON', file: 'webapps/mindiX/format-browser-test.cjs'},
  {app: 'mindiX', coverage: 'diagram exports', file: 'webapps/mindiX/browser-test.cjs'},
  {app: 'muxiX', coverage: 'versioned task-board JSON', file: 'webapps/muxiX/format-browser-test.cjs'},
  {app: 'photiX', coverage: 'PNG, JPEG, WebP and edit-recipe JSON', file: 'webapps/photiX/format-browser-test.cjs'},
  {app: 'photiX', coverage: 'pixel selection, scope validation and reviewed edits', file: 'webapps/photiX/browser-test.cjs'},
  {app: 'presentiX', coverage: 'native JSON and PPTX', file: 'webapps/presentiX/format-browser-test.cjs'},
  {app: 'presentiX', coverage: 'independent PPTX import/export', file: 'webapps/presentiX/browser-test.cjs'},
  {app: 'projectiX', coverage: 'MS Project XML and native JSON', file: 'webapps/projectiX/format-browser-test.cjs'},
  {app: 'reportiX', coverage: 'report and research-backup JSON', file: 'webapps/reportiX/format-browser-test.cjs'},
  {app: 'sheetiX', coverage: 'XLSX, CSV and workbook JSON', file: 'webapps/sheetiX/format-browser-test.cjs'},
  {app: 'shelliX', coverage: 'audit, command inventory, snippets and workflows', file: 'webapps/shelliX/format-browser-test.cjs'},
  {app: 'sketchiX', coverage: 'native and common diagram formats', file: 'webapps/sketchiX/format-browser-test.cjs'},
  {app: 'sketchiX', coverage: 'independent interchange parsers', file: 'webapps/sketchiX/interchange-test.cjs'},
  {app: 'sketchiX', coverage: 'artwork JSON, SVG and PNG', file: 'webapps/sketchiX/artwork-browser-test.cjs'},
  {app: 'textiX', coverage: 'JSON, HTML, Markdown and text', file: 'webapps/textiX/format-browser-test.cjs'},
  {app: 'textiX', coverage: 'DOCX structure', file: 'webapps/textiX/docx-browser-test.cjs'},
  {app: 'textiX', coverage: 'PDF text and reopen behavior', file: 'webapps/textiX/pdf-browser-test.cjs'},
  {app: 'vidiX', coverage: 'video, GIF, SVG, image and native JSON', file: 'webapps/vidiX/browser-test.cjs'},
  {app: 'shared-suite', coverage: 'native Project ZIP adapter', file: 'shared-suite/project-zip-browser-test.cjs'},
];

function git(args) {
  const result = spawnSync('git', args, {cwd: root, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024});
  if (result.error) throw result.error;
  if (result.status !== 0) throw Error((result.stderr || 'Git command failed').trim());
  return result.stdout;
}

function sameSourceIdentity(left, right) {
  return left.commit === right.commit && left.sha256 === right.sha256 && left.files === right.files &&
    JSON.stringify(left.scope) === JSON.stringify(right.scope);
}

async function sourceIdentity() {
  const commit = git(['rev-parse', 'HEAD']).trim();
  const names = git(['ls-files', '--cached', '--others', '--exclude-standard', '-z', '--', ...sourceScope])
    .split('\0').filter(Boolean).sort();
  if (!names.length) throw Error('No app-format source files are visible to Git');
  const digest = crypto.createHash('sha256');
  for (const name of names) {
    const absolute = path.join(root, name);
    let kind, content;
    try {
      const stat = await fsp.lstat(absolute);
      if (stat.isSymbolicLink()) {kind = 'symlink'; content = Buffer.from(await fsp.readlink(absolute));}
      else if (stat.isFile()) {kind = 'file'; content = await fsp.readFile(absolute);}
      else {kind = 'other'; content = Buffer.from(String(stat.mode));}
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      kind = 'deleted'; content = Buffer.alloc(0);
    }
    digest.update(name.replaceAll(path.sep, '/') + '\0' + kind + '\0');
    digest.update(content); digest.update('\0');
  }
  return {commit, scope: sourceScope, sha256: digest.digest('hex'), files: names.length};
}

function runtimeVersion(command, args) {
  const result = spawnSync(command, args, {cwd: root, encoding: 'utf8', timeout: 10000});
  return result.status === 0 ? result.stdout.trim().split('\n')[0] : 'unavailable';
}

function qualificationEnv(tempHome, source = process.env) {
  const env = {
    PATH: source.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: tempHome,
    TMPDIR: tempHome,
    TEMP: tempHome,
    TMP: tempHome,
    LANG: source.LANG || 'C.UTF-8',
    PYTHONUNBUFFERED: '1',
  };
  for (const key of ['SYSTEMROOT', 'WINDIR', 'LD_LIBRARY_PATH']) {
    if (source[key]) env[key] = source[key];
  }
  return env;
}

function browserExecutable() {
  const candidates = [process.env.CHROMIUM_PATH, '/usr/bin/google-chrome', '/usr/bin/chromium'].filter(Boolean);
  const found = candidates.find(candidate => fs.existsSync(candidate));
  if (!found) throw Error('Install Chromium and set CHROMIUM_PATH to its executable');
  return path.resolve(found);
}

function verifyInputs() {
  require.resolve('playwright', {paths: [path.join(root, 'codingagentlib/vscode')]});
  const python = process.env.PYTHON || (process.platform === 'win32' ? 'python' : 'python3');
  const pythonVersion = runtimeVersion(python, ['--version']);
  if (pythonVersion === 'unavailable') throw Error('Python is required to run app-format browser checks');
  const playwrightPackage = require.resolve('playwright/package.json', {paths: [path.join(root, 'codingagentlib/vscode')]});
  const playwrightVersion = JSON.parse(fs.readFileSync(playwrightPackage, 'utf8')).version;
  const pptxVersion = runtimeVersion(python, ['-c', 'import pptx; print(pptx.__version__)']);
  if (pptxVersion !== '1.0.2') throw Error('Install python-pptx==1.0.2 to qualify presentiX imports');
  const docxVersion = runtimeVersion(python, ['-c', 'import docx; print(docx.__version__)']);
  if (docxVersion !== '1.1.2') throw Error('Install python-docx==1.1.2 to qualify textiX DOCX imports');
  const chromium = browserExecutable();
  const chromiumVersion = runtimeVersion(chromium, ['--version']);
  if (chromiumVersion === 'unavailable') throw Error('Could not read the configured Chromium version');
  return {python, pythonVersion, playwrightVersion, pptxVersion, docxVersion, chromium, chromiumVersion};
}

function appDirectories() {
  return fs.readdirSync(path.join(root, 'webapps'), {withFileTypes: true})
    .filter(entry => entry.isDirectory() && /iX$/.test(entry.name))
    .map(entry => entry.name).sort();
}

function validateManifest() {
  const apps = [...new Set(FORMAT_CASES.filter(item => item.app !== 'shared-suite').map(item => item.app))].sort();
  const registered = appDirectories();
  if (apps.length !== 20 || JSON.stringify(apps) !== JSON.stringify(registered)) {
    throw Error(`Format check map must cover all 20 registered apps. Mapped ${apps.length}; found ${registered.length}.`);
  }
  const identities = new Set();
  for (const item of FORMAT_CASES) {
    const identity = item.app + '\0' + item.file;
    if (identities.has(identity)) throw Error('Duplicate app-format check: ' + item.file);
    identities.add(identity);
    const absolute = path.resolve(root, item.file);
    if (!absolute.startsWith(root + path.sep) || !fs.statSync(absolute).isFile()) {
      throw Error('Missing or out-of-scope app-format check: ' + item.file);
    }
  }
  return apps.length;
}

function terminateTree(child, signal) {
  if (process.platform !== 'win32' && child.pid) {
    try { process.kill(-child.pid, signal); return; } catch {}
  }
  try { child.kill(signal); } catch {}
}

function captureBounded(current, chunk, maxBytes = 20000) {
  const next = current + chunk.toString();
  return next.length > maxBytes ? next.slice(-maxBytes) : next;
}

async function startServer(python, folder) {
  const server = spawn(python, ['-u', 'server/server.py', '--port', '0', '--skills-offline', '--disable-agent',
    '--agent-workspace', folder, '--config', path.join(folder, 'providers.json'),
    '--search-config', path.join(folder, 'search.json'), '--skills-db', path.join(folder, 'skills.sqlite3')],
  {cwd: root, stdio: ['ignore', 'pipe', 'pipe'], env: qualificationEnv(folder)});
  server.stdout.setEncoding('utf8'); server.stderr.setEncoding('utf8');
  let stdout = '', stderr = '';
  server.stdout.on('data', data => {stdout = captureBounded(stdout, data, 8000);});
  server.stderr.on('data', data => {stderr = captureBounded(stderr, data, 8000);});
  try {
    const base = await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(Error('Suite server startup timed out: ' + stderr)), 30000);
      const onData = data => {
        const match = (stdout + data).match(/listening on (\S+)/);
        if (match) {clearTimeout(timeout); resolve('http://' + match[1]);}
      };
      const fail = code => {clearTimeout(timeout); reject(Error('Suite server exited ' + code + ': ' + stderr));};
      server.stdout.on('data', onData);
      server.once('error', error => {clearTimeout(timeout); reject(error);});
      server.once('exit', fail);
    });
    return {server, base};
  } catch (error) {
    terminateTree(server, 'SIGTERM');
    throw error;
  }
}

async function runCheck(item, base, env) {
  const started = Date.now();
  const child = spawn(process.execPath, [item.file], {
    cwd: root,
    detached: process.platform !== 'win32',
    env: {...env, BASE_URL: base},
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let output = '', timedOut = false;
  const collect = data => {output = captureBounded(output, data);};
  child.stdout.on('data', collect); child.stderr.on('data', collect);
  let forceTimer;
  const timeout = setTimeout(() => {
    timedOut = true;
    terminateTree(child, 'SIGTERM');
    forceTimer = setTimeout(() => terminateTree(child, 'SIGKILL'), 5000);
    forceTimer.unref();
  }, 180000);
  const exitCode = await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', resolve);
  }).finally(() => {clearTimeout(timeout); clearTimeout(forceTimer);});
  return {...item, passed: exitCode === 0 && !timedOut, exitCode, timedOut, durationMs: Date.now() - started, output};
}

async function run(argv = process.argv.slice(2)) {
  if (argv.includes('--help')) {
    process.stdout.write('node scripts/verify-app-formats.cjs [--report <path>]\nRuns browser round-trip checks for all registered app formats and Project ZIP.\n');
    return;
  }
  const reportIndex = argv.indexOf('--report');
  const reportPath = reportIndex < 0 ? null : argv[reportIndex + 1];
  if (reportIndex >= 0 && (!reportPath || reportPath.startsWith('--'))) throw Error('Provide a path after --report');
  const appCount = validateManifest();
  const runtime = verifyInputs();
  const startedAt = new Date().toISOString();
  const source = await sourceIdentity();
  const tempRoot = await fsp.mkdtemp(path.join(os.tmpdir(), 'suite-app-format-qualification-'));
  let server;
  const results = [];
  try {
    const started = await startServer(runtime.python, tempRoot);
    server = started.server;
    const env = {
      ...qualificationEnv(tempRoot),
      CHROMIUM_PATH: runtime.chromium,
      NODE_PATH: path.join(root, 'codingagentlib/vscode/node_modules'),
      PYTHON: runtime.python,
      SUITE_SKILLS_OFFLINE: '1',
    };
    for (const item of FORMAT_CASES) {
      const result = await runCheck(item, started.base, env);
      results.push(result);
      process.stdout.write(`${result.passed ? 'PASS' : 'FAIL'} ${item.app} · ${item.coverage} (${result.durationMs} ms)\n`);
      if (!result.passed) process.stderr.write(result.output + '\n');
    }
  } finally {
    if (server && server.exitCode === null && server.signalCode === null) {
      const closed = new Promise(resolve => server.once('exit', resolve));
      terminateTree(server, 'SIGTERM');
      const timer = setTimeout(() => terminateTree(server, 'SIGKILL'), 5000);
      await closed; clearTimeout(timer);
    }
    await fsp.rm(tempRoot, {recursive: true, force: true});
  }
  const finishedSource = await sourceIdentity();
  const sourceStable = sameSourceIdentity(source, finishedSource);
  if (!sourceStable) process.stderr.write('Source files changed during qualification; rerun against a stable source snapshot.\n');
  const report = {
    format: 'tlal/app-format-qualification/v1',
    startedAt,
    finishedAt: new Date().toISOString(),
    source,
    sourceStable,
    finishedSource,
    environment: {
      platform: process.platform,
      arch: process.arch,
      node: process.version,
      python: runtime.pythonVersion,
      pythonPptx: runtime.pptxVersion,
      pythonDocx: runtime.docxVersion,
      playwright: runtime.playwrightVersion,
      chromium: runtime.chromiumVersion,
    },
    apps: appCount,
    checks: results.length,
    passed: results.filter(result => result.passed).length,
    failed: results.filter(result => !result.passed).length,
    results,
    limitations: [
      'Checks cover the listed app-format round trips and Project ZIP adapter; they do not prove every possible document can be imported.',
      'Live model providers, production hosting and browser/codec combinations outside this Linux Chromium run are not qualified.',
    ],
  };
  if (reportPath) {
    const destination = path.resolve(reportPath);
    await fsp.mkdir(path.dirname(destination), {recursive: true});
    await fsp.writeFile(destination, JSON.stringify(report, null, 2) + '\n');
    process.stdout.write('Report: ' + destination + '\n');
  }
  process.stdout.write(`${report.checks} format checks across ${report.apps} apps, ${report.failed} failures; source ${sourceStable ? 'stable' : 'changed during run'}.\n`);
  if (report.failed || !sourceStable) process.exitCode = 1;
  return report;
}

if (require.main === module) run().catch(error => {console.error(error.stack || String(error)); process.exitCode = 1;});

module.exports = {FORMAT_CASES, qualificationEnv, sameSourceIdentity, sourceIdentity, validateManifest, run};
