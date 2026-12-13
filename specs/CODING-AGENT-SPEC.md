# Coding Agent & SDK Specification

## 1. Core Capabilities
- **Host capability binding**: VS Code and CLI trusted host-tool callbacks remain host-owned and are reloaded from an explicitly configured module on every run. Native sessions bind the adapter ID, bounded eagerly loaded CommonJS dependency-graph hash and advertised catalog hash before model work. Resumes fail closed when the adapter is missing or differs. Session/profile data never stores callback code or module paths; lazily loaded CommonJS dependencies and dynamic imports remain outside the fingerprint.
- **Cross-runtime durable generic sessions**: JavaScript, Python and Rust directory-backed `SessionStore` implementations share `codingagentlib/directory-session-store-v1`: a length-prefixed UTF-8 tenant/session SHA-256 identity, private `.lock` owner files, bounded JSON snapshots, revision ceilings and atomic replacement. Stores verify the persisted lease owner before saving and never steal stale leases. Python SQLite remains a separate Python-only backend. Legacy Node filename reads are retained for migration; mixed old/new Node writers must not run concurrently.
- **Temporal TypeScript session binding**: The optional `@tlal/agent-store-temporal` package adapts Temporal workflow `proxyActivities` to the JavaScript `SessionStore` contract for lease, load and revision-checked save operations. Host Activities own durable storage, tenant authorization and retry/idempotency policy; save calls include a stable operation ID. Temporal workflow hosts inject the deterministic `workflow.now()` clock into CoreAgent and route model/tool I/O through Activities. The adapter caps snapshot payloads at 1 MiB by default and does not provide Temporal workflow definitions or Activity implementations.
- **VS Code Agent Harness Profiles**: The dedicated Agent Profile Activity Bar view edits portable `rabbithole-agent-profile/v1` JSON profiles containing ontology term aliases, semantic workflow stages/transitions, and scoped `must`/`should` constraints. One loaded/saved profile is active per workspace and its bounded semantic context is supplied to RabbitHole and Agent Multiplexer model turns. Workflow and constraint prose guides the model; it is not executable or deterministic host enforcement. An optional Coding Agent settings snapshot omits secrets, inline URL credentials, permission grants, command allowlists, command approval mode and shared-store settings. Loading does not apply the snapshot; a separate modal-reviewed action applies supported settings. Profile state uses the existing workspace-state memento and generic configuration archive bridge. Profiles never grant tools or bypass host permissions, approvals, allowlists or verification.
- **Cross-runtime guardrails**: The generic JavaScript, Python and Rust SDKs apply a common guardrail lifecycle to user input, model output, tool calls, tool results and completion. Their hosts may add phase-scoped checks that can only deny; missing, malformed, throwing or ambiguous decisions fail closed. Built-in secret redaction sanitizes provider-facing requests and model-response audit payloads; it does not rewrite session-store receipts or host event callbacks. Built-in destructive-command rules deny known high-risk command forms before tool execution. VS Code uses the shared redaction and command rules at provider, notification, webview and action-review boundaries; it does not expose SDK callback policies as extension settings. SDK denials are recorded with their phase and rule ID; VS Code command blocks are surfaced as guardrail messages. Neither grants permissions or counts as approval, and neither bypasses existing tool permission, command allowlist, verification or OS sandbox boundaries. SDK tool-result denials discard the returned value before it enters later model context. Guardrail findings and redaction behavior are documented per host, and disabled/unsupported phases are not implied.
- **Portable desktop screenshot/input capability**: JavaScript, Python and Rust provide a callback-only session boundary for PNG/JPEG/WebP capture and click/type/key/scroll input. Frames are capped at 2 MiB, actions at 16 KiB, and ordinary observations at 128 KiB. The SDKs accept input only for the latest successful captured screen ID/revision and check again after approval; hosts must recheck at execution because the display can change. Each capture/input operation requires literal host approval; screenshot and action results are untrusted, and audit events omit screenshot bytes and typed text. The SDKs do not include OS drivers or approval UI. VS Code and CLI expose opt-in trusted CommonJS drivers for single-agent Build runs; no OS driver is bundled and provider/OS qualification remains open.
- **Portable staged tool discovery**: JavaScript, Python and Rust expose `codingagentlib/tool-discovery-v1` over the host-supplied/current catalog. Stage one (`listGroups`) returns purpose-group IDs, labels and counts; stage two filters bounded definition pages by group or query, with exact-name lookup and pagination also supported. A descriptor may declare `purposeGroup` (or `group`); otherwise SDKs classify by tool-name purpose patterns and put unmatched tools in `other`. Discovery is read-only metadata; it never enables a tool, changes permissions, or executes a discovered call. The Python workspace `Agent` and native Rust workspace runtime progressively advertise up to 32 definitions for large catalogs and validate actions against that pending-turn set. Generic JavaScript `CoreAgent({toolDiscovery:true})`, Python `CoreAgent(tool_discovery=True)` and Rust `CoreOptions.tool_discovery = true` add a built-in read-only `discover_tools` callback unless the host supplied one, progressively select current available definitions and restrict actions to that set. The shared `ModelRequest.toolDiscovery` field carries versioned advisory metadata in all SDKs. The VS Code/CLI controller prunes combined native and injected catalogs and restores successfully discovered definitions on the next turn. Host registries and authorization remain authoritative, including when a model-visible tool list was pruned.
- **Durable generic peer mailbox adapters**: JavaScript, Python and Rust can bind the portable peer-mailbox contract to their host-configured leased, revisioned session store. A per-operation host authorization callback is required. Sends append bounded untrusted messages only to paused recipient sessions, capped at 256 messages per session; acknowledgments are separate user events; neither operation starts a run or grants permissions. Idempotency keys deduplicate retries. Cross-workspace delivery is possible only when the host shares the same store and tenant and knows the recipient ID; target enumeration remains host-owned. The directory-store format is interoperable across all three SDKs, while end-to-end shared-storage runtime qualification remains open. VS Code and CLI retain their confirmed same-workspace native mailbox adapter.
- **Streamed response loop guard**: Generic JavaScript, Python and Rust cores apply `codingagentlib/stream-loop-guard/v1` to structured model text streams before parsing, output review or tool dispatch. Repeated token cycles are rejected with a bounded finding. JavaScript async iteration closes on abrupt exit; Python explicitly closes exposed sync/async iterators on completion, cancellation, loop detection and size/parse failure; Rust drops the consumed iterator on exit. Transport cancellation depends on adapters wiring iterator cleanup to request cancellation. Hosts that stream outside generic core buffering may use the public incremental guard, and remain responsible for transport cancellation and resource cleanup. Plain non-streamed responses retain their existing handling.
- **Model transport cancellation**: JavaScript model/tool promises and streamed iterator reads race the supplied `AbortSignal`, and early stream exit calls iterator cleanup where available; Rust callbacks receive a `CancelHandle`. Python callbacks may retain `model(request)` or opt in to `model(request, cancel_event)` / `model(request, *, cancel_event=...)`; the core detects the named parameter and passes the current caller-owned event. Python `async_run` races awaitable model calls, async iterator reads and async tool callbacks against that event, cancels pending tasks and closes streams when supported. A tool interrupted after its start is retained as uncertain. Synchronous callbacks must check the event themselves. Cancellation remains cooperative and adapters must connect the signal/event to their transport. Stream iterators are closed on early exit when supported.
- **Cross-model history attribution**: Generic JavaScript, Python and Rust SDKs advertise `model-attribution`; optional validated `{model, provider?, route?}` metadata is stored beside each successful response, redacted and preserved in later model requests as routing metadata. JS/Python mosaics expose the selected model identity; Rust `ModelMosaic::into_model_with_attribution` returns paired callbacks. Labels do not prove response correctness or alter the response schema; hosts must keep credentials out of identifiers. No model label is added when attribution is unconfigured.
- **Streamed response loop guard**: Generic JavaScript, Python and Rust cores apply `codingagentlib/stream-loop-guard/v1` to structured model text streams before parsing, output review or tool dispatch. Repeated token cycles are rejected with a bounded finding. JavaScript async iteration closes on abrupt exit; Python explicitly closes exposed sync/async iterators on completion, cancellation, loop detection and size/parse failure; Rust drops the consumed iterator on exit. Transport cancellation depends on adapters wiring iterator cleanup to request cancellation. Hosts that stream outside generic core buffering may use the public incremental guard, and remain responsible for transport cancellation and resource cleanup. Plain non-streamed responses retain their existing handling.
- **Dynamic structured output**: JavaScript, Python and Rust expose `codingagentlib/structured-output-v1` with a caller-provided schema from the bounded shared JSON Schema subset, secret-redacted prompt/context, tool-free model callbacks, cancellation and at most five validation attempts. Helpers return only schema-valid values or bounded validation errors; they do not call providers, execute results or persist output.
- **Code Mode executor boundary**: JavaScript, Python and Rust expose `codingagentlib/code-mode-v1` as a model/executor callback loop. The model receives only bounded, secret-redacted `modelOutput` values explicitly returned by the trusted host executor; executor receipts are bounded audit events and are not fed back into model history. Host context is redacted and bounded before model use. The SDK hashes submitted code and enforces goal/context/code/output/receipt/step bounds, but never evaluates code, creates a sandbox, grants tools or persists executor state. Hosts must bind the executor to their current permissions, allowlists, cancellation and OS isolation. This is separate from Python CodeAct and existing script/program tools. The VS Code extension and built-in CLI expose opt-in host adapters: VS Code uses `codingagent.codeModeEnabled`, and CLI uses `--code-mode`. Both require Build mode, saved command permission and allowlisted Node.js. The default local backend runs each approved allowlisted Node.js step under Linux Bubblewrap with network access disabled, system files read-only, and only the workspace writable; it fails closed when the required sandbox profile or executable identity cannot be verified. A trusted `workspace-backend-v1` module can be selected with VS Code machine setting `codingagent.workspaceBackendAdapterPath` or CLI `--workspace-backend-adapter`; every generated code step then requires a separate approval before backend execution. Adapter modules run with host privileges and own provider credentials/isolation. Custom adapters are unavailable in Plan, command-sandbox and multi-agent runs. Native session receipts and backend cleanup warnings are retained for explicit history inspection but replaced with placeholders in model history; cleanup failure never turns an already completed step into a retryable tool failure.
- **Custom workspace preparation approval**: VS Code and CLI must request a distinct interactive approval before invoking a trusted custom workspace adapter factory or its `prepare` callback. This approval covers adapter initialization and possible workspace transfer; it is required even with CLI `--yes`. Per-generated-code-step approvals remain separate. The default local Bubblewrap path keeps its existing per-step approval behavior.
- **Bounded tool-output context and spill references**: Keep the full tool result in the durable/audit event and pass a separately projected event view to the model. Apply tool-result guardrails and secret redaction before projecting output. Generic SDKs support an opt-in byte limit and host spill callback; when enabled, JavaScript, Python and Rust add a read-only `read_tool_output` tool unless the host supplied one. The built-in reader pages the redacted full result from retained session history, applies ordinary core policy and guardrails, and is excluded from recursive projection. The native VS Code/CLI worker projects oversized successful observations from the model request while retaining full session events, and provides session-scoped `read_tool_output` pages through its normal read-tool permission path. Output reads are bounded and redacted; a call ID reference grants no access outside its owning session. It remains valid only while its successful observation is retained in that session: deleting the session, or applying a host retention policy that removes the observation, expires the reference and the read returns unavailable without falling back to an external spill store. Session stores do not impose an implicit TTL. The SDK must not write artifacts to a filesystem or remote service on its own. Further work remains for behavioral cross-language conformance and extension-host/CLI runtime qualification. Preserve complete original receipts for replay and audit; never replace the stored result with a preview. Required fixtures cover UTF-8 byte boundaries, secret redaction ordering, oversized output without a store, successful spill/read, stale references, authorization denial and bounded paging.
- **Python runtime command isolation**: The default `host` mode runs allowlisted commands with the relay process's OS permissions and is not a sandbox. An operator may select `docker` mode only with a locally available digest-pinned image authorized at server startup. One-shot `run_command`, `run_script`, `nodejs` and `python3` calls run with network disabled, a nonroot numeric UID, a read-only container root, resource/output/time limits, and the configured workspace mount. The image must provide `python3`; startup verifies this because an in-container watchdog must outlive a killed relay/client process and stop the task at its bounded deadline. Managed scripts receive a temporary per-command staging mount that is removed after execution. Interactive process tools and host Python environment tools are unavailable and rejected in this mode. Discovery and health data must report the active mode; a single-image watchdog probe does not imply host power-loss or cross-platform qualification.
- **VS Code saved-session handling**: The session drawer searches goal text, status and ID; identifies the current session; distinguishes completed, paused and waiting runs; surfaces an unanswered question or saved completion summary; and offers refresh and new-session actions. The top bar provides a `+` action to start a fresh session. New sessions default to edits and commands disabled; users may opt into either permission before the normal Build run confirmation. A selected Agent Profile may preselect its explicit run defaults. Plan mode keeps effective permissions off. Selecting a saved session restores its transcript and displays its saved permissions without executing work; those permission controls stay read-only for that session. A saved chat run may be resumed only when incomplete and after the normal run approval flow, using that session's saved permissions. For Agent Multiplexer task sessions, the task's current saved edit/command configuration is synchronized to the stopped runtime session before resume; saved Plan mode keeps the user's stored choices while its effective permissions remain off. Starting a new session clears the active transcript and auxiliary drawers while preserving saved sessions and the unsent workspace draft.
- **VS Code chat branches and workspace snapshots**: From Saved sessions, a user can branch any stopped session into a new paused session with a fresh ID, a copied transcript and independent workspace snapshot. The source session remains unchanged; the branch inherits its saved run settings and still requires normal run approval before resuming. Branching an existing branch first offers to restore that branch's latest saved workspace snapshot and records a safety snapshot of the current workspace. Each branch can explicitly restore its own latest snapshot after confirmation; restoring also saves a safety snapshot. Branch runs capture a new branch workspace snapshot when they settle. Branching a non-branch session captures the current saved workspace as its starting snapshot. Snapshot creation, restore and branching never invoke a model or execute transcript content.
- **VS Code `/goal` mode**: `/goal <task>` selects Build mode, the implementer persona, and a 500-step run budget. The session persists this mode across resumes. It resolves uncertainty autonomously by using workspace evidence and the safest useful permitted option rather than asking the user to choose, clarify, or grant permission. If the model still returns `ask`, the controller retries that planning step up to three times with a structured recovery hint; after the limit it pauses without surfacing the question. Existing run approval, session permissions, executable allowlists, guardrails, and verification gates remain authoritative. If no safe permitted route exists, the agent reports a partial or blocked result rather than claiming completion.
- **VS Code `/plan` mode**: `/plan <task>` selects the planner persona and a read-only Plan run. The host preserves the user's selected edit and command permissions in the saved session, but forces both effective permissions off for every model turn, filters non-read tools, blocks non-read actions after model response validation, and skips configured verification commands. Run approval displays the effective permissions. The plan is returned in the conversation as reference material; Plan mode makes no implementation or verification claim. The saved session remains in Plan mode when resumed, without changing its stored permission choices. Implementation requires a separate Build run with its normal permission and approval flow.
- **Paused-session answer suggestions**: For an agent question, RabbitHole and the Multiplexer can ask the configured model for a concise response draft using bounded saved-session context. The draft is editable and never resumes the session by itself; the user must choose Resume/accept the follow-up and complete the normal run approval. The suggestion request has no tools and must ask for clarification when the saved transcript does not contain enough information. Web-only providers may not support this suggestion action.
- **Multiplexer task resolution dialog**: Paused, failed and interrupted built-in tasks with saved sessions can open a temporary multi-turn chat using the task's configured model and bounded saved-session context. The dialog has no tools, does not update the board/session, and is not saved. Only an explicit **Resume task with this reply** action may use the latest assistant reply as a recovery follow-up; the task's configured run-approval setting and task permissions still apply. Web-only providers do not support this dialog.
- **Multiplexer Resolution Board**: Kanban **Auto resolve** starts a bounded recovery sequence for failed built-in tasks and paused/interrupted built-in sessions. It assigns up to four enabled multi-agent roles independent diagnostic tasks with edits, commands and shared host file tools disabled. The controller requires a complete report from every assigned role before the task agent can act; incomplete groups pause recovery. The task agent's existing permissions, run approval, tool approvals and attempt cap remain in force. Board status and redacted role summaries persist on the task record for review; reports are untrusted diagnostic evidence and do not replace verification or human review.
- **VS Code global resource library and remote discovery**: The **Agent Resources** Activity Bar view uses **Resources** and **Workflow Designer** tabs to switch between the resource manager and dedicated visual designer. The resource manager manages skills, agent personas, workflows, MCP server discovery, public source URLs and native-tool defaults separately from RabbitHole chat. Its global resources and editable source catalog use a user-global JSON file at `context.globalStorageUri/resources.json`, with a versioned schema, bounded entries, atomic writes and per-entry SHA-256 checks before resource updates/deletes. Version 5 reconciles the default source list during migration while preserving custom source entries. The initial catalog contains the supplied skill, agent, workflow and MCP URLs plus the official MCP Registry API. Workflow-engine defaults are LlamaIndex Workflows, n8n, Dify, Langflow, Flowise, Temporal, Activepieces and Windmill; LangGraph is omitted without a documented first-party MCP server interface, and Langfuse is grouped as an observability MCP source. Source retrieval accepts public HTTPS URLs, bounds network responses, rejects private or reserved destinations, and presents fetched files as drafts for review; text over 64 KiB is shortened and marked, and GitHub repositories without a matching resource file offer a README preview. MCP Registry discovery searches active latest server versions with pagination and presents inert metadata and public links; registry discovery does not install or launch servers. Explicit connections use the host's HTTP/stdio MCP transports; connection metadata stays in globalState and endpoints, headers and stdio configuration stay in SecretStorage. Catalog loading does not contact servers or start stdio processes; tool discovery requires an explicit connect or refresh action. Global resource enabled states and disabled native-tool defaults are stored alongside the entries. Project resources remain discoverable as source material when no global resource with the same ID takes precedence; project skills can be edited in place or copied globally, and project agent/workflow sources can be copied into the global library without changing the source. Tool controls can disable native tools globally but cannot grant command, edit, network or filesystem permissions. Imported files are reference data, never executed; selected skill and persona text may be sent to a model as context. Saving a resource profile packages the global skills, personas and native workflows as inert JSON; placing it under `profiles/resources/` makes its workflows selectable by ID in Configurator recipes. This file is local to the VS Code extension host and does not use the workspace shared database or relay.
- **VS Code skills, scripts and workflows authoring/execution**: The Agent Resources view supports skill create/edit/import, persona create/copy/edit, native workflow JSON create/copy/edit, enable/disable, and global deletion. Its **Resources** and **Workflow Designer** tabs switch between the resource manager and a dedicated designer with table and graph views that edit the same workflow model; a resource opens directly into the designer, and the Command Palette command opens it without opening chat. The RabbitHole chat drawer does not host a workflow designer. Native Suite workflows use `suite-tool-workflow/v2`: `{ format, id, name, description, inputs, steps }`; each step carries an ID, kind, target ref, argument object and dependency IDs, with optional failure, timeout and condition settings. Legacy native `nodes` definitions can be opened and canonicalized on save/export. Imported workflow files stay inert. Connected MCP tools appear as distinct native tool-step choices; exact normalized matches to local tools are suggestions only, and remote tools remain separate. The designer can author/import n8n-native workflow JSON and publish it through the n8n public REST API; API URL and key are entered for each publish action and remain transient. Create/update and active publication are explicit user choices. MCP connectivity to other workflow engines exposes their tools but does not imply a workflow publishing API or native-format conversion. Native Suite execution in the local relay is an explicit action that stores a version in the relay's local SQLite workflow library, runs a pinned revision after preflight and modal approval, and retains an audited session. The visual relay adapter supports 1–16 native tool steps, orders dependencies topologically and runs them sequentially; agent, skill and reviewer nodes remain prompt/orchestration references, while the relay enforces its tool allowlist and edit/command permissions. This execution path is separate from the Agent Multiplexer task-flow board and does not change its visualization. The designer drafts prompts without starting execution and has no AutomatiX import/export dependency. Managed scripts remain session scoped and execute only via the native allowlisted script tools after run approval; editor support must make create/read/list/run/delete lifecycle discoverable without bypassing command permission or output audit.
- **VS Code coding tools**: Retain the native Rust worker as the source of truth for file/search/patch operations, code navigation/diagnostics, Git, terminal/process control, managed scripts, web research, reusable tools/workflows, multi-agent delegation and review. Tool discovery and UI labels reflect actual host support; no Python-only tool or remote MCP capability is implied unless the VS Code host can execute and audit it. Global tool defaults only filter the native tool catalog and never grant capabilities. Managed script lifecycle is available through the native Tools tab and native script tools, with allowlist and command approval checks.
- **VS Code RAG Integrations and ingestion**: Provide a sibling Activity Bar view for Qdrant, Pinecone, Weaviate, Chroma, Milvus, pgvector, Elasticsearch, OpenSearch, LanceDB and FAISS. Save multiple named connection profiles per provider and keep retrieval, content-management and content-write embedding API keys in SecretStorage, isolated per connection. The active native `rag_search` tool remains available for the active provider; each configured saved database connection also appears as a separate, read-only `rag_search_<provider>__<connection-id>` tool in Agent Resources. These tools bind to the saved endpoint, collection, namespace and retrieval credentials; the model cannot redirect a profile tool to another endpoint, and each connection tool switch is reversible in Agent Resources. Profile secrets are copied into worker memory for the run, removed from its runtime research configuration when the run ends, and redacted from configuration inspection. RAG results remain untrusted reference data. The view stages supported UTF-8 text files selected directly or recursively from folders into its private per-workspace library, skips symlinks and generated/dependency directories, and never executes imported content. The Coding Agent may propose per-source chunking strategy, size and overlap from bounded excerpts; proposal output is validated and chunk text is generated deterministically by the host. An optional local relay mode creates read-only, no-tools Coding Agent sessions; excerpts are retained in relay session history and require explicit user confirmation before analysis. Users can select one or more configured connections as ingestion targets and confirm sequential upserts; a later target failure does not roll back completed earlier writes. Direct REST adapters cover Qdrant, Pinecone, Weaviate, Chroma, Milvus, Elasticsearch and OpenSearch. pgvector, LanceDB and FAISS use a separately configured HTTP gateway contract. Chunk preview and provider-neutral JSONL export remain available; export does not write to a database. Remote writes/deletes must never be exposed as agent tools.
- **VS Code shared database writes**: When `codingagent.sharedStore.enabled` is active, the host substitutes database-first writes for workspace file edits, managed script create/delete, and revisioned native worker skill/workflow/reusable-tool saves. It verifies the immutable remote revision before updating the local runtime or workspace mirror; Rust continues to own subsequent reads, listing and script execution. The user-global resource library remains in its extension-global JSON file and is independent of the workspace database. Terminal/editor/CLI writes and transient workflow execution state remain local-first, so shared mode is not a remote filesystem or a guarantee that every process write is database-authoritative.
- **VS Code session provider selection**: The session header clearly identifies the selected transport and model and provides a provider switch for the configured default, OpenAI-compatible API, suite relay and each supported web provider. A selection made before the first run applies to the new session; a change to a saved session is pinned to that session and applies on its next run/resume. Restoring a session restores its provider. Switching does not rewrite global endpoint/model settings or bypass existing SecretStorage, provider validation, user run approval or cancellation.
- **Wisper conversation archives**: Suite chat and SDK session exporters use the `wisper-conversation/v1` and `/v2` contracts in [WISPER-SPEC.md](WISPER-SPEC.md), `codingagentlib/wisper.schema.json` (v1), and `codingagentlib/wisper-v2.schema.json` (v2). JavaScript, Python and Rust validate both envelopes and project native session events into inert `agentEvents` while preserving original event payloads, call IDs, order and available timestamps. V2 adds workspace task records, snapshot references, and conversation branch points. `suite-conversation/v1` remains importable. Imports never write tasks, apply proposals, restore permissions, resume sessions, invoke tools or fetch remote attachments. Default suite-chat exports omit hidden provider requests, system prompts and full document snapshots; explicit SDK session projections preserve tool observations that hosts should review before sharing.
- **Assistant output quality**: Coding-agent prompts ask for a direct, concise Markdown completion with named changes/findings and verification status grounded in observations. Python and native Rust `Agent.submit` return reported verification separately from runtime-derived evidence; acceptance details are included where supported. The JavaScript coding loop records observation-derived evidence and configured acceptance with the final assistant message. VS Code renders live and saved completion cards as safe Markdown and keeps reported verification separate from observed command/check evidence.
- **ReAct Loop (`ReactAgent` in `codingagentlib/python/react.py`, `loop.js`)**:
  - Supports `sense -> plan -> act -> observe -> reflect -> verify` with context compaction (`compactedHistory` / `compressConversation`), deterministic `workingBrief` and `decisionGuidance`, result-sensitive action-cycle detection, structured `repairHint` recovery, and optional multi-action turn batching (`actions: [...]`, halting immediately on failure). Python pauses an unchanged permission-denied action before retrying it; a new user follow-up opens a fresh decision segment. The separate same-action failure budget pauses after three failures and resets after a successful retry, a recorded file-tool edit, or a new follow-up.
