# RabbitHole Headless CLI Specification

## Purpose

Provide a headless command-line host for the functionality implemented by the
RabbitHole VS Code extension. It must reuse the native Rust worker and shared
host modules where possible, and expose editor-only operations through explicit
CLI equivalents. A missing CLI equivalent is a tracked parity gap, not an
implicit claim of support.

The CLI is a local process. It does not require VS Code, a webview, an extension
host, or a graphical desktop. It may use the local Suite relay or a configured
HTTP model endpoint. Browser-login web providers are not headless providers.

## Invariants

- Workspace paths, native worker permissions, executable allowlists, guardrails,
  action validation, receipts, and verification behavior remain owned by the
  Rust worker and shared VS Code host modules.
- New runs default to Build mode. Without a selected profile, edits and commands
  remain disabled unless enabled with explicit CLI options. A selected portable
  profile may preselect its `runDefaults` for a new Build run; Plan mode remains
  read-only. Model submission requires an interactive confirmation or an
  explicit `--yes` flag.
- `--yes` confirms the displayed run, direct tool, profile request, ZIP export,
  resource operation or MCP connection/schema summary. It does not add
  executables to the allowlist or approve model-proposed MCP calls; those require
  a separate interactive confirmation of the exact server, tool and arguments.
  Background command launches also require per-command confirmation and are
  never implicitly approved by `--yes`.
  Commands still require one or more `--allow-command EXECUTABLE` values. A
  new Build run also needs `--allow-commands` unless a selected profile enables
  its command run default.
- Resuming a session preserves its saved permissions and execution mode unless
  `--mode` explicitly requests a transition. A Plan-to-Build transition requires
  explicit approval bound to the current saved plan content; the normal run
  confirmation still applies. Plan approval cannot widen saved permissions. The
  current process must still supply any executable allowlist needed by the
  session.
- Session events and provider-facing requests use the same secret redaction,
  guardrail, action-review, cancellation, and no-replay behavior as RabbitHole.
- Trusted host tool adapters require a configured entry module on every run or
  resume. The native session records the adapter ID and hashes of the eagerly loaded CommonJS dependency graph
  (bounded to 256 files and 32 MiB) and advertised catalog, never callback
  code or the module path. Resume fails
  before model work if the binding is absent or has changed; per-call approval,
  permissions and callback execution remain host-owned. Transitive module code
  remains trusted host code. Lazy CommonJS requires and dynamic imports are not
  included; adapter modules should load callback dependencies eagerly.
- Session wakeup tools schedule only one-shot reminders after confirmation.
  Native session events retain schedules and claims; `sessions watch` is a
  foreground CLI process. A due event never resumes a session, widens its saved
  permissions or bypasses normal run approval. Operations serialize per wakeup
  within one host, and the native worker holds an exclusive workspace lock;
  another worker for that workspace fails to open until the lock is released
  and the host retries.
- Imported resources, skills, workflows, MCP metadata, and task-board documents
  remain inert until an explicit command selects an operation. Passive resource
  and registry discovery never runs a workflow, starts an MCP process, or
  launches a task; explicit MCP connect/refresh/call commands show a summary
  before contacting or launching the selected server.
- Machine-readable output is separate from diagnostics and must not mix log
  lines into JSON or JSONL stdout.
- Run completion may also be gated by declarative acceptance rules. VS Code
  reads `codingagent.acceptanceRules`; the CLI accepts `--acceptance-rules-file`
  for new runs. The native session stores these rules and requires fresh,
  matching tool-result evidence before accepting `outcome: complete`; resume
  retains the saved rules.

## Parity areas

The acceptance target is the complete RabbitHole extension surface, grouped
below so omissions can be reviewed and closed incrementally.

