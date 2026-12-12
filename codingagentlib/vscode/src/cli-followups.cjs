'use strict';

const FollowupContext = require('./followup-context.cjs');
const Handoff = require('./handoff.cjs');
const ExecutionMode = require('./execution-mode.cjs');
const Provider = require('./provider.cjs');

async function prepare({ saved, sessionId, workspace }) {
  if (!saved || saved.status !== 'complete' || !Array.isArray(saved.events)) {
    throw Error('Follow-up suggestions require a completed saved session.');
  }
  const transcript = FollowupContext.transcript(saved.events, { goal: saved.goal });
  if (!transcript.events.length) throw Error('The saved session has no useful transcript context.');
  const repository = await FollowupContext.repositoryFacts(workspace, { includePullRequest: false });
  const handoff = Handoff.state(saved.events);
  const purpose = FollowupContext.modelPurpose({
    executionMode: ExecutionMode.saved(saved),
    activeRole: handoff.transition ? 'continuation' : '',
  });
  return { sessionId: sessionId || saved.id, saved, workspace, transcript, repository, purpose };
}

async function suggest({ prepared, provider, includePullRequest = false, signal, timeoutMs = 12000 }) {
  if (!prepared?.saved || !prepared.transcript || !prepared.repository) throw Error('Follow-up request context is invalid.');
  const route = provider?.purposeModels?.[prepared.purpose] || provider;
  if (!route?.config || route.config.transport === 'web') throw Error('Follow-up suggestions require a configured headless relay or OpenAI-compatible provider.');
  const repository = includePullRequest
    ? { ...prepared.repository, ...await FollowupContext.pullRequestFacts(prepared.workspace) }
    : prepared.repository;
  const request = {
    purpose: 'followup_suggestions',
    sessionId: prepared.sessionId,
    step: 1,
    ...FollowupContext.suggestionRequest(prepared.transcript, repository),
  };
  if (!Number.isInteger(timeoutMs) || timeoutMs < 3000 || timeoutMs > 12000) throw Error('Follow-up request timeout must be from 3 to 12 seconds.');
  const config = { ...route.config, maxModelRetries: 0 };
  const requestAbort = new AbortController();
  const abortRequest = () => requestAbort.abort(signal?.reason);
  if (signal?.aborted) abortRequest();
  else signal?.addEventListener('abort', abortRequest, { once: true });
  const timer = setTimeout(() => requestAbort.abort(), timeoutMs);
  let result;
  try { result = await Provider.completeWithRetry(config, route.apiKey, request, requestAbort.signal); }
  finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abortRequest);
  }
  return {
    sessionId: prepared.sessionId,
    purpose: prepared.purpose,
    transcript: {
      retainedEvents: prepared.transcript.events.length,
      originalEvents: prepared.transcript.originalEvents,
      omittedEvents: prepared.transcript.omittedEvents,
    },
    repository,
    suggestions: FollowupContext.normalizeSuggestions(result?.suggestions),
    draftOnly: true,
  };
}

module.exports = { prepare, suggest };
