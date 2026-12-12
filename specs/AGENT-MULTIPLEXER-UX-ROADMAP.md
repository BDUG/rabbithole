# Agent Multiplexer UX and capability roadmap

## Active implementation ledger

Failed Kanban cards now show the failure message and an immediate Retry or
Resume action beside the task controls. Tasks without a saved session start a
fresh run; saved built-in sessions resume. The action keeps the normal launch
approval and readiness checks, and its description now distinguishes a fresh
session from resuming one.

Failed built-in tasks also offer **Let agent try to resolve**. After explicit
confirmation, the agent receives the latest failure and bounded run output,
then gets up to three corrective attempts. A fresh session is used if the
failed run had no saved session; later attempts continue that session. Recovery
stops on completion, review, a question, cancellation, or a blocker. Task edit
permissions, run approval, and tool/command approvals remain in effect. The
Kanban card shows attempt progress and a Stop recovery control. Host regression
tests cover the three-attempt cap and failure context; the production-webview
browser check covers the action, progress state and stop control. Installed
editor behavior remains unqualified.
Observed verification: `node --test
codingagentlib/vscode/test/multiplexer-view.test.cjs` (70/70 passed), the
rendered Chromium check in `codingagentlib/vscode/test/multiplexer-browser.cjs`
(passed with cached Playwright Chromium), JavaScript syntax checks for the
host, webview and both test files, and `git diff --check` for the changed files
all passed.

The header permission controls now use one exclusive target selector: Global,
Workspace, Selected task, or New task. The Allow edits, Commands and tools, and
Auto-approve controls edit that target. Workspace and New task values can
inherit field by field; selected tasks can inherit run auto-approval. Defaults
are persisted at the appropriate VS Code memento scope and copied into new
drafts created from the quick task form, task editor, team planner, MCP task
board, and agent delegation paths. Templates retain their explicit settings.
The full Multiplexer view suite passed (60 tests), and the rendered Chromium
interaction check passed. Installed-editor behavior remains unqualified.

Paused, failed and interrupted built-in tasks with saved sessions now expose a
**Resolution dialog** action in task-card views. The temporary multi-turn chat
uses the task's configured model and bounded saved-session context without
tools or board/session writes. The user can explicitly resume with the latest
reply under the task's configured run-approval setting. Messages are not persisted, and
web-only providers are unsupported. Source implementation is present; dialog
and installed-editor behavior remain unqualified.

Kanban lanes now expose resize dividers with pointer dragging and keyboard
width controls. Widths persist per workspace and lane in webview state, and
double-clicking a divider restores the responsive default. Rendered resize
interaction remains unqualified.

When grouped by agent, the Kanban Lost tasks lane now uses “Outside this view”
instead of suggesting it also contains unknown lifecycle statuses. Those
statuses remain visible in their owner lanes in agent grouping.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered lane naming remains unqualified.

The Kanban Lost tasks lane now describes different contents by grouping mode:
status grouping may include unknown lifecycle states, while agent grouping only
collects tasks hidden by active filters. Its empty state follows the same
distinction.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered grouping behavior remains unqualified.

Agent-grouped Kanban no longer shows a per-agent workload strip in the Lost
tasks lane, whose cards can span multiple owners and fall outside current
filters. Per-agent workload totals remain on owner lanes.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered lane layout remains unqualified.

Kanban lane expand/collapse buttons now expose the lane guidance as their
accessible description as well as naming the action and current shown/total
count. This gives keyboard users the lane context when focusing its toggle.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Screen-reader announcement behavior remains unqualified.

In agent-grouped Kanban, the Lost tasks lane now has its own accessible
description and tooltip rather than claiming that tasks are assigned to it.
The text explains that the lane contains tasks hidden by filters or with an
unrecognized lifecycle state.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered description behavior remains unqualified.

The Kanban Lost tasks lane now keeps its own empty-state wording when lanes
are grouped by agent, rather than inheriting the agent-lane message.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered lost-lane behavior remains unqualified.

In Kanban's agent-grouped view, empty lanes now distinguish agents with no
assigned tasks from agents whose tasks are all hidden by the current filters.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered empty-lane behavior remains unqualified.

Kanban and task-list recovery-suggestion buttons now expose `aria-busy` while
the model drafts a follow-up, announce that the task resumes only after the
user accepts it, and restore their original accessible name and description
when the request settles.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Screen-reader announcement behavior remains unqualified.

Manually completed Kanban cards now mention in their accessible description
that the “More details” disclosure contains the saved completion note, so the
note's location is available without relying on a tooltip.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Screen-reader announcement behavior remains unqualified.

Completed-task empty states, agent-roster completion shortcuts and history
summaries now use “Completed” wording that includes manual completion. Their
descriptions leave agent-run provenance and worktree integration to the task
card, where those states are shown separately.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered empty-state and roster behavior remain unqualified.

The draft-only Kanban banner's dynamic queue help now says that tasks with
unmet prerequisites or incomplete worktree/setup checks wait until ready. This
keeps “Queue and run” from implying that every queued task will start
immediately.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered queue-help behavior remains unqualified.

Kanban's draft-only onboarding banner now says “Your drafts are ready when you
are” instead of assuming the user is new. The banner is also shown on existing
boards whose active tasks are all still drafts.
Observed verification: source inspection, `node --check
codingagentlib/vscode/src/multiplexer-view.cjs`, and `git diff --check` passed.
Rendered banner context remains unqualified.

Manually completed Kanban tasks now show the saved completion note inside
“More details,” and that disclosure names the note. This keeps notes up to the
4,000-byte host limit available without expanding every completed card; the
status tooltip directs users to the disclosure.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered disclosure behavior remains unqualified.

Completed Kanban tasks now distinguish agent-run completion from manual
completion. A manually completed card is labeled “Marked done manually” and
exposes its saved completion note in More details; its tooltip also points to
any worktree integration state. Shared completed lanes, filters, workload
counts and queue flow use the neutral “Completed” label because both paths
reach that state.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered card and roster behavior remains unqualified.

Kanban's “To schedule or run” filter help now says that queued and scheduled
tasks remain subject to prerequisite and worktree/setup checks, matching the
readiness rules shown elsewhere on the board.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered tooltip behavior remains unqualified.

Kanban dependency badges now wrap long prerequisite counts within the card
width, keeping the complete waiting or blocked state visible on narrow lanes.
Observed verification: source inspection and `git diff --check` passed.
Rendered wrapping remains unqualified.

Kanban dependency badges now distinguish the number of blocked prerequisites
from the total unresolved prerequisites. When only part of a task's dependency
set is blocked, the visible badge and accessible name report that split instead
of implying every prerequisite is blocked.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered mixed-dependency badge behavior remains unqualified.

Kanban prerequisite badges now classify archived unresolved prerequisites as
blocked, since archived tasks cannot be run to satisfy the dependency. The
badge's accessible description already names each prerequisite and its archived
state, so the visible blocked state now matches that detail.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered dependency badge behavior remains unqualified.

Completed-task Kanban tooltips now point to worktree integration state only
when a worktree exists. Tasks without a worktree simply report that the agent
run completed, avoiding a reference to an integration note that is not shown.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered tooltip behavior remains unqualified.

The Kanban search landmark now has the accessible name “Find and filter
Kanban tasks,” distinguishing it from Fleet and task-list search regions during
screen-reader landmark navigation.
Observed verification: source inspection, `node --check
codingagentlib/vscode/src/multiplexer-view.cjs`, and `git diff --check` passed.
Rendered landmark navigation remains unqualified.

Kanban result-count announcements now update the live region only when the
accessible board summary changes. The existing short delay still coalesces
rapid filter changes, and a pending announcement is cancelled if the view
changes again before it is announced.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Screen-reader announcement behavior remains unqualified.

Kanban task detail disclosures summarize prerequisite, dependent-task, attempt
and verification-check counts plus worktree integration state. Comment counts
appear in the separate Discussion disclosure, matching where the comments
open. This makes each disclosure's contents easier to predict.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered summary wrapping remains unqualified.

Kanban empty states with active tasks hidden by filters or a saved view now
offer an explicit recovery action. Resetting a saved view says that all active
tasks will be shown and announces that result; a search-only empty state still
offers to clear just the search while preserving the other filters.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered empty-state behavior remains unqualified.

Archived-only Kanban states now clarify that archived tasks are excluded from
active work surfaces and that the next available action is creating a new task
draft. This copy reflects the current UI, which has no archive restore view.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered empty-state behavior remains unqualified.

## Product aim

Make the VS Code Agent Multiplexer the clearest local-first place to direct a
human and a changing group of coding agents across projects. A user should be
able to answer three questions at a glance:

1. What needs my attention now?
2. Which agent owns each piece of work, and what is it doing?
3. What is the safest useful next action?

“World-leading” is a product direction, not a qualification claim. The active
implementation ledger in
[`AGENT-MULTIPLEXER-TRACKER-SYNC-SPEC.md`](AGENT-MULTIPLEXER-TRACKER-SYNC-SPEC.md)
remains authoritative for code and verification evidence. This roadmap records
the intended experience, missing capabilities and acceptance gates.

## Product principles

- **One inbox before many controls.** Put questions, result reviews, uncertain
  handoffs, failed runs, overdue work and interrupted tasks in a prioritized
  human attention view. Explain why an item is here and give it an immediate,
  safe next action.
- **Identity follows the work.** Give humans, named agents, workspace-default
  agents and external CLI agents stable names, avatars and role descriptions in
  the roster, board, handoffs, activity and review surfaces. Show relationships
  only when the configured role data supports them.
- **A board is a view of execution.** Keep lifecycle state tied to the saved
  execution model. Make queue, run, answer, review, retry, resume and integration
  actions explicit; do not make a visual card movement imply work has started.
- **Make collaboration inspectable.** Keep task goals, dependencies, handoff
  sender/recipient, result, verification and worktree changes together. Label
  agent output as untrusted input and preserve its provenance.
- **Progressive disclosure.** Keep capture and common next actions visible;
  put filters, saved views, policy and execution detail behind clear, searchable
  controls. Preserve keyboard access, narrow-window layouts and theme contrast.
- **Local-first and permission-aware.** Keep the workspace board portable and
  usable without an account. Do not silently run an agent, grant a tool, merge a
  branch, send data to a service or widen a process boundary.

## Reference-derived capability map

References inform interaction patterns; they are not claims of feature parity
or requests to copy another product's architecture.