| VS Code surface | Headless CLI equivalent | Status |
| --- | --- | --- |
| Chat runs, `/goal`, `/plan`, `/build`, `/review`, `/agents`, saved sessions, resume, stop, session trace, changed-file receipts, command output, result ZIP, workspace snapshots, history compaction and next-step prompts | `run --goal` accepts the five run-focused slash aliases; built-in `run|resume --media-output DIR` saves bounded generated images as new workspace files; `resume`, `sessions [delete SESSION_ID]`, `sessions search SESSION_ID QUERY [--limit N]`, `show`, `changes SESSION_ID`, `context`, `output`, JSON `export`, confirmed native `package SESSION_ID --output`, `followups SESSION_ID [--include-pull-request]`, `snapshot list|create|show|restore|delete`; `SIGUSR1`/Windows `SIGBREAK` requests a pause after the active built-in action; Ctrl-C/TERM interrupts | Partial: run/session CLI including reviewed saved-session deletion, bounded BM25 search over retained conversation/tool logs with redacted previews, and session-specific changed-file receipts, explicit action-boundary pause signaling, compact history, session-scoped paged `read_tool_output` for large redacted result previews, output inspection, snapshots, bounded next-step prompt drafts for completed sessions and core run-focused slash aliases are exposed; runtime qualification pending, editor chat controls and results UI absent |
| Interactive terminal access to the six VS Code webview areas | `rabbithole tui` backed by the optional Rust `rabbithole-tui` binary with Ratatui/Crossterm | Partial: keyboard navigation covers RabbitHole chat, Agent Resources, Workflow Designer, Agent Profile, Agent Multiplexer and RAG Integrations; curated actions plus direct CLI argument entry reuse existing host commands and approval prompts. This is a terminal navigation and command surface, not a port of every editor-only interaction; host-level coverage and runtime qualification remain open |
| Provider routes, role models, retry/recovery, response review, usage | Primary relay/OpenAI-compatible route; optional Plan, continuation, readiness evaluator, Decision Model and completion Judge routes; Research & RAG route for Agent Profile drafts, RAG source proposals and `research synthesize --input REQUEST.json [--output BRIEF.json]`; standalone `research docs --query QUERY` for reviewed public documentation lookup; `--decision-mode` and `--judge-mode`; `run --multi-agent --multi-agent-config roles.json` and built-in `multiplexer run|run-queue|run-due --multi-agent-config roles.json` with bounded pod/role settings and saved-session policy; `trail SESSION_ID` and `trail verify FILE`; `isolated-agent IMAGE@sha256:DIGEST COMMAND [ARG ...]` for an explicitly selected network-disabled Docker agent executable; `review SESSION_ID` with optional review-route overrides; `--recovery-output PATH` for sanitized reports on failed built-in `run`/`resume`; `--media-output DIR` for opt-in provider-generated images; `usage report --price-schedule FILE`; retries and provider-reported usage fields | Partial: headless review, Decision Model/Judge routes, bounded delegation, invocation-supplied pod/role configuration for new top-level and built-in task runs/batches, workspace and global persistent fleet definitions shared with VS Code, metadata-only Agent Trail export/integrity verification, digest-pinned no-network Docker command execution, sanitized provider recovery reports on direct run/resume failures, and interactive CLI recovery prompts that can append a user-authored follow-up and resume the saved session with its existing permissions; Research & RAG routing for profile drafting, direct chunk proposals and tool-free synthesis of caller-supplied bounded excerpts with validated source IDs, standalone query/result reviewed documentation lookup with selected bounded public-page fetch in CLI and VS Code, optional cost estimates based on provider-reported tokens and caller-supplied per-model rates, possible prompt-cache-collapse diagnostics from two seven-day provider-reported windows, and opt-in bounded inline PNG/JPEG/WebP saving through VS Code save dialogs or CLI `--media-output` are exposed; runtime qualification is pending; response picker and Dockerized remote-provider agents remain open |
| Personas, skills, project rules, prompt workflows, specification drafts, attachments, diagnostics and changed-file context | `agents`, `skills`, `workflows`, `specification draft --input REQUEST.json [--output DRAFT.md] [--format markdown|json]`, `--attach`, `--profile`, `run|resume --editor-context-file [--live-editor-context]`, `review SESSION_ID --diagnostics-file`, `run --goal "/goal|/plan|/build|/review|/agents"`; run prompts resolve `@file:`, `@skill:`, `@agent:`, `@memory:`, `@changes` from workspace Git status (and native session change receipts on resume) and `@workspace` from a bounded top-level inventory, plus `@selection`/`@problems`/`@symbols`/`@references`/`@definition`/`@typeDefinition`/`@implementation` from supplied editor snapshots | Partial: bounded tool-free specification generation uses the shared questionnaire/validation protocol and an explicit route, needs only Node and a provider (no native worker or project inspection), and writes only when an output path is supplied; supplied editor-context snapshots and VS Code export are implemented. The VS Code Start/Stop Live CLI Editor Context Sync commands refresh a bounded temporary snapshot, and the CLI reloads it on each model turn. Live selection is capped at 16 KiB, an explicitly allowed active dirty buffer at 32 KiB, diagnostics at 80, document paths at 30, and active-document language-server symbols, cursor references, definitions, type definitions and implementations at 100 each; the snapshot is capped at 256 KiB. CLI `@selection`, `@problems`, `@symbols`, `@references`, `@definition`, `@typeDefinition`, `@implementation`, `@buffer` and `@buffers` consume snapshots; non-run editor interactions and direct LSP queries are available via the language-server command; webview interactions remain open |
| Agent Profile ontology aliases, semantic workflow stages/transitions, scoped constraints, new-run permission defaults and reviewable settings | `profile new|edit|validate|read|instructions|draft`; `profile settings capture PROFILE SETTINGS --output PROFILE-OUT`; `profile settings render PROFILE --output SETTINGS-OUT`; `run --profile` | Partial: blank profile creation, validated file-based edits including credential-filtered `configuration.settings` snapshots, portable capture from exported VS Code settings and reviewable supported-settings snippet rendering, profile reading/model-context selection, permission defaults for new Build runs and tool-free Research & RAG drafting with primary fallback are exposed; live VS Code settings capture/apply and extension workspace activation remain editor-only |
| Native tools, managed scripts, Python environments, project knowledge, workflows, memory | `tools [groups|group PURPOSE_GROUP|search QUERY|show TOOL_NAME] [--offset N --limit N]`, per-run native/browser tool selection with repeatable `--tool-name`, explicit `tool SESSION_ID|new TOOL_NAME JSON`, `scripts list|read|write|delete|run SESSION_ID`, optional Python SDK-backed `python-env list|status|create|install|uninstall|packages|freeze|remove`, knowledge and memory subcommands, and `run|resume|multiplexer run|run-queue|run-due --project-memory` | Partial: per-run tool allowlists, selected browser tools with local per-action approval, staged purpose-group tool discovery and paged query/exact-name lookup, session script operations, workspace-scoped reusable tool discovery/read/revision-checked save/allowlisted execution through explicit native calls, optional Python 3.10+ environment management through the existing SDK runtime (command exposed; runtime qualification pending), revision-checked graph management, and opt-in bounded memory recall for built-in sessions are exposed |
| MCP resource discovery, explicit HTTP/stdio connections, tool controls | Public registry discovery through `resources sources`; `mcp connect|list|refresh|tools|enable|remove|call`; `run --mcp CONNECTION_ID`; `workflows run ID --mcp CONNECTION_ID` | Partial: `workflows run ID` can execute a model-directed visual workflow with explicitly selected CLI MCP connections and per-call approval; CLI storage remains separate from VS Code SecretStorage, deterministic relay execution remains native-tool-only, and credential migration remains open |
| Agent Resources global library and workspace resources | `resources`, `skills`, `agents`, `workflows` with project/global scopes; `resources session list|set|agent`; invocation `--enable-agent|--enable-skill|--enable-tool` and `--disable-agent|--disable-skill|--disable-tool`; `workflows edit ID OPERATIONS.json --scope project|global --expected-hash SHA256`; `workflows edit-n8n ID OPERATIONS.json --scope project|global --expected-hash SHA256`; `workflows export ID --output FILE`; `workflows validate ID`; `workflows save-n8n ID FILE`; `workflows prompt ID [--output DRAFT.md]`; model-directed `workflows run ID [--input INPUTS.json] [--mcp CONNECTION_ID]`; `workflows run-relay ID --input INPUTS.json`; `workflows publish-n8n ID` with env-based credentials and inactive-by-default publication | Partial: invocation-scoped and saved-session enable/disable controls, revision-checked native workflow metadata/node/edge/order edits and n8n workflow/node/typed-connection edits, native/n8n structural validation reports with errors, warnings and dependency layers, validated n8n JSON import/replace/export, reviewable prompt-draft output for native and n8n workflows, model-directed native workflow sessions with typed inputs and selected MCP connections, confirmed 1–16 step local-relay execution with audit sessions, and n8n publishing for saved JSON resources with revision-checked remote ID persistence are exposed; host/runtime and remote API qualification remain pending; persistent CLI session policy is stored in native event history and does not migrate VS Code workspace-state toggles; visual graph presentation remains editor-only |
| Multiplexer team planner, board, task queue, retries, approvals, schedules, delegation, worktrees, external CLIs, tracker sync and external MCP receipts | `multiplexer plan --goal INTENT --output FLOW.json [--template-file TEMPLATE.json]`; local board operations, typed prerequisite input/output schemas, task comments and inbox handoffs; Flow exchange; `multiplexer tracker sync|publish`; `multiplexer mcp {configure --agent-name NAME|list|receipts CLIENT_ID|revoke CLIENT_ID}`; configured clients can run the shipped stdio server with `--direct`; `multiplexer stop|pause`; `multiplexer answer|resolve`; `multiplexer retry|recover|reconcile`; prerequisite-aware `multiplexer run-queue` with invocation-only `--parallel-cli|--parallel-builtin` and `--parallel-limit`; `multiplexer schedule|unschedule|run-due|watch`; `multiplexer worktree prepare|inspect|diff|hunks|apply-hunks|merge|close|setup|teardown`; built-in and detached or foreground-terminal external CLI runs inside prepared task worktrees; `multiplexer factory validate|authorize|prepare|run|integrate|verify|review|publish-run`; legacy `factory publish TASK_ID` when policy does not require independent review | Partial: the shared three-round no-tools team planner writes an inert reviewable Flow file after model approval, optionally applying a bounded validated task template, and existing revision-checked Flow import adds only drafts after its own confirmation; revision-checked local edits, typed dependency data ports with schema compatibility checks, validated structured task results, handoff inbox, comments, paused built-in question answers, temporary tool-free task-resolution chat for paused, failed or interrupted built-in sessions, identity-checked pauses for individual running headless built-in tasks, reviewed interrupted CLI retries, saved `autoApproveRun` handling for built-in task launches, sequential and bounded parallel prerequisite-aware queue runs (`--parallel-cli` uses clean detached worktrees; `--parallel-builtin` uses distinct prepared worktrees) with serialized task-scoped board commits, explicit one-time schedules, due-run processing and a foreground `multiplexer watch` loop that rereads schedules and uses the same approval rules, built-in and detached or foreground-terminal CLI task runs, invocation-supplied custom roles and budgets for new built-in task runs and batches, saved role policies for resumed sessions, supervisor and verified child-process stop, local Git worktree lifecycle, reviewed hunk adoption and setup receipts, revision-guarded explicit reconciliation plus automatic startup reconciliation for verified headless-owned attempts and detached CLI receipts, safe one-time restart through explicit recovery and opted-in automatic startup retry for detached CLI tasks after verified process exit, prerequisite, setup-receipt and clean-worktree checks, result approval, inert Flow exchange, revision-checked tracker import/refresh with provider pagination up to 10 pages plus confirmed title/goal publish through the local Suite bridge with one-shot source JSON and hidden per-action tokens, and headless external MCP client creation, identity/receipt review, revocation and direct local-board stdio tools are exposed; headless software-factory authorization pins spec, policy, requirement coverage, task graph, task permission snapshots and a clean origin base SHA in a private manifest; pinned task worktrees can be prepared; plan-generated task DAGs run sequentially under live elapsed-time and model-call budgets, and completed commits integrate by DAG order into a separate candidate, checks run on the integrated SHA, a separate review route is human-accepted, and draft GitHub PR publication is confirmed and records uncertain writes before the external action; the per-task path remains available only when independent review is not required; requirement-map quality qualification and shared-board run-level execution remain open; live GitHub/editor qualification is open; the fixture-only offline orchestration demo was accepted for its narrow scope and does not qualify live providers, checks, review, publication, or production readiness; startup reconciliation, automatic restart, parallel queue runtime, and live tracker provider qualification remain pending; OS service installation; automatic shared-board sync and direct shared-state runs remain open |
| RAG profiles, staged sources, chunk proposals, indexing and search | `rag profiles|tool|sources|targets|records|index`; `rag sources propose [--research-* | --relay-worker]`; opt-in active search with `run --rag` | Partial: CLI profile activation, local relay worker batches with retained no-tools audit sessions, staged-source proposals with a separate Research & RAG purpose route (falling back to primary), and confirmed indexing/search are exposed; CLI credentials and profiles remain separate from VS Code SecretStorage/settings, and runtime qualification remains pending |
| Shared workspace setup, migration, sync and conflict resolution | `shared configure|status|connect|verify|sync|migrate-files|conflicts|resolve|recover-lock`; `shared board status|migrate|import|publish|conflicts|resolve`; `shared sessions status|migrate|conflicts|resolve|import|publish`; read-only `shared factory list|inspect RUN_ID` | Partial: private CLI config with env-based credentials, confirmed schema setup, workspace-file sync/migration, one-time local board and session migration, revision-guarded shared-board import into an empty local board and full-board child publication, remote file/board/session sibling conflict inspection/resolution, conflict-free shared-session import into the native local store, resumable local sessions and expected-parent child revision publication, identity-checked local sync-lock recovery, and head/registry based factory-run listing and transition inspection are exposed; local factory stages do not use shared run persistence, while automatic shared session/board sync and shared-board task runs, portable task/candidate Git bundles, task worktree/runtime/project-memory/browser-flow/follow-up migration, VS Code SecretStorage reuse and provider qualification remain open |
| Project memory, browser flows, browser automation, desktop input and screenshot assets | `memory list|search|read|save|delete`; selected `browser_*` and `desktop_*` tools; `--desktop-adapter PATH`; VS Code `codingagent.desktopAdapterPath`; `--input-modalities text,image` for built-in run/resume, Telegram and Multiplexer task runs; `browser-flows list|export|import` | Partial: headless per-action browser tools, safe flow recording/replay, retained screenshot artifacts, opt-in image attachment for approved screenshots on routes declared image-capable, and explicit trusted CommonJS desktop drivers with separate approval for every capture/input are exposed for single-agent Build runs; the CLI rejects multi-agent combinations before module loading. Desktop screenshot bytes are kept out of tool history and attached only to image-capable routes; text-only drivers may return bounded OCR/accessibility descriptions. Desktop drivers are not bundled and actual OS adapter qualification remains open; browser login profiles/general workflow UI remain open |
| Configuration archive, Telegram bridge and local provider secrets | `configmanager.sh collect|inspect|restore` with optional browser/editor bridges; `telegram serve|status|disconnect`; RabbitHole provider routes through explicit CLI flags and environment variables | Partial: file-based configuration archives can be collected, inspected and restored by CLI; browser storage and VS Code SecretStorage exchange still require the live extension bridge and browser helper. RabbitHole headless routes accept environment credentials and do not persist provider keys, but cannot read or remove keys from VS Code SecretStorage. Paired Telegram status/session/run/resume/pause/stop, task status and identity-checked pause for a single running headless built-in task, plus locally approved active-task stop, are available through a foreground Node process; only one poller may own a storage directory, status reports token/pairing/service presence, and disconnect stops the poller before clearing pairing state. Direct CLI management of VS Code provider secrets remains open |
| Browser-login web providers and editor-only web response picker | Explicitly unavailable without a headless browser/session adapter; no graphical login is implied | Unavailable |
| Workspace-authored Agentic Evals | `multiplexer evals list|show|import|export|delete|report|run` | CLI suite execution creates one normal built-in Multiplexer task and separate committed-HEAD worktree per case, runs sequentially through host approvals and verification receipts, retains run reports in the shared compare-and-swap record or workspace-local store, and never merges task changes. `report` reconciles outcomes when the complete task set is on the current board; it preserves the latest shared snapshot and explains the limitation when reporting a run owned by another install |
| Editor diagnostics/selections and webview-only interactions | `--editor-context-file [--live-editor-context]` accepts bounded `codingagentlib/vscode-editor-context/v1` metadata, selected text and explicit unsaved-buffer excerpts; `language-server COMMAND --allow-command COMMAND --path FILE --method METHOD` issues one bounded direct LSP request; VS Code exports a reviewable snapshot or streams updates to a temporary file through **RabbitHole: Start/Stop Live CLI Editor Context Sync** | Partial: live diagnostic/open-document/selection snapshots can be exported or refreshed for each CLI model turn. The headless LSP client requires an exact executable allowlist match and a separate command confirmation, supports document symbols, definition, type definition, implementation, references, hover and workspace symbols, and bounds source files, arguments, timeouts and results. A dirty active buffer requires separate consent and is capped at 32 KiB. Webview interactions remain unavailable |

