export type PlanPermissions = { edits: boolean; commands: boolean };
export type PlanApproval = {
  format: 'codingagentlib/plan-approval/v1'; approvalId: string; sessionId: string;
  planDigest: string; permissionCeiling: PlanPermissions;
  status: 'pending' | 'approved' | 'rejected' | 'stale'; createdAt: string;
  decidedAt?: string; reviewer?: string; note?: string;
};
export function digestPlan(plan: unknown): string;
export function createPlanApproval(options: { sessionId: string; plan: unknown; permissionCeiling: PlanPermissions; approvalId?: string; createdAt?: string }): PlanApproval;
export function decidePlanApproval(record: PlanApproval, options: { decision: 'approved' | 'rejected'; currentPlan: unknown; reviewer: string; decidedAt?: string }): PlanApproval;
export function assertPlanRunnable(record: PlanApproval, options: { sessionId: string; currentPlan: unknown; requestedPermissions: PlanPermissions }): { format: string; approvalId: string; sessionId: string; planDigest: string; permissions: PlanPermissions; note: string };
