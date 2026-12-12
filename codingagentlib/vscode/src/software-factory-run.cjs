'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const Model = require('./multiplexer-model.cjs');

const FORMAT = 'rabbithole/software-factory-run/v1';
const COVERAGE_FORMAT = 'rabbithole/software-factory-coverage/v1';
const MAX_MANIFEST_BYTES = 2 * 1024 * 1024;

function safeRunId(value) {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value)) throw Error('Factory run ID must use 1–100 letters, digits, underscores or hyphens.');
  return value;
}

function sha256(value) { return crypto.createHash('sha256').update(value).digest('hex'); }
function manifestDirectory(root) { return path.join(root, '.codingagentlib', 'multiplexer', 'factory-runs'); }
function manifestPath(root, id) { return path.join(manifestDirectory(root), safeRunId(id) + '.json'); }

async function ensurePrivateDirectory(root, parts, create = false) {
  let current = root;
  for (const part of parts) {
    current = path.join(current, part);
    try {
      const stat = await fs.lstat(current);
      if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error('Factory manifest storage must use real directories.');
      if (create && process.platform !== 'win32') await fs.chmod(current, 0o700);
    } catch (error) {
      if (error.code !== 'ENOENT' || !create) throw error;
      await fs.mkdir(current, { mode: 0o700 });
      await fs.chmod(current, 0o700);
    }
  }
  return current;
}

function topologicalTasks(tasksRaw) {
  const tasks = Model.validateTaskDataflow(tasksRaw), byId = new Map(tasks.map(task => [task.id, task]));
  const ordered = [], visited = new Set();
  const visit = task => {
    if (visited.has(task.id)) return;
    for (const dependency of task.dependsOn) {
      if (!byId.has(dependency)) throw Error(`Factory task ${task.id} depends on task ${dependency}, which is outside the authorized graph.`);
      visit(byId.get(dependency));
    }
    visited.add(task.id); ordered.push(task);
  };
  for (const task of tasks) visit(task);
  return ordered;
}

const TASK_CONFIGURATION_FIELDS = Object.freeze([
  'id', 'title', 'goal', 'dependsOn', 'executor', 'mode', 'agentId', 'providerId', 'modelId', 'edits', 'commands',
  'toolNames', 'skillNames', 'sharedSkillRefs', 'verificationCommands', 'maxRunSeconds', 'setup', 'teardown',
  'multiAgent', 'multiAgentRoles', 'reviewRequired', 'autoApproveRun', 'inputSchema', 'outputSchema',
]);

function taskSnapshot(task, policy = null) {
  const configuration = Object.fromEntries(TASK_CONFIGURATION_FIELDS.map(key => [key, task[key]]));
  const allowedTools = policy?.permissions?.nativeTools || [];
  const selectedTools = task.toolNames === null ? allowedTools : task.toolNames;
  return {
    id: task.id, title: task.title, dependsOn: [...task.dependsOn],
    permissions: { executor: task.executor, mode: task.mode, edits: task.edits, commands: task.commands, toolNames: [...selectedTools].sort() },
    configurationSha256: sha256(JSON.stringify(configuration)),
  };
}