### Direct headless language-server queries

`language-server` starts a single explicitly allowlisted executable with
`spawn` (never a shell), sends one bounded LSP request, then shuts down the
process. The user must confirm the displayed command, arguments, workspace,
file, method and position; `--yes` is an explicit confirmation. Supported
requests are `textDocument/documentSymbol`, `textDocument/definition`,
`textDocument/references`, `textDocument/hover` and `workspace/symbol`.
Workspace file inputs must resolve inside the workspace and be at most 1 MiB;
server arguments are limited to 32 entries/16 KiB, request timeout is 100 ms
through 60 seconds, and JSON result output is capped at 256 KiB. Server stderr
is bounded and secret-redacted. The command does not apply workspace edits or
open documents and does not provide a sandbox for the trusted server process.

Each group must document its permissions, persistence location, required
dependencies, unsupported VS Code-only context, and whether an operation can
change workspace files or contact a remote service. Task scheduling must remain
opt-in and disclose that a closed terminal cannot run a scheduled task.

`safety scan --stdin [--filename NAME]` accepts at most 4 MiB from standard
input for local text and artifact triage without writing a temporary file. The
optional simple filename selects extension-based artifact checks; the default
is `stdin.txt`. Findings remain advisory and retain the same exit codes as file
scans.

For `multiplexer run`, task queues/schedules and `multiplexer factory run`,
`--profile PATH` applies `worktreeManagement.backend` to the prepared task
worktree. `inherit` mirrors task files and runtime/session state when the CLI
Shared Database is configured, `local` skips those mirrors, and `database`
requires that configuration. Built-in tasks checkpoint after each action;
external CLI tasks synchronize after process exit. Conflicts pause or fail the
task for review. The board and Git metadata remain local, and this does not make
Git worktrees portable.

