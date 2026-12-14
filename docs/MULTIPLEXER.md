# Agent Multiplexer concepts

The Agent Multiplexer organizes work across projects, tasks, and agents. A
project is an opened workspace folder with a task board; tasks may have prepared
worktrees. This page explains how the terms fit together.

![Diagram showing Kanban, Queue, and Flow over shared task records; tasks connect to agents, local Git worktrees, run attempts, verification, review, chat history, Evals suites, agent pods, and Agent Trails. Ready worktrees can sync regular-file revisions and task runtime/session state to task-derived database partitions, while Git refs, index, commits, and checkout stay local. Task discussion remains separate from agent chat, and integration is explicit.](../assets/MULTIPLEXER.drawio.svg)

## Concepts

- **Fleet** is the cross-project overview tab. It summarizes task activity across open project boards and can be filtered by status, owner, or search.
- **Attention needed** is a separate, unfiltered cross-project inbox for every task waiting on a user answer, review, or decision. Items deferred in Fleet remain visible here.
- **Project** is a workspace folder selected in VS Code. Its board and task configuration are scoped to that folder.
- **Worktree** is a Git working directory and branch prepared for a task. Git refs, index, commits and the checkout stay local. When database persistence is selected, regular task files and runtime/session state synchronize through a separate task-derived database partition; this does not create a portable Git checkout or an operating-system security boundary. Sync conflicts require review.
- **Task** is a unit of work on a project's board. It carries a goal, status, permissions, optional agent assignment, prerequisites, and possibly a saved agent session.
- **Kanban** groups all non-archived project tasks by lifecycle status or owner. Lanes scroll with the page so task cards are not hidden in short nested scroll areas; active filters expose shown and total counts.
- **Queue** presents task records in a top-to-bottom order and provides direct task editing. Running the queue respects task prerequisites and configured review gates.
- **Flow** shows task prerequisites as a graph. Edges represent dependency relationships; the flow uses the same tasks as Kanban and Queue.
- **Verification and review** attach check receipts and optional human approval to a run attempt. Approval may unblock dependent tasks, but it does not merge worktree changes or start the next task by itself.
- **Integration** is separate from task completion. Review and explicitly merge or apply worktree changes when they are ready; a completed task does not imply that its changes are in the base workspace.
- **Evals** stores reusable suites of task prompts and declared checks. Launching a suite creates ordinary case tasks, each with a distinct worktree from a pinned commit; Evals groups their run and verification results.
- **Agent pods** group configured agent roles inside a portable fleet definition. A task may delegate to roles assigned to a pod; pod membership does not grant tools, permissions, or shared file merging.
- **Agent Trail** is an exportable ordered chain of bounded run metadata. Hash verification can detect chain changes, but a trail is not the full chat history, a signature, or proof that an event is true.

## Relationships

Fleet and Attention needed are cross-project tabs. Each project owns a task
board. The board can be viewed as Kanban lanes, an ordered Queue, or a dependency
Flow. These views show the same task records. A task may have an agent
assignment, a prepared worktree, and multiple run attempts. An attempt records
the executor and session it used; resuming can reuse the same session and
continue its ordered chat and tool-event history. The chat panel displays that
session history. Task comments, answers, and handoffs belong to task discussion
and remain separate from agent chat. Prerequisites connect tasks into a flow
and constrain queue execution. Evals suites produce ordinary case tasks and
worktrees. Agent pods organize roles used by delegated runs; the resulting run
events can be exported as a separate Agent Trail. Verification receipts and
review decisions are tied to attempts; integration into the base workspace is
a later, explicit action.

See the [logical entity model](ENTITY-MODEL.md) for the relationships among a
project workspace, its board and tasks, run attempts, sessions, verification
results and task worktrees.
