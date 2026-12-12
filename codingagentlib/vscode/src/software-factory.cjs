'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const execFileAsync = promisify(execFile);
const { resolveExecutable } = require('./executable.cjs');
const Verification = require('./verification.cjs');
const AgentLibrary = require('./agent-library.cjs');
const FactorySandbox = require('./software-factory-sandbox.cjs');

const POLICY_FORMAT = 'rabbithole/software-factory-policy/v1';
const MAX_SPEC_BYTES = 256 * 1024;
const MAX_POLICY_BYTES = 64 * 1024;
const MAX_CHECK_OUTPUT_BYTES = 32 * 1024;

function digest(value) {
  return crypto.createHash('sha256').update(value).digest('hex');
}

function boundedText(value, label, max, required = false) {
  if (typeof value !== 'string') throw Error(`${label} must be text.`);
  const text = value.trim();
  if ((required && !text) || Buffer.byteLength(text, 'utf8') > max) throw Error(`${label} must contain ${required ? '1' : '0'}–${max} UTF-8 bytes.`);
  return text;
}

function safeRelativePath(value, label) {
  const text = boundedText(value, label, 1024, true).replace(/\\/g, '/');
  if (text.startsWith('/') || /^[A-Za-z]:/.test(text) || /[\u0000-\u001f\u007f]/.test(text)
    || text.split('/').some(part => !part || part === '.' || part === '..' || part === '.git' || part === '.codingagentlib')) {
    throw Error(`${label} must be a safe workspace-relative path.`);
  }
  return text;
}