- **Optional Decision Models (`codingagentlib/python/decision_model.py`, `loop.js`)**:
  - Modes: `off`, `assist` (advisory `request.decision`), `gate` (pre-execution approval/veto with rationale feedback).
- **Managed Python Virtual Environments (`codingagentlib/python/agent_pyenv.py`)**:
  - Isolated `.venv` environments under `.suite-agent/pyenvs/<name>/`.
  - Prefers `uv` (`uv venv` / `uv pip`), falling back to stdlib `venv` + `pip`.
  - Enforces host command allowlist (`resolve_command`) and PEP 508 package spec validation.
- **Script Harness & Library (`codingagentlib/python/agent_harness.py`, `codingagentlib/python/runtime_tools.py`)**:
  - `script_run` executes managed, inline, or `libraryId` scripts inside a managed virtual environment with PEP 723 dependency bootstrap, `agent_io.load_input()` / `agent_io.emit()` / `agent_io.artifact_dir()`, and `AGENT_RESULT:` parsing. `script_run` is also supported in `agent_workflows.STEP_TOOLS`.
  - `ScriptLibrary` stores versioned, searchable scripts with run statistics and automatic credential/path-screened capture.
  - Portable SDK v1 (`CoreAgent` / `create_agent` / `createAgent`) exposes generated scripts, `ScriptLibrary`, `PythonEnvironments`, `ToolLibrary`, and allowlisted programs via `runtime_tools` / `script_tools` / `program_tools` / `script_library_tools` (Python), `LocalRuntime.coreTools` / `scriptTools` / `programTools` / `toolLibrary` (JavaScript), and `core_tools` / `script_tools` / `program_tools` + `delete_script` (Rust). `providers.tool_schemas` converts `Runtime` `arguments` maps to JSON Schema `parameters`.