## Current implementation

The first CLI implementation is in `codingagentlib/vscode/src/cli.cjs` and
`headless-host.cjs`, with resource operations in `cli-resources.cjs`, local
snapshot and project-memory operations in `cli-workspace.cjs`, project graph
operations in `cli-knowledge.cjs`, MCP storage/commands in `cli-mcp.cjs`, and
local task-board/Flow operations plus three-round no-tools team planning in
`cli-multiplexer.cjs`. It covers
native Coding Agent run/session operations, tool discovery, explicit session
tool calls, native result ZIP export, independent review of saved session
evidence, bounded completed-session next-step suggestion drafts, global resource
management, workspace skills/personas, Agent Profiles, attachments, native and
n8n workflow graph edits and prompt operations, validated n8n JSON import/export, confirmed `workflows run` model-directed sessions and `workflows
run-relay` execution with relay audit sessions, saved n8n REST publication, plus selected HTTP/stdio MCP servers with confirmed
tool definitions and per-call approval. MCP connections and RAG profiles use
separate private CLI stores and do not migrate from VS Code SecretStorage. RAG
support includes staged local sources, reviewed chunk proposals, confirmed
remote indexing/record operations, active CLI profile selection, and explicit
read-only search for a run. `rag sources propose --relay-worker` uses the active
loopback relay model profile for bounded parallel no-tools proposal sessions.
`research docs` performs a standalone bounded DuckDuckGo documentation search,
then requires a separate review before fetching selected public page URLs through
the existing SSRF-resistant fetcher. It returns untrusted excerpts and does no
model synthesis. `research synthesize` also uses the Research & RAG route or primary fallback to
synthesize 1–5 caller-supplied excerpts without tools or URL fetch, validating
every returned source ID. Direct proposals can use `--research-*` or
`CODINGAGENT_RESEARCH_*`, falling back to the primary route; relay-worker
proposals use only the relay's active model profile. It includes local project personas,
skills and instruction files in model context. It also exposes local snapshots,
project-memory note operations and opt-in recalled snapshots, revision-checked local Multiplexer board and Flow edits,
session-local managed script operations, supplied editor-context snapshots,
independent review, compact model history with `context SESSION_ID` preview,
project knowledge graph management, optional Python SDK-backed environment list,
create, package install/removal, package inspection and lock export,
sequential built-in and detached or foreground-terminal external CLI Multiplexer
task execution, tool-free task-resolution chat with bounded saved-session context and separate explicit follow-up runs, typed prerequisite data ports and schema-validated structured
task results, explicit task answers and one-time schedule/run-due commands that require an
active CLI invocation, runtime-aware task recovery and result approval,
per-run Decision Model and completion Judge modes/routes, and
evidence-bound one-time continuation/evaluator handoff roles. The `review`
command sends bounded session evidence, captured before/after file contents and
optional workspace-relative editor diagnostics to a no-tools reviewer request.
Provider-reported token usage is returned and retained in a bounded local ledger.
`usage report --price-schedule FILE` estimates spend from optional caller-supplied
per-model token rates and reports possible prompt-cache collapse only when both
seven-day windows have sufficient provider-reported cache data; provider billing
rules and causes of cache-rate changes are not inferred. Public
resource discovery returns inert candidates/drafts. Shared database file operations live in
`cli-shared.cjs`: configuration and per-workspace synchronization cursors are
private CLI files, credentials come from a named environment variable, schema
setup requires confirmation, and workspace file sync/migration and remote
file-revision conflict resolution reuse the existing store and sync adapters.
Shared board commands inspect remote branches, migrate the local board once,
import a reviewed shared revision into an empty local board, publish a complete
local board as a child of a reviewed shared revision, and resolve conflicts by
choosing a saved revision. Import and publish require both the reviewed local
board revision and shared revision, confirm the full task-data transfer, and
retain concurrent revisions as conflicts. They do not automatically synchronize
subsequent board edits or run tasks from shared state. Shared saved sessions can
be migrated with the native worker and
inspected or resolved by branch. `shared sessions import` loads a conflict-free
validated snapshot through the native worker; ordinary local `resume` can then
continue it. `shared sessions publish` verifies the local event prefix and
appends an immutable child of the explicitly reviewed shared revision. This
synchronization is opt-in; local resume does not write to the shared store
automatically, and the session copy currently excludes task-worktree scopes.
Task worktrees, runtime files, project memory, browser flows and follow-up
suggestions are not migrated or synchronized. The CLI does not reuse VS Code
SecretStorage or supply provider-level multi-writer fencing. Shared session and
board writers can race at the provider; competing immutable revisions are
retained and surfaced as conflicts rather than overwritten.
The paired Telegram bridge has a CLI adapter in `cli-telegram.cjs`. It keeps
the bot token in the configured environment variable, stores pairing and update
offset state in a private local directory, and requires local terminal approval
for phone-initiated run/resume requests and active CLI task stop. A process-
identity lock allows one poller per storage directory; `telegram disconnect`
stops that poller before it clears pairing and update-offset state. It must
remain in the foreground; actions requiring local approval fail closed without
a TTY. Phone task commands expose status, identity-checked pause for one running headless built-in task, and locally approved stop for a running external CLI task. A task in a parallel built-in batch must be paused from its original CLI terminal because the process signal applies to every active built-in task.
The CLI does not yet satisfy the full parity table above.
Headless runs expose optional bounded advisory model collaboration through
`--collaboration-mode` and purpose-selected `--collaboration-members`; this shares
the native session event store and host credential resolver. VS Code chat's
regular chat and the built-in factory runner expose `codingagent.modelCollaboration`
using existing purpose routes. Both extension and CLI integrations remain
subject to host-level qualification.
`export` writes session JSON; `package` uses the native worker result ZIP and
asks before copying it to the requested destination.
Profile drafting uses no tools and validates selections against the local/global resource catalog. Workflow graph edits accept a bounded inert operation file, validate the resulting DAG, require the listed resource hash and local confirmation, and save the canonical native format; they do not execute the workflow. New parity areas remain unqualified until host-level coverage and evidence are recorded.