function normalizePolicy(raw) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.format !== POLICY_FORMAT) throw Error(`Policy format must be ${POLICY_FORMAT}.`);
  const allowed = new Set(['format', 'name', 'baseBranch', 'requiredChecks', 'protectedPaths', 'deniedPaths', 'githubRepository', 'limits', 'permissions', 'independentReviewRequired']);
  if (Object.keys(raw).some(key => !allowed.has(key))) throw Error('Factory policy contains unsupported fields.');
  const baseBranch = boundedText(raw.baseBranch, 'Policy base branch', 240, true);
  if (!/^[A-Za-z0-9._/-]+$/.test(baseBranch) || baseBranch.startsWith('-') || baseBranch.includes('..') || baseBranch.endsWith('/') || baseBranch.includes('//')) throw Error('Policy base branch must be a valid simple Git branch name.');
  const requiredChecks = Verification.normalize(raw.requiredChecks || []);
  if (!requiredChecks.length || requiredChecks.length > 20) throw Error('Factory policy must define 1–20 required verification commands.');
  if (requiredChecks.some(check => !/^[A-Za-z0-9][A-Za-z0-9_.+-]*$/.test(check.command))) throw Error('Factory verification commands must use bare executable names resolved from trusted system or Rustup paths.');
  if (requiredChecks.some(check => [check.command, ...check.args].some(arg => /^--?(?:api[-_]?key|token|password|secret)(?:=|$)/i.test(arg)
    || /https?:\/\/[^\s/@:]+:[^\s/@]+@/i.test(arg) || AgentLibrary.redactSecrets(arg) !== arg))) throw Error('Factory verification commands must not contain credentials.');
  const protectedPaths = raw.protectedPaths === undefined ? [] : raw.protectedPaths;
  if (!Array.isArray(protectedPaths) || protectedPaths.length > 200) throw Error('Policy protectedPaths must be an array with at most 200 entries.');
  const normalizedProtected = [...new Set(protectedPaths.map(value => safeRelativePath(value, 'Protected path')))].sort();
  const deniedPaths = raw.deniedPaths === undefined ? [] : raw.deniedPaths;
  if (!Array.isArray(deniedPaths) || deniedPaths.length > 200) throw Error('Policy deniedPaths must be an array with at most 200 entries.');
  const normalizedDenied = [...new Set(deniedPaths.map(value => safeRelativePath(value, 'Denied path')))].sort();
  const limitsRaw = raw.limits === undefined ? {} : raw.limits;
  if (!limitsRaw || typeof limitsRaw !== 'object' || Array.isArray(limitsRaw)
    || Object.keys(limitsRaw).some(key => !['maxTasks', 'maxRunSeconds', 'maxModelCalls'].includes(key))) throw Error('Policy limits must contain only maxTasks, maxRunSeconds and maxModelCalls.');
  const limits = {
    maxTasks: limitsRaw.maxTasks === undefined ? 40 : limitsRaw.maxTasks,
    maxRunSeconds: limitsRaw.maxRunSeconds === undefined ? 28800 : limitsRaw.maxRunSeconds,
    maxModelCalls: limitsRaw.maxModelCalls === undefined ? 500 : limitsRaw.maxModelCalls,
  };
  if (!Number.isSafeInteger(limits.maxTasks) || limits.maxTasks < 1 || limits.maxTasks > 100
    || !Number.isSafeInteger(limits.maxRunSeconds) || limits.maxRunSeconds < 60 || limits.maxRunSeconds > 7 * 24 * 60 * 60
    || !Number.isSafeInteger(limits.maxModelCalls) || limits.maxModelCalls < 1 || limits.maxModelCalls > 100000) throw Error('Factory policy limits are outside their supported bounds.');
  const permissionsRaw = raw.permissions === undefined ? {} : raw.permissions;
  if (!permissionsRaw || typeof permissionsRaw !== 'object' || Array.isArray(permissionsRaw)
    || Object.keys(permissionsRaw).some(key => !['edits', 'commands', 'nativeTools', 'executables'].includes(key))
    || (permissionsRaw.edits !== undefined && typeof permissionsRaw.edits !== 'boolean')
    || (permissionsRaw.commands !== undefined && typeof permissionsRaw.commands !== 'boolean')) throw Error('Factory policy permissions must contain boolean edits and commands fields.');
  const permissions = { edits: permissionsRaw.edits === true, commands: permissionsRaw.commands === true };
  if (permissionsRaw.nativeTools !== undefined) {
    if (!Array.isArray(permissionsRaw.nativeTools) || permissionsRaw.nativeTools.length > 64) throw Error('Policy nativeTools must contain at most 64 tool names.');
    const nativeTools = permissionsRaw.nativeTools.map(value => boundedText(value, 'Policy native tool', 100, true));
    if (nativeTools.some(value => !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value)) || new Set(nativeTools).size !== nativeTools.length) throw Error('Policy nativeTools must contain unique native tool identifiers.');
    permissions.nativeTools = [...nativeTools].sort();
  }
  if (permissionsRaw.executables !== undefined) {
    if (!Array.isArray(permissionsRaw.executables) || permissionsRaw.executables.length > 64) throw Error('Policy executables must contain at most 64 executable names.');
    const executables = permissionsRaw.executables.map(value => boundedText(value, 'Policy executable', 128, true));
    if (executables.some(value => !/^[A-Za-z0-9][A-Za-z0-9_.+-]*$/.test(value)) || new Set(executables).size !== executables.length) throw Error('Policy executables must contain unique bare executable names without paths.');
    permissions.executables = [...executables].sort();
  }
  const independentReviewRequired = raw.independentReviewRequired === undefined ? false : raw.independentReviewRequired;
  if (typeof independentReviewRequired !== 'boolean') throw Error('independentReviewRequired must be a boolean.');
  if (permissions.commands && Object.hasOwn(permissions, 'executables') && permissions.executables.length === 0) throw Error('Policy command permission needs at least one allowed executable.');
  const githubRepository = raw.githubRepository === undefined ? '' : boundedText(raw.githubRepository, 'GitHub repository', 160);
  if (githubRepository && !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(githubRepository)) throw Error('githubRepository must use owner/repository form.');
  return {
    format: POLICY_FORMAT,
    name: boundedText(raw.name || 'Repository software factory policy', 'Policy name', 120, true),
    baseBranch,
    requiredChecks,
    protectedPaths: normalizedProtected,
    deniedPaths: normalizedDenied,
    githubRepository,
    limits,
    permissions,
    independentReviewRequired,
  };
}

async function readRegularWorkspaceFile(root, relativePath, maxBytes, label) {
  const safePath = safeRelativePath(relativePath, label);
  let current = await fs.realpath(root);
  for (const part of safePath.split('/')) {
    current = path.join(current, part);
    const stat = await fs.lstat(current);
    if (stat.isSymbolicLink()) throw Error(`${label} cannot pass through a symbolic link.`);
  }
  const real = await fs.realpath(current);
  const rel = path.relative(await fs.realpath(root), real);
  if (!rel || rel.startsWith('..' + path.sep) || path.isAbsolute(rel)) throw Error(`${label} resolves outside the workspace.`);
  const stat = await fs.stat(real);
  if (!stat.isFile() || stat.size > maxBytes) throw Error(`${label} must be a regular file no larger than ${maxBytes} bytes.`);
  const bytes = await fs.readFile(real);
  const text = bytes.toString('utf8');
  if (!Buffer.from(text, 'utf8').equals(bytes)) throw Error(`${label} must be valid UTF-8.`);
  return { path: safePath, realPath: real, text, sha256: digest(bytes), bytes: bytes.length };
}

