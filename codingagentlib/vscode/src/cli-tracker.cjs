'use strict';

const crypto = require('node:crypto');
const net = require('node:net');
const Model = require('./multiplexer-model.cjs');
const MAX_TRACKER_SYNC_PAGES = 10;

const PROVIDERS = new Map([
  ['jira', 'Jira'], ['linear', 'Linear'], ['shortcut', 'Shortcut'], ['azure_devops', 'Azure DevOps'],
  ['github', 'GitHub Issues'], ['github_projects', 'GitHub Projects'], ['gitlab', 'GitLab'],
  ['youtrack', 'YouTrack'], ['plane', 'Plane'], ['openproject', 'OpenProject'], ['redmine', 'Redmine'], ['taiga', 'Taiga'],
]);
const DEFAULT_BASES = Object.freeze({
  github: 'https://api.github.com', github_projects: 'https://api.github.com', gitlab: 'https://gitlab.com',
  linear: 'https://api.linear.app', shortcut: 'https://api.app.shortcut.com', plane: 'https://api.plane.so', taiga: 'https://api.taiga.io',
});
const SOURCE_FIELDS = new Set(['provider', 'baseUrl', 'target', 'workspace', 'projectId', 'issueType', 'jiraVersion', 'jiraUser']);

function text(value, label, maxBytes, required = false) {
  if (value === undefined || value === null) value = '';
  if (typeof value !== 'string') throw Error(label + ' must be text.');
  const result = value.trim();
  if (required && !result) throw Error(label + ' is required.');
  if (Buffer.byteLength(result, 'utf8') > maxBytes || /[\0\r\n]/.test(result)) throw Error(label + ' is too long or contains a control character.');
  return result;
}

function isLoopbackHost(hostname) {
  const host = String(hostname || '').replace(/^\[|\]$/g, '').toLowerCase();
  if (host === 'localhost') return true;
  if (net.isIP(host) === 4) return host.startsWith('127.');
  return net.isIP(host) === 6 && host === '::1';
}

function normalizeSource(raw, { forCreate = false } = {}) {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw Error('Tracker source input must be a JSON object.');
  if (Object.keys(raw).some(key => !SOURCE_FIELDS.has(key))) throw Error('Tracker source input may contain provider/project settings only; do not include credentials or unknown fields.');
  const provider = text(raw.provider, 'Tracker provider', 40, true);
  if (!PROVIDERS.has(provider)) throw Error('Tracker provider is unsupported.');
  if (raw.jiraVersion !== undefined && raw.jiraVersion !== '2' && raw.jiraVersion !== '3') throw Error('jiraVersion must be 2 or 3.');
  const baseUrl = text(raw.baseUrl, 'Tracker base URL', 1000) || DEFAULT_BASES[provider] || '';
  if (!baseUrl) throw Error('Enter the tracker HTTPS base URL.');
  let base;
  try { base = new URL(baseUrl); } catch { throw Error('Use a valid tracker HTTPS base URL.'); }
  if (!base.hostname || base.username || base.password || base.search || base.hash
    || (base.protocol !== 'https:' && !(base.protocol === 'http:' && isLoopbackHost(base.hostname)))) {
    throw Error('Tracker URLs must use HTTPS, except loopback instances, and cannot include credentials, query, or fragment data.');
  }
  const source = {
    provider, baseUrl: base.href.replace(/\/$/, ''),
    target: text(raw.target, 'Tracker project or target', 500),
    workspace: text(raw.workspace, 'Tracker workspace', 200),
    projectId: text(raw.projectId, 'Tracker project ID', 200),
    issueType: text(raw.issueType, 'Tracker issue type', 100),
    jiraVersion: raw.jiraVersion === '2' ? '2' : '3',
    jiraUser: text(raw.jiraUser, 'Jira account', 320),
  };
  if (provider === 'github_projects') {
    if (!source.projectId) throw Error('GitHub Projects source requires a projectId.');
    if (forCreate && !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(source.target)) throw Error('Publishing a new GitHub Projects issue requires --target owner/repository.');
  } else if (provider === 'github') {
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(source.target)) throw Error('GitHub repository target must use owner/name form.');
  } else if (!source.target) throw Error('Tracker source requires a target project, team, repository or project path.');
  if (provider === 'jira' && source.jiraVersion === '3' && !source.jiraUser) throw Error('Jira Cloud requires jiraUser.');
  return source;
}

