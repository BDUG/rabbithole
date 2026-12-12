# App requirements and integration map

This map summarizes the 20 apps registered in [SuiteApps](../shared-suite/apps.js).
Use it when embedding an app, preparing a build, registering tools or deciding
which views and services a coding-agent host must provide. It describes the current
`index.html` integrations and native models; it is not a declaration that every
optional feature is required for basic editing.

For reproducible browser qualification, run
`node scripts/verify-app-readiness.cjs --report /tmp/app-readiness.json` from the
repository root with Playwright available and `CHROMIUM_PATH` set when needed.
It checks capability access across all 20 apps, selected native review/recovery
and import/export workflows. See the [current evidence and explicit coverage
limits](../specs/APPS-STATUS-REPORT.md); passing these workflows does not establish
complete format fidelity or a configured AI provider for every app.

## VS Code coding-agent host

The standalone RabbitHole extension is an editor host for these app and
workspace workflows, rather than a 23rd registered app. Its optional shared
database mode stores supported task/session/workspace state in Qdrant, Weaviate,
OpenSearch or Elasticsearch. Native single-file edits commit before changing
the editor mirror; terminal and external CLI writes synchronize after
execution. See the [VS Code integration guide](vscode/README.md#shared-database-for-rabbithole-and-the-agent-multiplexer)
for migration and current qualification limits.
The VS Code Agent Profile can inherit this workspace setting, keep task
worktree files and task runtime/session state local, or select the configured
shared database. That preference does not carry database credentials or Git
metadata; task worktree directories and refs remain local.
RabbitHole's Agent Resources Activity Bar uses **Resources** and
**Workflow Designer** tabs to switch between the resource manager and visual
workflow editor. Its table and graph views edit the same workflow data. It edits
project and extension-global native `suite-tool-workflow/v2`
definitions and can author/import n8n-native workflow JSON. The chat panel has
no workflow designer or workflow drawer. n8n publishing uses the public REST
API, with an explicit inactive-draft or active choice and a per-action API key
that is not persisted. The headless `workflows publish-n8n` command supports the
same saved resources, reads its API key from the environment, defaults to an
inactive draft, and saves the returned remote ID with a revision check. The
designer's Draft Prompt action can send a native workflow prompt to RabbitHole
for review.
The headless CLI also exposes revision-checked native workflow edits through
`workflows edit`: a bounded JSON operation file can set metadata, add, update,
duplicate or remove nodes, connect/disconnect dependency edges, and reorder
steps in project or global workflow storage. Each save requires the SHA-256
from the workflow listing and local confirmation. It does not execute workflow
steps. Revision-checked n8n graph edits are also available through
`workflows edit-n8n`; declarative operations preserve typed and branched
connections, require the listed SHA-256 and local confirmation, and only save
local JSON. Visual graph presentation remains editor-only.
The CLI also validates and saves raw n8n workflow JSON with `workflows save-n8n`
and exports saved workflow JSON with `workflows export`; these local operations
do not publish or execute the workflow.
In the VS Code chat, `/consortia <task>` enables the configured role group for a
single run and requires a delegated group with at least two distinct enabled
personas before coordinator workspace actions. The group runs before coordinator
actions, with one child at a time in the shared workspace and at most two group
attempts (one retry). A successful group is required before coordinator actions. Child agents may edit
under parent, role and task permissions; the host disables child command
execution and rejects disabled command/process tools before native dispatch.
The coordinator may use allowlisted commands after the group under normal user
permissions; those commands are not sandboxed. Native receipts, group budgets
and configured verification remain in force. The mode is retained with the
session for resume. This slash command is editor-only;
the headless CLI retains its separate `--multi-agent` option.
The dedicated Agent Profile Activity Bar view edits portable ontology aliases,
semantic workflow stages/transitions and scoped constraints for the complete
VS Code agent harness. Its active per-workspace profile adds model context to
RabbitHole and Multiplexer turns; optional non-secret Coding Agent settings can
be reviewed and applied separately. Profile text remains inert data and does
not replace host permissions or approvals.
Agent Resources also has a multi-turn, tool-free AI chat that drafts and refines
profiles from an intent using bounded chat and available-resource metadata.
It validates selected resource IDs and opens an unsaved draft in Agent Profile
for review; only saving activates it. Selected skills and the preferred agent
are used within current availability and run limits, unless a task or session
already specifies an agent. Workflow and tool references provide model guidance
without enabling resources or granting access.
Headless profile files can also be created with `profile new` and edited with a
bounded JSON patch through `profile edit`; edits write a new validated file and
preserve any settings snapshot without applying it.
The dedicated Agent Resources view manages skills, agent personas, workflow
definitions and native-tool defaults independently of RabbitHole's coding chat.
Global workflows are shared across workspaces on the extension host. Native
Suite workflows can
be drafted into RabbitHole for review or run through the local relay after
preflight and explicit approval; the relay adapter supports 1–16 native tool
steps and keeps an audited session. The headless `workflows run-relay` command
executes saved native resources through the same loopback relay, checks the
workspace and relay-owned permissions, and returns the audit session ID. Agent,
skill and reviewer nodes remain
prompt/orchestration references in this adapter. Connected MCP tools do not
imply a generic workflow publishing API; n8n uses its documented REST API. The
relay orders dependency graphs topologically and executes steps sequentially.
The headless `workflows run ID` command also starts a normal Coding Agent
session from a validated native workflow, with typed inputs, declared step
arguments and dependencies. It is model-directed and uses the CLI's normal run
permissions; MCP-backed steps require explicit `--mcp` selections, command
permission and per-call review. It does not use the deterministic relay engine.
Headless `workflows validate ID` reports structural errors, warnings and
dependency layers for saved native and n8n resources, with an invalid exit code
for automation and no worker or model request.
The Agent Resources view sits beside the Agent Multiplexer, whose separate
task-flow visualization remains unchanged.
Native-tool controls only filter the available tool catalog and do not grant
permissions. Its editable
public HTTPS source catalog starts with the links supplied for skills, agents,
workflows and MCP, plus the official MCP Registry API. Fetched resource files
remain review drafts, oversized text is marked and bounded to 64 KiB, and GitHub
repositories without a matching resource file offer a README preview. MCP
discovery searches active latest server versions with pagination without
installing or launching servers. The MCP view can explicitly connect LlamaIndex,
n8n, Dify, Langflow, Flowise, Temporal, Activepieces and Windmill through their
documented Streamable HTTP or stdio interfaces. Their tools appear in RabbitHole's
native workflow designer and chat after connection or manual discovery refresh;
calls require per-action approval. n8n-native JSON can also be explicitly
published through its public REST API; the API URL and key are entered per
publish, and active publication is a separate choice. Other MCP connections do
not imply workflow publish APIs or format conversion. LangGraph is omitted from
the workflow-engine defaults because a documented first-party MCP path was not
found, and Langfuse is grouped as an observability MCP server. Native workflow
files use the versioned `suite-tool-workflow/v2` format; unsupported foreign
engine files remain inert and are not silently translated.
RabbitHole also has a headless `rabbithole` CLI entry point that reuses its native
Rust worker and shared controller/provider modules for coding runs, saved-session
operations including confirmed saved-session deletion and session-specific changed-file receipts, `/goal`, `/plan`, `/build`, `/review` and `/agents` aliases through `run --goal`, portable `@file`/`@skill`/`@agent`/`@memory` mention resolution, completed-session next-step suggestion drafts, native tool discovery, per-run native/browser tool selection via
`--tool-name`, explicit session tool calls, retained command
output inspection, bounded workspace
attachments, portable Agent Profile creation/editing and drafting through the
Research & RAG route or primary fallback, tool-free source-excerpt synthesis via
`research synthesize`, tool-free bounded specification drafting, workspace
personas/skills/workflows, compact model-history views, native result ZIP export,
independent review of saved
session evidence, sanitized provider recovery reports from failed run/resume
requests (optionally saved with `--recovery-output`), selected HTTP/stdio MCP
connections with per-action review, private RAG profile/content management and
opt-in active-provider search, per-run Decision Model and completion Judge
routes, bounded role-based delegation on new runs (`--multi-agent`) with
saved-session role budgets, local workspace snapshots, project-memory note
management with opt-in bounded run and built-in task recall (`--project-memory`), project-knowledge
graph operations, session-local managed scripts, and workspace-scoped reusable native tool list/read/revision-checked save/allowlisted run operations via explicit tool calls,
action-boundary pause signaling for active built-in runs,
integrity-checked browser screenshot image input with `--input-modalities text,image`,
optional Python environment management through `python-env` and the installed
codingagentlib Python SDK,
the local Multiplexer board with three-round no-tools team planning to inert Flow JSON (optional validated task-template input) followed by separately confirmed draft import; run prompts also accept bounded Git-change and workspace-inventory context mentions. Sequential built-in task runs and invocation-only
bounded parallel `run-queue` batches for ready built-in or detached CLI tasks
(`--parallel-builtin` or `--parallel-cli`, up to eight distinct prepared
worktrees; parallel CLI worktrees must be clean),
typed prerequisite data ports and schema-validated structured task results,
bounded default-role groups, saved built-in task launch auto-approval,
task recovery/result approval, identity-checked pause requests for a single
running headless built-in task, explicit pending-question answers and temporary tool-free task-resolution chat for paused, failed or interrupted built-in sessions, reviewed interrupted CLI retries,
opt-in one-time schedules with foreground `run-due` processing and a persistent
`multiplexer watch` loop, Flow exchange and selected headless browser
tools with per-action approval and versioned browser-flow archive import/export,
bounded supplied editor-context snapshots with optional selected text,
the global Agent Resources library, model-directed visual workflow runs with
selected CLI MCP tools and per-call approval, confirmed local relay workflow
execution and confirmed n8n publishing, plus invocation-scoped
`--enable-agent`, `--enable-skill` and `--enable-tool` global-disable overrides
and matching `--disable-*` resource exclusions, plus bounded custom team role
configuration through `--multi-agent-config` for a new run or new built-in
Multiplexer task run or batch. `resources session list|set|agent` also manages
saved agent, skill and tool switches in native session history for later CLI,
Multiplexer and Telegram resumes; VS Code workspace-state switches are not
migrated. Local Git
task worktrees can be prepared, inspected, diffed, merged and closed; built-in
tasks and detached or foreground-terminal external CLI tasks run in ready
worktrees. Detached external CLI runs reuse the supervisor and require matching
global storage. Foreground-terminal runs inherit the invoking terminal, do not
capture output, and can be stopped through their verified process group or
direct child, depending on terminal mode.
The headless CLI exposes `multiplexer reconcile` to scan dead headless-owned
task attempts after process identity checks. Normal Multiplexer commands also
reconcile verified stale headless-owned attempts and detached CLI receipts at
startup; live and unverifiable process state is left untouched. Detached CLI
tasks with `autoRestartOnHostRestart: true` get one automatic retry after a
verified interruption when prerequisites, the current setup receipt and clean
worktree checks pass. This path is implemented but still needs runtime
qualification.
It also supports task comments, inbox handoffs/status requests and explicit
accept/dismiss actions on the revision-checked local board.
Paused built-in tasks with saved sessions can receive explicit CLI answers
through the same run approval path as VS Code. Paused, failed or interrupted
built-in sessions also support temporary, tool-free resolution chat; resuming
with a selected reply remains a separate explicit task run.
It can review current task diff hunks and apply an explicitly selected patch to
a clean base worktree and index without creating a commit.
CLI-reviewed worktree setup/teardown now stores bounded receipts and gates task
launch/cleanup. Guarded shared-board import into an empty local board and
publication from a reviewed local/shared revision are supported; automatic
shared-board synchronization and direct runs from shared state remain open.
Headless Multiplexer tracker sync/publish uses one-shot non-secret source JSON,
the same loopback Suite tracker bridge, hidden per-action tokens, revision
checks, conflict-preserving title/goal refresh and explicit write confirmation.
Both the extension and CLI read up to 10 pages of 100 records per page,
following provider pagination or splitting single-list responses; live provider
qualification remains open.
Shared-board worktree/runtime migration, OS service installation, persistent custom Multiplexer role
editing, session-bound resource controls, live
editor state and unsaved-buffer access remain open. The optional Python
environment command requires Python 3.10+ and the codingagentlib Python SDK; it
uses the SDK's private `.suite-agent/pyenvs` store. It
supports a separate Plan route override and does not load VS Code or a graphical
desktop. The full extension-to-CLI parity list and
current gaps are tracked in the [headless CLI specification](../specs/VSCODE-CLI-SPEC.md).
The headless CLI also has private shared-database configuration and confirmed
workspace-file sync, migration and revision-conflict resolution, plus shared
Multiplexer board inspection, one-time migration, revision-guarded import into
an empty local board, full-board child publication and revision selection. It
does not yet synchronize later board edits or run tasks from shared state, or
migrate task worktrees, runtime files, project memory or browser flows. Saved sessions can be imported from a
conflict-free remote revision, resumed in the local native store and explicitly
published as a child of a reviewed revision. Ordinary runs do not fetch remote
sessions automatically. The CLI does not reuse VS Code SecretStorage. It can
configure and revoke Multiplexer MCP identities in the extension's explicit
`storageUri`, inspect identities and the latest 100 write receipts, and emit a
stdio server configuration that calls the selected local board directly. This
path does not require VS Code or the native worker; tokens stay in private
client files, and writes remain draft-only or human-gated.
It also runs the paired Telegram bridge as a foreground Node process, using an
environment-only bot token, private pairing state and mandatory terminal
approval for phone-initiated runs and resumes. The root `configmanager.sh`
CLI supports file-based archive collect/inspect/restore; its browser and VS Code
SecretStorage exchange still needs a live extension bridge. Headless provider
routes use explicit flags and environment variables, with no CLI access to or
removal of keys stored in VS Code SecretStorage.
The Agent Multiplexer exposes a local Kanban/Flow task board, stable agent
identities and avatars, an inbox-aware team roster, task handoffs, a temporary
task-resolution chat for saved built-in sessions, a multi-role Resolution Board
for bounded Auto resolve recovery, and explicit human review/run gates; its current integration and qualification boundary is documented in
that guide and the [multiplexer UX roadmap](../specs/AGENT-MULTIPLEXER-UX-ROADMAP.md).
Its **Evals** view adds workspace-authored agent evaluation suites beside the
task board. Each case runs as a normal task in its own worktree pinned to the
same committed base; only current native verification receipts count toward the
score. Existing run approvals and task permissions apply, and results remain
available for review without automatic merging. This is separate from the
fixed real-model command-line harness in `evaluations/coding-agent`.
The spec-to-PR lifecycle has a three-round no-tools `factory plan`
stage that proposes rationale-bearing requirement coverage, task drafts,
assumptions and unresolved questions without changing the board. Planning audit
questions, risks, gaps and coverage issues remain authorization blockers until
a human resolves them in the reviewed plan. A separately confirmed
`factory import-plan` adds draft tasks only. Authorization then pins the spec,
policy, coverage, task DAG, task permission snapshot, the authorization-time
intersection of policy and invocation executable allowlists, and origin base
SHA in a private run manifest; later stages prepare task worktrees, run plan-generated
tasks in dependency order, integrate commits, verify the integrated SHA, obtain
a separate review with human acceptance, and can publish a confirmed GitHub
draft PR. Plan-generated tasks rely on final candidate review instead of
per-task result approvals. The older per-task PR action is blocked for
factory-bound tasks and whenever policy requires independent review. The host
stops factory task attempts at their remaining elapsed-time budget and counts
task, retry, routed-role and independent-review requests against the factory
model-call ceiling.
Per-task native tool and executable allowlists are pinned and enforced. Current
invocation executable settings can narrow the saved authorization-time list but
cannot expand it; legacy command-enabled manifests without that list fail
closed. On Linux, command-enabled built-in worktree tasks and policy checks use
Bubblewrap with a writable task/candidate worktree and temporary storage,
read-only system runtimes, a cleared command environment and an unshared
network namespace. The sandbox profile, version and resolved executables are
pinned; missing Bubblewrap and non-Linux hosts fail closed. Runtime sandbox
qualification remains open beyond the recorded Linux host and its current
boundary and fail-closed probes. Commands must resolve to direct system or
Rustup executables; Snap dispatcher aliases fail closed. The VS Code menu
exposes all factory execution stages on local boards; the installed Linux x64
VSIX fixture run has exercised those stages end to end. Shared boards also
support read-only spec/policy/sandbox validation; shared-board execution needs
provider-enforced conditional writes and fencing. The full offline fixture
orchestration demo and its retained report are documented in the
[software-factory specification](../specs/SOFTWARE-FACTORY-SPEC.md); its offline
deterministic orchestration evidence was accepted for that scope only. Live
provider/check/reviewer behavior, GitHub publication, actual human acceptance of
live PR evidence, broader release qualification, and cross-platform editor
qualification remain open. Local task-run, factory-run and setup leases preserve
stale locks for manual inspection; owner-token checks prevent normal release
from removing a replacement lease.
The sibling RAG Integrations view manages ten saved provider profiles, retrieval
settings, the native generic `rag_search` activation switch, remote records, and a private
workspace-keyed source library. Each configured saved profile also appears in Agent
Resources as a separately switchable, read-only `rag_search_<provider>` tool bound
to that profile's endpoint, collection and namespace. Profile keys are supplied to
the worker for a run and cleared from its runtime configuration when the run ends.
It can stage supported text files from selected
files or folders, ask the Coding Agent for a reviewable chunking proposal, preview
deterministically adapted content, and index into one or more configured profiles.
An optional local relay mode creates read-only Coding Agent worker sessions with
no tools; source excerpts are retained in the relay session history. Credentials
stay in VS Code SecretStorage; the generic Coding Agent retrieval setting still
activates one provider at a time. Generic and profile-bound search tools remain
query-only: remote content changes are
explicit user actions in this view. Qdrant, Pinecone, Weaviate, Chroma, Milvus,
Elasticsearch and OpenSearch use provider HTTP APIs; pgvector, LanceDB and FAISS
use a separately configured HTTP gateway adapter.
The headless CLI keeps its RAG profiles and credentials in a private CLI store,
separate from VS Code settings and SecretStorage. `rag profiles activate` selects
the CLI's active provider. Agent Profile drafts, direct `rag sources propose`
calls and `research synthesize` can select the Research & RAG purpose model with
`--research-*` options and fall back to the primary route. `research synthesize`
uses only supplied excerpts, with no tools or URL fetch. `rag sources propose --relay-worker` instead
creates bounded
read-only/no-tools relay sessions for up to four concurrent source batches;
proposals require confirmation and remain reviewable before any later indexing
action.

## Read the requirements correctly

- **Native views/tools** are editor responsibilities: canvas, grid, source editor,
  inspector, validation and export. Their names below are descriptions, not new
  LLM tool names or API methods.
- **Direct scripts** are the app-specific/cross-app script tags currently loaded by
  its entry page, in source order. Keep those files and their referenced assets
  when shipping the current app. This list is not a recursively complete bundler
  manifest: workers, dynamic scripts, styles, fonts, icons and media must also be
  included. A deliberately reduced build needs separate dependency testing.
- **AI proposals (P)**: native chat adapter + shared chat, with explicit proposal
  review. This does not itself expose server file/command tools.
- **Chat + coding (C)**: the current page additionally loads the suite coding UI,
  loop and project bridge. codeiX has specialized file/project chat and review.
  Native editing still works independently of an AI model.
- **Shell (S)**: shelliX has its own command/session/agent loop and Workspace UI.
  Its read-only command inventory is separate from document edit/restore tools.

No app requires `javascript/embedded.js` merely because it is written in HTML.
The shipped apps use the suite integrations described here. `EmbeddedAgent` is a
smaller alternative for a new host that supplies its own UI, tools and transport;
see the [SDK integration HOWTO](README.md#howto).

Before the first request for each chat session/provider, a login-only window opens without entering or submitting a prompt. Sign in if needed, then close that tab/window within the request timeout; the pending request proceeds in a new page using the same temporary login cookies. Later turns reuse that login. Cancellation during login sends no prompt.

Suite coding tabs can select any of the ten web providers for automatic prompt
submission and response collection. The local Python server bridges
`/api/web-model` to the fixed Node/Playwright host in
`vscode/src/web-browser-bridge.cjs`. Install Node.js, run
`npm ci --prefix codingagentlib/vscode`, and provide a graphical desktop on the
server host. Temporary browser contexts stay isolated by chat session/provider;
server shutdown discards them. Recognized cookie and welcome screens are handled
automatically; sign-in and security challenges still require the user.

## Shared services and UI building blocks

| Layer | What the app/host needs | When required |
| --- | --- | --- |
| Native editing | App entry HTML/styles, local models/renderers and their dependencies; browser APIs for its media | Always for that app's editor; Node/Python execution is not automatically required. |
| Suite navigation/files | `shared-suite/apps.js`, `ui.js`, `disk.js`, theme and icons | Shipped desktop navigation, computer/virtual-disk import/export. Same-origin browser IndexedDB is separate from server files. |
| Document Workspace | Workspace core/store/adapters/UI, native snapshot/validate/restore integration, recipes/quality/capability modules | All 20 document editors: review, recovery, inventory and export. Additional editing/bulk/template modules vary by page. |
| Inventory views | `capabilities.js`, `capabilities-ui.js`, dynamically loaded `inventory-browser.js` and Hub query helpers | Document field filters/sorting/selection/full filtered export. shelliX uses `command-inventory.js` with the shared query/export helpers. |
| Native AI chat | `shared-ai` protocol, multimodal/paging helpers and chat host; app schema/context/validation/apply callbacks | Optional AI proposals. Provider credentials belong in the backend, not generated HTML. |
| Portable chat archives | `codingagentlib/javascript/wisper.js` (loaded by the shared conversation tools), `wisper.schema.json` (v1), `wisper-v2.schema.json` (v2), and JavaScript/Python/Rust SDK adapters | Import/export `wisper-conversation/v1` and `/v2`; v2 carries workspace task snapshots, integrity-only snapshot references and explicit conversation branch points. Legacy suite archives migrate as inert reference history. Import does not write tasks, apply proposals, resume a session or fetch attachments. |
| Suite coding tab | Coding spec/loop/context/planning/check/review modules, `shared-agent` UI/model transport and project bridge | Only C-profile pages as wired today. Advertised tools and permissions come from the configured runtime, not this document. |
| Local coding runtime | Python relay/runtime and configured workspace | Real server file inspection/edits/scripts/commands; commands also require executable allowlist and session permission. |
| Packaging | ZIP/vendor/format modules referenced by the app and shared project/file layers | Native project bundles and selected interchange formats; keep a native backup for lossless editing. |
| External integrations | Image provider, search/crawl, GitHub, collaboration, Drive or host toolchains as configured | Only when that operation is used. Generating configuration/scaffolds is not running, building, deploying or publishing them. |

## Per-app overview

| App | Profile | Native views to provide | Main editor tools |
| --- | --- | --- | --- |
| [markiX](https://github.com/BDUG/jitapps/blob/main/markiX/README.md) | P | Document navigation/outline; source editor; visual/split preview; export dialog | Source-preserving Markdown/RST parsing, supported visual block edits, headings, links and code blocks |
| [formiX](https://github.com/BDUG/jitapps/blob/main/formiX/README.md) | P | Formula list; LaTeX editor; vector preview; formula properties; export dialog | Formula selection/reordering, symbol/template insertion, MathJax rendering, formula notes and style settings |
| [cncfiX](https://github.com/BDUG/jitapps/blob/main/cncfiX/README.md) | P | Category/subcategory structure; landscape canvas; item inspector; export dialog | Category/item CRUD, maturity filtering, catalog insertion, SVG layout, category-slot name sorting |
| [mergiX](https://github.com/BDUG/jitapps/blob/main/mergiX/README.md) | C | Left/right/base input panes; comparison/path list; diff/hunk view; merge-result editor | Text/binary/folder comparison, three-way planning, hunk choice, manual result edit, explicit acceptance and export |
| [shelliX](https://github.com/BDUG/jitapps/blob/main/shelliX/README.md) | S | Runtime/session setup; terminal/output log; command editor; agent-goal mode; snippets; history search; command inventory | Literal executable/argv or allowed `sh -c`, syntax checks, stop, session loading, receipt inspection, snippets and read-only inventory export |
| [colabriX](https://github.com/BDUG/jitapps/blob/main/colabriX/README.md) | C | Board canvas; creation palette; object/layer properties; comments; frame presentation; collaboration controls | Notes/cards/frames, connectors, comments, layout, image sanitization, local board management and optional paired collaboration |
| [designiX](https://github.com/BDUG/jitapps/blob/main/designiX/README.md) | C | Template/start panel; page canvas; layers/properties; assets/brand kit; typography; export/design preview | Pages, text/shapes/images, alignment, brand settings, SVG rendering and raster/PDF export paths |
| [photiX](https://github.com/BDUG/jitapps/blob/main/photiX/README.md) | C | Image canvas; region selection; recipe/edit controls; text chat; generative-image previews | Decode pixels, deterministic region edits, operation recipe, undo/redo, flatten/export and optional image/mask generation |
| [vidiX](https://github.com/BDUG/jitapps/blob/main/vidiX/README.md) | C | Media/library; timeline/layers; preview canvas; clip/motion properties; vector/frame drawing; export controls | Asset loading, trim/speed/layer timing, motion/fades, drawing frames, playback and supported animation/video export |
| [graphiX](https://github.com/BDUG/jitapps/blob/main/graphiX/README.md) | C | SVG artwork canvas; source editor; selection/properties; drawing controls | SVG parsing/sanitization, vector editing, source changes, accessibility description, grouping and color/geometry transforms |
| [textiX](https://github.com/BDUG/jitapps/blob/main/textiX/README.md) | C | Rich document editor; formatting/outline controls; find/replace; embedded-content catalog; import/export dialogs | Sanitize/edit HTML, headings/tables/links/images, embedded project references, DOCX/PDF import/export and document recovery |
| [sheetiX](https://github.com/BDUG/jitapps/blob/main/sheetiX/README.md) | C | Sheet tabs; cell grid; formula bar; function help; formatting/fill controls; find/import/export | Cell addressing and selection, formula calculation, styles/number formats, relative/absolute fill, sheet operations and XLSX exchange |
| [codeiX](https://github.com/BDUG/jitapps/blob/main/codeiX/README.md) | C | Project explorer/tabs; code editor; sandboxed HTML preview; chat/coding tab; proposed-file review; local-workspace controls | Validated file/project edits, AI exclusions, native file review, sandbox preview, optional directory write-back and Tauri export |
| [automatextiX](https://github.com/BDUG/jitapps/blob/main/automatextiX/README.md) | C | Workflow canvas; node palette; selected-step configuration; run status/logs; results | Workflow DAG editing with searchable quick-add step palette, shift multi-select, group movement/alignment, configured subgraph duplication, per-connection field mappings, explicit run/stop, data transforms, configurable bounded HTTP/Web per-item concurrency, and configured file/AI/web/command steps plus durable bounded Coding Agent tasks |
| [reportiX](https://github.com/BDUG/jitapps/blob/main/reportiX/README.md) | C | Research query/brief; source library; selection; research log; report/evidence preview; search settings; chat | Collect evidence, select sources, maintain source IDs/citations, generate/review reports and inspect limitations |
| [presentiX](https://github.com/BDUG/jitapps/blob/main/presentiX/README.md) | C | Slide list; slide canvas; object/typography properties; speaker notes; animation/presentation view; import/export | Slide/object editing, images/text/shapes, animation, notes, presentation playback and PPTX/package exchange |
| [sketchiX](https://github.com/BDUG/jitapps/blob/main/sketchiX/README.md) | C | Diagram canvas; node/edge inspector; shape palette/library; UML/SysML/GSN modes; separate sketch and shape-editor pages | Typed diagrams, connectors/routing, layout, freehand/vector artwork, reusable shapes and diagram/presentation interchange |
| [mindiX](https://github.com/BDUG/jitapps/blob/main/mindiX/README.md) | C | Mind-map canvas; topic editor; branch navigation; topic properties/images; relationships; outline/export | Topic tree editing, collapse/expand/layout, owners/progress/dates, cross-links, images and outline/diagram interchange |
| [projectiX](https://github.com/BDUG/jitapps/blob/main/projectiX/README.md) | C | Task table; Gantt timeline; task details; dependency/resource controls; import/export | Task hierarchy, duration/progress/milestones, predecessor constraints, phase rollups, resource assignments and schedule interchange |
| [muxiX](https://github.com/BDUG/jitapps/blob/main/muxiX/README.md) | C | Task graph, node inspector, execution status/results and recovery | Configure bounded task DAGs, run/review durable Coding Agent sessions, enforce tool/permission choices, import/export versioned board JSON, exchange inert drafts with the VS Code Agent Multiplexer and use its task-scoped board read, draft-proposal, proposer-scoped update and human-gated status-request tools |

## Per-app dependencies, data and workflows

The common layers above are not repeated in each direct-script list. The shared
sheetiX fill helper used by some generic editing actions belongs to that shared
Workspace stack; it does not mean those apps require the sheetiX editor UI.

### markiX

- **Views:** Document navigation/outline; source editor; visual/split preview; export dialog.
- **Native tools:** Source-preserving Markdown/RST parsing, supported visual block edits, headings, links and code blocks.
- **Data/export requirements:** Native markup project; Markdown/RST source; document exports.
- **Services and platform:** No backend for editing. Text provider/relay only for AI proposals.
- **Direct app/format scripts:** [model.js](https://github.com/BDUG/jitapps/blob/main/markiX/model.js), [app.js](https://github.com/BDUG/jitapps/blob/main/markiX/app.js), [ai-adapter.js](https://github.com/BDUG/jitapps/blob/main/markiX/ai-adapter.js).
- **Example:** Draft an RST guide, inspect headings in inventory, review a prose cleanup and export source.

### formiX

- **Views:** Formula list; LaTeX editor; vector preview; formula properties; export dialog.
- **Native tools:** Formula selection/reordering, symbol/template insertion, MathJax rendering, formula notes and style settings.
- **Data/export requirements:** Native formula notebook; LaTeX snippets/document; SVG.
- **Services and platform:** Bundled MathJax (`math-config.js`, `vendor/tex-svg.js`) for formula rendering; relay/provider only for AI.
- **Direct app/format scripts:** [math-config.js](https://github.com/BDUG/jitapps/blob/main/formiX/math-config.js), [vendor/tex-svg.js](https://github.com/BDUG/jitapps/blob/main/formiX/vendor/tex-svg.js), [model.js](https://github.com/BDUG/jitapps/blob/main/formiX/model.js), [render.js](https://github.com/BDUG/jitapps/blob/main/formiX/render.js), [app.js](https://github.com/BDUG/jitapps/blob/main/formiX/app.js), [ai-adapter.js](https://github.com/BDUG/jitapps/blob/main/formiX/ai-adapter.js).
- **Example:** Edit a matrix, preview its SVG, label untitled formulas through reviewed Tool actions and export LaTeX.

### cncfiX

- **Views:** Category/subcategory structure; landscape canvas; item inspector; export dialog.
- **Native tools:** Category/item CRUD, maturity filtering, catalog insertion, SVG layout, category-slot name sorting.
- **Data/export requirements:** Native JSON; CNCF landscape YAML; SVG with editable metadata; raster export where supported.
- **Services and platform:** No server for native layout/export. Text relay/provider only for AI proposals.
- **Direct app/format scripts:** [model.js](https://github.com/BDUG/jitapps/blob/main/cncfiX/model.js), [render.js](https://github.com/BDUG/jitapps/blob/main/cncfiX/render.js), [app.js](https://github.com/BDUG/jitapps/blob/main/cncfiX/app.js), [ai-adapter.js](https://github.com/BDUG/jitapps/blob/main/cncfiX/ai-adapter.js).
- **Example:** Build a cloud-native stack, filter inventory to sandbox items, review name ordering and export landscape YAML.

### mergiX

- **Views:** Left/right/base input panes; comparison/path list; diff/hunk view; merge-result editor.
- **Native tools:** Text/binary/folder comparison, three-way planning, hunk choice, manual result edit, explicit acceptance and export.
- **Data/export requirements:** Native comparison project; files/folders/ZIP; merged file outputs.
- **Services and platform:** No backend for local comparison. Optional AI semantic comparison and coding tab use relay/provider/runtime.
- **Direct app/format scripts:** [../shared-suite/vendor/jszip.min.js](../shared-suite/vendor/jszip.min.js), [model.js](https://github.com/BDUG/jitapps/blob/main/mergiX/model.js), [app.js](https://github.com/BDUG/jitapps/blob/main/mergiX/app.js), [ai-adapter.js](https://github.com/BDUG/jitapps/blob/main/mergiX/ai-adapter.js).
- **Example:** Compare two folders, filter inventory to unresolved results, review individual hunks and export accepted files.


- **Views:** Markdown/reStructuredText document editor with Visual/Split/Source modes; needs list; selected need; dependency graph/review; project ontology/knowledge graph.
- **Native tools:** Source-backed visual editing of the markiX-supported Markdown/RST subset, including toolbar actions to insert headings, paragraphs, lists and code blocks or remove a supported selected block; source drafts and recovery; Sphinx-Needs dependency editing; project-memory sessions and pinned GitHub RST import. Structural edits insert/remove only at the selected source-block boundary and leave adjacent unsupported markup unchanged.
- **Data/export requirements:** `.md`, `.markdown`, `.rst`, `.rest` files/folders/ZIP; exported needs JSON; project/ZIP; graph and ontology exchanges.
- **Services and platform:** Local RST editing needs no provider. GitHub discovery/import uses its configured network/backend path; coding/project-memory services use the relay.
- **Example:** Open a Markdown guide or RST needs project, edit a supported heading visually while preserving unknown directives, then inspect dependency links and export.

### shelliX

- **Views:** Runtime/session setup; terminal/output log; command editor; agent-goal mode; snippets; history search; command inventory.
- **Native tools:** Literal executable/argv or allowed `sh -c`, syntax checks, stop, session loading, receipt inspection, snippets and read-only inventory export.
- **Data/export requirements:** Retained server session/audit; filtered history; offline review; command inventory JSON/CSV.
- **Services and platform:** Python relay coding runtime is required to actually run commands. Executable allowlist and session command permission apply. AI provider is additionally required only for agent goals.
- **Direct app/format scripts:** [cycle.js](https://github.com/BDUG/jitapps/blob/main/shelliX/cycle.js), [resolutions.js](https://github.com/BDUG/jitapps/blob/main/shelliX/resolutions.js), [app.js](https://github.com/BDUG/jitapps/blob/main/shelliX/app.js), [snippets.js](https://github.com/BDUG/jitapps/blob/main/shelliX/snippets.js), [workspace.js](https://github.com/BDUG/jitapps/blob/main/shelliX/workspace.js), [command-inventory.js](https://github.com/BDUG/jitapps/blob/main/shelliX/command-inventory.js).
- **Example:** Run an approved check explicitly, filter command receipts by nonzero exit code and export the failed attempts without replaying them.

### colabriX

- **Views:** Board canvas; creation palette; object/layer properties; comments; frame presentation; collaboration controls.
- **Native tools:** Notes/cards/frames, connectors, comments, layout, image sanitization, local board management and optional paired collaboration.
- **Data/export requirements:** Native board/project ZIP; SVG and visual exports described in the app guide.
- **Services and platform:** Local board editing uses browser storage. Work together requires the configured magic-wormhole transport and pairing; AI/coding features use the relay.
- **Direct app/format scripts:** [../shared-suite/vendor/jszip.min.js](../shared-suite/vendor/jszip.min.js), [../webapps/graphiX/svg-clean.js](https://github.com/BDUG/jitapps/blob/main/graphiX/svg-clean.js), [model.js](https://github.com/BDUG/jitapps/blob/main/colabriX/model.js), [collaboration.js](https://github.com/BDUG/jitapps/blob/main/colabriX/collaboration.js), [templates.js](https://github.com/BDUG/jitapps/blob/main/colabriX/templates.js), [render.js](https://github.com/BDUG/jitapps/blob/main/colabriX/render.js), [app.js](https://github.com/BDUG/jitapps/blob/main/colabriX/app.js), [ai-adapter.js](https://github.com/BDUG/jitapps/blob/main/colabriX/ai-adapter.js), [workspace-actions.js](https://github.com/BDUG/jitapps/blob/main/colabriX/workspace-actions.js), [wormhole.js](https://github.com/BDUG/jitapps/blob/main/colabriX/wormhole.js).
- **Example:** Arrange workshop notes into frames, review comments and share a portable project ZIP or explicitly pair another participant.

### designiX

- **Views:** Template/start panel; page canvas; layers/properties; assets/brand kit; typography; export/design preview.
- **Native tools:** Pages, text/shapes/images, alignment, brand settings, SVG rendering and raster/PDF export paths.
- **Data/export requirements:** Native design project/ZIP; SVG and image/PDF exports.
- **Services and platform:** Local design/rendering works without AI. Browser image/font/export support is needed for the chosen output; AI/coding uses relay services.
- **Direct app/format scripts:** [../shared-suite/vendor/jszip.min.js](../shared-suite/vendor/jszip.min.js), [../webapps/graphiX/svg-clean.js](https://github.com/BDUG/jitapps/blob/main/graphiX/svg-clean.js), [model.js](https://github.com/BDUG/jitapps/blob/main/designiX/model.js), [templates.js](https://github.com/BDUG/jitapps/blob/main/designiX/templates.js), [render.js](https://github.com/BDUG/jitapps/blob/main/designiX/render.js), [export.js](https://github.com/BDUG/jitapps/blob/main/designiX/export.js), [app.js](https://github.com/BDUG/jitapps/blob/main/designiX/app.js), [ai-adapter.js](https://github.com/BDUG/jitapps/blob/main/designiX/ai-adapter.js), [workspace-actions.js](https://github.com/BDUG/jitapps/blob/main/designiX/workspace-actions.js).
- **Example:** Create a campaign page, inspect layer positions, preserve embedded assets and export an editable backup plus a flattened preview.

### photiX

- **Views:** Image canvas; region selection; recipe/edit controls; text chat; generative-image previews.
- **Native tools:** Decode pixels, deterministic region edits, operation recipe, undo/redo, flatten/export and optional image/mask generation.
- **Data/export requirements:** Native source-plus-recipe JSON; PNG/JPEG/WebP; project backup.
- **Services and platform:** Browser Canvas/image decoding for native edits. Generative edits separately require an image provider configured on the relay; text AI and coding are distinct optional paths.
- **Direct app/format scripts:** [../shared-suite/vendor/jszip.min.js](../shared-suite/vendor/jszip.min.js), [model.js](https://github.com/BDUG/jitapps/blob/main/photiX/model.js), [app.js](https://github.com/BDUG/jitapps/blob/main/photiX/app.js), [generative.js](https://github.com/BDUG/jitapps/blob/main/photiX/generative.js), [workspace-actions.js](https://github.com/BDUG/jitapps/blob/main/photiX/workspace-actions.js).
- **Example:** Apply a region correction locally; for generation request variations, inspect the previews and apply one explicitly.

### vidiX

- **Views:** Media/library; timeline/layers; preview canvas; clip/motion properties; vector/frame drawing; export controls.
- **Native tools:** Asset loading, trim/speed/layer timing, motion/fades, drawing frames, playback and supported animation/video export.
- **Data/export requirements:** Native project with assets; GIF/animated SVG/PNG; browser-supported video exports.
- **Services and platform:** Browser codecs, media decoding/canvas and supported recording/export APIs determine media support. Text AI/coding is optional; loading the SDK does not add a transcoder.
- **Direct app/format scripts:** [vendor/omggif.js](https://github.com/BDUG/jitapps/blob/main/vidiX/vendor/omggif.js), [../webapps/graphiX/svg-clean.js](https://github.com/BDUG/jitapps/blob/main/graphiX/svg-clean.js), [model.js](https://github.com/BDUG/jitapps/blob/main/vidiX/model.js), [app.js](https://github.com/BDUG/jitapps/blob/main/vidiX/app.js), [editing.js](https://github.com/BDUG/jitapps/blob/main/vidiX/editing.js), [frames.js](https://github.com/BDUG/jitapps/blob/main/vidiX/frames.js), [ux.js](https://github.com/BDUG/jitapps/blob/main/vidiX/ux.js), [ai-adapter.js](https://github.com/BDUG/jitapps/blob/main/vidiX/ai-adapter.js), [designs.js](https://github.com/BDUG/jitapps/blob/main/vidiX/designs.js), [design-ui.js](https://github.com/BDUG/jitapps/blob/main/vidiX/design-ui.js).
- **Example:** Sequence imported clips, inspect durations in inventory, preserve locked layers and export a supported animation format.

### graphiX

- **Views:** SVG artwork canvas; source editor; selection/properties; drawing controls.
- **Native tools:** SVG parsing/sanitization, vector editing, source changes, accessibility description, grouping and color/geometry transforms.
- **Data/export requirements:** SVG artwork/native backup; rendered image exports documented by the app.
- **Services and platform:** Browser SVG/Canvas for native rendering/export. AI/coding uses relay/provider/runtime only when selected.
- **Direct app/format scripts:** [svg-clean.js](https://github.com/BDUG/jitapps/blob/main/graphiX/svg-clean.js), [app.js](https://github.com/BDUG/jitapps/blob/main/graphiX/app.js), [ai-adapter.js](https://github.com/BDUG/jitapps/blob/main/graphiX/ai-adapter.js).
- **Example:** Select a rectangle, change its fill through the native editor or reviewed project bridge, then export SVG.

### textiX

- **Views:** Rich document editor; formatting/outline controls; find/replace; embedded-content catalog; import/export dialogs.
- **Native tools:** Sanitize/edit HTML, headings/tables/links/images, embedded project references, DOCX/PDF import/export and document recovery.
- **Data/export requirements:** Native rich document/HTML; DOCX; PDF; embedded project content; portable Wisper chat archives.
- **Services and platform:** Vendored Mammoth/docx/PDF/html2pdf and browser layout support the corresponding format paths. Native text editing requires no provider; AI/coding is optional.
- **Direct app/format scripts:** [../shared-suite/vendor/jszip.min.js](../shared-suite/vendor/jszip.min.js), [vendor/mammoth.browser.min.js](https://github.com/BDUG/jitapps/blob/main/textiX/vendor/mammoth.browser.min.js), [vendor/docx.js](https://github.com/BDUG/jitapps/blob/main/textiX/vendor/docx.js), [docx.js](https://github.com/BDUG/jitapps/blob/main/textiX/docx.js), [vendor/pdf.min.js](https://github.com/BDUG/jitapps/blob/main/textiX/vendor/pdf.min.js), [vendor/html2pdf.bundle.min.js](https://github.com/BDUG/jitapps/blob/main/textiX/vendor/html2pdf.bundle.min.js), [pdf.js](https://github.com/BDUG/jitapps/blob/main/textiX/pdf.js), [embedded-core.js](https://github.com/BDUG/jitapps/blob/main/textiX/embedded-core.js), [app.js](https://github.com/BDUG/jitapps/blob/main/textiX/app.js), [ai-adapter.js](https://github.com/BDUG/jitapps/blob/main/textiX/ai-adapter.js), [catalogue.js](https://github.com/BDUG/jitapps/blob/main/textiX/catalogue.js), [embedded.js](https://github.com/BDUG/jitapps/blob/main/textiX/embedded.js).
- **Example:** Draft a document, create linked contents, inspect external links and export DOCX/PDF while retaining the native editable backup.

### sheetiX

- **Views:** Sheet tabs; cell grid; formula bar; function help; formatting/fill controls; find/import/export.
- **Native tools:** Cell addressing and selection, formula calculation, styles/number formats, relative/absolute fill, sheet operations and XLSX exchange.
- **Data/export requirements:** Native workbook JSON; XLSX; tabular exchanges documented by the app.
- **Services and platform:** Bundled formula engine and vendored ExcelJS for workbook behavior/XLSX. Text AI/coding is optional; formula support is the implemented local subset.
- **Direct app/format scripts:** [../shared-suite/vendor/exceljs.min.js](../shared-suite/vendor/exceljs.min.js), [functions.js](https://github.com/BDUG/jitapps/blob/main/sheetiX/functions.js), [formulas.js](https://github.com/BDUG/jitapps/blob/main/sheetiX/formulas.js), [app.js](https://github.com/BDUG/jitapps/blob/main/sheetiX/app.js), [functions-ui.js](https://github.com/BDUG/jitapps/blob/main/sheetiX/functions-ui.js), [ai-adapter.js](https://github.com/BDUG/jitapps/blob/main/sheetiX/ai-adapter.js), [fill-ui.js](https://github.com/BDUG/jitapps/blob/main/sheetiX/fill-ui.js), [catalogue.js](https://github.com/BDUG/jitapps/blob/main/sheetiX/catalogue.js).
- **Example:** Fill a column with relative formulas, inspect raw inventory values, then export XLSX or a formula-protected data inventory.

### codeiX

- **Views:** Project explorer/tabs; code editor; sandboxed HTML preview; chat/coding tab; proposed-file review; local-workspace controls.
- **Native tools:** Validated file/project edits, AI exclusions, native file review, sandbox preview, optional directory write-back and Tauri export.
- **Data/export requirements:** Native multi-file project/ZIP; static app bundle; optional desktop project export; portable Wisper agent-session archives whose events remain inert reference data.
- **Services and platform:** Local editing/preview needs browser sandbox support. Filesystem write-back needs a user-selected supported directory handle. AI/coding and real tests/commands require relay/provider/runtime permissions.
- **Direct app/format scripts:** [../shared-suite/vendor/jszip.min.js](../shared-suite/vendor/jszip.min.js), [agent-spec.js](https://github.com/BDUG/jitapps/blob/main/codeiX/agent-spec.js), [project.js](https://github.com/BDUG/jitapps/blob/main/codeiX/project.js), [tauri-export.js](https://github.com/BDUG/jitapps/blob/main/codeiX/tauri-export.js), [app.js](https://github.com/BDUG/jitapps/blob/main/codeiX/app.js), [local-workspace.js](https://github.com/BDUG/jitapps/blob/main/codeiX/local-workspace.js), [tauri-ui.js](https://github.com/BDUG/jitapps/blob/main/codeiX/tauri-ui.js).
- **Example:** Edit a local SPA, review generated file changes, preview it in the sandbox and explicitly reconnect/write back to the linked directory.

### automatextiX

- **Views:** Workflow canvas; searchable keyboard step palette; selected-step configuration; run status/logs; results.
- **Native tools:** Visio-style workflow DAG editing with minimap, searchable keyboard step palette, shift multi-select, group movement/alignment, configured subgraph duplication, undo/recovery, per-connection field mappings, explicit run/stop, data transforms, configurable bounded HTTP/Web per-item concurrency, and configured file/AI/web/command steps plus durable bounded Coding Agent tasks with all-item prompt and minimum session-call preflight. AI tasks can pin a relay model profile revision and include task-specific agent and revision-pinned skill guidance; those instructions do not grant executable tools or permissions. Imported definitions remain inert until explicit Run consent.
- **Data/export requirements:** Native workflow JSON/schema; generated result files.
- **Services and platform:** Editing and pure local transforms need no provider. Each executed step needs its own service: virtual disk, AI relay, web access or approved server command runner. Agent task prompts, skills and workspace observations can contain private data, so remote Agent-task relays require HTTPS; localhost HTTP is allowed for development. Imported workflows do not execute automatically.
- **Direct app/format scripts:** [engine.js](https://github.com/BDUG/jitapps/blob/main/automatextiX/engine.js), [app.js](https://github.com/BDUG/jitapps/blob/main/automatextiX/app.js), [ai-adapter.js](https://github.com/BDUG/jitapps/blob/main/automatextiX/ai-adapter.js), [agent-task.js](https://github.com/BDUG/jitapps/blob/main/automatextiX/agent-task.js). Agent task nodes use the existing shared JavaScript Coding Agent loop and local `/api/agent` runtime; they do not enable tool access for AI chat nodes.
- **VS Code bridge:** Version 1 Agent-only import preserves revision-pinned codeiX skill IDs/hashes and compatible tool IDs as safe Multiplexer drafts. Relay model-profile IDs and step/tool-call limits remain app-specific; import never executes the graph or task.
- **Example:** Build a file → transform → file workflow, inspect mappings, run it explicitly and review retained step results.

### reportiX

- **Views:** Research query/brief; source library; selection; research log; report/evidence preview; search settings; chat.
- **Native tools:** Collect evidence, select sources, maintain source IDs/citations, generate/review reports and inspect limitations.
- **Data/export requirements:** Native research backup; structured report/evidence; offline review and app export formats.
- **Services and platform:** Existing research can be edited locally. New crawling/research and configured Google search require relay/network/search settings; report generation requires an AI provider.
- **Direct app/format scripts:** [report-core.js](https://github.com/BDUG/jitapps/blob/main/reportiX/report-core.js), [agent-spec.js](https://github.com/BDUG/jitapps/blob/main/reportiX/agent-spec.js), [app.js](https://github.com/BDUG/jitapps/blob/main/reportiX/app.js), [ai-adapter.js](https://github.com/BDUG/jitapps/blob/main/reportiX/ai-adapter.js).
- **Example:** Collect sources, select cited evidence, inspect unsupported claims and preserve source IDs when editing the report.

### presentiX

- **Views:** Slide list; slide canvas; object/typography properties; speaker notes; animation/presentation view; import/export.
- **Native tools:** Slide/object editing, images/text/shapes, animation, notes, presentation playback and PPTX/package exchange.
- **Data/export requirements:** Native presentation/project ZIP; PPTX; rendered outputs documented by the app.
- **Services and platform:** Vendored JSZip and local presentation/PPTX modules for package exchange; browser rendering/media for playback. AI/coding is optional.
- **Direct app/format scripts:** [../shared-suite/vendor/jszip.min.js](../shared-suite/vendor/jszip.min.js), [animation.js](https://github.com/BDUG/jitapps/blob/main/presentiX/animation.js), [project.js](https://github.com/BDUG/jitapps/blob/main/presentiX/project.js), [pptx.js](https://github.com/BDUG/jitapps/blob/main/presentiX/pptx.js), [app.js](https://github.com/BDUG/jitapps/blob/main/presentiX/app.js), [ai-adapter.js](https://github.com/BDUG/jitapps/blob/main/presentiX/ai-adapter.js).
- **Example:** Build a slide deck, add editable slide numbers, review speaker notes and export PPTX plus the native backup.

### sketchiX

- **Views:** Diagram canvas; node/edge inspector; shape palette/library; UML/SysML/GSN modes; separate sketch and shape-editor pages.
- **Native tools:** Typed diagrams, connectors/routing, layout, freehand/vector artwork, reusable shapes and diagram/presentation interchange.
- **Data/export requirements:** Native diagram/artwork/shape projects; SVG; supported PPTX/draw.io and model exchanges.
- **Services and platform:** Local model/routing/IO modules and cross-app presentation packages support native interchange. AI/coding and external runtime features are optional.
- **Direct app/format scripts:** [../shared-suite/vendor/jszip.min.js](../shared-suite/vendor/jszip.min.js), [../webapps/presentiX/animation.js](https://github.com/BDUG/jitapps/blob/main/presentiX/animation.js), [../webapps/presentiX/project.js](https://github.com/BDUG/jitapps/blob/main/presentiX/project.js), [../webapps/presentiX/pptx.js](https://github.com/BDUG/jitapps/blob/main/presentiX/pptx.js), [uml.js](https://github.com/BDUG/jitapps/blob/main/sketchiX/uml.js), [gsn.js](https://github.com/BDUG/jitapps/blob/main/sketchiX/gsn.js), [sysml.js](https://github.com/BDUG/jitapps/blob/main/sketchiX/sysml.js), [model.js](https://github.com/BDUG/jitapps/blob/main/sketchiX/model.js), [io.js](https://github.com/BDUG/jitapps/blob/main/sketchiX/io.js), [app.js](https://github.com/BDUG/jitapps/blob/main/sketchiX/app.js), [shape-library.js](https://github.com/BDUG/jitapps/blob/main/sketchiX/shape-library.js), [ai-adapter.js](https://github.com/BDUG/jitapps/blob/main/sketchiX/ai-adapter.js).
- **Example:** Model a system, inspect dangling relationships, create a reusable shape in the shape editor and export SVG.

### mindiX

- **Views:** Mind-map canvas; topic editor; branch navigation; topic properties/images; relationships; outline/export.
- **Native tools:** Topic tree editing, collapse/expand/layout, owners/progress/dates, cross-links, images and outline/diagram interchange.
- **Data/export requirements:** Native mind map; supported outline/diagram/SVG/presentation exports.
- **Services and platform:** Local mind-map model plus sketch/presentation interchange helpers. Browser image support for topic media; relay/provider/runtime only for optional AI/coding.
- **Direct app/format scripts:** [../shared-suite/vendor/jszip.min.js](../shared-suite/vendor/jszip.min.js), [../webapps/presentiX/animation.js](https://github.com/BDUG/jitapps/blob/main/presentiX/animation.js), [../webapps/presentiX/project.js](https://github.com/BDUG/jitapps/blob/main/presentiX/project.js), [../webapps/presentiX/pptx.js](https://github.com/BDUG/jitapps/blob/main/presentiX/pptx.js), [../webapps/sketchiX/sysml.js](https://github.com/BDUG/jitapps/blob/main/sketchiX/sysml.js), [../webapps/sketchiX/model.js](https://github.com/BDUG/jitapps/blob/main/sketchiX/model.js), [../webapps/sketchiX/io.js](https://github.com/BDUG/jitapps/blob/main/sketchiX/io.js), [model.js](https://github.com/BDUG/jitapps/blob/main/mindiX/model.js), [app.js](https://github.com/BDUG/jitapps/blob/main/mindiX/app.js), [ai-adapter.js](https://github.com/BDUG/jitapps/blob/main/mindiX/ai-adapter.js).
- **Example:** Organize a topic tree, filter inventory by owner/progress and export the chosen branch or complete map.

### projectiX

- **Views:** Task table; Gantt timeline; task details; dependency/resource controls; import/export.
- **Native tools:** Task hierarchy, duration/progress/milestones, predecessor constraints, phase rollups, resource assignments and schedule interchange.
- **Data/export requirements:** Native project plan; supported spreadsheet/diagram/presentation exchanges.
- **Services and platform:** Local scheduling/model/IO code; ExcelJS and cross-app diagram/presentation helpers for corresponding exports. AI/coding is optional.
- **Direct app/format scripts:** [../shared-suite/vendor/jszip.min.js](../shared-suite/vendor/jszip.min.js), [../shared-suite/vendor/exceljs.min.js](../shared-suite/vendor/exceljs.min.js), [../webapps/presentiX/animation.js](https://github.com/BDUG/jitapps/blob/main/presentiX/animation.js), [../webapps/presentiX/project.js](https://github.com/BDUG/jitapps/blob/main/presentiX/project.js), [../webapps/presentiX/pptx.js](https://github.com/BDUG/jitapps/blob/main/presentiX/pptx.js), [../webapps/sketchiX/sysml.js](https://github.com/BDUG/jitapps/blob/main/sketchiX/sysml.js), [../webapps/sketchiX/model.js](https://github.com/BDUG/jitapps/blob/main/sketchiX/model.js), [../webapps/sketchiX/io.js](https://github.com/BDUG/jitapps/blob/main/sketchiX/io.js), [model.js](https://github.com/BDUG/jitapps/blob/main/projectiX/model.js), [io.js](https://github.com/BDUG/jitapps/blob/main/projectiX/io.js), [app.js](https://github.com/BDUG/jitapps/blob/main/projectiX/app.js), [ai-adapter.js](https://github.com/BDUG/jitapps/blob/main/projectiX/ai-adapter.js).
- **Example:** Plan dependent tasks, roll up phase progress, inspect incomplete tasks with numeric filters and export the plan.

### muxiX

- **Direct app/format scripts:** [model.js](https://github.com/BDUG/jitapps/blob/main/muxiX/model.js), [render.js](https://github.com/BDUG/jitapps/blob/main/muxiX/render.js), [app.js](https://github.com/BDUG/jitapps/blob/main/muxiX/app.js), [agent-profiles.js](https://github.com/BDUG/jitapps/blob/main/muxiX/agent-profiles.js), [ai-adapter.js](https://github.com/BDUG/jitapps/blob/main/muxiX/ai-adapter.js), and the shared [Agent task adapter](https://github.com/BDUG/jitapps/blob/main/automatextiX/agent-task.js).
- **Native view:** bounded task graph, per-task configuration, execution state, durable session, redacted result summaries and versioned board JSON interchange. Imported tasks stay drafts; source sessions are not resumed.
- **Runtime:** explicit confirmation followed by sequential durable Coding Agent sessions through same-origin `/api/agent`; live tool permissions, exact-name catalog skills, optional relay profile identity pinning and server-side authorization. Workspace access is the relay-configured agent workspace. It does not expose the browser host filesystem or provide external CLI/worktree isolation.
- **Example:** Configure a read-only review task, inspect its durable result and export a portable board.

## Agent tool contracts: what each integration must supply

| Operation | Required host support | App-specific condition |
| --- | --- | --- |
| Read open editor state | Current native snapshot and schema/context | C-profile `read_current_project` reads the browser project, not a server directory. P-profile chat serializes its own request context. |
| Apply to open editor | Native validation, current snapshot/revision check, reviewed application and Undo/recovery | C-profile `apply_project` must match the current app and snapshot. Most native apps need a complete document; codeiX can accept guarded project file changes. Never guess a schema from another app. |
| Query app objects | Native selection/inventory APIs, stable IDs and links | SVG shape IDs, sheet/cell addresses, task/need references, source citation IDs, layer IDs and screen targets have different semantics. |
| Read/edit server files | Runtime file tools such as `read_file` and guarded `apply_edits` | Only when the configured workspace is the intended target; changing a server file does not update an already open native project. |
| Execute verification | Explicit runtime tools, permissions and actual command receipts | Required for claims about real executed tests/builds; a UI preview or a proposed test command is not that evidence. |
| Use skills / agent profiles | Scoped guidance and actual advertised skill/library tools; host-selected roles | Skills and profile descriptions do not grant filesystem access or start delegated agents. Read pinned procedures before reuse. |
| Ask questions / deliver results | UI to display questions, public progress, tool receipts, reviewed proposals and final status | Preserve partial/blocked/paused outcomes. An inventory export or JSON completion summary is not automatically an applied native document. |

The [SVG walkthrough](../docs/coding-agent-book/SVG-EDITING.md) demonstrates the
difference between a source-file edit and an editor project takeover. For exact
request/response envelopes, use the [README protocol and embedding sections](README.md#integration)
and the currently advertised schema. This table describes host responsibilities;
it does not advertise extra tools to a running model.

## Views that are shared, optional or app-specific

- **Shared document views:** Workspace commands, find/replace, recovery,
  AI workflows, inspect/share and Tool actions; dialogs are created by shared code
  and may not appear as static sections in the app's HTML.
- **Shared optional coding views:** model/runtime settings, task checklist, operation
  trace, tool outputs, questions/follow-ups, project/file review and result downloads.
  Loading the coding UI does not mean a configured provider or runtime is available.
- **App-specific subviews:** diagram vs metamodel/instance scope; source vs rich
  document; timeline vs frame drawing; screen prototype vs design flow; citations
  vs collected evidence. Preserve the selected scope when routing tools/results.
- **Shell views:** command editor, agent-goal input, runtime/sessions, output/history,
  snippets and command inventory. Restoring a document or selecting inventory rows
  must never be translated into replaying terminal history.

## Maintain this map

Check [apps.js](../shared-suite/apps.js), the relevant `webapps/<app>/index.html`, native
model/adapter and its README when adding an app, a view, a format or a backend.
Keep actual script loading order and dynamically loaded helpers in mind. Update
this summary and the [SDK source-file index](README.md#howto-complete-source-file-index)
when adding/removing files under `codingagentlib/`. Profile C means the coding UI
is loaded in the entry page, not that all optional SDK features are implemented
by the app or by every language runtime.

Validation for this document is source-level: app coverage, profile/script-tag
checks, link resolution and index coverage. Existing runtime/browser test evidence
lives in [the status report](../specs/APPS-STATUS-REPORT.md); documenting a format or
service here does not establish a new live integration or end-to-end test result.

## Standalone two-view SDK teaching host

[Two-view example](examples/two-views/README.md) is separate from the 20 registered
suite apps. It displays a fixed SVG circle and styled rich-text note with distinct
`svg_color` and `rich_text` edit tools, chat and a bottom trace/export panel.
Python, Node (JavaScript/TypeScript SDK) and native Rust implement the handlers
independently. Python serves the common page; a configured OpenAI-compatible
endpoint enables natural-language chat, otherwise deterministic commands run locally.
No suite AI adapter, imported document execution or filesystem tools are involved.

## SuiteDB vector and graph storage

Suite/browser configuration can be included in one credential-bearing ZIP through
[`configmanager.sh`](../docs/CONFIGMANAGER.md). Each browser origin is explicitly
selected; its localStorage and typed IndexedDB records are exported by the trusted
`shared-suite/configmanager.html` helper. This also preserves app data co-located
with settings and does not execute imported skills or workflows. RabbitHole uses
its separate SecretStorage bridge. File project formats are unchanged.

See the [SuiteDB integration guide](DATABASE.md) for explicit service setup,
SDK usage, app endpoint access, agent edit permissions and native VS Code worker
configuration. Existing app document storage is not automatically migrated.

The supported initial deployment profile is the local desktop/server using HTTP
JSON and MCP. Apps use the relay origin; the native VS Code worker uses an explicit
loopback address. The database service accepts compatible SuiteDB files only and
does not initialize unrelated SQLite files. See the guide for private launch and
backup/restore procedures.

Every app in the live registry loads `javascript/database.js` (including pages
without the coding tab). The default client endpoint is the same-origin relay.
Standalone static/offline apps need an explicitly supplied transport for database
operations; loading the client itself makes no network request.

## Coding-agent review fixes

The shared ReAct loop now preserves configured decision vetoes through repair
limits and requires its optional result-judge helper when review is enabled.
Standalone browser embeddings must load that helper explicitly. Python relay
hosts can supply tool-review callbacks and a Docker adapter; apps do not silently
load executable approval policies or start containers. The suite relay can opt
the Python Agent's one-shot command tools into a digest-pinned Docker image with
an in-container watchdog; interactive processes and host Python environments
are disabled in that mode. See [feature differences](FEATURES.md).


SuiteDB shared-server hosts can optionally use the authenticated ASGI boundary
with exact namespace grants and a host OAuth verifier. Existing app pages keep
their same-origin local relay transport; remote credentials require an explicit
host transport and are never stored in app documents. See
[deployment setup](DATABASE.md#authenticated-shared-server-deployment).

The shared-server host additionally includes an RFC 7662 introspection adapter.
Bearer tokens stay in the host transport and scope grants map to exact namespaces;
this does not alter app document storage or automatically configure external login.

SuiteDB clients and agent tools additionally expose relationship properties via
bounded `edges` pages and remove exact relationships with `unlink`. These do not
migrate app-native graph formats or grant model writes without session permission.


## Web chat models

The coding-agent app tab and VS Code **Configure Model Provider** picker include
ChatGPT, Gemini, Claude, Microsoft Copilot, Grok, Meta AI, Mistral Le Chat,
DeepSeek, Kimi and Qwen by default. API/relay settings remain available.

In VS Code, select a web provider and start a run. RabbitHole opens a visible
Chrome/Edge or Playwright Chromium window, fills and submits each complete request,
then reads the new assistant reply into the agent loop automatically. There are no
sign-in choice or continuation dialogs. When an editable prompt is available,
requests proceed without user interaction. The request window closes automatically
after success, failure or cancellation; the next turn opens a fresh page. Providers
that require login or site challenges still require completion in the provider
window before the request timeout. No API key or request/reply copying is required.
Suite coding tabs use the same browser transport through the same-localhost
`/api/web-model` route, guarded by `X-Architex-Request: 1`. The Python server
starts a fixed Node bridge lazily and closes it on shutdown; the standalone
browser script does not access provider DOM. Install the editor Node dependencies
on the suite server host and provide a graphical desktop.

When automatic reply detection cannot identify an answer, VS Code opens a browser
content picker after 15 seconds without a recognized answer or generation control,
or at the automatic request deadline. You can also run **RabbitHole: Take Web
Provider Response** from the Command Palette during a submitted request. Choose a
code block, answer block, browser text selection, conversation block or visible
page text. Review the preview and use its element to remember the result, or choose
a direct browser click/screenshot selection. Direct selection applies the response
and saves its element reference. **Refresh browser content** re-reads the page without
resending;
**Continue waiting automatically** dismisses the picker. Automatic completion closes
the picker. Stop, closing the request page or disposing the extension cancels it.
Keep the request page open while choosing; the automatic deadline does not close
it during manual recovery. Oversized/truncated previews cannot be used: select a
smaller block or highlight the required text in the browser and refresh. Selected
text follows the same JSON parsing, session checks and tool permissions as an
automatically collected reply. Generic page content is never used automatically.
This picker is a VS Code host feature; the suite HTTP bridge retains its timeout.

Install Chrome/Edge on the extension host, or run `npx playwright install chromium`
from the installed RabbitHole extension directory. A graphical desktop on that
host is required, including for SSH/remote extension hosts. The runtime dependency
is bundled in the VSIX. Browser login state stays in temporary contexts isolated by chat session ID and provider
until the extension closes; it is not saved or exported. Later model turns reuse
the same isolated temporary context, including when the chat is resumed.
Restarting the extension clears login state. Closing the browser manually causes
the next request to launch it again with fresh temporary contexts. Stop closes the pending page and discards late replies.
Request timeouts do not resend a prompt. Site DOM changes, account limits or
unsupported response layouts may fail the request; live provider compatibility
is separate from local browser-fixture verification.
Sign-in, free usage limits, geographic availability and web search are controlled
by the provider/account; the host does not force search or select a site's model.
There is no cookie scraping, browser login automation or private API integration.
The app still needs its local workspace runtime. Browser web mode requires
mosaic to be off and bypasses relay handoff/collaboration; it uses direct whole replies
rather than relay paging. Attachments appear as request data; upload originals
on the provider site when needed. Imported replies follow normal agent parsing,
identity/schema validation, tool permissions and action review. Cancellation
discards late replies. Headless SDK users supply their own model callbacks.

Example: in VS Code choose **Gemini · web (browser, no API key)** and request
an SVG edit. Sign in in the opened browser if needed. RabbitHole submits the
request and returns the reply with its original `sessionId` and numeric `step`.
The native runtime validates that response before applying an allowed tool action.

The optional server model-hosting manager adds a saved default and per-input model
routes for requests without explicit provider selection. Existing apps retain
legacy active-provider behavior until routes are configured. Media capabilities
are checked against actual input parts; unsupported or conflicting inputs fail.
Local launch is explicit and server-owned. Saved provider profiles can use local
or remote services with declared input capabilities; managed Lighter inference is
text-only. The dedicated VS Code view offers the same Default and five selectors.
See the server hosting guide for the merged Lighter LFM3 implementation, exact
build revision and opt-in real-checkpoint inference test.

The [local inference launcher](../docs/LOCALRELAYINFERENCE.md) starts the suite relay and
managed text-only LFM3 and selects it for Default/text routes. Apps use their normal
relay; RabbitHole is adapted through its editor bridge. Non-text routes and existing
provider credentials remain available. This does not install per-app SDK dependencies.

The extension first chooses a new, stable assistant reply automatically. It offers
result candidates in VS Code only when the reply is missing or cannot be parsed as
the agent response. Choose a listed answer/code block, click **Select an element in
the provider browser** to hover-highlight the live page, or use **Select an element
from a screenshot** and click the result in that view. Direct selection applies the
response and stores a unique CSS selector plus origin per provider in globalState
`webResultElements`; future turns use the element automatically. **Remove saved result element** clears the hint.
Configuration ZIP editor exchange includes this state. Missing, invalid or
wrong-origin selectors fall back to built-in detection. Site layout changes may
require choosing a new element. References inside frames or shadow roots are not
saved; their content remains available for manual recovery.
