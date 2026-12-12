# Agent Multiplexer concepts

The Agent Multiplexer organizes work across projects, tasks, and agents. This page describes how its terms fit together; a project is a workspace folder that owns a task board and its prepared worktrees.

![Agent Multiplexer relationships](../assets/MULTIPLEXER.drawio.svg)

## Concepts

- **Fleet** is the cross-project overview tab. It summarizes task activity across open project boards and can be filtered by status, owner, or search.
- **Attention needed** is a separate, unfiltered cross-project inbox for every task waiting on a user answer, review, or decision. Items deferred in Fleet remain visible here.
- **Project** is a workspace folder selected in VS Code. Its board and task configuration are scoped to that folder.
- **Worktree** is an isolated Git working directory and branch prepared for a task. It lets task work happen separately from the project checkout; it is not an operating-system security boundary.
- **Task** is a unit of work on a project's board. It carries a goal, status, permissions, optional agent assignment, prerequisites, and possibly a saved agent session.
- **Kanban** groups all non-archived project tasks by lifecycle status or owner. Lanes scroll with the page so task cards are not hidden in short nested scroll areas; active filters expose shown and total counts.
- **Queue** presents task records in a top-to-bottom order and provides direct task editing. Running the queue respects task prerequisites and configured review gates.
- **Flow** shows task prerequisites as a graph. Edges represent dependency relationships; the flow uses the same tasks as Kanban and Queue.

## Relationships

Fleet and Attention needed are cross-project tabs. Each project owns a task board. The board can be viewed as Kanban lanes, an ordered Queue, or a dependency Flow. Tasks may point to prepared worktrees and saved agent sessions. Prerequisites connect tasks into a flow and constrain queue execution. Kanban, Queue, and Flow are alternate ways to inspect and edit the same project tasks, not separate copies.