- **Memory Management & Architectures**:
  - `rememberSessions` is `True` by default (`Runtime`, `Agent`, `ReactAgent`, `LocalRuntime`, UI `#ag-remember-sessions`) and can be disabled per runtime or per session.
  - `MemoryManager` (`agent_memory_manager.py`): 6 kinds (`fact`, `lesson`, `episode`, `preference`, `procedure`, `note`), importance/recency/usage scoring, dedup/merge, TTL, consolidation, capacity pruning, scratchpad, and automatic episode/lesson capture.
  - `UnifiedMemorySuite` (`agent_memory_architectures.py`): **StructMem** (typed schemas), **egGENT** (episodic event-graph), **A-MEM** (Zettelkasten linked/evolving notes), **MAGMA** (4-view semantic/temporal/causal/entity graph + RRF), and **GAM** (Memorizer page store + Researcher iterative multi-hop retrieval).
- **Project Knowledge Graph external sources**: Keep the bounded worktree graph queryable alongside the active run context. Python host dispatch, JavaScript `ProjectGraphMemory`, and native Rust dispatch accept revision-guarded, bounded references from research, tools, databases or other sources, with tags and links to existing graph nodes. Python and Rust runs capture only public web result titles and HTTPS URLs; raw pages and arbitrary tool output are not duplicated. Tool recipe tags and Python workspace-memory tag labels/frequencies are indexed without memory titles or content; Rust indexes native tool names, short descriptions and capability tags. Python and Rust refresh the source graph at session start, after agent edits/commands, tag-index changes or user follow-up, and on explicit refresh; unchanged planning turns reuse the current graph. Python uses the configured project-memory SQLite store, Rust uses private worktree state, and JavaScript hosts select an injected persistent store or the in-memory default. Python and Rust hosts may explicitly mirror/restore snapshots in SuiteDB; the shared revision-bound chunk manifest and writes are opt-in. Export/import remains the portable exchange path. No graph reference grants permissions or counts as source inspection or verification evidence.
- **UI & Management (`shared-agent/ui.js`)**:
  - Sessionless skill & workflow browsing/editing, skill starter templates/Markdown import/preview, workflow JSON formatting & step templates, reusable Agent Profiles (`#ag-profile` & Agents tab), Memory & Envs tab, and one-click Conversation Compression (`#ag-compress-now`).