function trackerHash(value) {
  return crypto.createHash('sha256').update(String(value || ''), 'utf8').digest('hex');
}

function trackerBase(value) {
  return String(value?.baseUrl || DEFAULT_BASES[value?.provider] || '').replace(/\/+$/, '').toLowerCase();
}

function trackerArgs(source, token, includeIssueType = false) {
  return Object.fromEntries(Object.entries({ ...source, ...(includeIssueType ? {} : { issueType: undefined }), token })
    .filter(([, value]) => value !== '' && value !== null && value !== undefined));
}

function trackerLinkFor(record, source, summary, description) {
  const provider = String(record.provider || source.provider);
  return Model.normalizeTrackerLink({
    provider, id: String(record.id || record.remoteKey || ''), remoteKey: String(record.remoteKey || record.id || ''),
    url: String(record.url || ''), baseUrl: String(record.baseUrl || source.baseUrl || DEFAULT_BASES[provider] || ''),
    target: String(record.target || source.target || ''), workspace: String(record.workspace || source.workspace || ''),
    projectId: String(record.projectId || source.projectId || ''), jiraVersion: record.jiraVersion || source.jiraVersion,
    jiraUser: record.jiraUser || source.jiraUser, summaryHash: trackerHash(summary), descriptionHash: trackerHash(description),
    remoteStatus: String(record.status || ''), syncedAt: Date.now(),
  });
}

function trackerIssueText(record) {
  const fit = (value, limit) => {
    let result = '';
    for (const character of String(value || '')) {
      if (Buffer.byteLength(result + character, 'utf8') > limit) break;
      result += character;
    }
    return result.trim();
  };
  return { summary: fit(record.summary || record.remoteKey || 'Imported task', 160), description: fit(record.description || '', Model.MAX_GOAL) };
}

function sameTrackerIssue(left, right) {
  return left.provider === right.provider && trackerBase(left) === trackerBase(right)
    && left.projectId === right.projectId && left.workspace === right.workspace
    && left.target === right.target && left.id === right.id;
}

