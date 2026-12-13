'use strict';

const Approval = require('./plan-approval.cjs');

function planSnapshot(session) {
  const events = Array.isArray(session?.events) ? session.events : [];
  let planStart = -1;
  events.forEach((event, index) => {
    if (event.kind === 'user' && event.value?.status === 'execution_mode' && event.value?.mode === 'plan') planStart = index;
  });
  if (planStart < 0) throw Error('This session has no Plan-mode review to approve.');
  const proposal = [...events.slice(planStart + 1)].reverse().find(event => event.kind === 'assistant' && event.value && typeof event.value === 'object');
  if (!proposal) throw Error('The Plan session has no completed proposal to approve.');
  return { goal: String(session.goal || ''), proposal: proposal.value };
}

function createApproval(session, permissionCeiling, { reviewer = 'host-user', decidedAt = new Date().toISOString() } = {}) {
  const plan = planSnapshot(session);
  const pending = Approval.createPlanApproval({ sessionId: session.id, plan, permissionCeiling });
  return Approval.decidePlanApproval(pending, { decision: 'approved', currentPlan: plan, reviewer, decidedAt });
}

function latestApproval(session) {
  const events = session?.events || [];
  let planStart = -1;
  events.forEach((event, index) => {
    if (event.kind === 'user' && event.value?.status === 'execution_mode' && event.value?.mode === 'plan') planStart = index;
  });
  if (planStart < 0) return null;
  const event = events.slice(planStart + 1).reverse().find(item => item.kind === 'user' && item.value?.status === 'plan_approval' && item.value?.record);
  return event?.value.record || null;
}

function assertBuildApproval(session, requestedPermissions) {
  return Approval.assertPlanRunnable(latestApproval(session), {
    sessionId: session.id,
    currentPlan: planSnapshot(session),
    requestedPermissions,
  });
}

module.exports = { planSnapshot, createApproval, latestApproval, assertBuildApproval };