- **SDKs (Python, JavaScript/TypeScript, Rust)**:
  - Multi-provider adapters (`openai_model`/`openAIModel`, `anthropic_model`/`anthropicModel`, `gemini_model`/`geminiModel`, `ollama_model`/`ollamaModel`, `with_retry`/`withRetry`), plus native JSON Schema tool-use adapters (`openai_tool_model`, `anthropic_tool_model`, `gemini_tool_model`, `tool_use_to_react_model`) in `providers.py`.
  - Standalone isolated packages via `codingagentlib/scripts/package_sdk.py`.
- **ReAct Loop Protocols & Hybrid Orchestration**:
  - **MCP (`mcp_transports.py`, `rpc.py`, `server/server.py`)**: Stdio (`ShellMCP`, `MCPService`) and Streamable HTTP (`HttpMCPTransport`, `POST /api/mcp`). The relay requires POST `Accept` headers to allow both `application/json` and `text/event-stream`, and requires GET to allow `text/event-stream`; unsupported media ranges, including `q=0`, receive 406. It enforces the negotiated `MCP-Protocol-Version` header for HTTP session requests from 2025-06-18 onward. When a tools/call request includes `_meta.progressToken` and accepts `text/event-stream`, the relay returns request-correlated `notifications/progress` frames and the JSON-RPC response on that POST SSE response; the optional GET SSE channel is reserved for unrelated server events.
  - **A2A (`a2a.py`, `server/server.py`)**: Agent2Agent v0.3 `AgentCard` (`GET /.well-known/agent.json`) and JSON-RPC endpoint (`POST /api/a2a` for `message/send`, `tasks/get`, and `tasks/cancel`), plus the Python v1.0 Agent Card (`GET /.well-known/agent-card.json`) and synchronous JSON-RPC endpoint (`POST /api/a2a/v1` for `SendMessage`, `GetTask`, `ListTasks`, and `CancelTask`). Python, JavaScript (`agentCardV1`) and Rust (`a2a::agent_card_v1`) expose v1 AgentCard builders. `ListTasks` supports bounded cursor pages, context/status/time filters, bounded history, and opt-in artifacts; results are sorted newest-first. Concurrent first requests share one lazily-created relay server per protocol endpoint; same-task continuations serialize while different tasks can run concurrently. Returned task values are snapshots. Messages cannot continue terminal tasks (`completed`, `failed`, `rejected`, or `canceled`); interrupted tasks can accept follow-up messages. Task state remains in process memory and is lost on relay restart; cancellation records a terminal state but cannot preempt a synchronous handler callback. Python exposes the network relay and `agent_card_v1`; its `A2AClient(protocol_version="1.0")` uses the v1 request shape and `list_tasks(...)`. JavaScript `A2AServer.handleV1` and Rust `A2AServer::handle_v1` implement synchronous v1 task methods over their in-memory registries while preserving their v0.3 `handle` methods. JavaScript and Rust clients support v1 task listing; Rust `A2AListTasksOptions` provides fluent paging/filter options. New v1 tasks use server-generated IDs. For v1 continuation, tasks must exist, supplied context IDs must match, and servers infer the context when only a task ID is supplied. The v1 protocol surfaces do not advertise streaming or push notifications; JavaScript/Rust SDK handlers are in-process APIs, not network endpoints. `a2a_delegation_tool` uses the existing v0.3 contract.
  - **Editor / UI Streaming (`streaming.py`, `react.py`, `server/server.py`)**: SSE Data Streams (`SSEStreamBridge`), AG-UI lifecycle events (`ag_ui_events`, `POST /api/agent/stream`), and Zed ACP (`ACPServer`).
  - **OpenTelemetry GenAI Observability (`otel_genai.py`, `react.py`, `server/server.py`)**: `GenAITracer`, `ReactOtelObserver`, W3C `traceparent`, `invoke_agent` / `chat` / `execute_tool` spans, and OTLP JSON export (`GET /api/agent/otel`).
  - **Hybrid Plan-and-Execute + Reflexion + ReAct (`hybrid_agent.py`)**: `HybridPlanReflexionAgent` orchestrates dependency-ordered task plans (`planner`), per-task ReAct loops with mandatory post-failure Reflexion + memory capture, and adaptive `replanner` recovery.