## Acceptance

- Built-in CLI runs start the same platform-matched `codingagent-worker` used
  by the VS Code host and fail with a build instruction when it is unavailable.
- `sessions delete SESSION_ID` reads the saved session and displays its
  redacted summary and status before requiring terminal approval or `--yes`.
  The native worker rejects deletion while the session is running; deletion
  removes the saved conversation and its audit history.
- `multiplexer mcp configure --agent-name NAME`, `list`, `receipts CLIENT_ID`
  and `revoke CLIENT_ID` use the existing extension storage directory through
  `--multiplexer-mcp-storage` or `RABBITHOLE_MULTIPLEXER_MCP_STORAGE`. Setup and
  revocation require terminal confirmation. The generated stdio configuration
  starts `multiplexer-mcp-bridge.cjs --stdio CONFIG --direct`, which serves the
  selected local board without VS Code or the native worker. Tokens stay in a
  private client file and are omitted from stdout; revocation removes that file
  and subsequent direct or extension-host board-tool requests reject the identity. Receipts
  remain available after revocation.
- `changes SESSION_ID` returns the native worker's changed-file receipt for an
  existing session. It does not derive changes from Git status or unsaved editor
  buffers.
- No module imported by the CLI requires the `vscode` package.
- `multiplexer evals list|show|import|export|delete|report` reads and writes the same configured shared evaluation record as the extension, or the workspace-local Evals store when no shared config is requested. Imports and deletes require confirmation unless `--yes` is supplied, use revision checks, and do not trigger model execution. `multiplexer evals run SUITE_ID --expected-revision REV` requires suite approval, creates isolated task worktrees from one committed HEAD, executes cases sequentially through the normal host task runner and records verification receipts and run outcomes. It never merges case changes. Export contains only the suite definition; reports aggregate only available per-case calls, elapsed time and provider-reported tokens.
- The CLI exposes run/resume/list/show/export/package, health/tool discovery,
  explicit native tool calls, Agent Resources operations, workspace
  skills/agents/workflows, profile files, workspace attachments and explicit
  HTTP/stdio MCP connection management without starting a GUI or HTTP listener.
- Build runs with `--allow-commands` and an executable allowlist expose bounded
  background command start/inspect/cancel tools. Each launch requires interactive
  approval of its executable, literal arguments, working directory and timeout,
  even with `--yes`. Jobs are session-scoped, limited to four per session and
  sixteen per host process, and survive normal host restarts through a detached
  supervisor. VS Code persists jobs in global extension storage; CLI uses its
  OS state directory by default and the selected global storage when supplied.
  Command-sandbox runs do not expose host-process background jobs; cancellation does not prove that
  command side effects were undone.
- VS Code setting `codingagent.structuredOutputEnabled` and CLI flag
  `--structured-output` opt in to a read-only `generate_structured_output` host
  tool. It validates JSON against the SDK schema subset, uses at most three
  attempts per invocation and 20 nested model calls per run, and is available
  in Plan and Build without command permission. Results remain untrusted data.
- The built-in CLI accepts `--code-mode` only for `run` and `resume`, requires
  Build mode plus `--allow-command node` or `--allow-command nodejs`, and checks
  that requirement before opening the run. `run_code_mode` is also selectable
  with `--tool-name`; by default each generated step is separately approved and
  runs in the Linux Bubblewrap no-network workspace boundary. The default local
  backend fails closed when Bubblewrap or a supported Node.js executable is
  unavailable and is unavailable in command-sandbox runs.
- An absolute `--workspace-backend-adapter PATH` can select a trusted
  `workspace-backend-v1` module for Code Mode. It requires `--code-mode`, a
  single-agent Build run and an allowlisted Node.js command; every generated
  code step gets its own interactive approval, including with `--yes`. The CLI
  also requests a distinct interactive approval before invoking the adapter
  factory or preparing a backend, since initialization may transfer workspace
  data or perform remote operations. This preparation approval is not bypassed
  by `--yes`.
- `sessions wakeups [SESSION_ID]` lists persisted one-shot session reminders;
  `sessions watch [SESSION_ID]` restores pending timers and waits in the
  foreground. Due notifications do not start model calls. Wakeup creation
  requires interactive confirmation even with `--yes`, and session permissions
  remain unchanged. Per-wakeup operations serialize within one host process;
  a competing native worker for the same workspace is rejected by the workspace
  lock; retry after the current worker exits.
