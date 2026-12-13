export type PlannedTask = {
  id: string;
  title: string;
  status: 'pending' | 'in_progress' | 'done' | 'blocked';
  dependsOn?: string[];
};

export function validate(tasks: PlannedTask[]): PlannedTask[];
export function analyze(tasks?: PlannedTask[]): {
  version: 'suite-task-graph/v1';
  tasks: PlannedTask[];
  ready: string[];
  waiting: Array<{ id: string; blockedBy: string[]; explicitlyBlocked: boolean }>;
  note: string;
};
export function actionIssue(
  tasks?: PlannedTask[],
  action?: { taskId?: string }
): string | null;
