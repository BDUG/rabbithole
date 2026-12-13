# Coding-agent feature assessment and implementation ledger

Assessment date: 2026-11-27. Scope includes portable Python/JavaScript/TypeScript/
Rust SDKs, coding runtimes, shared app agent and native VS Code extension. Existing
uncommitted features are part of the current source state, not assumed complete.
This is a source-backed functional assessment, separate from release qualification.

## Existing capabilities confirmed in source

- Guarded file/process tools, optimistic revisions, recovery copies and durable
  sessions: Python `agent_runtime.py`; Rust `runtime.rs` and `tools.rs`.
- Planning, verification freshness, acceptance rules, context compression,
  instruction discovery, project graphs and memory exist; missing verification
  is not a missing planning feature.
- Browser and VS Code Plan/Build, permissions, cancellation, references and
  reviewed edits are wired through their current runtime bridges.
- Python/JS result judges and VS Code judge integration exist in pending work.
- MCP/A2A/ACP, provider adapters, dynamic tools and host policies exist. Optional
  extension-pack checkpoints/worktrees are intentionally Python-host features;
  their absence elsewhere must not be described as language parity.

## Confirmed gaps and acceptance requirements

| ID | Missing behavior and authoritative source | Required implementation/evidence | Status |
| --- | --- | --- | --- |
| CG-1 | `javascript/local.js` run options omit the result judge accepted by `loop.js` | Forward callback/mode/retry/error/precheck options; prove rejected completion is repaired through the real Python worker | Verified in current acceptance checks |
| CG-2 | SDK package builder omits result-judge dependencies and controller helper | Package modules/types/exports; isolated imports and actual judge callback run | Verified in current acceptance checks |
| CG-3 | Rust runtime health emits placeholder tool argument schemas; Python MCP does likewise | Preserve canonical typed schemas through discovery/provider/MCP surfaces; prove vector arrays and revision integers survive | Verified in current acceptance checks |
| CG-4 | `config_toml.py` approval helper has no runtime caller; VS Code ignores explicit host denials for non-terminal tools in Run mode | Explicit host-owned configuration/reviewer registry, strict fail-closed decisions and execution-boundary enforcement; approval never grants permissions | Verified in current acceptance checks |
| CG-5 | Docker tool calls nonexistent `Runtime.commands`; command classification is missing | Explicit host-configured sandbox, normal command/edit permissions, host-approved image/network policy; real runtime-to-adapter integration tests | Verified in current acceptance checks |
| CG-6 | Sandbox capture buffers all output before truncation and timeout does not clean up a named container | Bounded capture, deadline/output cancellation and unconditional container cleanup; non-root/resource constraints and tests | Verified in current acceptance checks |
| CG-7 | Rust portable SDK has no independent result-judge contract | Evidence-based normalized judge callback, completion gating, repair feedback, bounded rejection and cancellation/error semantics; portable no-default-features tests | Verified in current acceptance checks |

| CG-8 | Decision-gate repair limits can skip the gate after repeated vetoes in ReAct/VS Code/Rust | Require explicit boolean approval on every action/completion; repeated veto pauses, never executes; cross-host regression tests | Verified in current acceptance checks |

| CG-9 | Python/JS judge caches ignore follow-ups/evidence changes and truncate summaries; malformed judgments can default to pass | Bind cache to full request/candidate, carry actual observation previews/current instructions, reject ambiguous verdicts/criteria and default reviewer errors to fail closed | Verified in current acceptance checks |

| CG-10 | VS Code group mode currently injects role/maxConcurrency instructions; `spawn_agent` is sequential and does not enforce group roles/model choices | Real bounded role scheduling, host-routed per-role models, inherited permission ceilings, cancellation and per-child receipts; do not present prompts as parallel execution | Verified: native, HTTP-provider, editor and package checks |

| CG-11 | Editor checks judge settings it never reads/declares; judge text instructions fail the provider array contract | Declare/read judge mode/model; adapt the actual judge request; host regression proves model call, rejection and explicit off | Verified in extension host regression |

| CG-12 | SuiteDB stores edge properties but cannot return relationship records or remove individual relationships; clients/agent tools expose only reachability | Bounded filtered cursor edge reads, atomic individual unlink, SDK/native/MCP/ASGI permission integration and actual browser/native checks | Verified in graph acceptance refresh |