- Provider failures from built-in `run`/`resume` print the shared sanitized
  recovery-report schema to stderr; `--recovery-output PATH` writes a new-only
  JSON file. In an interactive terminal, the user may explicitly append a
  follow-up and resume the saved session after reviewing the report. Resuming
  retains saved permissions and requires a separate confirmation; `--yes` does
  not approve recovery resumption. The report contains bounded session,
  retry/token and history-view metrics, and omits credentials, endpoints,
  prompts, response bodies and raw exceptions. Recovery JSON must not
  contaminate JSONL stdout.
- `resources session list|set|agent` reads and updates bounded native session
  resource policy events. Writes require confirmation, reject completed,
  running or pending-turn sessions and affect later CLI, built-in Multiplexer
  and Telegram resumes. One-run enable flags may override saved disables; VS
  Code's separate workspace-state switches are not migrated.
- Optional `python-env` management invokes the existing Python SDK CLI with a
  literal argument vector, requires Python 3.10+ plus an installed SDK or source
  checkout, and retains the SDK's private `.suite-agent/pyenvs` environment
  store. It does not start the native worker or a model request.
- `research docs --query QUERY` sends the query to DuckDuckGo only after
  confirmation, then requires a second review before fetching selected public
  result URLs. Fetches use the existing public URL guard and bounded excerpt
  projection. Results are untrusted reference data; no model, workspace context
  or local persistence is involved.
- `research synthesize --input REQUEST.json [--output BRIEF.json]` reads a
  bounded request containing one to five caller-supplied HTTP(S) source excerpts
  and sends it to the Research & RAG route or primary fallback after confirmation
  or `--yes`. It has no tools, does not fetch URLs or inspect the workspace, and
  does not start the native worker. Returned source IDs are checked against the
  supplied IDs; an optional JSON brief is written to a new file only. Aside from
  that explicit output, the command creates no local persistent state.
- `workflows run-relay` accepts only validated native tool workflows, uses a
  loopback HTTP relay configured for the selected workspace, validates bounded
  typed JSON inputs, preflights static tool permissions, and displays a redacted
  workflow/input/permission summary before confirmation. Saving a new relay
  revision and enabling its required edit/command permissions occur only after
  confirmation; commands remain checked by the relay's executable policy.
  Ctrl-C signals relay cancellation, records partial audit state and exits with
  status 130. The command does not start a model request or native worker.
- `workflows run` accepts a validated native visual workflow, validates its
  declared inputs, requires Build mode, embeds the ordered step configuration
  in a bounded new-run goal and uses the ordinary CLI run approval, session
  permissions and audit. The workflow graph guides the model; the CLI does not
  independently schedule each graph step. When `--tool-name` is supplied, all
  workflow MCP references must be included and the selected list limits exposed
  tools.
  MCP-backed steps require explicit `--mcp CONNECTION_ID` selections plus
  `--allow-commands`; selected schemas are reviewed before model submission and
  each proposed MCP call still requires interactive approval, including with
  `--yes`. This model-directed path does not alter deterministic `run-relay`
  behavior or grant additional tools, edit permission or command permissions.
- `workflows validate ID` reads a saved project/global workflow and returns a
  JSON report with native or n8n engine, validity, structural errors, warnings
  and dependency layers. Invalid reports exit with status 2; validation does
  not start the native worker or contact a model or remote workflow service.
- MCP run tools require an explicitly selected enabled connection, saved
  command permission, reviewed schemas and a separate interactive confirmation
  for every model-proposed remote call. MCP credential storage is private and
  separate from VS Code SecretStorage. Without an executable allowlist, native
  terminal tools are omitted from MCP runs; `--allow-command` values opt into
  native command tools separately.
- RAG profiles and source copies use private CLI storage. Remote indexing and
  record writes require an interactive confirmation or explicit `--yes`; RAG
  model proposals have no tools, and `run --rag` displays the selected read-only
  provider endpoint and collection before sending the run. `rag profiles
  activate` changes only the private CLI active provider. `rag sources propose
  --research-*` selects the Research & RAG route for direct proposals, with the
  primary route as fallback. `rag sources propose --relay-worker` contacts only
  a loopback Suite relay after confirmation,
  selects its active model profile, starts bounded no-tools worker sessions,
  records each proposal for review, and cancels outstanding requests on Ctrl-C
  or TERM. It does not update VS Code RAG settings or VS Code SecretStorage.
- Browser-flow archive import/export uses the CLI's workspace-hashed flow
  directory and the bounded versioned flow schema. Imports select one archived
  workspace, merge without deleting, skip identical IDs, reject conflicting
  IDs, and confirm the exact additions. Flow validation excludes credentials,
  query strings, fragments and saved typed values.
- `workflows edit` accepts 1–100 declarative metadata/node/edge/order operations
  from a regular JSON file no larger than 64 KiB. It edits native visual
  workflows only, validates all node fields and the final DAG, requires an
  explicit project/global scope and the resource SHA-256 shown by `workflows
  list`, and requires confirmation before saving. It does not execute workflow
  steps.
- `workflows edit-n8n` accepts 1–100 declarative workflow/node/typed-connection
  operations from a regular JSON file no larger than 64 KiB. It preserves
  n8n-specific node data and branch connections, validates the final graph,
  requires an explicit project/global scope and the resource SHA-256 shown by
  `workflows list`, and requires confirmation before saving. It does not publish
  or execute the workflow; visual graph presentation remains editor-only.
- `workflows save-n8n` validates a bounded n8n workflow file and stores it as an
  inert project/global resource; project replacements require the listed source
  path and SHA-256, while global replacements require the listed entry SHA-256.
  `workflows export` writes an existing project/global JSON resource to a new
  file. Neither operation publishes to n8n or executes the workflow.
- Workspace snapshot restore displays the complete affected-path list and asks
  before overwriting or deleting workspace files. Project-memory writes and
  deletes use the existing revision-checked store and require confirmation.
- Shared CLI configuration contains provider location and logical IDs only;
  API credentials come from a named environment variable. Schema setup,
  workspace-file migration/sync and conflict resolution show the target and
  require confirmation. Workspace files remain local; concurrent shared
  revisions stay visible. A stale local sync lock is removable only after
  verifying that its recorded process identity is gone.
- Shared Multiplexer board migration holds the local board-update lock, verifies
  that the reviewed local revision stayed unchanged, refuses to overwrite a
  different shared board, and reads back the immutable board revision. Board
  import is restricted to an empty local board and a single reviewed remote
  head; it requires both local and shared revisions, rejects running remote
  tasks, confirms the copy, and uses the local board's revision-checked writer.
  Board publication rejects running local tasks, requires the reviewed shared
  revision to remain the single head, confirms the full board transfer, and
  appends and reads back an immutable child revision. Conflict resolution
  rereads the reviewed branch set after confirmation. These operations are
  explicit transfers; automatic synchronization and running tasks directly
  from shared state remain open.