function normalizeCoverage(raw, criteria, taskIds, checkNames) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw) || raw.format !== COVERAGE_FORMAT) throw Error(`Coverage file format must be ${COVERAGE_FORMAT}.`);
  if (Object.keys(raw).some(key => !['format', 'mappings', 'unresolvedQuestions'].includes(key))) throw Error('Coverage file contains unsupported fields.');
  if (!Array.isArray(raw.mappings) || raw.mappings.length !== criteria.length || raw.mappings.length > 100) throw Error('Coverage must map every acceptance criterion exactly once.');
  const knownTasks = new Set(taskIds), knownChecks = new Set(checkNames), seen = new Set();
  const mappings = raw.mappings.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item) || Object.keys(item).some(key => !['criterion', 'taskIds', 'checks', 'rationale'].includes(key))) throw Error('Coverage mapping contains unsupported fields.');
    if (!item || typeof item !== 'object' || Array.isArray(item) || !Number.isSafeInteger(item.criterion) || item.criterion < 1 || item.criterion > criteria.length || seen.has(item.criterion)) throw Error('Coverage contains an invalid or duplicate acceptance criterion index.');
    seen.add(item.criterion);
    if (!Array.isArray(item.taskIds) || !item.taskIds.length || new Set(item.taskIds).size !== item.taskIds.length || item.taskIds.some(id => typeof id !== 'string' || !knownTasks.has(id))) throw Error(`Coverage for criterion ${item.criterion} must name unique authorized tasks.`);
    if (!Array.isArray(item.checks) || !item.checks.length || new Set(item.checks).size !== item.checks.length || item.checks.some(name => typeof name !== 'string' || !knownChecks.has(name))) throw Error(`Coverage for criterion ${item.criterion} must name unique policy checks.`);
    const mapping = { criterion: item.criterion, taskIds: [...new Set(item.taskIds)], checks: [...new Set(item.checks)] };
    if (typeof item.rationale !== 'string' || !item.rationale.trim() || Buffer.byteLength(item.rationale.trim(), 'utf8') > 1000) throw Error(`Coverage rationale for criterion ${item.criterion} must be 1–1000 UTF-8 bytes.`);
    const rationale = require('./agent-library.cjs').redactSecrets(item.rationale.trim());
    if (!rationale.trim() || Buffer.byteLength(rationale, 'utf8') > 1000) throw Error(`Coverage rationale for criterion ${item.criterion} must remain within 1–1000 UTF-8 bytes after redaction.`);
    mapping.rationale = rationale;
    return mapping;
  }).sort((a, b) => a.criterion - b.criterion);
  const unresolvedQuestions = raw.unresolvedQuestions === undefined ? [] : raw.unresolvedQuestions;
  if (!Array.isArray(unresolvedQuestions) || unresolvedQuestions.length > 100 || unresolvedQuestions.some(value => typeof value !== 'string' || !value.trim() || Buffer.byteLength(value, 'utf8') > 2000)) throw Error('Coverage unresolvedQuestions must be at most 100 bounded non-empty strings.');
  if (unresolvedQuestions.length) throw Error('Factory authorization is blocked by unresolved planning questions. Resolve them and update the coverage file.');
  return { format: COVERAGE_FORMAT, mappings, unresolvedQuestions: [] };
}

function graphHash(snapshots) { return sha256(JSON.stringify(snapshots)); }
function manifestRevision(manifest) { return sha256(JSON.stringify(manifest)); }

function isWorkspacePath(value) {
  return typeof value === 'string' && Buffer.byteLength(value, 'utf8') <= 1024 && !value.startsWith('/')
    && !/^[A-Za-z]:/.test(value) && !value.includes('\\') && !/[\u0000-\u001f\u007f]/.test(value)
    && value.split('/').every(part => part && part !== '.' && part !== '..' && part !== '.git' && part !== '.codingagentlib');
}

function isSha256(value) { return typeof value === 'string' && /^[a-f0-9]{64}$/i.test(value); }
function isGitSha(value) { return typeof value === 'string' && /^[a-f0-9]{40,64}$/i.test(value); }
function isTimestamp(value) { return Number.isSafeInteger(value) && value > 0; }
function invalidManifest() { throw Error('Factory run manifest has an unsupported or invalid schema. Preserve it and inspect it manually.'); }