function mergeIssues(tasks, source, records) {
  const next = [...tasks];
  let imported = 0, refreshed = 0, pendingLocal = 0, conflicts = 0, capacitySkipped = 0;
  const seen = new Set();
  for (const record of records.slice(0, MAX_TRACKER_SYNC_PAGES * 100)) {
    if (!record || typeof record !== 'object' || Array.isArray(record) || typeof record.id !== 'string' || typeof record.remoteKey !== 'string') continue;
    const issue = trackerIssueText(record);
    if (!issue.summary) continue;
    const link = trackerLinkFor(record, source, issue.summary, issue.description);
    const identity = `${link.provider}\0${trackerBase(link)}\0${link.projectId}\0${link.workspace}\0${link.target}\0${link.id}`;
    if (seen.has(identity)) continue;
    seen.add(identity);
    const index = next.findIndex(task => task.trackerLink && sameTrackerIssue(task.trackerLink, link));
    if (index < 0) {
      if (next.length >= Model.MAX_TASKS) { capacitySkipped++; continue; }
      const priority = ['urgent', 'high', 'normal', 'low'].includes(record.priority) ? record.priority : 'normal';
      const labels = Array.isArray(record.labels) ? [...new Set(record.labels.map(item => String(item || '').trim()).filter(Boolean).map(item => item.slice(0, 32)))].slice(0, 8) : [];
      next.unshift(Model.createTask({
        title: issue.summary, goal: issue.description, priority, labels, trackerLink: link,
        lastMessage: `Imported from ${PROVIDERS.get(link.provider) || link.provider} ${link.remoteKey}${link.remoteStatus ? ` · source status ${link.remoteStatus}` : ''}. Review before queueing.`,
      }, 'mux_tracker_' + crypto.randomUUID().replace(/-/g, '')));
      imported++;
      continue;
    }
    const task = next[index];
    if (task.archived) continue;
    const linkHashes = { summaryHash: task.trackerLink.summaryHash, descriptionHash: task.trackerLink.descriptionHash };
    let title = task.title, goal = task.goal, pulled = false, localPending = false, conflict = false;
    for (const [field, localValue, remoteValue, hashField] of [
      ['title', task.title, issue.summary, 'summaryHash'], ['goal', task.goal, issue.description, 'descriptionHash'],
    ]) {
      const remoteHash = trackerHash(remoteValue), localHash = trackerHash(localValue), commonHash = task.trackerLink[hashField];
      const localChanged = !!commonHash && localHash !== commonHash;
      const remoteChanged = !!commonHash && remoteHash !== commonHash;
      if (localValue === remoteValue || !commonHash) linkHashes[hashField] = localHash;
      else if (remoteChanged && !localChanged) { if (field === 'title') title = remoteValue; else goal = remoteValue; linkHashes[hashField] = remoteHash; pulled = true; }
      else if (localChanged && remoteChanged) conflict = true;
      else if (localChanged) localPending = true;
      else if (remoteChanged) { if (field === 'title') title = remoteValue; else goal = remoteValue; linkHashes[hashField] = remoteHash; pulled = true; }
    }
    if (pulled) refreshed++;
    if (localPending) pendingLocal++;
    if (conflict) conflicts++;
    next[index] = Model.normalizeTask({
      ...task, title, goal, updatedAt: pulled ? Date.now() : task.updatedAt,
      trackerLink: { ...task.trackerLink, ...linkHashes, url: link.url || task.trackerLink.url, remoteStatus: link.remoteStatus, syncedAt: Date.now() },
    });
  }
  return { tasks: next, imported, refreshed, pendingLocal, conflicts, capacitySkipped, received: records.length };
}

function suiteOrigin(value) {
  let url;
  try { url = new URL(value || process.env.RABBITHOLE_RELAY_URL || 'http://127.0.0.1:8000/api/chat'); }
  catch { throw Error('The local Suite relay URL is invalid.'); }
  if (url.protocol !== 'http:' || !isLoopbackHost(url.hostname) || url.username || url.password || url.search || url.hash) {
    throw Error('Tracker actions require the configured local Suite server on loopback HTTP.');
  }
  return url.origin;
}

async function trackerRequest(action, args, { relayUrl, token }) {
  const origin = suiteOrigin(relayUrl), payload = { action, ...args };
  const body = JSON.stringify(payload);
  if (Buffer.byteLength(body, 'utf8') > 20_000) throw Error('Tracker request exceeds the local bridge limit.');
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 65_000);
  timer.unref?.();
  let response;
  try {
    response = await fetch(new URL('/api/trackers', origin), {
      method: 'POST', redirect: 'error', signal: controller.signal,
      headers: { 'content-type': 'application/json', 'x-architex-request': '1', origin }, body,
    });
  } catch (error) {
    const message = error?.name === 'AbortError'
      ? 'Tracker MCP timed out. A write may have reached the service; inspect the destination before retrying.'
      : `Could not reach the local tracker MCP bridge: ${String(error?.message || error).replaceAll(token, '[redacted]').slice(0, 200)}`;
    throw Error(message);
  } finally { clearTimeout(timer); }
  const responseText = await response.text();
  if (Buffer.byteLength(responseText, 'utf8') > 1_500_000) throw Error('Tracker MCP returned an oversized response.');
  let result;
  try { result = JSON.parse(responseText); } catch { result = null; }
  if (!response.ok || !result || typeof result !== 'object' || Array.isArray(result)) {
    const message = String(result?.error || `Tracker MCP rejected the request (HTTP ${response.status}).`).replaceAll(token, '[redacted]').slice(0, 300);
    throw Error(message);
  }
  return result;
}

