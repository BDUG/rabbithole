# Project and task entity model

This is the logical model behind RabbitHole's Agent Multiplexer. It explains
how a project, its board, tasks, runs and worktrees relate. It is a concept map,
not a database table design: the shared store currently keeps the task array
inside a revisioned board record, and several of the entities below are values
inside a task rather than separate records.

## Conceptual illustration

![Diagram showing Kanban, Queue, and Flow over shared task records; tasks connect to agents, local Git worktrees, run attempts, verification, review, chat history, Evals suites, agent pods, and Agent Trails. Ready worktrees can sync regular-file revisions and task runtime/session state to task-derived database partitions, while Git refs, index, commits, and checkout stay local. Task discussion remains separate from agent chat, and integration is explicit.](../assets/MULTIPLEXER.drawio.svg)

The diagram follows one task from its board into execution and history. The
entity map below shows the task, attempt, session, worktree, and verification
relationships in more detail.

```mermaid
erDiagram
  PROJECT_WORKSPACE ||--|| TASK_BOARD : owns
  PROJECT_WORKSPACE ||--o| AGENT_PROFILE : activates
  PROJECT_WORKSPACE ||--o| GIT_REPOSITORY : may_resolve_to
  TASK_BOARD ||--o{ TASK : contains
  TASK ||--o{ TASK_DEPENDENCY : has
  TASK ||--o{ TASK_DEPENDENCY : prerequisite_for
  TASK ||--o| WORKTREE : current_worktree
  GIT_REPOSITORY ||--o{ WORKTREE : roots
  WORKTREE ||--o| TASK_FILE_PARTITION : syncs_regular_files_to
  WORKTREE ||--o| LOCAL_GIT_STATE : keeps_git_state_in
  TASK_FILE_PARTITION }o--|| SHARED_DATABASE : stored_in
  TASK ||--o{ TASK_RUNTIME_PARTITION : may_sync_runtime_with
  TASK_RUNTIME_PARTITION }o--|| SHARED_DATABASE : stored_in
  AGENT_SESSION ||--o| TASK_RUNTIME_PARTITION : persisted_in
  AGENT_PROFILE ||--o{ WORKTREE : selects_persistence_for
  RUN_ATTEMPT }o--o| WORKTREE : executes_in
  WORKTREE ||--o{ WORKTREE_CHANGE : produces
  WORKTREE_CHANGE }o--|| TASK_FILE_PARTITION : committed_to_before_refresh
  WORKTREE_CHANGE }o--|| LOCAL_GIT_STATE : adopted_into_after_commit
  TASK ||--o{ RUN_ATTEMPT : records
  AGENT_SESSION o|--o{ RUN_ATTEMPT : can_be_resumed_by
  TASK ||--o{ VERIFICATION_CHECK : tracks

  PROJECT_WORKSPACE {
    string workspaceId "stable opaque identity"
    string folder "host-local location"
  }
  TASK_BOARD {
    string revision "board snapshot"
    string layout "task positions and view state"
  }
  TASK {
    string taskId
    string title
    string goal
    string status
    string dependsOn "prerequisite task IDs"
    string sessionId "current resumable session reference"
  }
  TASK_DEPENDENCY {
    string taskId
    string prerequisiteTaskId
  }
  GIT_REPOSITORY {
    string root "resolved by the host"
  }
  WORKTREE {
    string branch
    string baseCommit
    string status
    string path "local path when available"
    string persistence "inherit, local or database"
  }
  TASK_FILE_PARTITION {
    string workspaceId "stable task-derived partition"
    string fileRevisions "regular-file content and revisions"
    string conflicts "retained for review"
  }
  TASK_RUNTIME_PARTITION {
    string runtimeState "task runtime and session mirrors"
    string persistence "inherit, local or database"
  }
  LOCAL_GIT_STATE {
    string refs
    string index
    string commits
    string directory "local checkout"
  }
  SHARED_DATABASE {
    string tenantId
    string workspaceId
    string recordFamily "workspace_record"
  }
  WORKTREE_CHANGE {
    string changeSet "verified bounded file updates"
    string source "native tools, CLI, adoption or merge"
    string status "committed, pending or conflict"
  }
  RUN_ATTEMPT {
    string attemptId
    string status
    string executor
    string startedAt
    string reviewDecision
    string sessionId
  }
  AGENT_SESSION {
    string sessionId
    string snapshotRevision
  }
  AGENT_PROFILE {
    string format
  }
  VERIFICATION_CHECK {
    string name
    string status
    string callId
    string capturedAt
  }
```

## How to read the model

- **Project workspace** means the folder or workspace the host has opened. The
  shared-store `workspaceId` is a stable opaque identifier; it is not the folder
  path. A host may resolve the workspace to a Git repository. That association
  comes from the host and is not a portable repository record.