function validateManifest(manifest, id) {
  const topLevel = new Set([
    'format', 'runId', 'status', 'createdAt', 'specification', 'policy', 'repository', 'base', 'graph', 'coverage', 'taskExecutables', 'executionSandbox',
    'budget', 'tasks', 'candidate', 'integratedTasks', 'checks', 'review', 'reviewCallCount', 'pullRequest', 'integrationStartedAt',
    'pendingConflict', 'publicationAttempt',
  ]);
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest) || Object.keys(manifest).some(key => !topLevel.has(key))
    || manifest.format !== FORMAT || manifest.runId !== id
    || !['authorized', 'integrating', 'integration_conflict', 'integrated', 'verified', 'reviewed', 'publishing', 'published'].includes(manifest.status)
    || !isTimestamp(manifest.createdAt)) invalidManifest();

  const specification = manifest.specification;
  if (!specification || typeof specification !== 'object' || Array.isArray(specification) || !isWorkspacePath(specification.path)
    || !isSha256(specification.sha256) || !Array.isArray(specification.criteria) || !specification.criteria.length || specification.criteria.length > 100
    || specification.criteria.some(value => typeof value !== 'string' || !value.trim() || Buffer.byteLength(value, 'utf8') > 1000)) invalidManifest();
  const policyRecord = manifest.policy;
  if (!policyRecord || typeof policyRecord !== 'object' || Array.isArray(policyRecord) || !isWorkspacePath(policyRecord.path) || !isSha256(policyRecord.sha256)) invalidManifest();
  let normalizedPolicy;
  try { normalizedPolicy = require('./software-factory.cjs').normalizePolicy(policyRecord.snapshot); } catch { invalidManifest(); }
  if (JSON.stringify(normalizedPolicy) !== JSON.stringify(policyRecord.snapshot)) invalidManifest();
  if (manifest.taskExecutables !== undefined
    && (!Array.isArray(manifest.taskExecutables) || manifest.taskExecutables.length > 64
      || new Set(manifest.taskExecutables).size !== manifest.taskExecutables.length
      || manifest.taskExecutables.some(value => typeof value !== 'string'
        || !/^[A-Za-z0-9][A-Za-z0-9_.+-]*$/.test(value)
        || !(normalizedPolicy.permissions.executables || []).includes(value))
      || JSON.stringify(manifest.taskExecutables) !== JSON.stringify([...manifest.taskExecutables].sort()))) invalidManifest();
  if (manifest.executionSandbox !== undefined) {
    const sandbox = manifest.executionSandbox;
    try { if (JSON.stringify(Model.normalizeTaskExecutionSandbox(sandbox)) !== JSON.stringify(sandbox)) invalidManifest(); }
    catch { invalidManifest(); }
  }

  const repository = manifest.repository, base = manifest.base, graph = manifest.graph;
  if (!repository || typeof repository !== 'object' || Array.isArray(repository)
    || typeof repository.host !== 'string' || !/^[A-Za-z0-9.-]{1,253}$/.test(repository.host)
    || typeof repository.repository !== 'string' || !/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/.test(repository.repository)
    || !base || typeof base !== 'object' || Array.isArray(base) || typeof base.branch !== 'string'
    || !/^[A-Za-z0-9._/-]+$/.test(base.branch) || base.branch.startsWith('-') || base.branch.includes('..') || base.branch.endsWith('/') || base.branch.includes('//')
    || !isGitSha(base.sha) || !graph || typeof graph !== 'object' || !isSha256(graph.sha256)) invalidManifest();
  if (base.branch !== normalizedPolicy.baseBranch
    || (normalizedPolicy.githubRepository && normalizedPolicy.githubRepository.toLowerCase() !== repository.repository.toLowerCase())) invalidManifest();

  if (!Array.isArray(manifest.tasks) || manifest.tasks.length < 1 || manifest.tasks.length > 100 || graph.taskCount !== manifest.tasks.length) invalidManifest();
  const ids = new Set();
  for (const task of manifest.tasks) {
    if (!task || typeof task !== 'object' || Array.isArray(task) || !/^[A-Za-z0-9_-]{1,100}$/.test(task.id || '') || ids.has(task.id)
      || typeof task.title !== 'string' || !task.title.trim() || Buffer.byteLength(task.title, 'utf8') > 240
      || !Array.isArray(task.dependsOn) || new Set(task.dependsOn).size !== task.dependsOn.length
      || task.dependsOn.some(value => typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,100}$/.test(value))
      || !task.permissions || typeof task.permissions !== 'object' || Array.isArray(task.permissions)
      || Object.keys(task.permissions).some(key => !['executor', 'mode', 'edits', 'commands', 'toolNames'].includes(key))
      || task.permissions.executor !== 'builtin' || typeof task.permissions.edits !== 'boolean' || typeof task.permissions.commands !== 'boolean'
      || typeof task.permissions.mode !== 'string' || !Array.isArray(task.permissions.toolNames) || task.permissions.toolNames.length > 64
      || new Set(task.permissions.toolNames).size !== task.permissions.toolNames.length
      || task.permissions.toolNames.some(value => typeof value !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9_.:-]*$/.test(value)
        || !(normalizedPolicy.permissions.nativeTools || []).includes(value))
      || task.permissions.edits && !normalizedPolicy.permissions.edits
      || task.permissions.commands && (!normalizedPolicy.permissions.commands || !(normalizedPolicy.permissions.executables || []).length)
      || !isSha256(task.configurationSha256) || !['pending', 'approved', 'completed'].includes(task.status)) invalidManifest();
    if (['approved', 'completed'].includes(task.status) && (!/^[A-Za-z0-9_-]{1,100}$/.test(task.attemptId || '') || typeof task.branch !== 'string'
      || task.branch !== `rabbithole/${task.id}` || !isGitSha(task.commit) || !task.resultReview
      || task.resultReview.decision !== (task.status === 'approved' ? 'approved' : 'not_required') || !isTimestamp(task.resultReview.reviewedAt))) invalidManifest();
    if (task.status === 'pending' && (task.attemptId !== null || task.branch !== null || task.commit !== null || task.resultReview !== null)) invalidManifest();
    ids.add(task.id);
  }
  const snapshots = manifest.tasks.map(task => ({ id: task.id, title: task.title, dependsOn: task.dependsOn, permissions: task.permissions, configurationSha256: task.configurationSha256 }));
  if (snapshots.some(task => task.dependsOn.some(dependency => !ids.has(dependency) || dependency === task.id)) || graphHash(snapshots) !== graph.sha256) invalidManifest();
  const visited = new Set(), visiting = new Set(), byId = new Map(manifest.tasks.map(task => [task.id, task]));
  const visit = task => {
    if (visited.has(task.id)) return;
    if (visiting.has(task.id)) invalidManifest();
    visiting.add(task.id);
    for (const dependency of task.dependsOn) visit(byId.get(dependency));
    visiting.delete(task.id); visited.add(task.id);
  };
  try { for (const task of manifest.tasks) visit(task); } catch { invalidManifest(); }

  const budget = manifest.budget;
  if (!budget || typeof budget !== 'object' || Array.isArray(budget)
    || !Number.isSafeInteger(budget.maxTasks) || budget.maxTasks < manifest.tasks.length
    || !Number.isSafeInteger(budget.maxRunSeconds) || budget.maxRunSeconds < 1
    || !Number.isSafeInteger(budget.maxModelCalls) || budget.maxModelCalls < 1
    || !Number.isSafeInteger(budget.estimatedRunSeconds) || budget.estimatedRunSeconds < 1 || budget.estimatedRunSeconds > budget.maxRunSeconds) invalidManifest();
  if (manifest.reviewCallCount !== undefined
    && (!Number.isSafeInteger(manifest.reviewCallCount) || manifest.reviewCallCount < 0 || manifest.reviewCallCount > budget.maxModelCalls)) invalidManifest();

  const coverage = manifest.coverage;
  if (!coverage || typeof coverage !== 'object' || Array.isArray(coverage) || !isWorkspacePath(coverage.path) || !isSha256(coverage.sha256)) invalidManifest();
  let normalizedCoverage;
  try { normalizedCoverage = normalizeCoverage({ format: coverage.format, mappings: coverage.mappings, unresolvedQuestions: coverage.unresolvedQuestions }, specification.criteria, [...ids], normalizedPolicy.requiredChecks.map(check => check.name)); } catch { invalidManifest(); }
  if (JSON.stringify(normalizedCoverage) !== JSON.stringify({ format: coverage.format, mappings: coverage.mappings, unresolvedQuestions: coverage.unresolvedQuestions })) invalidManifest();

  const candidate = manifest.candidate;
  if (candidate !== null && (!candidate || typeof candidate !== 'object' || Array.isArray(candidate)
    || candidate.branch !== `rabbithole-factory/${id}` || candidate.baseCommit !== base.sha || !isTimestamp(candidate.createdAt)
    || (candidate.head !== undefined && !isGitSha(candidate.head))
    || (candidate.changedPaths !== undefined && (!Array.isArray(candidate.changedPaths) || candidate.changedPaths.some(item => typeof item !== 'string' || !item || item.includes('\0'))))
    || (candidate.integratedAt !== undefined && !isTimestamp(candidate.integratedAt)))) invalidManifest();
  if (!Array.isArray(manifest.integratedTasks) || manifest.integratedTasks.length > manifest.tasks.length) invalidManifest();
  const integrated = new Set();
  for (const item of manifest.integratedTasks) {
    const task = manifest.tasks.find(candidateTask => candidateTask.id === item?.id);
    if (!task || !['approved', 'completed'].includes(task.status) || item.taskCommit !== task.commit || integrated.has(item.id) || !isGitSha(item.taskCommit) || !isGitSha(item.mergeCommit) || item.candidateSha !== item.mergeCommit
      || !isTimestamp(item.integratedAt)) invalidManifest();
    integrated.add(item.id);
  }
  if (['integrated', 'verified', 'reviewed', 'publishing', 'published'].includes(manifest.status) && (!candidate || !isGitSha(candidate.head))) invalidManifest();
  if (['integrated', 'verified', 'reviewed', 'publishing', 'published'].includes(manifest.status)
    && (manifest.tasks.some(task => !['approved', 'completed'].includes(task.status)) || manifest.integratedTasks.length !== manifest.tasks.length
      || manifest.integratedTasks.at(-1)?.candidateSha !== candidate.head)) invalidManifest();

  const checks = manifest.checks;
  if (checks !== null && (!checks || typeof checks !== 'object' || Array.isArray(checks) || checks.format !== 'rabbithole/software-factory-checks/v1'
    || !isGitSha(checks.candidateSha) || typeof checks.passed !== 'boolean' || !Array.isArray(checks.checks)
    || checks.checks.length > normalizedPolicy.requiredChecks.length || !isTimestamp(checks.completedAt)
    || checks.checks.some((item, index) => !item || item.name !== normalizedPolicy.requiredChecks[index]?.name
      || !['passed', 'failed', 'stale'].includes(item.status) || item.candidateSha !== checks.candidateSha)
    || (checks.passed && (checks.stale === true || checks.checks.length !== normalizedPolicy.requiredChecks.length || checks.checks.some(item => item.status !== 'passed'))))) invalidManifest();
  if (checks?.sandbox !== undefined) {
    try { if (JSON.stringify(Model.normalizeTaskExecutionSandbox(checks.sandbox)) !== JSON.stringify(checks.sandbox)) invalidManifest(); }
    catch { invalidManifest(); }
  }
  const review = manifest.review;
  if (review !== null && (!review || typeof review !== 'object' || Array.isArray(review) || !['approve', 'revise'].includes(review.verdict)
    || typeof review.summary !== 'string' || !review.summary.trim() || Buffer.byteLength(review.summary, 'utf8') > 4000
    || !Array.isArray(review.findings) || review.findings.length > 100 || !isGitSha(review.candidateSha)
    || typeof review.model !== 'string' || !review.model || review.independent !== true || !isTimestamp(review.reviewedAt)
    || !['approved', 'revision_required', 'not_accepted', null].includes(review.humanDecision))) invalidManifest();
  if (review && review.callCount !== undefined && (!Number.isSafeInteger(review.callCount) || review.callCount < 1 || review.callCount > budget.maxModelCalls)) invalidManifest();
  if (review && (review.diffSha256 !== undefined || review.diffBytes !== undefined || review.chunkCount !== undefined || review.chunkReviews !== undefined)
    && (!isSha256(review.diffSha256) || !Number.isSafeInteger(review.diffBytes) || review.diffBytes < 1 || review.diffBytes > 1024 * 1024
      || !Number.isSafeInteger(review.chunkCount) || review.chunkCount < 1 || review.chunkCount > 32
      || !Array.isArray(review.chunkReviews) || review.chunkReviews.length !== review.chunkCount
      || review.chunkReviews.some((item, index) => !item || item.index !== index + 1 || item.total !== review.chunkCount
        || !['approve', 'revise'].includes(item.verdict) || typeof item.summary !== 'string' || !item.summary.trim()
        || !Array.isArray(item.findings) || item.findings.length > 10))) invalidManifest();
  if (review && checks && review.candidateSha !== checks.candidateSha) invalidManifest();

  const attempt = manifest.publicationAttempt;
  if (attempt !== undefined && (!attempt || typeof attempt !== 'object' || !isTimestamp(attempt.startedAt)
    || attempt.branch !== `rabbithole-factory/${id}` || attempt.candidateSha !== candidate?.head
    || attempt.repository !== repository.repository)) invalidManifest();
  const pullRequest = manifest.pullRequest;
  if (pullRequest !== null && (!pullRequest || typeof pullRequest !== 'object' || pullRequest.provider !== 'github'
    || !Number.isSafeInteger(pullRequest.number) || pullRequest.number < 1 || pullRequest.baseBranch !== base.branch
    || pullRequest.headSha !== candidate?.head || pullRequest.isDraft !== true || !isTimestamp(pullRequest.createdAt)
    || (pullRequest.publishedAt !== undefined && !isTimestamp(pullRequest.publishedAt)))) invalidManifest();
  if (pullRequest) {
    try { require('./software-factory.cjs').normalizePullRequestUrl(pullRequest.url, { host: repository.host, repository: repository.repository, number: pullRequest.number }); }
    catch { invalidManifest(); }
  }
  if (manifest.pendingConflict !== undefined && manifest.pendingConflict !== null
    && (!manifest.pendingConflict || typeof manifest.pendingConflict !== 'object' || (manifest.pendingConflict.taskId !== 'unknown' && !ids.has(manifest.pendingConflict.taskId))
      || !isGitSha(manifest.pendingConflict.taskCommit) || !isTimestamp(manifest.pendingConflict.observedAt))) invalidManifest();
  if (manifest.integrationStartedAt !== undefined && !isTimestamp(manifest.integrationStartedAt)) invalidManifest();
  if (manifest.status === 'reviewed' && (!checks?.passed || review?.verdict !== 'approve' || review.humanDecision !== 'approved'
    || review.candidateSha !== candidate?.head)) invalidManifest();
  if (manifest.status === 'publishing' && !attempt) invalidManifest();
  if (manifest.status === 'published' && (!attempt || !pullRequest || pullRequest.headSha !== attempt.candidateSha)) invalidManifest();
}