async function loadSpecification(root, relativePath) {
  const source = await readRegularWorkspaceFile(root, relativePath, MAX_SPEC_BYTES, 'Specification');
  if (!/^\s*#\s+\S/m.test(source.text)) throw Error('Specification needs a Markdown title.');
  const lines = source.text.split(/\r?\n/);
  const heading = lines.findIndex(line => /^#{1,4}\s+(?:acceptance criteria|verification|done when)\s*$/i.test(line.trim()));
  const end = heading < 0 ? -1 : lines.findIndex((line, index) => index > heading && /^#{1,4}\s+/.test(line));
  const acceptance = heading < 0 ? [] : lines.slice(heading + 1, end < 0 ? undefined : end);
  const criteria = acceptance.map(line => line.trim()).filter(line => /^(?:[-*+]\s+|\d+[.)]\s+)/.test(line) && line.replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, '').trim());
  if (!criteria.length) throw Error('Specification needs a non-empty “Acceptance criteria” section with at least one list item.');
  return { ...source, criteria: criteria.map(line => line.replace(/^(?:[-*+]\s+|\d+[.)]\s+)/, '').slice(0, 1000)) };
}

async function loadPolicy(root, relativePath) {
  const source = await readRegularWorkspaceFile(root, relativePath, MAX_POLICY_BYTES, 'Factory policy');
  let parsed;
  try { parsed = JSON.parse(source.text); }
  catch { throw Error('Factory policy must be valid JSON.'); }
  return { ...source, policy: normalizePolicy(parsed) };
}

function protectedPathViolation(paths, protectedPaths) {
  const blocked = protectedPaths.filter(prefix => paths.some(value => value === prefix || value.startsWith(prefix.replace(/\/$/, '') + '/')));
  return blocked.length ? [...new Set(blocked)].sort() : [];
}

function deniedPathViolation(paths, deniedPaths) {
  return protectedPathViolation(paths, deniedPaths);
}

async function loadCoverage(root, relativePath, criteria, taskIds, checkNames, pins = null) {
  const source = await readRegularWorkspaceFile(root, relativePath, 512 * 1024, 'Factory requirement coverage');
  let parsed;
  try { parsed = JSON.parse(source.text); } catch { throw Error('Factory requirement coverage must be valid JSON.'); }
  const Run = require('./software-factory-run.cjs');
  let coverage = parsed;
  const isPlan = parsed?.format === 'rabbithole/software-factory-plan/v1';
  if (isPlan) {
    if (!pins?.specification || !pins?.policySource) throw Error('Import the matching specification and policy pins before using plan coverage.');
    const Planning = require('./software-factory-planning.cjs');
    const plan = Planning.validateSavedPlan(parsed, pins);
    const plannedIds = plan.tasks.map(task => task.id).sort();
    if (JSON.stringify(plannedIds) !== JSON.stringify([...taskIds].sort())) throw Error('Factory plan task IDs must exactly match the authorized task selection.');
    coverage = plan.coverage;
  }
  return { ...source, isPlan, coverage: Run.normalizeCoverage(coverage, criteria, taskIds, checkNames) };
}

async function planTaskIdsFromFile(root, relativePath, pins) {
  const source = await readRegularWorkspaceFile(root, relativePath, 512 * 1024, 'Factory requirement coverage');
  let parsed;
  try { parsed = JSON.parse(source.text); } catch { throw Error('Factory requirement coverage must be valid JSON.'); }
  if (parsed?.format !== 'rabbithole/software-factory-plan/v1') return null;
  const plan = require('./software-factory-planning.cjs').validateSavedPlan(parsed, pins);
  return plan.tasks.map(task => task.id);
}

function minimalEnvironment() {
  const env = {};
  for (const key of ['PATH', 'HOME', 'USERPROFILE', 'TMPDIR', 'TMP', 'TEMP', 'SYSTEMROOT', 'WINDIR', 'LANG', 'LC_ALL', 'TERM']) if (process.env[key]) env[key] = process.env[key];
  if (process.platform === 'win32') for (const key of ['PATHEXT', 'COMSPEC']) if (process.env[key]) env[key] = process.env[key];
  return env;
}

function outputTail(value) {
  const redacted = AgentLibrary.redactSecrets(String(value || ''));
  const bytes = Buffer.from(redacted, 'utf8');
  if (bytes.length <= MAX_CHECK_OUTPUT_BYTES) return redacted;
  let start = bytes.length - MAX_CHECK_OUTPUT_BYTES;
  while (start < bytes.length && (bytes[start] & 0xc0) === 0x80) start++;
  return bytes.subarray(start).toString('utf8');
}