async function sourceFromInput(values, readJson, { forCreate = false } = {}) {
  if (!values.input || typeof readJson !== 'function') throw Error('Tracker sync or an unlinked task publish requires --input TRACKER_SOURCE.json.');
  let raw = await readJson(values.input, 32 * 1024, 'Tracker source input');
  if (forCreate && raw?.provider === 'github_projects' && !raw.target && values.target) raw = { ...raw, target: values.target.trim() };
  return normalizeSource(raw, { forCreate });
}

async function askToken(readSecret, provider) {
  if (typeof readSecret !== 'function') throw Error('Tracker token input is unavailable.');
  const token = await readSecret(`Enter a ${PROVIDERS.get(provider) || provider} access token (input hidden; not saved): `);
  if (typeof token !== 'string' || !token.trim()) throw Error('Enter an access token or cancel the tracker action.');
  if (Buffer.byteLength(token.trim(), 'utf8') > 8192) throw Error('Tracker token exceeds 8 KB.');
  return token.trim();
}

async function assertBoardIdle(root, tasks, { assertNoTaskRunLease, clearStaleTaskSetupLease }) {
  const active = tasks.filter(task => task.status === 'running' && !task.archived);
  if (active.length) throw Error('Wait for Multiplexer tasks to finish before syncing external tasks: ' + active.map(task => task.id).join(', '));
  for (const task of tasks) {
    await assertNoTaskRunLease(root, task.id);
    await clearStaleTaskSetupLease(root, task.id);
  }
}