- Shared-session migration reads local sessions through the native worker
  without a model route, writes immutable event pages and a manifest, and reads
  the session back for verification. Import requires a conflict-free validated
  snapshot and uses the native import operation to create a paused local copy.
  Publish requires the reviewed shared parent revision and a local event history
  that extends it, confirms before writing immutable child pages, and reports
  concurrent writers as conflicts. Ordinary CLI list/run/resume commands do not
  fetch or publish shared sessions automatically.
- Telegram tokens are never copied into CLI pairing state; phone run/resume and
  active CLI task-stop requests require local terminal approval even when
  `--yes` is set. Only one service may poll a storage directory at a time;
  `telegram status` exposes token presence without its value, and disconnect
  gracefully stops the service and clears pairing/update-offset state.
- `multiplexer plan` validates a bounded three-round proposal with the shared
  TeamPlanning module, uses only bounded local Git facts and available agent
  names, confirms before sending to a configured Planning or primary model route,
  and writes a new Flow JSON file without changing the board. Planning audit
  metadata is inert; the existing Flow import separately checks the board
  revision, confirms, and creates drafts without starting tasks.
- Local Multiplexer board mutations require the current board revision and a
  confirmation; queueing changes task state but does not execute it. Flow import
  creates inert task drafts and export omits run state. Task messages and
  comments remain on the local board; accepting an inbox item only marks it for
  later task context and never starts the task.
- `multiplexer plan --goal INTENT --output FLOW.json` runs the shared three-round
  no-tools planner through the explicitly configured Planning or primary model
  route after confirmation. It reads only bounded local Git and agent-name
  facts, optionally reads one bounded task-template JSON file and custom-role
  configuration, does not start the native worker or mutate the board, and
  writes a new inert Flow file. A later `multiplexer flow import` separately
  validates the bundle, checks the reviewed board revision, confirms, and
  creates drafts only.
- `multiplexer factory plan --spec SPEC.md --policy-file POLICY.json --output PLAN.json`
  asks for confirmation, then uses a three-round no-tools Planning route over the
  pinned specification, policy summary and bounded repository file inventory.
  It writes an inert plan containing task drafts, requirement-to-task/check
  coverage with a rationale for each mapping, assumptions and unresolved
  questions without changing the board.
  `factory import-plan --input PLAN.json --expected-revision REV` pins the same
  spec/policy files, confirms the exact plan and adds draft tasks only. The plan
  JSON can then be passed as `--coverage-file` to `factory authorize`; unresolved
  questions block authorization.
- `multiplexer factory validate --spec SPEC.md --policy-file POLICY.json`
  validates bounded inputs without changing the board and reports command
  execution readiness from a Bubblewrap version/namespace preflight plus the
  effective task and required-check executables. It does not run policy checks.
  The report separates input validity from execution readiness and returns
  `blocked` when the environment cannot support the policy, with exit status 2
  so automation cannot mistake a blocked preflight for readiness.
  `factory run` exits 2 when a task stops before completion, and
  `factory reconcile-publication` exits 2 when inspection finds no matching
  draft PR; both require attention before automation continues.
  `factory inspect RUN_ID`
  reads saved evidence without mutation. The run-level path is
  `factory authorize [RUN_ID] --coverage-file COVERAGE.json --expected-revision REV`,
  `factory prepare RUN_ID`, `factory run RUN_ID`, `factory integrate RUN_ID`, `factory verify RUN_ID`,
  `factory review RUN_ID`, `factory publish-run RUN_ID`, and
  `factory reconcile-publication RUN_ID`; every stage also
  pins `--spec` and `--policy-file`, and board-mutating or review stages require
  the current board revision. Authorization accepts the generated plan format
  or standalone `rabbithole/software-factory-coverage/v1` JSON, a clean workspace and a
  policy base SHA fetched from origin into a private local ref. It stores hashes, graph,
  permission snapshots, the authorization-time intersection of policy and
  invocation executable allowlists, finite run-time limits and evidence in a
  private local manifest. Each task attempt intersects that saved list with the
  current invocation allowlist, so later settings can narrow but cannot expand
  command permissions; command-enabled legacy manifests without the saved list
  fail closed. Preparation creates task branches at the pinned base SHA. The
  `factory run` stage executes plan-generated tasks sequentially in dependency
  order using the already authorized settings and stops at the first incomplete
  task; it does not retry failures. Plan-generated tasks rely on final
  integrated review instead of per-task result approval. Manually selected
  task graphs retain their task-level review gates. Integration writes
  completed task commits into a separate candidate and preserves conflicts for
  human resolution. Verification runs literal-argument policy commands on the
  exact integrated SHA. Review uses a separately configured `--review-*`
  provider route, receives the complete redacted diff up to 1 MiB in
  non-overlapping 32 KiB segments, synthesizes segment findings and requires
  human acceptance. Draft publication confirms the exact branch
  and candidate; a `publishing` manifest state blocks retries after uncertain
  GitHub writes, and read-only reconciliation records only a matching existing
  draft PR. No stage marks a PR ready or merges it. On Linux, command-enabled
  built-in worktree tasks and policy checks run in Bubblewrap with only the
  worktree and temporary storage writable, a cleared command environment and
  an unshared network namespace; the exact sandbox profile, version and
  executable paths are pinned and inspected. Missing Bubblewrap or unsupported
  platforms fail closed. Commands must resolve to direct system or Rustup
  executables; Snap dispatcher aliases are rejected. The factory planner
  proposes rationale-bearing requirement coverage; audit questions, risks,
  gaps and coverage issues require human resolution before authorization. Live model-call and cumulative elapsed-time
  limits stop provider requests and task attempts; per-task native tool lists are
  bounded by policy, and task executable permissions are captured from policy
  executables intersected with authorization-time invocation `--allow-command`
  values. The VS Code Multiplexer exposes spec planning,
  reviewed plan import and all run-level execution stages for local boards
  through this
  factory engine; inspect opens the full saved evidence JSON, and publication
  or reconciliation offers to open only a URL validated against the pinned
  repository. Plan import shows the planning audit as well as coverage and
  unresolved questions. Shared boards support planning, draft import and
  read-only spec/policy/sandbox validation; authorization through publication
  still requires a local board. The older `factory publish TASK_ID`
  path is blocked for factory-bound tasks and when policy requires independent
  review.
- `multiplexer tracker sync|publish` requires the current board revision and
  an idle task board. Source settings arrive as one-shot JSON without tokens;
  each action reads its token through hidden terminal input and calls only the
  same-origin loopback Suite tracker bridge. Sync reads up to 1000 records over
  at most 10 provider pages, imports records as drafts, refreshes only unedited title/goal fields and preserves two-sided
  conflicts. Publish confirms and sends only task title and goal, never retries
  uncertain writes, and saves the returned issue reference with a board
  revision check.