- **Task board** is the project's collection of tasks and their board layout.
  Kanban, Queue and Flow are views over the same tasks, not separate entities.
  Fleet and Attention needed are cross-project views over task boards.
- **Task** holds the work goal, lifecycle status, permissions, optional agent
  and model selection, prerequisites, verification configuration and task
  discussion. The host resolves an optional `agentId` against the agent
  resources available to it when launching a run. The assignment is
  configuration; saving or assigning a task does not start an agent.
  Dependencies point to other tasks on the same board, and the board validator
  rejects missing prerequisites and cycles.
- **Run attempt** is one execution of a task. A task can have several attempts;
  its active attempt ID points into its attempt history. Review decisions and
  run details such as executor, model, branch and base commit are recorded with
  the attempt. Attempts can reuse a saved agent session when resuming.
- **Agent session** contains the conversation and tool-event history. A task's
  current `sessionId` identifies the session available to resume; an attempt's
  `sessionId` records the session it used. One resumed session can therefore be
  associated with more than one attempt.
- **Chat and history** are the user interface and ordered events for an agent
  session. The session history includes model/user messages and tool activity;
  the chat panel displays that history, while conversation search can inspect it
  without resuming the session. Task discussion (comments, answers, and
  handoffs) is stored on the task and is separate from the agent session.
- **Agent / executor** is selected by the task configuration and recorded on
  each run attempt. The host resolves a built-in workspace agent or configured
  executor when the run starts. The task's agent assignment does not create an
  independent runtime or grant permissions.
- **Worktree** is an optional task-level Git checkout and branch, with a base
  commit and lifecycle status. It belongs to the task, not to an individual
  attempt; repeated attempts can use the same prepared worktree. Git refs,
  index data, commits and the actual worktree directory stay local. A recorded
  path is a machine-local location. Built-in task attempts run with the prepared
  worktree as their working directory. A Git worktree is not an operating-system
  security boundary.
- **Task file partition** is an optional database mirror for regular files in a
  task worktree. It uses a stable task-derived workspace ID, separate from the
  base workspace's file namespace. Native file-tool edits and staged CLI
  changes can be synchronized as bounded, verified change sets. Selected-hunk
  adoption and task-branch merges commit file changes to the shared partition
  before updating the local base Git index or refs. Failed or conflicting
  changes are retained for recovery or review. This stores shared file content,
  not a portable Git checkout: refs, index, commits and the worktree directory
  remain local.
- **Task runtime partition** is the optional database mirror for task runtime
  and session state. The Agent Profile selects `inherit`, `local` or `database`
  persistence; database mode requires a configured shared database. The board's
  own storage choice is independent. A database mirror does not make the task
  runnable on another machine because the Git worktree and commit history stay
  local.
- **Worktree change** is a regular-file update staged from built-in tools, a
  CLI run, hunk adoption or branch merge. Shared changes are committed and
  verified before refreshing the task worktree or moving local Git state.
  Arbitrary terminal or external process writes are not database-authoritative;
  staged CLI execution captures changes through a temporary worktree, but is
  not an operating-system sandbox.
- **Verification checks** describe the latest captured check results on a task.
  The task's verification-run attempt ID identifies which attempt those results
  concern. A review decision is stored on the attempt it reviews.
- **Agent profile** is an optional portable configuration selected for a
  workspace. It supplies ontology and workflow guidance and optional defaults;
  it is not an executable workflow or a grant of permissions.

## Storage and identity boundaries

In the shared database, tenant and workspace IDs partition records. The
`multiplexer_board` record contains the revisioned task array and layout;
`agent_session` records refer to session event pages; workspace files and their
revisions use separate record families. Tasks store session IDs rather than
embedding the full session transcript in the board.

When task worktree files use database storage, they are synchronized under a
derived task workspace partition. This stores regular file content separately
from the board and session records. Git metadata, refs, index data and commits
remain local. A task can also use local persistence; that choice does not
change the project board's storage setting.

For detailed storage behavior, see the
[shared workspace store specification](../specs/REMOTE-WORKSPACE-STORE-SPEC.md),
the [Agent Profile specification](../specs/AGENT-PROFILE-SPEC.md), and the
[Multiplexer guide](MULTIPLEXER.md).

## Related run artifacts

- An **Evals suite** stores case prompts and declared checks. Launching it
  creates ordinary task records; each case uses a separate worktree from the
  suite's pinned base commit and goes through the normal task runner. A pass
  requires task completion and current passing receipts for every declared
  check.
- An **Agent fleet** groups roles into pods for delegated runs. Pod membership
  organizes role assignments but does not grant capabilities or merge results.
- An **Agent Trail** is a bounded metadata export of run events with an ordered
  hash chain. It is separate from full agent chat history; verification can
  detect chain changes but does not prove event truth or provide a signature.
