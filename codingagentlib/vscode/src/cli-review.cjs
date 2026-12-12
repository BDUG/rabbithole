'use strict';

const path = require('node:path');
const ReviewAgent = require('./reviewer-agent.cjs');
const References = require('./attachments.cjs');

function normalizeDiagnostics(value, workspaceRoot) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || !Array.isArray(value.diagnostics)) {
    throw Error('Diagnostics input must be an editor-context JSON object with a diagnostics array.');
  }
  if (value.diagnostics.length > 200) throw Error('Diagnostics input may contain at most 200 entries.');
  const rows = [];
  let characters = 0;
  for (const item of value.diagnostics) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
    if (!['error', 'warning', 'information', 'hint'].includes(item.severity) || typeof item.message !== 'string') continue;
    if (typeof item.path !== 'string' || !item.path || path.isAbsolute(item.path)) continue;
    let relative;
    try { relative = References.relative(workspaceRoot, path.resolve(workspaceRoot, item.path)); }
    catch { continue; }
    if (relative !== item.path.replace(/\\/g, '/')) continue;
    const line = Number.isInteger(item.range?.start?.line) ? item.range.start.line : null;
    const row = {
      severity: item.severity,
      path: relative,
      message: item.message.slice(0, 1200),
      ...(line !== null ? { range: { start: { line } } } : {}),
    };
    const size = Buffer.byteLength(JSON.stringify(row), 'utf8');
    if (characters + size > 20000) break;
    rows.push(row);
    characters += size;
    if (rows.length >= 40) break;
  }
  return { diagnostics: rows, totalDiagnostics: value.totalDiagnostics ?? value.diagnostics.length, source: 'user-supplied editor-context JSON; untrusted reference data' };
}

async function run({ sessionId, workspace, worker, provider, diagnostics = null, signal = null, confirm = async () => false, timeoutMs = 180000 }) {
  if (typeof sessionId !== 'string' || !sessionId) throw Error('review requires a session ID.');
  const root = await require('node:fs/promises').realpath(workspace);
  const session = await worker.dispatch({ op: 'session', session: sessionId });
  if (!session || !Array.isArray(session.events) || typeof session.goal !== 'string') throw Error('The saved session is incomplete and cannot be reviewed.');
  const changes = await worker.call('changes', { session_id: sessionId });
  const changedFiles = Array.isArray(changes?.changes) ? changes.changes : [];
  const context = await ReviewAgent.buildReviewContext({ workspaceRoot: root, session, changes: changedFiles, diagnostics });
  const summary = {
    workspace: root,
    sessionId,
    sessionStatus: session.status || 'unknown',
    changedFiles: context.changesCount,
    includedFileContents: context.files.reduce((count, item) => count + (typeof item.before === 'string' || typeof item.after === 'string' ? 1 : 0), 0),
    diagnostics: context.diagnostics.length,
    provider: provider.config.transport + ' · ' + provider.config.endpoint,
    model: provider.config.model,
    tools: 'none',
    writes: 'none',
  };
  if (!await confirm({ title: 'RabbitHole independent code review', detail: JSON.stringify(summary, null, 2), prompt: 'Send this bounded review context to the selected model?' })) {
    throw Error('Review request was not approved.');
  }
  const review = await ReviewAgent.runParallelReview({
    workspaceRoot: root,
    session,
    changes: changedFiles,
    diagnostics,
    callModel: request => {
      const requestSignal = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs);
      return require('./provider.cjs').completeWithRetry(
        provider.config,
        provider.apiKey,
        request,
        requestSignal,
        { onRetry: event => process.stderr.write((event.text || 'Provider retry') + '\n') },
      );
    },
  });
  return { ...review, model: provider.config.model, provider: provider.config.transport, diagnosticsIncluded: context.diagnostics.length > 0 };
}

module.exports = { normalizeDiagnostics, run };
