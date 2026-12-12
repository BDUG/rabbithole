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
| Service integrations | Local tracker MCP supports Linear; provider MCPs are cataloged in the integration guide, and SDK transports import, namespace and boundedly paginate tool catalogs. | Add a first-party VS Code connection/authentication flow if these should be managed inside RabbitHole; retain host-provided OAuth, permissions and token refresh. LocalStack has an official stdio MCP. Macroscope is a local CLI integration in Harness, not a hosted MCP. | Catalog and transport adapters updated; providers not live-qualified; in-app connection flow open. |
| Reasoning and orchestration | Model-driven planning, workflows, delegation, model mosaics, collaboration and scheduled editor tasks exist in different host modules. | Add composable SDK support for Plan Mode approval state, cross-session peer messaging, model Advisor calls, concurrent background tools and timer-triggered wakeups. Preserve explicit host ownership, cancellation and permission ceilings. | Host features overlap; portable SDK parity open |
| Workspace backends | Local workspace, Docker sandbox, isolated Python environments, and host command wrappers exist. | No first-party adapters for Smol, BoxLite, OpenSandbox, Kubernetes, Modal, E2B, Daytona, Render, Sprites, boxd, or SSH workspaces. Define lifecycle, persistence, cancellation, mounts, network and isolation contracts before selecting providers. | Open |
| Browser and desktop | Browser and Playwright tools exist in suite/editor hosts. | No portable SDK capability adapters matching Browser Use, CDP Browser, Playwright Browser, or Computer Use. Desktop screenshots/input and browser session ownership need explicit host interfaces. | Open |
| Search and large tool catalogs | Host web research, code search, dynamic tool discovery, retrieval and local embedding options exist. The catalog documents Exa Search/Agent, Keenable Search, and You.com Search/Research/Finance MCP endpoints; You.com research tools are opt-in. | Live-qualify the search servers; add a portable Tool Bridge / on-demand tool-search contract and usage guidance where the host cannot use its current dynamic registry. | Endpoint catalog updated; providers not live-qualified; tool bridge open |
| Context and diagnostics | Session history, compaction, project memory, skills, structured context and OTel traces exist. | Add searchable full tool work logs, BM25 conversation search across compacted history, stale-file notifications for previously read files, provider documentation lookup, cache-safe cross-model history labels, tool-output truncation/spill controls and prompt-cache-collapse reporting as composable SDK extensions. Add a Code Mode contract that keeps intermediate tool results out of model context; current script runners are host execution tools, not that loop abstraction. | Open |
| Controls and budgets | Permissions, action/decision gates, output judging, acceptance checks, run budgets and verification controls exist. The Python ReAct host has action-cycle `loopWarning`; portable Python/JavaScript/Rust core accepts soft per-tool/total call limits and opt-in exact-repeat refusal, returning a refusal receipt while continuing the run. The portable core also detects repeated calls, repeated results and alternating tool-call cycles, with error or nudge behavior. Host-defined guardrails support input, model-output, tool-call, tool-result and completion phases; all phases fail closed. Built-in secret redaction and bounded destructive-command checks also exist. | Add first-party prompt-injection classification and artifact scanning; add repeated-response and streamed-content loop detection; add per-tenant cross-window spend reporting. Preserve current fail-closed gates. | Shared Python/JavaScript/Rust tests cover per-tool and total limits, exact-repeat refusal, retry after tool failure, repeat history after resume, loop patterns, all guardrail phases, secret redaction, result withholding, destructive-action blocks and invalid preflight. Python async-run cases verify budget and loop behavior plus lease cleanup. First-party injection/artifact checks, repeated-response/stream-content detection and spend remain open |
| Runtime and extension APIs | Durable session snapshots, resumable runs, model mosaic, delegation, workflows, MCP/A2A/ACP/AG-UI and tracing exist. | Add engine-specific checkpoint adapters (Temporal/DBOS/Prefect/Restate/Airflow/Hatchet/Lambda/Absurd/pgtask/Azure Durable Task/Render), managed-prompt adapters, dynamic structured output and a validated capability creation lifecycle. Keep persistence and retry semantics host-owned. | Open |
| Adjacent Pydantic packages | Test suites and result judges exist; image/media routes and realtime-related app paths are separate host features. | Pydantic Evals, Realtime voice and image/file understanding are separate Pydantic AI packages or core APIs, not ordinary Harness integrations. Compare them separately before claiming parity or adding them to the SDK scope. | Needs separate design |

### Integration implementation contract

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
