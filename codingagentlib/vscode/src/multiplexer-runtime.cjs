'use strict';

const Worktrees = require('./task-worktrees.cjs');

async function runTaskInWorkspace(task, { workspaceRoot, vscode, run, resume = false, worktrees = Worktrees }) {
  if (!task || !workspaceRoot || typeof run !== 'function') throw Error('Task runner requires a task, base workspace and run callback.');
  if (task.worktree && task.worktree.status !== 'ready') throw Error('This task worktree is ' + task.worktree.status + '. Prepare a new task worktree before running it again.');
  let runRoot = workspaceRoot;
  if (task.worktree?.status === 'ready') {
    const inspection = await worktrees.inspect(workspaceRoot, task.id, task.worktree);
    if (inspection.branch !== task.worktree.branch) throw Error('Task worktree branch changed; inspect it before running.');
    if (inspection.dirty && resume) throw Error('Task worktree has uncommitted changes. Review and save them before resuming the saved session.');
    runRoot = worktrees.worktreePath(workspaceRoot, task.id);
  }
  const uri = runRoot === workspaceRoot ? (vscode.workspace.workspaceFolders || []).find(item => item.uri?.scheme === 'file' && item.uri.fsPath === workspaceRoot)?.uri || vscode.Uri.file(workspaceRoot) : vscode.Uri.file(runRoot);
  const outcome = await run({ workspaceRoot: runRoot, workspaceUri: uri });
  return { ...outcome, sessionWorkspaceRoot: runRoot };
}

module.exports = { runTaskInWorkspace };
