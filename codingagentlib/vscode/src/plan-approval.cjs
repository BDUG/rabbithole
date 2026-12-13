'use strict';

const crypto = require('node:crypto');
const FORMAT = 'codingagentlib/plan-approval/v1';
const canonical = value => {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === 'object') {
    const prototype = Object.getPrototypeOf(value);
    if (prototype !== Object.prototype && prototype !== null) throw Error('Plan must contain plain JSON objects only.');
    return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  }
  if (typeof value === 'number' && !Number.isSafeInteger(value)) throw Error('Plan must use cross-language safe integer numbers.');
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol' || typeof value === 'bigint') throw Error('Plan must contain JSON values only.');
  return value;
};
const digestPlan = plan => crypto.createHash('sha256').update(JSON.stringify(canonical(plan)), 'utf8').digest('hex');
function permissions(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.edits !== 'boolean' || typeof value.commands !== 'boolean') throw Error('Plan approval requires explicit edit and command permission bounds.');
  return { edits: value.edits, commands: value.commands };
}
function createPlanApproval({ sessionId, plan, permissionCeiling, approvalId = crypto.randomUUID(), createdAt = new Date().toISOString() } = {}) {
  if (typeof sessionId !== 'string' || !sessionId || sessionId.length > 160 || typeof approvalId !== 'string' || !approvalId || approvalId.length > 160) throw Error('Invalid plan approval identity.');
  if (typeof createdAt !== 'string' || createdAt.length > 40) throw Error('Invalid plan approval timestamp.');
  return { format: FORMAT, approvalId, sessionId, planDigest: digestPlan(plan), permissionCeiling: permissions(permissionCeiling), status: 'pending', createdAt };
}
function decidePlanApproval(record, { decision, currentPlan, reviewer, decidedAt = new Date().toISOString() } = {}) {
  if (!record || record.format !== FORMAT || !['pending'].includes(record.status)) throw Error('Plan approval is missing or already decided.');
  if (!['approved', 'rejected'].includes(decision) || typeof reviewer !== 'string' || !reviewer.trim() || reviewer.length > 160 || typeof decidedAt !== 'string' || decidedAt.length > 40) throw Error('Plan decision requires an explicit reviewer and timestamp.');
  const digest = digestPlan(currentPlan);
  if (digest !== record.planDigest) return { ...record, status: 'stale', decidedAt, reviewer: reviewer.trim(), note: 'The reviewed plan changed; create a new approval before Build.' };
  return { ...record, status: decision, decidedAt, reviewer: reviewer.trim(), note: 'Plan approval does not grant or widen workspace permissions.' };
}
function assertPlanRunnable(record, { sessionId, currentPlan, requestedPermissions } = {}) {
  if (!record || record.format !== FORMAT || record.status !== 'approved') throw Error('An approved plan is required before Build.');
  if (record.sessionId !== sessionId || digestPlan(currentPlan) !== record.planDigest) throw Error('The plan approval is stale or belongs to another session.');
  const requested = permissions(requestedPermissions), ceiling = permissions(record.permissionCeiling);
  if (requested.edits && !ceiling.edits || requested.commands && !ceiling.commands) throw Error('Plan approval cannot grant permissions beyond the host-approved ceiling.');
  return { format: FORMAT, approvalId: record.approvalId, sessionId, planDigest: record.planDigest, permissions: requested, note: 'Permission checks remain enforced by the host for every operation.' };
}

module.exports = { FORMAT, digestPlan, createPlanApproval, decidePlanApproval, assertPlanRunnable };