function truncateUtf8(value, maxBytes) {
  const bytes = Buffer.from(String(value || ''), 'utf8');
  if (bytes.length <= maxBytes) return bytes.toString('utf8');
  let end = maxBytes;
  while (end > 0 && (bytes[end] & 0xc0) === 0x80) end--;
  return bytes.subarray(0, end).toString('utf8') + '\n\n> Pull request description truncated; see the pinned specification for the full acceptance criteria.';
}

async function runRequiredChecks(worktreeRoot, policy, { inspectHead, inspectClean, signal } = {}) {
  if (typeof inspectHead !== 'function' || typeof inspectClean !== 'function') throw Error('Factory verification needs host-backed worktree inspection.');
  const initialHead = await inspectHead(worktreeRoot);
  if (!/^[a-f0-9]{40,64}$/i.test(initialHead) || !(await inspectClean(worktreeRoot))) throw Error('The integrated candidate must be committed and clean before policy checks.');
  const checks = [];
  const realRoot = await fs.realpath(worktreeRoot);
  const commandNames = [...new Set(policy.requiredChecks.map(check => check.command))].sort();
  const sandbox = FactorySandbox.preflight({ workspace: realRoot, commands: commandNames, policyCheck: true });
  for (const check of policy.requiredChecks) {
    if (signal?.aborted) throw Error('Factory verification was cancelled; inspect prior receipts before retrying.');
    let cwd = realRoot;
    for (const part of check.cwd.split('/').filter(Boolean)) {
      cwd = path.join(cwd, part);
      const stat = await fs.lstat(cwd);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error(`Verification cwd for “${check.name}” must use real directories inside the candidate worktree.`);
    }
    cwd = await fs.realpath(cwd);
    const relative = path.relative(realRoot, cwd);
    if (relative.startsWith('..' + path.sep) || path.isAbsolute(relative)) throw Error(`Verification command “${check.name}” resolves outside the candidate worktree.`);
    const startedAt = Date.now();
    let status = 'failed', exitCode = null, timedOut = false, output = '', reason = '';
    const invocation = FactorySandbox.commandInvocation({ workspace: realRoot, cwd, command: check.command, args: check.args, commands: commandNames });
    try {
      const result = await execFileAsync(invocation.file, invocation.args, {
        cwd: realRoot, env: invocation.env, shell: false, windowsHide: true,
        timeout: check.timeout, maxBuffer: MAX_CHECK_OUTPUT_BYTES * 4,
        signal,
      });
      output = outputTail(String(result.stdout || '') + String(result.stderr || ''));
      exitCode = Number.isInteger(result.code) ? result.code : 0;
      status = exitCode === 0 ? 'passed' : 'failed';
      if (status !== 'passed') reason = `Command exited ${exitCode}.`;
    } catch (error) {
      output = outputTail(String(error.stdout || '') + String(error.stderr || ''));
      exitCode = Number.isInteger(error.code) ? error.code : null;
      timedOut = error.killed === true && error.signal === 'SIGTERM' && !signal?.aborted;
      reason = signal?.aborted ? 'Command was cancelled.' : timedOut ? 'Command timed out.' : String(error.message || 'Command failed').slice(0, 400);
      status = 'failed';
    }
    const headAfter = await inspectHead(worktreeRoot);
    const cleanAfter = await inspectClean(worktreeRoot);
    if (headAfter !== initialHead || !cleanAfter) {
      status = 'stale';
      reason = 'Candidate changed while verification ran. Preserve the worktree and rerun checks after reviewing the change.';
    }
    checks.push({ name: check.name, command: check.command, args: [...check.args], cwd: check.cwd, resolvedExecutable: invocation.metadata.resolvedExecutables.find(item => item.name === check.command)?.path || null, status, exitCode, timedOut, startedAt, finishedAt: Date.now(), candidateSha: initialHead, output, reason });
    if (status !== 'passed') break;
  }
  return { format: 'rabbithole/software-factory-checks/v1', candidateSha: initialHead, checks, sandbox, passed: checks.length === policy.requiredChecks.length && checks.every(item => item.status === 'passed') };
}

function pullRequestTitle(specification, task) {
  const value = `${specification.text.match(/^#\s+(.+)$/m)?.[1] || task.title}: ${task.title}`;
  return value.replace(/[\r\n]/g, ' ').slice(0, 240);
}