## Two-view SDK example host

The standalone `codingagentlib/examples/two-views/` host supplies a shared browser
UI and independent Python, JavaScript/TypeScript SDK (Node CommonJS) and Rust
`EmbeddedAgent` implementations. Each exposes separate edit-permission tools for
an allowlisted SVG color and plain paragraph text in a styled rich-text view.
Acceptance: chat can edit either view; the bottom trace includes model requests,
responses, public steps and observations; JSON download retains all page runs.
The default model is deterministic; an optional host-side OpenAI-compatible
provider bridge enables natural-language editing without exposing credentials to
the page. Tools never execute supplied SVG/HTML. Each request starts a new bounded
SDK run with current document context. This teaching host is not a registered
suite app and does not change the shared UI architecture.

## Opt-in extension pack

[EXT-SPEC v1.2](EXT-SPEC.md) defines the extension constitution and acceptance
criteria. The [Python adapter](../codingagentlib/extension_pack/README.md) uses
public CoreAgent policies, tool callbacks, session-store/context/event contracts
without replacing the execution loop. [Requirement traceability](EXT-IMPLEMENTATION.md)
maps durability, verification, worktrees, MCP/A2A, tier routing, budgets, governance,
conventions and headless UI to implementation and observed acceptance checks.

## Readiness and regression qualification