| CG-13 | Native SuiteDB HTTP response cap rejects a valid 100-hit maximum-size vector search | Accept documented maximum results under a bounded response cap; reproduce through actual service/worker and reject oversized peer responses | Verified by real-worker and Rust boundary checks |

| CG-14 | A2A v1 task listing was exposed only by Python despite JavaScript and Rust A2A clients | Add bounded A2A v1 `ListTasks` to both clients with protocol-version selection, typed options and request-contract regression coverage | JavaScript and Rust clients support v1 `ListTasks`; Rust exposes fluent `A2AListTasksOptions` while retaining the positional API. JS `A2AServer.handleV1` and Rust `A2AServer::handle_v1` now implement synchronous in-process v1 task methods. Live HTTP interoperability remains open |

## Pydantic AI Harness parity review

Assessment date: 2026-12-09. Reference: [Pydantic AI Harness capabilities](https://pydantic.dev/docs/ai/harness/) and its [integrations catalog](https://pydantic.dev/docs/ai/harness/integrations/). This is a package-level comparison: several functions exist in the Suite or VS Code host but are not portable, composable capabilities in CodingAgentLib. It does not claim that every Pydantic implementation detail is a unique user-facing feature.

### Existing overlap

Source inspection confirms that the repository already provides guarded files and
commands, a Docker sandbox adapter, model-driven planning and verification,
multi-agent orchestration, persisted/resumable sessions, memory and project
context, MCP client/server support, web/browser research in hosts, multimodal model
routes, result/decision judges, context compaction, and OpenTelemetry GenAI
tracing. Do not report these capability groups as wholly absent when comparing
against Harness. Existing evidence and qualification limits remain in the earlier
ledger and release qualification spec.

### Remaining first-party gaps

| Area | Current repository coverage | Remaining gap to close | Status |
| --- | --- | --- | --- |
| Service integrations | Local tracker MCP supports Linear; the Agent Resources MCP manager connects hosted Streamable HTTP and local stdio servers, stores configuration in SecretStorage, and reviews every tool call. VS Code auth-provider sessions are supported for HTTP connections. | Live-qualify cataloged providers and their auth-provider/scope combinations; retain provider-owned OAuth, permissions and token refresh. Macroscope is a local CLI integration in Harness, not a hosted MCP. | The first-party connection UI supports fixed provider headers and VS Code authentication providers, including explicit destination/scope consent and per-exchange token lookup. The curated catalog includes the official LocalStack stdio server; CLI lists presets and provides a confirmation-gated `mcp connect-preset` path that reads required credentials from the environment and stores them in private MCP storage. Provider interoperability and auth-provider combinations remain unqualified. |
| Reasoning and orchestration | Model-driven planning, workflows, delegation, model mosaics, collaboration and scheduled editor tasks exist in different host modules. | Add composable SDK support for Plan Mode approval state, cross-session peer messaging, concurrent background tools and timer-triggered wakeups. Preserve explicit host ownership, cancellation and permission ceilings. | JavaScript, Python and Rust expose advisory discussion, bounded peer-mailbox callbacks, plan-content-bound approval records, background-task lifecycle callbacks, and one-shot session wakeup schedule/claim/cancel callbacks with idempotency and separate due-event claims. VS Code and CLI persist wakeup schedules and claims in native session events, require confirmation to schedule, notify when due, and never auto-resume or widen permissions. VS Code restores timers on workspace open; CLI offers `sessions wakeups` and foreground `sessions watch`. JavaScript, Python and Rust now provide session-store-backed mailbox adapters that append messages/acknowledgments under the recipient session lease and revision, with a required per-operation host authorization callback and a 256-message per-session cap. VS Code now permits machine-allowlisted shared workspace partitions; CLI accepts repeatable `--peer-workspace-id` values when shared database configuration is available. Cross-workspace discovery reads bounded summaries only; delivery requires confirmation and appends a validated event page plus child manifest, retaining concurrent branches; VS Code reload and CLI resume with a peer-workspace allowlist merge only peer-event suffixes into paused local sessions. Peer delivery and wakeup host behavior remain behaviorally unqualified; shared-storage runtime qualification remains open. The three directory stores share format v1 while SQLite remains Python-only. VS Code/CLI background commands use detached persistent supervisors and bounded redacted job receipts across normal host restarts; crash/interruption recovery and cross-process concurrency remain to be qualified |
| Workspace backends | Local workspace, Docker sandbox, isolated Python environments, and host command wrappers exist. | First-party provider coverage and operational qualification remain open for Smol, BoxLite, OpenSandbox, Kubernetes, Modal, Daytona, Render, Sprites, boxd, and SSH. Define persistence, mounts, network policy and isolation evidence for each provider. | JavaScript, Python and Rust expose `codingagentlib/workspace-backend-v1` with prepare/execute/cancel/dispose callbacks, bounded argv requests and validated receipts. VS Code and CLI Code Mode route each opt-in, allowlisted Node.js step through a separately approved Linux Bubblewrap boundary with no network and the workspace as the only writable host mount; custom adapters require separate preparation and per-step approval and are unavailable in Plan, command-sandbox and multi-agent runs. The optional JavaScript `@tlal/agent-workspace-e2b` package implements an E2B adapter: bounded project snapshot upload, outbound internet disabled, Node.js execution, output/download caps, symlink rejection and revision-checked local synchronization. Its transfer policy skips common secret filenames and generated directories; E2B templates must provide required dependencies because sandbox internet access is disabled. JavaScript/VS Code race execution against timeout/abort and bound cancellation cleanup; Python races async execution against timeout/cancellation and bounds cleanup to five seconds; Rust runs execute callbacks off-thread, enforces deadlines, and wakes waiting calls through active-run cancellation. Cancellation receipts do not prove remote process termination unless the backend confirms it; blocking synchronous callbacks can still occupy their host thread. E2B behavior and remote isolation still require live qualification; additional provider adapters, persistence/mount policy and provider-specific isolation evidence remain open. |
| Browser and desktop | Browser and Playwright tools exist in suite/editor hosts. | Bind host browser engines and desktop screenshot/input tools to a portable adapter; keep profiles, cookies, downloads, session isolation and per-action approval host-owned. Provider-specific Browser Use/CDP/Playwright integrations still need qualification. | JavaScript, Python and Rust expose a browser capability callback boundary with bounded actions/observations, cancellation, untrusted-result marking and mandatory per-action host approval; VS Code and CLI route snapshot/navigation/click/type/key/history/screenshot actions through it while retaining host-owned Playwright sessions, artifacts and approval UI. JavaScript, Python and Rust now expose a separate desktop screenshot/input callback boundary with screen-revision-bound actions, bounded frame data, mandatory per-action approval, single-input frame consumption and untrusted results. CLI `--desktop-adapter` and VS Code `codingagent.desktopAdapterPath` load explicitly trusted modules for single-agent Build runs, prompt for every screenshot/input and send retained pixels only to routes declared image-capable; simulated driver is documented. Actual OS adapter qualification and provider qualification remain open |
| Search and large tool catalogs | Host web research, code search, dynamic tool discovery, retrieval and local embedding options exist. JavaScript, Python and Rust now expose versioned bounded search over the current tool catalogue; results grant no execution authority. The catalog documents Exa Search/Agent, Keenable Search, and You.com Search/Research/Finance MCP endpoints; You.com research tools are opt-in. | Live-qualify the search servers; integrate discovery results into host registries where definitions are not currently discoverable, while revalidating against current schemas and permissions. | Shared Python/JavaScript/Rust lookup shape implemented. Native Rust progressively advertises up to 32 native definitions and validates native submissions against the pending-turn advertised set. The shared VS Code/CLI controller prunes combined native and dynamic host catalogs to 32 definitions, and `discover_host_tools` now exposes purpose groups, focused queries, exact names and paged definitions under a 16,000-byte response cap; successful definitions receive next-turn priority. Python's workspace `Agent` does bounded progressive advertisement with pending-turn validation; generic Python `CoreAgent(tool_discovery=True)`, JavaScript `CoreAgent({toolDiscovery:true})` and Rust `CoreOptions.tool_discovery = true` supply read-only discovery callbacks over currently available definitions and restrict actions to the advertised set. Current-turn authorization remains authoritative. Provider live qualification remains open |
| Context and diagnostics | Session history, compaction, project memory, skills, structured context, OTel traces, BM25 conversation search, and bounded stale-read notices for prior workspace/script reads exist. Search and freshness notices return source/index or hash references with redacted previews where applicable. CLI and VS Code session management expose saved-conversation search. |  Tool-output truncation and spill controls are implemented. Add host Code Mode integrations that bind the portable executor contract to permission-checked, isolated execution. | Python stale-read tests pass; Rust native tests pass. Python/JavaScript/Rust shared search conformance passes. CLI search integration passes; VS Code search UI remains syntax-validated but not extension-host-tested. VS Code stale-read host notification passes with a freshly rebuilt native worker. Portable JavaScript/Python/Rust documentation lookup now composes host-owned search, public HTTPS fetch, result selection and explicit approvals; VS Code and CLI expose reviewed lookup flows. Optional bounded model attribution is attached to generic SDK response events and preserved in later requests; JS/Python/Rust mosaics expose selected model identity. A portable diagnostic compares provider-reported cache hit rates across two configurable windows, and VS Code/CLI usage reports include the default seven-day comparison; missing counts remain unknown and only possible collapses are flagged. The separate streamed-response cycle guard is implemented across generic Python/JavaScript/Rust cores. Generic SDKs and the native VS Code/CLI history view now project bounded redacted tool outputs while preserving full audit events; host spill callbacks and the session-scoped paged `read_tool_output` tool are available. The portable Code Mode loop is implemented in JavaScript, Python and Rust; VS Code and built-in CLI expose opt-in, per-step-confirmed allowlisted Node.js executors with native audit events; cross-language conformance and host runtime qualification remain open. Other listed diagnostics remain open |
| Controls and budgets | Permissions, action/decision gates, output judging, acceptance checks, run budgets and verification controls exist. Native Rust workspace runs now persist declarative acceptance rules and gate completion on recorded tool-result evidence; VS Code and CLI expose the same rules through machine settings and `--acceptance-rules-file`. The Python ReAct host has action-cycle `loopWarning`; portable Python/JavaScript/Rust core accepts soft per-tool/total call limits and opt-in exact-repeat refusal, returning a refusal receipt while continuing the run. The portable core detects repeated calls, repeated results, alternating tool-call cycles and repeated semantic model responses, with error or nudge behavior. Generic streamed structured responses now receive bounded repeated-token-cycle checks before parsing or action dispatch. Host-defined guardrails support input, model-output, tool-call, tool-result and completion phases; all phases fail closed. Built-in secret redaction and bounded destructive-command checks also exist. | Additional document encodings/format parsers and provider-specific billing details remain open. The scanners now also flag selected CSV/TSV spreadsheet formula payloads, YAML object-construction tags, XML external-entity declarations, external doctypes and includes, and ODF archive central-directory entries under Basic/Scripts paths; these are bounded marker checks, not format parsers. Preserve false-positive-safe review behavior and current fail-closed gates. | JavaScript, Python and Rust expose bounded, versioned heuristic injection-marker classification and static artifact checks for executable headers, shortcuts, VBA markers, RTF embedded objects/DDE fields, selected SVG/HTML active content, legacy active CSS constructs (after one bounded CSS escape decode) and PDF actions. UTF-16/UTF-32 BOMs and signature-marked UTF-7 are decoded, and BOM-less invalid UTF-8 falls back to Windows-1252; ZIP-based artifacts receive a bounded central-directory scan for unsafe paths, symlinks, executable/macro/nested-container entries and declared expansion size, without decompression or extraction; unsupported/oversized manifests are explicitly marked unavailable. VS Code and CLI expose local scans; native extension/CLI tool observations and generic SDK cores annotate common textual tool outputs with advisory injection metadata. Native scans inspect a redacted 12 KiB history prefix; generic scans bound selected text fields to 256 KiB. Context-provider values are now scanned before inference with a 16 KiB/128-node bound and an advisory instruction when marker heuristics match; values and permissions are unchanged. CSV/TSV, YAML, XML and ODF checks are bounded marker heuristics rather than full parsers. XML scanning first skips comments, CDATA sections and processing instructions to avoid matching inert markup. Archives are not extracted and no-match is not a safety guarantee. A per-global-storage append-only usage ledger now records deduplicated provider-reported token receipts across sessions/windows; VS Code provides a 30-day report, and CLI can append/report when pointed at the same storage root. Caller-supplied per-model base and optional cache read/write rates produce currency-separated estimates; supported cache token counts and cache hit ratios are reported only when supplied by providers. Provider billing details beyond token rates remain unavailable. Existing shared checks cover limits, retries, loops, guardrails, redaction and destructive-action blocks. Provider-specific streams outside the generic core still require their host to use the incremental guard and cancel its transport on a match |
| Runtime and extension APIs | Durable session snapshots, resumable runs, model mosaic, delegation, workflows, MCP/A2A/ACP/AG-UI and tracing exist. | Add remaining engine-specific checkpoint adapters (Airflow/Hatchet/Lambda/Absurd/pgtask/Azure Durable Task/Render and Rust async CoreAgent execution), further provider-specific managed-prompt adapters, and live qualification. Keep persistence and retry semantics host-owned. | JavaScript, Python and Rust expose bounded tool-free dynamic structured output against the shared schema subset with cancellation and validation retries; VS Code and CLI expose an opt-in read-only adapter with a 20-call run cap. JavaScript, Python and Rust now expose a bounded normalized managed-prompt resolver boundary with exact provider/prompt/version identity checks; VS Code and CLI now use the resolver for source-controlled local prompt workflows with content-hash revisions; all three SDKs plus VS Code and CLI now provide Langfuse adapters; JS/Python/Rust also provide PromptLayer adapters and LangSmith adapters; provider live qualification remains open. Generic JavaScript, Python and Rust cores now support schema-validated idle-only tool registration/revocation with optimistic expected-revision checks and revisioned callback-free catalogs. JavaScript `coreTools()`, Python `async_core_tools()` and Rust `into_core_tools()` now convert the validated host callback adapter catalog into generic CoreAgent registrations; callback contexts carry the current permission ceiling. VS Code and CLI load explicitly trusted JavaScript adapter modules for single-agent Build runs; each call requires fresh local approval and callbacks remain transient. JavaScript and Python adapters now support idempotent close with optional disposers; Rust supports explicit close and drop cleanup. VS Code and CLI invoke JavaScript adapter cleanup at teardown while preserving worker cleanup on errors. Generic JS/Python/Rust runs and native Rust worker launches now accept validated stable caller-selected session IDs for host workflow binding; this does not add engine replay/retry behavior. VS Code and CLI persist a nonsecret adapter ID, bounded catalog hash and dependency-graph fingerprint in the native session; the fingerprint traverses literal CommonJS/ESM dependencies, including lazy literal loads, and rejects computed module loads. Resume requires the matching adapter before model work and reloads callbacks from trusted host code. Callback bodies and module paths are not persisted. JavaScript and Python support Temporal, Prefect, DBOS and Restate session-store adapters; Rust now adapts Temporal Activities and Prefect tasks to `AsyncSessionStore`, but lacks an async CoreAgent/session execution contract. Workflow persistence and retry interoperability are host-owned and not runtime-qualified. Other engine bindings remain open |
| Adjacent Pydantic packages | Test suites and result judges exist; image/media routes and realtime-related app paths are separate host features. | Pydantic Evals, Realtime voice and image/file understanding are separate Pydantic AI packages or core APIs, not ordinary Harness integrations. Compare them separately before claiming parity or adding them to the SDK scope. | Needs separate design |

### Integration implementation contract

LangSmith prompt retrieval is available in the JavaScript, Python and Rust
SDKs, VS Code and CLI through bounded inert-manifest adapters. Provider
interoperability remains unqualified; adapters must avoid deserializing
LangChain constructor manifests.

The Temporal TypeScript `SessionStore` adapter is implemented in the JavaScript
SDK. It bridges `proxyActivities` for session lease/load/save operations,
requires host-owned idempotent persistence Activities, and supports injected
deterministic CoreAgent clock and ID generation. Python now provides an async
Activity adapter and async-store-aware `CoreAgent` run/resume/pending-result
paths, with injectable deterministic clock and ID factory. Host Activity
definitions and replay qualification remain open. Python also provides a
Prefect task adapter over the same async store contract, with stable operation
IDs and bounded JSON snapshots; host task persistence, retries, idempotency,
and cancellation are not supplied or qualified by the adapter. Rust Temporal
binding and other listed workflow engines remain open.

The DBOS TypeScript `SessionStore` adapter is also implemented in the JavaScript
SDK. It checkpoints session-store operations through ordered `DBOS.runStep`
calls and leaves storage callbacks, external-effect idempotency, recovery,
storage schema and retry policy to the host. Model and tool callbacks must also
use DBOS steps; DBOS does not provide Temporal-style deterministic time or UUID
helpers through this adapter. Remaining engines and cross-language adapters
remain open.

Rust Temporal CoreAgent support requires an async session execution contract,
not a blocking wrapper around the current synchronous `SessionStore`. The new
`TemporalSessionStore` covers the async persistence adapter only. Temporal's
Rust Workflows and Activities are async, and Workflow code must issue deterministic
commands without direct I/O or external wake sources. The Rust SDK must route
model, tool and persistence effects through awaited Activities while keeping
workflow decisions deterministic. See Temporal's [Rust SDK determinism and
activity guidance](https://temporal.io/blog/build-durable-applications-rust-temporal-rust-sdk-now-generally-available#activity-io-and-workflow-determinism).

Provider-specific managed-prompt adapters must target currently supported
provider APIs. OpenAI's official migration guide states that its reusable
`/v1/prompts` endpoint shut down on 2026-11-30; do not implement a new adapter
against that retired endpoint. Source-controlled prompt workflows remain the
supported OpenAI-compatible path unless a provider exposes a live retrieval
API that returns pinned prompt content.

The JavaScript, Python and Rust SDKs now include Langfuse v2 prompt retrieval
adapters, and the CLI and VS Code extension expose reviewed resolution using
environment-held credentials. This closes the first-party managed-prompt
adapter gap for that provider only; other provider adapters and live Langfuse
interoperability qualification remain open.

PromptLayer prompt retrieval is now available in the JavaScript and Python
SDKs, VS Code and CLI. It resolves a concrete returned version through the
provider's read endpoint and exposes only provider-rendered prompt kwargs for
review; it does not invoke models or write prompt versions. Rust exposes the
same adapter through a bounded host HTTP callback. Additional managed-prompt
providers and live interoperability qualification remain open.

The VS Code extension and headless CLI now preserve bounded inline generated
PNG/JPEG/WebP image blocks returned alongside structured text. VS Code uses a
save dialog with overwrite confirmation; CLI requires `--media-output` naming
an existing directory inside the workspace and creates digest-named files
exclusively. Remote image URLs are not fetched, media-only replies remain
non-actionable, and provider-specific output interoperability is unqualified.

1. Prefer provider-owned hosted MCP servers and local official MCP servers; do not
   proxy provider APIs or store their credentials in shared configuration.
2. Keep OAuth, tenant consent and token refresh in the host. SDK HTTP transports
   may receive host-owned headers but do not perform browser OAuth.
3. Give tools from each connected server a stable prefix and keep the original
   remote tool name for `tools/call`; trust and permissions are still checked per
   call.
4. Document non-MCP local integrations honestly. Do not claim Macroscope has a
   hosted MCP endpoint because Pydantic Harness currently invokes its CLI.
5. A catalog entry is not live interoperability evidence. Qualify each provider
   with an authenticated list/call path before claiming operational support.

## Invariants

No imported workspace config, document, skill or workflow is executed or implicitly
trusted. Approval configuration is supplied explicitly by the host. Reviewers can
only restrict existing permissions. Rejected, malformed, unavailable or throwing
configured reviewers never execute a tool. Result judges must not turn invalid
completions into verified results; repair budgets pause rather than bypass a veto.
Sandbox tests using injected runners are not live container-isolation evidence.

## Qualification work remains distinct

RQ-1..RQ-6 in RELEASE-QUALIFICATION-SPEC.md still govern live-model effectiveness,
platform/editor acceptance, independent protocols, pinned container isolation and
release provenance. Existing features cannot be certified from module names,
helper-only tests, or another language's results. Update this ledger with actual
implementation paths and observed evidence as work proceeds.

## Observed acceptance evidence (2026-11-27)

CG-1/2: `javascript/local-judge-test.cjs` ran through the actual Python worker;
isolated source packages and installed Python wheel executed judge callbacks.
The extracted VSIX controller imports outside the checkout and includes a
byte-identical generated judge helper.

CG-3/4/8: `test_feature_gaps.py`, Rust core/decision tests and VS Code controller
regressions passed. `feature-gaps-editor-host.cjs` passed in real VS Code 1.147.0:
typed native arrays/revisions, non-terminal reviewer denial, persistent veto and
no native file write. Terminal-review receipts remain distinct from generic
host denial audit events. The first real-host run caught a terminal-review RPC
shape mismatch; the implemented path now uses the existing general event API.

CG-5/6: deterministic process and adapter tests passed. The opt-in live script
`verify-agent-sandbox.py` passed isolation, output limit, timeout, cancellation and
container cleanup against an already-installed pinned local Linux image. This
does not establish cleanup after SIGKILL of the host or other platform/daemon
failure behavior.

CG-7: seven Rust result-judge tests passed without default features, including
repair context, rejection limits, cancellation, callback errors, model and response
budgets. Six core and one beyond-ReAct tests also passed.

CG-9: Python/JS cache, evidence-preview, follow-up, long-summary, malformed-verdict,
false-criterion and redacted-fallback regressions passed. Real Chrome checks
passed missing-helper denial, persistent decision gates and completion repair.

Current broader gates: **161 suite checks**, **82 Python tests**, **167 extension
unit tests**, **14 Rust portable tests**, and **24 native/provider tests** passed.
Exact commands and qualification boundaries are recorded in APPS-STATUS-REPORT.md.
CG-10 now has the refreshed acceptance evidence below. The user-added database production scope remains open.

## CG-10 next-pass implementation contract

Source evidence: `vscode/src/multi-agent-config.cjs` formats role/model/concurrency
instructions, while `controller.cjs` executes one `spawn_agent` branch recursively.
`extension.cjs` supplies the same model closure to children; handoff/session and
execution-mode lookups inside that closure refer to the root controller. Simply
putting the recursive calls in `Promise.all` would not provide isolated routing,
cancellation, permission or UI/session correctness.

Required work:
1. Enforce normalized role IDs and a real 1..8 concurrency limit at the host.
   Resolve per-role models from approved host configuration, not model-supplied
   endpoints. Preserve source/config compatibility and explicit opt-in behavior.
2. Run fresh child contexts/sessions with the parent's permission ceiling,
   inherited review gates and Plan restrictions. Saving roles never starts work.
   Avoid sharing root handoff/memory/session identity with a child.
3. Propagate cancellation, pause/deadline and aggregate resource budgets. Return
   explicit per-child sessions, outcomes/errors and actual receipts; a summary is
   not verification. Do not replay uncertain work or escalate permissions.
4. Keep the main editor session stable while displaying role-tagged child progress.
   File revision guards remain authoritative for concurrent changes. Parent
   completion must account for child edits and current verification evidence,
   rather than relying only on the parent's own edited flag.
5. Verify actual concurrent execution, maximum active children, model routing,
   partial failure, cancellation, denied edits and retained successful receipts.
   Use injected deterministic models and real native-worker checks before making
   broader installed-editor or live-model claims.

## CG-10 implementation evidence refresh

Implemented host scheduler (`agent-group.cjs`), child lifecycle and native receipt
reconciliation (`controller-delegation.cjs`, `rust/src/delegation.rs`) and isolated
configured model adapter (`role-model.cjs`). Nine real-worker/helper tests passed,
including concurrent sessions, DAG failures, parent verification invalidation,
Plan permissions, cancellation/process cleanup and restart uncertainty. The real
VS Code 1.147.0 editor-host check passed concurrent callbacks, configured routing,
child permission ceilings, native receipts and stable root notifications.
Workspace operations remain serialized; child model calls run concurrently.
Full extension regressions passed: 177 tests. The extracted Linux x64 VSIX worker passed 10 database/group tests; controller and role-model imports worked outside the checkout. A separate real HTTP provider test verified two configured models and distinct native sessions.
The earlier source description above records the pre-implementation finding.

## CG-11 editor completion-judge configuration

`extension.cjs` now reads machine-scoped `judgeMode`/`judgeModel`, the manifest
exposes auto/off/complete/strict modes and `purposeModels.judge` remains the higher
priority route. The actual callback converts canonical judge instruction text to
the provider's instruction array. The extension host regression uses its real
settings reader and native worker: the configured judge receives requests, rejects
completion, and explicit off completes without another judge call. Its first run
caught the instruction-shape mismatch. This is deterministic provider evidence,
not live-model quality qualification.

## CG-12 usable relationship operations

Added `edges` property-bearing relationship pages with exact source/target/label
filters, stable tuple ordering and bounded keyset cursors. `unlink` atomically
removes one exact labeled relationship, participates in batch rollback and retains
node records. JavaScript methods/types, Python and Rust agent discovery/permissions,
MCP query tools and ASGI namespace ceilings are wired. Real Chrome checks passed
all registered apps at that time; native Worker and independent MCP SDK checks passed. Edge operations
reject document `expectedRevision` rather than silently implying a concurrency
guard. Live cursor pages are not a multi-page snapshot; edge CAS is not claimed.

## CG-13 transport contract capacity

A real service seeded 100 documents with 262,000-character properties and
4096-dimensional vectors. The native worker rejected the valid search with the
old 32 MiB cap. The 64 MiB cap now accepts the entire documented result and still
rejects oversized HTTP responses before parsing. The boundary fixture's initial
server closed with an unread request, causing a TCP reset; it now drains the
request before streaming its deliberately oversized response. No storage limits,
request limits or model-context budgets were increased.

## Rust generic durable session store

The JavaScript, Python and Rust directory-backed generic `SessionStore`
adapters now share `codingagentlib/directory-session-store-v1`: UTF-8
length-prefixed tenant/session identity hashing, bounded JSON snapshots, private
POSIX modes, create-only cross-process leases, persisted-owner checks, revision
limits and atomic replacement. Directory saves can move between all three
SDKs; Python SQLite remains Python-only. Node's prior JSON-serialized filename
hash remains a read fallback, with legacy-lock exclusion during migration.
Stale lease administration, end-to-end cross-runtime resume qualification and
power-loss guarantees remain open.

## Persistent command recovery hardening

VS Code and CLI uncertain background-command receipts continue to consume
active-job capacity and prevent retries until an explicit
`reconcile_background_command` call. Both hosts require fresh user confirmation
for reconciliation, including when CLI `--yes` is set. Reconciliation records
that the user reviewed possible side effects; it does not assert success or undo
effects. Reconciliation now fails closed if the child is still alive or its process
identity cannot be verified; the user must cancel a surviving child first. Host
instructions and the extension guide state these semantics.
Earlier syntax, inventory JSON, SDK documentation-index and whitespace checks
for the persistent supervisor are recorded above. The added child-process guard
passed `node --check` and `git diff --check`; behavioral tests were not run. Starting
a job refreshes restored receipts first, so terminal jobs are removed from active
capacity without requiring a separate inspection call. Runtime crash/recovery
and cross-process concurrency qualification remain open.

## Peer-mailbox inbox contract alignment

The native worker previously appended a `trust` property to stored inbox message
objects, while the portable JS, Python and Rust validators reject unknown
message fields and add their own `untrusted` marker after validation. The worker
now returns only the versioned message fields, allowing all three SDK contracts
to validate and label messages consistently. Portable SDK compilation and the
`codingagent-worker` target (`cargo check --locked --features coding --bin
codingagent-worker`) passed using the installed stable toolchain directly; the
configured snap launcher itself is unavailable in this environment. Runtime
inbox delivery still needs behavioral verification.

## Peer-message retry idempotency

The portable JS/Python/Rust peer-message request now accepts an optional stable
idempotency key. VS Code/CLI derive a default key from the stable native tool
call ID; caller-supplied keys can be reused after an uncertain receipt. Native
message IDs are deterministic hashes scoped to sender, recipient and key. The
worker returns the prior receipt for identical content regardless of the
recipient's later status, and rejects key reuse with changed content. SDK, host,
and native worker compile/syntax checks passed. Send receipts return the effective
key (including the host-derived default) so callers can reuse it after an
uncertain result. VS Code/CLI now apply that default only when the key is
absent, and validate the message before prompting. Uncertain-send runtime
behavior remains unqualified.

Paused-session target listing now uses sorted session-ID keyset pagination with
a bounded 1..50 page size and explicit `nextCursor`/`done` fields. The VS Code
and CLI tool schema exposes the cursor and limit; the extension guide documents
the page bounds. JavaScript and Python expose optional `listTargets`/
`list_targets` callbacks; Rust exposes `with_targets`. All three SDKs validate
the target page, require sorted strictly advancing IDs and a matching next
cursor, and mark summaries untrusted. VS Code/CLI now use the same
portable validation API. Native worker and portable Rust compilation, JS/Python
syntax, docs-index and whitespace checks passed. Behavioral inbox and target
pagination remain unqualified.

## Encoded HTML/SVG artifact markers

The JS, Python and Rust artifact scanners now map fullwidth ASCII, remove a
small set of invisible separators, then decode one bounded pass of ASCII
percent escapes followed by common named and bounded numeric HTML character
references (including numeric references without a trailing semicolon), URL
separators and attribute punctuation, before applying existing
HTML/SVG active-content checks. This detects encoded
markup and scheme separators without extracting or executing files. Generated
VS Code helper, JS/Python syntax, portable Rust and native worker compilation,
docs-index and whitespace checks passed. Behavioral scanner coverage and other
document encodings remain open.