async function readManifest(root, id) {
  const file = manifestPath(root, id);
  let stat;
  try { stat = await fs.lstat(file); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  if (stat.isSymbolicLink() || !stat.isFile() || stat.size > MAX_MANIFEST_BYTES) throw Error('Factory run manifest must be a regular file no larger than 2 MB.');
  let manifest;
  try { manifest = JSON.parse(await fs.readFile(file, 'utf8')); } catch { throw Error('Factory run manifest is invalid JSON. Preserve it and inspect it manually.'); }
  validateManifest(manifest, id);
  return manifest;
}

async function writeManifest(root, manifest, expectedRevision = null) {
  const normalizedId = safeRunId(manifest.runId);
  if (manifest.format !== FORMAT || !Array.isArray(manifest.tasks) || Buffer.byteLength(JSON.stringify(manifest), 'utf8') > MAX_MANIFEST_BYTES) throw Error('Factory run manifest is invalid or exceeds 2 MB.');
  validateManifest(manifest, normalizedId);
  const directory = await ensurePrivateDirectory(root, ['.codingagentlib', 'multiplexer', 'factory-runs'], true);
  const file = manifestPath(root, normalizedId), lock = file + '.lock';
  const handle = await fs.open(lock, 'wx', 0o600).catch(error => {
    if (error.code === 'EEXIST') throw Error('Another factory run update is active. Retry after it finishes; inspect stale lock files manually.');
    throw error;
  });
  try {
    const current = await readManifest(root, normalizedId);
    if (expectedRevision === null ? !!current : !current || manifestRevision(current) !== expectedRevision) throw Error('Factory run manifest changed since it was reviewed. Reload the run and retry.');
    const temporary = path.join(directory, normalizedId + '.' + crypto.randomUUID() + '.tmp');
    try {
      await fs.writeFile(temporary, JSON.stringify(manifest, null, 2) + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' });
      await fs.rename(temporary, file);
      if (process.platform !== 'win32') await fs.chmod(file, 0o600);
    } catch (error) { await fs.rm(temporary, { force: true }).catch(() => {}); throw error; }
    return { manifest, revision: manifestRevision(manifest), path: file };
  } finally { await handle.close(); await fs.rm(lock, { force: true }); }
}

function createAuthorization({ runId, specification, policySource, policy, repository, baseBranch, baseSha, tasks, coverage, coverageSource, invocationExecutables = [], executionSandbox }) {
  const ordered = topologicalTasks(tasks), snapshots = ordered.map(task => taskSnapshot(task, policy));
  const invocationSet = new Set(Array.isArray(invocationExecutables) ? invocationExecutables : []);
  const taskExecutables = (policy.permissions.executables || []).filter(command => invocationSet.has(command));
  if (ordered.length > policy.limits.maxTasks) throw Error(`Factory plan contains ${ordered.length} tasks; policy allows at most ${policy.limits.maxTasks}.`);
  const estimatedRunSeconds = ordered.reduce((total, task) => total + (task.maxRunSeconds || 0), 0);
  if (ordered.some(task => !task.maxRunSeconds) || estimatedRunSeconds > policy.limits.maxRunSeconds) throw Error('Every authorized task needs a finite maxRunSeconds and their total must fit the factory run-time budget.');
  for (const task of ordered) {
    if (!task.reviewRequired && coverageSource.isPlan !== true) throw Error(`Factory task ${task.id} can skip an individual result review only when it was imported from a validated software-factory plan; the integrated candidate still requires independent review and human acceptance.`);
    if (task.executor !== 'builtin') throw Error(`Factory task ${task.id} uses an external executor with no host-measured model-call receipt. Use built-in tasks for the policy model-call budget.`);
    if (task.multiAgent || task.multiAgentRoles?.length) throw Error(`Factory task ${task.id} uses invocation-scoped team roles that are not pinned by policy v1. Use single-agent tasks for this factory run.`);
    if (task.edits && !policy.permissions.edits) throw Error(`Policy does not grant edit permission required by task ${task.id}.`);
    if (task.commands && !policy.permissions.commands) throw Error(`Policy does not grant command permission required by task ${task.id}.`);
    if (task.commands && !taskExecutables.length) throw Error(`Task ${task.id} needs command permission, but no executable is present in both this invocation's allowlist and the pinned factory policy.`);
    const allowedTools = new Set(policy.permissions.nativeTools || []);
    const requestedTools = task.toolNames || [];
    const deniedTools = requestedTools.filter(name => !allowedTools.has(name));
    if (deniedTools.length) throw Error(`Factory task ${task.id} selects tools blocked by policy: ${deniedTools.join(', ')}.`);
  }
  const normalizedCoverage = normalizeCoverage(coverage, specification.criteria, ordered.map(task => task.id), policy.requiredChecks.map(check => check.name));
  if (!executionSandbox || executionSandbox.profile !== 'linux-bubblewrap-workspace-v1') throw Error('Factory authorization needs a successful OS sandbox preflight.');
  return {
    format: FORMAT,
    runId: safeRunId(runId),
    status: 'authorized',
    createdAt: Date.now(),
    specification: { path: specification.path, sha256: specification.sha256, criteria: [...specification.criteria] },
    policy: { path: policySource.path, sha256: policySource.sha256, snapshot: policy },
    taskExecutables,
    executionSandbox,
    repository,
    base: { branch: baseBranch, sha: baseSha },
    graph: { sha256: graphHash(snapshots), taskCount: ordered.length },
    coverage: { path: coverageSource.path, sha256: coverageSource.sha256, ...normalizedCoverage },
    budget: { maxTasks: policy.limits.maxTasks, maxRunSeconds: policy.limits.maxRunSeconds, maxModelCalls: policy.limits.maxModelCalls, estimatedRunSeconds },
    tasks: snapshots.map(task => ({ ...task, status: 'pending', attemptId: null, branch: null, commit: null, resultReview: null })),
    candidate: null,
    integratedTasks: [],
    checks: null,
    review: null,
    reviewCallCount: 0,
    pullRequest: null,
  };
}

function assertTaskGraphCurrent(manifest, tasks) {
  const byId = new Map(tasks.filter(task => !task.archived).map(task => [task.id, task]));
  const policy = manifest.policy?.snapshot || null;
  const current = manifest.tasks.map(snapshot => {
    const task = byId.get(snapshot.id);
    if (!task) throw Error(`Authorized factory task is missing or archived: ${snapshot.id}.`);
    const actual = taskSnapshot(task, policy);
    if (actual.configurationSha256 !== snapshot.configurationSha256) throw Error(`Task configuration changed after factory authorization: ${snapshot.id}.`);
    return actual;
  });
  if (sha256(JSON.stringify(current)) !== manifest.graph.sha256) throw Error('Authorized factory task graph changed. Create a new authorization for the revised plan.');
  return manifest.tasks.map(snapshot => byId.get(snapshot.id));
}

async function assertAuthorizedRun(root, manifest, tasks) {
  if (!manifest || manifest.status !== 'authorized') throw Error('Factory task execution requires an active authorized run.');
  if (manifest.executionSandbox?.profile !== 'linux-bubblewrap-workspace-v1') throw Error('This authorized run predates the required OS command sandbox. Create a fresh authorization before starting tasks.');
  const Factory = require('./software-factory.cjs');
  const [specification, policySource] = await Promise.all([
    Factory.loadSpecification(root, manifest.specification.path), Factory.loadPolicy(root, manifest.policy.path),
  ]);
  if (specification.sha256 !== manifest.specification.sha256 || policySource.sha256 !== manifest.policy.sha256
    || JSON.stringify(policySource.policy) !== JSON.stringify(manifest.policy.snapshot)) throw Error('Factory specification or policy snapshot changed after authorization; task execution is blocked.');
  const coverage = await Factory.loadCoverage(root, manifest.coverage.path, specification.criteria, manifest.tasks.map(task => task.id), policySource.policy.requiredChecks.map(check => check.name), { specification, policySource });
  if (coverage.sha256 !== manifest.coverage.sha256 || JSON.stringify(coverage.coverage) !== JSON.stringify({ format: manifest.coverage.format, mappings: manifest.coverage.mappings, unresolvedQuestions: manifest.coverage.unresolvedQuestions })) throw Error('Factory requirement coverage changed after authorization; task execution is blocked.');
  const sandboxCommands = [...new Set([...(manifest.taskExecutables || []), ...policySource.policy.requiredChecks.map(check => check.command)])].sort();
  const currentSandbox = require('./software-factory-sandbox.cjs').preflight({ workspace: root, commands: sandboxCommands });
  if (JSON.stringify(currentSandbox) !== JSON.stringify(manifest.executionSandbox)) throw Error('The OS command sandbox or an authorized executable changed after authorization; create a fresh factory run.');
  const runTasks = assertTaskGraphCurrent(manifest, tasks);
  for (const task of runTasks) {
    if (!task.worktree || task.worktree.factoryRunId !== manifest.runId || task.worktree.baseSource !== 'origin'
      || task.worktree.baseCommit !== manifest.base.sha || task.worktree.baseBranch !== `origin/${manifest.base.branch}`) throw Error(`Factory task ${task.id} worktree is not bound to the authorized run and pinned base.`);
  }
  return runTasks;
}

module.exports = {
  FORMAT, COVERAGE_FORMAT, TASK_CONFIGURATION_FIELDS, safeRunId, manifestPath, manifestRevision,
  topologicalTasks, taskSnapshot, normalizeCoverage, createAuthorization, assertTaskGraphCurrent,
  assertAuthorizedRun, readManifest, writeManifest,
};