- VS Code file mentions preserve `#page=N` through composer parsing and reference
  resolution. Page numbers are one-based in chat, zero-based in the attachment
  API; invalid or unavailable pages report an error rather than attach another page.
- Combined text-reference previews respect their character budget, preserve
  Unicode surrogate pairs and identify omitted content. Media remains unchanged.
- The default suite gate includes JavaScript protocol regression checks. Local
  protocol tests do not establish interoperability with external implementations.
- Task DAG binding is enforced only when the accepted plan is nonempty. An
  empty graph keeps the legacy unbound-action path even when an action includes
  `taskId`; JavaScript, Python and Rust fixtures share this contract.
- Real-model evaluations include multi-file changes and large-source inspection,
  protected fixture integrity and held-out checks. Deterministic replay verifies
  the evaluation machinery, never a model's effectiveness. Provider errors and
  timeouts retain the final available native audit for actual tool-call metrics;
  an initial session snapshot must not erase work performed before failure.
- Qualification records distinguish unit tests, actual VS Code extension-host
  execution, browser workflows, platform coverage and live-provider results.
  The status report starts with a current evidence summary; dated entries remain
  historical and must not be duplicated or presented as current qualification.

## SuiteDB shared storage

[DATABASE-SPEC.md](DATABASE-SPEC.md) defines the durable document/vector/property-graph
service, namespace/revision invariants, HTTP and MCP transports, per-language
clients and permission-checked coding tools. Existing app formats and memory
stores remain distinct; integration evidence is recorded in the status report.

## Feature-gap acceptance

[CODING-AGENT-GAPS.md](CODING-AGENT-GAPS.md) records confirmed missing integration
behavior and its acceptance criteria. Configured decision gates never authorize
by retry exhaustion. Completion review defaults to fail closed; cache identity
includes full review inputs. Explicit host tool approvals can only restrict
existing session permissions. Sandbox execution is opt-in with host-owned image
and network policy and bounded output/process cleanup. Language/host differences
are documented in the [feature integration guide](../codingagentlib/FEATURES.md).