- `multiplexer resolve TASK_ID` accepts only a paused, failed or interrupted
  built-in task with a saved session, and refuses while any board task is
  running. Its temporary interactive or one-message chat sends bounded task
  details, saved transcript context and the conversation to the configured
  tool-free model route after per-message confirmation or explicit `--yes`.
  It rechecks task identity before and after each request, keeps dialog
  messages in memory, and never writes task/session state or resumes work. A
  selected reply can be used only
  in a separate `multiplexer run TASK_ID --follow-up TEXT` action under the
  ordinary board revision and run-approval rules.
- Built-in Multiplexer task runs show the provider/permission summary and store
  attempt, saved-session and usage data; dead CLI-owned attempts require an
  explicit process-liveness check and confirmation before recovery.
- A new built-in task run can take a bounded multi-agent config file with at
  most 16 roles and 64 KiB of input. The reviewed summary includes role prompts,
  models, permission ceilings and budgets; resumed task sessions retain their
  recorded policy and reject a replacement config file.
- New built-in Multiplexer tasks and all-built-in queued/due batches can use a
  bounded invocation-supplied role configuration file. Approval displays each
  task's roles, prompts, model IDs, permission ceilings and budgets; the native
  session records the resulting role policy. Batches reject external CLI tasks
  and saved-session resumes. Resumed sessions retain their saved policy and
  cannot replace it with a new file.
- Multiplexer input schemas are checked against selected prerequisite IDs and
  their declared output schemas before a task is run. Completed structured
  outputs are supplied as untrusted JSON context; output-schema tasks must return
  a raw JSON summary that validates against the declared schema or the task
  fails and dependent tasks remain blocked.
- Detached external CLI tasks require a ready task worktree and shared global
  storage, show the expanded executable, arguments, timeout and execution
  boundary before launch, and reuse the extension supervisor and private
  read-only MCP status tools. Output and receipts are bounded and redacted;
  recovery reads supervisor state before updating the board. VS Code terminal
  mode remains unavailable. `multiplexer stop` requires a current board revision,
  confirms the target, and signals the same supervisor control socket.
- `multiplexer pause TASK_ID` requires the current board revision and a running
  built-in task owned by the headless CLI. It verifies the recorded process
  identity before sending the platform pause signal; older leases without an
  identity and tasks in a parallel built-in batch fail closed. Telegram's
  `/task TASK_ID pause` uses this path. External CLI tasks remain stop-only.
- Configured worktree setup and teardown commands are explicit, separately
  approved actions using the existing bounded no-shell runner. Their output is
  redacted and bounded, receipts are stored on the task, setup receipts gate
  launch, and current successful teardown receipts gate worktree close.
- Task-run, factory-run and setup leases fail closed when a process exits with a
  stale lock. The CLI preserves the lease for inspection and requires manual
  cleanup after reviewing the associated task or factory state; owner-token
  checks preserve a replacement lease during release.
- Task hunk review lists stable IDs from current ready worktree diffs. Hunk
  adoption requires a current board revision and approval, displays the bounded
  selected patch, rechecks the exact selection, and writes only to a clean local
  base worktree/index without creating a commit.
- Selected Multiplexer browser tools run in the headless Playwright adapter.
  Every browser action requires its own interactive approval, including with
  `--yes`; flows remain workspace-local inert data and screenshots are retained
  as local artifacts for later inspection.
- Managed script writes, deletes and runs use the native session's saved
  permissions and executable allowlist; project graph writes require the
  current revision and confirmation.
- Build-mode default, disabled permissions without an explicit flag/profile
  default, profile permission preferences for new Build runs, read-only Plan
  mode, executable allowlists, run confirmation, session permission
  preservation, and provider URL/key handling are documented and enforced.
- Output inspection lists recorded command/script jobs without contents, then
  fetches bounded stdout/stderr pages only for a listed session job ID.
- Run/resume use the shared history compactor by default, preserve the native
  append-only session audit, and allow a full-history override plus budget
  preview matching the VS Code compressor.
- Run/resume and built-in Multiplexer runs expose Decision Model and completion
  Judge modes with independent optional routes. Automatic mode stays inactive
  without a role route; explicit active modes use the primary route by default.
  Auxiliary calls use the shared retry, timeout, cancellation and usage paths.
- Saved handoff role identities are checked on resume; a changed role
  configuration stops the request before invoking the model.
- Independent review reads saved session receipts and captured file changes,
  requires review-request confirmation, accepts only bounded workspace-relative
  diagnostics input and cannot call tools or modify files.
- `followups SESSION_ID` accepts completed sessions only. It sends a
  secret-screened transcript bounded to 24 KiB and local Git facts to the
  selected Planning, Primary or Continuation route after confirmation, then
  returns up to three editable prompt drafts without changing the session.
  GitHub pull-request/check facts are not queried unless
  `--include-pull-request` is explicitly supplied; that option is included in
  the confirmation summary because it may contact GitHub through the local
  `gh` CLI.
- Run and resume accept bounded editor-context snapshots as untrusted reference
  data, including optional caller-supplied selected text capped at 16 KiB. They
  do not query editor state or include full source contents from those snapshots.
- `run|resume --project-memory` and built-in `multiplexer run`, `run-queue`, and
  `run-due` with `--project-memory` require the existing global storage directory,
  searches the same local project-memory store as `memory`, displays the project
  and matching note IDs/titles in the run approval, reads each matched note with a revision check,
  and binds that snapshot to the native session before the first model request.
  Recalled note text is untrusted reference data; the option is invocation-only
  and does not change workspace or VS Code settings.
- JSONL mode writes only structured events/results to stdout; diagnostics go to
  stderr. Stale previously read paths are emitted as `info` events, which appear
  as structured JSONL events or concise stderr notices.
- Documentation indexes and the Coding Agent HOWTO describe the executable,
  runtime requirements, examples, limitations, and source files.
- The optional Rust `tui` feature builds a Ratatui workbench with navigable
  pages for every VS Code webview area. It delegates commands directly to the
  Node.js CLI without shell execution, restores the normal terminal before
  child commands, and is launched by `rabbithole tui` after `npm run build:native`
  packages the platform-matched binary. It requires no VS Code process. Editor-only context and
  interactions remain outside its coverage; the TUI does not upgrade the
  underlying CLI parity status for unsupported operations.
- Each newly completed parity area has deterministic host-level coverage and
  evidence before it is marked implemented.
Langfuse prompt resolution is an explicit read-only action in the extension and
CLI. It uses environment-held or per-operation credentials, resolves a concrete prompt version,
and returns a plain-text draft for review; it never saves, activates or injects
the retrieved prompt into a run. The CLI writes text to stdout and identity to
stderr, with an optional JSONL record. No network request occurs for local
prompt list/render operations.