function pullRequestBody({ specification, policySource, task, checks, review }) {
  const requirements = specification.criteria.map((criterion, index) => `${index + 1}. ${criterion}`).join('\n');
  const results = checks.checks.map(item => '- ' + item.status.toUpperCase() + ' · `' + [item.command, ...item.args].join(' ') + '` · `' + item.candidateSha.slice(0, 12) + '`' + (item.reason ? ' · ' + item.reason : '')).join('\n');
  const reviewLine = review?.status === 'approved' ? 'Approved' : review?.status || 'Not recorded';
  const coverage = Array.isArray(task.requirementCoverage) && task.requirementCoverage.length
    ? task.requirementCoverage.map(item => {
      const rationale = item.rationale ? ` · rationale: ${AgentLibrary.redactSecrets(String(item.rationale)).replace(/\s+/g, ' ').slice(0, 1000)}` : '';
      return `- Criterion ${item.criterion} → tasks ${item.taskIds.join(', ')} → checks ${item.checks.join(', ')}${rationale}`;
    }).join('\n')
    : '';
  return truncateUtf8([
    `## Specification\n\n${specification.path} · SHA-256 \`${specification.sha256}\``,
    `## Repository policy\n\n${policySource.path} · SHA-256 \`${policySource.sha256}\``,
    `## Change\n\n${task.title}\n\n${task.resultSummary || task.goal}`,
    `## Acceptance criteria\n\n${requirements}`,
    `## Verification\n\n${results || '- No checks recorded'}`,
    `## Review\n\n${reviewLine}`,
    ...(coverage ? [`## Requirement coverage\n\n${coverage}`] : []),
    ...(review?.summary ? [`## Independent review\n\n${AgentLibrary.redactSecrets(String(review.summary)).slice(0, 4000)}`] : []),
    '> Draft pull request created by RabbitHole software factory. Human review, readiness, and merge remain required.',
  ].join('\n\n'), 16 * 1024);
}