## VS Code bounded role groups

Opt-in group configuration supplies enabled roles, approved model IDs, edit/command
ceilings and host-enforced concurrency/model-turn/child-step budgets. `spawn_agents`
accepts 1..16 acyclic dependency tasks; model-supplied endpoint overrides are rejected.
Children have fresh native sessions, role instructions, inherited reviews and parent
permission ceilings. Main editor session identity remains stable during tagged child
progress. Native workspace tools are serialized; model requests may run concurrently.
Native receipts and observed workspace changes, not child summaries, determine parent
verification freshness. Interrupted running receipts remain uncertain and cannot be
replayed automatically. Deterministic native-worker, real HTTP provider and actual
editor-host checks cover these invariants; live-model quality is separate.

VS Code `/consortia <task>` enables the saved role group for one run and requires
`spawn_agents` to launch tasks for at least two distinct enabled host roles
before coordinator workspace actions. The host rejects single-agent and
single-role attempts, caps child edit permissions by both role and parent
settings, disables child command execution, and records the mode and successful
group receipt in the parent session so an approved resume keeps the requirement.
The coordinator is instructed to synthesize child reports and rely on current
native receipts and configured verification rather than summaries; those
instructions do not prove that it inspected every relevant file. The group runs
before coordinator actions, with children serialized in the shared workspace.
The session records at most two attempts (one retry), including across resume;
coordinator actions remain blocked until an attempt succeeds. The host filters and rejects disabled command/process tool calls
before native dispatch. Coordinator allowlisted commands retain normal
permissions after the group and are not sandboxed. No per-child worktree or OS
sandbox is created, so unrelated external processes are outside this isolation.
A workspace must have at least two enabled roles; the command does not rewrite
saved role configuration or grant permissions. This mode is a VS Code chat
feature and is not part of headless CLI slash aliases.


## Web chat models

In VS Code User Settings, search `codingagent.webProvider` and add one or more predefined providers to **Codingagent: Web Provider**. For example, `["gemini", "claude"]` enables both. At each run or resume, RabbitHole automatically selects one enabled provider at random; a single enabled provider is used directly. The choice stays active for that run. An empty list uses the underlying transport/endpoint/model settings. Explicit role overrides remain independent. Configure Model Provider offers a checkbox picker for the primary web-provider list. Legacy single-string values remain readable; save the list to convert them. VS Code executes each model turn through a visible browser; enabling multiple providers does not broadcast requests. Saving settings never starts work.

The coding-agent app tab and VS Code **Configure Model Provider** picker include
ChatGPT, Gemini, Claude, Microsoft Copilot, Grok, Meta AI, Mistral Le Chat,
DeepSeek, Kimi and Qwen by default. API/relay settings remain available.

In VS Code, select a web provider and start a run. RabbitHole opens a visible
Chrome/Edge or Playwright Chromium window for login only before the first request
for each chat session/provider. No prompt is entered or sent in that window.
Sign in if needed, then close the login tab/window to continue within the request
timeout. RabbitHole opens a fresh request page in the same temporary context,
fills and submits the complete request, and reads the new assistant reply. ChatGPT reply collection accepts assistant message and assistant turn containers, extracts the answer body without toolbar labels, and tolerates detached consent frames while the request page remains open.
Later turns for that session/provider proceed automatically using the login cookies. The request window closes automatically
after success, failure or cancellation; the next turn opens a fresh page. Providers
that require login or site challenges still require completion in the provider
window before the request timeout. No API key or request/reply copying is required.
The suite coding tab uses the same automation through its same-localhost
`/api/web-model` server bridge. The server host needs Node.js, the Playwright
dependency installed in `codingagentlib/vscode`, and a graphical desktop. The
standalone browser script calls this guarded HTTP route; it cannot access provider
DOM directly. Stop cancels the owned browser request without resubmitting it.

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
an SVG edit. Sign in in the first window if needed, then close it. RabbitHole submits the
request and returns the reply with its original `sessionId` and numeric `step`.
The native runtime validates that response before applying an allowed tool action.

### Editor loopback model transport

Loopback HTTP requests use direct Node HTTP rather than Electron global fetch.
Other endpoints retain host fetch. Cancellation and HTTP/provider errors remain
classified; redirects are rejected and no POST is replayed on another transport.
Connection recovery may expose only allowlisted network codes, never raw errors.

RabbitHole recognizes the relay `provider_http_error` envelope and classifies its
`providerStatus` instead of treating every wrapped HTTP 502 as transient. Upstream
HTTP 400 input/context rejections are not retried; recovery titles show the HTTP
status without exposing raw provider response bodies. The local LFM3 launcher
defaults to 261632 input tokens to accommodate editor instructions and tool schemas.

### Automatic provider interstitials

All ten editor web providers must dismiss recognized cookie consent (including
acceptance), welcome and guest-chat screens before locating the composer, and
handle delayed overlays during reply collection. Only visible, named controls in
recognized interstitials may be clicked; conversation content, account creation,
purchases, login credentials and security challenges are excluded. Consent frames
are supported. Cancellation and the overall deadline bound this work. A submitted
prompt is never automatically resent. Browser fixtures must cover each provider,
delayed consent, frames and unrelated controls. Live account qualification remains
separate from fixture evidence.

### Suite browser host

The suite coding tab uses the same Node/Playwright browser transport through
same-localhost `POST /api/web-model`, guarded by `X-Architex-Request: 1`.
Requests supply a predefined provider, chat session ID, request ID and messages;
provider URLs and executable paths cannot be supplied by browser content.
The relay lazily starts one fixed Node bridge with temporary per-session/provider
contexts. Cancellation uses the same request ID, aborts the pending page and never
retries submission. Server shutdown closes the owned bridge and browser.
The standalone browser module contains only HTTP client code and cannot access
provider DOM directly. Missing Node/Playwright/graphical desktop produces an
explicit setup error, never a manual copy/paste fallback. The route must reject
cross-origin callers and malformed or oversized requests before starting Node.

