# Agentic evaluations for the VS Code Multiplexer

## Purpose

Add a first-class **Evals** workspace view beside the task board. An evaluation
suite is a reusable collection of agent prompts and deterministic checks. A run
creates one ordinary Multiplexer task per case, then uses the existing task
runner, prepared Git worktrees, permission prompts, verification receipts and
saved sessions. The Evals view groups and compares those attempts without
turning a task's own completion claim into a score.

The existing [`evaluations/coding-agent`](../evaluations/coding-agent/README.md)
real-model harness remains a separate fixed-suite command-line evaluation. The
editor feature is for workspace-authored suites and does not replace that
harness or claim general model capability.

## Data model and persistence

- A suite has a stable ID, bounded name/description, ordered cases, and an
  explicit built-in agent/provider/model selection.
- A case has a stable ID, title, prompt, and one or more exact verification
  commands. Each command uses the existing literal executable/argument/cwd
  contract and must pass through the normal approved task verification path.
- A run snapshots the suite and case inputs, records a unique run ID, source
  commit, task IDs and task attempt IDs. Editing a suite never changes an
  existing run.
- Suites and run references are stored in the workspace-local
  `.codingagentlib/multiplexer/evals-v1.json` file with owner-only permissions,
  bounded size/counts, symlink checks, hash-guarded writes and atomic rename.
  If shared workspace storage is active, use a separate revisioned
  `multiplexer_evaluations` record with compare-and-swap behavior. Concurrent
  edits fail visibly and retain both revisions. Local suites are not silently
  imported into shared storage.
- Suite export contains only suite definitions; it excludes task transcripts,
  task results, credentials, worktree paths, and run history. The current
  ConfigManager inventory covers the eval file for backup/restore.

## Execution and scoring

- A run starts only from an explicit Evals action. Import, loading, switching
  workspace, refresh and report rendering never run a model or command.
- Before creating case worktrees, the host shows one confirmation naming the
  suite, case count, checked-out base commit and that uncommitted workspace
  changes are excluded. Each case gets a distinct worktree from that base.
- Cases run sequentially through normal Multiplexer task approvals and
  permissions. Evals cannot enable edits, commands, tools, auto-approval or
  external CLI access by themselves. Executable verification commands remain
  subject to the workspace allowlist and task run approval.
- A case is **passed** only when its task completes and every declared check
  has a current `passed` native receipt bound to the current tracked inputs and
  that task attempt. A failed, stale, unavailable, missing or incomplete check
  never passes. Human review, agent summaries and task labels are not graders.
- Runs report per-case pass/fail/incomplete states, completion rate, task
  attempts, available model/token/time usage, and source commit. Missing usage
  stays unavailable. No cost is inferred.
- Stop, pause, provider failure, extension shutdown, missing tasks, stale
  receipts and concurrent board changes remain explicit incomplete states.
  Resume/retry starts a new recorded attempt; the previous result is retained.
- Worktree changes remain ordinary task changes and require the existing review
  and integration actions. Completing an eval does not merge or apply them to
  the workspace.

## UI and accessibility

- The Evals tab is a sibling of Board, Fleet and Attention in the Agent
  Multiplexer and works with its existing workspace selection.
- Users can create, edit, duplicate, delete and export suites, inspect cases and
  run history, launch a suite, inspect case task/session details and compare
  run scores. Empty, loading, validation, conflict, unavailable and partial-run
  states are visible and actionable.
- The view supports keyboard operation, theme colors, screen-reader labels and
  narrow webview widths. All rendered user/model data is inserted as text, not
  executable markup.

## Acceptance

- Existing board data and task behavior remain compatible.
- Suite and case validation rejects duplicate IDs, empty prompts, missing
  graders, unsafe paths/arguments, oversized values and excessive entry counts.
- Storage rejects symlinks, non-regular files, oversized/corrupt data, stale
  revisions and concurrent writers without discarding existing data.
- Every run uses a recorded common base commit and distinct case worktrees;
  normal task permission and verification rules remain in force.
- Scoring uses only current receipts tied to the current task attempt and source
  inputs. A task saying it succeeded or a check being absent cannot pass.
- Reopened VS Code can display prior suites/runs, report interrupted tasks
  accurately, and avoid automatic continuation.
- Suite export/import is bounded and inert; it never includes secrets, task
  history, arbitrary filesystem paths or command launch configuration.
- Documentation, source index, ConfigManager archive inventory, deterministic
  model/storage tests, task-run integration coverage and installed VS Code
  behavior are updated and accurately reported.
