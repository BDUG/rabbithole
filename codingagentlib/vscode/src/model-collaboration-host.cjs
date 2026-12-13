'use strict';

const Collaboration = require('./collaboration.cjs');

function memberRoutes(config, roles, identity) {
  const source = config && typeof config === 'object' ? config : {};
  const members = Array.isArray(source.members) ? source.members : [];
  if (members.length > 8) throw Error('Model collaboration supports at most 8 configured advisor routes.');
  return members.map((member, index) => {
    if (!member || !['planning', 'review', 'research', 'specification', 'decision', 'judge', 'continuation', 'detector'].includes(member.purpose) || !['solver', 'critic'].includes(member.role)) throw Error('Invalid model collaboration member.');
    const route = roles[`advisor${index}`];
    if (!route?.endpoint || !route.model) throw Error(`Model collaboration purpose route is unavailable: ${member.purpose}`);
    const resolved = identity(route);
    return {
      id: resolved.id,
      profileId: route.profileId
        ? `${route.profileId}:${route.profileRevision || ''}`
        : resolved.id,
      modalities: resolved.modalities,
      role: member.role,
      purpose: member.purpose,
    };
  });
}

function wrap({ config, roles, primary, identity, signal, history, worker, sessionId, notify, call }) {
  if (typeof call !== 'function' || typeof identity !== 'function') throw Error('Model collaboration host requires provider routing callbacks.');
  if (!config || config.mode === 'off') return (request, selected) => call(request, selected);
  const members = memberRoutes(config, roles, identity);
  const policy = Collaboration.policy({ ...(config || {}), members });
  return async (request, selected) => {
    if (request?.purpose === 'handoff-readiness' || policy.mode === 'off') return call(request, selected);
    const enriched = await Collaboration.discuss(request, {
      policy,
      coordinator: selected || identity(primary),
      signal,
      prepareRequest: value => require('./history-context.cjs').prepare(value, history).request,
      consult: (probe, member) => call(probe, { id: member.id }),
      record: value => worker.dispatch({ op: 'collaboration_event', session: sessionId, value }),
      current: () => worker.dispatch({ op: 'session', session: sessionId }),
      notify: event => notify({
        kind: 'status',
        text: event.phase === 'consulting'
          ? `Consulting ${event.role} model ${event.modelId}`
          : event.text || 'Model discussion complete.',
      }),
    });
    return call(enriched, selected);
  };
}

function routes(config, purposes, base) {
  if (!config || config.mode === 'off') return {};
  const members = Array.isArray(config?.members) ? config.members : [];
  if (members.length > 8) throw Error('Model collaboration supports at most 8 configured advisor routes.');
  return Object.fromEntries(members.map((member, index) => {
    if (!member || !['planning', 'review', 'research', 'specification', 'decision', 'judge', 'continuation', 'detector'].includes(member.purpose)) throw Error('Invalid model collaboration member.');
    const direct = base?.purposeModels?.[member.purpose];
    const legacy = ({ review: base?.reviewerModel, decision: base?.decisionModel, judge: base?.judgeModel, continuation: base?.handoffContinuation, detector: base?.handoffDetector })[member.purpose];
    if (!(direct?.endpoint || direct?.model || legacy?.endpoint || legacy?.model)) throw Error(`Configure the ${member.purpose} purpose route before adding it as a model collaboration member.`);
    return [`advisor${index}`, purposes.resolvePurposeConfig(base, member.purpose)];
  }));
}

module.exports = { memberRoutes, wrap, routes };