Browser preparation waits for an editable composer to settle before filling.
A consent/welcome action before submission restarts preparation and restores the
complete prompt if the site replaced the editor. Qwen's first use per temporary
context allows up to ten seconds for its late consent manager and four seconds
for the resulting reload; subsequent turns retain the consent context. These
waits remain bounded by cancellation/the request deadline. Aborting while a
browser is launching rejects promptly and closes any browser returned afterward.
Acceptance includes delayed consent with an initially editable composer, editor
replacement, actual consent navigation, and cancellation during launch.

### Web-provider response recovery

All ten registered web providers share automatic reply collection. It must detect
new or changed assistant content even when a streaming container is replaced or
loses its streaming attribute, exclude user messages and hidden content, and wait
for text stability and generation controls before returning a reply. The VS Code
browser transport checks immediately after submission, then scans the full
provider DOM and open shadow roots every 20 milliseconds. It keeps collecting
changed answer text at that interval until the response is stable or disappears;
unrelated interstitial and generation checks stay responsive throughout.
When stable, visible assistant content fails the current protocol schema, it is
returned to the native response validator for bounded repair rather than being
discarded while the browser request remains indefinitely marked as waiting. No
action is executed until the native validator accepts a response. Provider progress
status changes to response-received when content is found and is cleared or replaced
when the run completes or asks for user input.

The VS Code host supplies an interactive response picker controlled by the
**Review response** checkbox beside session permissions; it is off by default.
When disabled, valid detected replies proceed automatically, the picker stays
closed even if detection is delayed or fails, and the Command Palette recovery
action cannot open it. When enabled, the picker opens for detected replies and
can also be opened explicitly while a request is pending. Accepting a picker
candidate returns that validated selection. Dismissing valid review uses the
validated detection. The checkbox is an in-memory UI preference. Selecting a
candidate never opens a text editor. The picker ranks
provider response-like blocks ahead of broad page content and puts the
automatically detected response template first. `RabbitHole: Take Web Provider Response`
can open it during an already-submitted request. Recovery inspects only visible
DOM in that request's provider page and provider-origin frames. It offers bounded,
deduplicated text snapshots (answer blocks, code blocks, conversation/page text),
with short candidate details and an explicit Use action; selecting a result must
not open it in a text editor. Generic page
content is not submitted automatically; only fresh assistant answer/code blocks
that follow the prompt in DOM order or are visibly below it, and pass the current
session, step and full protocol checks, can complete a turn. DOM order handles
providers that visually reorder or virtualize turns. Baseline DOM identity and
text still exclude unchanged historical replies.
Refresh updates candidates without submitting the prompt again; dismissing the picker continues automatic waiting.
Automatic completion, Stop and extension disposal close the picker; late selections
cannot complete a cancelled or different request. Closing the submitted provider
page or browser window aborts its picker, reports each bounded recovery attempt,
reopens the provider page up to three times and resumes checking the existing
conversation without resubmitting the prompt. If sign-in is required after reopening,
the user can sign in and the extension continues checking that conversation. The
panel reports elapsed time, response scan counts and recovery attempts. Manual
response review becomes available after the send interaction completes, preventing
candidate reads from racing the provider's initial response render; the request is
marked submitted before that interaction so an ambiguous close never causes a resend.
The automatic
deadline marks the request as overdue but does not open the picker or resubmit it;
manual waiting remains cancellable.
While a VS Code web request is pending, the panel reports elapsed time and whether
the provider is still generating. Passing the configured timeout changes the status
to an over-time wait and keeps the submitted request active; it is never sent again.
The existing request timeout remains configurable up to 1800 seconds. Cancellation
and extension shutdown still stop the wait.
Headless/suite hosts without an interactive callback retain their bounded timeout.
Deterministic tests must cover every registered provider, fallback selection and
refresh, unchanged/user content exclusion, streaming transitions, cancellation,
automatic completion during selection, and the actual VS Code picker integration.
Live provider quality/DOM compatibility is a separate qualification boundary.

### Saved web-provider result elements

The extension searches the newest changed assistant content for the current
response. It accepts a whole JSON reply, a JSON code fence, or a complete JSON
object embedded in provider-added prose only when it passes the active request’s `responseSchema`, session ID and step checks, plus advertised-tool and
status/action requirements. The browser captures visible DOM candidate identity and
text before submission and compares both after submission; unchanged historical
content remains stale even when moved below the current prompt. It waits for stable text and
stopped generation before returning that exact JSON. It anchors to the visible user
message containing the submitted prompt and prefers results whose visible bounds
are below it. Fresh changed assistant content that follows the prompt in DOM order
may also be accepted when a provider visually reorders or virtualizes turns;
automatic capture requires the complete protocol response to match the current
session and step. If provider-specific selectors miss,
it checks changed visible content inside recognized assistant containers, then new
visible Answer, Code and Conversation blocks after the submitted prompt when provider
markup has no assistant marker. Fresh schema-valid content from a provider-origin
frame can also complete the current turn when the frame does not contain a copy of
the submitted prompt; provider-frame text is included in the pre-submit baseline so
unchanged historical content remains stale. Cross-origin frames remain excluded.
If selector, DOM-order and prompt-position detection miss, the browser scans every
visible element in the provider page and provider-origin frames, including open
shadow roots, for an object with the exact current session ID and step, then
applies the complete response schema. It excludes hidden elements, user-message
containers and editable controls, and bounds text size, candidate count and total
scan size. The pre-submit visible-element scan also rejects unchanged historical
objects in this fallback. When fresh matches appear both above and below the
prompt, the below-prompt match is preferred.
Other broad page text still requires explicit selection. Recovery ranks schema-valid
current responses first and shows the first validation
issue for other candidates. Only valid candidates can be used as the current model
response; missing or invalid matches open recovery. The user may also click a live provider element or select
it from a screenshot. The user may save its unique CSS selector and origin per
provider in globalState (`webResultElements`) for automatic capture on future turns.
Store no result text, DOM handles or cookies. Future turns preserve pre-submit
baselines, streaming/stability checks and cancellation. Missing, invalid or
wrong-origin references fall back to built-in detection/recovery. Saving must use a
candidate from the current browser snapshot; generic page/input elements cannot be
saved. Configuration archive memento exchange includes this state. Acceptance covers
 response-template ranking ahead of broad page text, live and screenshot selector
 validation, explicit reference saving, automatic use of the chosen response and cancellation.