async function run(args, context) {
  const { root, tasks, currentRevision, values, readJson, readBoard, writeBoard, revision, requireRevision, readSecret, relayUrl, assertNoTaskRunLease, clearStaleTaskSetupLease } = context;
  const [action, ...rest] = args;
  if (!['sync', 'publish'].includes(action)) throw Error('Use multiplexer tracker sync|publish TASK_ID.');
  if (action === 'sync' && rest.length || action === 'publish' && rest.length !== 1) throw Error(action === 'sync' ? 'Usage: multiplexer tracker sync --input TRACKER_SOURCE.json.' : 'Usage: multiplexer tracker publish TASK_ID [--input TRACKER_SOURCE.json].');
  if (!values.expectedRevision) throw Error('Pass --expected-revision from the latest multiplexer list before a tracker action.');
  requireRevision();
  await assertBoardIdle(root, tasks, { assertNoTaskRunLease, clearStaleTaskSetupLease });

  if (action === 'sync') {
    const source = await sourceFromInput(values, readJson);
    const proposal = {
      title: 'Sync tracker issues into Multiplexer',
      detail: JSON.stringify({ provider: PROVIDERS.get(source.provider), target: source.target || null, workspace: source.workspace || null, projectId: source.projectId || null, currentTaskCount: tasks.filter(task => !task.archived).length, maximumPages: MAX_TRACKER_SYNC_PAGES, effects: 'Up to 1000 external records across at most 10 pages will be imported as local drafts. Linked task title/goal refreshes follow saved field hashes; status, permissions, comments and dependencies are not synchronized.' }, null, 2),
      prompt: 'Read this tracker and import or refresh task drafts?',
    };
    if (!await context.confirm(proposal)) throw Error('Tracker sync was not approved.');
    const token = await askToken(readSecret, source.provider);
    const records = [], cursors = new Set();
    let cursor = '', pages = 0, truncated = false;
    for (; pages < MAX_TRACKER_SYNC_PAGES; pages++) {
      const result = await trackerRequest('list', { ...trackerArgs(source, token), ...(cursor ? { cursor } : {}) }, { relayUrl, token });
      if (!Array.isArray(result.issues) || result.issues.length > 100) throw Error('Tracker MCP returned an invalid issue page.');
      records.push(...result.issues);
      const next = result.nextCursor;
      if (next === null || next === undefined || next === '') { truncated = result.hasMore === true; pages++; break; }
      if (typeof next !== 'string' || Buffer.byteLength(next, 'utf8') > 4096 || /[\0\r\n]/.test(next) || cursors.has(next)) throw Error('Tracker MCP returned an invalid pagination cursor.');
      cursors.add(next);
      cursor = next;
      if (pages === MAX_TRACKER_SYNC_PAGES - 1) truncated = true;
    }
    const latest = await readBoard(root);
    if (revision(latest) !== currentRevision) throw Error('The task board changed while tracker sync was running. No local task changes were saved; review the board and sync again.');
    const merged = mergeIssues(tasks, source, records);
    const { tasks: nextTasks, ...summary } = merged;
    if (JSON.stringify(nextTasks) === JSON.stringify(tasks)) return { ...summary, pages, truncated, changed: false, revision: currentRevision };
    const saved = await writeBoard(root, nextTasks, currentRevision);
    return { ...summary, pages, truncated, changed: true, revision: saved.revision };
  }

  const id = rest[0], task = tasks.find(item => item.id === id && !item.archived);
  if (!task) throw Error('Choose a saved, active Multiplexer task to publish.');
  const link = task.trackerLink || null;
  if (link && values.target) throw Error('--target is only available when creating a new GitHub Projects issue.');
  let source = link
    ? normalizeSource({ provider: link.provider, baseUrl: link.baseUrl, target: values.target || link.target, workspace: link.workspace, projectId: link.projectId, jiraVersion: link.jiraVersion || '3', jiraUser: link.jiraUser || '' }, { forCreate: false })
    : await sourceFromInput(values, readJson, { forCreate: true });
  const trackerAction = link ? 'update' : 'create';
  if (values.target && source.provider !== 'github_projects') throw Error('--target is only available when creating a new GitHub Projects issue.');
  if (trackerAction === 'create' && source.provider === 'github_projects' && values.target) {
    if (!/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(values.target.trim())) throw Error('--target must be a GitHub repository in owner/name form.');
    source = { ...source, target: values.target.trim() };
  }
  const providerLabel = PROVIDERS.get(source.provider);
  const displayedGoal = task.goal.slice(0, 1000);
  const proposal = {
    title: trackerAction === 'update' ? `Update ${providerLabel} issue ${link.remoteKey}` : `Create ${providerLabel} issue for this task`,
    detail: JSON.stringify({ taskId: task.id, taskTitle: task.title, goalPreview: displayedGoal, goalPreviewTruncated: displayedGoal.length < task.goal.length, sends: ['task title as remote summary', 'task goal as remote description'], remoteReference: link ? link.remoteKey : null, provider: providerLabel, target: source.target, workspace: source.workspace || null, projectId: source.projectId || null, effects: 'This changes the external service and cannot be undone here. Task status and execution permissions are not synchronized.' }, null, 2),
    prompt: trackerAction === 'update' ? 'Update this linked tracker issue with the current task title and goal?' : 'Create a tracker issue with this task title and goal?',
  };
  if (!await context.confirm(proposal)) throw Error('Tracker publish was not approved.');
  const token = await askToken(readSecret, source.provider);
  const issue = { summary: task.title, description: task.goal };
  let result;
  try {
    result = await trackerRequest(trackerAction, link
      ? { token, issue, reference: link }
      : { ...trackerArgs(source, token, true), issue }, { relayUrl, token });
  } catch (error) {
    throw Error(`The ${providerLabel} write did not return a confirmed result. Inspect the destination before retrying. ${String(error?.message || error).slice(0, 180)}`);
  }
  const nextLink = trackerLinkFor({ ...(link || {}), ...result, provider: source.provider }, source, issue.summary, issue.description);
  const updated = Model.normalizeTask({ ...task, trackerLink: nextLink, updatedAt: Date.now() });
  try {
    const latest = await readBoard(root);
    if (revision(latest) !== currentRevision) throw Error('The task board changed during the tracker write.');
    const saved = await writeBoard(root, tasks.map(item => item.id === id ? updated : item), currentRevision);
    return { id, action: trackerAction, taskTitle: task.title, trackerLink: nextLink, revision: saved.revision };
  } catch (error) {
    throw Error(`The ${providerLabel} write succeeded, but the task link could not be saved. Inspect the destination before retrying. ${String(error?.message || error).slice(0, 180)}`);
  }
}

module.exports = { run, normalizeSource, mergeIssues, trackerRequest };