function parseGitHubRemote(value) {
  const remote = boundedText(value, 'Git origin URL', 2048, true);
  let host = '', repository = '';
  const ssh = remote.match(/^(?:ssh:\/\/git@|git@)([^/:]+)[:/]([^#?]+?)(?:\.git)?$/i);
  if (ssh) { host = ssh[1].toLowerCase(); repository = ssh[2]; }
  else {
    let url;
    try { url = new URL(remote); } catch { throw Error('Git origin is not a supported GitHub URL.'); }
    if (!['https:', 'ssh:'].includes(url.protocol) || url.username || url.password) throw Error('Git origin must use a credential-free HTTPS or SSH URL.');
    host = url.hostname.toLowerCase();
    repository = url.pathname.replace(/^\/+|\/+$/g, '').replace(/\.git$/i, '');
  }
  if (!/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository)) throw Error('Git origin must identify one owner/repository.');
  return { host, repository };
}

function hostForGitHubUrl(host) {
  if (!/^[A-Za-z0-9.-]{1,253}$/.test(host) || host.startsWith('.') || host.endsWith('.') || host.includes('..')) throw Error('GitHub host is invalid.');
  return host;
}

function normalizePullRequestUrl(value, expected = {}) {
  let url;
  try { url = new URL(value); } catch { throw Error('GitHub did not return a valid pull request URL.'); }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash || !/\/pull\/[1-9]\d*$/.test(url.pathname)) throw Error('GitHub returned an unsafe pull request URL.');
  if (expected.host && url.hostname.toLowerCase() !== expected.host.toLowerCase()) throw Error('Pull request URL host does not match the GitHub origin.');
  if (expected.repository && url.pathname.split('/').slice(1, 3).join('/').toLowerCase() !== expected.repository.toLowerCase()) throw Error('Pull request URL repository does not match the GitHub origin.');
  if (expected.number && Number(url.pathname.match(/\/pull\/(\d+)$/)?.[1]) !== expected.number) throw Error('Pull request URL number does not match its saved receipt.');
  return url.toString();
}

async function publishDraftPR({ root, repo, task, specification, policySource, policy, checks, changedPaths, headSha, baseBranch, review = null, repositoryIdentity = null } = {}) {
  if (!root || !repo || !task || !task.worktree || task.worktree.status !== 'ready' || task.worktree.baseSource !== 'origin'
    || !checks?.passed || checks.candidateSha !== headSha || review?.status !== 'approved') throw Error('Factory PR publication requires a verified, reviewed current candidate.');
  const TaskWorktrees = require('./task-worktrees.cjs');
  const currentSpecification = await loadSpecification(root, specification.path);
  const currentPolicySource = await loadPolicy(root, policySource.path);
  if (currentSpecification.sha256 !== specification.sha256 || currentPolicySource.sha256 !== policySource.sha256) throw Error('The selected specification or policy changed after review. Reload them and rerun factory verification.');
  if (task.factoryRun === true) {
    const coverageSource = await loadCoverage(root, task.coveragePath, specification.criteria, [...new Set(task.requirementCoverage.flatMap(item => item.taskIds))], policy.requiredChecks.map(item => item.name), { specification: currentSpecification, policySource: currentPolicySource });
    if (coverageSource.sha256 !== task.coverageSha || JSON.stringify(coverageSource.coverage) !== JSON.stringify({ format: task.coverageFormat, mappings: task.requirementCoverage, unresolvedQuestions: [] })) throw Error('Requirement coverage changed after review. Reload it and rerun factory authorization.');
  }
  const inspection = task.factoryRun === true
    ? await TaskWorktrees.inspectFactoryCandidate(root, task.id, task.worktree)
    : await TaskWorktrees.inspect(repo, task.id, task.worktree, { factorySafe: true });
  if (inspection.head !== headSha || inspection.dirty) throw Error('The factory candidate changed after review. Inspect it and rerun factory verification.');
  const currentPaths = task.factoryRun === true ? inspection.changedPaths : await TaskWorktrees.changedPaths(repo, task.id, task.worktree, { factorySafe: true });
  if (!currentPaths.length) throw Error('The task candidate contains no file changes to publish.');
  if (JSON.stringify(currentPaths) !== JSON.stringify(changedPaths)) throw Error('Task candidate paths changed after review. Inspect the worktree and rerun factory verification.');
  const remote = await TaskWorktrees.factoryGit(repo, ['remote', 'get-url', 'origin']);
  const remoteIdentity = parseGitHubRemote(remote);
  const pushRemote = await TaskWorktrees.factoryGit(repo, ['remote', 'get-url', '--push', 'origin']);
  const pushRemoteIdentity = parseGitHubRemote(pushRemote);
  if (remoteIdentity.host.toLowerCase() !== pushRemoteIdentity.host.toLowerCase() || remoteIdentity.repository.toLowerCase() !== pushRemoteIdentity.repository.toLowerCase()) throw Error('Origin fetch and push URLs must target the same GitHub repository before publication.');
  if (repositoryIdentity && (remoteIdentity.host.toLowerCase() !== repositoryIdentity.host.toLowerCase() || remoteIdentity.repository.toLowerCase() !== repositoryIdentity.repository.toLowerCase())) throw Error('Git origin changed after factory authorization. No publication was attempted.');
  const githubHost = hostForGitHubUrl(remoteIdentity.host);
  const ghExecutable = resolveExecutable('gh', process.env);
  const sshExecutable = /^(?:ssh:\/\/|git@)/i.test(remote) ? resolveExecutable('ssh', process.env) : '';
  const githubRepository = policy.githubRepository || remoteIdentity.repository;
  if (githubRepository.toLowerCase() !== remoteIdentity.repository.toLowerCase()) throw Error('Policy GitHub repository does not match the origin remote.');
  if (baseBranch !== policy.baseBranch) throw Error('Task worktree base branch does not match the pinned factory policy.');
  if (task.worktree.baseBranch !== `origin/${baseBranch}`) throw Error('Task worktree was not prepared from the policy base branch.');
  const blocked = protectedPathViolation(changedPaths, [...policy.protectedPaths, ...policy.deniedPaths, specification.path, policySource.path, ...(task.coveragePath ? [task.coveragePath] : [])]);
  if (blocked.length) throw Error('Factory policy blocks changes under: ' + blocked.join(', ') + '.');
  const remoteBase = await TaskWorktrees.factoryGitRemote(repo, ['ls-remote', '--heads', 'origin', `refs/heads/${baseBranch}`], { remoteUrl: remote, sshPath: sshExecutable });
  if ((remoteBase.split(/\s+/)[0] || '') !== task.worktree.baseCommit) throw Error('Origin base moved after review. Prepare a fresh factory run and rerun its tasks.');
  const AgentLibrary = require('./agent-library.cjs');
  const redacted = value => AgentLibrary.redactSecrets(String(value || '')).slice(0, 2000);
  const env = {
    ...minimalEnvironment(),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: require('node:os').devNull, GIT_ATTR_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never', GH_PAGER: 'cat', GH_PROMPT_DISABLED: '1',
  };
  let branchPushed = false;
  const run = async (executable, args, { timeout = 30000, externalWrite = false } = {}) => {
    try {
      if (executable === 'git') {
        const remoteOptions = args[0] === 'push'
          ? { remoteUrl: pushRemote, push: true }
          : { remoteUrl: remote };
        return await TaskWorktrees.factoryGitRemote(repo, args, {
          ...remoteOptions,
          timeout,
          maxBuffer: 128 * 1024,
          githubCredentialHelper: ghExecutable,
          sshPath: sshExecutable,
        });
      }
      const result = await execFileAsync(executable, args, { cwd: repo, env, shell: false, windowsHide: true, timeout, maxBuffer: 128 * 1024 });
      return String(result.stdout || '').trim();
    } catch (error) {
      const detail = redacted(error.stderr || error.stdout || error.message || 'External command failed');
      if (externalWrite || error.killed || error.signal) throw Error(`GitHub publication outcome may be uncertain after ${executable} ${args[0] || ''}: ${detail}. Inspect origin and GitHub before retrying.`);
      throw Error(`${executable} ${args[0] || ''} failed: ${detail}`);
    }
  };

  await run(ghExecutable, ['auth', 'status', '--hostname', githubHost]);
  const publishedHead = await run('git', ['ls-remote', '--heads', 'origin', `refs/heads/${task.worktree.branch}`]);
  const remoteSha = publishedHead ? publishedHead.split(/\s+/)[0] : '';
  if (remoteSha && remoteSha !== headSha) throw Error('The task branch already exists on origin at a different commit. Inspect it before publishing.');
  if (!remoteSha) {
    await run('git', ['push', '--set-upstream', 'origin', task.worktree.branch], { timeout: 120000, externalWrite: true });
    branchPushed = true;
  }

  let listRaw;
  try { listRaw = await run(ghExecutable, ['pr', 'list', '--repo', githubRepository, '--head', task.worktree.branch, '--base', baseBranch, '--state', 'all', '--json', 'number,url,isDraft,state,headRefOid,baseRefName']); }
  catch (error) { throw Error(`${branchPushed ? 'The task branch was pushed to origin. ' : ''}${String(error.message || error)} Inspect the repository and GitHub before retrying.`); }
  let openPullRequests;
  try { openPullRequests = JSON.parse(listRaw || '[]'); }
  catch { throw Error('GitHub returned an invalid pull request list. The branch may already have been pushed; inspect GitHub before retrying.'); }
  if (!Array.isArray(openPullRequests) || openPullRequests.length > 1) throw Error('GitHub returned an ambiguous pull request result; inspect the repository before retrying.');
  if (openPullRequests.length === 1) {
    const existing = openPullRequests[0];
    if (existing.state !== 'OPEN' || existing.headRefOid !== headSha || existing.baseRefName !== baseBranch || existing.isDraft !== true) throw Error('A closed, merged, non-matching or non-draft pull request already exists for this branch. Inspect it before proceeding.');
    return { provider: 'github', number: existing.number, url: normalizePullRequestUrl(existing.url, { host: githubHost, repository: githubRepository }), baseBranch, headSha, isDraft: true, createdAt: Date.now(), existing: true };
  }

  const title = pullRequestTitle(specification, task);
  const body = AgentLibrary.redactSecrets(pullRequestBody({ specification, policySource, task, checks, review }));
  let createOutput;
  try { createOutput = await run(ghExecutable, ['pr', 'create', '--draft', '--repo', githubRepository, '--head', task.worktree.branch, '--base', baseBranch, '--title', title, '--body', body], { timeout: 120000, externalWrite: true }); }
  catch (error) { throw Error(`${branchPushed ? 'The task branch was pushed to origin. ' : ''}${String(error.message || error)} Inspect GitHub before retrying.`); }
  const url = normalizePullRequestUrl(createOutput.split(/\r?\n/).reverse().find(line => /https:\/\/[^\s]+\/pull\/[1-9]\d*$/.test(line.trim()))?.trim() || '', { host: githubHost, repository: githubRepository });
  const number = Number(url.pathname.match(/\/pull\/(\d+)$/)?.[1]);
  if (!Number.isSafeInteger(number) || number < 1) throw Error('GitHub returned a pull request URL without a valid number. Inspect GitHub before retrying.');
  return { provider: 'github', number, url, baseBranch, headSha, isDraft: true, createdAt: Date.now(), existing: false };
}

async function inspectDraftPR({ repo, policy, branch, baseBranch, headSha, repositoryIdentity = null } = {}) {
  if (!repo || !policy || typeof branch !== 'string' || typeof baseBranch !== 'string' || !/^[a-f0-9]{40,64}$/i.test(headSha || '')) throw Error('Factory publication inspection needs the exact repository branch and candidate SHA.');
  const TaskWorktrees = require('./task-worktrees.cjs');
  const remote = await TaskWorktrees.factoryGit(repo, ['remote', 'get-url', 'origin']);
  const remoteIdentity = parseGitHubRemote(remote);
  const pushRemote = await TaskWorktrees.factoryGit(repo, ['remote', 'get-url', '--push', 'origin']);
  const pushRemoteIdentity = parseGitHubRemote(pushRemote);
  if (remoteIdentity.host.toLowerCase() !== pushRemoteIdentity.host.toLowerCase() || remoteIdentity.repository.toLowerCase() !== pushRemoteIdentity.repository.toLowerCase()) throw Error('Origin fetch and push URLs no longer target the same GitHub repository.');
  if (repositoryIdentity && (remoteIdentity.host.toLowerCase() !== repositoryIdentity.host.toLowerCase() || remoteIdentity.repository.toLowerCase() !== repositoryIdentity.repository.toLowerCase())) throw Error('Git origin no longer matches the repository pinned by factory authorization.');
  const githubHost = hostForGitHubUrl(remoteIdentity.host), githubRepository = policy.githubRepository || remoteIdentity.repository;
  const ghExecutable = resolveExecutable('gh', process.env);
  const sshExecutable = /^(?:ssh:\/\/|git@)/i.test(remote) ? resolveExecutable('ssh', process.env) : '';
  if (githubRepository.toLowerCase() !== remoteIdentity.repository.toLowerCase()) throw Error('Policy GitHub repository does not match the origin remote.');
  const env = {
    ...minimalEnvironment(),
    GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: require('node:os').devNull, GIT_ATTR_NOSYSTEM: '1',
    GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'Never', GH_PAGER: 'cat', GH_PROMPT_DISABLED: '1',
  };
  const run = async (executable, args) => {
    try {
      if (executable === 'git') return await TaskWorktrees.factoryGit(repo, args, { timeout: 30000, maxBuffer: 128 * 1024, githubCredentialHelper: ghExecutable, sshPath: sshExecutable });
      const binary = executable === 'gh' ? ghExecutable : executable;
      return String((await execFileAsync(binary, args, { cwd: repo, env, shell: false, windowsHide: true, timeout: 30000, maxBuffer: 128 * 1024 })).stdout || '').trim();
    }
    catch (error) { throw Error(`${executable} inspection failed: ${AgentLibrary.redactSecrets(String(error.stderr || error.message || 'External command failed')).slice(0, 1000)}`); }
  };
  await run('gh', ['auth', 'status', '--hostname', githubHost]);
  const remoteHead = await TaskWorktrees.factoryGitRemote(repo, ['ls-remote', '--heads', 'origin', `refs/heads/${branch}`], { remoteUrl: remote, sshPath: sshExecutable, githubCredentialHelper: ghExecutable });
  const remoteSha = remoteHead ? remoteHead.split(/\s+/)[0] : '';
  let raw;
  try { raw = await run('gh', ['pr', 'list', '--repo', githubRepository, '--head', branch, '--base', baseBranch, '--state', 'all', '--json', 'number,url,isDraft,state,headRefOid,baseRefName']); }
  catch (error) { throw Error(String(error.message || error) + ' No publication retry is safe until GitHub is inspected.'); }
  let pullRequests;
  try { pullRequests = JSON.parse(raw || '[]'); } catch { throw Error('GitHub returned an invalid pull request list. No publication retry is safe until GitHub is inspected.'); }
  if (!Array.isArray(pullRequests) || pullRequests.length > 1) throw Error('GitHub returned an ambiguous pull request result. No publication retry is safe.');
  if (!pullRequests.length) return { status: 'not_found', repository: githubRepository, branch, remoteSha, expectedSha: headSha, baseBranch };
  const item = pullRequests[0];
  if (item.state !== 'OPEN' || item.isDraft !== true || item.headRefOid !== headSha || item.baseRefName !== baseBranch || remoteSha !== headSha) throw Error('The discovered pull request or remote branch does not match the authorized draft candidate. Preserve the manifest and inspect GitHub manually.');
  return {
    status: 'found', repository: githubRepository, branch, baseBranch, headSha,
    pullRequest: { provider: 'github', number: item.number, url: normalizePullRequestUrl(item.url, { host: githubHost, repository: githubRepository, number: item.number }), baseBranch, headSha, isDraft: true, createdAt: Date.now(), existing: true },
  };
}

module.exports = {
  POLICY_FORMAT, MAX_SPEC_BYTES, MAX_POLICY_BYTES, normalizePolicy, safeRelativePath,
  loadSpecification, loadPolicy, loadCoverage, planTaskIdsFromFile, protectedPathViolation, deniedPathViolation,
  runRequiredChecks, pullRequestTitle, pullRequestBody,
  parseGitHubRemote, normalizePullRequestUrl, publishDraftPR, inspectDraftPR,
};