| Reference | Useful pattern | Multiplexer direction |
| --- | --- | --- |
| Linear | Saved, shareable views; flexible grouping and display options | Keep fast filters and named views, then improve view naming, discoverability, and consistency across Fleet and Kanban. [Custom views](https://linear.app/docs/custom-views), [board layout](https://linear.app/docs/board-layout) |
| ClickUp | Cross-project task views, assignee workload, subgrouping | Grow Fleet into an actionable cross-project inbox and make agent workload/capacity legible without adding empty lanes or noisy dashboards. [Product features](https://clickup.com/features), [Board view](https://help.clickup.com/hc/en-us/articles/40674788220311-Set-up-a-Kanban-board-for-task-tracking) |
| Vibe Kanban | Parallel coding work in isolated Git worktrees, followed by review and integration | Tighten the card-to-worktree-to-diff review journey while keeping explicit approval and truthful integration status. [Getting started](https://github.com/BloopAI/vibe-kanban/blob/main/docs/getting-started.mdx) |
| Paperclip | Persistent agent identity, role hierarchy, task ownership, governance | Make agent identity consistent and add a compact roster/relationship view only where role configuration exists; expose usage and policy without implying verified provider cost. [Agent guide](https://github.com/paperclipai/paperclip-docs/blob/main/docs/guides/org/agents.md), [org structure](https://github.com/paperclipai/paperclip-docs/blob/main/docs/guides/org/org-structure.md) |
| HyperTask | Agents can work with the same board through MCP and leave visible, attributed changes | Design a scoped, auditable tool surface for external MCP agents to read and propose/update task work without bypassing workspace permissions or human approval. HyperTask's comparison is published by HyperTask, so use it as a workflow reference rather than an independent ranking. [Comparison](https://hypertask.ai/blog/best-kanban-tool-for-mcp/) |

## Delivery plan

### P0 — Make the current experience trustworthy

**Already implemented in source; not yet qualified end to end:** local Kanban
and Flow views; single-task capture and editable outcome-derived title; agent
avatars; status and agent grouping; filters and saved views; Fleet attention;
task handoffs; review gates; queue status; worktree inspection and integration
actions. The implementation ledger lists each slice and its evidence boundary.

**Complete before calling the interface release-ready:**

- Exercise the shipped `multiplexer-view.cjs` markup and production client script
  in a real browser harness; replace stale fixture markup rather than testing a
  shadow UI.
- Cover the complete first-use path: open empty board, create a quick draft,
  create a team plan, edit assignments/dependencies, queue, approve, run, answer
  a question, review a result, and inspect integration status.
- Cover saved-view reload, filters, agent grouping/workload totals, handoff
  attribution, collapsed lanes, keyboard-only operation, and narrow layouts.
- Run the existing host/model tests and installed VS Code editor check before
  reporting qualification. A syntax check is not browser or runtime evidence.

**Acceptance:** no webview startup errors; no task starts from opening or
planning; each displayed action corresponds to an enabled host command; state,
identity, counts and labels agree between Fleet and the project board; major
flows work with keyboard and at narrow widths.

### P1 — Make the human attention inbox the front door

- Rank questions and uncertain handoffs first, then result reviews, interrupted
  or failed work, overdue work, and ordinary activity; show a concise reason and
  next action for every row. Fleet labels the attention reason, globally ranks bounded project-board
  candidates before applying its display cap, and can filter shown work by
  project-scoped agent identity. When a task has several attention reasons, the
  card shows the primary next action and lists the other reasons too. Attention cards explain the next action; Fleet and
  Kanban disabled actions identify the running task or explain that work is active,
  including through accessible control descriptions. Fresh Fleet sessions open
  on Needs you; saved filter choices remain intact. When there are no attention
  items, a focused Show all tasks action opens the complete project workload.
  Live qualification remains open.
- Add cross-project Fleet search for task titles, outcomes, projects, owners, roles, labels, external tracker keys, attention text and recent collaboration messages. Preserve the query across webview reloads, show the filtered result count and an actionable no-match state, and keep status counts independent of the search and agent filter. A one-click Clear Fleet filters action resets status, agent and search together.
- Add up to 12 named Fleet views that save the current status filter, agent and search. Provide one-click chips with live result counts, explicit update/delete actions, webview persistence and JSON import/export without task data or filesystem paths, with secret-like text redacted. Map imported agent filters by project and display name; skip ambiguous identities.
- Add one-click filters for **Needs you**, **Review**, **Running**, **Ready**,
  **Drafts**, **Queued**, and **Overdue**, with counts and clear empty states.
  Ready remains the combined draft, queued and scheduled view; Queued groups
  queued and scheduled tasks. Drafts and Queued are now separate Fleet chips,
  included in persisted and importable named views, with independent counts and
  status-specific empty states. The default Fleet filter row keeps All, Needs
  you, Review, Running and Ready visible; Drafts, Queued, Overdue, Due soon and
  Deferred are grouped under a count-aware More filters disclosure. Its open
  state persists, and selecting a secondary filter opens the group and names
  the active filter in its summary. Keep Fleet scope and
  scan-limit omissions visible.
- Preserve the Fleet filters and opened task across webview reloads; provide a
  direct return action that restores focus to the highlighted Fleet card. The
  Fleet scroll position is now saved with a bounded value and restored after
  render. Attention items can be deferred locally for one hour, remain available
  in All and Deferred, and return to Needs you after expiry; task lifecycle is
  unchanged. Empty states now distinguish caught-up filters, agent-filter mismatch,
  an empty workspace and unreadable boards.
- Make queue ownership explicit: explain disabled actions at the point of use
  and identify which active task/queue must finish before the action returns.
  The queue controls now show the queued total and a visible live status summary
  of tasks clear of known queue blockers, waiting on prerequisites, missing a
  ready worktree, or needing setup (including setup again after teardown). The
  same summary is available through the control label, and it states that each
  run still needs approval; active queues explain that they are awaiting
  approval or the next available task. Disabled Kanban actions use that same
  waiting explanation when a queue is active with no task currently running.
  Queue readiness separates dependent tasks waiting for human review, a human
  answer, failed prerequisites, or other prerequisites; each task is counted in
  one dependency category. Individual task dependency messages also spell out
  when a prerequisite is awaiting human review or an answer.
  The host uses the same structured-input
  validation as task launch to identify queued tasks whose completed prerequisite
  outputs do not satisfy their declared input schema.

**Acceptance:** a user can resolve or deliberately defer every attention item
without searching the board; a task cannot disappear from attention until its
underlying question, review, handoff, failure, interruption or due-date condition
is actually resolved.

### P2 — Make the agent team legible

- Provide a compact roster with stable avatar, display name, configured role,
  execution type, current task count and live state. Name the active task beside
  each running agent and link each agent to its assigned tasks and recent handoffs.
  The compact state now includes Drafts and Complete counts, so owners with saved
  work but no running or waiting task are not presented as unassigned.
  Owner cards now preview up to four directly openable assigned tasks, ranked
  with human-attention items first, then lifecycle state and recent update.
  Waiting-for-answer rows offer Answer; review rows expose the saved result summary,
  Request changes for built-in sessions, and Approve result. A state-filter
  disclosure and per-owner filter shortcuts reach the complete task set.
  Paused, failed and interrupted built-in sessions also offer an explicit model
  recovery suggestion. The proposed follow-up remains editable and is sent only
  after user acceptance and the normal run approval; suggestion generation has
  no tools and does not resume a task by itself.
  Focus stays on workload filters and per-agent controls when live updates
  rebuild their lists; outgoing routes use stable message IDs and open the
  recipient task focused on its Kanban card or Flow node.
  The roster header explicitly labels running and attention totals as task
  counts, not active subagent counts or agent capacity.
- Distinguish workspace-default, named built-in and external CLI identities;
  never infer a reporting hierarchy from names. Show configured hierarchy only
  if it exists in the source configuration. External CLI display names add a
  six-character stable identity suffix to the executable basename so same-named tools
  remain distinguishable without revealing paths.
- Summarize provider-reported model calls, tokens and elapsed time by task owner when usage data exists. Label unreported or unavailable values explicitly and never turn task counts or token counts into cost or capacity estimates.
- Add workload views that distinguish running, queued/scheduled, paused for a
  human, review and finished work. Do not describe task counts as capacity
  unless estimates and a capacity model are present.
- Keep team planning reviewable and editable: rationale, ownership, stages,
  dependencies, human review gates and draft-only save are visible before any
  run. The planner can load a user-selected Markdown or text specification into
  its editable goal field; the selected content is bounded to 20,000 characters
  and still requires explicit planning and review before draft tasks are saved.
  In task editing and team-plan review, replace the Ctrl/Command-dependent
  multi-select with descriptive role checkboxes; leaving all unchecked
  continues to mean all enabled roles, and stale selected roles remain removable.

**Acceptance:** every task and handoff has an unambiguous owner/sender/recipient;
the roster shows configured descriptions and saved-task counts without implying
capacity or inventing a reporting hierarchy; editing an assignment updates
identity and workload immediately; proposed team
plans cannot launch work before explicit review, draft save and run approval.

### P3 — Give agents a shared, governed board interface

- Define a versioned task tool contract for list/search/read, draft creation,
  bounded task updates, comments/handoffs and status requests. The first native
  slice now provides receipt-backed `task_board_list`, `task_board_read` and
  conflict-checked `task_board_draft` and proposer-scoped `task_board_update`
  for the current workspace, plus attributed `task_board_comment` discussion
  entries. Comments are secret-redacted, revision-checked, idempotent for external
  MCP clients, stored separately from the acceptance-based inbox, visible in the
  task discussion and board reads, and do not start a task or inject content into
  a run. Board list summaries expose the latest comment's attributed preview and
  total, and tool guidance prompts agents to inspect the discussion before
  acting. List search covers title, goal, status, owner, labels, latest message,
  comments and pending handoff text. Board reads include bounded downstream
  task links and the five latest attempt outcomes, with explicit counts when
  results are truncated so agents can plan without mistaking partial history for a complete one.
  List and read responses identify handoff-eligible recipients and explain blocked
  recipients such as full inboxes or paused external CLI tasks; the MCP workspace
  label now follows the identity-scoped board. Plan-mode tasks stay read-only; drafts remain
  human-reviewable. `request_task_status` now creates an attributed inbox request for a
  queued, paused or failed task; explicit human acceptance and a later explicit run
  are required. Fleet and Kanban distinguish status-request attention from handoffs.
  The agent roster now separates running, queued/scheduled, paused-for-human, other
  paused, review, attention and completed counts. The header now keeps common task,
  team, review, navigation and chat actions visible while grouping interchange and
  evidence actions under a keyboard-accessible More tools disclosure. The board
  host now accepts an external agent identity for draft creation and proposer-scoped
  updates. A local `stdio` MCP adapter now provisions named identities with
  separate private credentials, scopes each credential to one open filesystem
  workspace, and exposes board list/read/draft/update plus attributed task handoffs through
  the VS Code host. Handoffs target eligible tasks on the same board, remain
  pending until human acceptance, and require a durable idempotency key. Configure and revoke commands are available. The MCP client never reads
  or writes the board file directly. External draft writes recheck board
  revision inside the serialized write queue; stale competing edits fail
  visibly and refresh the board.
  Task review now exposes saved verification check statuses,
  reasons, capture times and receipt IDs, linked to run-attempt IDs so reports from
  earlier attempts are labeled as older; freshness caveats remain explicit. Task
  details also retain the 20 most recent attempt outcomes and captured model/agent
  and worktree-base metadata, including interruption, detached-CLI reconciliation,
  and human approval/change-request decisions linked to the reviewed attempt. Task
  details and Kanban cards distinguish unintegrated, merged-with-commit, and closed
  with-branch-kept states from agent completion and human approval. The visual-flow
  export describes itself as task-design-only and the export notice enumerates the
  run, review, evidence, inbox, session and integration state it excludes.
  Kanban keeps the owner, lifecycle, outcome, attention and integration state in
  the card scan path, with attempt history, verification detail and dependency links
  in an accessible collapsed disclosure. Each historical attempt now shows its
  agent avatar and resolved display name, with explicit unavailable and external
  CLI identities when a named built-in profile cannot be resolved.
  Fleet now shows attributed handoff and status-request excerpts with accept-for-next-run
  and dismiss actions that write to the correct workspace board without starting work;
  the highest-priority inbox excerpt stays visible while additional messages are grouped
  under a keyboard-accessible disclosure. Fleet attention sorting prioritizes agent
  questions, uncertain handoffs, status requests, handoffs, result reviews, failures
  and overdue tasks in that order. Fleet cards also distinguish worktrees ready to
  integrate, merged (with a short commit when present), and closed with the branch
  kept, matching the project board without exposing local worktree paths.
- The board exposes `/` to focus task search, `N` to open Quick task, and Escape
  to close the quick-task panel; shortcuts avoid text-entry fields and preserve
  the existing Ctrl+Tab worktree/project switch.
- Active Kanban search and narrowing filters are shown as individually removable
  chips, with empty-result copy that includes the search query. This makes it
  possible to recover a crowded filter stack one choice at a time; clearing
  priority or due-date chips also synchronizes the visible selects with results.
  Clearing a chip returns keyboard focus to the next remaining chip or to search
  when the last filter is removed.
  Saved agent and label filters whose values disappear are retained as
  `Unavailable · ID/label` and yield an explicit empty result instead of silently
  broadening the view. Delegation-role filter chips name the role when enabled
  and identify it as disabled or unavailable when its configuration is stale.
  The browser and narrow-panel presentation still need qualification.
- Kanban now exposes a named board region, named lane groups and task cards
  named by their visible titles. Screen-reader behavior still needs direct
  qualification.
- Status lanes expose concise descriptions for draft, queued/scheduled, running,
  review, completed and attention states. The descriptions preserve the queue
  start and approval gates and distinguish a completed run from integration;
  direct assistive-technology behavior remains unverified.
- The horizontally scrolling board is focusable; Left/Right Arrow moves one
  lane and Home/End reaches either edge when the board region itself has focus.
  The first task card is the only additional Tab stop. Up/Down moves within its
  lane, Left/Right moves to the nearest task in an adjacent non-empty lane, and
  Enter opens the focused task without starting work. This keyboard path still
  needs direct editor verification.
- Cards needing human action display the same prioritized attention reason as
  Fleet, making the required next decision visible in the project board scan.
  Visual density and live consistency still need verification.
- Pending Kanban handoffs and status requests identify the human decision and
  state that acceptance does not start the recipient task. Uncertain delivery
  asks the user to confirm before retrying and preserves the later run-approval
  gate.
- Review cards with verification reports show a compact pass/fail count and
  whether it belongs to the latest attempt before the reviewer opens the card;
  detailed receipts remain in task details. Report status is labeled as reported,
  not treated as independent proof. Stale, missing and unavailable checks are
  named in the visible summary instead of being omitted from the pass/fail count.
- Failed, interrupted and cancelled cards surface a distinct latest-attempt
  summary when it adds information beyond the last-message field; the full
  attempt history remains in the collapsed details.
- The Kanban result-approval action states how many dependent tasks become
  eligible and makes clear that approval does not start them; the same guidance
  is exposed to assistive technology.
- The review feedback action explains that feedback is recorded as a
  changes-requested decision and that continuing the saved session still waits
  for normal run approval.
- Contextual card-opening actions use accessible names that match their visible
  labels, including handoff and status-request review.
- Worktree integration labels include the branch name for ready and closed
  worktrees and the recorded short commit for merged work, without exposing local
  paths.
- Cards distinguish an active human result review from a configured review gate
  on work that has not completed; completed and cancelled tasks no longer imply
  that a reviewer is currently waiting.
- Built-in multi-agent Kanban and Fleet cards show stable avatars for configured
  delegated roles as well as the primary owner and human reviewer; Fleet resolves
  role names against each project's own configuration, and disabled saved roles
  remain visible as unavailable. The Kanban owner row and role stack can wrap in
  narrow cards so the identity labels do not force horizontal overflow. This
  source behavior still needs live configuration and responsive-layout
  qualification.
- The Agent team disclosure has a separate delegation-role roster with stable
  avatars, enabled state and task-configuration counts; it explicitly avoids
  presenting these counts as active subagent execution.
- Each role can open an exact saved-task filter. It composes with other board
  filters, appears as a removable chip, persists across webview reloads, and is
  supported by named and portable saved views.
- Applying that role filter announces the task count and focuses its clear chip,
  preserving a direct keyboard path after the roster rerenders.
- Board search also matches delegated-role names and IDs, with the search
  affordance documenting that scope.
- Flow multi-selection now has a **Queue selected drafts** action. It accepts
  only active draft tasks, validates the selected IDs and task dataflow, and
  saves the whole selection in one board update. Queueing starts no agent;
  starting the queue and approving each run remain separate human actions.
  The action disables during active task, setup, planning, fan-out or canvas-save
  work, matching the host guard. It still needs installed-editor and shared-store
  conflict qualification.
- Team-plan task cards can opt into delegation, choose explicit roles or all
  enabled roles, and preview role avatars before draft save. Host validation
  rechecks the workspace role catalog; plans still save drafts only.
- If workspace role settings change while a plan is open, role choices refresh
  in place without discarding other plan edits; stale selected roles remain
  visible and must be removed or replaced before saving.
- Delegation controls explain multi-select keys, empty-selection behavior, and
  run approval. Plan-wide role counts omit disabled roles.
- Keep the native agent tool catalog and external MCP adapter on the same
  validated host methods and workspace board. Task handoffs now use attributed
  inbox messages, eligible recipients, durable idempotency and human acceptance.
- Task comments retain author identity and timestamps, are append-only (there are
  no edit or delete operations), and are retained without automatic pruning up
  to the 20-comment limit. At the limit, new comments are rejected. The Kanban
  discussion shows the latest five by default and exposes older comments through
  an explicit history disclosure; board reads provide the recent five.
- Bind every write to an agent identity and task/session; emit an auditable
  receipt; use idempotency keys for retries; return conflict information when a
  task changed since it was read.
- Allow safe reads and draft proposals within scope. Require explicit human
  approval for queue/run, permission changes, worktree setup, merge/adoption,
  external data transfer and destructive actions. External tools must not write
  the board file directly or bypass host validation.
- Document transport, authentication, workspace selection, tool schemas,
  failure recovery and supported clients. Keep the extension fully usable with
  MCP disconnected.

**Acceptance:** independently qualify a supported MCP client reading a board,
submitting a draft and leaving a pending handoff; verify unauthorized, stale
and malformed writes fail closed; verify same-key/same-payload retries return
the same durable receipt while key reuse with another payload is rejected;
verify a handoff requires human acceptance and no tool call starts an agent or
bypasses existing run approval. Source implements the local adapter,
returns attributed receipts, persists an append-only per-identity journal, and
requires idempotency keys for external writes. Uncertain outcomes fail closed
and require board inspection. The local stdio adapter now supports handshake-era clients through `2025-11-25` and the stateless `2026-07-28` era using `server/discover`, per-request protocol metadata, typed results and server identity metadata. Independent-client, security and cross-platform qualification remain open.

### P4 — Improve execution review and operational confidence

- Keep each attempt's task, session, worktree, branch/base commit, verification
  receipts, bounded output and review decision linked in one timeline. Kanban
  now surfaces the latest bounded attempt summary in its collapsed details, even
  after the task leaves the review state. Run history now shows each attempt’s
  saved session reference and elapsed time, opens a saved attempt session for
  inspection without resuming work, and links an attempt to its retained
  verification receipt when the receipt identifies that attempt.
- Make diff review and integration state easy to understand; distinguish agent
  completion, review approval, merge, close-without-merge and unknown state.
- Add usage/cost budgets only when providers return trustworthy pricing/usage
  metadata. Keep reported tokens, estimated cost and hard enforced limits
  distinct; never call missing estimates zero.
- Measure first-task time, attention-resolution time, task recovery after reload,
  and cross-project board latency on representative small and large workspaces.

**Acceptance:** task history reconstructs what ran, under which permissions,
what changed, what checks reported, who approved it and whether its branch was
integrated; unsupported or missing evidence is shown as unknown.

## Current status and next work

- **Source implemented:** many P0 capabilities are present, including local
  Kanban/Flow, avatars, workload summaries, attention filters, team planning,
  handoffs, saved views, worktrees, review and queue controls.
  Team-plan previews show a stage strip with ready-together work separated from
  tasks that wait for prerequisites, label each editable task with its stage, and
  show task ownership by stable agent ID with avatar chips and human review gate
  counts. Unavailable saved owners stay visible until the user chooses a valid
  replacement or the workspace default.
  These summaries update when assignments, prerequisites or review choices change.
  Missing task titles or instructions are flagged inline and focused before the
  draft save is submitted; saving announces that drafts are being added and no
  agent starts.
- **Implemented in source; still unqualified:** Quick task opens on the outcome field, suggests a title as the user writes, validates required fields in outcome-first order, and keeps owner, saved-template and provider choices collapsed as optional setup; saving still creates only an editable draft. Closing returns focus to the opener, saving or choosing a template moves focus to the task title, and reopening an already visible quick-task form preserves its contents. Saved task templates are available from the quick-task panel as editable drafts; configured external CLI executables receive distinct ownership/filter/avatar identities across Kanban, handoffs and Fleet; agent-proposed tasks retain proposer attribution and support conflict-checked edits while still drafts; receipt-backed shared-board read/draft/update tools are available to opted-in built-in tasks; consistent attention
  classification and reason labels, reduced agent-lane noise, outcome-derived
  task titles, clearer busy-state explanation, consistent Fleet/Kanban owner
  names/avatar keys, and a collapsed Agent team roster with task-state counts,
  per-agent incoming handoff/status-request counts, outgoing lifecycle totals and the three most recent sender-task → recipient-task message routes. Outgoing history is aggregated across open project boards by the recorded sender workspace identity plus agent key, including messages persisted on a different recipient board; same-named agents in separate projects stay distinct and project display-name changes do not discard history. Routes name the destination project when it differs from the current workspace. New messages retain a bounded project display name without exposing filesystem paths. Workspace-default identity labels are consistent across Kanban, Fleet and message attribution; team-plan and task-editor assignment controls preserve unavailable saved agent IDs instead of silently assigning the workspace default.
  Recent sent-message routes now display stable avatars for both sender and
  recipient, with accessible labels naming both identities, task titles,
  message type and delivery state. Human-authored routes also create a
  dedicated “You” roster identity with the human avatar, rather than hiding the
  human participant from the team map. Each route now includes a two-line,
  secret-redacted message preview so the user can recognize the request before
  opening its recipient task, plus a relative send time and an accessible full
  timestamp.
  Inbox records retain bounded sender display names and stable identity keys so
  cross-project avatars do not fall back to a generic CLI identity.
  Kanban and task-detail inbox attribution now also shows the sender project
  when it differs from the current project, avoiding ambiguous repeated task
  titles while keeping filesystem paths private.
  The Agent team disclosure is a team map grouped by observed execution type,
  with a switch between task-owner identities and configured delegation roles;
  role assignments remain distinct from runtime owners, and no reporting
  hierarchy is inferred. Role cards offer board-consistent state filters while
  retaining the role scope. Owner cards expose up to four directly openable
  assigned tasks, ranked by human attention and lifecycle state, plus a filter
  for the complete assignment set; state-specific shortcuts are grouped under
  a disclosure to keep each card compact.
  Fleet gives uncertain handoff and status-request delivery its own attention
  reason and explains that an accepted message may already have reached the agent;
  confirming retries it on the next explicit run without starting the task now.
  Fleet and the project
  inbox use matching retry confirmation language, including the normal run-approval
  requirement.
  Fleet inbox decisions now report the host's saved, cancelled or failed outcome
  in an inline live status, and re-enable the card actions after cancellation or
  errors so the user can make a new decision.
  Failed and interrupted Fleet cards now make recovery guidance session-aware:
  built-in tasks with a saved session point to resuming after run approval, while
  other failed or interrupted tasks point to a fresh queued retry after inspection.
  Kanban labels the fresh-retry action "Queue fresh retry" and explains that a
  separate queue start and the normal run approval are still required.
  Suggested next-step drafts now retain their source task and agent attribution,
  remain dependent on that source task, and use a word-safe title while preserving
  the complete suggestion as the task goal. Kanban and Fleet keep the saved
  proposer name and stable avatar after task reassignment or source removal,
  identify the item as a follow-up, and show the queue-review reminder only while
  it remains a draft.
  Fleet's scope summary now expands to name unreadable project boards and up to
  ten projects beyond the 50-board scan cap, and explains that task omissions
  are lower-ranked entries beyond the 500-task display cap.
  Agent messaging catalogs identify each eligible task by owner, state and project,
  omit cross-project duplicate IDs that cannot be safely resolved, and exclude
  paused external CLIs that cannot accept another run.
  Fleet also preserves bounded scroll position across webview reloads and gives
  distinct state-specific caught-up, filter-mismatch, empty-workspace and
  unavailable-board messages; changing its status or agent filter starts at the
  top of the results.
  Kanban's collapsed advanced-filter control now identifies the active
  saved view or agent grouping, and its result count announces shown versus
  total tasks to assistive technology. Primary status filter options also show
  live counts so users can see the contents of a view before selecting it.
  The saved-view selector now shows each view's count against current tasks,
  explains how to save the current combination, and has an explicit empty-state
  label when no views have been saved. Saved views also appear as one-click
  chips above the board, with active state and focus preserved through rerender.
  Selecting a view fills its name into the editor; the action says Save or Update
  according to whether that name already exists, making replacement explicit.
  The board template also has a single
  launch-status notice element, so its live status is not duplicated in the DOM.
  Kanban search now covers follow-up source tasks, stable proposer and owner
  identities, worktree branch/base/merge identifiers, and collaboration message
  participants, project names, kinds, statuses, stable agent keys, sender task
  IDs and text; its accessible description exposes that search scope.
  The agent roster now labels workspace default, built-in Coding Agent,
  external CLI, unavailable saved identity and historical sender separately;
  each label is included in its accessible name and styled beneath the avatar.
  Agent task filtering is now a separate explicit action, and each recent
  outgoing handoff/status-request route opens its recipient task in the named
  open project while retaining a Fleet return target.
  Kanban search, Fleet search, Quick task and Switch worktree show their `/`,
  `F`, `N` and `Ctrl+Tab` shortcuts beside the controls, so common keyboard
  paths are discoverable without opening help or relying on hover tooltips.
  The Run task button exposes the platform-specific Ctrl/Command+Enter shortcut;
  it invokes the usual run-approval flow and ignores text-entry focus. The task
  approval boundary is unchanged.
  The task editor keeps title, outcome, assignment and core planning fields
  visible while Skills and context, Permissions and orchestration, typed data
  schemas and external tracker metadata sit in focused disclosures. Optional
  sections start collapsed and reopen automatically for tasks already using
  those settings. Worktree setup/teardown also use a configured-task-aware
  disclosure. The
  external CLI configuration panel appears only for that executor and opens on
  selection, keeping process details out of the default built-in task flow.
  Fleet's primary action now follows the top-ranked attention reason (including
  a distinct interrupted-run inspection action), and question cards use one
  direct answer action instead of duplicate open/answer buttons. Agent roster
  cards show a compact task-derived state beside each stable avatar, with
  accessible full state and workload counts; the cue does not imply provider
  health or estimated capacity.
  Every Fleet task navigation, including direct question-answer actions, now
  stores a project-scoped return target. Returning restores the exact card when
  visible, or clears conflicting filters to reveal and focus it; unavailable
  targets receive explicit status feedback.
  Cards whose attention comes from an inbox message label their primary action
  Review message, Review request or Review handoff, matching the highest-ranked
  reason. Opening it focuses the task card with its attributed inbox excerpt and
  accept/dismiss controls; decision controls remain directly available on Fleet.
  The Fleet overdue action opens the owning task and focuses its due-date field
  so the advertised next step is immediately editable.
  Fleet's Review result action opens and focuses a Kanban disclosure containing
  the saved result summary; the summary is collapsed by default to keep ordinary
  cards compact, and a missing summary prompts the user to inspect run receipts.
  In Flow it stays in the dependency view and focuses that view's matching saved
  result disclosure instead of switching layouts.
  Kanban review cards now use one clearly labeled Review result editor action;
  the former Open task and Review buttons duplicated the same editor route.
  Approve result, Request changes and Review diff remain separate decisions or
  inspection actions.
  Fleet cards also provide a direct Open discussion action. It switches to the
  task's project, opens its Kanban discussion and focuses the composer; if the
  user is in Flow or active Kanban filters hide that task, Fleet navigation
  switches to Kanban and clears narrowing filters only as needed to reveal and
  focus the discussion.
  Kanban's Collaborate menu also has an Add comment shortcut that opens the
  card discussion and focuses its composer, with clear feedback when task work
  temporarily prevents posting.
  After a comment saves and the board refreshes, the discussion reopens and
  keyboard focus returns to its composer so the user can continue the thread.
  The composer shows live UTF-8 byte use and prevents oversized comments; host
  writes reject content beyond the 2000-byte limit instead of silently cutting
  it off. Ctrl+Enter (or Command+Enter on macOS) submits while Enter keeps its
  usual newline behavior; the comment shortcut is isolated from the task-run
  shortcut, which also ignores text-editing controls. External MCP validation
  applies the same byte limit.
  Kanban cards with discussion activity show a comment-count badge beside
  status and priority; activating it opens the thread and focuses the composer.
  After a Fleet inbox decision refreshes the list, keyboard focus stays on the
  task card when it remains visible, or moves to the result announcement when
  the task leaves the current filter. Failed inbox decisions focus the error
  announcement; rejected comments return focus to the composer for correction.
  Fleet navigation across projects is gated during active work, including
  detached and parallel runs, environment setup, launch preparation, team
  planning and pending canvas saves, while opening tasks and discussions in the
  already loaded project remains available. Fleet navigation and the project
  picker use the same host-published busy state and explain the active blocker.
  The host guard covers parallel built-in/CLI runs, setup/teardown, queue work,
  fan-out and pending canvas saves; selecting the active project does not reload
  its board.
  Question-answer, inbox decisions and task-changing actions remain gated.
  Same-project Fleet and outgoing-route navigation reuses the loaded board
  instead of forcing a reload; selecting the current project does not trigger an
  unnecessary reload.
  Kanban relation links and Agent team task previews now bring the destination
  into view and focus its card or Flow node; Kanban filters clear only when they
  would otherwise hide the selected destination.
  Returning to a Fleet task now clears status, agent, search and saved-view
  narrowing when needed to reveal the target, then focuses it.
- **Implemented in source; still unqualified:** Fleet now searches task title, outcome, project, owner, role, labels, external tracker key, attention text and recent collaboration messages. Its query persists across webview reloads, search and agent filters show a result count and empty state, filter counts remain independent of query narrowing, Clear Fleet filters resets status, agent and search together, and F focuses Fleet search while / focuses Kanban search.
- **Implemented in source; still unqualified:** Fleet saves up to 12 named filter/agent/search views in webview state, displays one-click view chips with live matching counts, supports explicit update/delete actions, and imports/exports portable JSON definitions without task data or filesystem paths, with secret-like text redacted. Agent filters map by project and display name; unmatched identities are reported and skipped.
- **Implemented in source; still unqualified:** Agent roster cards aggregate provider-reported model calls, tokens and tracked time across saved tasks. Missing values stay unavailable; the summary does not estimate cost or capacity.
- **Partially qualified:** `node codingagentlib/vscode/test/multiplexer-browser.cjs`
  now loads the exact `MultiplexerViewProvider.html()` output with the production
  multiplexer client and stylesheet. Chromium covers task editing, Fleet attention
  navigation, Flow operations, 390 px layout and a quick-task save with filters
  active and the Backlog lane collapsed; the new draft is revealed, the lane is
  expanded and keyboard focus lands on its card. The harness adapts only VS Code's
  resource URLs and CSP wrapper for standalone Chromium. This is webview evidence,
  not installed-editor qualification.
- **Not yet qualified:** complete first-use and multi-agent journeys, interactive
  installed-editor behavior for the updated UI, direct assistive-technology
  review, cross-platform layout, and large-board performance in a live editor.
  Installed-editor testing exposed and fixed a local-board revision bug that
  rejected every edited snapshot as stale. The quick task and task settings now
  persist in the installed package, with no inference during draft creation.
  The run later stalled during the separate Build verification flow; full
  installed lifecycle qualification remains open.
- **Not yet implemented as a complete product capability:** hierarchy-aware
  org view (the current configuration has no reporting relationships); fully
  qualified external MCP support across independent clients and
  modern protocol versions; provider-backed enforced spend budgets.

Quick-task save returns keyboard focus to the created draft on the current Kanban board or Flow canvas. If Kanban filters hide the new draft, it clears the narrowing; if its lane is collapsed, it expands that lane before focusing the card.

Next execution priority is P0 browser/installed-editor qualification, followed by
P1 attention-inbox completion and P3 independent MCP client/security
qualification. A dual-era local stdio MCP adapter is implemented in source; modern stateless support still needs independent client, security and cross-platform qualification.

Installed task worker routing update: built-in task after-step change capture now uses the task-scoped worker passed through `Controller` lifecycle context. The prior base-worker lookup could not find task-session changes and halted progress after a successful edit. The 50-test multiplexer view suite and syntax checks pass. Temporary VSIX runs remain inconsistent: one reached edit but did not advance to verification, and another failed at editor debug startup. Installed end-to-end task completion remains open.

## Kanban collaboration scanability and first-use guidance — 2026-12-05

The Kanban ownership strip now sits directly below each card title, with stable-ID avatars for the task owner and selected delegated roles. Human review gates show a distinct human avatar and a short review label. The strip has an accessible party summary and remains filterable by owner. Draft-only and empty boards show a short “Save a draft → Queue it → Approve the run” guide; it disappears when work leaves draft state and returns if the board returns to drafts. This keeps the explicit run-approval boundary visible without repeating onboarding during active work.

Observed verification: `node codingagentlib/vscode/test/multiplexer-browser.cjs` passed against production provider markup and assets, including avatar presence, accessible party attribution, card placement, draft-only guide visibility and dismissal for queued work, the existing quick-task/navigation/Flow journeys, and the 390 px layout. `node --test codingagentlib/vscode/test/multiplexer-view.test.cjs` passed 50 tests; JavaScript syntax checks and `git diff --check` passed. A temporary VSIX containing its declared production dependencies passed all 14 installed-host checks on Linux x64 / VS Code 1.147.0, including queueing a saved Kanban draft without inference, explicit Plan/Build approvals, verified edits, Stop cancellation, restart/resume, ZIP export, dirty-buffer handling, and browser navigation after modal approval. Artifact: `/tmp/rabbithole-kanban-qual6-yavuER/rabbithole.vsix`, SHA-256 `dd27c6f8cc7b1058898eefb0634e6d5e56864f58151e0c25243d98521d4d2185`; report: `/tmp/rabbithole-kanban-report6.json`. The fixture uses a deterministic provider; live-model quality, screen-reader review, Windows/macOS, and large-board live-editor performance remain open.

## Product benchmark requirements — reviewed 2026-12-05

The goal is a focused local-first collaboration surface, not a clone of each benchmark. Keep the existing saved board and explicit run-approval contract.

- **Human and agent authorship (Hypertask):** Every task change, comment, handoff, run attempt and result should preserve a stable party identity; MCP clients should be able to read tasks and post bounded progress/results with that identity. Draft creation and task writes must stay distinct from starting execution. Current board comments, handoffs, task authorship, and `Needs you` Fleet cover much of this; cross-client MCP semantics and receipts remain unqualified. Reference: [Hypertask's MCP comparison](https://hypertask.ai/blog/best-kanban-tool-for-mcp/) and [MCP guide](https://help.hypertask.ai/help/docs-mcp-overview).
- **Low-noise triage and navigation (Linear):** Keep an attention-first inbox, saved views, keyboard-first movement, clear lifecycle/status groupings, and quick access to assigned/review work. Current Fleet and Kanban support these patterns; installed-editor keyboard and assistive-technology qualification remain open. Reference: [Linear Inbox](https://linear.app/docs/inbox), [Triage](https://linear.app/docs/triage), and [display options](https://linear.app/docs/display-options).
- **Plan, execute, review (Vibe Kanban):** Keep decomposition, isolated worktrees, parallel runs, live progress, and inspectable diffs in one path. Current team planner, Flow, worktrees, queue, and hunk review cover the foundation. The benchmark site currently states Vibe Kanban is sunsetting and community maintained; use its durable workflow ideas as evidence, not as a dependency or active product roadmap. Reference: [Vibe Kanban](https://www.vibekanban.com/).
- **Shared context (ClickUp):** Make task context, conversation, assignment, dependencies, templates, and team activity discoverable from the task. Avoid adding unrelated business-suite surfaces that dilute the code-agent workflow. Current task discussions, contracts, templates and dependency graph cover part of this; a concise activity stream and better cross-task context remain opportunities. Reference: [ClickUp](https://clickup.com/).
- **Agent team operations (Paperclip):** Keep roles, assignments, goals, task relationships and human oversight understandable as a team grows. Current role roster, team planner, ownership, prerequisites and review gates cover the working model. Reporting hierarchy, per-agent budgets and reusable agent templates are explicit gaps; budgets must report unavailable data honestly and require a durable provider/accounting source before enforcement. Reference: [Paperclip](https://paperclip.ing/).

**Near-term order:** stabilize and qualify installed task execution first; improve the human attention/review loop and actor attribution next; add a compact task activity view with comments, run attempts, verification, result and integration state; then consider hierarchy and budgets only after their data contracts exist. Keep first-use creation to outcome → draft → queue → approve, with advanced orchestration progressively disclosed.

## RabbitHole starter prompt handoff — 2026-12-08

Choosing an example prompt on the empty chat screen now hides the welcome card,
reveals the composer, and moves focus into the saved draft. Prompts with an
unfinished `Bug:`, `Feature:`, `Task:` or `Goal:` field place the caret after the
field label so the user can continue typing. This remains a draft-only action;
it does not submit or start a run.

On an empty Kanban, the toolbar no longer repeats the **Create quick task**
action already shown in the empty-state card. **Advanced setup** stays in the
toolbar, while the empty-state card keeps **Create quick task** and **Plan a
team** as clear first steps.

Compact task cards retain their open/review action and the primary lifecycle
step for the task (such as **Queue**, **Run**, **Answer**, **Resume**, or
**Approve result**). Secondary actions and detail sections remain hidden until
the card is expanded.

Kanban **Review handoff**, **Review request** and **Review message** actions now
reveal the matching inbox excerpt and focus its first enabled decision. This
opens the decision path without accepting, dismissing or starting work.

When a Kanban filter moves the focused task into the Lost lane, keyboard focus
now moves to **Clear search and filters** so users can return to the task from
the active view. Quick-task replacement uses a native VS Code warning; cancel
keeps the typed draft, while confirming opens a clean form. Closing the form
preserves the draft for later. If the host cannot open or complete the warning,
the form actions are restored and the draft stays editable.

The detailed task settings dialog also uses a native VS Code warning when Close
or Escape would discard unsaved task or template edits. Cancel and host errors
leave the editor open; confirming clears the unsaved marker and returns focus
through the dialog’s existing restoration path.

Observed verification: `node --test codingagentlib/vscode/test/panel.test.cjs`
passed 38 tests; `CHROMIUM_PATH="$HOME/.cache/ms-playwright/chromium-1255/chrome-linux64/chrome"
node codingagentlib/vscode/test/multiplexer-browser.cjs` passed the production
webview journey including empty-board CTAs, quick-task save, focused-task filter
recovery, Flow and 390 px layout. The quick-task discard host test and isolated
Chromium flow passed; JavaScript syntax and `git diff --check` passed. This does
not qualify the installed editor, assistive-technology behavior or cross-platform
layout. The task-settings Close/Escape confirmation was added after those runs
and was checked in an isolated Chromium flow for cancel, confirm, focus return
and host-error recovery. The production browser and host test harnesses have not
yet exercised this latest task-settings close path.

Kanban task switching, title-based editing, follow-up suggestions, template
editing, and task creation now use the same request-scoped native discard
confirmation when task settings are dirty. Workspace/task commands routed
through the shared webview command helper also wait for confirmation. If both
task settings and bulk graph configuration are dirty, the native prompt names
both; graph-only edits retain their existing confirmation. Cancel and host
errors preserve the active editor state.

Observed verification for this addition: JavaScript syntax checks and
`git diff --check` passed. No browser or extension host interaction was run
for these switch paths.

Kanban saved-view selection now updates the visible grouping control alongside
board grouping. Exiting a saved view from its active-filter chip also resets
the grouping control and board to status lanes, matching the action label.
Observed verification: JavaScript syntax check and `git diff --check` passed;
interactive saved-view behavior remains unqualified.

Dirty-draft transition prompts now cover editor-only, bulk graph-only and
combined edits with one request-scoped VS Code modal. The webview matches both
confirmation and host-error replies by request ID; confirmation resumes the
waiting transition, while cancel/error keeps the draft state. This also covers
host-driven task-opening responses such as imports. Graph-only transitions no
longer rely on synchronous browser confirmation.

Observed verification: JavaScript syntax checks and `git diff --check` passed.
The host modal, cancel/error recovery and deferred transition still need an
interactive webview and extension-host check.

Kanban and queue task deletion now use a request-scoped native VS Code
confirmation instead of synchronous browser confirmation. Pending state is shown
while the prompt is open; cancel and host errors restore the task controls and
return focus to the task or queue row. Confirmation then invokes the existing
host deletion path, which rechecks queue, task, dependency and worktree safety.
Observed verification: JavaScript syntax checks and `git diff --check` passed.
Interactive deletion confirmation and focus recovery remain to be exercised.

The deletion confirmation now also guards unsaved task and bulk graph drafts
before asking whether to delete. Kanban, task queue and task list all route to
the same native confirmation. Queue-row focus recovery is handled alongside
Kanban card recovery when the item is canceled, removed or the host rejects the
confirmation.
Observed verification: JavaScript syntax checks, `git diff --check`, and a
source search confirming task-deletion flows no longer call browser `confirm()`.
Interactive confirmation and focus recovery remain unqualified.

The pending delete action now updates its accessible name and description to
say when it is awaiting confirmation or deleting, while other delete controls
explain which deletion they are waiting for. Syntax check and `git diff
--check` passed; screen-reader output remains unverified.

Global task-template removal now uses a request-scoped native VS Code warning.
The control shows a confirming/removing state, cancel and host errors restore it
and return focus, and successful removal focuses the template selector after
its options refresh. Existing tasks are explicitly described as unchanged.
Observed verification: JavaScript syntax checks, `git diff --check`, and a
source search confirming template deletion no longer uses browser `confirm()`.
Interactive confirmation and focus recovery remain unqualified.

Replacing an edited team-plan proposal now uses a request-scoped native VS Code
warning. The create control announces that confirmation is pending; cancel or
host error keeps the existing proposal and its edits, while confirmation
continues with the captured goal and template settings. The prompt states that
saved board tasks are unchanged.
Observed verification: JavaScript syntax checks and `git diff --check` passed.
Interactive confirmation and proposal-preservation behavior remain unqualified.

Team-plan replacement and specification-to-outcome replacement now use native
VS Code warnings instead of browser confirms. Plan replacement focuses the live
status while planning begins; cancel/error preserves proposal edits. Specification
replacement checks that the original outcome text is still current before
applying the selected file, and cancel/error leaves it intact.
Observed verification: JavaScript syntax checks, `git diff --check`, and a source
search confirming these two replacement flows no longer call browser `confirm()`.
Interactive confirmation and focus behavior remain unqualified.

Fleet saved-view deletion now uses a native VS Code warning rather than a
synchronous browser confirm. The control announces confirmation pending, cancel
and host errors preserve the view and return focus, and confirmed deletion
focuses the refreshed saved-view selector. The prompt makes clear that only the
local filter shortcut is removed.
Observed verification: JavaScript syntax checks, `git diff --check`, and a
source search confirming no `confirm()` calls remain in the multiplexer client.
Interactive confirmation and focus recovery remain unqualified.

When every visible Kanban lane is collapsed, the Expand all lanes control now
describes the board's keyboard guidance and retains focus after expanding the
lanes. This keeps keyboard users at the bulk action they invoked while the lane
controls reappear. The action sits beside the board's result summary instead of
inside the search and filter toolbar, keeping lane-wide actions with the board
and reducing toolbar crowding on narrow webviews.
Observed verification: JavaScript syntax checks and `git diff --check` passed.
Interactive keyboard and assistive-technology behavior remain unqualified.

The draft-only Kanban guide appears only after at least one draft exists; it no
longer duplicates the separate empty-board task and team-planning actions. Its
copy explains that both paths create editable drafts and that work only runs
after queueing and approval. The guide's Queue all and run action reuses the
header queue handler, mirrors its readiness and busy state, and exposes the
same approval explanation. A draft can therefore move from creation to the
queue without leaving the board. When it is disabled, the guide also shows the
queue control's current readiness reason inline and associates that text with
the button for assistive technology. Its enabled helper clarifies that queueing
includes project drafts hidden by the current board filters, plus any already
queued tasks that will run in the same queue action.
Observed verification: JavaScript syntax checks and `git diff --check` passed.
The rendered 390 px and desktop layouts and interactive first-use flow remain
unqualified. The production browser harness was attempted but currently stops
at its dirty task-editor close step because the standalone harness does not
answer the native VS Code discard-confirmation request; it therefore did not
reach assertions for this guide.

Kanban's accessible board description now switches to an empty-state explanation
when no tasks match the current view, distinguishes an empty project from an
archived-only board, and otherwise provides the keyboard navigation guidance
for populated lanes. The visible keyboard shortcut guide remains hidden when
the board has no matching tasks.
Observed verification: JavaScript syntax checks and `git diff --check` passed.
Screen-reader announcement and browser behavior remain unqualified.

Each focused Kanban card now includes its visible position and lane in its
accessible description, alongside the existing status and keyboard guidance.
The position follows the current filtered and reordered lane contents, giving
screen-reader users context as they move through cards.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Screen-reader announcement remains unqualified.

Kanban task titles now open task configuration on click, while retaining their
drag-to-reorder behavior. The title tooltip explains both actions and includes
the keyboard reorder shortcut. Hover adds a dotted underline to signal that the
title can be opened without replacing the grab cursor used for dragging. Clicking
the title first focuses its card so closing the editor returns to the task the
user opened; a blocked open gives a status explanation.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Click and drag behavior remain unqualified in an
interactive editor.

Team planner dependency summaries now keep task numbers and current titles when
users toggle prerequisites, matching the labels shown in the dependency options
and keeping edited plans recognizable as their ordering changes.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Interactive rendering remains unqualified.

When a Kanban search produces no matches, the empty-state action now clears only
the search and retains other filters, with a live status message and focus
returned to the search field. Filter-only or saved-view empty states keep the
existing reset action. This gives users a narrow recovery step before clearing
their whole view.
Observed verification: JavaScript syntax checks and `git diff --check` passed.
Interactive focus and live announcement remain unqualified.

Kanban keeps its visible result count immediate while debouncing the separate
screen-reader announcement by 400 ms. Search users can type a query without
hearing a count announcement for every keystroke; filter changes still produce
an updated count after the brief pause.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Screen-reader announcement timing remains
unqualified.

Kanban task-card Up/Down navigation now continues into the nearest card in the
next populated lane when there is no further card in the current lane. It skips
empty lanes, preserves the card's approximate horizontal position, and scrolls
the board horizontally as needed to reveal the destination. This makes the
advertised vertical keyboard path continue across the board edge.
Observed verification: JavaScript syntax checks and `git diff --check` passed.
Interactive browser and assistive-technology behavior remain unqualified.

Successful Alt+Shift+Up/Down Kanban reordering now announces whether the task
moved up or down along with its new position and lane. The moved card remains
focused after the board rerenders, so the visual and spoken confirmation refer
to the task the user just moved. Drag-and-drop reorder now gives the same
directional confirmation when its position changes.
Observed verification: JavaScript syntax checks and `git diff --check` passed.
Interactive browser and screen-reader announcement remain unqualified.

Kanban's bulk compact control now exposes mixed per-card density through
`aria-pressed="mixed"`; the action label continues to say “Compact visible
cards” until all visible cards are compact, then changes to “Expand visible
cards.” Its accessible description gives the compact/expanded counts and says
what activating the control will do.
Observed verification: JavaScript syntax checks and `git diff --check` passed.
Interactive browser behavior remains unqualified.

Kanban's visible and screen-reader keyboard guidance now documents the full
Up/Down behavior: it navigates within a lane and continues to the nearest task
in the next populated lane at an edge. This matches the card navigation logic
and makes the vertical route across lanes discoverable.
Observed verification: JavaScript syntax checks and `git diff --check` passed.
Interactive browser and assistive-technology behavior remain unqualified.

The Kanban lifecycle-filter description now clarifies that each option's count
covers all active tasks and remains independent of search and other filters.
This explains why counts can remain unchanged as the visible task result set
narrows.
Observed verification: JavaScript syntax checks and `git diff --check` passed.
Assistive-technology announcement remains unqualified.

The Queue view now groups its numbered task cards in a named task list and
exposes each card as a list item. The queue's introductory guidance and empty
state remain outside the list, so collection navigation reaches task rows
without treating explanatory copy as a task. The guidance also states that
adding drafts to the queue does not start them and that each task follows its
run-approval setting. List-item semantics provide each row's position without
repeating the visible ordinal in its accessible name. Draft rows now offer
Queue, and queued rows offer Run; these reuse the existing pending-action,
prerequisite and approval handling so users can advance work without leaving
Queue view. Paused rows with an agent question also offer Answer, using the
existing question-response and run-approval flow. Review rows offer Approve
result and, for saved built-in sessions, Request changes; both reuse the
existing review handling and busy-state feedback.
Completed tasks with ready worktrees offer Review diff and Merge branch from
Queue view, using the existing host safety checks and restoring focus to the
task row after the merge action settles. Queue row actions wrap on narrow
layouts so the added controls stay within the task card. A disabled Merge
branch action retains its specific pending-operation reason.
Scheduled tasks now expose Unschedule in both Queue and Kanban; it returns the
task to the queue without starting it and keeps the existing run-approval step.
Failed or interrupted rows now offer Resume saved session when a built-in
session exists, or Queue fresh retry otherwise. Paused built-in sessions
without a pending question also offer Resume.
These controls keep 40 px touch targets on touch devices, and a disabled Queue
button retains the current busy explanation. Successfully queueing a draft also
announces that it was added and repeats the explicit start and approval boundary.
Queued tasks with incomplete prerequisites now show the reason inline as well
as on the disabled Run action, and associate that visible reason with the
button for assistive technology.
Queue rows now show the VS Code focus border when focus falls back to the row
after an action changes or disappears, making the restored position easier to
track with the keyboard.
Queue cards also reuse Kanban's theme status cues for running and review work,
with a warning cue for paused tasks and a link cue for scheduled tasks. Text
status labels remain visible so state is not conveyed by color alone.
Observed verification: JavaScript syntax checks and `git diff --check` passed.
Screen-reader collection navigation remains unqualified.

Kanban comment byte counts remain visible and are now associated with each
comment field, but no longer announce every keystroke through a live region.
The keyboard posting hint and over-limit guidance remain available in the
counter and submit flow.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Screen-reader interaction remains unqualified.

When task work disables the Kanban comment composer, the discussion now shows a
visible explanation alongside the disabled field, rather than relying on its
hover tooltip.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Interactive rendering remains unqualified.

Kanban tasks with no comments now label the disclosure “Start a discussion,”
making the first-comment action clearer. Existing threads retain their comment
count labels.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Interactive rendering remains unqualified.

Kanban's **Review result** primary action now expands a compact task card when
needed, opens the saved-result disclosure and focuses its summary. The action
lands on the result being reviewed instead of opening task configuration.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`,
`node --check codingagentlib/vscode/src/multiplexer-view.cjs` and
`git diff --check` passed. Interactive focus behavior remains unqualified.
The **Review due date** action now opens task configuration directly on the due
date field, matching Fleet's overdue-task path.
The **Answer question** action now invokes the existing saved-session answer
flow and is disabled with the active-work explanation while the queue is busy.
Failed, interrupted and cancelled task review actions expand and focus the
card's details disclosure instead of opening task settings.
If an inbox attention count is present without its message details, the primary
action now explains that the task needs refreshing instead of falling through
to task configuration.
Disclosure summaries now use the VS Code theme focus border for keyboard
navigation, making focused review and detail destinations visible.
The dependency badge expands compact cards, opens the details disclosure, and
focuses a prerequisite link specifically; it no longer lands on a dependent
task link. Archived prerequisites stay visible as unavailable entries and the
fallback explains when no link is available in the card or when all unresolved
prerequisites are archived. Relations beyond the first three can be expanded
in place; touch users get a 40 px target, and the badge opens that disclosure
when the first visible prerequisite has no open-task link. The “Show more”
disclosure names whether it reveals prerequisites or dependent tasks to
screen readers.

Kanban's visible keyboard guide now explicitly says Tab moves from lane
controls through task cards and their card actions, matching the actual focus
order and the board's accessible description. Separators now travel with each
guide item so narrow layouts do not strand punctuation at line wraps.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Keyboard interaction remains unqualified.

Touch users can now reorder visible Kanban cards with 40 px Move up and Move
down controls on cards that have a neighboring card. The controls disable at
lane boundaries and while the task queue is active. Moving a card saves lane
order, restores focus to an available move control, and announces the new
position, sharing behavior with the keyboard reorder shortcut.
Observed verification: JavaScript syntax checks and `git diff --check` passed.
Touch-device interaction and assistive-technology behavior remain
unqualified.

Composer keyboard navigation now lets Tab preview follow-up suggestions without
trapping focus: after the last suggestion, the next Tab proceeds to the next
composer control, and Shift+Tab uses normal backward navigation. The suggestions
group label now explains both paths to screen-reader users.
Observed verification: `node --check codingagentlib/vscode/media/panel.js` and
`git diff --check` passed. Interactive keyboard and assistive-technology
behavior remain unqualified.

When follow-up suggestions cannot be generated, the composer now shows the
host's reason next to the retry action, including unavailable web-only routes,
busy or loading sessions, missing conversation context, and provider failures.
The explanation is exposed as a polite status; requesting another attempt clears
the previous message while loading.
Observed verification: `node --check codingagentlib/vscode/media/panel.js`,
`node --check codingagentlib/vscode/src/extension.cjs` and `git diff --check`
passed. Interactive behavior remains unqualified.

Plan mode now shows a visible, politely announced explanation beside the edit
and command permissions: Plan mode is read-only and those permissions are
ignored. This clarifies why enabling either permission will not allow an action
in a Plan run. Repeated state updates do not retrigger the announcement while
the mode remains unchanged.
Observed verification: `node --check codingagentlib/vscode/media/panel.js` and
`git diff --check` passed. Rendered layout remains unqualified.

Host-reported panel errors now retain their originating command in the error
card as a concise “Action” label, with an accessible name that identifies the
failed operation. The original error text and existing recovery action remain
available.
Observed verification: `node --check codingagentlib/vscode/media/panel.js` and
`git diff --check` passed. Rendered and screen-reader behavior remain
unqualified.

Conversation navigation arrow buttons now announce whether they move between
saved sessions or task conversations, and include the current position in the
available list in both their accessible name and tooltip.
Observed verification: `node --check codingagentlib/vscode/media/panel.js` and
`git diff --check` passed. Screen-reader behavior remains unqualified.

The saved-session filter now searches pending questions and saved completion
summaries as well as goals, status and IDs. Its accessible label and placeholder
describe the expanded search fields.
Observed verification: `node --check codingagentlib/vscode/media/panel.js` and
`git diff --check` passed. Interactive search behavior remains unqualified.

Sending a prompt now scrolls the chat to the new user message even when the
reader was positioned in older history. Incoming messages continue to preserve
the reading position and reveal the existing scroll-to-latest control.
Observed verification: `node --check codingagentlib/vscode/media/panel.js` and
`git diff --check` passed. Interactive scrolling remains unqualified.

Opening retained command output from a result now moves focus into the inspector
and records the trigger for restoration. Closing restores focus to that trigger
(or the chat if it no longer exists), and Escape closes the inspector while
focus is inside it.
Observed verification: `node --check codingagentlib/vscode/media/panel.js` and
`git diff --check` passed. Interactive keyboard behavior remains unqualified.

Question quick replies now expose their existing draft-replacement and
immediate-resume behavior as accessible descriptions as well as hover tooltips.
The confirmation before replacing a nonempty draft remains in place.
Observed verification: `node --check codingagentlib/vscode/media/panel.js` and
`git diff --check` passed. Assistive-technology behavior remains unqualified.

Composer slash and mention suggestions now use non-tabbable listbox options,
keeping keyboard focus on the input through `aria-activedescendant`. Forward Tab
and Enter accept the active option; Shift+Tab leaves the composer normally,
and the popup closes when focus leaves the input. The active option scrolls into
view as keyboard selection moves through a long list.
Observed verification: `node --check codingagentlib/vscode/media/panel.js` and
`git diff --check` passed. Interactive keyboard and assistive-technology
behavior remain unqualified.

Attachment controls now explain why adding or removing references is disabled
while a task is running or preparing. The same reason is available in tooltips
and accessible descriptions; idle controls retain their normal action labels.
Observed verification: `node --check codingagentlib/vscode/media/panel.js` and
`git diff --check` passed. Assistive-technology behavior remains unqualified.

The saved-session no-match state now offers a Clear search action that restores
the full list and returns focus to the search field.
Observed verification: `node --check codingagentlib/vscode/media/panel.js` and
`git diff --check` passed. Interactive search and focus behavior remain
unqualified.

Composer status and actionable recovery messages now wrap instead of truncating
with an ellipsis. Narrow layouts enable wrapping through 520 px, where the
status already occupies its own row.
Observed verification: `git diff --check` passed. Rendered narrow layouts
remain unqualified.

The Kanban status filter now uses the visible label “Status” and an accessible
name that explicitly identifies it as the task status filter.
Observed verification: source inspection and `git diff --check` passed.
Rendered UI remains unqualified.

Truncated saved-session goals, descriptions, pending questions and completion
summaries now expose their full text on hover. The original full text remains in
the control content for assistive technology.
Observed verification: `node --check codingagentlib/vscode/media/panel.js` and
`git diff --check` passed. Rendered tooltips remain unqualified.

Kanban agent filter options and agent-grouped lane names now append the stable
agent ID when configured agents share a display name, so similarly named
owners remain distinguishable.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Duplicate-name rendering remains unqualified.

Kanban task owner buttons now reuse those disambiguated agent names, so
filtering from a card identifies the same agent shown in the filter and lanes.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Duplicate-name rendering remains unqualified.

Saved-session buttons now expose a full accessible name with session state,
description, and any pending question or latest completion summary, including
content visually truncated in the list.
Observed verification: `node --check codingagentlib/vscode/media/panel.js` and
`git diff --check` passed. Rendered accessible-name output remains
unqualified.

When a saved-session list refreshes, the previously focused item is brought
back into view; if filtering removes it, focus returns to the session search.
Observed verification: `node --check codingagentlib/vscode/media/panel.js` and
`git diff --check` passed. Interactive scroll/focus behavior remains
unqualified.

Live CLI output follows new lines only when its reader is already near the
bottom; inspecting older output no longer gets pulled back to the latest chunk.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Interactive output scrolling remains
unqualified.

Kanban task title and Edit control now use the same project-switch navigation
guard; the Edit control explains the temporary pause to visual and assistive
technology users.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Workspace-switch interaction remains
unqualified.

Related-task links and the overdue-date shortcut also respect that guard and
announce why opening another task is temporarily unavailable during a project
switch.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Workspace-switch interaction remains
unqualified.

After a Kanban comment saves, the live status now confirms which task received
it while the composer stays ready for another note.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Rendered live announcement remains
unqualified.

While a comment is saving, other Kanban comment composers now explain why they
are disabled and when they can be used again.
The comment field also exposes an over-limit UTF-8 byte count as an invalid
state with a concise correction, clearing that state when the text fits.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Screen-reader announcement remains unqualified.

Escape in the task configuration dialog now follows the same close guard as
the Close button, including pending-action checks and unsaved-change
confirmation.
The multi-task graph configuration dialog now applies that guard to Close,
Escape and backdrop clicks, and stays open while a save is pending.
Closing it also restores focus to Configure selected, falling back to that
control if the original opener is no longer available; if configuration is
unavailable, focus returns to the graph canvas.

Flow zoom controls now show the current percentage, expose it in accessible
descriptions, and disable at their 60% and 180% bounds. Reset zoom updates the
readout and returns the canvas to 100%. The live readout is atomic and names
the canvas zoom so the announced percentage has context; initial setup stays
quiet and only user-triggered zoom changes are announced.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Rendered and screen-reader behavior remain
unqualified.

Flow's consolidated help now includes task selection, zoom, arrangement and
keyboard dependency creation alongside its existing drag guidance.
It also documents both Delete and Backspace for removing a focused edge, and
distinguishes the Select multiple mode from modifier-based selection shortcuts.
Observed verification: `node --check codingagentlib/vscode/src/multiplexer-view.cjs`
and `git diff --check` passed. Rendered narrow-layout behavior remains
unqualified.

Compact Kanban cards in the Lost lane now retain the **Show task** recovery
action alongside the task's primary lifecycle action.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Compact-card rendering remains unqualified.

When a saved Kanban view has no matches, its empty-state action now resets the
saved view and its filters together. Clearing only the search remains available
when no saved view is active, preserving the other filters in that case.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Rendered behavior remains unqualified.

When a task disappears from the queue while focused, focus still moves to the
nearest remaining row or the empty-state action, and a status announcement now
explains where focus moved.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Rendered announcement remains unqualified.

The chat prompt's slash-command and agent-mention suggestions listbox now has
the accessible name “Prompt suggestions,” so assistive technology can identify
the popup while the textarea exposes it as its active suggestion list.
Observed verification: source inspection, `node --check
codingagentlib/vscode/src/extension.cjs`, and `git diff --check` passed.
Rendered screen-reader behavior remains unqualified.

Expanding all collapsed Kanban lanes now moves focus to the first visible lane
control after the Expand all button disappears, and announces the focus move.
If no lane control is available, focus returns to the board.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Rendered focus behavior remains unqualified.

The Kanban toolbar's active accent now also appears when a named saved view is
active without individual filters, matching the view chip and active summary.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Rendered styling remains unqualified.

Kanban's agent filter options now show each owner's non-archived task count,
including zero-task configured agents, and explain that counts ignore other
filters. Tooltips use “non-archived” to distinguish the count from tasks that
are currently running. This brings agent discovery in line with status-filter counts.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Rendered options remain unqualified.

Kanban lifecycle-filter count guidance now says “non-archived tasks,” matching
the actual count scope and avoiding ambiguity with the Running or paused filter.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Rendered assistive text remains unqualified.

When live board updates rebuild active filter chips, focus now returns to the
same filter, the nearest remaining chip, or search when no chips remain. Stable
chip keys keep focus with the same filter when its displayed label changes.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Live-update keyboard behavior remains
unqualified.

If an archived or removed Kanban task held focus, fallback now uses its former
lane and card position to focus the nearest remaining task, or that lane's
control when the lane is empty, before falling back to board-level actions.
The status announcement names the replacement task or lane.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Live-update keyboard behavior remains
unqualified.

Queue review, answer, retry, draft queue, unschedule, diff, merge and delete
actions now share the run action's busy-state guard for active tasks, setup,
planning, workspace switching and an in-progress worktree operation. Disabled
actions expose the wait reason, including the task and merge/close operation,
while preserving more specific pending-action messages. The Queue view's Edit
action uses the same workspace-switch navigation guard as Kanban.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Workspace-switch interaction remains
unqualified.

Queue run blockers now use the same human-readable prerequisite status labels
shown elsewhere on task cards. Input-schema blockers explain that the user can
review prerequisite results and adjust the current schema or rerun a
prerequisite with a matching output.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Rendered blocker guidance remains unqualified.

Kanban dependency badges and task-card readiness messages now use the shared
human-readable task status labels for prerequisite details, including review,
answer-needed and interrupted states.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Rendered blocker guidance remains unqualified.

Kanban task status badge tooltips now use the same human-readable label as the
badge itself, instead of exposing the internal lifecycle value.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Rendered tooltip behavior remains unqualified.

Kanban task details now use the shared human-readable lifecycle labels for
latest attempt history and summaries, including review and completion states.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Rendered attempt-history behavior remains
unqualified.

Kanban **Review diff** and **Merge branch** actions now wait while task work,
setup, planning, a workspace switch or another worktree operation is active.
Their disabled descriptions preserve the specific action that will be available
after the active work finishes, and the click handlers recheck the guard.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Workspace-switch behavior remains unqualified.

Compact Kanban card outcome previews now normalize whitespace before deciding
whether to truncate, provide fallback text for whitespace-only outcomes, and
truncate on Unicode code points so a preview does not split a surrogate pair.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Rendered preview behavior remains unqualified.

Kanban prerequisite and dependent-task links now use the shared readable
lifecycle labels in their hover and accessible names, including archived task
details.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Rendered accessibility behavior remains
unqualified.

Task list cards, run-history entries, Flow node metadata and details, Fleet card
labels, and prerequisite selector options now use the shared human-readable
task lifecycle labels. Raw status values remain available to styling and
filtering through their existing data and model fields.
Observed verification: `node --check codingagentlib/vscode/media/multiplexer.js`
and `git diff --check` passed. Rendered labels remain unqualified.

Cancelled tasks now share the error-state border in Task, Queue, Fleet and Flow
surfaces, matching Kanban's attention lane. Task-list status badges also carry
their raw state for styling and share Kanban's state-specific text and border
cues.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered theme contrast remains unqualified.

Kanban's saved-result summary uses the warning accent for a result awaiting
human review, rather than a success accent that could suggest it was already
approved.
Observed verification: source inspection and `git diff --check` passed.
Rendered theme contrast remains unqualified.

Ready but unintegrated worktrees now use the warning accent in Task, Kanban and
Fleet, while merged worktrees use the success accent. Kanban and Fleet
integration labels now expose their worktree state to CSS for those cues.
Observed verification: source inspection and `git diff --check` passed.
Rendered theme contrast remains unqualified.

Agent-roster accessible descriptions and task-state filter guidance now say
“ready for review,” matching the visible label and clarifying that human review
is still pending.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered screen-reader behavior remains unqualified.

Approve-result and Request-changes actions now share one busy-state check across
Queue, Task cards, Fleet, the agent roster and Kanban. They wait through active
task work, setup, planning, workspace switches and worktree operations; click
handlers recheck the same condition before recording a review decision.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Cross-view interaction remains unqualified.

Approving a saved task result now announces a concise confirmation through the
shared status region when the task transitions from review to completed. The
confirmation is tied to an in-progress approval action so unrelated task
completions are not announced as approvals.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered screen-reader announcement and focus behavior remain unqualified.

Kanban keyboard help now describes the roving task-card tab stop accurately:
Tab reaches lane controls and the current task card's actions, while arrow keys
move between task cards. The visible hint and both board descriptions now match
the implemented focus behavior.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered assistive-technology behavior remains unqualified.

Compact Kanban cards now expose the full normalized task outcome through the
compact preview's accessible label and hover title, while keeping the short
visual preview. This lets users recover outcome text hidden by compact mode.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered tooltip and assistive-technology behavior remain unqualified.

Kanban lane expand/collapse controls now include the lane's task count in their
accessible name and tooltip. With filters active, the count distinguishes
visible tasks from the lane total, so collapsed lanes disclose hidden work.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered screen-reader output remains unqualified.

Quick task title suggestions now clear a stale missing-title validation error
when they produce a usable title, including when the user explicitly reapplies
a suggestion after a failed save.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered validation feedback remains unqualified.

Queue-all and queue-start descriptions now say that each task follows its saved
run-approval setting. This remains accurate for projects where a task opts out
of the Start run confirmation, while preserving the explicit warning that queue
start can begin work.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered tooltip behavior remains unqualified.

First-run guidance now separates creating editable drafts from starting the
queue, and explains that each task uses its configured run-approval setting.
This avoids implying that every run requires a confirmation when a task has
explicitly opted out of the Start run confirmation.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, `node --check
codingagentlib/vscode/src/multiplexer-view.cjs`, and `git diff --check` passed.
Rendered first-run guidance remains unqualified.

Queue guidance now distinguishes built-in and external CLI approval behavior:
built-in tasks follow configured auto-approval, while external CLI runs started
from the queue require individual approval. Explicitly opted-in one-time CLI
recovery restarts follow their saved restart policy. Task-level queue, retry,
resume and answer messages use the corresponding task guidance; first-run,
bulk-queue and queue status copy explains both paths. This removes blanket
claims that every run requires a confirmation.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, `node --check
codingagentlib/vscode/src/multiplexer-view.cjs`, and `git diff --check` passed.
Rendered queue tooltips and announcements remain unqualified.

Recovery and review prompts now describe the task's configured run-approval
setting rather than promising a confirmation that may be disabled. Rate-limit
resume notices use the same wording, and the running-task status reports
whether the built-in task started under configured auto-approval or is waiting
for run approval. The callback receives the same approval value used by that
status message.
Observed verification: source inspection, `node --check
codingagentlib/vscode/src/multiplexer-view.cjs`, and `git diff --check` passed.
Rendered status and recovery prompts remain unqualified.

Completed agent-run cards say “Run complete.” Shared completed-task surfaces in
the Kanban filter, lane, agent roster and queue-flow summary say “Completed,”
since tasks can also be marked done manually. Agent-roster descriptions and the
completed lane explain that worktree integration is a separate state, avoiding
an implied merge when the agent run ends.
Observed verification: source inspection, `node --check
codingagentlib/vscode/media/multiplexer.js`, and `git diff --check` passed.
Rendered lane wrapping and roster labels remain unqualified.

Agent-grouped Kanban workload summaries now show queued and scheduled tasks as
separate counts. This lets users distinguish work ready for queue processing
from work scheduled for a later time; the accessible label and tooltip spell
out both counts as well. The roster's combined queue filter now says “Queued /
scheduled,” including in per-agent actions, so its label matches the tasks it
will show. Filtered result counts now say “1 task matches” or “N tasks match,”
with the same singular/plural wording in the screen-reader label. Outside-view
counts now use matching singular/plural nouns and identify the destination lane
in both the visible summary and toolbar announcement. The collapsed filter
summary also uses “1 filter active” and “N filters active” correctly. The
Kanban search input now exposes its visible `/` focus shortcut through
`aria-keyshortcuts`. Task cards no longer advertise Escape as a card-level
shortcut, since Escape is handled only from card actions to close a disclosure
and return focus to its card. The focusable board and synchronized horizontal
scrollbar expose their Left/Right and Home/End lane-navigation keys through
`aria-keyshortcuts` as well. Agent-lane workload copy names the counted task in
the attention summary (“1 task needs attention”). Long-outcome expand/collapse
buttons now include their task title in the accessible name. The inbox, details
and discussion disclosures also use task-specific accessible names with their
message, relationship or comment counts. The “More details” contents summary
now lists only information inside that disclosure; verification checks and
worktree state remain advertised in their visible card sections instead. The
“Show more” relationship control now uses correct singular/plural wording and
names its task in its accessible label. Relationship rows and task links also
identify whether a related task is a prerequisite or a dependent task. The
saved-result and collaboration disclosures now include their task title in
their accessible names. Filtered lane counts now name their unit, for example
“1 task shown of 3 total.” The **Expand all lanes** action now appears when any
visible lane is collapsed, so partially collapsed boards can be restored in
one action. It is hidden when no matching tasks are rendered or another task
view is active, where there are no visible lane controls to expand.
If the board region itself held focus when a rerender empties the result, focus
now moves to the empty-state recovery action; populated-board rerenders still
restore focus to the board region.

Kanban discussion actions and the disabled composer now report the actual
reason comments cannot be added: active task work, a full discussion, or a
comment currently being saved. This avoids attributing the comment limit or
save lock to active task work. The Collaborate action says “Open discussion”
while comments are unavailable and remains usable for reading the thread. The
disabled composer counter and button now reflect the same state instead of
offering a keyboard hint or “Post comment” label while posting is unavailable.
An empty discussion is labeled “commenting unavailable” while it is locked,
instead of promising that users can start a discussion immediately.
When a comment submission enters its in-flight save state, its counter and
input/button descriptions now switch immediately to “being saved,” so they no
longer suggest the keyboard shortcut can submit another comment.

When a Kanban worktree action starts, the selected control now exposes its
in-progress state and other worktree controls identify whether they are waiting
for a branch merge or worktree close to finish.

Unfiltered Kanban result counts now use singular “task” wording for a one-task
board, including its accessible label. The Lost tasks subcount uses the same
singular/plural noun in both visible and accessible text.
Filtered result announcements also use the correct singular/plural total when
only one active task exists. The board's no-match accessible description also
uses the corresponding singular/plural count when explaining the recovery
action. The filter toolbar's accessible label now names the total's unit as
well. The agent roster summary also uses singular identity and task wording
when its counts are one. Roster task and inbox counts now use consistent
singular forms in filter controls, visible collaboration totals and accessible
task descriptions. The per-agent status and sent-message summaries also name
their counted units and use grammatical singular forms.
Kanban verification summaries now say “1 check” when there is one, and
relationship expansion controls name the prerequisite or dependent tasks they
reveal. A blocked-prerequisite accessible label now mirrors the visible badge:
it uses “X of Y” only when some unresolved prerequisites are blocked, and gives
the complete blocked count when all unresolved prerequisites are blocked.
Task-view verification summaries now also identify the unit for each passed,
failed and total count.
Focused Kanban task cards now include their visible priority, due-date state and
all attention reasons in the card's accessible description, alongside status
and keyboard help. The description also identifies the assigned agent and
delegated roles, and reports pending handoff and status-request counts.
It also states whether the task awaits human review or has an upcoming review
gate, and gives the same worktree integration status shown on the card.
When a review card has verification checks, its focused-card description now
summarizes the passed and non-passing counts and identifies whether the report
belongs to the latest attempt.
Compact Kanban cards now retain a one-line assigned-agent label (and delegated
role count) while the expanded owner controls remain hidden with other details.
Compact cards with worktrees also retain a short “Not integrated,”
“Integrated,” or “Branch kept” badge, with the full integration description on
the badge tooltip and accessible label. The compact owner line keeps its full
text available in a tooltip when a narrow card truncates it.
Kanban's status filter options, agent filter options and saved-view choices now
include the task unit beside their result counts, and each form uses singular
wording for one task.
Create-task actions in empty Kanban, task-queue and dependency-flow states now
have accessible names that identify the view they came from, while their
visible labels remain concise.
The focused Kanban browser check now asserts the empty-board action's
context-specific accessible name. Source and harness syntax checks plus
`git diff --check` passed; the browser harness could not launch because
`/usr/bin/google-chrome` is missing, so the rendered behavior remains
unqualified.
Review-lane guidance now distinguishes a finished agent run from a completed
task: tasks remain in Review until the saved result is approved, and approval
may unblock dependents.
Kanban review cards now use the theme warning color on the card's leading edge,
matching their review status cue so items awaiting a human decision are easier
to scan in the board.
The status-appropriate next action on a Kanban card now uses the primary button
style, making it easier to distinguish from secondary task controls. The
task action commands and their effects are unchanged.
Compact scheduled-task cards now keep their existing Unschedule action
available in the compact action row, consistent with the compact-card actions
shown for other task states.
Cancelled tasks now expose “Queue fresh retry” in the task list and Kanban,
including compact cards. Fleet guidance says to inspect the saved task state,
and clarifies that queueing a retry does not start it.
Fleet's failed, interrupted and cancelled review actions now navigate to and
focus the corresponding Kanban card, keeping its saved status details and
recovery action in view instead of opening the general task configuration. The
VS Code host now preserves the request to expand those details while it loads
the task from another project folder.
Pressing Enter on a focused Kanban card now activates the same status-specific
main action used by the card, so keyboard users can reach review and recovery
actions without being sent directly into configuration. The separate Edit
button remains available, and board/card keyboard help describes the action.
If the main action is temporarily unavailable, Enter announces its reason
instead of moving focus to an unrelated enabled control.
In the Kanban “Outside this view” lane, Enter and primary button styling agree
on “Show task” only when active filters or a saved view actually hide that task.
Resetting the view reveals it; unrecognized saved statuses remain in Lost tasks and now
receive explicit lane guidance and activation feedback.
Saved-view-only filtering now also labels the Lost lane as outside the view
and reports matched/outside task counts instead of presenting the whole board
as unfiltered. Empty-board accessibility summaries name the saved view and its
reset control when the view has no matching tasks. Resetting from the toolbar
returns focus to search and announces that the view reset with the active task
count, matching the empty-state recovery action.
Compact queued Kanban cards now show a waiting badge for setup, schema,
worktree or missing-prerequisite blockers. Run is disabled when the host will
reject launch until the blocker is resolved, and the disabled button retains
the specific blocker explanation. CLI tasks without setup keep the
direct Run path available because the host can ask to prepare their worktree;
the button description explains that preparation step. Tasks requiring setup
still need a ready worktree first. Queue readiness separately calls out how
many tasks are ready to start immediately and lists worktree/setup preparation
needs without calling every preparation step a blocker.
While a queue is active, the readiness summary shows running work and the
queued count; when no task is currently running, it retains prerequisite,
schema, worktree and setup wait reasons.
Kanban keyboard Enter now activates the same action that receives the card's
primary visual emphasis. Attention cards prioritize inspection or the stated
attention action, while ordinary cards use their status action; result approval
stays a separate decision and paused question cards show only one Answer action.
The visible keyboard legend now says Enter activates the primary task action.
Fleet navigation to a Kanban card now also expands its collapsed lane before
focusing the card, so a filter-clearing navigation request never leaves the
destination visually hidden.
Chat quick replies now distinguish a saved draft from an immediate saved-session
resume in the live status, and disable the reply group while the resume starts.
The chat panel regression test now covers declining and accepting replacement of
an existing draft, the pending resume button state, and the announced resume;
the panel test file passes 38 tests.
If the immediate resume fails, chat now restores the quick-reply labels and
unlocks the answer choices while keeping the selected answer in the composer;
the same regression also checks this recovery path.
The chat composer now refreshes its character count and limit error while the
user types. Over-limit input identifies the live error through
`aria-errormessage`, and correcting the draft clears the invalid state. The
panel suite passes 39 tests, including the new live-count and recovery check.
Compact Kanban cards now preserve the “Needs you” attention label. The generic
compact-card rule had higher selector specificity and was hiding this cue even
though the attention rule intended to keep it visible. The production browser
scenario verifies the label stays visible and secondary attention details stay
collapsed. Its older assertions were also aligned with current keyboard,
Fleet-review, confirmation, and blocker-label behavior. The browser run
verified those board interactions through compaction; the remaining long
scenario still has stale or incomplete fixture expectations in later task,
flow and quick-task interactions, so the complete production scenario remains
unqualified.
An unmatched Kanban search previously threw `ReferenceError: filterDescription
is not defined` while setting the toolbar’s accessible label. That interrupted
the render before the clear-search control appeared. The shared filter-count
labels now live in the render scope used by both the toolbar and result summary.
A focused production-webview Chromium render confirms the recovery action is
visible, search focus is preserved, and no page error occurs.
The Lost-lane title is now finalized before the result-count labels are derived,
so filtered task counts and the lane heading use the same name. A focused
Chromium render verifies the “Outside view / unknown status” lane label matches
the result summary and reports no runtime errors.
The production Flow keyboard dependency check was blocked by a stale Kanban
result-count expectation earlier in the browser fixture, not by the graph
keyboard handlers. Updating the expectation to the current accessible result
summary allowed the full production webview scenario to complete. It now
verifies task dialog focus/return behavior, keyboard dependency linking, graph
editing and the other board flows in one Chromium run.
Quick-task validation now links each invalid title or outcome field to its
visible inline error with `aria-errormessage`, then removes that relationship as
soon as the user edits or replaces the value. The production Chromium webview
scenario verifies both missing-field errors, focus placement, and error cleanup;
the full multiplexer browser scenario passes.
Task-file search requests now carry a per-search request ID through the VS Code
host and back to the webview. If a user edits the query or starts another
search while a scan is in flight, late results from the earlier query are
ignored; the status tells them to search again after editing. Search failures
retain a local retry instruction. The production Chromium scenario verifies
out-of-order responses cannot replace the latest query's results.
Task-file search requests now carry a per-search request ID through the VS Code
host and back to the webview. If a user edits the query or starts another
search while a scan is in flight, late results from the earlier query are
ignored; the status tells them to search again after editing. Search failures
retain a local retry instruction. The production Chromium scenario verifies
out-of-order responses cannot replace the latest query's results and now
handles the task editor's discard-confirmation response before continuing into
Flow. Two consecutive production-webview runs passed, along with JavaScript
syntax and diff whitespace checks.
The task-file search browser check now also exercises a host-side search failure
and retry: the inline status explains the retry action, the next request gets a
new ID, and its empty result is rendered as “0 matches.” The full production
Chromium webview scenario passes with both stale-response and retry recovery
coverage; syntax and diff whitespace checks pass.
Task-file search now supports Escape to clear the query and current results,
cancel the active response identity, and announce that a new search is ready.
The production Chromium scenario confirms that a late response after Escape is
ignored; the full webview scenario and JavaScript syntax/whitespace checks pass.
Compact Kanban actions are now qualified in a dedicated touch-emulated Chromium
context (`isMobile` and `hasTouch`), in addition to the existing narrow desktop
viewport checks. The scenario confirms coarse-pointer/no-hover media rules are
active and every visible compact action button meets a 40-by-40 CSS-pixel hit
area. The production webview scenario passes with no page errors.
Touch-emulated Kanban qualification now verifies the compact-card detail toggle
also meets the 40px hit target, the compact primary action is labeled “Queue,”
and activating it queues the task without starting the queue. The production
webview scenario passes with no touch-page errors.
A compact Kanban task needing an inbox decision now expands automatically when
its primary “Review handoff” action is used. It scrolls to and focuses the
matching safe decision while leaving the handoff pending; no decision is sent
until the user activates Accept or Dismiss. A touch-emulated Chromium scenario
verifies the compact card expands, its message is visible, focus lands on the
Accept control, and opening review sends no message. The full production
webview scenario passes with no page errors.
Touch-emulated coverage now also checks compact result-review cards: “Review
result” expands the card, opens the saved-result disclosure and focuses its
summary. Approve remains visible as a separate action and is not activated by
opening the result. The production webview scenario passes with no touch-page
errors.
Touch-emulated recovery coverage now includes failed and cancelled compact cards.
Their primary inspection actions expand More details, show the saved failure
reason and leave “Queue fresh retry” as a separate action. The checks confirm
neither inspection action queues work; the production webview scenario passes
with no touch-page errors.
Touch-emulated interrupted-session coverage confirms the compact card first
offers “Inspect interrupted run.” Inspection opens its saved details without
resuming; a built-in task with a saved session then offers “Resume” as an
explicit action and does not show “Queue fresh retry.” Activating Resume posts
the run request only after the user selects it. The production webview scenario
passes with no touch-page errors.
Touch-emulated interrupted CLI recovery now has a complete queue lifecycle check. The compact card first offers “Inspect interrupted run”; opening details exposes “Queue fresh retry” without offering session Resume or queuing work. Selecting the retry shows pending feedback and prevents duplicate queue requests; the host settlement restores the action. The production Chromium webview scenario passes with no touch-page errors.
Touch Kanban lane scrolling now uses proximity scroll snapping so a swipe can settle a lane at the start edge while still allowing free horizontal movement. The rule applies only on no-hover devices; desktop wheel and trackpad behavior is unchanged. Source and whitespace checks pass; rendered touch behavior remains to be qualified.
The touch-only Kanban lane snapping now covers the dedicated top swipe scrollbar as well as direct board swipes. When a scrollbar gesture settles, the board scrolls to the nearest lane start and synchronizes the scrollbar; reduced-motion preferences use an immediate scroll. Source and whitespace checks pass; rendered touch behavior remains to be qualified.
The Kanban swipe scrollbar's accessible description now explains that touch scrolling settles on the nearest lane, alongside the synchronized-board and keyboard navigation guidance. `node --check codingagentlib/vscode/media/multiplexer.js` and `git diff --check` pass; assistive-technology and rendered touch behavior remain unqualified.
Kanban Escape now returns focus to the task card only when the focused control is inside an open card disclosure. Pressing Escape on another card action leaves focus in place. The card's accessible keyboard guidance now describes the same open-disclosure behavior. `node --check codingagentlib/vscode/media/multiplexer.js` and `git diff --check` pass; rendered keyboard behavior remains unqualified.
The Escape guidance now names the supported disclosure controls (button, link or summary), matching the handler's behavior and avoiding an implied shortcut from text-entry fields. `node --check codingagentlib/vscode/media/multiplexer.js` and `git diff --check` pass; rendered keyboard behavior remains unqualified.
Compact Kanban cards now show up to two wrapped lines of the task outcome on no-hover touch devices, using the extra width available on mobile. Desktop compact cards retain their single-line summary. `node --check codingagentlib/vscode/media/multiplexer.js` and `git diff --check` pass; rendered touch layout remains unqualified.
The wrapped mobile compact outcome summary now uses 11px text with 1.4 line height for easier scanning on touch screens. `git diff --check` passes; rendered typography remains unqualified.
The visible touch scrollbar hint now says “Snap into place,” making the lane-settling behavior discoverable without a screen reader. The extension supports VS Code `^1.95.0`; source and whitespace checks pass. Rendered copy fit remains unqualified.
Kanban task cards no longer use the hover lift and shadow on no-hover devices, avoiding sticky hover feedback that can leave a tapped card visually shifted on touch browsers. The status border and focus cues remain. `git diff --check` passes; rendered touch feedback remains unqualified.
Compact Kanban owner labels on touch screens now wrap long agent names and delegated-role counts at 10px instead of clipping to one 9px line. `git diff --check` passes; rendered compact-card fit remains unqualified.
Compact Kanban owner labels now identify up to two delegated role names instead of showing only a role count; additional assignments are summarized as “+N more.” The full role list remains in the task's accessible description and expanded owner strip. `node --check codingagentlib/vscode/media/multiplexer.js` and `git diff --check` pass; rendered label wrapping remains unqualified.
The compact owner line's hover text now expands the full delegated-role list even when the visible preview summarizes later roles as “+N more.” `node --check codingagentlib/vscode/media/multiplexer.js` and `git diff --check` pass; rendered tooltip behavior remains unqualified.
